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
  const prompt = contract.LINE_PROMPT_CONTRACT;
  assert.equal(prompt.split("\n").length, 7);
  for (const phrase of ["contextBefore", "每个期待 id", "Markdown", "两个字符 \\n", "实际制表符", "不因某条 cue", "目标语言", "输入 items 的顺序"]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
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
