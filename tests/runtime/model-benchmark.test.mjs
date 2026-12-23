import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import * as lines from "../../extension/src/background/translation_line_contract.ts";
import * as annotationContract from "../../extension/src/background/japanese_annotation_contract.ts";
import {
  estimateCost,
  extractUsage,
  loadCandidates,
  parseArgs,
  renderMarkdown,
  runBenchmark,
  translateRequestBody,
  validateAnnotationCompletion,
  validateTranslationCompletion
} from "../../scripts/model-benchmark.mjs";

const cases = JSON.parse(await readFile(new URL("../../cases/model-benchmark/fixtures.json", import.meta.url), "utf8"));

// CLI 子进程走锁定的 tsx runner：生产源码用无扩展名相对导入，node 的类型剥离解析不了。
const TSX = join(dirname(fileURLToPath(import.meta.url)), "../..", "node_modules", ".bin", "tsx");

function completion(items, usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }) {
  return JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items }) } }], usage });
}

test("benchmark requires an explicit offline or live mode", () => {
  assert.equal(parseArgs(["--offline"]).mode, "offline");
  assert.equal(parseArgs(["--live", "--max-requests", "12"]).mode, "live");
  assert.throws(() => parseArgs([]), /choose_explicitly/);
  assert.throws(() => parseArgs(["--offline", "--max-requests", "0"]), /out_of_range/);
});

test("production benchmark paths keep translation and candidate selection independent", () => {
  const sourceJapanese = cases.cases.find(({ id }) => id === "japanese-source-translation");
  const translation = translateRequestBody("test-model", sourceJapanese.message);
  const translationPayload = JSON.parse(translation.messages[1].content);
  assert.deepEqual(translationPayload.items, sourceJapanese.message.items);
  // 与块执行器同一段行合同提示词：只输出 <id>\t<译文>，没有结构化响应包装。
  assert.equal(translation.messages[0].content.includes("只翻译 items"), true);
  assert.equal("response_format" in translation, false);
  assert.equal(translation.stream, undefined, "基准与探测都按非流式取一份完整正文");

  const annotationCase = cases.cases.find(({ id }) => id === "japanese-source-candidate-selection");
  const annotation = JSON.parse(annotationContract.buildAnnotationRequestBody({ apiKind: "chat_completions", model: "test-model",
    rows: annotationCase.message.items, contextBefore: [], contextAfter: [] }));
  const annotationPayload = JSON.parse(annotation.messages[1].content);
  assert.equal(annotationPayload.task, "select_japanese_reading_candidates");
  assert.equal(annotationPayload.items[0].body, annotationCase.message.items[0].body);
  assert.equal(annotationPayload.items[0].spans[0].candidates.length, 2);
  assert.equal(annotationPayload.items[0].sourceLanguage, undefined);
  assert.equal("response_format" in annotation, false, "注音仅靠提示词约束 JSON 形状");
});

test("task-specific contract guards accept wire lines but reject invented and overlapping selections", () => {
  const guards = new Map(cases.contractGuards.map((guard) => [guard.id, guard]));
  const translation = guards.get("translation-accepts-wire-lines");
  const translationResult = validateTranslationCompletion(JSON.stringify(translation.completion), translation.message);
  assert.equal(translationResult.ok, true);
  assert.deepEqual(translationResult.items, translation.expectedItems);
  // 缺口（少一行 / 坏行）不算通过：逐行协议下缺 id 才是失败信号。
  assert.equal(validateTranslationCompletion(JSON.stringify({ choices: [{ message: { content: "guard-001\t" } }] }),
    translation.message).reason, "items_mismatch");

  const invented = guards.get("annotation-rejects-unoffered-candidate-id");
  assert.equal(validateAnnotationCompletion(JSON.stringify(invented.completion), invented.message.items).reason,
    "candidate_identity_mismatch");
  const overlapping = guards.get("annotation-rejects-overlapping-selected-spans");
  assert.equal(validateAnnotationCompletion(JSON.stringify(overlapping.completion), overlapping.message.items).reason,
    "selected_spans_overlap");
  const abstain = guards.get("annotation-empty-selections-are-valid-abstention");
  assert.deepEqual(validateAnnotationCompletion(JSON.stringify(abstain.completion), abstain.message.items).items,
    abstain.expectedItems);
});

test("benchmark extracts raw response usage and leaves missing or malformed counts unknown", () => {
  assert.equal(extractUsage("{}"), null);
  assert.equal(extractUsage("invalid"), null);
  assert.deepEqual(extractUsage(JSON.stringify({ usage: { prompt_tokens: 9, completion_tokens: -1,
    prompt_tokens_details: { cached_tokens: 2 } } })), {
    inputTokens: 9,
    outputTokens: null,
    totalTokens: null,
    cachedInputTokens: 2,
    cacheWriteInputTokens: null
  });
});

test("benchmark estimates cost only with complete token coverage and valid rates", () => {
  const usage = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 10, cacheWriteInputTokens: 0 };
  const rates = { currency: "usd", inputPerMillion: 1, outputPerMillion: 2,
    cachedInputPerMillion: 0.5, cacheWritePerMillion: 0.25 };
  assert.equal(estimateCost({ inputTokens: 100, outputTokens: 20 }, rates), null,
    "missing cache counts cannot silently count as zero");
  assert.deepEqual(estimateCost(usage, rates), {
    currency: "USD", amount: 0.000135, basis: "user_supplied_price_snapshot"
  });
  assert.equal(estimateCost(usage, { ...rates, inputPerMillion: -1 }), null,
    "invalid rates never produce a cost");
  assert.equal(estimateCost(usage, { ...rates, currency: "US dollars" }), null,
    "invalid currency never produces a cost");
  assert.equal(estimateCost(usage, { ...rates, currency: "EUR" }).currency, "EUR");
});

test("offline report covers independent tasks, context-specific duplicate surfaces, and contract guards", async () => {
  const report = await runBenchmark({ mode: "offline", maxRequests: 6, generatedAt: "2026-10-04T00:00:00.000Z" });
  assert.equal(report.execution.plannedRequests, 6);
  assert.equal(report.runs.length, 6);
  assert.equal(report.candidates[0].qualityEligible, true);
  assert.equal(report.interpretation.modelRanking, null);
  assert.equal(report.interpretation.humanReviewRequired, true);
  assert.equal(report.contractGuards.every(({ passed }) => passed), true);
  const repeat = report.runs.find(({ caseId }) => caseId === "repeated-surface-context-selection");
  assert.deepEqual(repeat.outputItems.map(({ id }) => id), ["cue-005", "cue-006"]);
  assert.deepEqual(repeat.outputItems.map(({ selections }) => selections[0].candidateId), ["今日:きょう", "今日:こんにち"]);
  const kana = report.runs.find(({ caseId }) => caseId === "kana-only-translation");
  assert.equal(kana.task, "translation");
  assert.deepEqual(kana.outputItems, [{ id: "cue-007", text: "回头见。" }]);
  const markdown = renderMarkdown(report);
  assert.match(markdown, /annotation-rejects-unoffered-candidate-id \(annotation\): pass/);
  assert.match(markdown, /The bank is closed\./);
  assert.match(markdown, /今日:こんにち/);
});

test("request cap is checked before the first provider call", async () => {
  let calls = 0;
  await assert.rejects(() => runBenchmark({ mode: "live", candidates: [
    { name: "candidate", model: "model", endpoint: "https://provider.example/v1/chat/completions", credential: "secret", pricing: null }
  ], maxRequests: 5, fetchImpl: async () => { calls += 1; } }), /request_cap_exceeded/);
  assert.equal(calls, 0);
});

test("live-shaped mock run uses synthetic cues, estimates only known usage, and separates blind identity", async () => {
  const candidate = { name: "internal-provider-name", model: "private-model", endpoint: "https://provider.example/v1/chat/completions",
    credential: "never-write-this-secret", pricing: { currency: "USD", inputPerMillion: 1, outputPerMillion: 2 } };
  const byId = new Map(cases.cases.map((entry) => [entry.message.items[0].id, entry]));
  const report = await runBenchmark({ mode: "live", candidates: [candidate], maxRequests: 6,
    generatedAt: "2026-10-04T00:00:00.000Z",
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers.Authorization, `Bearer ${candidate.credential}`);
      const userPayload = JSON.parse(JSON.parse(options.body).messages[1].content);
      const benchmarkCase = byId.get(userPayload.items[0].id);
      assert.ok(benchmarkCase);
      return new Response(JSON.stringify({ ...benchmarkCase.offlineCompletion,
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30,
          prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } }), { status: 200 });
    }
  });
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(candidate.credential), false);
  assert.equal(report.candidates[0].estimatedCost.currency, "USD");
  assert.equal(report.candidates[0].usageTotals.inputTokens.unknown, 0);
  const markdown = renderMarkdown(report);
  assert.equal(markdown.includes(candidate.name), false);
  assert.equal(markdown.includes(candidate.model), false);
  assert.equal(markdown.includes(candidate.credential), false);
  assert.match(markdown, new RegExp(report.candidates[0].blindLabel));
});

test("cost stays unknown when a configured cache price has no matching token count", async () => {
  const candidate = { name: "partial-usage", model: "mock-model", endpoint: "https://provider.example/v1/chat/completions",
    credential: "fake-token", pricing: { currency: "USD", inputPerMillion: 1,
      outputPerMillion: 2, cachedInputPerMillion: 0.5, cacheWritePerMillion: 0.25 } };
  const byId = new Map(cases.cases.map((entry) => [entry.message.items[0].id, entry]));
  const report = await runBenchmark({ mode: "live", candidates: [candidate], maxRequests: 6,
    fetchImpl: async (_url, options) => {
      const userPayload = JSON.parse(JSON.parse(options.body).messages[1].content);
      const entry = byId.get(userPayload.items[0].id);
      return new Response(JSON.stringify({ ...entry.offlineCompletion,
        usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40,
          prompt_tokens_details: { cached_tokens: 4 } } }), { status: 200 });
    }
  });
  assert.equal(report.candidates[0].estimatedCost, null);
  assert.equal(report.runs.every(({ estimatedCost }) => estimatedCost === null), true);
});

test("resuming a checkpoint skips already attempted requests and rejects changed production inputs", async () => {
  const candidate = { name: "provider", model: "model-a", endpoint: "https://provider.example/v1/chat/completions",
    credential: "secret", pricing: null };
  const byId = new Map(cases.cases.map((entry) => [entry.message.items[0].id, entry]));
  let calls = 0;
  let checkpoint;
  const controller = new AbortController();
  const first = await runBenchmark({ mode: "live", candidates: [candidate], maxRequests: 6, signal: controller.signal,
    generatedAt: "2026-10-04T00:00:00.000Z",
    fetchImpl: async (_url, options) => {
      calls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      return new Response(JSON.stringify(byId.get(payload.items[0].id).offlineCompletion), { status: 200 });
    },
    onProgress: async (progress) => { checkpoint = progress; controller.abort(); }
  });
  assert.equal(first.interrupted, true);
  assert.equal(first.runs.length, 1);
  const resumed = await runBenchmark({ mode: "live", candidates: [candidate], maxRequests: 6, resumeReport: checkpoint,
    fetchImpl: async (_url, options) => {
      calls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      return new Response(JSON.stringify(byId.get(payload.items[0].id).offlineCompletion), { status: 200 });
    }
  });
  assert.equal(resumed.interrupted, false);
  assert.equal(resumed.runs.length, 6);
  assert.equal(calls, 6);
  await assert.rejects(() => runBenchmark({ mode: "live", candidates: [{ ...candidate, model: "model-b" }],
    maxRequests: 6, resumeReport: checkpoint, fetchImpl: async () => new Response("{}") }), /checkpoint_does_not_match/);

  const fixtureSource = await readFile(new URL("../../cases/model-benchmark/fixtures.json", import.meta.url), "utf8");
  assert.equal(resumed.fixtureSha256, createHash("sha256").update(fixtureSource).digest("hex"));
  assert.equal(resumed.contractSha256.length, 64);
  assert.equal(resumed.contractVersion, lines.LINE_CONTRACT_VERSION);
  assert.equal(resumed.cases.every(({ inputSha256 }) => inputSha256.length === 64), true);
  assert.equal(resumed.runs.every(({ requestSha256 }) => requestSha256.length === 64), true);
});

test("candidate credentials are references to environment variables, never inline config fields", () => {
  const config = JSON.stringify([{ name: "local", endpoint: "https://provider.example/v1/chat/completions",
    model: "safe-model", credentialEnv: "BILAYER_TEST_KEY" }]);
  const candidates = loadCandidates({ BILAYER_BENCHMARK_CANDIDATES: config, BILAYER_TEST_KEY: "private-test-token" });
  assert.equal(candidates[0].credential, "private-test-token");
  assert.equal(JSON.stringify(candidates).includes("credentialEnv"), false);
  assert.throws(() => loadCandidates({ BILAYER_BENCHMARK_CANDIDATES: config.replace(
    '"credentialEnv":"BILAYER_TEST_KEY"', '"credential":"private-test-token"') }), /unsupported_fields/);
});

test("CLI creates private reports with blind markdown and an atomic resume checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bilayer-benchmark-"));
  try {
    const script = fileURLToPath(new URL("../../scripts/model-benchmark.mjs", import.meta.url));
    const base = join(directory, "offline-report");
    const result = spawnSync(TSX, [script, "--offline", "--output", base, "--max-requests", "6"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(await readFile(`${base}.json`, "utf8"));
    const markdown = await readFile(`${base}.md`, "utf8");
    const checkpoint = JSON.parse(await readFile(`${base}.checkpoint.json`, "utf8"));
    assert.equal(report.runs.length, 6);
    assert.equal(checkpoint.runs.length, 6);
    assert.match(markdown, /Model A|Model B/);
    assert.doesNotMatch(markdown, /offline-fixture|offline-fixture model/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("live CLI resumes from a local mock without retrying attempted pairs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bilayer-benchmark-resume-"));
  const byId = new Map(cases.cases.map((entry) => [entry.message.items[0].id, entry]));
  let requestCount = 0;
  let resolveSecondRequest;
  const secondRequest = new Promise((resolve) => { resolveSecondRequest = resolve; });
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.headers.authorization, "Bearer local-only-fake-token");
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const userPayload = JSON.parse(body.messages[1].content);
    const entry = byId.get(userPayload.items[0].id);
    assert.ok(entry);
    requestCount += 1;
    if (requestCount === 2) {
      resolveSecondRequest();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(entry.offlineCompletion));
  });

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const script = fileURLToPath(new URL("../../scripts/model-benchmark.mjs", import.meta.url));
    const base = join(directory, "live-report");
    const environment = {
      ...process.env,
      BILAYER_BENCHMARK_TEST_KEY: "local-only-fake-token",
      BILAYER_BENCHMARK_CANDIDATES: JSON.stringify([{
        name: "local-mock",
        endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        model: "synthetic-model",
        credentialEnv: "BILAYER_BENCHMARK_TEST_KEY",
      }])
    };
    const child = spawn(TSX, [script, "--live", "--output", base, "--max-requests", "6", "--timeout-ms", "5000"], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    const firstExitPromise = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    const reachedSecond = await Promise.race([
      secondRequest.then(() => true),
      firstExitPromise.then(() => false),
    ]);
    assert.ok(reachedSecond, `benchmark child exited before second request:\n${output}`);
    child.kill("SIGINT");
    const firstExit = await firstExitPromise;
    assert.equal(firstExit.code, 0, output);

    const partial = JSON.parse(await readFile(`${base}.json`, "utf8"));
    const checkpoint = JSON.parse(await readFile(`${base}.checkpoint.json`, "utf8"));
    assert.equal(partial.interrupted, true);
    assert.equal(partial.runs.length, 2);
    assert.equal(partial.runs[0].contractValid, true);
    assert.equal(partial.runs[1].failure, "interrupted");
    assert.equal(checkpoint.runs.length, 2);

    const resumedChild = spawn(TSX, [script, "--resume", base, "--max-requests", "6", "--timeout-ms", "5000"], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let resumeOutput = "";
    resumedChild.stdout.setEncoding("utf8").on("data", (chunk) => { resumeOutput += chunk; });
    resumedChild.stderr.setEncoding("utf8").on("data", (chunk) => { resumeOutput += chunk; });
    const resumedExit = await new Promise((resolve) => resumedChild.once("exit", (code, signal) => resolve({ code, signal })));
    assert.equal(resumedExit.code, 0, resumeOutput);
    assert.equal(requestCount, 6);
    const complete = JSON.parse(await readFile(`${base}.json`, "utf8"));
    assert.equal(complete.interrupted, false);
    assert.equal(complete.runs.length, 6);
    assert.equal(complete.runs[0].caseId, partial.runs[0].caseId);
    assert.equal(complete.runs[1].failure, "interrupted");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
