import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import * as lines from "../extension/src/background/translation_line_contract.ts";
import { createResponseExtractor } from "../extension/src/background/translation_response_normalizer.ts";
import { buildProviderRequestBody } from "../extension/src/background/provider_protocol_adapter.ts";
import * as annotationContract from "../extension/src/background/japanese_annotation_contract.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CASES_PATH = resolve(ROOT, "cases/model-benchmark/fixtures.json");
const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";
const MAX_RESPONSE_BYTES = 80000;
const MAX_CANDIDATES = 30;
const MAX_REQUESTS = 500;
const MAX_TIMEOUT_MS = 90000;

export function parseArgs(argv) {
  const options = { mode: null, output: null, resume: null, maxRequests: 24, timeoutMs: 20000, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--offline") options.mode = "offline";
    else if (arg === "--live") options.mode = "live";
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--output") options.output = requiredValue(argv, ++index, arg);
    else if (arg === "--resume") options.resume = requiredValue(argv, ++index, arg);
    else if (arg === "--max-requests") options.maxRequests = parseInteger(requiredValue(argv, ++index, arg), 1, MAX_REQUESTS, arg);
    else if (arg === "--timeout-ms") options.timeoutMs = parseInteger(requiredValue(argv, ++index, arg), 1000, MAX_TIMEOUT_MS, arg);
    else throw new Error(`unknown_option:${arg}`);
  }
  if (options.mode && options.resume && options.mode === "offline") throw new Error("offline_resume_not_supported");
  if (!options.mode && !options.help && !options.resume) throw new Error("choose_explicitly_between_--offline_and_--live");
  if (options.output && options.resume) throw new Error("output_and_resume_are_mutually_exclusive");
  return options;
}

function requiredValue(argv, index, option) {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new Error(`missing_value:${option}`);
  return value;
}

function parseInteger(value, minimum, maximum, option) {
  if (!/^\d+$/.test(value)) throw new Error(`invalid_integer:${option}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) throw new Error(`out_of_range:${option}`);
  return parsed;
}

export function loadCandidates(environment = process.env) {
  const raw = environment.BILAYER_BENCHMARK_CANDIDATES;
  if (!raw) throw new Error("missing_BILAYER_BENCHMARK_CANDIDATES");
  let entries;
  try { entries = JSON.parse(raw); }
  catch { throw new Error("invalid_BILAYER_BENCHMARK_CANDIDATES_JSON"); }
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_CANDIDATES) {
    throw new Error("candidate_list_must_contain_1_to_30_entries");
  }
  const names = new Set();
  return entries.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).some((key) => !["name", "endpoint", "model", "credentialEnv", "pricing"].includes(key))) {
      throw new Error("candidate_has_unsupported_fields");
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    const credentialEnv = typeof entry.credentialEnv === "string" ? entry.credentialEnv : "";
    if (!name || name.length > 80 || names.has(name) || !model || model.length > 120 || /[\s\x00-\x1f]/.test(model)) {
      throw new Error("candidate_name_or_model_invalid");
    }
    if (!/^[A-Z_][A-Z0-9_]{0,127}$/.test(credentialEnv)) throw new Error("credentialEnv_must_name_an_environment_variable");
    const credential = environment[credentialEnv];
    if (typeof credential !== "string" || !credential.trim()) throw new Error(`missing_credential_environment_value:${credentialEnv}`);
    const endpoint = validateEndpoint(entry.endpoint);
    if ([name, model, endpoint].some((value) => value.includes(credential))) throw new Error("credential_must_not_appear_in_candidate_metadata");
    const pricing = normalizePricing(entry.pricing);
    names.add(name);
    return { name, model, endpoint, credential, pricing };
  });
}

function validateEndpoint(rawEndpoint) {
  if (typeof rawEndpoint !== "string") throw new Error("candidate_endpoint_required");
  let url;
  try { url = new URL(rawEndpoint); }
  catch { throw new Error("candidate_endpoint_invalid"); }
  const allowedProtocol = url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  if (!allowedProtocol || url.username || url.password || url.search || url.hash || !url.pathname.endsWith("/chat/completions")) {
    throw new Error("candidate_endpoint_must_be_chat_completions_without_credentials_or_query");
  }
  return `${url.origin}${url.pathname.replace(/\/{2,}/g, "/")}`;
}

function normalizePricing(pricing) {
  if (pricing === undefined) return null;
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) throw new Error("candidate_pricing_invalid");
  const allowed = ["currency", "inputPerMillion", "outputPerMillion", "cachedInputPerMillion", "cacheWritePerMillion"];
  if (Object.keys(pricing).some((key) => !allowed.includes(key)) || !/^[A-Z]{3}$/.test(pricing.currency ?? "")) {
    throw new Error("candidate_pricing_invalid");
  }
  const result = { currency: pricing.currency };
  for (const key of allowed.slice(1)) {
    if (pricing[key] === undefined) continue;
    if (typeof pricing[key] !== "number" || !Number.isFinite(pricing[key]) || pricing[key] < 0) throw new Error("candidate_pricing_invalid");
    result[key] = pricing[key];
  }
  return result;
}

export async function runBenchmark({ mode = "live", candidates, maxRequests = 24, timeoutMs = 20000,
  fetchImpl = globalThis.fetch, generatedAt = new Date().toISOString(), signal = null, onProgress = null, resumeReport = null } = {}) {
  const fixtureSource = await readFile(CASES_PATH, "utf8");
  const contractSource = await readFile(resolve(ROOT, "extension/src/background/translation_line_contract.ts"), "utf8");
  const annotationContractSource = await readFile(resolve(ROOT, "extension/src/background/japanese_annotation_contract.ts"), "utf8");
  const fixture = JSON.parse(fixtureSource);
  const fixtureSha256 = createHash("sha256").update(fixtureSource).digest("hex");
  const contractSha256 = createHash("sha256").update(contractSource).digest("hex");
  const annotationContractSha256 = createHash("sha256").update(annotationContractSource).digest("hex");
  if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) throw new Error("benchmark_cases_missing");
  const candidateCases = fixture.cases.filter((benchmarkCase) => benchmarkCase.fixtureOnly !== true);
  const actualCandidates = mode === "offline"
    ? [{ name: "offline-fixture", model: "synthetic", endpoint: OPENAI_ENDPOINT, pricing: null }]
    : candidates;
  if (!Array.isArray(actualCandidates) || actualCandidates.length === 0) throw new Error("benchmark_candidates_missing");
  const plannedRequests = actualCandidates.length * candidateCases.length;
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > MAX_REQUESTS || plannedRequests > maxRequests) {
    throw new Error(`request_cap_exceeded:${plannedRequests}:${maxRequests}`);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error("timeout_out_of_range");
  if (mode === "live" && typeof fetchImpl !== "function") throw new Error("fetch_unavailable");

  const candidateIdentity = actualCandidates.map(({ name, model, endpoint, pricing }) => ({ name, model, endpoint, pricing }));
  const requestProfile = { styleGuide: "", temperature: 0.2, annotationContexts: "per-cue fixture context" };
  const contractVersion = lines.LINE_CONTRACT_VERSION;
  const wireProtocolVersion = lines.WIRE_PROTOCOL_VERSION;
  const fingerprint = createHash("sha256").update(JSON.stringify({ mode, candidateIdentity, fixtureSha256,
    contractVersion, wireProtocolVersion, contractSha256, annotationContractVersion: annotationContract.SEMANTICS_VERSION,
    annotationContractSha256, requestProfile })).digest("hex");
  if (resumeReport && (resumeReport.mode !== mode || resumeReport.fingerprint !== fingerprint)) throw new Error("checkpoint_does_not_match_candidates_or_cases");
  const generatedTime = resumeReport?.generatedAt ?? generatedAt;
  const records = [...(resumeReport?.runs ?? [])];
  for (const candidate of actualCandidates) {
    for (const benchmarkCase of candidateCases) {
      if (signal?.aborted) break;
      if (records.some((record) => record.candidate === candidate.name && record.caseId === benchmarkCase.id)) continue;
      const request = buildRequest(candidate, benchmarkCase);
      const requestSha256 = createHash("sha256").update(JSON.stringify(request)).digest("hex");
      const record = await runCase({ mode, candidate, benchmarkCase, request, requestSha256, fetchImpl, timeoutMs, signal });
      records.push(record);
      if (onProgress) await onProgress({ mode, generatedAt: generatedTime, fingerprint, candidateIdentity,
        fixtureVersion: fixture.version, fixtureSha256, contractSha256, contractVersion,
        annotationContractVersion: annotationContract.SEMANTICS_VERSION, annotationContractSha256, requestProfile,
        maxRequests, timeoutMs, plannedRequests, runs: [...records] });
    }
    if (signal?.aborted) break;
  }
  const labels = createBlindLabels(actualCandidates, generatedTime);
  const candidatesReport = summarizeCandidates(actualCandidates, records, candidateCases, labels);
  const contractGuards = (fixture.contractGuards ?? []).map((guard) => {
    const validation = validateFixtureCompletion(guard.task, guard.completion, guard.message);
    const passed = validation.ok === guard.expectedOk &&
      (guard.expectedReason === undefined || validation.reason === guard.expectedReason) &&
      (guard.expectedItems === undefined || JSON.stringify(validation.items) === JSON.stringify(guard.expectedItems));
    return { id: guard.id, task: guard.task, passed, expectedOk: guard.expectedOk,
      observedOk: validation.ok, expectedReason: guard.expectedReason ?? null, observedReason: validation.reason ?? null,
      expectedItems: guard.expectedItems ?? null, observedItems: validation.items ?? null };
  });
  return {
    schemaVersion: 2,
    generatedAt: generatedTime,
    mode,
    fingerprint,
    fixtureSha256,
    contractSha256,
    contractVersion,
    wireProtocolVersion,
    annotationContractSha256,
    annotationContractVersion: annotationContract.SEMANTICS_VERSION,
    requestProfile,
    interrupted: Boolean(signal?.aborted),
    execution: { concurrency: 1, automaticRetries: 0, plannedRequests, maxRequests, timeoutMs,
      fixtureVersion: fixture.version, fixtureSha256, contractSha256, annotationContractSha256, source: "synthetic-cues" },
    interpretation: {
      automatedScope: "pure translation or independent candidate-selection contract, latency and provider-reported usage",
      humanReviewRequired: true,
      modelRanking: null,
      reason: "Synthetic fixture checks cannot establish translation quality. Review outputs blindly for every candidate before ranking."
    },
    cases: candidateCases.map(({ id, task, rubric, message }) => ({
      id, task, rubric, message,
      inputSha256: createHash("sha256").update(JSON.stringify({ task, message })).digest("hex")
    })),
    candidates: candidatesReport,
    blindReviewKey: actualCandidates.map((candidate) => ({ label: labels[candidate.name], name: candidate.name,
      model: candidate.model, endpoint: sanitizeEndpoint(candidate.endpoint) })),
    contractGuards,
    runs: records
  };
}

/** 翻译请求与块执行器同形：同一段行合同提示词、同一份 userPayload，非流式一条请求。 */
export function translateRequestBody(model, message) {
  const { sourceLanguage, targetLanguage, items, contextBefore = [] } = message;
  return JSON.parse(buildProviderRequestBody({
    apiKind: "chat_completions",
    model,
    systemInstruction: `${lines.LINE_PROMPT_CONTRACT}\n源语言：${sourceLanguage}\n目标语言：${targetLanguage}`,
    userPayload: { sourceLanguage, targetLanguage, contextBefore, items },
    stream: false,
  }));
}

/** 翻译回包校验：chat-completions 正文 → 流式哨兵/后备提取器 → LineAccumulator，全部 ID 都要被接受且无粘连。 */
export function validateTranslationCompletion(rawText, message) {
  const completion = extractCompletionTextSafe(rawText);
  if (!completion.ok) return { ok: false, reason: completion.reason };
  const expectedIds = message.items.map(({ id }) => id);
  const accumulator = new lines.LineAccumulator({ expectedIds, items: message.items,
    sourceLanguage: message.sourceLanguage, targetLanguage: message.targetLanguage });
  const extractor = createResponseExtractor(expectedIds);
  const items = [];
  let mergedCount = 0;
  const consume = (step) => {
    for (const event of step.events) {
      if (event.kind === "wire") {
        const decision = accumulator.accept(event.wire);
        if (decision.kind === "accepted") items.push({ id: decision.id, text: decision.text });
      } else if (event.kind === "merged_line") {
        mergedCount++;
      }
    }
  };
  consume(extractor.push(completion.text));
  consume(extractor.finish());
  if (mergedCount > 0) return { ok: false, reason: "merged_output", items };
  const accepted = new Set(items.map(({ id }) => id));
  const missing = expectedIds.filter((id) => !accepted.has(id));
  return missing.length ? { ok: false, reason: "items_mismatch", items } : { ok: true, items };
}

/** 只取 chat-completions 正文的文本增量；结构不符按 invalid_json 处理。 */
function extractCompletionTextSafe(rawText) {
  let envelope;
  try { envelope = JSON.parse(rawText); }
  catch { return { ok: false, reason: "invalid_json" }; }
  const content = envelope?.choices?.[0]?.message?.content;
  return typeof content === "string" ? { ok: true, text: content } : { ok: false, reason: "missing_text" };
}

/** 基准固定用 chat_completions 形状比较任务隔离；正文仍由生产构造器生成。 */
/** 注音契约只吃助手文本：基准的 chat 信封在这里剥离，失败原因与生产诊断同名。 */
export function validateAnnotationCompletion(rawText, items) {
  const completion = extractCompletionTextSafe(rawText);
  if (!completion.ok) return { ok: false, reason: completion.reason === "invalid_json" ? "envelope_not_json" : "content_missing" };
  return annotationContract.validateCompletionResponse(completion.text, items);
}

function buildRequest(candidate, benchmarkCase) {
  if (benchmarkCase.task === "annotation") {
    return JSON.parse(annotationContract.buildAnnotationRequestBody({ apiKind: "chat_completions", model: candidate.model,
      rows: benchmarkCase.message.items, contextBefore: [], contextAfter: [] }));
  }
  if (benchmarkCase.task !== "translation") throw new Error(`unsupported_benchmark_task:${benchmarkCase.task}`);
  return translateRequestBody(candidate.model, benchmarkCase.message);
}

function validateFixtureCompletion(task, completion, message) {
  const rawText = JSON.stringify(completion);
  if (task === "annotation") return validateAnnotationCompletion(rawText, message.items);
  if (task === "translation") return validateTranslationCompletion(rawText, message);
  return { ok: false, reason: "unsupported_task" };
}

async function runCase({ mode, candidate, benchmarkCase, request, requestSha256, fetchImpl, timeoutMs, signal }) {
  const startedAt = performance.now();
  let status = null;
  let rawText = "";
  let usage = null;
  let validation;
  let failure = null;
  if (mode === "offline") {
    rawText = JSON.stringify(benchmarkCase.offlineCompletion);
  } else {
    const controller = new AbortController();
    let timedOut = false;
    const abortForRun = () => controller.abort();
    signal?.addEventListener("abort", abortForRun, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const response = await fetchImpl(candidate.endpoint, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${candidate.credential}`, "Content-Type": "application/json" },
        body: JSON.stringify(request)
      });
      status = response.status;
      rawText = await readBoundedResponse(response, MAX_RESPONSE_BYTES);
      if (!response.ok) failure = `http_${status}`;
    } catch (error) {
      failure = signal?.aborted ? "interrupted" : timedOut ? "timeout" : error?.message === "response_too_large" ? "response_too_large" : "network_error";
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortForRun);
    }
  }
  usage = extractUsage(rawText);
  const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  if (!failure || mode === "offline") {
    validation = benchmarkCase.task === "annotation"
      ? validateAnnotationCompletion(rawText, benchmarkCase.message.items)
      : validateTranslationCompletion(rawText, benchmarkCase.message);
    if (!validation.ok) failure = validation.reason;
  }
  const contractValid = Boolean(validation?.ok) && (mode === "offline" || (status >= 200 && status < 300));
  const qualityGatePassed = contractValid;
  const selectedSpanCount = benchmarkCase.task === "annotation" && contractValid
    ? validation.items.reduce((count, item) => count + item.selections.length, 0) : null;
  const cost = estimateCost(usage, candidate.pricing);
  return {
    candidate: candidate.name,
    model: candidate.model,
    endpoint: sanitizeEndpoint(candidate.endpoint),
    caseId: benchmarkCase.id,
    requestSha256,
    task: benchmarkCase.task,
    httpStatus: status,
    durationMs,
    contractValid,
    selectedSpanCount,
    qualityGatePassed,
    failure: qualityGatePassed ? null : failure ?? "invalid_response",
    usage,
    estimatedCost: cost,
    outputItems: contractValid ? validation.items : null
  };
}

async function readBoundedResponse(response, maximumBytes) {
  const declaredSize = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredSize) && declaredSize > maximumBytes) throw new Error("response_too_large");
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > maximumBytes) throw new Error("response_too_large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
export function extractUsage(rawText) {
  try {
    const usage = JSON.parse(rawText)?.usage;
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
    const safeCount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
    const details = usage.prompt_tokens_details ?? usage.input_tokens_details;
    const detailFields = details && typeof details === "object" && !Array.isArray(details) ? details : {};
    const normalized = {
      inputTokens: safeCount(usage.prompt_tokens ?? usage.input_tokens),
      outputTokens: safeCount(usage.completion_tokens ?? usage.output_tokens),
      totalTokens: safeCount(usage.total_tokens),
      cachedInputTokens: safeCount(detailFields.cached_tokens ?? detailFields.cache_read_input_tokens),
      cacheWriteInputTokens: safeCount(detailFields.cache_write_tokens ?? detailFields.cache_creation_input_tokens)
    };
    return Object.values(normalized).some((value) => value !== null) ? normalized : null;
  } catch {
    return null;
  }
}

export function estimateCost(usage, pricing) {
  const counts = usage && typeof usage === "object" && !Array.isArray(usage) ? usage : null;
  const rates = pricing && typeof pricing === "object" && !Array.isArray(pricing) ? pricing : null;
  const validCount = (value) => Number.isSafeInteger(value) && value >= 0;
  const validRate = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000;
  const inputTokens = counts?.inputTokens;
  const outputTokens = counts?.outputTokens;
  if (!rates || !/^[A-Za-z]{3}$/.test(rates.currency ?? "") || !validCount(inputTokens) || !validCount(outputTokens)
      || !validRate(rates.inputPerMillion) || !validRate(rates.outputPerMillion)) return null;
  const cachedTokens = counts.cachedInputTokens;
  const cacheWriteTokens = counts.cacheWriteInputTokens;
  if (!validCount(cachedTokens) || !validCount(cacheWriteTokens) || cachedTokens + cacheWriteTokens > inputTokens
      || cachedTokens > 0 && !validRate(rates.cachedInputPerMillion)
      || cacheWriteTokens > 0 && !validRate(rates.cacheWritePerMillion)) return null;
  const total = (inputTokens - cachedTokens - cacheWriteTokens) * rates.inputPerMillion +
    cachedTokens * (rates.cachedInputPerMillion ?? 0) + cacheWriteTokens * (rates.cacheWritePerMillion ?? 0) +
    outputTokens * rates.outputPerMillion;
  if (!Number.isFinite(total)) return null;
  return { currency: rates.currency.toUpperCase(), amount: total / 1_000_000, basis: "user_supplied_price_snapshot" };
}

function summarizeCandidates(candidates, records, benchmarkCases, labels) {
  return candidates.map((candidate) => {
    const runs = records.filter((record) => record.candidate === candidate.name);
    const costs = runs.map((run) => run.estimatedCost).filter(Boolean);
    const currencies = [...new Set(costs.map(({ currency }) => currency))];
    return {
      name: candidate.name,
      model: candidate.model,
      blindLabel: labels[candidate.name],
      endpoint: sanitizeEndpoint(candidate.endpoint),
      cases: runs.length,
      passedCases: runs.filter((run) => run.qualityGatePassed).length,
      qualityEligible: runs.length === benchmarkCases.length && runs.every((run) => run.qualityGatePassed),
      latencyMs: { median: median(runs.map(({ durationMs }) => durationMs)), p95: percentile(runs.map(({ durationMs }) => durationMs), 0.95) },
      usageTotals: Object.fromEntries(["inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "cacheWriteInputTokens"].map((key) => {
        const known = runs.map(({ usage }) => usage?.[key]).filter((value) => Number.isSafeInteger(value));
        return [key, { known: known.reduce((sum, value) => sum + value, 0), reported: known.length, unknown: runs.length - known.length }];
      })),
      estimatedCost: currencies.length === 1 && costs.length === runs.length
        ? { currency: currencies[0], amount: costs.reduce((sum, cost) => sum + cost.amount, 0), basis: "user_supplied_price_snapshot" }
        : null,
      manualQuality: "pending_blind_review"
    };
  });
}

function createBlindLabels(candidates, generatedAt) {
  const ordered = candidates.map(({ name }) => ({ name,
    order: createHash("sha256").update(`${generatedAt}:${name}`).digest("hex") }))
    .sort((left, right) => left.order.localeCompare(right.order));
  return Object.fromEntries(ordered.map(({ name }, index) => [name, `Model ${String.fromCharCode(65 + index)}`]));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function sanitizeEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return `${url.origin}${url.pathname}`;
  } catch { return "invalid-endpoint"; }
}

export function renderMarkdown(report) {
  const casesById = new Map((report.cases ?? []).map((benchmarkCase) => [benchmarkCase.id, benchmarkCase]));
  const lines = [
    "# Bilayer Model Benchmark",
    "",
    `- Generated: ${report.generatedAt}`,
    `- Mode: ${report.mode}`,
    `- Requests: ${report.execution.plannedRequests} / cap ${report.execution.maxRequests}; serial, no retries`,
    "- Semantic quality: **manual blind review required**. Automated gates only cover the task-specific response contract.",
    "",
    "## Candidates",
    "",
    "| Anonymous model | Passed / cases | Eligible | Median / P95 ms | Input / output tokens | Estimated cost | Manual score |",
    "|---|---:|:---:|---:|---:|---:|---|"
  ];
  for (const candidate of report.candidates) {
    const input = candidate.usageTotals.inputTokens;
    const output = candidate.usageTotals.outputTokens;
    const tokenSummary = `${input.known} (${input.unknown} unknown) / ${output.known} (${output.unknown} unknown)`;
    const cost = candidate.estimatedCost ? `${candidate.estimatedCost.amount.toPrecision(4)} ${candidate.estimatedCost.currency}` : "unknown";
    lines.push(`| ${md(candidate.blindLabel)} | ${candidate.passedCases} / ${candidate.cases} | ${candidate.qualityEligible ? "yes" : "no"} | ${candidate.latencyMs.median ?? "unknown"} / ${candidate.latencyMs.p95 ?? "unknown"} | ${tokenSummary} | ${cost} | _____ |`);
  }
  lines.push("", "## Anonymous output review sheet", "");
  const labels = new Map((report.blindReviewKey ?? []).map(({ name, label }) => [name, label]));
  for (const run of report.runs) {
    const benchmarkCase = casesById.get(run.caseId);
    lines.push(`### ${md(labels.get(run.candidate) ?? "Unknown model")} · ${md(run.caseId)}`, "", `- Contract: ${run.contractValid ? "pass" : `fail (${md(run.failure ?? "unknown")})`}`,
      `- Task: ${md(run.task)}`,
      ...(run.task === "annotation" ? [`- Selected spans: ${run.selectedSpanCount ?? "unavailable"}`] : []),
      `- Latency: ${run.durationMs} ms`,
      `- Usage: ${run.usage ? `${run.usage.inputTokens ?? "?"} input / ${run.usage.outputTokens ?? "?"} output / ${run.usage.totalTokens ?? "?"} total` : "unknown"}`,
      `- Estimated cost: ${run.estimatedCost ? `${run.estimatedCost.amount.toPrecision(4)} ${run.estimatedCost.currency}` : "unknown"}`,
      "", "**Input cues**");
    for (const item of benchmarkCase?.message?.items ?? []) {
      lines.push(`- ${md(item.id)}: ${md(item.text ?? item.body)}`);
      if (benchmarkCase.task === "annotation") {
        if (item.contextBefore?.length) lines.push(`  - Context before: ${item.contextBefore.map(md).join(" / ")}`);
        if (item.contextAfter?.length) lines.push(`  - Context after: ${item.contextAfter.map(md).join(" / ")}`);
        for (const span of item.spans ?? []) {
          lines.push(`  - ${md(span.surface)} [${span.start}, ${span.end}): ${span.candidates.map((candidate) => `${md(candidate.id)} → ${md(candidate.reading)}`).join("; ")}`);
        }
      }
    }
    if (benchmarkCase?.message?.contextBefore?.length) {
      lines.push("", `**Context before:** ${benchmarkCase.message.contextBefore.map(md).join(" / ")}`);
    }
    if (benchmarkCase?.message?.contextAfter?.length) {
      lines.push("", `**Context after:** ${benchmarkCase.message.contextAfter.map(md).join(" / ")}`);
    }
    if (benchmarkCase?.rubric?.length) {
      lines.push("", "**Review rubric**");
      for (const item of benchmarkCase.rubric) lines.push(`- ${md(item)}`);
    }
    lines.push("", `- Output: ${run.outputItems ? md(JSON.stringify(run.outputItems)) : "unavailable"}`, "");
  }
  lines.push("## Shared-contract guard checks", "");
  for (const guard of report.contractGuards) {
    lines.push(`- ${md(guard.id)} (${md(guard.task)}): ${guard.passed ? "pass" : "FAIL"}; ${guard.observedOk ? "accepted" : `rejected (${md(guard.observedReason ?? "unknown")})`}`);
  }
  lines.push("", "## Interpretation", "", report.interpretation.reason, "",
    "`qualityEligible` only means every synthetic response passed the production contract for its task. It is not a quality ranking.", "");
  return lines.join("\n");
}

function md(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("|", "\\|").replaceAll("\n", "<br>").replaceAll("`", "\\`");
}

function outputBase(options) {
  if (options.resume) return resolve(options.resume);
  if (options.output) return resolve(options.output);
  return resolve(ROOT, "build/model-benchmark", new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-"));
}

async function saveReport(report, basePath) {
  await mkdir(dirname(basePath), { recursive: true });
  await writeAtomic(`${basePath}.json`, `${JSON.stringify(report, null, 2)}\n`);
  await writeAtomic(`${basePath}.md`, renderMarkdown(report));
  return [`${basePath}.json`, `${basePath}.md`];
}

async function writeAtomic(path, contents) {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, contents, { mode: 0o600 });
  await rename(temporary, path);
}

function printHelp() {
  return [
    "Bilayer model benchmark",
    "",
    "  tsx scripts/model-benchmark.mjs --offline [--output /path/report-base]",
    "  BILAYER_BENCHMARK_CANDIDATES='[...]' tsx scripts/model-benchmark.mjs --live [options]",
    "",
    "Options: --offline | --live, --output BASE, --resume BASE, --max-requests 1..500 (default 24), --timeout-ms 1000..90000 (default 20000)",
    "Live candidates are JSON objects with name, endpoint, model, credentialEnv, and optional pricing.",
    "Credentials are read only from the named environment variables; requests are serial and are never retried.",
    "--resume BASE resumes only unattempted candidate/case pairs from BASE.checkpoint.json; completed failures are not retried.",
    "Fingerprinting includes the complete benchmark fixture digest and shared contract version/source hash.",
    "The Markdown report omits the identity key; the JSON report is not blind and keeps candidate identities for reproducibility.",
    "See CONTRIBUTING.md#model-benchmark for report limits and the live evaluation procedure."
  ].join("\n");
}

async function main(argv = process.argv.slice(2), environment = process.env) {
  const options = parseArgs(argv);
  if (options.help) { process.stdout.write(`${printHelp()}\n`); return 0; }
  let resumeReport = null;
  if (options.resume) {
    try { resumeReport = JSON.parse(await readFile(`${resolve(options.resume)}.checkpoint.json`, "utf8")); }
    catch { throw new Error("benchmark_checkpoint_missing_or_invalid"); }
  }
  const mode = options.mode ?? resumeReport?.mode;
  if (!mode) throw new Error("choose_explicitly_between_--offline_and_--live");
  const candidates = mode === "offline" ? undefined : loadCandidates(environment);
  const basePath = outputBase(options);
  const abortController = new AbortController();
  const interrupt = () => abortController.abort();
  process.once("SIGINT", interrupt);
  let report;
  try {
    report = await runBenchmark({ mode, candidates, maxRequests: options.maxRequests, timeoutMs: options.timeoutMs,
      signal: abortController.signal, resumeReport,
      onProgress: (progress) => writeAtomic(`${basePath}.checkpoint.json`, `${JSON.stringify(progress)}\n`) });
  } finally {
    process.off("SIGINT", interrupt);
  }
  const files = await saveReport(report, basePath);
  process.stdout.write(`Benchmark ${report.interrupted ? "interrupted" : "complete"} (${mode}; ${report.execution.plannedRequests} requests planned).\n${files.join("\n")}\n`);
  if (mode === "offline") process.stdout.write("Offline fixtures validate report plumbing only; no model was ranked.\n");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`Benchmark stopped: ${error?.message ?? "unknown_error"}\n`);
    process.exitCode = 1;
  });
}
