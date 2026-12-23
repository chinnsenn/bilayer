import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph, prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import {
  annotationResponse, annotationSender, createWorker, providerResponse, testProvider,
} from "./helpers/translationWorkerHarness.mjs";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const extensionRoot = join(projectRoot, "extension");
const candidatesGraph = await prepareModuleGraph({
  modules: { candidates: join(extensionRoot, "src/background/japanese_candidates.ts") },
});
const { modules: contractModules } = await loadModuleGraph({
  modules: { contract: new URL("../../extension/src/background/japanese_annotation_contract.ts", import.meta.url) },
});
const { modules: lineModules } = await loadModuleGraph({
  modules: { line: new URL("../../extension/src/background/translation_line_contract.ts", import.meta.url) },
});
const capacityGraph = await prepareModuleGraph({
  modules: { capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url) },
});
const schedulerGraph = await prepareModuleGraph({
  modules: { scheduler: new URL("../../extension/src/content/japaneseAnnotationScheduler.ts", import.meta.url) },
});
const flush = async () => {
  for (let round = 0; round < 2; round++) await new Promise((resolve) => setImmediate(resolve));
};
const contract = contractModules.contract;
const lineContract = lineModules.line;

// 只读包内词典：与 japanese-candidates.test.mjs 相同的加载装置，不访问网络。
const runtime = { runtime: { getURL: (path) => `bilayer-extension://${path}` } };
const readLexicon = (url) => Promise.resolve(
  new Response(readFileSync(join(extensionRoot, String(url).replace("bilayer-extension://", ""))), { status: 200 }));
const candidateService = candidatesGraph.run({ crypto: webcrypto, browser: runtime })
  .modules.candidates.create({ runtime, fetchImpl: readLexicon, cryptoImpl: webcrypto });

async function candidateRow(text, id = "line", bodyVersion = "body-v1") {
  const batch = await candidateService.getCandidateBatch([{ id, bodyVersion, text }]);
  assert.equal(batch.ok, true, JSON.stringify(batch.reason));
  return { id, body: text, bodyVersion, contextBefore: [], contextAfter: [], spans: batch.rows[0].spans };
}

/** 从真实候选快照里按 surface+reading 生成一个合法选择。 */
function selectionOf(row, surface, reading) {
  const span = row.spans.find((entry) => entry.surface === surface
    && entry.candidates.some((candidate) => candidate.reading === reading));
  assert.ok(span, `候选快照缺少 ${surface}/${reading}`);
  const candidate = span.candidates.find((entry) => entry.reading === reading);
  return { occurrenceId: span.occurrenceId, candidateId: candidate.id };
}

const completion = (row, selections) => JSON.stringify({ items: [{ id: row.id, bodyVersion: row.bodyVersion, selections }] });

test("multi-reading and inflected surfaces accept any listed candidate: protocol validity cannot certify the right reading", async () => {
  // 合成语料：「生物」在词典中同时存在 せいぶつ / なまもの 两条读音。
  const biology = await candidateRow("生物");
  const readings = ["せいぶつ", "なまもの"];
  for (const reading of readings) {
    const verdict = contract.validateCompletionResponse(completion(biology, [selectionOf(biology, "生物", reading)]), [biology]);
    assert.equal(verdict.ok, true, reading);
    const materialized = contract.materializeSelections(biology, verdict.items[0].selections);
    assert.equal(materialized[0].reading, reading);
    assert.equal(materialized[0].surface, "生物");
  }
  // 协议层只能保证「选了快照里真实存在的候选」，语境正确（生物学 vs 食物）只能由模型负责：
  // 这里两条读音都被接受，就是这条边界的可判定证据，而不是语义准确率。
  const inflected = await candidateRow("食べさせられた");
  const eaten = contract.validateCompletionResponse(completion(inflected, [selectionOf(inflected, "食べ", "たべ")]), [inflected]);
  assert.equal(eaten.ok, true);
  // 活用（させられた）不改变候选快照：单个「食」的音读也是协议合法选择。
  const kanji = contract.validateCompletionResponse(completion(inflected, [selectionOf(inflected, "食", "しょく")]), [inflected]);
  assert.equal(kanji.ok, true);
  // 合法弃答：空 selections 是协议明确的弃答出口，不是失败。
  const abstain = contract.validateCompletionResponse(completion(inflected, []), [inflected]);
  assert.equal(abstain.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(abstain.items[0].selections)), []);
});

test("supplementary plane and variation-selector bodies keep UTF-16 span boundaries stable", async () => {
  // 「𠮷」是 U+20BB7（代理对占两个代码单元）：词典不含它，候选都从 UTF-16 偏移 2 之后开始。
  const yoshino = await candidateRow("𠮷野家で食事");
  assert.ok(yoshino.spans.every((span) => span.start >= 2));
  const pick = contract.validateCompletionResponse(completion(yoshino, [selectionOf(yoshino, "野家", "のや")]), [yoshino]);
  assert.equal(pick.ok, true);
  const materialized = contract.materializeSelections(yoshino, pick.items[0].selections);
  assert.equal(materialized[0].start, 2);
  assert.equal(materialized[0].end, 4);
  assert.equal("𠮷野家で食事".slice(2, 4), "野家");
  // 变体选择子是独立代码单元：选择只覆盖基础汉字，VS 留在 ruby 之外；协议不判定字素边界。
  const variation = await candidateRow("漢\uFE00字と𠮷");
  assert.ok(variation.spans.some((span) => span.surface === "漢" && span.start === 0 && span.end === 1));
  const pickHan = contract.validateCompletionResponse(completion(variation, [selectionOf(variation, "漢", "かん")]), [variation]);
  assert.equal(pickHan.ok, true);
  assert.equal(contract.materializeSelections(variation, pickHan.items[0].selections)[0].end, 1);
});

test("overlapping morphology candidates reject only overlapping selections", async () => {
  const weather = await candidateRow("今日はいい天気ですね");
  const wide = selectionOf(weather, "天気", "てんき");
  const inner = selectionOf(weather, "気", "き");
  const outerOnly = contract.validateCompletionResponse(completion(weather, [wide]), [weather]);
  assert.equal(outerOnly.ok, true);
  // 相邻（非重叠）的两个选择合法：今日的「今日」与「天気」。
  const adjacent = contract.validateCompletionResponse(completion(weather, [
    selectionOf(weather, "今日", "きょう"), wide,
  ]), [weather]);
  assert.equal(adjacent.ok, true);
  const overlapping = contract.validateCompletionResponse(completion(weather, [wide, inner]), [weather]);
  assert.equal(overlapping.reason, "selected_spans_overlap");
});

test("sparse long cues and a kana-only body stay within the annotation contract", async () => {
  // 稀疏：整句只有一个被注音的词，其余 span 全部不选也合法。
  const sparse = await candidateRow("突然ですが、明日の会議は中止です。よろしくお願いします。");
  const pick = contract.validateCompletionResponse(completion(sparse, [selectionOf(sparse, "会議", "かいぎ")]), [sparse]);
  assert.equal(pick.ok, true);
  assert.equal(contract.materializeSelections(sparse, pick.items[0].selections).length, 1);
  // 长 cue：接近服务上限（2000 代码单元）的合成正文仍能整行进入分片，不触发 oversized。
  const longBody = "あ".repeat(1600) + "生物";
  assert.ok(longBody.length < 2000 && longBody.length > 1500);
  const longRow = await candidateRow(longBody);
  const longPick = contract.validateCompletionResponse(completion(longRow, [selectionOf(longRow, "生物", "せいぶつ")]), [longRow]);
  assert.equal(longPick.ok, true);
  for (const apiKind of ["chat_completions", "responses"]) {
    const split = contract.splitRows([longRow], [], [], { model: "m", apiKind });
    assert.deepEqual(JSON.parse(JSON.stringify(split.oversized)), []);
    assert.equal(split.chunks.length, 1);
    assert.ok(split.sizes[0] <= split.maxBytes);
  }
  // 纯假名正文没有任何候选：候选层整体弃答，协议层没有可选项。
  const kanaBatch = await candidateService.getCandidateBatch([{ id: "kana", bodyVersion: "v", text: "こんにちは" }]);
  const kanaRow = kanaBatch.rows[0];
  assert.equal(kanaRow.status, "abstain");
  assert.equal(kanaRow.reason, "no_candidates");
  assert.deepEqual(JSON.parse(JSON.stringify(kanaRow.spans)), []);
});

test("the conservative ja→zh untranslated detector keeps its documented boundaries", async () => {
  const fixture = JSON.parse(readFileSync(new URL("../../cases/invalid-output/translation-untranslated-japanese.json", import.meta.url), "utf8"));
  // 仓库合成样本：破折号变化不影响 letterForm，整体抄回必须被判为 untranslated。
  for (const item of fixture.items) {
    const copied = fixture.response.choices[0].message.content.items.find((entry) => entry.id === item.id);
    assert.equal(lineContract.isUntranslatedJapanese(item.text, copied.text),
      fixture.expectedUntranslatedIds.includes(item.id), item.id);
  }
  // 保守边界：无法可靠判断时一律放行，宁可漏判也不误杀正常译文。
  const source = "そんなことはもう言わないでください";
  assert.equal(lineContract.isUntranslatedJapanese(source, source), true, "逐字抄回必须被判为漏译");
  const oneKanaSwapped = "そんなことはもう言わないでくださぃ";
  assert.equal(lineContract.isUntranslatedJapanese(source, oneKanaSwapped), true, "近似抄回（dice ≥ 0.85）同样判漏译");
  assert.equal(lineContract.isUntranslatedJapanese(source, "别再说这种话了。"), false);
  assert.equal(lineContract.isUntranslatedJapanese("雨が止んだ。", "雨が止んだ。"), false, "源句字母数不足 6，保守放行");
  assert.equal(lineContract.isUntranslatedJapanese("東京特許許可局", "東京特許許可局"), false, "无假名源句不判漏译");
  assert.equal(lineContract.isUntranslatedJapanese(source, "都会都会都会都会都会のですか"), false,
    "假名数达到下限但占比不足 0.3 的日文回声仍被保守放行");
});

test("an oversized cue body abstains alone while the rest of the batch still annotates", async () => {
  const http = [];
  const fetcher = async (_url, options) => {
    const parsed = JSON.parse(options.body);
    http.push(parsed);
    return providerResponse(annotationResponse(parsed));
  };
  const worker = createWorker(fetcher, {
    enabled: true, aiJapaneseRuby: true, aiProviderId: testProvider.id, providers: [testProvider],
  });
  const sender = annotationSender(4262);
  const prepares = [];
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run().modules.scheduler;
  const capacity = capacityGraph.run().modules.capacity.createTranslationDispatchCapacity();
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    async prepare(message) { const response = await worker(message, sender); prepares.push(response); return response; },
    async dispatch(message) { return worker(message, sender); },
    async cancel(message) { return worker(message, sender); },
  });
  const oversized = "生".repeat(2001);
  const rows = [
    { key: "short-a", body: "生物" },
    { key: "oversized", body: oversized },
    { key: "short-b", body: "今日" },
  ];
  try {
    scheduler.update({ enabled: true, visible: true, identity: "netflix:42:ja", contextKey: "netflix:42", rows });
    await vi.waitFor(() => assert.equal(prepares.length, 1), "prepare 未完成");
    const prepared = prepares[0];
    assert.equal(prepared.ok, true, "超长行只应让该行弃答，不得让整批 prepare 被拒");
    const abstained = prepared.items.filter((item) => item.status === "abstain");
    const pending = prepared.items.filter((item) => item.status === "pending");
    assert.equal(abstained.length, 1, "只有超长行弃答");
    assert.equal(abstained[0].reason, "cue_text_limit", "弃答原因必须稳定");
    assert.equal(pending.length, 2, "同批合法行仍进入 pending");
    const cueIds = prepared.dispatches.flatMap((plan) => plan.cueIds);
    assert.equal(cueIds.length, 2, "两条合法行共用一个 nonce");
    assert.equal(cueIds.includes(abstained[0].id), false, "超长行不进入任何 nonce");

    await vi.waitFor(() => assert.equal(http.length, 1), "合法行未派发");
    assert.equal(JSON.stringify(http[0]).includes(oversized), false, "超长正文不得进入付费请求");
    await vi.waitFor(() => {
      assert.ok(scheduler.decorate([{ text: "生物" }], () => "short-a")[0].annotations?.length);
      assert.ok(scheduler.decorate([{ text: "今日" }], () => "short-b")[0].annotations?.length);
    }, "同批合法行未注音");
    assert.equal(scheduler.decorate([{ text: oversized }], () => "oversized")[0].annotations, undefined);
    assert.equal(scheduler.status().failed, 1, "只有超长行记住合法弃答");

    // 合法弃答不重试、也不永久栅栏同批其他行：同一会话再次更新不产生新的 prepare 或付费请求。
    scheduler.update({ enabled: true, visible: true, identity: "netflix:42:ja", contextKey: "netflix:42", rows });
    await flush();
    assert.equal(prepares.length, 1);
    assert.equal(http.length, 1);
    assert.ok(scheduler.decorate([{ text: "生物" }], () => "short-a")[0].annotations?.length);
  } finally {
    scheduler.clear();
    capacity.dispose();
  }
});

test("a candidate-dense cue abstains alone instead of aborting the whole candidate batch", async () => {
  const dense = "東京特許許可局".repeat(30);
  const batch = await candidateService.getCandidateBatch([
    { id: "valid", bodyVersion: "v", text: "生物" },
    { id: "dense", bodyVersion: "v", text: dense },
  ]);
  const byId = new Map((batch.rows ?? []).map((row) => [row.id, row]));
  assert.equal(batch.ok, true, "候选密集只应让该 cue 弃答，不得整批返回 ok:false");
  assert.equal(byId.get("valid")?.status, "ready");
  assert.equal(byId.get("dense")?.status, "abstain");
  assert.equal(byId.get("dense")?.reason, "cue_span_limit");
  // 批次 span 预算也只弃答越界的 cue：前两条仍 ready，第三条以稳定原因弃答。
  const near = (id) => ({ id, bodyVersion: "v", text: "東京特許許可局".repeat(18) });
  const budget = await candidateService.getCandidateBatch([near("a"), near("b"), near("c")]);
  const budgetById = new Map((budget.rows ?? []).map((row) => [row.id, row]));
  assert.equal(budget.ok, true);
  assert.equal(budgetById.get("a")?.status, "ready");
  assert.equal(budgetById.get("b")?.status, "ready");
  assert.equal(budgetById.get("c")?.status, "abstain");
  assert.equal(budgetById.get("c")?.reason, "batch_span_limit");
});
