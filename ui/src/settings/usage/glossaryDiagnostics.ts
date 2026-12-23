// [INPUT]: 诊断摘要、经采集偏好门控的原始块与当前播放元数据。
// [OUTPUT]: 软警告归属、原始词条与严格匹配当前播放的术语编辑定位。
// [POS]: 翻译状态及单句详情共用的术语软诊断投影。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossaryMismatch } from "../../../../extension/src/diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../../../../extension/src/glossary";
import type { PageState, SettingsSource } from "../../lib/runtime";

/** 旧诊断不能借当前播放器打开另一片或另一语言对的词条。 */
export function glossaryDiagnosticTarget(record: Record<string, unknown>, entityId: string,
  source: SettingsSource | null | undefined, state: PageState | null): Omit<GlossaryDrawerSelection, "token"> | null {
  if (!source || !state || typeof record.mediaId !== "string" || !record.mediaId
    || state.mediaId !== record.mediaId || state.contextKey !== source.contextKey) return null;
  const current = state.glossary;
  if (!current || typeof current !== "object" || Array.isArray(current)) return null;
  const glossary = current as Record<string, unknown>;
  if (glossary.mediaId !== record.mediaId || glossary.contextKey !== source.contextKey
    || typeof glossary.workId !== "string" || !glossary.workId
    || typeof record.sourceLanguage !== "string" || typeof record.targetLanguage !== "string"
    || glossary.sourceLanguage !== record.sourceLanguage || glossary.targetLanguage !== record.targetLanguage) return null;
  return { mediaId: record.mediaId, contextKey: source.contextKey,
    sourceLanguage: record.sourceLanguage, targetLanguage: record.targetLanguage,
    workId: glossary.workId, entityId, intent: "edit",
    ...(typeof glossary.title === "string" && glossary.title ? { title: glossary.title } : {}),
    ...(typeof glossary.netflixId === "string" ? { netflixId: glossary.netflixId } : {}),
    ...(glossary.netflixKind === 'series' || glossary.netflixKind === 'standalone' ? { netflixKind: glossary.netflixKind } : {}) };
}

interface GlossaryDiagnostic {
  glossaryMismatchCount?: unknown;
  glossaryMismatchCueIds?: unknown;
  response?: { block?: unknown } | null;
}

/** 摘要只用元数据计数，不需要开启正文采集，也不改变已接收状态。 */
export function glossaryMismatchCount(record: GlossaryDiagnostic): number {
  const value = record.glossaryMismatchCount;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** 元数据保留定位句 ID；不能把同块其他句的警告冒充当前句的警告。 */
export function glossaryMismatchCueIds(record: GlossaryDiagnostic): ReadonlySet<string> {
  return new Set(Array.isArray(record.glossaryMismatchCueIds)
    ? record.glossaryMismatchCueIds.filter((id): id is string => typeof id === "string") : []);
}

/** 词条正文仅随已开启且已确认的原始采集展示；按 cue 分组供详情逐行读取。 */
export function glossaryMismatchDetails(record: GlossaryDiagnostic, rawVisible: boolean): ReadonlyMap<string, readonly GlossaryMismatch[]> {
  const rows = new Map<string, GlossaryMismatch[]>();
  if (!rawVisible) return rows;
  const block = record.response?.block;
  if (!block || typeof block !== "object") return rows;
  const value = block as Record<string, unknown>;
  const mismatches = Array.isArray(value.glossaryMismatches) ? value.glossaryMismatches
    : Array.isArray(value.accepted) ? value.accepted.flatMap((raw) => {
      if (!raw || typeof raw !== "object") return [];
      const accepted = raw as Record<string, unknown>;
      return Array.isArray(accepted.glossaryMismatches) ? accepted.glossaryMismatches : [];
    }) : [];
  for (const raw of mismatches) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.entityId !== "string"
      || typeof item.source !== "string" || typeof item.target !== "string") continue;
    const mismatch: GlossaryMismatch = { id: item.id, entityId: item.entityId, source: item.source, target: item.target };
    const cue = rows.get(item.id);
    if (cue) cue.push(mismatch);
    else rows.set(item.id, [mismatch]);
  }
  return rows;
}
