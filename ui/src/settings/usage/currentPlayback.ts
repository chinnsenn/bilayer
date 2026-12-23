import type { PageState, PlaybackDiagnosticsState } from "@/lib/runtime";
import { mediaIdOf } from "@/lib/pageState";
import { isPlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";

export type CurrentPlaybackView =
  | { kind: "none" }
  | { kind: "ambiguous"; count: number }
  | { kind: "unavailable" }
  | { kind: "playback"; tabId: number; state: PageState; diagnostics: PlaybackDiagnosticsState };

export interface PlaybackCandidate {
  tabId: number;
  url?: string;
  state: PageState | null;
}

/** Resolve only route-verified playback snapshots; never infer a source from UI defaults. */
export function resolveCurrentPlayback(candidates: readonly PlaybackCandidate[]): CurrentPlaybackView {
  const verified = candidates.filter(({ state, url }) => mediaIdOf(state, url));
  if (!verified.length) return { kind: "none" };
  if (verified.length > 1) return { kind: "ambiguous", count: verified.length };
  const candidate = verified[0]!;
  const diagnostics = candidate.state?.playbackDiagnostics;
  if (!diagnostics || !isPlaybackDiagnosticsState(diagnostics)) return { kind: "unavailable" };
  return { kind: "playback", tabId: candidate.tabId, state: candidate.state!, diagnostics };
}
export function formatTranslatedAhead(milliseconds: number | null | undefined, language: string): string {
  if (typeof milliseconds !== "number" || !Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (language.toLowerCase().startsWith("zh")) return minutes ? `${minutes} 分 ${remainder} 秒` : `${seconds} 秒`;
  return minutes ? `${minutes}m ${remainder}s` : `${seconds}s`;
}
