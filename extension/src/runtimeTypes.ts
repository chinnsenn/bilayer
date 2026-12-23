import type { StoredSettings } from "./settingsTypes";

export type { StoredSettings };
interface TrackMetadata { key: string; language: string; label: string; type: string; format: "text" | "image" }
/** site-translation 必须指出真实文本源；human 不代表原文语言。 */
export type Track = TrackMetadata & (
  | { origin: "human" | "asr" }
  | { origin: "site-translation"; baseTrackKey: string }
);

interface SelectionContext {
  contextKey: string;
  /** 同一 context 内单调递增，下载临时切换不得发布成逻辑选择。 */
  revision: number;
  audioLanguage: string | null;
  recommendedTrackKey: string | null;
  siteLanguage: string;
}
export type NativeSelectionSnapshot = SelectionContext & (
  | { state: "unknown" | "off"; trackKey: null }
  | { state: "selected"; trackKey: string }
);
/** extension 按操作 ID / 事务所有权判定；外部用户更晚选择必须中止取轨事务。 */
export interface NativeSelectionEvent { snapshot: NativeSelectionSnapshot; cause: "external" | "extension" }
export interface TrackSelection {
  trackKey: string;
  preference: string;
  language: string;
}


export type RuntimeSettings = Partial<StoredSettings> & Record<string, unknown>;

export interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface MediaContext {
  siteId: string;
  siteName: string;
  active: boolean;
  isPlaybackPage: boolean;
  mediaId: string;
  watchId: string;
  contextKey: string;
  playbackUrl: string;
  url: string;
  /** 当前媒体的作品标题；普通投稿仅作用户确认的候选。 */
  title?: string;
  /** 已核验 Netflix 作品 ID；单体作品可使用自身 watch ID。 */
  netflixId?: string;
  netflixKind?: "series" | "standalone";
  titles?: string[];
  year?: number;
  originalLanguage?: string;
  seasonCount?: number;
  episodeCount?: number;
}

export interface TrackReport {
  payload?: unknown;
  tracks: Track[];
  contextChanged?: boolean;
  playerApi?: boolean;
  tracksComplete?: boolean;
  tracksUnread?: boolean;
  playerTrackKey?: string;
}

export interface SiteRegistry {
  siteForUrl(value: string): MediaContext | null;
  mediaIdFromUrl(value: string, options?: { includePlanned?: boolean }): string;
  canonicalMediaId(value: unknown): string;
  getSite(siteId: string): { id: string; name: string; active: boolean; homeUrl: string } | null;
  allowsSubtitleUrl(pageUrl: string, subtitleUrl: string): boolean;
}


export interface BridgeMessage {
  source?: string;
  type?: string;
  requestId?: string;
  contextKey?: string;
  mediaId?: string;
  videoId?: string;
  payload?: unknown;
  ok?: boolean;
  error?: string;
  status?: number;
  [key: string]: unknown;
}

export interface TranslationItem {
  id: string;
  text: string;
}

export interface TranslationMessage {
  sourceLanguage: string;
  targetLanguage: string;
  items: TranslationItem[];
  contextBefore?: string[];
  contextAfter?: string[];
}

export interface TranslationCacheIdentity {
  providerId: string;
  model: string;
  /** providerHeaders.modelParametersKey 的规范 JSON 摘要；不包含请求头。 */
  modelParametersKey: string;
}

export function isTranslationCacheIdentity<T>(value: T): value is T & TranslationCacheIdentity {
  if (typeof value !== "object" || value === null) return false;
  return "providerId" in value && typeof value.providerId === "string" && /^[\w-]{1,48}$/.test(value.providerId)
    && "model" in value && typeof value.model === "string" && /^[^\s\x00-\x1f]{1,120}$/.test(value.model)
    && "modelParametersKey" in value && typeof value.modelParametersKey === "string";
}

export interface AnnotationCandidate {
  id: string;
  reading: string;
  partOfSpeech?: string | readonly string[];
}

export interface AnnotationSpan {
  occurrenceId: string;
  start: number;
  end: number;
  surface: string;
  candidates: AnnotationCandidate[];
}

export interface AnnotationRow {
  id: string;
  bodyVersion: string;
  body: string;
  contextBefore?: string[];
  contextAfter?: string[];
  spans: AnnotationSpan[];
}

export interface AnnotationSelection {
  occurrenceId: string;
  candidateId: string;
}
