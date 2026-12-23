import type { PlaybackSession, Role } from "../../../extension/src/settingsTypes";

export type RowStatus = "ready" | "off" | "unavailable" | "waiting" | "error";
export type RowSource = { kind: "track"; key: string; language: string } | { kind: "ai"; language: string } | { kind: "none" };
export interface ResolvedSubtitle {
  source: RowSource;
  status: RowStatus;
  reason: "firstMissing" | "secondMissing" | "sourceNotText" | "sourceUnavailable" | "providerMissing" | "bodyFailed" | "noTranslation" | null;
}
export interface RowView extends ResolvedSubtitle {
  /** 位置决定外观；logicalSubtitle 决定内容身份。 */
  role: Role;
  logicalSubtitle: "first" | "second";
  hidden: boolean;
}
export interface PanelView {
  primary: RowView;
  secondary: RowView;
  firstSubtitleOnTop: boolean;
  subtitlesVisible: boolean;
}
export function toView(
  session: Pick<PlaybackSession, "firstSubtitleOnTop" | "translationOnly" | "subtitlesVisible">,
  resolved: { first: ResolvedSubtitle; second: ResolvedSubtitle },
): PanelView {
  const hideAll = !session.subtitlesVisible;
  const first: RowView = {
    ...resolved.first, role: session.firstSubtitleOnTop ? "primary" : "secondary", logicalSubtitle: "first",
    hidden: hideAll || resolved.first.source.kind === "none" || (session.translationOnly && resolved.second.source.kind === "ai"),
  };
  const second: RowView = {
    ...resolved.second, role: session.firstSubtitleOnTop ? "secondary" : "primary", logicalSubtitle: "second",
    hidden: hideAll || resolved.second.source.kind === "none",
  };
  return {
    primary: session.firstSubtitleOnTop ? first : second,
    secondary: session.firstSubtitleOnTop ? second : first,
    firstSubtitleOnTop: session.firstSubtitleOnTop, subtitlesVisible: session.subtitlesVisible,
  };
}
