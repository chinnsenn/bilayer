// [INPUT]: 依赖 background_db 的 IndexedDB 连接、缓存身份与容量政策。
// [OUTPUT]: 提供翻译与日语标注缓存读写、用量统计及带 generation 的清除。
// [POS]: background 缓存存储层，通过 META 事务完成顺序发布会话缓存变更。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { isRecord } from "./types";
import { openBackgroundDb as open } from "./background_db";
import { isTranslationCacheIdentity, type TranslationCacheIdentity } from "../runtimeTypes";
import { isTranslationSourceVersion, sha256Hex, translationCacheSourceKey } from "../translationCacheKey";
import { CACHE_DEFAULTS } from "../settingsDefaults";
import type { ApiKind } from "../settingsTypes";
import type { GlossaryCueHitEvidence } from "../glossary";

export interface Generation {
  global: number;
  episode: number;
}
export type CacheMode = "local" | "session";
export interface CacheSettings {
  maxBytes?: number;
  retentionDays?: number;
  /** 缺省按 local 持久化；生产入口总是注入已解析政策。 */
  mode?: CacheMode;
}
export interface SourceRow {
  sourceId: string;
  mediaId: string;
  sourceTrackKey: string;
  sourceLanguage: string;
  trackKind: string;
  texts: string[];
  createdAt: number;
  lastUsedAt: number;
  inFlightUntil?: number;
  bytes: number;
}
export interface BatchItem {
  id: string;
  text: string;
  sourceText: string;
  translatedText: string;
}
export interface BatchRow extends TranslationCacheIdentity {
  id: string;
  sourceId: string;
  mediaId: string;
  itemIndices: number[];
  beforeIndices: number[];
  afterIndices: number[];
  items: BatchItem[];
  targetLanguage: string;
  semanticIntent: string;
  translationSemantics: string;
  provenance: unknown;
  createdAt: number;
  lastUsedAt: number;
  bytes: number;
}
export interface AnnotationCacheRow {
  cacheKey: string;
  mediaId: string;
  identityJson: string;
  selections: unknown[];
  createdAt: number;
  lastUsedAt: number;
  bytes: number;
}
export interface CueIdentity extends TranslationCacheIdentity {
  mediaId: string;
  sourceTrackKey: string;
  /** 来源轨道全部 cue 的规范时间线 SHA-256 摘要：同轨改字、增删位移或重组即隔离缓存。 */
  sourceVersion: string;
  sourceLanguage: string;
  targetLanguage: string;
  endpoint: string;
  apiKind: ApiKind;
  promptVersion: string;
  /** 自定义风格指南的摘要：改指南即换身份，正文不落盘。 */
  styleGuideKey: string;
}
export interface CueCacheRow {
  identityKey: string;
  identity: CueIdentity;
  cueId: string;
  text: string;
  glossaryHits?: GlossaryCueHitEvidence;
  provenance: { blockId: string; generation: number; planRevision: number };
  createdAt: number;
  lastUsedAt: number;
  bytes: number;
}
export interface SourceInput {
  mediaId?: unknown;
  sourceLanguage?: unknown;
  sourceTrackKey?: unknown;
  trackKind?: unknown;
  texts?: unknown;
}
interface ValidSource {
  mediaId: string;
  sourceTrackKey: string;
  sourceLanguage: string;
  trackKind: string;
  texts: string[];
}
export interface ReadQuery {
  mediaId?: unknown;
  sourceLanguage?: unknown;
  sourceTrackKey?: unknown;
  trackKind?: unknown;
  targetLanguage?: unknown;
  semanticIntent?: unknown;
  providerId?: unknown;
  model?: unknown;
  modelParametersKey?: unknown;
}
export interface CommitBatchInput extends TranslationCacheIdentity {
  mediaId?: unknown;
  sourceId: string;
  sourceLanguage: unknown;
  sourceTrackKey: string;
  trackKind: unknown;
  generation?: Generation;
  itemIndices: number[];
  beforeIndices: number[];
  afterIndices: number[];
  sourceTexts: string[];
  beforeTexts: string[];
  afterTexts: string[];
  items: BatchItem[];
  targetLanguage: string;
  semanticIntent?: unknown;
  provenance: unknown;
  createdAt?: number;
}
export interface CommitJapaneseAnnotationInput {
  mediaId?: unknown;
  cacheKey: unknown;
  identityJson: unknown;
  selections: unknown;
  generation?: Generation;
  createdAt?: number;
}
type Outcome = { ok: boolean; [key: string]: unknown };
export type JapaneseAnnotationRead =
  | { ok: false; errorCode: string }
  | { ok: true; value: { mediaId: string; selections: unknown[]; createdAt: number } | null };
export interface JapaneseAnnotationCommit {
  ok: boolean;
  errorCode?: string;
  persisted?: boolean;
  reason?: string;
  generation?: Generation;
}

const SOURCES = "cacheSources";
const BATCHES = "cacheBatches";
const ANNOTATIONS = "japaneseAnnotationRows";
const CUES = "cues";
const META = "meta";
const encoder = new TextEncoder();
const requestResult = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("storage_idb_request"));
});
const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("storage_idb_transaction"));
});
const clone = <T>(value: T): T => structuredClone(value);
const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength;
/** 容量缺失按设置默认收口；显式 0 是设置页写明的“不限”，不能当缺省处理。 */
const capacityOf = (settings: CacheSettings): number => settings.maxBytes ?? CACHE_DEFAULTS.aiCacheMaxMiB * 1048576;
/** 保留期缺失按设置默认；显式 0 保留“不按时间淘汰”的既有语义。 */
const retentionCutoff = (settings: CacheSettings): number => {
  const days = settings.retentionDays ?? CACHE_DEFAULTS.aiCacheRetentionDays;
  return days ? Date.now() - days * 86400000 : 0;
};
/** session 模式的逐 cue 正文只存活于当前 background 实例：不写 cues 表，会话/worker 结束即消失。 */
const sessionCues = new Map<string, Map<string, CueCacheRow>>();
function forgetSessionCues(mediaId: unknown): void {
  if (mediaId == null) { sessionCues.clear(); return; }
  for (const [identityKey, rows] of sessionCues) {
    for (const [cueId, row] of rows) if (row.identity.mediaId === mediaId) rows.delete(cueId);
    if (!rows.size) sessionCues.delete(identityKey);
  }
}
function validSource(input: unknown): input is ValidSource {
  return isRecord(input) && typeof input.mediaId === "string" && /^[a-z]+:[^\s]+$/.test(input.mediaId) &&
    typeof input.sourceTrackKey === "string" && input.sourceTrackKey.length > 0 &&
    typeof input.sourceLanguage === "string" && typeof input.trackKind === "string" &&
    Array.isArray(input.texts) && input.texts.length > 0 && input.texts.every((text: unknown) => typeof text === "string");
}
async function registerSource(rawInput: unknown, mode: string, settings: CacheSettings = {}): Promise<Outcome> {
  if (!validSource(rawInput)) return { ok: false, errorCode: "configuration" };
  const input: ValidSource = rawInput;
  // 来源键与散列只来自共享单源：会话快照与本地行键必须同形。
  const sourceId = await sha256Hex(translationCacheSourceKey(input));
  if (mode !== "local") return { ok: true, sourceId, persisted: false };
  const db = await open();
  const tx = db.transaction(SOURCES, "readwrite");
  const complete = done(tx);
  const maxBytes = capacityOf(settings);
  const store = tx.objectStore(SOURCES);
  let inserted = false;
  const existing = store.get(sourceId);
  existing.onsuccess = () => {
    if (existing.result) {
      existing.result.lastUsedAt = Date.now();
      existing.result.inFlightUntil = Date.now() + 60000;
      store.put(existing.result);
      return;
    }
    const source: SourceRow = { sourceId, mediaId: input.mediaId, sourceTrackKey: input.sourceTrackKey, sourceLanguage: input.sourceLanguage, trackKind: input.trackKind,
      texts: clone(input.texts), createdAt: Date.now(), lastUsedAt: Date.now(), inFlightUntil: Date.now() + 60000, bytes: 0 };
    source.bytes = bytesOf(source);
    if (maxBytes > 0 && source.bytes > maxBytes) { inserted = false; return; }
    store.put(source);
    inserted = true;
  };
  await complete;
  if (inserted || maxBytes) await enforceCap(db, maxBytes, new Set([sourceId]));
  return { ok: true, sourceId, persisted: inserted || Boolean(await source(sourceId)) };
}
function compatible(batch: BatchRow, query: ReadQuery): boolean {
  const intent = String(query.semanticIntent ?? "").trim() || "default-v1";
  return isTranslationCacheIdentity(query) && batch.providerId === query.providerId && batch.model === query.model &&
    batch.modelParametersKey === query.modelParametersKey && batch.targetLanguage === query.targetLanguage &&
    batch.semanticIntent === intent && batch.translationSemantics === "cue-v1";
}
async function read(rawQuery: ReadQuery, settings: CacheSettings = {}): Promise<Outcome> {
  if (!isTranslationCacheIdentity(rawQuery)) return { ok: true, snapshots: [] };
  const query = rawQuery;
  const db = await open();
  await prune(db, settings);
  const cutoff = retentionCutoff(settings);
  const snapshot = await readRows(db, cutoff);
  const selectedSources = snapshot.sources.filter((source) => source.mediaId === query.mediaId &&
    source.sourceTrackKey === query.sourceTrackKey && source.sourceLanguage === query.sourceLanguage && source.trackKind === query.trackKind);
  const snapshots: Array<{ sourceId: string } & Record<string, unknown>> = [];
  for (const source of selectedSources) {
    const matching = snapshot.batches.filter((batch) => batch.sourceId === source.sourceId && compatible(batch, query))
      .sort((a, b) => b.createdAt - a.createdAt || Number(b.id.slice(6)) - Number(a.id.slice(6)))
      .map(({ id, itemIndices, beforeIndices, afterIndices, items, targetLanguage, semanticIntent,
        translationSemantics, provenance, createdAt, providerId, model, modelParametersKey }) => ({ id, itemIndices,
        beforeIndices, afterIndices, items: items.map(({ id, text, sourceText, translatedText }) => ({ id, text, sourceText, translatedText })),
        targetLanguage, semanticIntent, translationSemantics, provenance, createdAt, providerId, model, modelParametersKey }));
    if (!matching.length) continue;
    snapshots.push({ sourceId: source.sourceId, mediaId: source.mediaId, sourceTrackKey: source.sourceTrackKey, sourceLanguage: source.sourceLanguage, trackKind: source.trackKind, texts: source.texts, batches: matching });
  }
  const usedSourceIds = new Set(snapshots.map((item) => item.sourceId));
  await touchSources(db, usedSourceIds);
  return { ok: true, snapshots };
}
async function readRows(db: IDBDatabase, cutoff: number): Promise<{ sources: SourceRow[]; batches: BatchRow[] }> {
  const tx = db.transaction([SOURCES, BATCHES], "readonly");
  const donePromise = done(tx);
  const sourceRequest = tx.objectStore(SOURCES).getAll();
  const batchRequest = tx.objectStore(BATCHES).getAll();
  const rows = await new Promise<{ sources: SourceRow[]; batches: BatchRow[] }>((resolve, reject) => {
    let remaining = 2;
    const finish = () => { if (--remaining === 0) resolve({ sources: sourceRequest.result, batches: batchRequest.result }); };
    sourceRequest.onsuccess = batchRequest.onsuccess = finish;
    sourceRequest.onerror = batchRequest.onerror = () => reject(new Error("storage_idb_request"));
  });
  await donePromise;
  return { sources: rows.sources, batches: rows.batches.filter((row) => row.createdAt >= cutoff) };
}
async function touchSources(db: IDBDatabase, sourceIds: Set<string>): Promise<void> {
  if (!sourceIds.size) return;
  const tx = db.transaction(SOURCES, "readwrite");
  const complete = done(tx);
  const store = tx.objectStore(SOURCES);
  for (const sourceId of sourceIds) {
    const request = store.get(sourceId);
    request.onsuccess = () => { if (request.result) { request.result.lastUsedAt = Date.now(); store.put(request.result); } };
  }
  await complete;
}
function sumBytes(rows: readonly { bytes: number }[]): number {
  let bytes = 0;
  for (const row of rows) bytes += row.bytes;
  return bytes;
}
async function usage(db: IDBDatabase) {
  const tx = db.transaction([SOURCES, BATCHES, ANNOTATIONS, CUES], "readonly"), complete = done(tx);
  const sources = tx.objectStore(SOURCES).getAll(), batches = tx.objectStore(BATCHES).getAll();
  const annotations = tx.objectStore(ANNOTATIONS).getAll(), cues = tx.objectStore(CUES).getAll();
  const rows = await new Promise<{ sources: SourceRow[]; batches: BatchRow[]; annotations: AnnotationCacheRow[]; cues: CueCacheRow[] }>((resolve, reject) => {
    let remaining = 4;
    const finish = () => { if (--remaining === 0) resolve({ sources: sources.result, batches: batches.result, annotations: annotations.result, cues: cues.result }); };
    sources.onsuccess = batches.onsuccess = annotations.onsuccess = cues.onsuccess = finish;
    sources.onerror = batches.onerror = annotations.onerror = cues.onerror = () => reject(new Error("storage_idb_request"));
  });
  await complete;
  return { ...rows, bytes: sumBytes(rows.sources) + sumBytes(rows.batches) + sumBytes(rows.annotations) + sumBytes(rows.cues) };
}
async function stats(rawMediaId: unknown, settings: CacheSettings = {}): Promise<Outcome> {
  const mediaId = rawMediaId ?? null;
  const db = await open();
  await prune(db, settings);
  const { sources, batches, annotations, cues, bytes } = await usage(db);
  const episodes = new Set(sources.map(source => source.mediaId));
  for (const row of annotations) episodes.add(row.mediaId);
  for (const row of cues) episodes.add(row.identity.mediaId);
  const currentSources = mediaId == null ? [] : sources.filter(source => source.mediaId === mediaId);
  const currentIds = new Set(currentSources.map(source => source.sourceId));
  const currentBatches = batches.filter(batch => currentIds.has(batch.sourceId));
  const currentAnnotations = mediaId == null ? [] : annotations.filter(row => row.mediaId === mediaId);
  const currentCues = mediaId == null ? [] : cues.filter(row => row.identity.mediaId === mediaId);
  const subtitleCount = (rows: BatchRow[]) => new Set(rows.flatMap(batch => batch.itemIndices.map(index => JSON.stringify([
    batch.sourceId, index, batch.targetLanguage, batch.semanticIntent, batch.translationSemantics, batch.providerId, batch.model, batch.modelParametersKey
  ])))).size;
  return { ok: true, bytes, subtitleCount: subtitleCount(batches) + cues.length, annotationCount: annotations.length, episodeCount: episodes.size,
    currentEpisodeBytes: sumBytes(currentSources) + sumBytes(currentBatches) + sumBytes(currentAnnotations) + sumBytes(currentCues),
    currentEpisodeSubtitleCount: subtitleCount(currentBatches) + currentCues.length, currentEpisodeAnnotationCount: currentAnnotations.length, storageError: null };
}
async function prune(db: IDBDatabase, settings: CacheSettings): Promise<void> {
  const cutoff = retentionCutoff(settings);
  const tx = db.transaction([SOURCES, BATCHES, ANNOTATIONS, CUES], "readwrite"), complete = done(tx);
  const sources = tx.objectStore(SOURCES), batches = tx.objectStore(BATCHES), annotations = tx.objectStore(ANNOTATIONS), cues = tx.objectStore(CUES);
  const sourceRequest = sources.getAll(), batchRequest = batches.getAll(), annotationRequest = annotations.getAll(), cueRequest = cues.getAll();
  let remaining = 4;
  const expire = () => {
    if (--remaining !== 0) return;
    const liveSourceIds = new Set<string>();
    for (const batch of batchRequest.result as BatchRow[]) {
      if (batch.createdAt < cutoff) batches.delete(batch.id);
      else liveSourceIds.add(batch.sourceId);
    }
    for (const source of sourceRequest.result as SourceRow[]) {
      if (!liveSourceIds.has(source.sourceId) && source.createdAt < cutoff && (source.inFlightUntil ?? 0) <= Date.now()) sources.delete(source.sourceId);
    }
    for (const row of annotationRequest.result as AnnotationCacheRow[]) if (row.createdAt < cutoff) annotations.delete(row.cacheKey);
    // 逐 cue 的保留期按最近一次使用计算（阅读即 touch）；旧批次与注音仍按 createdAt。
    for (const row of cueRequest.result as CueCacheRow[]) if (row.lastUsedAt < cutoff) cues.delete([row.identityKey, row.cueId]);
  };
  sourceRequest.onsuccess = batchRequest.onsuccess = annotationRequest.onsuccess = cueRequest.onsuccess = expire;
  await complete;
  await enforceCap(db, capacityOf(settings));
}
async function enforceCap(db: IDBDatabase, maxBytes: number, protectedSourceIds: Set<string> = new Set(), protectedAnnotationKeys: Set<string> = new Set()): Promise<void> {
  if (!maxBytes) return;
  const tx = db.transaction([SOURCES, BATCHES, ANNOTATIONS, CUES], "readwrite"), complete = done(tx);
  const sources = tx.objectStore(SOURCES), batches = tx.objectStore(BATCHES), annotations = tx.objectStore(ANNOTATIONS), cues = tx.objectStore(CUES);
  const sourceRequest = sources.getAll(), batchRequest = batches.getAll(), annotationRequest = annotations.getAll(), cueRequest = cues.getAll();
  let remaining = 4;
  const evict = () => {
    if (--remaining !== 0) return;
    const sourceRows: SourceRow[] = sourceRequest.result, batchRows: BatchRow[] = batchRequest.result;
    const annotationRows: AnnotationCacheRow[] = annotationRequest.result, cueRows: CueCacheRow[] = cueRequest.result;
    let excess = sumBytes(sourceRows) + sumBytes(batchRows) + sumBytes(annotationRows) + sumBytes(cueRows) - maxBytes;
    const now = Date.now();
    type Candidate =
      | { kind: "source"; row: SourceRow; protected: boolean; usedAt: number }
      | { kind: "annotation"; row: AnnotationCacheRow; protected: boolean; usedAt: number }
      | { kind: "cue"; row: CueCacheRow; protected: boolean; usedAt: number };
    const sorted: Candidate[] = [
      ...sourceRows.filter(source => !protectedSourceIds.has(source.sourceId)).map((source): Candidate => ({ kind: "source", row: source,
        protected: (source.inFlightUntil ?? 0) > now, usedAt: source.lastUsedAt ?? source.createdAt })),
      ...annotationRows.filter(row => !protectedAnnotationKeys.has(row.cacheKey)).map((row): Candidate => ({ kind: "annotation", row,
        protected: false, usedAt: row.lastUsedAt ?? row.createdAt })),
      ...cueRows.map((row): Candidate => ({ kind: "cue", row, protected: false, usedAt: row.lastUsedAt }))
    ].sort((a, b) => Number(a.protected) - Number(b.protected) || a.usedAt - b.usedAt);
    for (const candidate of sorted) {
      if (excess <= 0) break;
      if (candidate.kind === "annotation") {
        annotations.delete(candidate.row.cacheKey); excess -= candidate.row.bytes;
      } else if (candidate.kind === "cue") {
        cues.delete([candidate.row.identityKey, candidate.row.cueId]); excess -= candidate.row.bytes;
      } else {
        sources.delete(candidate.row.sourceId); excess -= candidate.row.bytes;
        for (const batch of batchRows) if (batch.sourceId === candidate.row.sourceId) { batches.delete(batch.id); excess -= batch.bytes; }
      }
    }
  };
  sourceRequest.onsuccess = batchRequest.onsuccess = annotationRequest.onsuccess = cueRequest.onsuccess = evict;
  await complete;
}
async function commitBatch(rawInput: CommitBatchInput, settings: CacheSettings = {}): Promise<Outcome> {
  if (!isTranslationCacheIdentity(rawInput)) return { ok: false, errorCode: "configuration" };
  const input = rawInput;
  const db = await open();
  const tx = db.transaction([SOURCES, BATCHES, META], "readwrite");
  const complete = done(tx);
  const sources = tx.objectStore(SOURCES), batches = tx.objectStore(BATCHES), meta = tx.objectStore(META);
  let outcome: Outcome = { ok: false, errorCode: "cache_source_mismatch" }, rejected = false;
  const globalRequest = meta.get("translationCacheGeneration");
  const episodeRequest = meta.get(`translationCacheGeneration:${input.mediaId}`);
  globalRequest.onsuccess = () => {
    episodeRequest.onsuccess = () => {
      const generation: Generation = { global: Number(globalRequest.result?.value ?? 0), episode: Number(episodeRequest.result?.value ?? 0) };
      if (generation.global !== input.generation?.global || generation.episode !== input.generation?.episode) {
        outcome = { ok: false, errorCode: "stale_generation" }; rejected = true; tx.abort(); return;
      }
      const sourceRequest = sources.get(input.sourceId);
      sourceRequest.onsuccess = () => {
        const source: SourceRow | undefined = sourceRequest.result;
        if (!source || source.mediaId !== input.mediaId || source.sourceTrackKey !== input.sourceTrackKey || source.sourceLanguage !== input.sourceLanguage || source.trackKind !== input.trackKind) {
          outcome = { ok: false, errorCode: "cache_source_mismatch" }; rejected = true; tx.abort(); return;
        }
        const arraysValid = (indices: number[], texts: string[]) => Array.isArray(indices) && Array.isArray(texts) && indices.length === texts.length &&
          indices.every((index, position) => Number.isInteger(index) && index >= 0 && index < source.texts.length && source.texts[index] === texts[position]);
        if (!Array.isArray(input.items) || !arraysValid(input.itemIndices, input.sourceTexts) || !arraysValid(input.beforeIndices, input.beforeTexts) ||
            !arraysValid(input.afterIndices, input.afterTexts) || input.itemIndices.length !== input.items.length ||
            input.items.some((item, position) => !item || typeof item.id !== "string" || typeof item.text !== "string" ||
              item.sourceText !== input.sourceTexts[position] || item.translatedText !== item.text)) {
          outcome = { ok: false, errorCode: "cache_source_mismatch" }; rejected = true; tx.abort(); return;
        }
        const sequenceRequest = meta.get("translationCacheSequence");
        sequenceRequest.onsuccess = () => {
          const sequence = Number(sequenceRequest.result?.value ?? 0) + 1;
          const batch: BatchRow = { id: `batch-${sequence}`, sourceId: source.sourceId, mediaId: source.mediaId, itemIndices: clone(input.itemIndices),
            beforeIndices: clone(input.beforeIndices), afterIndices: clone(input.afterIndices),
            items: input.items.map(({ id, text, sourceText, translatedText }) => ({ id, text, sourceText, translatedText })),
            targetLanguage: input.targetLanguage, providerId: input.providerId, model: input.model, modelParametersKey: input.modelParametersKey,
            semanticIntent: String(input.semanticIntent ?? "").trim() || "default-v1", translationSemantics: "cue-v1",
            provenance: clone(input.provenance), createdAt: input.createdAt ?? Date.now(), lastUsedAt: Date.now(), bytes: 0 };
          batch.bytes = bytesOf(batch); source.lastUsedAt = Date.now(); source.inFlightUntil = 0;
          source.bytes = bytesOf(source);
          batches.put(batch);
          sources.put(source);
          meta.put({ key: "translationCacheSequence", value: sequence });
          outcome = { ok: true, id: batch.id, generation };
        };
      };
    };
  };
  try { await complete; }
  catch (error) { if (rejected) return outcome; throw error; }
  if (outcome.ok) await enforceCap(db, capacityOf(settings));
  return outcome;
}
async function readJapaneseAnnotation(cacheKey: unknown, identityJson: unknown, settings: CacheSettings = {}): Promise<JapaneseAnnotationRead> {
  if (typeof cacheKey !== "string" || !cacheKey || typeof identityJson !== "string") return { ok: false, errorCode: "configuration" };
  const db = await open();
  await prune(db, settings);
  const tx = db.transaction(ANNOTATIONS, "readwrite");
  const complete = done(tx);
  const store = tx.objectStore(ANNOTATIONS), request = store.get(cacheKey);
  let value: { mediaId: string; selections: unknown[]; createdAt: number } | null = null;
  request.onsuccess = () => {
    const row: AnnotationCacheRow | undefined = request.result;
    if (!row || row.identityJson !== identityJson) return;
    row.lastUsedAt = Date.now();
    store.put(row);
    value = { mediaId: row.mediaId, selections: clone(row.selections), createdAt: row.createdAt };
  };
  await complete;
  return { ok: true, value };
}
async function commitJapaneseAnnotation(rawInput: CommitJapaneseAnnotationInput, settings: CacheSettings = {}): Promise<JapaneseAnnotationCommit> {
  const input = rawInput;
  const generationInput = input.generation;
  if (!input.mediaId || typeof input.mediaId !== "string" || typeof input.cacheKey !== "string" || !input.cacheKey || typeof input.identityJson !== "string"
      || !Array.isArray(input.selections) || !generationInput) return { ok: false, errorCode: "configuration" };
  const row: AnnotationCacheRow = { cacheKey: input.cacheKey, mediaId: input.mediaId, identityJson: input.identityJson,
    selections: clone(input.selections), createdAt: input.createdAt ?? Date.now(), lastUsedAt: Date.now(), bytes: 0 };
  row.bytes = bytesOf(row);
  const maxBytes = capacityOf(settings);
  if (maxBytes > 0 && row.bytes > maxBytes) {
    return { ok: true, persisted: false, reason: "entry_exceeds_capacity" };
  }
  const db = await open();
  const tx = db.transaction([ANNOTATIONS, META], "readwrite");
  const complete = done(tx);
  const annotations = tx.objectStore(ANNOTATIONS), meta = tx.objectStore(META);
  const globalRequest = meta.get("translationCacheGeneration");
  const episodeRequest = meta.get(`translationCacheGeneration:${input.mediaId}`);
  let outcome: JapaneseAnnotationCommit = { ok: false, errorCode: "stale_generation" }, rejected = false;
  const save = () => {
    if (--pendingReads !== 0) return;
    const generation: Generation = { global: Number(globalRequest.result?.value ?? 0), episode: Number(episodeRequest.result?.value ?? 0) };
    if (generation.global !== generationInput.global || generation.episode !== generationInput.episode) {
      outcome = { ok: false, errorCode: "stale_generation" };
      rejected = true;
      tx.abort();
      return;
    }
    annotations.put(row);
    outcome = { ok: true, persisted: true, generation };
  };
  let pendingReads = 2;
  globalRequest.onsuccess = episodeRequest.onsuccess = save;
  try { await complete; } catch (error) { if (rejected) return outcome; throw error; }
  if (outcome.ok) await enforceCap(db, maxBytes, new Set(), new Set([input.cacheKey]));
  return outcome;
}
async function clear(rawMediaId?: unknown): Promise<Outcome> {
  const mediaId = rawMediaId ?? null;
  const db = await open();
  const tx = db.transaction([SOURCES, BATCHES, ANNOTATIONS, CUES, META], "readwrite"), complete = done(tx);
  const sources = tx.objectStore(SOURCES), batches = tx.objectStore(BATCHES), annotations = tx.objectStore(ANNOTATIONS), cues = tx.objectStore(CUES), meta = tx.objectStore(META);
  let result: Outcome = { ok: false };
  const all = sources.getAll(), allAnnotations = annotations.getAll(), allCues = cues.getAll();
  const generationRequest = meta.get("translationCacheGeneration");
  const episodeKey = mediaId == null ? null : `translationCacheGeneration:${mediaId}`;
  const episodeRequest = episodeKey ? meta.get(episodeKey) : null;
  let readsRemaining = episodeRequest ? 5 : 4;
  const clearRows = () => {
    if (--readsRemaining !== 0) return;
    const selected = mediaId == null ? all.result : all.result.filter((source: SourceRow) => source.mediaId === mediaId);
    const selectedAnnotations = mediaId == null ? allAnnotations.result : allAnnotations.result.filter((row: AnnotationCacheRow) => row.mediaId === mediaId);
    const selectedCues = mediaId == null ? allCues.result : allCues.result.filter((row: CueCacheRow) => row.identity.mediaId === mediaId);
    const globalGeneration = Number(generationRequest.result?.value ?? 0) + (mediaId == null ? 1 : 0);
    const episodeGeneration = episodeRequest ? Number(episodeRequest.result?.value ?? 0) + 1 : 0;
    for (const source of selected) {
      sources.delete(source.sourceId);
      const matching = batches.index("sourceId").getAll(source.sourceId);
      matching.onsuccess = () => { for (const batch of matching.result) batches.delete(batch.id); };
    }
    for (const row of selectedAnnotations) annotations.delete(row.cacheKey);
    for (const row of selectedCues) cues.delete([row.identityKey, row.cueId]);
    if (mediaId == null) meta.put({ key: "translationCacheGeneration", value: globalGeneration });
    if (episodeKey) meta.put({ key: episodeKey, value: episodeGeneration });
    result = { ok: true, generation: { global: globalGeneration, episode: episodeGeneration }, mediaId: mediaId ?? null };
  };
  all.onsuccess = allAnnotations.onsuccess = allCues.onsuccess = generationRequest.onsuccess = clearRows;
  if (episodeRequest) episodeRequest.onsuccess = clearRows;
  await complete;
  forgetSessionCues(mediaId);
  return result;
}
async function source(sourceId: string): Promise<SourceRow | null> {
  const db = await open();
  const tx = db.transaction(SOURCES, "readonly");
  const result = await requestResult(tx.objectStore(SOURCES).get(sourceId));
  await done(tx);
  return result ?? null;
}
async function touchSource(sourceId: string, inFlightMs = 30000): Promise<void> {
  const db = await open();
  const tx = db.transaction(SOURCES, "readwrite");
  const complete = done(tx);
  const store = tx.objectStore(SOURCES), request = store.get(sourceId);
  request.onsuccess = () => { if (request.result) { request.result.lastUsedAt = Date.now(); request.result.inFlightUntil = Date.now() + inFlightMs; store.put(request.result); } };
  await complete;
}
async function generation(rawMediaId?: unknown): Promise<Generation> {
  const mediaId = rawMediaId ?? null;
  const db = await open();
  const tx = db.transaction(META, "readonly");
  const donePromise = done(tx);
  const store = tx.objectStore(META);
  const globalRequest = store.get("translationCacheGeneration");
  const episodeRequest = mediaId == null ? null : store.get(`translationCacheGeneration:${mediaId}`);
  const result = await new Promise<Generation>((resolve, reject) => {
    let remaining = episodeRequest ? 2 : 1;
    const finish = () => {
      if (--remaining === 0) resolve({ global: Number(globalRequest.result?.value ?? 0), episode: Number(episodeRequest?.result?.value ?? 0) });
    };
    globalRequest.onsuccess = finish;
    globalRequest.onerror = () => reject(globalRequest.error ?? new Error("storage_idb_request"));
    if (episodeRequest) {
      episodeRequest.onsuccess = finish;
      episodeRequest.onerror = () => reject(episodeRequest.error ?? new Error("storage_idb_request"));
    }
  });
  await donePromise;
  return result;
}
export interface CueCommitInput {
  row: CueCacheRow;
  generation: Generation;
  isCurrent(): boolean;
  replaceExisting?: true;
}
export type CueCommitResult =
  | { ok: true; inserted: boolean; glossaryHits?: GlossaryCueHitEvidence }
  | { ok: false; reason: string; existingText?: string; existingGlossaryHits?: GlossaryCueHitEvidence };
async function commitSessionCue(input: CueCommitInput): Promise<CueCommitResult> {
  const db = await open();
  // META 的 readwrite 排序覆盖会话提交与 clear。两者在 complete 后同步修改内存，事务中止时内存保持原样。
  const tx = db.transaction(META, "readwrite"), complete = done(tx), meta = tx.objectStore(META), row = clone(input.row);
  const global = meta.get("translationCacheGeneration"), episode = meta.get(`translationCacheGeneration:${row.identity.mediaId}`);
  await complete;
  if (!input.isCurrent()) return { ok: false, reason: "context_changed" };
  if (Number(global.result?.value ?? 0) !== input.generation.global || Number(episode.result?.value ?? 0) !== input.generation.episode) {
    return { ok: false, reason: "stale_generation" };
  }
  let rows = sessionCues.get(row.identityKey);
  if (!rows) sessionCues.set(row.identityKey, rows = new Map());
  const first = rows.get(row.cueId);
  if (first && first.text !== row.text && input.replaceExisting !== true) {
    return {
      ok: false,
      reason: "conflict",
      existingText: first.text,
      ...(first.glossaryHits ? { existingGlossaryHits: clone(first.glossaryHits) } : {}),
    };
  }
  const accepted = first?.text === row.text ? first : row;
  accepted.lastUsedAt = Date.now();
  rows.set(row.cueId, accepted);
  return {
    ok: true,
    inserted: !first,
    ...(accepted.glossaryHits ? { glossaryHits: clone(accepted.glossaryHits) } : {}),
  };
}
/** local 模式比较和写入同属一个事务；clear 和并发提交都不能插入其间。 */
export async function commitCue(input: CueCommitInput, settings: CacheSettings = {}): Promise<CueCommitResult> {
  if (!isTranslationSourceVersion(input.row.identity.sourceVersion)) return { ok: false, reason: "invalid_source_version" };
  if (settings.mode === "session") return commitSessionCue(input);
  const db = await open();
  const tx = db.transaction([CUES, META], "readwrite"), complete = done(tx);
  const cues = tx.objectStore(CUES), meta = tx.objectStore(META), row = clone(input.row);
  const existing = cues.get([row.identityKey, row.cueId]);
  const global = meta.get("translationCacheGeneration"), episode = meta.get(`translationCacheGeneration:${row.identity.mediaId}`);
  let remaining = 3;
  let result: CueCommitResult = { ok: false, reason: "stale_generation" };
  const save = () => {
    if (--remaining) return;
    if (!input.isCurrent()) { result = { ok: false, reason: "context_changed" }; return; }
    if (Number(global.result?.value ?? 0) !== input.generation.global || Number(episode.result?.value ?? 0) !== input.generation.episode) return;
    const first: CueCacheRow | undefined = existing.result;
    if (first && first.text !== row.text && input.replaceExisting !== true) {
      result = {
        ok: false,
        reason: "conflict",
        existingText: first.text,
        ...(first.glossaryHits ? { existingGlossaryHits: clone(first.glossaryHits) } : {}),
      };
      return;
    }
    const accepted = first?.text === row.text ? first : row;
    accepted.lastUsedAt = Date.now(); updateCueBytes(accepted);
    cues.put(accepted);
    result = {
      ok: true,
      inserted: !first,
      ...(accepted.glossaryHits ? { glossaryHits: clone(accepted.glossaryHits) } : {}),
    };
  };
  existing.onsuccess = global.onsuccess = episode.onsuccess = save;
  await complete;
  if (result.ok) await enforceCap(db, capacityOf(settings));
  return result;
}
/** bytes 包含其自身数字字段；迭代至十进制位宽稳定，容量统计等于实际序列化字节。 */
function updateCueBytes(row: CueCacheRow): void {
  let bytes = bytesOf(row);
  while (bytes !== row.bytes) { row.bytes = bytes; bytes = bytesOf(row); }
}
export async function readCues(identityKey: string, settings: CacheSettings = {}): Promise<Array<{ id: string; text: string; glossaryHits?: GlossaryCueHitEvidence }>> {
  const cutoff = retentionCutoff(settings);
  const accepted: Array<{ id: string; text: string; glossaryHits?: GlossaryCueHitEvidence }> = [];
  if (settings.mode === "session") {
    const rows = sessionCues.get(identityKey);
    if (!rows) return accepted;
    for (const [cueId, row] of [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (row.lastUsedAt < cutoff) { rows.delete(cueId); continue; }
      row.lastUsedAt = Date.now();
      accepted.push({
        id: row.cueId,
        text: row.text,
        ...(row.glossaryHits ? { glossaryHits: clone(row.glossaryHits) } : {}),
      });
    }
    if (!rows.size) sessionCues.delete(identityKey);
    return accepted;
  }
  const db = await open();
  const tx = db.transaction(CUES, "readwrite"), complete = done(tx), cues = tx.objectStore(CUES);
  const request = cues.index("identityKey").getAll(identityKey);
  request.onsuccess = () => {
    for (const row of request.result as CueCacheRow[]) {
      if (row.lastUsedAt < cutoff) { cues.delete([row.identityKey, row.cueId]); continue; }
      row.lastUsedAt = Date.now(); updateCueBytes(row); cues.put(row);
      accepted.push({
        id: row.cueId,
        text: row.text,
        ...(row.glossaryHits ? { glossaryHits: clone(row.glossaryHits) } : {}),
      });
    }
  };
  await complete;
  return accepted;
}
export {
  open,
  registerSource,
  source,
  touchSource,
  read,
  stats,
  clear,
  commitBatch,
  readJapaneseAnnotation,
  commitJapaneseAnnotation,
  generation,
  sha256Hex as hash
};
