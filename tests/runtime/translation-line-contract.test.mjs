import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await loadModuleGraph({
  modules: {
    contract: new URL("../../extension/src/background/translation_line_contract.ts", import.meta.url),
    normalizer: new URL("../../extension/src/background/translation_response_normalizer.ts", import.meta.url),
    limits: new URL("../../extension/src/translationBlockLimits.ts", import.meta.url),
  },
});
const contract = graph.modules.contract;
const normalizer = graph.modules.normalizer;
const limits = graph.modules.limits;


function chunksAt(text, cuts) {
  const points = [0, ...new Set(cuts.filter((cut) => cut > 0 && cut < text.length))].sort((a, b) => a - b);
  points.push(text.length);
  return points.slice(0, -1).map((start, index) => text.slice(start, points[index + 1]));
}

function feed(parser, chunks) {
  return chunks.flatMap((chunk) => parser.push(chunk).lines);
}

test("exposes the stage A limits and the seven-part line prompt contract", () => {
  assert.equal(limits.MAX_BLOCK_ITEMS, 100);
  assert.equal(limits.MAX_BLOCK_SOURCE_CHARS, 4000);
  assert.equal(limits.MAX_BLOCK_REQUEST_BYTES, 40000);
  assert.equal(limits.FIRST_BLOCK_MAX_ITEMS, 20);
  assert.equal(contract.LINE_CONTRACT_VERSION, "line-v2");
  assert.equal(contract.CACHE_SEMANTIC_VERSION, "line-v2");
  assert.equal(contract.WIRE_PROTOCOL_VERSION, "sentinel-v1");
  const prompt = contract.LINE_PROMPT_CONTRACT;
  assert.equal(prompt.split("\n").length, 7);
  for (const phrase of ["contextBefore", "每个期待 id", "[[s9]]", "[[42]]", "严禁重新编号", "Markdown", "两个字符 \\n", "实际制表符", "不因某条 cue", "目标语言", "输入 items 的顺序"]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
  assert.equal(prompt.includes("[[c1]]"), false);
  assert.equal(prompt.includes("c1"), false);
  assert.equal(prompt.includes("<id>"), false);
  assert.equal(prompt.includes("<纯文本译文>"), false);
});

test("round-trips newline, quotes, full-width quotes and backslashes while tabs become spaces", () => {
  const text = '普通"引号”与全角“引号”\\path\n第二\t列';
  const wire = contract.encodeWireText(text);
  assert.equal(wire.includes("\n"), false);
  assert.equal(contract.decodeWireText("\\path"), "\\path");
  assert.equal(contract.decodeWireText(wire), text.replaceAll("\t", " "));
  assert.deepEqual(JSON.parse(JSON.stringify(contract.decodeWireLine(`17\t${wire}`))), { id: "17", text: text.replaceAll("\t", " ") });
  assert.deepEqual(JSON.parse(JSON.stringify(contract.decodeWireLine("17\t甲\t乙"))), { id: "17", text: "甲 乙" });
  // wire 中的双反斜线与「反斜线+非 n 字符」是模型原样字符，只有独立的 \\n 标记还原为 LF。
  const wireText = "C:" + "\\\\" + "dir" + "\\n" + "\\x";
  const expectedText = "C:" + "\\\\" + "dir" + "\n" + "\\x";
  assert.deepEqual(JSON.parse(JSON.stringify(contract.decodeWireLine(`17\t${wireText}`))), {
    id: "17", text: expectedText,
  });
  assert.equal(contract.decodeWireLine("\t正文"), null);
  assert.equal(contract.decodeWireLine("17 正文"), null);
});

test("keeps partial string chunks, escaped newline and CRLF boundaries until a real LF", () => {
  const first = contract.encodeWireLine("17", "全角😀“引号”\\path\n第二");
  const second = contract.encodeWireLine("42", "尾行");
  const payload = `${first}\r\n${second}`;
  const slash = first.indexOf("\\n");
  const emoji = first.indexOf("😀");
  const tab = first.indexOf("\t");
  const carriageReturn = payload.indexOf("\r");
  const parser = new contract.IncrementalLineParser();
  const lines = feed(parser, chunksAt(payload, [emoji + 1, slash + 1, tab, tab + 1, carriageReturn + 1, carriageReturn + 2]));
  assert.deepEqual(JSON.parse(JSON.stringify(lines)), [first]);
  assert.deepEqual(JSON.parse(JSON.stringify(parser.finish().lines)), [second]);
});

test("finish emits a non-empty tail and overflow terminates with an explicit reason", () => {
  const tail = new contract.IncrementalLineParser();
  assert.deepEqual(JSON.parse(JSON.stringify(tail.push(contract.encodeWireLine("108", "尾行")).lines)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(tail.finish().lines)), [contract.encodeWireLine("108", "尾行")]);
  const line = new contract.IncrementalLineParser({ maxLineBytes: 4 });
  assert.equal(line.push("12345\n").reason, "line_too_large");
  const carry = new contract.IncrementalLineParser({ maxCarryBytes: 4 });
  assert.equal(carry.push("12345").reason, "carry_too_large");
  assert.equal(carry.push("108\t正文").reason, "carry_too_large");
});

test("accepts valid ids in any order and isolates malformed, unknown, duplicate, empty and untranslated rows", () => {
  const accumulator = new contract.LineAccumulator({
    expectedIds: ["17", "42", "108"],
    items: [
      { id: "17", text: "そんなことはもう言わないでください" },
      { id: "42", text: "你好" },
      { id: "108", text: "今日はいい天気ですね" },
    ],
    sourceLanguage: "ja",
    targetLanguage: "zh-Hans",
  });
  assert.equal(accumulator.accept("bad row").kind, "malformed");
  assert.equal(accumulator.accept(contract.encodeWireLine("999", "未知")).kind, "unknown_id");
  assert.equal(accumulator.accept(contract.encodeWireLine("108", " \t ")).kind, "empty");
  assert.equal(accumulator.accept(contract.encodeWireLine("17", "そんなことはもう言わないでください")).kind, "untranslated");
  assert.deepEqual(JSON.parse(JSON.stringify(accumulator.accept(contract.encodeWireLine("42", "你好。")))), { kind: "accepted", id: "42", text: "你好。" });
  assert.equal(accumulator.accept(contract.encodeWireLine("42", "第二次")).kind, "duplicate_id");
  assert.equal(accumulator.accept(contract.encodeWireLine("108", "今天天气很好。")).kind, "accepted");
  assert.equal(accumulator.accept(contract.encodeWireLine("17", "别再说这种话了。")).kind, "accepted");
  assert.deepEqual(JSON.parse(JSON.stringify(accumulator.getState())), {
    acceptedIds: ["17", "42", "108"],
    missingIds: [],
    accepted: [
      { id: "17", text: "别再说这种话了。" },
      { id: "42", text: "你好。" },
      { id: "108", text: "今天天气很好。" },
    ],
    counts: { accepted: 3, malformed: 1, unknown_id: 1, duplicate_id: 1, empty: 1, untranslated: 1 },
    outOfOrder: 1,
  });
});

test("untranslated判定 lives only in the line contract and rejects a copied Japanese source line", async () => {
  assert.equal(contract.isUntranslatedJapanese("そんなことはもう言わないでください", "そんなことはもう言わないでください"), true);
  assert.equal(contract.isUntranslatedJapanese("そんなことはもう言わないでください", "别再说那种话了。"), false);
  // 同一行合同里逐行判定：抄回原文只让该 cue 进入缺口，其余行照常接受。
  const accumulator = new contract.LineAccumulator({ expectedIds: ["17", "18"],
    items: [{ id: "17", text: "そんなことはもう言わないでください" }, { id: "18", text: "雨が止んだ。" }],
    sourceLanguage: "ja", targetLanguage: "zh-Hans" });
  assert.equal(accumulator.accept("17\tそんなことはもう言わないでください").kind, "untranslated");
  assert.equal(accumulator.accept("18\t雨停了。").kind, "accepted");
});
test("source character limits count Unicode code points, including supplementary Han and emoji", () => {
  assert.equal(limits.countSourceCharacters("猫😀𠮷e\u0301"), 5);
  assert.equal(limits.countSourceCharacters("😀𠮷".repeat(2000)), 4000);
});
const plain = (value) => JSON.parse(JSON.stringify(value));

test("unwraps one markdown fence and leaves normal tab lines untouched", () => {
  const expected = new Set(["17", "42"]);
  assert.deepEqual(plain(normalizer.normalizeResponseText("```json\n17\t甲\n42\t乙\n```", expected)), { lines: ["17\t甲", "42\t乙"], dropped: 0 });
  assert.deepEqual(plain(normalizer.normalizeResponseText("17\t甲\n42\t乙", expected)), { lines: ["17\t甲", "42\t乙"], dropped: 0 });
  assert.deepEqual(plain(normalizer.normalizeResponseLine("17\t甲", expected)), { wire: "17\t甲", dropped: false });
});

test("extracts wire rows from array, items, translations and single-object JSON wrappers", () => {
  const expected = new Set(["17", "42", "108"]);
  const array = normalizer.normalizeResponseText(JSON.stringify([{ id: "42", text: "乙" }, { id: 17, text: "甲" }, { id: "999", text: "未知" }]), expected);
  assert.deepEqual(plain(array.lines), ["17\t甲", "42\t乙"]);
  assert.equal(array.dropped, 1);
  assert.deepEqual(plain(normalizer.normalizeResponseText(JSON.stringify({ items: [{ index: 108, translation: "丙" }] }), expected).lines), ["108\t丙"]);
  assert.deepEqual(plain(normalizer.normalizeResponseText(JSON.stringify({ translations: [{ ID: "17", target: "甲" }] }), expected).lines), ["17\t甲"]);
  assert.deepEqual(plain(normalizer.normalizeResponseText(JSON.stringify({ id: "42", text: "乙" }), expected).lines), ["42\t乙"]);
});

test("rebuilds wire lines from colon, pipe, multi-space and numbered list prefixes", () => {
  const expected = new Set(["17", "42", "108"]);
  for (const [line, id, text] of [["17: 甲", "17", "甲"], ["17：甲", "17", "甲"], ["17 | 甲", "17", "甲"],
    ["17   甲", "17", "甲"], ["- 42: 乙", "42", "乙"], ["1. 108 丙", "108", "丙"]]) {
    assert.deepEqual(plain(normalizer.normalizeResponseLine(line, expected)), { wire: `${id}\t${text}`, dropped: false }, line);
  }
});

test("strips only paired wrapping quotes and bold markers, leaving body punctuation unchanged", () => {
  const expected = new Set(["17", "42", "108"]);
  assert.equal(normalizer.normalizeResponseLine("17: “你好。”", expected).wire, "17\t你好。");
  assert.equal(normalizer.normalizeResponseLine("42: **别走。**", expected).wire, "42\t别走。");
  assert.equal(normalizer.normalizeResponseLine("108: 他说“好”就行", expected).wire, "108\t他说“好”就行");
});

test("removes BOM and zero-width marks and normalizes CRLF before parsing", () => {
  const expected = new Set(["17", "42"]);
  assert.deepEqual(plain(normalizer.normalizeResponseText("\uFEFF17\t甲\r\n\u200B42\t乙\r\n", expected)), { lines: ["17\t甲", "42\t乙"], dropped: 0 });
});

test("drops explanation lines while an unknown tab id still reaches the accumulator as unknown_id", () => {
  const expected = new Set(["17", "42"]);
  const result = normalizer.normalizeResponseText("以下是译文：\n17\t甲\n999\t未知\n42: 乙", expected);
  assert.deepEqual(plain(result.lines), ["17\t甲", "999\t未知", "42\t乙"]);
  assert.equal(result.dropped, 1);
  assert.equal(contract.decodeWireLine(result.lines[1]).id, "999");
});

test("extracts wire rows from id-keyed object maps, dropping unknown keys, empty and non-string values", () => {
  const expected = new Set(["17", "42", "108"]);
  // 顶层映射按期待 id 顺序产出，与 JSON 键顺序无关。
  assert.deepEqual(plain(normalizer.normalizeResponseText(JSON.stringify({ "42": "乙", "17": "甲" }), expected).lines), ["17\t甲", "42\t乙"]);
  assert.deepEqual(plain(normalizer.normalizeResponseText(JSON.stringify({ translations: { "108": "丙" } }), expected).lines), ["108\t丙"]);
  const nested = normalizer.normalizeResponseText(JSON.stringify({ items: { "17": "甲", "999": "未知", "42": "", "108": 5 } }), expected);
  assert.deepEqual(plain(nested.lines), ["17\t甲"]);
  assert.equal(nested.dropped, 3);
  // 混入未知键仍按映射处理，未知键只计丢弃，不误收。
  const mixed = normalizer.normalizeResponseText(JSON.stringify({ "17": "甲", "999": "未知" }), expected);
  assert.deepEqual(plain(mixed.lines), ["17\t甲"]);
  assert.equal(mixed.dropped, 1);
});

function runExtractor(raw, expectedIds, chunkCuts = [], options = {}) {
  const extractor = normalizer.createResponseExtractor(expectedIds, options);
  const events = [];
  const chunks = chunkCuts.length ? chunksAt(raw, chunkCuts) : [raw];
  for (const chunk of chunks) {
    const step = extractor.push(chunk);
    assert.equal(step.terminated, false);
    events.push(...step.events);
  }
  const tail = extractor.finish();
  assert.equal(tail.terminated, false);
  events.push(...tail.events);
  return events;
}

test("sentinel state machine handles inline and per-line [[id]] and <id> across split chunks", () => {
  const cases = [
    {
      ids: ["12", "13", "14"],
      raw: "[[12]] 你好。 [[13]] 保持镇定。 [[14]] 再见。",
      expected: ["12\t你好。", "13\t保持镇定。", "14\t再见。"],
    },
    {
      ids: ["c1", "c2", "c3", "c4"],
      raw: "<c1> 你好。 <c2> 保持镇定。 <c3> 我们应该离开了。 <c4> 没人注意到。",
      expected: ["c1\t你好。", "c2\t保持镇定。", "c3\t我们应该离开了。", "c4\t没人注意到。"],
    },
    {
      ids: ["12", "13", "14"],
      raw: "[[12]]\t你好。\n- [[13]]: 保持镇定。\n[[14]] 再见。",
      expected: ["12\t你好。", "13\t保持镇定。", "14\t再见。"],
    },
    {
      ids: ["12", "13"],
      raw: "以下是译文：\n```\n[[12]] 你好。\n[[13]] 再见。\n```\n",
      expected: ["12\t你好。", "13\t再见。"],
    },
  ];
  for (const { ids, raw, expected } of cases) {
    assert.deepEqual(
      runExtractor(raw, ids).filter((e) => e.kind === "wire").map((e) => e.wire),
      expected,
      `non-streaming: ${raw}`,
    );
    // 逐字符切片验证跨分片哨兵前缀保护
    const everyChar = Array.from({ length: raw.length - 1 }, (_, i) => i + 1);
    assert.deepEqual(
      runExtractor(raw, ids, everyChar).filter((e) => e.kind === "wire").map((e) => e.wire),
      expected,
      `streaming char-by-char: ${raw}`,
    );
  }
});

test("sentinel state machine holds back 1 item and rejects both sides of a gap or truncated tail", () => {
  const middleGap = "[[12]] 你好。 保持镇定。 [[14]] 我们应该离开了。 [[15]] 没人注意到。";
  const middleEvents = runExtractor(middleGap, ["12", "13", "14", "15"], [1, 3, 6, 15, 22]);
  assert.deepEqual(
    plain(middleEvents),
    [
      { kind: "missing_line", id: "12" },
      { kind: "wire", wire: "14\t我们应该离开了。" },
      { kind: "wire", wire: "15\t没人注意到。" },
    ],
  );

  // 流式未收到下一哨兵前，上一条不提前推送
  const live = normalizer.createResponseExtractor(["12", "13", "14"]);
  assert.deepEqual(plain(live.push("[[12]] 你好。").events), []);
  assert.deepEqual(plain(live.push("[[13]] 保持镇定。").events), [{ kind: "wire", wire: "12\t你好。" }]);
  // 结尾缺号（缺少 14）：最后收到的 13 发专用 missing_line 事件
  assert.deepEqual(plain(live.finish().events), [{ kind: "missing_line", id: "13" }]);
});

test("boundaryIds and unknown [[...]] sentinels prevent raw sentinel leakage during repair and extra tail output", () => {
  const repair = "[[12]] 你好。\n[[13]] 稳住。\n[[14]] 我们该走了。\n[[15]] 没人注意到。";
  const repairEvents = runExtractor(repair, ["12", "13"], [4, 12, 20, 26], { boundaryIds: ["12", "13", "14", "15"] });
  assert.deepEqual(
    repairEvents.filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t你好。", "13\t稳住。"],
  );

  const extra = "[[12]] 你好。 [[13]] 稳住。 [[16]] 多出来的。";
  const extraEveryChar = Array.from({ length: extra.length - 1 }, (_, i) => i + 1);
  const extraEvents = runExtractor(extra, ["12", "13"], extraEveryChar);
  assert.deepEqual(
    extraEvents.filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t你好。", "13\t稳住。"],
  );
});

test("strips closing tags, truncates tail commentary/fences, and preserves dialogue quotes in sentinel path", () => {
  const raw = "[[12]] 「行くぞ」[[/12]] 额外说明\n[[13]] \"Go\"</13> 注释\n[[14]] 没人注意到。\n\nNote: translated naturally.";
  const events = runExtractor(raw, ["12", "13", "14"]);
  assert.deepEqual(
    events.filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t「行くぞ」", "13\t\"Go\"", "14\t没人注意到。"],
  );

  const fencedTail = "[[12]] 你好。\n[[13]] 没人注意到。\n```\n说明文本";
  assert.deepEqual(
    runExtractor(fencedTail, ["12", "13"]).filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t你好。", "13\t没人注意到。"],
  );
});

test("skips <think>...</think> across split chunks and handles duplicate sentinels non-destructively", () => {
  const withThink = '<think>Consider [[12]] Hello，译成“你好”</think>\n[[12]] 你好。\n[[13]] 再见。';
  const cuts = Array.from({ length: withThink.length - 1 }, (_, i) => i + 1);
  assert.deepEqual(
    runExtractor(withThink, ["12", "13"], cuts).filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t你好。", "13\t再见。"],
  );

  const unclosedThink = "[[12]] 你好。\n[[13]] 再见。<THINK>unfinished [[14]] leaked";
  assert.deepEqual(
    runExtractor(unclosedThink, ["12", "13"]).filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t你好。", "13\t再见。"],
  );

  // 重复哨兵：封口前一条，等下一编号到了再确认，不发 merged_line。
  const dupConfirmed = runExtractor("[[12]] 第一版。\n[[12]] 重复干扰。\n[[13]] 稳住。", ["12", "13"]);
  assert.deepEqual(plain(dupConfirmed), [
    { kind: "duplicate_sentinel", id: "12" },
    { kind: "wire", wire: "12\t第一版。" },
    { kind: "wire", wire: "13\t稳住。" },
  ]);

  // 重复哨兵且后续编号没到：结尾发 missing_line 等待补译。
  const dupMissing = runExtractor("[[12]] 第一版。\n[[12]] 重复干扰。", ["12", "13"]);
  assert.deepEqual(plain(dupMissing), [
    { kind: "duplicate_sentinel", id: "12" },
    { kind: "missing_line", id: "12" },
  ]);
});

test("fallback merged-line detection catches 2-cue and edge pairs without rejecting numeric lists or dates", () => {
  // 2 条批处理同行粘连
  assert.deepEqual(
    plain(runExtractor("12 第一句。 13 第二句。", ["12", "13"])),
    [{ kind: "merged_line", id: "12" }],
  );
  // 4 条批处理前两条或最后两条挤在一行
  assert.deepEqual(
    plain(runExtractor("12 第一句。 13 第二句。\n14 第三句。\n15 第四句。", ["12", "13", "14", "15"])),
    [
      { kind: "merged_line", id: "12" },
      { kind: "wire", wire: "14\t第三句。" },
      { kind: "wire", wire: "15\t第四句。" },
    ],
  );
  assert.deepEqual(
    plain(runExtractor("12 第一句。\n13 第二句。\n14 第三句。 15 第四句。", ["12", "13", "14", "15"])),
    [
      { kind: "wire", wire: "12\t第一句。" },
      { kind: "wire", wire: "13\t第二句。" },
      { kind: "merged_line", id: "14" },
    ],
  );
  // 枚举与日期单位不误拒
  assert.deepEqual(
    runExtractor("12 今天 13、14、15 号都行。\n13 好的。\n14 没问题。\n15 收到。", ["12", "13", "14", "15"])
      .filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t今天 13、14、15 号都行。", "13\t好的。", "14\t没问题。", "15\t收到。"],
  );
});

test("fallback path streams unbracketed lines, blocks merged same-line records and spares body digits", () => {
  // 无哨兵逐行仍可流式上屏
  const streaming = normalizer.createResponseExtractor(["12", "13"]);
  assert.deepEqual(plain(streaming.push("12 你好。\n").events), [{ kind: "wire", wire: "12\t你好。" }]);
  assert.deepEqual(plain(streaming.push("13 保持镇定。").events), []);
  assert.deepEqual(plain(streaming.finish().events), [{ kind: "wire", wire: "13\t保持镇定。" }]);

  // 同行无括号粘连（空格 / TAB 均须拒收）
  const mergedSpace = runExtractor("c1 你好。 c2 保持镇定。 c3 我们应该离开了。 c4 没人注意到。", ["c1", "c2", "c3", "c4"]);
  assert.deepEqual(plain(mergedSpace), [{ kind: "merged_line", id: "c1" }]);
  const mergedTab = runExtractor("c1\t你好。 c2 保持镇定。 c3 我们应该离开了。 c4 没人注意到。", ["c1", "c2", "c3", "c4"]);
  assert.deepEqual(plain(mergedTab), [{ kind: "merged_line", id: "c1" }]);

  // 正文含数字不误伤
  const bodyDigits = runExtractor(
    "12 今天买了 13 个苹果。\n13 很好吃。\n14 明天再买。\n15 好的。",
    ["12", "13", "14", "15"],
  );
  assert.deepEqual(
    bodyDigits.filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t今天买了 13 个苹果。", "13\t很好吃。", "14\t明天再买。", "15\t好的。"],
  );
});

test("extractor falls back to whole-payload JSON only when zero lines were emitted", () => {
  const jsonEvents = runExtractor('```json\n{"12":"甲","13":"乙"}\n```', ["12", "13"]);
  assert.deepEqual(
    jsonEvents.filter((e) => e.kind === "wire").map((e) => e.wire),
    ["12\t甲", "13\t乙"],
  );
});
