// [INPUT]: 依赖 background_db 的 IndexedDB v12 连接、内容寻址匹配与容量政策。
// [OUTPUT]: 提供 O(1) 字节账本的 Scope+CueEntry 读写、Scope LRU 淘汰、Read-Repair、会话刷盘、注音缓存与带 generation 的清除。
// [POS]: background 缓存存储层，通过 META 事务完成顺序发布会话与本机缓存变更。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { isRecord } from "./types";
import { openBackgroundDb as open } from "./background_db";
import {
  cueContentKey,
  matchContentAddressedCues,
  sha256Hex,
  type CueContentDescriptor,
} from "../translationCacheKey";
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
  /** 缺省按 local 持久化；生产入口总是注入已解析政策。 */
  mode?: CacheMode;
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
export interface CueScopeIdentity {
  mediaId: string;
  sourceTrackKey: string;
  sourceLanguage: string;
  targetLanguage: string;
  endpoint: string;
  apiKind: ApiKind;
  model: string;
  modelParametersKey: string;
  promptVersion: string;
  /** 默认风格固定为 "default"，自定义风格为 SHA-256 摘要，正文不落盘。 */
  styleGuideKey: string;
}
/** 兼容旧测试与内部引用的别名。 */
export type CueIdentity = CueScopeIdentity;
export interface CacheScopeRow {
  scopeKey: string;
  mediaId: string;
  lastUsedAt: number;
  bytes: number;
  cueCount: number;
}
export interface CueEntryRow {
  scopeKey: string;
  contentKey: string;
  mediaId: string;
  cueId: string;
  textHash: string;
  occurrenceIndex: number;
  approxStartMs: number;
  text: string;
  glossaryHits?: GlossaryCueHitEvidence;
  provenance: { blockId: string; generation: number; planRevision: number };
  createdAt: number;
  bytes: number;
}
interface LegacyCueRow {
  identityKey: string;
  cueId: string;
  mediaId?: string;
  legacyScopeKey?: string;
  sourceVersion?: string;
  text: string;
  glossaryHits?: GlossaryCueHitEvidence;
  provenance?: { blockId: string; generation: number; planRevision: number };
  createdAt?: number;
  bytes?: number;
  identity?: Record<string, unknown>;
}
export interface ReadCuesOptions {
  settings?: CacheSettings;
  cues?: readonly CueContentDescriptor[];
  sourceVersion?: string;
}
export interface ReadCueHit {
  id: string;
  text: string;
  glossaryHits?: GlossaryCueHitEvidence;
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

const SCOPES = "cacheScopes";
const ENTRIES = "cueEntries";
const ANNOTATIONS = "japaneseAnnotationRows";
const LEGACY_CUES = "cues";
const META = "meta";
const TOTAL_BYTES_KEY = "translationCacheTotalBytes";
const encoder = new TextEncoder();

const done = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("storage_idb_transaction"));
});
const requestResult = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("storage_idb_request"));
});
const clone = <T>(value: T): T => structuredClone(value);
const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength;
/** 容量缺失按设置默认收口；显式 0 是设置页写明的“不限”，不能当缺省处理。 */
const capacityOf = (settings: CacheSettings): number => settings.maxBytes ?? CACHE_DEFAULTS.aiCacheMaxMiB * 1048576;

function isOptionsObject(value: CacheSettings | ReadCuesOptions | undefined): value is ReadCuesOptions {
  return Boolean(value && typeof value === "object" && ("cues" in value || "sourceVersion" in value || "settings" in value));
}
function unpackReadArgs(input?: CacheSettings | ReadCuesOptions): { settings: CacheSettings; queryCues?: readonly CueContentDescriptor[]; sourceVersion?: string } {
  if (!input) return { settings: {} };
  if (isOptionsObject(input)) return { settings: input.settings ?? {}, queryCues: input.cues, sourceVersion: input.sourceVersion };
  return { settings: input };
}
function sumBytes(rows: readonly { bytes?: number }[]): number {
  let bytes = 0;
  for (const row of rows) bytes += Number.isFinite(row.bytes) ? Number(row.bytes) : 0;
  return bytes;
}
/** bytes 包含其自身数字字段；迭代至十进制位宽稳定，容量统计等于实际序列化字节。 */
function updateEntryBytes(row: CueEntryRow): void {
  let bytes = bytesOf(row);
  while (bytes !== row.bytes) { row.bytes = bytes; bytes = bytesOf(row); }
}
function updateScopeBytes(row: CacheScopeRow): void {
  void row;
}

/** 统一内存 session 存储：与 IDB v12 同构（Scope + CueEntry），支持原子刷入本机。 */
interface SessionScopeBucket {
  scope: CacheScopeRow;
  entries: Map<string, CueEntryRow>;
}
const sessionScopes = new Map<string, SessionScopeBucket>();
function forgetSessionCues(mediaId: unknown): void {
  if (mediaId == null) { sessionScopes.clear(); return; }
  for (const [scopeKey, bucket] of sessionScopes) {
    if (bucket.scope.mediaId === mediaId) sessionScopes.delete(scopeKey);
  }
}

const totalBytesReady = new WeakSet<IDBDatabase>();
async function ensureTotalBytes(db: IDBDatabase): Promise<number> {
  if (totalBytesReady.has(db)) return 0;
  const checkTx = db.transaction(META, "readonly");
  const existing = await requestResult(checkTx.objectStore(META).get(TOTAL_BYTES_KEY));
  await done(checkTx);
  if (existing && typeof existing.value === "number" && Number.isFinite(existing.value) && existing.value >= 0) {
    totalBytesReady.add(db);
    return existing.value;
  }
  const tx = db.transaction([SCOPES, ANNOTATIONS, LEGACY_CUES, META], "readwrite");
  const complete = done(tx);
  const scopesReq = tx.objectStore(SCOPES).getAll();
  const annotationsReq = tx.objectStore(ANNOTATIONS).getAll();
  const legacyReq = tx.objectStore(LEGACY_CUES).getAll();
  const meta = tx.objectStore(META);
  let total = 0;
  let remaining = 3;
  const finish = () => {
    if (--remaining !== 0) return;
    total = sumBytes(scopesReq.result) + sumBytes(annotationsReq.result) + sumBytes(legacyReq.result);
    meta.put({ key: TOTAL_BYTES_KEY, value: total });
  };
  scopesReq.onsuccess = annotationsReq.onsuccess = legacyReq.onsuccess = finish;
  await complete;
  totalBytesReady.add(db);
  return total;
}

function mapEntriesToHits(entries: CueEntryRow[], queryCues?: readonly CueContentDescriptor[]): ReadCueHit[] {
  if (queryCues && queryCues.length > 0) {
    return matchContentAddressedCues(queryCues, entries).map(({ id, entry }) => ({
      id,
      text: entry.text,
      ...(entry.glossaryHits ? { glossaryHits: clone(entry.glossaryHits) } : {}),
    }));
  }
  return [...entries]
    .sort((a, b) => (a.cueId < b.cueId ? -1 : a.cueId > b.cueId ? 1 : 0))
    .map((entry) => ({
      id: entry.cueId,
      text: entry.text,
      ...(entry.glossaryHits ? { glossaryHits: clone(entry.glossaryHits) } : {}),
    }));
}

async function deleteScopeEntriesCursor(entries: IDBObjectStore, scopeKey: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = entries.index("scopeKey").openCursor(scopeKey);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      cursor.delete();
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error("storage_idb_request"));
  });
}

async function enforceCap(
  db: IDBDatabase,
  maxBytes: number,
  protectedScopeKey?: string,
  protectedContentKey?: string,
  protectedAnnotationKey?: string,
): Promise<void> {
  if (!maxBytes) return;
  await ensureTotalBytes(db);

  const tx = db.transaction([SCOPES, ENTRIES, ANNOTATIONS, LEGACY_CUES, META], "readwrite");
  const complete = done(tx);
  const scopes = tx.objectStore(SCOPES);
  const entries = tx.objectStore(ENTRIES);
  const annotations = tx.objectStore(ANNOTATIONS);
  const legacyCues = tx.objectStore(LEGACY_CUES);
  const meta = tx.objectStore(META);

  const metaTotalReq = meta.get(TOTAL_BYTES_KEY);
  const totalReady = new Promise<number>((resolve) => {
    metaTotalReq.onsuccess = () => resolve(Number(metaTotalReq.result?.value ?? 0));
    metaTotalReq.onerror = () => resolve(0);
  });

  // 使用 cursor 按 lastUsedAt 升序淘汰旧 Scope；第一遍跳过受保护的当前 Scope。
  const scopesToDelete: CacheScopeRow[] = [];
  let total = await totalReady;
  if (total <= maxBytes) {
    await complete;
    return;
  }

  // 1. 超额时先分批游标淘汰旧表 cues，避免一次性 .getAll() 读取整张旧表。
  await new Promise<void>((resolve) => {
    if (total <= maxBytes) { resolve(); return; }
    const cursorReq = legacyCues.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || total <= maxBytes) { resolve(); return; }
      const row = cursor.value as LegacyCueRow;
      cursor.delete();
      total = Math.max(0, total - Number(row.bytes ?? 0));
      cursor.continue();
    };
    cursorReq.onerror = () => resolve();
  });

  // 2. 使用 cursor 按 lastUsedAt 升序淘汰旧 Scope；第一遍跳过受保护的当前 Scope。
  const stepScopes = () => new Promise<void>((resolve) => {
    if (total <= maxBytes) { resolve(); return; }
    const cursorReq = scopes.index("lastUsedAt").openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || total <= maxBytes) { resolve(); return; }
      const scope = cursor.value as CacheScopeRow;
      if (scope.scopeKey !== protectedScopeKey) {
        scopesToDelete.push(scope);
        cursor.delete();
        total = Math.max(0, total - scope.bytes);
      }
      cursor.continue();
    };
    cursorReq.onerror = () => resolve();
  });

  await stepScopes();
  for (const scope of scopesToDelete) {
    const req = entries.index("scopeKey").openCursor(scope.scopeKey);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
  }

  // 3. 若仍超额，通过游标收集轻量注音元信息淘汰（避免 .getAll() 拉取整条 selections）。
  if (total > maxBytes) {
    const annotationCandidates = await new Promise<Array<{ cacheKey: string; at: number; bytes: number }>>((resolve) => {
      const list: Array<{ cacheKey: string; at: number; bytes: number }> = [];
      const cursorReq = annotations.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) { resolve(list); return; }
        const row = cursor.value as AnnotationCacheRow;
        if (row.cacheKey !== protectedAnnotationKey) {
          list.push({ cacheKey: row.cacheKey, at: row.lastUsedAt ?? row.createdAt, bytes: Number(row.bytes ?? 0) });
        }
        cursor.continue();
      };
      cursorReq.onerror = () => resolve(list);
    });
    annotationCandidates.sort((a, b) => a.at - b.at);
    for (const row of annotationCandidates) {
      if (total <= maxBytes) break;
      annotations.delete(row.cacheKey);
      total = Math.max(0, total - row.bytes);
    }
  }

  if (total > maxBytes && protectedScopeKey) {
    const protectedEntriesReq = entries.index("scopeKey").getAll(protectedScopeKey);
    const protectedScopeReq = scopes.get(protectedScopeKey);
    await new Promise<void>((resolve) => {
      let left = 2;
      const apply = () => {
        if (--left !== 0) return;
        const scopeRow = protectedScopeReq.result as CacheScopeRow | undefined;
        if (!scopeRow) { resolve(); return; }
        const list = (protectedEntriesReq.result as CueEntryRow[])
          .filter((entry) => entry.contentKey !== protectedContentKey)
          .sort((a, b) => a.createdAt - b.createdAt || (a.contentKey < b.contentKey ? -1 : 1));
        let scopeBytes = scopeRow.bytes;
        let scopeCount = scopeRow.cueCount;
        for (const entry of list) {
          if (total <= maxBytes) break;
          entries.delete([entry.scopeKey, entry.contentKey]);
          scopeBytes = Math.max(0, scopeBytes - entry.bytes);
          scopeCount = Math.max(0, scopeCount - 1);
          total = Math.max(0, total - entry.bytes);
        }
        if (scopeCount === 0) scopes.delete(scopeRow.scopeKey);
        else scopes.put({ ...scopeRow, bytes: scopeBytes, cueCount: scopeCount });
        resolve();
      };
      protectedEntriesReq.onsuccess = protectedScopeReq.onsuccess = apply;
      protectedEntriesReq.onerror = protectedScopeReq.onerror = () => resolve();
    });
  }

  meta.put({ key: TOTAL_BYTES_KEY, value: Math.max(0, total) });
  await complete;
}

async function stats(rawMediaId?: unknown, _settings: CacheSettings = {}): Promise<Outcome> {
  const mediaId = rawMediaId ?? null;
  const db = await open();
  const tx = db.transaction([SCOPES, ANNOTATIONS, LEGACY_CUES], "readonly");
  const complete = done(tx);
  const scopesReq = tx.objectStore(SCOPES).getAll();
  const annotationsReq = tx.objectStore(ANNOTATIONS).getAll();
  const legacyReq = tx.objectStore(LEGACY_CUES).getAll();
  const rows = await new Promise<{ scopes: CacheScopeRow[]; annotations: AnnotationCacheRow[]; legacy: LegacyCueRow[] }>((resolve, reject) => {
    let remaining = 3;
    const finish = () => {
      if (--remaining === 0) resolve({ scopes: scopesReq.result, annotations: annotationsReq.result, legacy: legacyReq.result });
    };
    scopesReq.onsuccess = annotationsReq.onsuccess = legacyReq.onsuccess = finish;
    scopesReq.onerror = annotationsReq.onerror = legacyReq.onerror = () => reject(new Error("storage_idb_request"));
  });
  await complete;

  const episodes = new Set<string>();
  let totalSubtitles = 0;
  let totalBytes = 0;
  let currentBytes = 0;
  let currentSubtitleCount = 0;
  let currentAnnotationCount = 0;

  for (const scope of rows.scopes) {
    episodes.add(scope.mediaId);
    totalBytes += scope.bytes;
    totalSubtitles += scope.cueCount;
    if (mediaId != null && scope.mediaId === mediaId) {
      currentBytes += scope.bytes;
      currentSubtitleCount += scope.cueCount;
    }
  }
  for (const row of rows.annotations) {
    episodes.add(row.mediaId);
    totalBytes += row.bytes;
    if (mediaId != null && row.mediaId === mediaId) {
      currentBytes += row.bytes;
      currentAnnotationCount += 1;
    }
  }
  for (const row of rows.legacy) {
    const rowMedia = typeof row.mediaId === "string"
      ? row.mediaId
      : (isRecord(row.identity) && typeof row.identity.mediaId === "string" ? row.identity.mediaId : "");
    if (rowMedia) episodes.add(rowMedia);
    const rowBytes = Number(row.bytes ?? 0);
    totalBytes += rowBytes;
    totalSubtitles += 1;
    if (mediaId != null && rowMedia === mediaId) {
      currentBytes += rowBytes;
      currentSubtitleCount += 1;
    }
  }

  return {
    ok: true,
    bytes: totalBytes,
    subtitleCount: totalSubtitles,
    annotationCount: rows.annotations.length,
    episodeCount: episodes.size,
    currentEpisodeBytes: currentBytes,
    currentEpisodeSubtitleCount: currentSubtitleCount,
    currentEpisodeAnnotationCount: currentAnnotationCount,
    storageError: null,
  };
}

async function readJapaneseAnnotation(cacheKey: unknown, identityJson: unknown, _settings: CacheSettings = {}): Promise<JapaneseAnnotationRead> {
  if (typeof cacheKey !== "string" || !cacheKey || typeof identityJson !== "string") return { ok: false, errorCode: "configuration" };
  const db = await open();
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
  const baseTotal = totalBytesReady.has(db) ? 0 : await ensureTotalBytes(db);
  const tx = db.transaction([ANNOTATIONS, META], "readwrite");
  const complete = done(tx);
  const annotations = tx.objectStore(ANNOTATIONS), meta = tx.objectStore(META);
  const globalRequest = meta.get("translationCacheGeneration");
  const episodeRequest = meta.get(`translationCacheGeneration:${input.mediaId}`);
  const existingRequest = annotations.get(row.cacheKey);
  const totalRequest = meta.get(TOTAL_BYTES_KEY);
  let outcome: JapaneseAnnotationCommit = { ok: false, errorCode: "stale_generation" }, rejected = false;
  let nextTotal = baseTotal;
  const save = () => {
    if (--pendingReads !== 0) return;
    const generation: Generation = { global: Number(globalRequest.result?.value ?? 0), episode: Number(episodeRequest.result?.value ?? 0) };
    if (generation.global !== generationInput.global || generation.episode !== generationInput.episode) {
      outcome = { ok: false, errorCode: "stale_generation" };
      rejected = true;
      tx.abort();
      return;
    }
    const previousBytes = Number(existingRequest.result?.bytes ?? 0);
    const currentTotal = Number(totalRequest.result?.value ?? baseTotal);
    nextTotal = Math.max(0, currentTotal - previousBytes + row.bytes);
    annotations.put(row);
    meta.put({ key: TOTAL_BYTES_KEY, value: nextTotal });
    outcome = { ok: true, persisted: true, generation };
  };
  let pendingReads = 4;
  globalRequest.onsuccess = episodeRequest.onsuccess = existingRequest.onsuccess = totalRequest.onsuccess = save;
  try { await complete; } catch (error) { if (rejected) return outcome; throw error; }
  if (outcome.ok && maxBytes > 0 && nextTotal > maxBytes) {
    await enforceCap(db, maxBytes, undefined, undefined, input.cacheKey);
  }
  return outcome;
}

async function clear(rawMediaId?: unknown): Promise<Outcome> {
  const mediaId = typeof rawMediaId === "string" && rawMediaId ? rawMediaId : null;
  const db = await open();
  const tx = db.transaction([SCOPES, ENTRIES, ANNOTATIONS, LEGACY_CUES, META], "readwrite");
  const complete = done(tx);
  const scopes = tx.objectStore(SCOPES);
  const entries = tx.objectStore(ENTRIES);
  const annotations = tx.objectStore(ANNOTATIONS);
  const legacyCues = tx.objectStore(LEGACY_CUES);
  const meta = tx.objectStore(META);
  let result: Outcome = { ok: false };

  const generationRequest = meta.get("translationCacheGeneration");
  const episodeKey = mediaId == null ? null : `translationCacheGeneration:${mediaId}`;
  const episodeRequest = episodeKey ? meta.get(episodeKey) : null;
  const totalRequest = meta.get(TOTAL_BYTES_KEY);

  if (mediaId == null) {
    let remaining = 2;
    const clearAll = () => {
      if (--remaining !== 0) return;
      const globalGeneration = Number(generationRequest.result?.value ?? 0) + 1;
      scopes.clear();
      entries.clear();
      annotations.clear();
      legacyCues.clear();
      meta.put({ key: "translationCacheGeneration", value: globalGeneration });
      meta.put({ key: TOTAL_BYTES_KEY, value: 0 });
      result = { ok: true, generation: { global: globalGeneration, episode: 0 }, mediaId: null };
    };
    generationRequest.onsuccess = totalRequest.onsuccess = clearAll;
  } else {
    const scopesReq = scopes.index("mediaId").getAll(mediaId);
    const annotationsReq = annotations.index("mediaId").getAll(mediaId);
    let legacyRemovedBytes = 0;
    let remaining = 6;
    const clearEpisode = () => {
      if (--remaining !== 0) return;
      const globalGeneration = Number(generationRequest.result?.value ?? 0);
      const episodeGeneration = Number(episodeRequest?.result?.value ?? 0) + 1;
      let removedBytes = legacyRemovedBytes;
      for (const scope of scopesReq.result as CacheScopeRow[]) {
        removedBytes += scope.bytes;
        scopes.delete(scope.scopeKey);
        const cursorReq = entries.index("scopeKey").openCursor(scope.scopeKey);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          cursor.delete();
          cursor.continue();
        };
      }
      for (const row of annotationsReq.result as AnnotationCacheRow[]) {
        removedBytes += row.bytes;
        annotations.delete(row.cacheKey);
      }
      if (totalRequest.result && typeof totalRequest.result.value === "number" && Number.isFinite(totalRequest.result.value)) {
        const nextTotal = Math.max(0, totalRequest.result.value - removedBytes);
        meta.put({ key: TOTAL_BYTES_KEY, value: nextTotal });
      } else {
        meta.delete(TOTAL_BYTES_KEY);
        totalBytesReady.delete(db);
      }
      meta.put({ key: episodeKey!, value: episodeGeneration });
      result = { ok: true, generation: { global: globalGeneration, episode: episodeGeneration }, mediaId };
    };
    const legacyCursorReq = legacyCues.openCursor();
    legacyCursorReq.onsuccess = () => {
      const cursor = legacyCursorReq.result;
      if (!cursor) { clearEpisode(); return; }
      const row = cursor.value as LegacyCueRow;
      const rowMedia = typeof row.mediaId === "string"
        ? row.mediaId
        : (isRecord(row.identity) && typeof row.identity.mediaId === "string" ? row.identity.mediaId : "");
      if (rowMedia === mediaId) {
        legacyRemovedBytes += Number(row.bytes ?? 0);
        cursor.delete();
      }
      cursor.continue();
    };
    legacyCursorReq.onerror = () => clearEpisode();
    scopesReq.onsuccess = annotationsReq.onsuccess =
      generationRequest.onsuccess = episodeRequest!.onsuccess = totalRequest.onsuccess = clearEpisode;
  }

  await complete;
  forgetSessionCues(mediaId);
  return result;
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
  row: CueEntryRow;
  generation: Generation;
  isCurrent(): boolean;
  replaceExisting?: true;
}
export type CueCommitResult =
  | { ok: true; inserted: boolean; glossaryHits?: GlossaryCueHitEvidence }
  | { ok: false; reason: string; existingText?: string; existingGlossaryHits?: GlossaryCueHitEvidence };

const DIFFERENT_POSITION_MS = 1000;
let localPromotionEpoch = 0;

export function sessionPromotionEpoch(): number {
  return localPromotionEpoch;
}

function isDifferentTimelinePosition(a: CueEntryRow, b: CueEntryRow): boolean {
  return (a.approxStartMs > 0 || b.approxStartMs > 0)
    && Math.abs(a.approxStartMs - b.approxStartMs) >= DIFFERENT_POSITION_MS;
}

function pickFreeOccurrenceIndex(existingForHash: readonly CueEntryRow[]): number {
  const used = new Set(existingForHash.map((entry) => entry.occurrenceIndex));
  let occ = 0;
  while (used.has(occ)) occ++;
  return occ;
}

async function commitSessionCue(input: CueCommitInput): Promise<CueCommitResult> {
  const db = await open();
  // META 的 readwrite 排序覆盖会话提交与 clear。两者在 complete 后同步修改内存，事务中止时内存保持原样。
  const tx = db.transaction(META, "readwrite"), complete = done(tx), meta = tx.objectStore(META), row = clone(input.row);
  const global = meta.get("translationCacheGeneration"), episode = meta.get(`translationCacheGeneration:${row.mediaId}`);
  await complete;
  if (!input.isCurrent()) return { ok: false, reason: "context_changed" };
  if (Number(global.result?.value ?? 0) !== input.generation.global || Number(episode.result?.value ?? 0) !== input.generation.episode) {
    return { ok: false, reason: "stale_generation" };
  }
  let bucket = sessionScopes.get(row.scopeKey);
  if (!bucket) {
    bucket = {
      scope: { scopeKey: row.scopeKey, mediaId: row.mediaId, lastUsedAt: Date.now(), bytes: 0, cueCount: 0 },
      entries: new Map(),
    };
    sessionScopes.set(row.scopeKey, bucket);
  }
  let first = bucket.entries.get(row.contentKey);
  if (first && input.replaceExisting !== true && isDifferentTimelinePosition(first, row)) {
    // 片头插入相同短句时：若同位置已有条目则按原冲突逻辑处理，否则分配空槽避免反复重译。
    const sameHash = [...bucket.entries.values()].filter((entry) => entry.textHash === row.textHash);
    const sameSpot = sameHash.find((entry) => !isDifferentTimelinePosition(entry, row));
    if (sameSpot) {
      first = sameSpot;
      row.occurrenceIndex = sameSpot.occurrenceIndex;
      row.contentKey = sameSpot.contentKey;
    } else {
      first = undefined;
      row.occurrenceIndex = pickFreeOccurrenceIndex(sameHash);
      row.contentKey = cueContentKey(row.textHash, row.occurrenceIndex);
    }
  }
  if (first && first.text !== row.text && input.replaceExisting !== true) {
    return {
      ok: false,
      reason: "conflict",
      existingText: first.text,
      ...(first.glossaryHits ? { existingGlossaryHits: clone(first.glossaryHits) } : {}),
    };
  }
  const accepted = first?.text === row.text ? first : row;
  updateEntryBytes(accepted);
  const prevBytes = first?.bytes ?? 0;
  bucket.entries.set(accepted.contentKey, accepted);
  bucket.scope.lastUsedAt = Date.now();
  bucket.scope.bytes = Math.max(0, bucket.scope.bytes - prevBytes + accepted.bytes);
  bucket.scope.cueCount = bucket.entries.size;
  return {
    ok: true,
    inserted: !first,
    ...(accepted.glossaryHits ? { glossaryHits: clone(accepted.glossaryHits) } : {}),
  };
}

/** local 模式比较和写入同属一个 O(1) 事务：不扫描全表，仅在超额或片头短句位置碰撞时走窄分支。 */
export async function commitCue(input: CueCommitInput, settings: CacheSettings = {}): Promise<CueCommitResult> {
  if (settings.mode === "session") return commitSessionCue(input);
  const db = await open();
  const baseTotal = totalBytesReady.has(db) ? 0 : await ensureTotalBytes(db);
  const maxBytes = capacityOf(settings);
  const tx = db.transaction([ENTRIES, SCOPES, META], "readwrite"), complete = done(tx);
  const entries = tx.objectStore(ENTRIES), scopes = tx.objectStore(SCOPES), meta = tx.objectStore(META);
  const row = clone(input.row);
  const existingReq = entries.get([row.scopeKey, row.contentKey]);
  const scopeReq = scopes.get(row.scopeKey);
  const globalReq = meta.get("translationCacheGeneration");
  const episodeReq = meta.get(`translationCacheGeneration:${row.mediaId}`);
  const totalReq = meta.get(TOTAL_BYTES_KEY);
  let remaining = 5;
  let result: CueCommitResult = { ok: false, reason: "stale_generation" };
  let nextTotal = baseTotal;
  let protectedContentKey = row.contentKey;
  const finishWrite = (first: CueEntryRow | undefined) => {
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
    protectedContentKey = accepted.contentKey;
    updateEntryBytes(accepted);
    const prevBytes = first?.bytes ?? 0;
    const deltaBytes = accepted.bytes - prevBytes;
    const scopeRow: CacheScopeRow = scopeReq.result ?? {
      scopeKey: row.scopeKey,
      mediaId: row.mediaId,
      lastUsedAt: Date.now(),
      bytes: 0,
      cueCount: 0,
    };
    scopeRow.lastUsedAt = Date.now();
    scopeRow.bytes = Math.max(0, scopeRow.bytes + deltaBytes);
    if (!first) scopeRow.cueCount += 1;
    updateScopeBytes(scopeRow);
    nextTotal = Math.max(0, Number(totalReq.result?.value ?? baseTotal) + deltaBytes);
    entries.put(accepted);
    scopes.put(scopeRow);
    meta.put({ key: TOTAL_BYTES_KEY, value: nextTotal });
    result = {
      ok: true,
      inserted: !first,
      ...(accepted.glossaryHits ? { glossaryHits: clone(accepted.glossaryHits) } : {}),
    };
  };
  const save = () => {
    if (--remaining) return;
    if (!input.isCurrent()) { result = { ok: false, reason: "context_changed" }; return; }
    if (Number(globalReq.result?.value ?? 0) !== input.generation.global || Number(episodeReq.result?.value ?? 0) !== input.generation.episode) return;
    const first: CueEntryRow | undefined = existingReq.result;
    if (first && input.replaceExisting !== true && isDifferentTimelinePosition(first, row)) {
      const sameHash: CueEntryRow[] = [];
      const cursorReq = entries.index("scopeKey").openCursor(row.scopeKey);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const entry = cursor.value as CueEntryRow;
          if (entry.textHash === row.textHash) sameHash.push(entry);
          cursor.continue();
          return;
        }
        const sameSpot = sameHash.find((entry) => !isDifferentTimelinePosition(entry, row));
        if (sameSpot) {
          row.occurrenceIndex = sameSpot.occurrenceIndex;
          row.contentKey = sameSpot.contentKey;
          finishWrite(sameSpot);
        } else {
          row.occurrenceIndex = pickFreeOccurrenceIndex(sameHash);
          row.contentKey = cueContentKey(row.textHash, row.occurrenceIndex);
          finishWrite(undefined);
        }
      };
      return;
    }
    finishWrite(first);
  };
  existingReq.onsuccess = scopeReq.onsuccess = globalReq.onsuccess = episodeReq.onsuccess = totalReq.onsuccess = save;
  await complete;
  if (result.ok && maxBytes > 0 && nextTotal > maxBytes) {
    await enforceCap(db, maxBytes, row.scopeKey, protectedContentKey);
  }
  return result;
}

async function repairLegacyRows(
  db: IDBDatabase,
  scopeKey: string,
  pairs: ReadonlyArray<{ legacy: LegacyCueRow; descriptor: CueContentDescriptor }>,
): Promise<void> {
  if (!pairs.length) return;
  const baseTotal = await ensureTotalBytes(db);
  const tx = db.transaction([ENTRIES, SCOPES, LEGACY_CUES, META], "readwrite");
  const complete = done(tx);
  const entries = tx.objectStore(ENTRIES);
  const scopes = tx.objectStore(SCOPES);
  const legacyCues = tx.objectStore(LEGACY_CUES);
  const meta = tx.objectStore(META);
  const scopeReq = scopes.get(scopeKey);
  const totalReq = meta.get(TOTAL_BYTES_KEY);
  const entryReqs = pairs.map(({ descriptor }) => entries.get([scopeKey, `${descriptor.textHash}#${descriptor.occurrenceIndex}`]));
  let remaining = 2 + entryReqs.length;
  const apply = () => {
    if (--remaining !== 0) return;
    let total = Number(totalReq.result?.value ?? baseTotal);
    let scopeRow: CacheScopeRow | undefined = scopeReq.result;
    const now = Date.now();
    for (let i = 0; i < pairs.length; i++) {
      const { legacy, descriptor } = pairs[i]!;
      const existing = entryReqs[i]!.result as CueEntryRow | undefined;
      const legacyBytes = Number(legacy.bytes ?? 0);
      legacyCues.delete([legacy.identityKey, legacy.cueId]);
      total = Math.max(0, total - legacyBytes);
      if (existing) continue;
      const mediaId = typeof legacy.mediaId === "string"
        ? legacy.mediaId
        : (isRecord(legacy.identity) && typeof legacy.identity.mediaId === "string" ? legacy.identity.mediaId : "");
      if (!mediaId) continue;
      const repaired: CueEntryRow = {
        scopeKey,
        contentKey: `${descriptor.textHash}#${descriptor.occurrenceIndex}`,
        mediaId,
        cueId: descriptor.id,
        textHash: descriptor.textHash,
        occurrenceIndex: descriptor.occurrenceIndex,
        approxStartMs: descriptor.approxStartMs,
        text: legacy.text,
        ...(legacy.glossaryHits ? { glossaryHits: clone(legacy.glossaryHits) } : {}),
        provenance: legacy.provenance ?? { blockId: "read-repair", generation: 0, planRevision: 0 },
        createdAt: legacy.createdAt ?? now,
        bytes: 0,
      };
      updateEntryBytes(repaired);
      entries.put(repaired);
      if (!scopeRow) scopeRow = { scopeKey, mediaId, lastUsedAt: now, bytes: 0, cueCount: 0 };
      scopeRow.bytes += repaired.bytes;
      scopeRow.cueCount += 1;
      scopeRow.lastUsedAt = now;
      total += repaired.bytes;
    }
    if (scopeRow) scopes.put(scopeRow);
    meta.put({ key: TOTAL_BYTES_KEY, value: Math.max(0, total) });
  };
  scopeReq.onsuccess = totalReq.onsuccess = apply;
  for (const req of entryReqs) req.onsuccess = apply;
  await complete;
}

export async function readCues(scopeKey: string, settingsOrOptions: CacheSettings | ReadCuesOptions = {}): Promise<ReadCueHit[]> {
  const { settings, queryCues, sourceVersion } = unpackReadArgs(settingsOrOptions);
  if (settings.mode === "session") {
    const bucket = sessionScopes.get(scopeKey);
    if (!bucket) return [];
    bucket.scope.lastUsedAt = Date.now();
    return mapEntriesToHits([...bucket.entries.values()], queryCues);
  }
  const db = await open();
  const useLegacy = typeof sourceVersion === "string" && sourceVersion.length > 0;
  const stores = useLegacy ? [ENTRIES, SCOPES, LEGACY_CUES] : [ENTRIES, SCOPES];
  const tx = db.transaction(stores, "readwrite"), complete = done(tx);
  const entriesStore = tx.objectStore(ENTRIES);
  const scopesStore = tx.objectStore(SCOPES);
  const entriesReq = entriesStore.index("scopeKey").getAll(scopeKey);
  const scopeReq = scopesStore.get(scopeKey);
  const legacyReq = useLegacy ? tx.objectStore(LEGACY_CUES).index("byLegacyScope").getAll([scopeKey, sourceVersion]) : null;
  const entryRows = await new Promise<{ entries: CueEntryRow[]; scope: CacheScopeRow | undefined; legacy: LegacyCueRow[] }>((resolve, reject) => {
    let remaining = legacyReq ? 3 : 2;
    const finish = () => {
      if (--remaining !== 0) return;
      const list = entriesReq.result as CueEntryRow[];
      const scope = scopeReq.result as CacheScopeRow | undefined;
      if (list.length > 0 && scope) {
        // 单次 Scope touch：不再对每条 cue 重写 lastUsedAt。
        scopesStore.put({ ...scope, lastUsedAt: Date.now() });
      }
      resolve({ entries: list, scope, legacy: legacyReq ? (legacyReq.result as LegacyCueRow[]) : [] });
    };
    entriesReq.onsuccess = scopeReq.onsuccess = finish;
    if (legacyReq) legacyReq.onsuccess = finish;
    entriesReq.onerror = scopeReq.onerror = () => reject(new Error("storage_idb_request"));
    if (legacyReq) legacyReq.onerror = () => reject(new Error("storage_idb_request"));
  });
  await complete;

  const hits = mapEntriesToHits(entryRows.entries, queryCues);
  if (!entryRows.legacy.length) return hits;

  const hitIds = new Set(hits.map((hit) => hit.id));
  const legacyByCueId = new Map<string, LegacyCueRow>();
  for (const row of entryRows.legacy) legacyByCueId.set(row.cueId, row);

  const repairedPairs: Array<{ legacy: LegacyCueRow; descriptor: CueContentDescriptor }> = [];
  if (queryCues && queryCues.length > 0) {
    for (const descriptor of queryCues) {
      if (hitIds.has(descriptor.id)) continue;
      const legacy = legacyByCueId.get(descriptor.id);
      if (!legacy) continue;
      hits.push({
        id: descriptor.id,
        text: legacy.text,
        ...(legacy.glossaryHits ? { glossaryHits: clone(legacy.glossaryHits) } : {}),
      });
      hitIds.add(descriptor.id);
      repairedPairs.push({ legacy, descriptor });
    }
    if (repairedPairs.length) {
      try { await repairLegacyRows(db, scopeKey, repairedPairs); }
      catch { /* Read-Repair 写入失败不影响本次已返回的旧译文。 */ }
    }
  } else {
    for (const legacy of entryRows.legacy) {
      if (hitIds.has(legacy.cueId)) continue;
      hits.push({
        id: legacy.cueId,
        text: legacy.text,
        ...(legacy.glossaryHits ? { glossaryHits: clone(legacy.glossaryHits) } : {}),
      });
      hitIds.add(legacy.cueId);
    }
  }
  return hits;
}

/** 切换 session → local 时把内存中的全部 Scope/CueEntry 原子刷入 IDB。 */
export async function flushSessionToLocal(settings: CacheSettings = {}): Promise<{ ok: boolean; flushedCount: number }> {
  localPromotionEpoch += 1;
  if (!sessionScopes.size) return { ok: true, flushedCount: 0 };
  const pending = [...sessionScopes.values()].map(({ scope, entries }) => ({
    scope: clone(scope),
    entries: [...entries.values()].map((entry) => clone(entry)),
  }));
  const db = await open();
  const baseTotal = totalBytesReady.has(db) ? 0 : await ensureTotalBytes(db);
  const tx = db.transaction([ENTRIES, SCOPES, META], "readwrite");
  const complete = done(tx);
  const entriesStore = tx.objectStore(ENTRIES);
  const scopesStore = tx.objectStore(SCOPES);
  const metaStore = tx.objectStore(META);
  const totalReq = metaStore.get(TOTAL_BYTES_KEY);

  const scopeReqs = pending.map((item) => scopesStore.get(item.scope.scopeKey));
  const entryReqs: Array<{ entry: CueEntryRow; scopeKey: string; req: IDBRequest<unknown> }> = [];
  for (const item of pending) {
    for (const entry of item.entries) {
      entryReqs.push({ entry, scopeKey: item.scope.scopeKey, req: entriesStore.get([item.scope.scopeKey, entry.contentKey]) });
    }
  }
  let remaining = 1 + scopeReqs.length + entryReqs.length;
  let flushedCount = 0;
  let nextTotal = baseTotal;
  const commit = () => {
    if (--remaining !== 0) return;
    let total = Number(totalReq.result?.value ?? baseTotal);
    const scopeMap = new Map<string, CacheScopeRow>();
    for (let i = 0; i < pending.length; i++) {
      const existing = scopeReqs[i]!.result as CacheScopeRow | undefined;
      scopeMap.set(pending[i]!.scope.scopeKey, existing ?? {
        scopeKey: pending[i]!.scope.scopeKey,
        mediaId: pending[i]!.scope.mediaId,
        lastUsedAt: pending[i]!.scope.lastUsedAt,
        bytes: 0,
        cueCount: 0,
      });
    }
    const dirtyScopes = new Set<string>();
    for (const item of entryReqs) {
      if (item.req.result) continue;
      const entry = item.entry;
      updateEntryBytes(entry);
      entriesStore.put(entry);
      const scopeRow = scopeMap.get(item.scopeKey)!;
      scopeRow.bytes += entry.bytes;
      scopeRow.cueCount += 1;
      scopeRow.lastUsedAt = Math.max(scopeRow.lastUsedAt, Date.now());
      dirtyScopes.add(item.scopeKey);
      total += entry.bytes;
      flushedCount += 1;
    }
    for (const scopeKey of dirtyScopes) scopesStore.put(scopeMap.get(scopeKey)!);
    nextTotal = Math.max(0, total);
    metaStore.put({ key: TOTAL_BYTES_KEY, value: nextTotal });
  };
  totalReq.onsuccess = commit;
  for (const req of scopeReqs) req.onsuccess = commit;
  for (const item of entryReqs) item.req.onsuccess = commit;
  await complete;

  for (const item of pending) {
    const live = sessionScopes.get(item.scope.scopeKey);
    if (!live) continue;
    for (const entry of item.entries) live.entries.delete(entry.contentKey);
    if (!live.entries.size) sessionScopes.delete(item.scope.scopeKey);
  }
  const maxBytes = capacityOf(settings);
  if (maxBytes > 0 && nextTotal > maxBytes) {
    await enforceCap(db, maxBytes);
  }
  return { ok: true, flushedCount };
}

/** 仅供测试/诊断检查：确认 Scope 删除逻辑与游标语义一致。 */
export { deleteScopeEntriesCursor as _deleteScopeEntriesCursor };

export {
  open,
  stats,
  clear,
  readJapaneseAnnotation,
  commitJapaneseAnnotation,
  generation,
  sha256Hex as hash,
};
