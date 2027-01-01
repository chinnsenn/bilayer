import { describe, expect, it } from "vitest";
import type { PageState } from "@/lib/runtime";
import { formatTranslatedAhead, resolveCurrentPlayback } from "./currentPlayback";
import { mapPlaybackStatus } from "../../../../extension/src/playbackStatusCopy";
import { isPlaybackDiagnosticsState, type PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";

const playback: PageState = {
  siteId: "netflix",
  url: "https://www.netflix.com/watch/42",
  contextKey: "netflix:42",
  mediaId: "netflix:42",
  playbackDiagnostics: { source: "cached", cue: { id: "3", status: "ready" }, inFlight: 0, failure: null, retryAt: null,
    newTranslatedCues: 2, cacheHits: 3 },
};

describe("resolveCurrentPlayback", () => {
  it("reports no playback when there are no route-verified snapshots", () => {
    expect(resolveCurrentPlayback([])).toEqual({ kind: "none" });
    expect(resolveCurrentPlayback([{ tabId: 1, state: { ...playback, contextKey: "netflix:99" } }]))
      .toEqual({ kind: "none" });
  });

  it("reports multiple verified playback tabs as ambiguous", () => {
    expect(resolveCurrentPlayback([
      { tabId: 1, state: playback },
      { tabId: 2, state: { ...playback, mediaId: "netflix:43", contextKey: "netflix:43", url: "https://www.netflix.com/watch/43" } },
    ])).toEqual({ kind: "ambiguous", count: 2 });
  });

  it("returns the live diagnostics snapshot for one verified playback tab", () => {
    expect(resolveCurrentPlayback([{ tabId: 7, state: playback }])).toEqual({
      kind: "playback", tabId: 7, state: playback, diagnostics: playback.playbackDiagnostics,
    });
  });

  it("distinguishes a live page without the diagnostics contract", () => {
    const oldState: PageState = { ...playback };
    delete oldState.playbackDiagnostics;
    expect(resolveCurrentPlayback([{ tabId: 7, state: oldState }])).toEqual({ kind: "unavailable" });
  });
});
it("formats translated-ahead duration in Chinese and English while preserving zero", () => {
  expect(formatTranslatedAhead(0, "en")).toBe("0s");
  expect(formatTranslatedAhead(65_900, "en-US")).toBe("1m 5s");
  expect(formatTranslatedAhead(65_900, "zh_CN")).toBe("1 分 5 秒");
  expect(formatTranslatedAhead(null, "en")).toBe("");
});

const status = (patch: Partial<PlaybackDiagnosticsState> = {}): PlaybackDiagnosticsState => ({
  source: "ai", cue: null, inFlight: 0, failure: null, retryAt: null, ...patch,
});
const key = (name: string, values?: Record<string, unknown>) => values ? `${name}:${String(values.p1)}` : name;

describe("mapPlaybackStatus", () => {
  it.each([
    [status(), "playbackStatusAiTitle", "success"],
    [status({ source: "site" }), "playbackStatusSiteTitle", "success"],
    [status({ source: "cached" }), "playbackStatusCachedTitle", "success"],
    [status({ cue: { id: "3", status: "waiting" }, inFlight: 1 }), "playbackStatusWaitingTitle", "pending"],
    [status({ failure: { classification: "rate_limit", reason: "rate_limit", batchId: "block-1" }, retryAt: 6000 }),
      "playbackTranslationRateLimited", "warning"],
    [status({ failure: { classification: "transient", reason: "network_error", batchId: "block-2" } }),
      "playbackTranslationTemporarilyUnavailable", "warning"],
    [status({ failure: { classification: "user_action", reason: "auth", batchId: "block-3" } }),
      "playbackTranslationAuth", "error"],
    [status({ failure: { classification: "user_action", reason: "provider_missing" } }), "promptAiDemand", "error"],
    [status({ source: "none" }), "playbackStatusNoneTitle", "neutral"],
  ] as const)("maps %o to a stable shared heading and tone", (state, title, tone) => {
    const copy = mapPlaybackStatus(state, key, { nowMs: 1000 });
    expect(copy.title).toBe(title);
    expect(copy.tone).toBe(tone);
  });

  it("returns retry timing, bounded actions and short copy without exposing raw errors", () => {
    const copy = mapPlaybackStatus(status({ failure: { classification: "user_action", reason: "auth", batchId: "block-4" } }), key);
    expect(copy.detail).toBe("playbackStatusNeedsActionDetail:playbackStatusReasonAuth");
    expect(copy.primaryAction?.kind).toBe("open-ai-settings");
    expect(copy.secondaryAction?.kind).toBe("view-reason");
    expect(copy.detail).not.toContain("block-4");
    const missing = mapPlaybackStatus(status({ failure: { classification: "user_action", reason: "provider_missing" } }), key);
    expect(missing.title).toBe("promptAiDemand");
    expect(missing.primaryAction?.label).toBe("promptConnect");
    expect(missing.secondaryAction).toBeNull();
    const limited = mapPlaybackStatus(status({ failure: { classification: "rate_limit", reason: "rate_limit" }, retryAt: 6000 }), key, { nowMs: 1000 });
    expect(limited.detail).toBe("playbackStatusRateLimitRetryDetail:5");
    expect(limited.shortDetail).toBe("playbackStatusRateLimitRetryShortDetail:5");
  });

  it("rejects malformed snapshots at the message boundary", () => {
    expect(isPlaybackDiagnosticsState(status())).toBe(true);
    expect(isPlaybackDiagnosticsState({ ...status(), inFlight: -1 })).toBe(false);
    expect(isPlaybackDiagnosticsState({ ...status(), failure: { classification: "raw error", reason: "secret" } })).toBe(false);
  });
});
