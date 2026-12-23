/**
 * [INPUT]: 后台诊断捕获、授权原始报文与安全软检查计数。
 * [OUTPUT]: 分页摘要、句定位详情与不含名称的默认诊断数据。
 * [POS]: 后台诊断持久层与 IndexedDB 元数据索引边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { isRecord, type JsonObject } from "./types";
import { openBackgroundDb as open } from "./background_db";
import { DiagnosticIndex, normalizeSearch, type DiagnosticDelta } from "./diagnostics_query";

import { DIAGNOSTIC_REASONS, type DiagnosticRecord, type DiagnosticSummary, type DiagnosticHandle, type DiagnosticCursor, type QueryOptions, type ExportOptions, type DiagnosticSnapshot, type DiagnosticPayloadPart, type DiagnosticsChanged, type DiagnosticTask, type ProviderUsageSummary } from "../diagnosticsTypes";
type IdentifiedDiagnostic = DiagnosticRecord & { id: IDBValidKey };
type StoredSummary = DiagnosticSummary & { blockRecord?: true; metadataOnly?: true };
type Result = { ok: boolean; [key: string]: unknown };

/** 分页游标来自外部消息：真值非对象一律视为字段全缺的游标，保持“不匹配即 stale_cursor”的历史行为 */
function readCursor(value: unknown): JsonObject | null {
  if (!value) return null;
  return isRecord(value) ? value : {};
}

const SUMMARY = "diagnosticSummaries";
const PAYLOAD = "diagnosticPayloads";
const META = "meta";
const clone = <T>(value: T): T => structuredClone(value);
interface Mutation { upserts: Map<number, DiagnosticSummary>; removed: Set<number>; clear: boolean; generation?: number; version?: number; kind?: DiagnosticsChanged["kind"] }
const committedListeners = new Set<(change: DiagnosticsChanged) => void>();
export function onCommitted(listener: (change: DiagnosticsChanged) => void): () => void {
  committedListeners.add(listener);
  return () => { committedListeners.delete(listener); };
}
const mutations = new WeakMap<IDBTransaction, Mutation>();
let metadataIndex: DiagnosticIndex | null = null;
let buildingIndex: Promise<DiagnosticIndex | null> | null = null;
let buildingDeltas: DiagnosticDelta[] = [];
function mutation(tx: IDBTransaction): Mutation {
  let value = mutations.get(tx);
  if (!value) { value = { upserts: new Map(), removed: new Set(), clear: false }; mutations.set(tx, value); }
  return value;
}
function putSummary(tx: IDBTransaction, summary: DiagnosticSummary): void {
  tx.objectStore(SUMMARY).put(summary);
  mutation(tx).upserts.set(Number(summary.id), summary);
}
function publishMutation(tx: IDBTransaction): void {
  const change = mutations.get(tx);
  if (change?.version === undefined || change.generation === undefined) return;
  const delta: DiagnosticDelta = { ...change, generation: change.generation, version: change.version,
    upserts: [...change.upserts.values()], removed: [...change.removed] };
  if (buildingIndex) buildingDeltas.push(delta);
  if (metadataIndex && !metadataIndex.apply(delta)) metadataIndex = null;
  const notification: DiagnosticsChanged = { type: "BILAYER_DIAGNOSTICS_CHANGED", generation: delta.generation, version: delta.version,
    kind: change.kind ?? (change.upserts.size ? "finish" : "prune"), changedIds: [...new Set([...change.removed, ...change.upserts.keys()])] };
  for (const listener of committedListeners) { try { listener(notification); } catch { /* 通知失败不改变已提交结果。 */ } }
}

async function getMetadataIndex(db: IDBDatabase): Promise<DiagnosticIndex | null> {
  if (metadataIndex) return metadataIndex;
  if (buildingIndex) return buildingIndex;
  buildingDeltas = [];
  buildingIndex = (async () => {
    const tx = db.transaction([SUMMARY, META], "readonly"), done = transactionDone(tx);
    const rows: DiagnosticSummary[] = [];
    const request = tx.objectStore(SUMMARY).openCursor();
    request.onsuccess = () => { const cursor = request.result; if (cursor) { rows.push(cursor.value); cursor.continue(); } };
    const generation = tx.objectStore(META).get("diagnostics.generation"), version = tx.objectStore(META).get("diagnostics.version");
    await done;
    const index = new DiagnosticIndex(Number(generation.result?.value ?? 0), Number(version.result?.value ?? 0), rows);
    for (const delta of buildingDeltas) {
      if (!index.apply(delta)) return null;
    }
    metadataIndex = index;
    return index;
  })();
  try { return await buildingIndex; } finally { buildingIndex = null; buildingDeltas = []; }
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => { publishMutation(transaction); resolve(); };
    transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error("storage_idb_transaction"));
  });
}


async function initialize(): Promise<void> {
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  const now = Date.now();
  pruneDiagnosticsInTransaction(tx, now, 0, (pruned) => {
    let changed = pruned;
    const request = tx.objectStore(SUMMARY).index("byStateStart").openCursor(IDBKeyRange.bound(["pending", 0, 0], ["pending", Infinity, Infinity]));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { if (changed) incrementVersion(tx); return; }
      const summary: DiagnosticSummary = cursor.value;
      summary.state = "abnormal";
      summary.completedAt = now;
      summary.durationMs = typeof summary.at === "number" ? now - summary.at : null;
      summary.error = "worker_interrupted";
      summary.failure = { errorCode: "unavailable", reason: "worker_interrupted" };
      summary.failureCategory = "request";
      cursor.update(summary);
      mutation(tx).upserts.set(Number(summary.id), summary);
      changed = true;
      cursor.continue();
    };
  });
  await done;
}

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RECORDS = 1000;
function incrementVersion(tx: IDBTransaction, complete: () => void = () => {}): void {
  const meta = tx.objectStore(META);
  const request = meta.get("diagnostics.version");
  request.onsuccess = () => {
    const version = Number(request.result?.value ?? 0) + 1;
    meta.put({ key: "diagnostics.version", value: version });
    const generation = meta.get("diagnostics.generation");
    generation.onsuccess = () => {
      Object.assign(mutation(tx), { version, generation: Number(generation.result?.value ?? 0) });
      complete();
    };
  };
}
function pruneDiagnosticsInTransaction(tx: IDBTransaction, now: number, reserveSlots: number, complete: (changed: boolean) => void): void {
  const summaries = tx.objectStore(SUMMARY), payloads = tx.objectStore(PAYLOAD);
  let changed = false;
  const expired = summaries.index("byStart").openCursor(IDBKeyRange.upperBound([now - RETENTION_MS, Infinity]));
  const remove = (cursor: IDBCursorWithValue) => {
    payloads.delete(cursor.primaryKey); cursor.delete(); changed = true;
    const change = mutation(tx), id = Number(cursor.primaryKey);
    change.removed.add(id); change.upserts.delete(id);
  };
  expired.onsuccess = () => {
    const cursor = expired.result;
    if (cursor) { if (expiresByAge(cursor.value)) remove(cursor); cursor.continue(); return; }
    const count = summaries.count();
    count.onsuccess = () => {
      let excess = count.result - (MAX_RECORDS - reserveSlots);
      if (excess <= 0) { complete(changed); return; }
      const oldest = summaries.index("byStart").openCursor();
      oldest.onsuccess = () => {
        const row = oldest.result;
        if (!row || excess <= 0) { complete(changed); return; }
        remove(row); excess--; row.continue();
      };
    };
  };
}
function readAfterPrune(tx: IDBTransaction, read: () => void): void {
  pruneDiagnosticsInTransaction(tx, Date.now(), 0, (changed) => {
    if (changed) incrementVersion(tx, read); else read();
  });
}

function expiresByAge(summary: StoredSummary): boolean {
  return summary.metadataOnly === true || summary.blockRecord !== true;
}

function safeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const { origin, protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:" ? origin : null;
  } catch { return null; }
}

function copyCountFields(value: JsonObject, keys: readonly string[]): JsonObject {
  const counts: JsonObject = {};
  for (const key of keys) {
    const count = value[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) counts[key] = count;
  }
  return counts;
}

function requestMetadata(request: DiagnosticPayloadPart | null | undefined): DiagnosticPayloadPart | null {
  if (!request) return null;
  const protocol = request.protocol ?? request.apiStyle;
  return {
    ...(request.kind === "translation_block" ? { kind: "translation_block" } : {}),
    url: safeOrigin(request.url),
    method: request.method === "POST" || request.method === "GET" ? request.method : null,
    ...(protocol === "responses" || protocol === "chat_completions" ? { protocol } : {}),
    ...(request.providerKind === "openai" || request.providerKind === "openai_compatible" ? { providerKind: request.providerKind } : {}),
  };
}

function responseMetadata(response: DiagnosticPayloadPart | null | undefined): DiagnosticPayloadPart | null {
  if (!response) return null;
  const fields = copyCountFields(response, ["status", "acceptedCount", "rejectedCount", "droppedCount", "repairAttempts", "repairedCount"]);
  return Object.keys(fields).length ? fields : null;
}

const EXTRA_DIAGNOSTIC_CODES: Record<string, true> = {
  invalid_response: true, invalid_annotation: true, configuration: true, permission_denied: true, invalid_json: true,
  missing_text: true, partial: true, payload_too_large: true, conflict: true, extension_disabled: true,
  annotation_disabled: true, rejected: true,
};
function safeCode(value: unknown): string | null {
  return typeof value === "string" && (Object.hasOwn(DIAGNOSTIC_REASONS, value) || Object.hasOwn(EXTRA_DIAGNOSTIC_CODES, value)) ? value : null;
}

function failureMetadata(failure: unknown): JsonObject | null {
  if (!isRecord(failure)) return null;
  return {
    errorCode: safeCode(failure.errorCode),
    reason: safeCode(failure.reason),
    stage: typeof failure.stage === "string" && /^[a-z_]{1,48}$/.test(failure.stage) ? failure.stage : null,
    ...copyCountFields(failure, ["status", "acceptedCount", "expectedCount", "rejectedCount", "droppedCount", "normalizedDropped", "repairAttempts", "repairedCount"]),
  };
}

function summarizeUpstreamUsage(record: IdentifiedDiagnostic): ProviderUsageSummary | null {
  const response = isRecord(record.response) ? record.response : null;
  const block = response && isRecord(response.block) ? response.block : null;
  const attempts = (record.upstreamAttempts ?? (Array.isArray(block?.upstreamAttempts) ? block.upstreamAttempts : []))
    .filter((value): value is JsonObject => isRecord(value) && value.dispatched === true);
  if (!attempts.length) return null;
  const reported = attempts.filter((attempt) => isRecord(attempt.usage) && attempt.usage.status === "reported");
  const sum = (field: "inputTokens" | "outputTokens" | "totalTokens"): number | null => {
    let total = 0, present = false;
    for (const attempt of reported) {
      const value = isRecord(attempt.usage) ? attempt.usage[field] : undefined;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) continue;
      total = total >= Number.MAX_SAFE_INTEGER - value ? Number.MAX_SAFE_INTEGER : total + value;
      present = true;
    }
    return present ? total : null;
  };
  return { calls: attempts.length, reportedCalls: reported.length,
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens") };
}
function summarize(record: IdentifiedDiagnostic, generation: number, metadataOnly = false): StoredSummary {
  const validated = record.validated === true;
  const failure: unknown = record.failure && typeof record.failure === "object" ? clone(record.failure) : null;
  const failureObj = failure && typeof failure === "object" ? failure as Record<string, unknown> : null;
  const completedAt = record.completedAt ?? null;
  const state = completedAt == null ? "pending" : validated && !failure && !record.error && !record.errorCode ? "normal" : "abnormal";
  const nonNegInt = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const stage = typeof record.stage === "string" && record.stage ? record.stage
    : typeof failureObj?.stage === "string" && failureObj.stage ? failureObj.stage : null;
  const classification = record.classification === "transient" || record.classification === "rate_limit" || record.classification === "user_action"
    ? record.classification : null;
  const usage = summarizeUpstreamUsage(record);
  const cueIdPattern = record.task === "annotation" ? /^a(?:0|[1-9]\d{0,14})$/ : /^(?:0|[1-9]\d{0,14})$/;
  const cueIds = record.cueIds?.filter(id => typeof id === "string" && cueIdPattern.test(id));
  const glossaryMismatchCueIds = record.glossaryMismatchCueIds?.filter(id => typeof id === "string" && cueIdPattern.test(id));
  return {
    ...(record.request?.kind === "translation_block" ? { blockRecord: true } : {}),
    ...(metadataOnly ? { metadataOnly: true } : {}),
    ...(cueIds && (metadataOnly || cueIds.length === record.cueIds?.length) ? { cueIds } : {}),
    id: record.id,
    generation: record.generation ?? generation,
    at: record.at ?? null,
    providerId: record.providerId ?? null, providerName: record.providerName ?? null, siteId: record.siteId ?? null, mediaId: record.mediaId ?? null,
    sourceLanguage: record.sourceLanguage ?? null, targetLanguage: record.targetLanguage ?? null, subtitleRange: record.subtitleRange ?? null,
    durationMs: typeof record.completedAt === "number" && typeof record.at === "number" ? record.completedAt - record.at : null,
    batchId: record.batchId ?? null, attempt: record.attempt ?? null, split: record.split ?? null,
    retryReason: record.retryReason ?? null, failureCategory: record.failureCategory ?? null,
    stage,
    classification,
    acceptedCount: nonNegInt(record.acceptedCount ?? failureObj?.acceptedCount),
    expectedCount: nonNegInt(record.expectedCount ?? failureObj?.expectedCount),
    firstLineMs: nonNegInt(record.firstLineMs),
    repairAttempts: nonNegInt(record.repairAttempts ?? failureObj?.repairAttempts),
    normalizedDropped: nonNegInt(record.normalizedDropped ?? failureObj?.droppedCount ?? failureObj?.normalizedDropped),
    ...(usage ? { usage } : {}),
    glossaryMismatchCount: nonNegInt(record.glossaryMismatchCount),
    ...(typeof record.plotContextChars === "number" && Number.isSafeInteger(record.plotContextChars) && record.plotContextChars > 0
      ? { plotContextChars: record.plotContextChars } : {}),
    ...(glossaryMismatchCueIds?.length ? { glossaryMismatchCueIds } : {}),
    completedAt,
    state,
    url: record.request?.url ?? null,
    method: record.request?.method ?? null,
    httpStatus: nonNegInt(record.response?.status ?? record.httpStatus),
    model: record.model ?? null,
    task: typeof record.task === "string" && ["translation", "annotation", "connectivity"].includes(record.task) ? record.task : null,
    validated: typeof record.validated === "boolean" ? record.validated : null,
    error: record.error ?? null,
    errorCode: record.errorCode ?? null,
    failure
  };
}

async function captureStart(record: DiagnosticRecord, isEnabled: boolean, capturesRaw: () => boolean = () => true): Promise<DiagnosticHandle | null> {
  if (!isEnabled) return null;
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  const meta = tx.objectStore(META);
  mutation(tx).kind = "start";
  let stored: DiagnosticHandle | null = null;
  const now = Date.now();
  pruneDiagnosticsInTransaction(tx, now, 1, () => {
    const sequence = meta.get("diagnostics.sequence");
    sequence.onsuccess = () => {
      const id = Number(sequence.result?.value ?? 0) + 1;
      const generation = meta.get("diagnostics.generation");
      generation.onsuccess = () => {
        stored = { id, generation: Number(generation.result?.value ?? 0) };
        const raw = capturesRaw();
        const captured = { ...(raw ? clone(record) : record), ...stored, at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : now,
          ...(!raw ? { request: requestMetadata(record.request), failure: failureMetadata(record.failure),
            error: safeCode(record.error), errorCode: safeCode(record.errorCode) } : {}) };
        putSummary(tx, summarize(captured, stored.generation, !raw));
        tx.objectStore(PAYLOAD).put({ ...stored, request: captured.request ?? null, response: null });
        meta.put({ key: "diagnostics.sequence", value: id });
        incrementVersion(tx);
      };
    };
  });
  await done;
  return stored;
}

async function captureFinish(handle: DiagnosticHandle, result: DiagnosticRecord, capturesRaw: () => boolean = () => true): Promise<boolean> {
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  let updated = false;
  const record = { ...result, ...handle };
  pruneDiagnosticsInTransaction(tx, Date.now(), 0, (pruned) => {
    const summaries = tx.objectStore(SUMMARY), payloads = tx.objectStore(PAYLOAD);
    const existing = summaries.get(record.id), payload = payloads.get(record.id), generation = tx.objectStore(META).get("diagnostics.generation");
    let remaining = 3;
    const finish = () => {
      if (--remaining) return;
      if (Number(generation.result?.value ?? 0) === record.generation && existing.result?.generation === record.generation &&
          payload.result?.generation === record.generation && existing.result.state === "pending") {
        const previous: StoredSummary = existing.result;
        const raw = previous.metadataOnly !== true && capturesRaw();
        const response = raw ? record.response : responseMetadata(record.response);
        putSummary(tx, summarize({ ...previous, ...record, response,
          ...(!raw ? { failure: failureMetadata(record.failure), error: safeCode(record.error), errorCode: safeCode(record.errorCode) } : {}),
          providerId: previous.providerId, providerName: previous.providerName ?? record.providerName ?? null, siteId: previous.siteId,
          mediaId: previous.mediaId, sourceLanguage: previous.sourceLanguage, targetLanguage: previous.targetLanguage,
          subtitleRange: previous.subtitleRange, batchId: previous.batchId, attempt: previous.attempt,
          split: previous.split, retryReason: previous.retryReason, cueIds: previous.cueIds,
          model: previous.model, task: previous.task, at: previous.at, request: payload.result.request }, record.generation, previous.metadataOnly));
        payloads.put({ ...payload.result, response: response ?? null });
        updated = true;
      }
      if (pruned || updated) incrementVersion(tx);
    };
    existing.onsuccess = payload.onsuccess = generation.onsuccess = finish;
  });
  await done;
  return updated;
}

async function query({ filter = "all", search = "", limit = 50, cursor: rawCursor = null, enabled = false, preferenceKnown = false, view, ids: rawIds }: QueryOptions): Promise<Result> {
  if ((filter !== "all" && filter !== "normal" && filter !== "abnormal") || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (view !== undefined && view !== "status" && view !== "summaries") ||
      (view === "summaries" && (!Array.isArray(rawIds) || rawIds.length > MAX_RECORDS || !rawIds.every(id => Number.isSafeInteger(id) && id > 0)))) {
    return { ok: false, errorCode: "configuration" };
  }
  const db = await open(), term = normalizeSearch(search), raw = readCursor(rawCursor);
  const prune = db.transaction([SUMMARY, PAYLOAD, META], "readwrite"), pruned = transactionDone(prune);
  readAfterPrune(prune, () => {});
  await pruned;
  for (let attempt = 0; attempt < 2; attempt++) {
    const index = await getMetadataIndex(db);
    if (!index) continue;
    const { generation, version } = index;
    if (raw && (raw.generation !== generation || raw.version !== version || raw.filter !== filter || raw.search !== term || raw.limit !== limit ||
      typeof raw.beforeAt !== "number" || !Number.isFinite(raw.beforeAt) || typeof raw.beforeId !== "number" || !Number.isSafeInteger(raw.beforeId))) {
      return { ok: false, errorCode: "stale_cursor" };
    }
    const cursor: DiagnosticCursor | null = raw ? { generation, version, filter, search: term, limit,
      beforeAt: Number(raw.beforeAt), beforeId: Number(raw.beforeId) } : null;
    const selection = index.query(filter, term, view ? MAX_RECORDS : limit, cursor);
    const requestedIds: number[] = view === "summaries" && Array.isArray(rawIds) ? [...new Set<number>(rawIds)] : [];
    const matchedIds = new Set(selection.ids);
    const ids = view === "status" ? [] : view === "summaries" ? requestedIds.filter(id => matchedIds.has(id)) : selection.ids;
    const tx = db.transaction([SUMMARY, META], "readonly"), done = transactionDone(tx);
    let page: DiagnosticSummary[] | null = null;
    let nextExpiryAt: number | null = null;
    const oldest = tx.objectStore(SUMMARY).index("byStart").openCursor();
    oldest.onsuccess = () => {
      const cursor = oldest.result;
      if (!cursor) return;
      if (expiresByAge(cursor.value)) nextExpiryAt = Number(cursor.value.at) + RETENTION_MS;
      else cursor.continue();
    };
    const storedGeneration = tx.objectStore(META).get("diagnostics.generation"), storedVersion = tx.objectStore(META).get("diagnostics.version");
    let remaining = 2;
    const readPage = () => {
      if (--remaining) return;
      if (Number(storedGeneration.result?.value ?? 0) !== generation || Number(storedVersion.result?.value ?? 0) !== version) return;
      const requests = ids.map(id => tx.objectStore(SUMMARY).get(id));
      if (!requests.length) { page = []; return; }
      let unread = requests.length;
      for (const request of requests) request.onsuccess = () => {
        if (--unread === 0 && requests.every(item => item.result?.generation === generation)) page = requests.map(item => item.result);
      };
    };
    storedGeneration.onsuccess = storedVersion.onsuccess = readPage;
    await done;
    if (page) {
      const { ids: _ids, ...metadata } = selection;
      const status = { ok: true, enabled, preferenceKnown, generation, version, ...metadata, nextExpiryAt, storageError: null };
      if (view === "status") return { ...status, nextCursor: null };
      if (view === "summaries") return { ...status, nextCursor: null, matched: page, removedIds: requestedIds.filter(id => !matchedIds.has(id)) };
      return { ...status, records: page };
    }
    if (metadataIndex === index) metadataIndex = null;
    if (raw) break;
  }
  return { ok: false, errorCode: "stale_cursor" };
}

/** 按稳定关联 ID 查记录摘要；只接受 batchId/mediaId/task，不接受任意 recordId。 */
async function findByBatch(rawBatchId: unknown, rawMediaId: unknown, rawTask: unknown): Promise<Result> {
  if (typeof rawBatchId !== "string" || !rawBatchId || rawBatchId.length > 200
      || typeof rawMediaId !== "string" || !rawMediaId || rawMediaId.length > 200
      || (rawTask !== "translation" && rawTask !== "annotation")) {
    return { ok: false, errorCode: "configuration" };
  }
  const batchId = rawBatchId, mediaId = rawMediaId, task: DiagnosticTask = rawTask;
  const db = await open();
  const prune = db.transaction([SUMMARY, PAYLOAD, META], "readwrite"), pruned = transactionDone(prune);
  readAfterPrune(prune, () => {});
  await pruned;
  const tx = db.transaction([SUMMARY, META], "readonly"), done = transactionDone(tx);
  const records: DiagnosticSummary[] = [];
  const request = tx.objectStore(SUMMARY).index("byBatchStart").openCursor(
    IDBKeyRange.bound([batchId, 0, 0], [batchId, Infinity, Infinity]));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const row: DiagnosticSummary = cursor.value;
    if (row.mediaId === mediaId && row.task === task) records.push(row);
    cursor.continue();
  };
  const generation = tx.objectStore(META).get("diagnostics.generation");
  const version = tx.objectStore(META).get("diagnostics.version");
  await done;
  const currentGeneration = Number(generation.result?.value ?? 0);
  const currentVersion = Number(version.result?.value ?? 0);
  if (records.some((row) => row.generation !== currentGeneration)) return { ok: false, errorCode: "stale_cursor" };
  return { ok: true, generation: currentGeneration, version: currentVersion, records };
}

async function detail(rawId: unknown, requestedGeneration: unknown, includeBatch = false): Promise<Result> {
  // 外部消息的 id 不预先校验：非法键由 IndexedDB 抛 DataError，沿用历史的 storage_unavailable 响应
  const id = rawId as IDBValidKey;
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  const result = new Promise<Result>((resolve, reject) => {
    readAfterPrune(tx, () => {
    const generationRequest = tx.objectStore(META).get("diagnostics.generation");
    const versionRequest = tx.objectStore(META).get("diagnostics.version");
    const summaryRequest = tx.objectStore(SUMMARY).get(id);
    const payloadRequest = tx.objectStore(PAYLOAD).get(id);
    let remaining = 4;
    const fail = () => reject(new Error("storage_idb_request"));
    const finish = () => {
      if (--remaining !== 0) return;
      const generation = Number(generationRequest.result?.value ?? 0), version = Number(versionRequest.result?.value ?? 0);
      if (requestedGeneration !== generation) resolve({ ok: false, errorCode: "stale_cursor" });
      else if (!summaryRequest.result || !payloadRequest.result) resolve({ ok: false, errorCode: "not_found" });
      else {
        const record = { ...summaryRequest.result, request: payloadRequest.result.request, response: payloadRequest.result.response };
        if (!includeBatch || !record.batchId) { resolve({ ok: true, generation, version, record }); return; }
        const relatedAttempts: DiagnosticSummary[] = [];
        const attempts = tx.objectStore(SUMMARY).index("byBatchStart").openCursor(
          IDBKeyRange.bound([record.batchId, 0, 0], [record.batchId, Infinity, Infinity]), "prev");
        attempts.onsuccess = () => {
          const cursor = attempts.result;
          if (!cursor) { resolve({ ok: true, generation, version, record, relatedAttempts }); return; }
          if (cursor.primaryKey !== id) relatedAttempts.push(cursor.value);
          cursor.continue();
        };
        attempts.onerror = fail;
      }
    };
    for (const request of [generationRequest, versionRequest, summaryRequest, payloadRequest]) {
      request.onsuccess = finish;
      request.onerror = fail;
    }
    });
  });
  const [page] = await Promise.all([result, done]);
  return page;
}

async function exportSnapshot({ filter = "all", search = "" }: ExportOptions, includeRaw = true): Promise<({ ok: true } & DiagnosticSnapshot) | { ok: false; errorCode: string }> {
  if (filter !== "all" && filter !== "normal" && filter !== "abnormal") return { ok: false, errorCode: "configuration" };
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  let summaries: DiagnosticSummary[] = [];
  let payloads: Array<{ id: number; generation: number; request: DiagnosticPayloadPart | null; response: DiagnosticPayloadPart | null }> = [];
  let generation = 0, version = 0;
  const exportedAt = new Date().toISOString();
  // 所有读取在活跃的 IDB 回调排入，事务中没有异步外部工作。
  readAfterPrune(tx, () => {
    const rows = tx.objectStore(SUMMARY).getAll(), payloadStore = tx.objectStore(PAYLOAD);
    const gen = tx.objectStore(META).get("diagnostics.generation"), ver = tx.objectStore(META).get("diagnostics.version");
    rows.onsuccess = () => { summaries = rows.result; };
    if (includeRaw) {
      const bodies = payloadStore.getAll();
      bodies.onsuccess = () => { payloads = bodies.result; };
    } else {
      const bodies = payloadStore.openCursor();
      bodies.onsuccess = () => {
        const cursor = bodies.result;
        if (!cursor) return;
        const { id, generation, request, response } = cursor.value;
        if (Object.hasOwn(cursor.value, "request") && Object.hasOwn(cursor.value, "response")) {
          payloads.push({ id, generation, request: request ? { url: safeOrigin(request.url), protocol: request.protocol,
            apiStyle: request.apiStyle, providerKind: request.providerKind } : null, response: responseMetadata(response) });
        }
        cursor.continue();
      };
    }
    gen.onsuccess = () => { generation = Number(gen.result?.value ?? 0); };
    ver.onsuccess = () => { version = Number(ver.result?.value ?? 0); };
  });
  await done;
  const byId = new Map(payloads.map(payload => [payload.id, payload]));
  if (byId.size !== payloads.length || payloads.length !== summaries.length) throw new Error("storage_export_incomplete");
  for (const summary of summaries) {
    const payload = typeof summary.id === "number" ? byId.get(summary.id) : undefined;
    if (!payload || payload.generation !== generation || summary.generation !== generation ||
        !Object.hasOwn(payload, "request") || !Object.hasOwn(payload, "response")) throw new Error("storage_export_incomplete");
  }
  const term = normalizeSearch(search);
  const ids = new DiagnosticIndex(generation, version, summaries).query(filter, term, MAX_RECORDS).ids;
  if (!ids.length) return { ok: false, errorCode: "no_records" };
  const bySummaryId = new Map(summaries.map(summary => [Number(summary.id), summary]));
  const records = ids.map(id => {
    const summary = bySummaryId.get(id)!;
    const { request, response } = byId.get(id)!;
    return { ...summary, ...(!includeRaw ? { url: safeOrigin(summary.url) } : {}), request, response };
  });
  return { ok: true, schemaVersion: 2, exportedAt, scope: { filter, search: term, count: records.length }, generation, version, records };
}

async function clear(): Promise<Result> {
  const db = await open();
  const tx = db.transaction([SUMMARY, PAYLOAD, META], "readwrite");
  const done = transactionDone(tx);
  const meta = tx.objectStore(META);
  let result: Result = { ok: false };
  const generationRequest = meta.get("diagnostics.generation");
  generationRequest.onsuccess = () => {
    const generation = Number(generationRequest.result?.value ?? 0) + 1;
    const versionRequest = meta.get("diagnostics.version");
    versionRequest.onsuccess = () => {
      const version = Number(versionRequest.result?.value ?? 0) + 1;
      tx.objectStore(SUMMARY).clear();
      tx.objectStore(PAYLOAD).clear();
      meta.put({ key: "diagnostics.generation", value: generation });
      meta.put({ key: "diagnostics.version", value: version });
      Object.assign(mutation(tx), { clear: true, kind: "clear", generation, version });
      result = { ok: true, generation, version };
    };
  };
  await done;
  return result;
}

export { open, initialize, captureStart, captureFinish, query, detail, findByBatch, exportSnapshot, clear };
