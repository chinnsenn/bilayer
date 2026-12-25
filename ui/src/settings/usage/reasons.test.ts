import { createTranslator } from "../../../../extension/src/i18n";
import { describe, expect, it } from "vitest";
import { describeFailure, failureInfo, recordBadge, recordStatus } from "./reasons";

const { instance, t } = createTranslator();
instance.addResourceBundle("en", "translation", {
  diagnosticsItemCounts_one: "diagnosticsItemCounts({{p1}},{{p2}})",
  diagnosticsItemCounts_other: "diagnosticsItemCounts({{p1}},{{p2}})",
});

describe("recordStatus", () => {
  it("pending / normal / abnormal", () => {
    expect(recordStatus({ id: 1, state: "pending" })).toBe("pending");
    expect(recordStatus({ id: 2, validated: true })).toBe("normal");
    expect(recordStatus({ id: 3, validated: true, errorCode: "x" })).toBe("abnormal");
    expect(recordStatus({ id: 5, state: "abnormal", validated: true })).toBe("abnormal");
    expect(recordStatus({ id: 4 })).toBe("abnormal");
  });
});

describe("failureInfo", () => {
  it("白名单原因映射到 diagnosticsReason_*", () => {
    for (const reason of ["untranslated", "cancelled", "timeout", "network_error"]) {
      expect(failureInfo({ id: 1, failure: { reason } })?.messageKey).toBe(`diagnosticsReason_${reason}`);
    }
  });
  it("未知原因落到 diagnosticsReasonUnknown，原值保留在 codes", () => {
    const info = failureInfo({ id: 1, error: "weird_thing" });
    expect(info?.messageKey).toBe("diagnosticsReasonUnknown");
    expect(info?.codes).toEqual(["weird_thing"]);
  });
  it("正常记录没有失败信息", () => {
    expect(failureInfo({ id: 1, validated: true })).toBeNull();
    expect(failureInfo({ id: 2, state: "pending" })).toBeNull();
  });
  it("reason 优先取 failure.reason，其次 error，再 errorCode", () => {
    expect(failureInfo({ id: 1, failure: { reason: "timeout" }, error: "network_error" })?.reason).toBe("timeout");
    expect(failureInfo({ id: 1, error: "network_error", errorCode: "http" })?.reason).toBe("network_error");
    expect(failureInfo({ id: 1, errorCode: "http_error" })?.reason).toBe("http_error");
  });
});

describe("describeFailure", () => {
  it("列表不含内部枚举，详情含", () => {
    const record = { id: 1, failure: { reason: "untranslated", errorCode: "invalid_translation" } };
    expect(describeFailure(record, t)).toBe("diagnosticsReason_untranslated");
    expect(describeFailure(record, t, true)).toBe("diagnosticsReason_untranslated (invalid_translation · untranslated)");
  });
  it("items_mismatch 显示预期与实际条数；缺 receivedCount 用破折号", () => {
    expect(describeFailure({ id: 1, failure: { reason: "items_mismatch", expectedCount: 10, receivedCount: 8 } }, t))
      .toBe("diagnosticsReason_items_mismatch diagnosticsItemCounts(10,8)");
    const unknown = { id: 1, failure: { reason: "items_mismatch", expectedCount: 10 } };
    expect(describeFailure(unknown, t)).toBe("diagnosticsReason_items_mismatch");
    expect(describeFailure(unknown, t, true)).toBe("diagnosticsReason_items_mismatch diagnosticsItemCounts(10,—) (items_mismatch)");
  });
  it("invalid_annotation 加“译文已保留”前缀", () => {
    expect(describeFailure({ id: 1, failure: { reason: "annotation_reading_invalid", errorCode: "invalid_annotation" } }, t))
      .toBe("diagnosticsAnnotationPartialPrefix diagnosticsReason_annotation_reading_invalid");
  });
});

describe("诊断说明的细分（承接已退役的旧页面测试）", () => {
  it("candidate_identity_mismatch 指名被拒的候选选择，不套用条数建议", () => {
    const text = describeFailure({ id: 1, failure: { errorCode: "invalid_response", reason: "candidate_identity_mismatch", expectedCount: 1, receivedCount: 1 } }, t);
    expect(text).toBe("diagnosticsReason_candidate_identity_mismatch");
    expect(failureInfo({ id: 1, failure: { reason: "candidate_identity_mismatch", expectedCount: 1, receivedCount: 1 } })?.counts).toBeNull();
  });
  it("取消、截止超时、网络失败映射到三个互不相同的文案键", () => {
    const keys = [["cancelled", "context_changed"], ["timeout", "unavailable"], ["network_error", "unavailable"]]
      .map(([reason, errorCode]) => failureInfo({ id: 1, error: reason, failure: { reason, errorCode } })?.messageKey);
    expect(new Set(keys).size).toBe(3);
    expect(keys).toEqual(["diagnosticsReason_cancelled", "diagnosticsReason_timeout", "diagnosticsReason_network_error"]);
  });
  it("普通翻译的坏读音说明译文已保留；独立补注音被拒仍说明任务失败（不带保留前缀）", () => {
    const partial = describeFailure({ id: 1, failure: { errorCode: "invalid_annotation", reason: "annotation_structure_invalid" } }, t);
    const alone = describeFailure({ id: 2, failure: { errorCode: "invalid_response", reason: "annotation_structure_invalid" } }, t);
    expect(partial.startsWith("diagnosticsAnnotationPartialPrefix")).toBe(true);
    expect(alone).toBe("diagnosticsReason_annotation_structure_invalid");
  });
});

describe("recordBadge", () => {
  it("正常/进行中直接成类", () => {
    expect(recordBadge({ id: 1, validated: true })).toBe("accepted");
    expect(recordBadge({ id: 2, state: "pending" })).toBe("pending");
  });
  it("后台 failureCategory 优先，缺失时按原因白名单分请求/格式/漏译", () => {
    expect(recordBadge({ id: 1, failureCategory: "format", failure: { reason: "timeout" } })).toBe("format");
    expect(recordBadge({ id: 2, failure: { reason: "timeout" } })).toBe("request");
    expect(recordBadge({ id: 3, failure: { reason: "http_error" } })).toBe("request");
    expect(recordBadge({ id: 4, failure: { reason: "translation_not_json" } })).toBe("format");
    expect(recordBadge({ id: 5, failure: { reason: "untranslated" } })).toBe("untranslated");
  });
  it("白名单外的异常仍显示异常，不硬塞进三类业务失败", () => {
    expect(recordBadge({ id: 1, error: "weird_thing" })).toBe("abnormal");
  });
});
