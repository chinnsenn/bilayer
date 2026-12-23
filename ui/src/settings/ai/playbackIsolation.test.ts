import { describe, expect, it } from "vitest";
import { createTranslator } from "../../../../extension/src/i18n";
import { createDefaultSettings } from "../../../../extension/src/settingsDefaults";
import { createPlaybackSession, reducePlaybackSession } from "../../../../extension/src/content/playbackSession";
import { buildPanelModel } from "../../player-menu/model";
import type { PlayerMenuState } from "../../contracts/playerMenu";
import type { NativeSelectionSnapshot, Track } from "../../../../extension/src/runtimeTypes";

const { t } = createTranslator();
const tracks: Track[] = [
  { key: "en", label: "English", language: "en", type: "manual", origin: "human", format: "text" },
  { key: "ja", label: "Japanese", language: "ja", type: "manual", origin: "human", format: "text" },
];
const snapshot: NativeSelectionSnapshot = {
  state: "selected", trackKey: "ja", contextKey: "current", revision: 2,
  audioLanguage: "ja", siteLanguage: "en", recommendedTrackKey: "ja",
};
function input(): PlayerMenuState {
  const settings = createDefaultSettings("en");
  settings.aiSource = { kind: "language", language: "en" };
  return {
    settings,
    session: createPlaybackSession({ mediaId: "youtube:video", contextKey: "current" }, settings),
    tracks,
    nativeSelection: snapshot,
    resolved: {
      first: { source: { kind: "track", key: "ja", language: "ja" }, status: "ready", reason: null },
      second: { source: { kind: "none" }, status: "off", reason: null },
      secondChoice: { kind: "auto" },
      aiSourceTrackKey: "ja", aiSourceFallsBackToFirst: true,
    },
    subtitleAvailability: "available", providerReadiness: { configured: true },
    siteId: "youtube", nativeMenuStatus: "unavailable", readiness: null,
  };
}
describe("shared defaults and actual playback facts", () => {
  it("shows Auto as the requested mode while its effective source is AI", () => {
    const state = input();
    state.resolved.secondChoice = { kind: "auto" };
    state.resolved.second = { source: { kind: "ai", language: "en" }, status: "waiting", reason: null };
    const model = buildPanelModel(state, t);
    expect(model.secondValue).toBe("auto");
    expect(model.ai).toBe(true);
    expect(model.targetVisible).toBe(true);
  });
  it("a saved English target does not override actual Japanese first selection or mutate defaults", () => {
    const state = input();
    const before = structuredClone(state.settings);
    const panel = buildPanelModel(state, t);
    expect(panel.firstValue).toBe("ja");
    expect(panel.first.find((choice) => choice.value === panel.firstValue)?.label).toBe(
      "langJa · playerMenuTrackHuman",
    );
    expect(state.settings).toEqual(before);
  });
  it("a stale host selection cannot replace the actual track used by the menu", () => {
    const state = input();
    let session = createPlaybackSession({ mediaId: "youtube:video", contextKey: "current" }, createDefaultSettings("en"));
    session = reducePlaybackSession(session, {
      type: "selection", event: { cause: "external", snapshot }, observedAt: 1,
    })!;
    session = reducePlaybackSession(session, {
      type: "selection", event: { cause: "external", snapshot: { ...snapshot, trackKey: "en", revision: 1 } }, observedAt: 2,
    })!;
    state.session = session;
    state.nativeSelection = session.nativeSelection;
    expect(buildPanelModel(state, t).firstValue).toBe("ja");
  });
  it("AI capability follows the actual resolved input, even when the preferred language has a text track", () => {
    const state = input();
    state.tracks = [tracks[0], { ...tracks[1], format: "image" }];
    expect(buildPanelModel(state, t).second.find((choice) => choice.value === "ai")?.disabled).toBe(true);
    state.resolved.aiSourceTrackKey = "en";
    expect(buildPanelModel(state, t).second.find((choice) => choice.value === "ai")?.disabled).toBe(false);
  });
});
