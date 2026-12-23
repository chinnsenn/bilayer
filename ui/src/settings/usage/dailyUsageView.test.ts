import { describe, expect, it } from "vitest";
import type { DailyUsageRow } from "../../../../extension/src/diagnosticsTypes";
import { aggregateDailyUsage, formatTokenValue, formatUsageCount } from "./dailyUsageView";

const row = (overrides: Partial<DailyUsageRow> = {}): DailyUsageRow => ({
  day: "2026-12-12", providerId: "provider-a", providerName: "Provider A", model: "model-a",
  upstreamCalls: 0, translatedCues: 0, cacheHits: 0, reportedCalls: 0,
  inputTokens: 0, outputTokens: 0, totalTokens: 0,
  inputReportedCalls: 0, outputReportedCalls: 0, totalReportedCalls: 0,
  ...overrides,
});

describe("aggregateDailyUsage", () => {
  it("merges local days by provider/model while retaining token coverage counts", () => {
    const view = aggregateDailyUsage([
      row({ day: "2026-12-12", upstreamCalls: 2, translatedCues: 4, cacheHits: 3, reportedCalls: 1,
        inputTokens: 11, outputTokens: 5, totalTokens: 16, inputReportedCalls: 1, outputReportedCalls: 1, totalReportedCalls: 1 }),
      row({ day: "2026-12-11", providerName: null, upstreamCalls: 1, translatedCues: 2, cacheHits: 1, reportedCalls: 1,
        inputTokens: 7, outputTokens: 0, totalTokens: 7, inputReportedCalls: 1, outputReportedCalls: 0, totalReportedCalls: 1 }),
      row({ providerId: "provider-b", providerName: "Provider B", upstreamCalls: 1, translatedCues: 1 }),
    ]);

    expect(view.totals).toEqual({ upstreamCalls: 4, translatedCues: 7, cacheHits: 4, reportedCalls: 2,
      inputTokens: 18, outputTokens: 5, totalTokens: 23, inputReportedCalls: 2, outputReportedCalls: 1, totalReportedCalls: 2 });
    expect(view.groups).toHaveLength(2);
    expect(view.groups[0]).toMatchObject({ providerId: "provider-a", providerName: "Provider A", model: "model-a",
      upstreamCalls: 3, translatedCues: 6, cacheHits: 4, reportedCalls: 2, outputReportedCalls: 1 });
    expect(formatTokenValue(view.groups[0]!.outputTokens, view.groups[0]!.outputReportedCalls, view.groups[0]!.upstreamCalls, "en"))
      .toBe("5 (1/3)");
    expect(formatTokenValue(0, 0, 2, "en")).toBe("–");
  });

  it("formats large counters for both supported UI languages", () => {
    expect(formatUsageCount(1234, "en")).toBe("1,234");
    expect(formatUsageCount(1234, "zh_CN")).toBe("1,234");
  });
});
