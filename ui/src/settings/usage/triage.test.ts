import { describe, expect, it } from "vitest";
import { classificationLabelKey, classificationTone, remediationAction, stageLabelKey, stageTimeline } from "./triage";


describe("stageTimeline", () => {
  it("从完整块记录派生含修复与归一丢弃的 6 步时间轴", () => {
    const steps = stageTimeline({
      id: 10,
      at: 1000,
      completedAt: 2800,
      durationMs: 1800,
      validated: true,
      state: "normal",
      response: {
        block: {
          at: 1000,
          completedAt: 2800,
          stage: "dispatched",
          outcome: "completed",
          timing: { dispatchedAt: 1050, firstAcceptedAt: 1450, lastAcceptedAt: 2700, completedAt: 2800 },
          counts: { expected: 8, accepted: 8, missing: 0 },
          normalizedDropped: 1,
          repair: { attempts: 1, requestedIds: ["c4"], recoveredIds: ["c4"] },
        },
      },
    });
    expect(steps.map((step) => [step.id, step.state, step.meta])).toEqual([
      ["prepare", "done", "50 ms"],
      ["dispatch", "done", undefined],
      ["firstLine", "done", "400 ms"],
      ["stream", "done", "8/8 · -1"],
      ["repair", "done", "1/1"],
      ["finish", "done", "1.8 s"],
    ]);
  });

  it("准备阶段超时时在 prepare 标红并跳过后续步骤", () => {
    const steps = stageTimeline({
      id: 11,
      at: 1000,
      completedAt: 11000,
      state: "abnormal",
      error: "prepare_timeout",
      stage: "cache_prepare",
      response: { block: { at: 1000, completedAt: 11000, stage: "cache_prepare", outcome: "failed", timing: { completedAt: 11000 } } },
    });
    expect(steps.find((step) => step.id === "prepare")?.state).toBe("failed");
    expect(steps.find((step) => step.id === "dispatch")?.state).toBe("skipped");
    expect(steps.find((step) => step.id === "firstLine")?.state).toBe("skipped");
    expect(steps.find((step) => step.id === "finish")?.state).toBe("failed");
  });

  it("非块记录且无 stage 字段时不编造时间轴", () => {
    expect(stageTimeline({ id: 12, state: "normal", validated: true })).toEqual([]);
  });
});

describe("remediationAction", () => {
  it("鉴权、额度、配置与站点权限错误均直达 AI 翻译组", () => {
    expect(remediationAction({ id: 1, state: "abnormal", errorCode: "authentication" })?.targetGroup).toBe("ai");
    expect(remediationAction({ id: 2, state: "abnormal", failure: { reason: "quota" } })?.targetGroup).toBe("ai");
    const permission = remediationAction({ id: 3, state: "abnormal", failure: { reason: "host_permission_missing" } });
    expect(permission?.targetGroup).toBe("ai");
    expect(permission?.titleKey).toBe("diagnosticsFixSiteTitle");
    expect(permission?.actionKey).toBe("diagnosticsFixSiteAction");
  });

  it("正常记录或瞬态超时不显示人工修复动作", () => {
    expect(remediationAction({ id: 4, state: "normal", validated: true })).toBeNull();
    expect(remediationAction({ id: 5, state: "abnormal", classification: "transient", error: "timeout" })).toBeNull();
  });

  it("责任归属与阶段文案映射完整", () => {
    expect(classificationTone("user_action")).toBe("error");
    expect(classificationTone("rate_limit")).toBe("warning");
    expect(classificationLabelKey("user_action")?.[0]).toBe("diagnosticsClassUserAction");
    expect(stageLabelKey("cache_prepare")?.[0]).toBe("diagnosticsStage_cache_prepare");
  });
});
