// [INPUT]: Redacted source-term and displayed-cue session counts.
// [OUTPUT]: Localized status text; unknown evidence never becomes a zero-hit claim.
// [POS]: Player glossary presentation shared by the closed row and quick view.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PlayerMenuGlossary } from "../contracts/playerMenu";
type Translate = (key: string, options?: { p1?: string; count?: number }) => string;
export function glossarySourceCountText(value: PlayerMenuGlossary, t: Translate, _language?: string): string {
  if (value.sourceEntryCount === undefined) return "";
  return t("glossarySourceEntryCount", { count: value.sourceEntryCount, p1: String(value.sourceEntryCount) });
}
export function glossaryPlaybackHitText(value: PlayerMenuGlossary, t: Translate, _language?: string): string {
  if (value.ai === false || !value.workId) return "";
  const count = value.sessionHitCount ?? 0;
  if (value.sessionHitStatus === "observed") return t("glossaryPlaybackHits", { count, p1: String(count) });
  if (value.sessionHitStatus === "none") return t("glossaryPlaybackHitsNone");
  if (count) return t("glossaryPlaybackHitsPartial", { count, p1: String(count) });
  return t("glossaryPlaybackHitsUnknown");
}
