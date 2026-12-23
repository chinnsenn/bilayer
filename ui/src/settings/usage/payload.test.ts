import { describe, expect, it } from "vitest";
import { recordPayloadText, requestPayload, resolvePayload, responsePayload } from "./payload";

describe("resolvePayload", () => {
  it("合法 JSON 按目标视图给文本，树与 JSON 共用格式化文本", () => {
    const body = '{"translation":"終電","items":[1,2]}';
    expect(resolvePayload(body, "raw")).toEqual({ parsed: { translation: "終電", items: [1, 2] }, text: body, failed: false, effective: "raw" });
    expect(resolvePayload(body, "json").text).toBe(JSON.stringify({ translation: "終電", items: [1, 2] }, null, 2));
    expect(resolvePayload(body, "tree").effective).toBe("tree");
    expect(resolvePayload(body, "tree").text).toBe(JSON.stringify({ translation: "終電", items: [1, 2] }, null, 2));
  });

  it("畸形正文解析失败时停在原文并标记 failed，不伪造树", () => {
    const body = '{ "translation": ';
    expect(resolvePayload(body, "json")).toEqual({ parsed: null, text: body, failed: true, effective: "raw" });
    expect(resolvePayload(body, "tree").effective).toBe("raw");
  });

  it("空正文保持原文字段空串，不额外报解析失败", () => {
    expect(resolvePayload("", "json")).toEqual({ parsed: null, text: "", failed: false, effective: "raw" });
  });
});

describe("translation block records", () => {
  const record = {
    request: { kind: "translation_block" },
    response: { block: {
      input: { sourceLanguage: "en", targetLanguage: "zh-Hans", contextBefore: [],
        items: [{ id: "0", text: "Hello" }, { id: "1", text: "World" }], expectedIds: ["0", "1"] },
      accepted: [{ id: "0", text: "你好" }],
    } },
  };

  it("projects input items as request rows and accepted text as targets", () => {
    expect(requestPayload(record).items).toEqual([{ id: "0", text: "Hello" }, { id: "1", text: "World" }]);
    expect(responsePayload(record).items).toEqual([{ id: "0", text: "你好" }]);
    const requestText = recordPayloadText(record, "request");
    expect(JSON.parse(requestText).items).toHaveLength(2);
    expect(JSON.parse(recordPayloadText(record, "response")).accepted).toEqual([{ id: "0", text: "你好" }]);
  });
});
