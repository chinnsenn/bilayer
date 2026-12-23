// [INPUT]: Redacted source-term and displayed-cue session counts.
// [OUTPUT]: Localized status text; unknown evidence never becomes a zero-hit claim.
// [POS]: Player glossary presentation shared by the closed row and quick view.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PlayerMenuGlossary } from "../contracts/playerMenu";
type Translate = (key: string, options: { p1?: string; defaultValue: string }) => string;
export function glossarySourceCountText(value: PlayerMenuGlossary, t: Translate, language: string): string {
  if (value.sourceEntryCount === undefined) return "";
  return t("glossarySourceEntryCount", { p1: String(value.sourceEntryCount),
    defaultValue: language.startsWith("zh") ? "{{p1}} 条可匹配的原文词条" : "{{p1}} usable source terms" });
}
export function glossaryPlaybackHitText(value: PlayerMenuGlossary, t: Translate, language: string): string {
  if (value.ai === false || !value.workId) return "";
  const chinese = language.startsWith("zh");
  const count = value.sessionHitCount ?? 0;
  if (value.sessionHitStatus === "observed") return t("glossaryPlaybackHits", { p1: String(count),
    defaultValue: chinese ? "本次播放：命中 {{p1}} 个词条" : "This playback: {{p1}} terms matched" });
  if (value.sessionHitStatus === "none") return t("glossaryPlaybackHitsNone", {
    defaultValue: chinese ? "本次播放：已显示的字幕尚未命中词条" : "This playback: no matches in displayed cues yet" });
  if (count) return t("glossaryPlaybackHitsPartial", { p1: String(count),
    defaultValue: chinese ? "本次播放：至少命中 {{p1}} 个词条，部分字幕未核验" : "This playback: at least {{p1}} terms matched; some cues unchecked" });
  return t("glossaryPlaybackHitsUnknown", {
    defaultValue: chinese ? "本次播放：命中情况未知" : "This playback: matches unknown" });
}
