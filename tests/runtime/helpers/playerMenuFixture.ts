import { afterEach, beforeEach, vi } from "vitest";
import { createDefaultSettings } from "../../../extension/src/settingsDefaults";
import { createPlaybackSession } from "../../../extension/src/content/playbackSession";
import type { PlayerMenuController, PlayerMenuState } from "../../../ui/src/contracts/playerMenu";

export function trackControllers(): PlayerMenuController[] {
  const controllers: PlayerMenuController[] = [];
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    for (const controller of controllers.splice(0)) controller.dispose();
    vi.useRealTimers();
  });
  return controllers;
}

export function menuState(): PlayerMenuState {
  const settings = createDefaultSettings("en");
  const session = createPlaybackSession({ mediaId: "bilibili:BV1Gf4y1y7wc", contextKey: "p1" }, settings);
  return {
    settings,
    session,
    tracks: [],
    nativeSelection: session.nativeSelection,
    resolved: {
      first: { source: { kind: "none" }, status: "off", reason: null },
      second: { source: { kind: "none" }, status: "off", reason: null },
      secondChoice: settings.secondSubtitle,
      aiSourceTrackKey: null,
      aiSourceFallsBackToFirst: false,
    },
    subtitleAvailability: "available",
    providerReadiness: { configured: true },
    siteId: "bilibili",
    nativeMenuStatus: "unavailable",
    readiness: null,
  };
}
