import { describe, expect, it } from "vitest";
import {
  attemptInfo, attemptRows, attemptText, copyCurrent, formatRecordTime, knownContext, orderedRows, providerCallRows, providerText,
  recordAccessibleName, recordFailureTrace, sourceContext, subtitleRows, taskText,
} from "./detailView";
import type { SubtitleCard } from "./subtitlePreview";
import type { DiagnosticRecord } from "./reasons";

const card = (id: string, patch: Partial<SubtitleCard> = {}): SubtitleCard => ({ id, ...patch });

describe("subtitleRows / orderedRows", () => {
  it("进行中优先于缺译文；注音任务看注音结果而非译文", () => {
    const rows = subtitleRows({
      cards: [card("1"), card("2", { annotation: [{ text: "東京" }] })],
      task: "annotation",
      state: "pending",
    });
    expect(rows.map((row) => row.state)).toEqual(["pending", "pending"]);
    const done = subtitleRows({
      cards: [card("1"), card("2", { annotation: [{ text: "東京" }] })],
      task: "annotation",
      state: "normal",
    });
    expect(done.map((row) => row.state)).toEqual(["missing", "ok"]);
  });

  it("空白译文算未解析，不当作成功", () => {
    const rows = subtitleRows({ cards: [card("1", { target: [{ text: "  " }] })], task: "translation", state: "normal" });
    expect(rows[0]?.state).toBe("unparsed");
  });

  it("异常行稳定置顶，正常行保持原顺序", () => {
    const rows = subtitleRows({
      cards: [card("1", { target: [{ text: "甲" }] }), card("2"), card("3", { target: [{ text: "乙" }] })],
      task: "translation",
      state: "normal",
    });
    expect(orderedRows(rows).map((row) => row.id)).toEqual(["2", "1", "3"]);
    expect(orderedRows(rows, "3").map((row) => row.id)).toEqual(["3", "2", "1"]);
  });
});

describe("sourceContext", () => {
  it("只输出确知字段，缺失整条省略，不推测", () => {
    const entries = sourceContext({
      siteId: "netflix", mediaId: "netflix:1", sourceLanguage: "en", targetLanguage: "zh-CN",
      providerName: null, providerId: "p1", model: "gpt",
      subtitleRange: { firstIndex: 0, lastIndex: 9, startMs: 1000, endMs: 12000 },
    });
    expect(entries.map((entry) => entry.key)).toEqual(["siteId", "mediaId", "languages", "providerName", "model", "range"]);
    expect(entries.find((entry) => entry.key === "siteId")?.value).toBe("Netflix");
    expect(entries.find((entry) => entry.key === "mediaId")?.value).toBe("1");
    expect(entries.find((entry) => entry.key === "languages")?.value).toBe("en → zh-CN");
    expect(entries.find((entry) => entry.key === "providerName")?.value).toBe("p1");
    expect(entries.find((entry) => entry.key === "range")?.value).toBe("#0–#9 · 1s–12s");
  });

  it("没有任何已知字段时返回空列表", () => {
    expect(sourceContext({})).toEqual([]);
  });
});

describe("attemptInfo / attemptText", () => {
  it("首次请求没有序号，后续带序号，拆分子批次单独标记", () => {
    expect(attemptInfo({ at: 1 })).toEqual({ attempt: null, split: false, at: 1 });
    expect(attemptInfo({ attempt: 2, split: true, at: 2 })).toEqual({ attempt: 2, split: true, at: 2 });
    expect(attemptInfo({ attempt: "3" }).attempt).toBeNull();
  });

  it("标签按序号与拆分标注拼装，查表不嵌套三元", () => {
    const t = ((key: string, options?: { p1?: string }) => (key === "diagnosticsAttemptSplit" ? `${options?.p1}(split)`
      : key === "diagnosticsAttemptNumber" ? `attempt ${options?.p1}` : "first")) as never;
    expect(attemptText({}, t)).toBe("first");
    expect(attemptText({ attempt: 2 }, t)).toBe("attempt 2");
    expect(attemptText({ attempt: 2, split: true }, t)).toBe("attempt 2(split)");
  });
});


const bodyWithContext = (contextBefore: unknown) => JSON.stringify({
  model: "synthetic-model",
  messages: [{ role: "user", content: JSON.stringify({ items: [{ id: "1", text: "a" }], contextBefore }) }],
});

describe("attemptRows", () => {
  it("当前记录与同批尝试按 attempt 递增合并，失败不被后续成功覆盖", () => {
    const current = { id: 108, attempt: 2, split: false, at: 300, state: "normal" };
    const related = [
      { id: 107, attempt: 1, split: true, at: 100, state: "abnormal" },
      { id: 106, attempt: 1, split: false, at: 200, state: "abnormal" },
    ];
    expect(attemptRows(current, related).map(row => row.id)).toEqual([107, 106, 108]);
    expect(attemptRows(current, related).map(row => row.state)).toEqual(["abnormal", "abnormal", "normal"]);
  });
  it("序号缺失排最后，同序号按开始时间稳定排序", () => {
    expect(attemptRows({ id: 3, at: 1 }, [{ id: 1, at: 9, attempt: 1 }, { id: 2, at: 2, attempt: 1 }]).map(row => row.id))
      .toEqual([2, 1, 3]);
  });
});

describe("providerCallRows", () => {
  it("只投影实际派发调用，并保留显式零与缺失 usage 的区别", () => {
    const rows = providerCallRows({ response: { block: { upstreamAttempts: [
      { dispatched: true, kind: "initial", outcome: "http_success", status: 200, itemCount: 3, dispatchedAt: 100, finishedAt: 160,
        usage: { status: "reported", inputTokens: 0, outputTokens: 5, totalTokens: 5 } },
      { dispatched: true, kind: "repair", outcome: "http_error", status: 429, itemCount: 1, dispatchedAt: 200, finishedAt: 240,
        usage: { status: "missing" } },
      { dispatched: false, kind: "repair", usage: { status: "reported", totalTokens: 999 } },
    ] } } });
    expect(rows).toEqual([
      { index: 1, kind: "initial", outcome: "http_success", status: 200, itemCount: 3, durationMs: 60,
        usageStatus: "reported", inputTokens: 0, outputTokens: 5, totalTokens: 5 },
      { index: 2, kind: "repair", outcome: "http_error", status: 429, itemCount: 1, durationMs: 40,
        usageStatus: "missing", inputTokens: null, outputTokens: null, totalTokens: null },
    ]);
  });
});

describe("knownContext", () => {
  it("只取请求里带 source 的上下文，译文可缺", () => {
    const record = { id: 1, request: { body: bodyWithContext([
      { source: "駅は静かだった。", translation: "车站很安静。" },
      { source: "", translation: "drop" },
      { translation: "no source" },
    ]) } };
    expect(knownContext(record)).toEqual([{ key: 0, source: "駅は静かだった。", translation: "车站很安静。" }]);
  });
  it("没有请求或上下文时返回空，不编造", () => {
    expect(knownContext({ id: 1 })).toEqual([]);
    expect(knownContext({ id: 1, request: { body: "not json" } })).toEqual([]);
  });
});

describe("copyCurrent", () => {
  it("写入成功返回 true，失败返回 false，空文本不写", async () => {
    const written: string[] = [];
    expect(await copyCurrent("raw", async (value) => { written.push(value); })).toBe(true);
    expect(written).toEqual(["raw"]);
    expect(await copyCurrent("raw", async () => { throw new Error("denied"); })).toBe(false);
    expect(await copyCurrent("", async () => { throw new Error("should not run"); })).toBe(false);
  });
});

describe("providerText / taskText", () => {
  const labels: Record<string, string> = { diagnosticsTaskTranslation: "Translation", diagnosticsTaskAnnotation: "Annotation" };
  const t = ((key: string, options?: { defaultValue?: string }) => labels[key] ?? options?.defaultValue ?? key) as never;

  it("服务优先显示名，再回落 id，都没有才给破折号", () => {
    expect(providerText({ providerName: "OpenAI", providerId: "p1" })).toBe("OpenAI");
    expect(providerText({ providerId: "p1" })).toBe("p1");
    expect(providerText({})).toBe("–");
  });

  it("处理类型查表给文案，未知任务返回空串由调用方省略", () => {
    expect(taskText({ task: "translation" }, t)).toBe("Translation");
    expect(taskText({ task: "annotation" }, t)).toBe("Annotation");
    expect(taskText({ task: "unknown" }, t)).toBe("");
    expect(taskText({}, t)).toBe("");
  });
});

describe("recordAccessibleName", () => {
  const labels: Record<string, string> = {
    diagnosticsOpenRecord: "Open record",
    diagnosticsBadgeRequest: "Request failed",
    diagnosticsBadgeAccepted: "Accepted",
    diagnosticsTaskTranslation: "Translation",
  };
  const t = ((key: string, options?: { defaultValue?: string }) => labels[key] ?? options?.defaultValue ?? key) as never;
  const base: DiagnosticRecord = { id: 1, state: "abnormal", failure: { reason: "timeout" }, task: "translation", model: "gpt-4o" };
  const record = (patch: Partial<DiagnosticRecord>): DiagnosticRecord => ({ ...base, ...patch });

  it("同结果不同服务的记录可访问名不同，名称含结果、服务、模型与编号", () => {
    const left = recordAccessibleName(record({ id: 12, providerId: "openai" }), t);
    const right = recordAccessibleName(record({ id: 12, providerId: "deepseek" }), t);
    expect(left).not.toBe(right);
    expect(left).toBe("Open record: Request failed · openai · Translation · gpt-4o · #12");
    expect(right).toContain("deepseek");
  });

  it("缺处理类型与模型时省略该段，编号仍在名称里", () => {
    const name = recordAccessibleName({ id: 7, state: "normal", validated: true, providerName: "Local" }, t);
    expect(name).toBe("Open record: Accepted · Local · #7");
  });
});

describe("formatRecordTime", () => {
  const sameDay = new Date(2026, 10, 3, 14, 5, 3).getTime();
  const now = new Date(2026, 10, 3, 20, 0, 0).getTime();
  const older = new Date(2026, 9, 2, 9, 7, 5).getTime();

  it("列表只用 24 小时制时分秒，中英一致，不跟浏览器语言", () => {
    expect(formatRecordTime(sameDay, "zh_CN", false, now)).toBe("14:05:03");
    expect(formatRecordTime(sameDay, "en", false, now)).toBe("14:05:03");
  });

  it("详情当天只给时间，非当天再带日期", () => {
    expect(formatRecordTime(sameDay, "zh_CN", true, now)).toBe("14:05:03");
    expect(formatRecordTime(older, "zh_CN", true, now)).toContain("2026");
    expect(formatRecordTime(older, "zh_CN", true, now)).toContain("09:07:05");
    expect(formatRecordTime(older, "en", true, now)).toContain("Oct");
    expect(formatRecordTime(older, "en", true, now)).toContain("09:07:05");
    expect(formatRecordTime(older, "zh_CN", false, now)).toBe("09:07:05");
  });

  it("无效时间与未知语言不编造", () => {
    expect(formatRecordTime("not-a-time", "zh_CN", false, now)).toBe("–");
    expect(formatRecordTime(older, "fr", false, now)).toBe("09:07:05");
  });
});

describe("recordFailureTrace", () => {
  it("projects only the response shape that exists, not the reason key", () => {
    const record = {
      id: 1,
      state: "abnormal",
      httpStatus: 400,
      failure: {
        errorCode: "configuration", reason: "http_error", status: 400, contentType: "application/json",
        detail: "invalid input", detailTotal: 80, message: "invalid input", events: ["response.created"],
      },
    } as DiagnosticRecord;
    expect(recordFailureTrace(record)).toEqual({
      errorCode: "configuration", status: 400, detail: "invalid input", detailTotal: 80, contentType: "application/json",
      message: "invalid input", events: ["response.created"],
    });
    expect(recordFailureTrace({ id: 2, state: "abnormal", failure: { reason: "timeout" } } as DiagnosticRecord)).toBeUndefined();
  });
});
