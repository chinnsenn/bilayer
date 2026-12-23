import { describe, expect, it } from "vitest";
import { deriveFirstSubtitleStatus } from "./firstSubtitle";

describe("deriveFirstSubtitleStatus", () => {
  it("maps null or unread availability or body error to failed", () => {
    expect(deriveFirstSubtitleStatus(null)).toEqual({ state: "failed" });
    expect(deriveFirstSubtitleStatus({ subtitleAvailability: "unread" })).toEqual({ state: "failed" });
    expect(deriveFirstSubtitleStatus({
      subtitleAvailability: "available",
      resolved: { first: { source: { kind: "track", key: "ja", language: "ja" }, status: "error", reason: "bodyFailed" } },
    })).toEqual({ state: "failed" });
  });

  it("maps unknown availability or unknown native selection to reading", () => {
    expect(deriveFirstSubtitleStatus({ subtitleAvailability: "unknown" })).toEqual({ state: "reading" });
    expect(deriveFirstSubtitleStatus({ subtitleAvailability: "available", nativeSelection: { state: "unknown" } }))
      .toEqual({ state: "reading" });
  });

  it("maps none availability or off selection to off", () => {
    expect(deriveFirstSubtitleStatus({ subtitleAvailability: "none" })).toEqual({ state: "off" });
    expect(deriveFirstSubtitleStatus({
      subtitleAvailability: "available",
      nativeSelection: { state: "off", trackKey: null },
      resolved: { first: { source: { kind: "none" }, status: "unavailable", reason: "firstMissing" } },
    })).toEqual({ state: "off" });
  });

  it("maps selected track with human, asr, or site-translation origin to on", () => {
    expect(deriveFirstSubtitleStatus({
      subtitleAvailability: "available",
      tracks: [{ key: "ja-1", language: "ja", label: "Japanese", type: "manual", origin: "human" }],
      resolved: { first: { source: { kind: "track", key: "ja-1", language: "ja" }, status: "ready", reason: null } },
    })).toEqual({ state: "on", lang: "ja", source: "human" });

    expect(deriveFirstSubtitleStatus({
      subtitleAvailability: "available",
      tracks: [{ key: "ja-asr", language: "ja", label: "Japanese", type: "asr", origin: "asr" }],
      resolved: { first: { source: { kind: "track", key: "ja-asr", language: "ja" }, status: "ready", reason: null } },
    })).toEqual({ state: "on", lang: "ja", source: "asr" });

    expect(deriveFirstSubtitleStatus({
      subtitleAvailability: "available",
      tracks: [{ key: "zh-st", language: "zh-Hans", label: "Chinese", type: "machine", origin: "site-translation" }],
      resolved: { first: { source: { kind: "track", key: "zh-st", language: "zh-Hans" }, status: "ready", reason: null } },
    })).toEqual({ state: "on", lang: "zh-Hans", source: "machine" });
  });
});
