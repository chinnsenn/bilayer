// [INPUT]: 当前作品身份、字幕原语言与 AI 目标语言。
// [OUTPUT]: 共享术语表视图、消息合同与可选数据源域名。
// [POS]: 播放器、设置页面与后台之间的纯数据边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export const GLOSSARY_DEFAULT_SOURCES = ["wikidata", "tvmaze", "anilist"] as const;
export const GLOSSARY_SOURCES = [...GLOSSARY_DEFAULT_SOURCES, "tmdb"] as const;
export type GlossarySource = typeof GLOSSARY_SOURCES[number];
export type GlossaryLinks = Partial<Record<GlossarySource | "imdb" | "tvdb", string>>;
export const GLOSSARY_SOURCE_ORIGINS: Record<GlossarySource, string[]> = {
  wikidata: ["https://www.wikidata.org/*", "https://query.wikidata.org/*"],
  tvmaze: ["https://api.tvmaze.com/*"], anilist: ["https://graphql.anilist.co/*"],
  tmdb: ["https://api.themoviedb.org/*"],
};
export const GLOSSARY_ORIGINS = Object.values(GLOSSARY_SOURCE_ORIGINS).flat();
export function isGlossarySource(value: unknown): value is GlossarySource {
  return GLOSSARY_SOURCES.some(source => source === value);
}
export const GLOSSARY_MAX_LABEL_LENGTH = 256;
export const GLOSSARY_MAX_ALIASES = 16;
export type GlossaryName = {
  label?: string;
  aliases?: string[];
  reading?: string;
  source: GlossarySource | "llm" | "user";
  sources?: GlossarySource[];
};
export type GlossaryBridgeName = { text: string; source: GlossarySource | "llm" | "user" };
export type GlossaryActor = { entityId: string; source: GlossarySource; kind: "cast" | "voice" };
export type GlossaryInferenceCandidate = {
  candidateId: string;
  source: string;
  sourceLanguage: string;
  targetLanguage: string;
  kind: GlossaryEntry["kind"];
  entityId?: string;
  confidence: "candidate" | "verified";
  evidence: "speaker" | "mentions";
  occurrences: number;
  modelProviderId?: string;
  modelName?: string;
  modelParametersKey?: string;
  generation?: string;
};
export type GlossaryEntry = {
  externalRefs?: GlossaryLinks;
  bridgeNames?: GlossaryBridgeName[];
  actors?: GlossaryActor[];
  entityId: string;
  kind: "character" | "person" | "place" | "org" | "term";
  names: Record<string, GlossaryName>;
  /** 管理视图保留已删除词条以支持恢复；翻译读取排除这些词条。 */
  deleted?: boolean;
  /** 本地观看记录；名称不进入默认播放摘要或脱敏报告。 */
  seenAt?: number;
  firstSeenAt?: number;
  custom?: boolean;
  automaticNames?: Record<string, GlossaryName>;
};
export type GlossaryView = {
  links?: GlossaryLinks;
  inferenceCandidates?: GlossaryInferenceCandidate[];
  missingSourceNames?: boolean;
  workId: string; title: string; entries: GlossaryEntry[];
  qid?: string; manual?: boolean; fetchedAt?: number; languages?: string[];
};
export type GlossaryWorkSummary = {
  links?: GlossaryLinks;
  workId: string; title: string; qid?: string; entryCount: number;
  pendingInferenceCount?: number;
  languages: string[]; mediaIds: string[]; fetchedAt?: number;
  bindings?: Array<{ mediaId: string; netflixId?: string }>;
};
export type GlossaryCandidate = {
  qid?: string; title: string; description?: string; year?: string;
  source?: GlossarySource; id?: string; links?: GlossaryLinks;
  kind?: "series" | "standalone"; titles?: string[]; originalLanguage?: string;
  episodeCount?: number; seasonCount?: number;
};
/** 保存在抽屉授权中，不把字幕正文放进 URL 或浏览器历史。 */
export type GlossaryDrawerSelection = {
  token: string; mediaId: string; contextKey: string;
  sourceLanguage: string; targetLanguage: string;
  workId?: string; entityId?: string; title?: string; netflixId?: string;
  netflixKind?: 'series' | 'standalone';
  intent: "view" | "edit" | "add" | "select";
  sourceText?: string;
};
export const DRAWER_GLOSSARY_EDIT = "BILAYER_GLOSSARY_EDIT";
export type GlossaryMessage = {
  type: "glossary";
  action: "resolve" | "read" | "search" | "select" | "upsert" | "delete" | "restore"
    | "list" | "readWork" | "refresh" | "unbind" | "deleteWork" | "undo" | "acceptInference" | "rejectInference";
  mediaId: string;
  sourceLanguage: string;
  targetLanguage: string;
  contextKey?: string;
  title?: string;
  provider?: GlossarySource; sourceId?: string;
  netflixKind?: "series" | "standalone";
  year?: number; originalLanguage?: string; titles?: string[];
  seasonCount?: number; episodeCount?: number;
  netflixId?: string;
  query?: string;
  qid?: string;
  entityId?: string;
  workId?: string;
  candidateId?: string;
  inferenceUndoToken?: string;
  reading?: string;
  source?: string;
  target?: string;
  aliases?: string[];
};
/** Non-secret per-cue provenance (workId + entityIds only; never contains labels/text and never exported to diagnostics or backups). */
export interface GlossaryCueHitEvidence { workId: string; entityIds: readonly string[] }
export interface GlossaryPlaybackCue {
  mediaId: string; contextKey: string; sourceLanguage: string; targetLanguage: string;
  cueId: string; hits?: GlossaryCueHitEvidence;
}
export type GlossaryResponse = {
  queried?: GlossarySource[];
  failures?: Partial<Record<GlossarySource, "permission" | "network" | "rate_limit" | "invalid_key">>;
  ok: boolean; view?: GlossaryView; candidates?: GlossaryCandidate[]; works?: GlossaryWorkSummary[];
  inferenceUndoToken?: string;
  errorCode?: "permission" | "network" | "storage" | "disabled" | "stale";
};
