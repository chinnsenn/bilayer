import { createTranslator } from "../../../../extension/src/i18n";
import { describe, expect, it } from "vitest";
import { buildSubtitleCards, parseRubySegments, subtitleCopyText } from "./subtitlePreview";

const { instance, t } = createTranslator();
instance.addResourceBundle("en", "translation", Object.fromEntries(["diagnosticsSourceLabel", "diagnosticsTargetLabel", "diagnosticsAnnotationLabel"].map((key) => [key, `${key}:{{p1}}`])));

const chat = (user: unknown, assistant: unknown) => ({
  request: { body: JSON.stringify({ messages: [{ role: "user", content: JSON.stringify(user) }] }) },
  response: { body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(assistant) } }] }) },
});

describe("parseRubySegments", () => {
  it("解析 {字|かな}、<ruby> 与 {字(かな)}", () => {
    expect(parseRubySegments("{漢字|かんじ}です")).toEqual([{ text: "漢字", reading: "かんじ" }, { text: "です" }]);
    expect(parseRubySegments("<ruby>空<rt>そら</rt></ruby>")).toEqual([{ text: "空", reading: "そら" }]);
    expect(parseRubySegments("{空(そら)}と海")).toEqual([{ text: "空", reading: "そら" }, { text: "と海" }]);
  });
});

describe("buildSubtitleCards", () => {
  it("翻译记录：按 id 对齐原文与译文", () => {
    const record = chat({ items: [{ id: "1", text: "Hello" }] }, { items: [{ id: "1", text: "你好" }] });
    expect(buildSubtitleCards(record)).toEqual([{ id: "1", source: [{ text: "Hello" }], target: [{ text: "你好" }] }]);
    expect(subtitleCopyText(record, t)).toBe("[#1]\ndiagnosticsSourceLabel:Hello\ndiagnosticsTargetLabel:你好");
  });
  it("注音记录：合法候选生成读音片段，非法候选整行退回纯文本", () => {
    const spans = [{ occurrenceId: "o1", surface: "空", start: 0, end: 1, candidates: [{ id: "c1", reading: "そら" }] }];
    const good = chat({ task: "select_japanese_reading_candidates", items: [{ id: "1", body: "空と海", spans }] }, { items: [{ id: "1", selections: [{ occurrenceId: "o1", candidateId: "c1" }] }] });
    expect(buildSubtitleCards({ ...good, task: "annotation" })[0].annotation).toEqual([{ text: "空", reading: "そら" }, { text: "と海" }]);
    const bad = chat({ task: "select_japanese_reading_candidates", items: [{ id: "1", body: "空と海", spans }] }, { items: [{ id: "1", selections: [{ occurrenceId: "o1", candidateId: "nope" }] }] });
    expect(buildSubtitleCards({ ...bad, task: "annotation" })[0].annotation).toEqual([{ text: "空と海" }]);
  });
});

describe("读音与注音的归属（承接已退役的旧页面测试）", () => {
  const side = (segs: Array<{ text: string; reading?: string }> | undefined) => (segs ?? []).filter((s) => s.reading);

  it("响应为顶层数组、译文带 <ruby>：译文原样保留，读音挂在目标侧", () => {
    const record = chat({ sourceLanguage: "ja", targetLanguage: "en", items: [{ id: "cue-1", text: "青い箱" }] },
      [{ id: "cue-1", text: "Blue box", ruby: "<ruby>青い<rt>あおい</rt></ruby>" }]);
    const [card] = buildSubtitleCards(record);
    expect(card.target).toEqual([{ text: "Blue box" }]);
    expect(card.source).toEqual([{ text: "青い", reading: "あおい" }, { text: "箱" }]);
  });

  it("日文原文译成非日文：readings 装饰原文而不替换；复制把原文与译文分开", () => {
    const record = chat({ sourceLanguage: "ja", targetLanguage: "en", items: [{ id: "cue-1", text: "青い箱" }] },
      { items: [{ id: "cue-1", text: "Blue box", readings: [{ surface: "青い", reading: "あおい" }] }] });
    const [card] = buildSubtitleCards(record);
    expect(card.source?.map((s) => s.text).join("")).toBe("青い箱");
    expect(side(card.source)).toEqual([{ text: "青い", reading: "あおい" }]);
    const copy = subtitleCopyText(record, t);
    expect(copy).toContain("diagnosticsSourceLabel:青い箱");
    expect(copy).toContain("diagnosticsTargetLabel:Blue box");
  });

  it("同表面形不同读音：按 cue id 各归各位，不串用", () => {
    const record = chat({ sourceLanguage: "en", targetLanguage: "ja", items: [{ id: "a", text: "Today" }, { id: "b", text: "At night" }] },
      [{ id: "a", text: "今日", readings: [{ surface: "今日", reading: "きょう" }] },
       { id: "b", text: "今日", readings: [{ surface: "今日", reading: "こんにち" }] }]);
    const cards = buildSubtitleCards(record);
    expect(cards.map((c) => side(c.target)[0].reading)).toEqual(["きょう", "こんにち"]);
    expect(cards.map((c) => c.source?.map((s) => s.text).join(""))).toEqual(["Today", "At night"]);
  });

  it("日文译成日文：只给被接受的目标行注音，原文保持纯文本", () => {
    const record = chat({ sourceLanguage: "ja", targetLanguage: "ja", items: [{ id: "0", text: "今日" }] },
      { items: [{ id: "0", text: "今日", readings: [{ surface: "今日", reading: "きょう" }] }] });
    const [card] = buildSubtitleCards(record);
    expect(card.source).toEqual([{ text: "今日" }]);
    expect(card.target).toEqual([{ text: "今日", reading: "きょう" }]);
  });

  it("独立补注音任务只预览待注音日文，不伪装成第二条译文；复制带“注音文本”标签", () => {
    const spans = [{ occurrenceId: "occ-0", start: 0, end: 2, surface: "今日", candidates: [{ id: "candidate-0", reading: "きょう" }] }];
    const record = { ...chat({ task: "select_japanese_reading_candidates", items: [{ id: "0", body: "今日", spans }] },
      { items: [{ id: "0", selections: [{ occurrenceId: "occ-0", candidateId: "candidate-0" }] }] }), task: "annotation" };
    const [card] = buildSubtitleCards(record);
    expect(card.source).toBeUndefined();
    expect(card.target).toBeUndefined();
    expect(card.annotation).toEqual([{ text: "今日", reading: "きょう" }]);
    expect(subtitleCopyText(record, t)).toContain("diagnosticsAnnotationLabel:今日");
  });
});
