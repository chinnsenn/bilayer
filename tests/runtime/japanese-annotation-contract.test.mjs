import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const contractModule = (await loadModuleGraph({
  modules: { contract: new URL("../../extension/src/background/japanese_annotation_contract.ts", import.meta.url) }
})).modules.contract;
const contractFor = () => contractModule;
/** 契约校验只接收助手文本：Chat/Responses 信封由 dispatch 的协议适配剥离。 */
function completion(items) {
  return JSON.stringify({ items });
}
function row(id, body, spans, bodyVersion = "body-v1") { return { id, body, bodyVersion, contextBefore: [], contextAfter: [], spans }; }
function span(occurrenceId, start, end, surface, candidates = [
  { id: "ipadic:reading-a", reading: "せいぶつ", partOfSpeech: "名詞" },
  { id: "ipadic:reading-b", reading: "なまもの", partOfSpeech: "名詞" }
]) { return { occurrenceId, start, end, surface, candidates }; }

test("accepts only exact candidate identities and returns an explicit empty-selection abstention", () => {
  const contract = contractFor();
  const expected = [row("dup-a", "生物", [span("occurrence-a", 0, 2, "生物")]),
    row("dup-b", "生物", [span("occurrence-b", 0, 2, "生物")])];
  const accepted = contract.validateCompletionResponse(completion([
    { id: "dup-a", bodyVersion: "body-v1", selections: [{ occurrenceId: "occurrence-a", candidateId: "ipadic:reading-a" }] },
    { id: "dup-b", bodyVersion: "body-v1", selections: [] }
  ]), expected);
  assert.equal(accepted.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted.items[0].selections)), [
    { occurrenceId: "occurrence-a", candidateId: "ipadic:reading-a" }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted.items[1].selections)), []);
  assert.equal(contract.materializeSelections(expected[0], accepted.items[0].selections)[0].reading, "せいぶつ");
});

test("strips only one complete outer JSON markdown fence before strict selection validation", () => {
  const contract = contractFor();
  const expected = [row("line", "今日", [span("today", 0, 2, "今日", [
    { id: "today:kyo", reading: "きょう" }, { id: "today:konnichi", reading: "こんにち" }
  ])])];
  const payload = { items: [{ id: "line", bodyVersion: "body-v1", selections: [
    { occurrenceId: "today", candidateId: "today:kyo" }
  ] }] };
  const fenced = `\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;
  const accepted = contract.validateCompletionResponse(fenced, expected);
  assert.equal(accepted.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted.items[0].selections)), payload.items[0].selections);

  const trailingText = `\`\`\`json\n${JSON.stringify(payload)}\n\`\`\` extra`;
  assert.equal(contract.validateCompletionResponse(trailingText, expected).reason, "payload_not_json");
  assert.equal(contract.validateCompletionResponse("{", expected).reason, "payload_not_json");
  assert.equal(contract.validateCompletionResponse(JSON.stringify({ choices: [payload] }), expected).reason, "items_mismatch");
});

test("builds Responses instructions/input and Chat messages from one prompt contract", () => {
  const contract = contractFor();
  const rows = [row("probe-1", "生物", [span("occurrence-a", 0, 2, "生物")])];
  const parameters = { temperature: null, top_p: null, max_tokens: null };
  const responses = JSON.parse(contract.buildAnnotationRequestBody({ apiKind: "responses", model: "model",
    rows, contextBefore: [], contextAfter: [], parameters }));
  assert.equal(typeof responses.instructions, "string");
  assert.equal(typeof responses.input, "string");
  assert.equal("messages" in responses, false);
  assert.equal("temperature" in responses, false, "null 参数不发送，也不重新引入已删除的默认 temperature");
  assert.equal("stream" in responses, false, "共享非流式构造器省略 stream，等价于服务器默认 stream:false");
  assert.equal(JSON.parse(responses.input).items[0].id, "probe-1");

  const chat = JSON.parse(contract.buildAnnotationRequestBody({ apiKind: "chat_completions", model: "model",
    rows, contextBefore: [], contextAfter: [], parameters }));
  assert.deepEqual(chat.messages.map(({ role }) => role), ["system", "user"]);
  assert.equal("instructions" in chat, false);
  assert.equal("input" in chat, false);
  assert.equal(JSON.parse(chat.messages[1].content).items[0].body, "生物");
});

test("the same cue keeps occurrence-specific readings and rejects a candidate from a different span", () => {
  const contract = contractFor();
  const today = [
    { id: "ipadic:today-kyo", reading: "きょう", partOfSpeech: "名詞" },
    { id: "ipadic:today-konnichi", reading: "こんにち", partOfSpeech: "名詞" }
  ];
  const rowWithRepeatedSurface = row("one-cue", "今日今日", [
    span("today-first", 0, 2, "今日", today), span("today-second", 2, 4, "今日", today)
  ]);
  const accepted = contract.validateCompletionResponse(completion([{ id: "one-cue", bodyVersion: "body-v1", selections: [
    { occurrenceId: "today-first", candidateId: "ipadic:today-kyo" },
    { occurrenceId: "today-second", candidateId: "ipadic:today-konnichi" }
  ] }]), [rowWithRepeatedSurface]);
  assert.equal(accepted.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(contract.materializeSelections(rowWithRepeatedSurface, accepted.items[0].selections)
    .map(({ start, end, reading }) => [start, end, reading]))), [[0, 2, "きょう"], [2, 4, "こんにち"]]);

  const differentSurface = row("one-cue", "今日生物", [span("today", 0, 2, "今日", today), span("biology", 2, 4, "生物")]);
  const wrongSpanCandidate = contract.validateCompletionResponse(completion([{ id: "one-cue", bodyVersion: "body-v1", selections: [
    { occurrenceId: "biology", candidateId: "ipadic:today-kyo" }
  ] }]), [differentSurface]);
  assert.equal(wrongSpanCandidate.reason, "candidate_identity_mismatch");
});

test("rejects body/version changes, invented candidates, duplicate occurrences, and overlapping spans", () => {
  const contract = contractFor();
  const expected = [row("line", "生物生物", [span("first", 0, 2, "生物"), span("second", 2, 4, "生物")])];
  const invalid = [
    [{ id: "line", bodyVersion: "other", selections: [] }],
    [{ id: "line", bodyVersion: "body-v1", selections: [{ occurrenceId: "first", candidateId: "invented" }] }],
    [{ id: "line", bodyVersion: "body-v1", selections: [
      { occurrenceId: "first", candidateId: "ipadic:reading-a" }, { occurrenceId: "first", candidateId: "ipadic:reading-b" }
    ] }]
  ];
  for (const payload of invalid) assert.equal(contract.validateCompletionResponse(completion(payload), expected).ok, false);
  const overlapping = [row("line", "生物生物", [span("wide", 0, 4, "生物生物"), span("inner", 2, 4, "生物")])];
  assert.equal(contract.validateCompletionResponse(completion([{ id: "line", bodyVersion: "body-v1", selections: [
    { occurrenceId: "wide", candidateId: "ipadic:reading-a" }, { occurrenceId: "inner", candidateId: "ipadic:reading-a" }
  ] }]), overlapping).reason, "selected_spans_overlap");
});

test("one bad item does not reject the rest of the batch", () => {
  const contract = contractFor();
  const expected = [row("good", "生物", [span("good-span", 0, 2, "生物")]),
    row("bad", "生物", [span("bad-span", 0, 2, "生物")]),
    row("missing", "生物", [span("missing-span", 0, 2, "生物")])];
  const verdict = contract.validateCompletionResponse(completion([
    { id: "good", bodyVersion: "body-v1", selections: [{ occurrenceId: "good-span", candidateId: "ipadic:reading-a" }] },
    { id: "bad", bodyVersion: "body-v1", selections: [{ occurrenceId: "bad-span", candidateId: "invented" }] }
  ]), expected);
  assert.equal(verdict.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(verdict.items.map((entry) => entry.id))), ["good"]);
  assert.deepEqual(JSON.parse(JSON.stringify(verdict.rejected)), [
    { id: "bad", reason: "candidate_identity_mismatch" },
    { id: "missing", reason: "items_mismatch" }
  ]);
});

test("rejects invalid candidate spans at surrogate boundaries and non-Han text", () => {
  const contract = contractFor();
  const splitSurrogate = [row("line", "𠮷野", [span("broken", 0, 1, "\ud842")])];
  const invalidUnicode = completion([{ id: "line", bodyVersion: "body-v1", selections: [] }]);
  assert.equal(contract.validateCompletionResponse(invalidUnicode, splitSurrogate).reason, "candidate_snapshot_invalid");
  const kana = [row("line", "かな", [span("kana", 0, 2, "かな")])];
  assert.equal(contract.validateCompletionResponse(invalidUnicode, kana).reason, "candidate_snapshot_invalid");
});

test("splits by the exact serialized body of the selected api kind and isolates a row that cannot fit", () => {
  const contract = contractFor();
  const rows = [row("small", "生物", [span("small-span", 0, 2, "生物")]),
    row("large", "生物".repeat(800), [span("large-span", 0, 1600, "生物".repeat(800))])];
  const split = contract.splitRows(rows, [], [], { model: "model", apiKind: "chat_completions", maxBytes: 4000 });
  assert.deepEqual(JSON.parse(JSON.stringify(split.oversized)), ["large"]);
  assert.equal(split.chunks.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(split.chunks[0].map((entry) => entry.id))), ["small"]);
  assert.ok(split.sizes.every((size) => size <= 4000));

  const bytes = (apiKind, chunk) => new TextEncoder().encode(contract.buildAnnotationRequestBody({
    apiKind, model: "model", rows: chunk, contextBefore: [], contextAfter: [] })).byteLength;
  for (const apiKind of ["chat_completions", "responses"]) {
    const sized = contract.splitRows(rows.slice(0, 1), [], [], { model: "model", apiKind });
    assert.equal(sized.sizes[0], bytes(apiKind, rows.slice(0, 1)), apiKind);
  }
  assert.ok(bytes("responses", rows.slice(0, 1)) < bytes("chat_completions", rows.slice(0, 1)),
    "同一正文在 Responses 上更短，分片阈值必须按真实 apiKind 计算");
});
