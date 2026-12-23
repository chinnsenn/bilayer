import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Vue from "vue";
import { useDailyUsage } from "./useDailyUsage";
import type { DailyUsageRow } from "../../../../extension/src/diagnosticsTypes";

const { hooks, runtime } = vi.hoisted(() => ({
  hooks: { mount: [] as Array<() => void>, unmount: [] as Array<() => void> },
  runtime: { getDailyUsageSummary: vi.fn(), clearDailyUsageSummary: vi.fn() },
}));
vi.mock("vue", async (importOriginal) => ({
  ...(await importOriginal<typeof Vue>()),
  onMounted: (callback: () => void) => { hooks.mount.push(callback); },
  onBeforeUnmount: (callback: () => void) => { hooks.unmount.push(callback); },
}));
vi.mock("@/lib/runtime", () => runtime);

const row: DailyUsageRow = {
  day: "2026-12-12", providerId: "provider", providerName: "Service", model: "model",
  upstreamCalls: 1, translatedCues: 2, cacheHits: 3, reportedCalls: 0,
  inputTokens: 0, outputTokens: 0, totalTokens: 0, inputReportedCalls: 0, outputReportedCalls: 0, totalReportedCalls: 0,
};
let documentEvents: EventTarget & { hidden: boolean };

beforeEach(() => {
  documentEvents = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", documentEvents);
  vi.stubGlobal("window", new EventTarget());
  runtime.getDailyUsageSummary.mockReset().mockResolvedValue({ ok: true, rows: [row] });
  runtime.clearDailyUsageSummary.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  hooks.unmount.splice(0).forEach(callback => callback());
  hooks.mount.length = 0;
  vi.unstubAllGlobals();
});

function mount() {
  const usage = useDailyUsage();
  hooks.mount.splice(0).forEach(callback => callback());
  return usage;
}

describe("AI activity", () => {
  it("refetches on visibility and ignores a read invalidated by hiding the page", async () => {
    const first = Promise.withResolvers<unknown>();
    runtime.getDailyUsageSummary.mockReturnValueOnce(first.promise);
    const usage = mount();
    documentEvents.hidden = true;
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    first.resolve({ ok: true, rows: [{ ...row, upstreamCalls: 99 }] });
    await first.promise;
    expect(usage.rows.value).toEqual([]);

    documentEvents.hidden = false;
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(usage.rows.value).toEqual([row]);
  });

  it("keeps the last usage after a failed clear and ignores an older refresh after retry succeeds", async () => {
    const usage = mount();
    await Promise.resolve();
    runtime.clearDailyUsageSummary.mockResolvedValueOnce({ ok: false, errorCode: "storage_unavailable" });
    await expect(usage.clearAll()).resolves.toBe(false);
    expect(usage.rows.value).toEqual([row]);

    const stale = Promise.withResolvers<unknown>();
    runtime.getDailyUsageSummary.mockReturnValueOnce(stale.promise).mockResolvedValue({ ok: true, rows: [] });
    const refreshing = usage.refresh();
    await expect(usage.clearAll()).resolves.toBe(true);
    stale.resolve({ ok: true, rows: [row] });
    await refreshing;
    expect(usage.rows.value).toEqual([]);
    expect(usage.loading.value).toBe(false);
  });
});
