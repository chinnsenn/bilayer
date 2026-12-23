import type { PageState } from "../lib/runtime";

export type FirstSubtitleOrigin = "human" | "asr" | "machine";

export type FirstSubtitleStatus =
  | { state: "on"; lang: string; source: FirstSubtitleOrigin }
  | { state: "off" }
  | { state: "reading" }
  | { state: "failed" };

function originFromTrack(origin: unknown): FirstSubtitleOrigin {
  if (origin === "asr") return "asr";
  if (origin === "site-translation") return "machine";
  return "human";
}

/** 从公开播放快照派生第一字幕只读四态；页面不可达或字幕轨未读出时归为 failed。 */
export function deriveFirstSubtitleStatus(page: PageState | null): FirstSubtitleStatus {
  if (!page) return { state: "failed" };
  if (page.subtitleAvailability === "unknown") return { state: "reading" };
  if (page.subtitleAvailability === "unread") return { state: "failed" };
  if (page.subtitleAvailability === "none") return { state: "off" };

  const first = page.resolved?.first;
  if (first && (first.status === "error" || first.reason === "bodyFailed")) {
    return { state: "failed" };
  }

  const source = first?.source;
  if (source?.kind === "track" && typeof source.key === "string") {
    const track = Array.isArray(page.tracks)
      ? page.tracks.find((item) => item.key === source.key)
      : undefined;
    const lang = typeof source.language === "string" && source.language
      ? source.language
      : typeof track?.language === "string" ? track.language : "";
    return { state: "on", lang, source: originFromTrack(track?.origin) };
  }

  if (page.nativeSelection?.state === "unknown") return { state: "reading" };
  return { state: "off" };
}
