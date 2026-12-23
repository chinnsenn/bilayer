import type { LiveTranslationCuePreview, PlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";

export function liveTone(state: PlaybackDiagnosticsState): "amber" | "coral" | "emerald" {
  if (state.activeBlocks?.some((block) => block.stage === "repairing")) return "amber";
  return state.inFlight > 0 ? "coral" : "emerald";
}

export function liveStatusKey(state: PlaybackDiagnosticsState): string {
  switch (liveTone(state)) {
    case "amber": return "translationLiveRepairing";
    case "coral": return "translationLiveInFlight";
    case "emerald": return "translationLiveStandby";
  }
}

export const cueStatus = {
  translating: { tone: "coral", label: "translationLiveTranslatingCue" },
  repairing: { tone: "amber", label: "translationLiveRepairing" },
  ready: { tone: "emerald", label: "translationLiveReadyCue" },
  cached: { tone: "emerald", label: "translationLiveCachedCue" },
} as const satisfies Record<LiveTranslationCuePreview["status"], { tone: string; label: string }>;

export function liveTimecode(milliseconds?: number | null): string {
  if (milliseconds == null) return "—";
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
