/**
 * [INPUT]: 授权诊断查询、后台捕获与显式导出请求。
 * [OUTPUT]: 按需原始详情和仅含安全计数的分享诊断。
 * [POS]: 后台诊断授权、脱敏投影与消息服务边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { isRecord, type JsonObject } from "./types";
import * as diagnosticsStore from "./diagnostics_store";
import {
  DIAGNOSTIC_EXPORT_CHUNK_CHARS,
  DIAGNOSTIC_REASONS,
  type DiagnosticExportMode,
  type DiagnosticRecord,
  type DiagnosticPayloadPart,
  type DiagnosticTask,
  type DiagnosticSummary,
  type StoredDiagnostic,
  type DiagnosticSnapshot,
  type DiagnosticRecordRef,
  type ShareableDiagnosticExportScope,
  type ShareableDiagnosticRecord,
  type ShareableDiagnosticSnapshot,
  type ShareableDiagnosticStats,
} from "../diagnosticsTypes";

const SAFE_TOKEN_RE = /^[a-z0-9_.:/-]{1,64}$/i;

function safeToken(value: unknown): string | null {
  return typeof value === "string" && SAFE_TOKEN_RE.test(value) ? value : null;
}

function safeNonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function sanitizeOrigin(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function extractShareableStats(
  record: DiagnosticSnapshot["records"][number],
): ShareableDiagnosticStats | null {
  const stats: ShareableDiagnosticStats = {};
  const range = record.subtitleRange;
  const expectedCount = safeNonNegInt(record.expectedCount);
  if (expectedCount !== undefined) {
    stats.cueCount = expectedCount;
  } else if (
    range &&
    typeof range.firstIndex === "number" &&
    typeof range.lastIndex === "number" &&
    Number.isSafeInteger(range.firstIndex) &&
    Number.isSafeInteger(range.lastIndex) &&
    range.lastIndex >= range.firstIndex
  ) {
    stats.cueCount = range.lastIndex - range.firstIndex + 1;
  }
  const failure = isRecord(record.failure) ? record.failure : null;
  const response = isRecord(record.response) ? record.response : null;
  const acceptedCount = safeNonNegInt(record.acceptedCount) ?? safeNonNegInt(failure?.acceptedCount) ?? safeNonNegInt(response?.acceptedCount);
  const rejectedCount = safeNonNegInt(failure?.rejectedCount) ?? safeNonNegInt(response?.rejectedCount);
  const droppedCount = safeNonNegInt(record.normalizedDropped) ?? safeNonNegInt(failure?.droppedCount) ?? safeNonNegInt(failure?.normalizedDropped) ?? safeNonNegInt(response?.droppedCount);
  const repairAttempts = safeNonNegInt(record.repairAttempts) ?? safeNonNegInt(failure?.repairAttempts) ?? safeNonNegInt(response?.repairAttempts);
  const repairedCount = safeNonNegInt(failure?.repairedCount) ?? safeNonNegInt(response?.repairedCount);
  if (acceptedCount !== undefined) stats.acceptedCount = acceptedCount;
  if (rejectedCount !== undefined) stats.rejectedCount = rejectedCount;
  if (droppedCount !== undefined) stats.droppedCount = droppedCount;
  if (repairAttempts !== undefined) stats.repairAttempts = repairAttempts;
  if (repairedCount !== undefined) stats.repairedCount = repairedCount;
  const glossaryMismatchCount = safeNonNegInt(record.glossaryMismatchCount);
  if (glossaryMismatchCount !== undefined) stats.glossaryMismatchCount = glossaryMismatchCount;
  return Object.keys(stats).length > 0 ? stats : null;
}

/** 显式白名单投影：严禁透传请求/响应头、正文、完整 URL、原始搜索词、mediaId 或原始 batchId。 */
function projectShareableSnapshot(snapshot: DiagnosticSnapshot): ShareableDiagnosticSnapshot {
  const batchKeys = new Map<string, string>();
  let nextBatch = 1;
  const records: ShareableDiagnosticRecord[] = snapshot.records.map((record, index) => {
    let batchKey: string | null = null;
    if (typeof record.batchId === "string" && record.batchId) {
      batchKey = batchKeys.get(record.batchId) ?? null;
      if (!batchKey) {
        batchKey = `batch-${nextBatch++}`;
        batchKeys.set(record.batchId, batchKey);
      }
    }
    const failure = isRecord(record.failure) ? record.failure : null;
    const request = isRecord(record.request) ? record.request : null;
    const rawReason = failure?.reason ?? (typeof record.error === "string" && Object.hasOwn(DIAGNOSTIC_REASONS, record.error) ? record.error : null);
    const reason = typeof rawReason === "string" && (Object.hasOwn(DIAGNOSTIC_REASONS, rawReason) || SAFE_TOKEN_RE.test(rawReason)) ? rawReason : null;
    const id = typeof record.id === "number" || typeof record.id === "string" ? record.id : index + 1;
    return {
      id,
      task: typeof record.task === "string" ? record.task : null,
      status: record.state,
      stage: safeToken(failure?.stage) ?? safeToken(record.stage),
      reason,
      errorCode: safeToken(record.errorCode) ?? safeToken(failure?.errorCode),
      failureCategory: record.failureCategory ?? null,
      validated: typeof record.validated === "boolean" ? record.validated : null,
      httpStatus: typeof record.httpStatus === "number" && Number.isFinite(record.httpStatus) ? record.httpStatus : null,
      attempt: typeof record.attempt === "number" && Number.isSafeInteger(record.attempt) ? record.attempt : null,
      split: typeof record.split === "boolean" ? record.split : null,
      retryReason: record.retryReason ?? null,
      startedAt: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : null,
      finishedAt: typeof record.completedAt === "number" && Number.isFinite(record.completedAt) ? record.completedAt : null,
      durationMs: typeof record.durationMs === "number" && Number.isFinite(record.durationMs) ? record.durationMs : null,
      batchKey,
      siteId: safeToken(record.siteId),
      sourceLanguage: safeToken(record.sourceLanguage),
      targetLanguage: safeToken(record.targetLanguage),
      protocol: safeToken(request?.protocol) ?? safeToken(request?.apiStyle),
      providerKind: safeToken(request?.providerKind),
      model: safeToken(record.model),
      endpointOrigin: sanitizeOrigin(record.url ?? request?.url),
      stats: extractShareableStats(record),
    };
  });
  const scope: ShareableDiagnosticExportScope = {
    filter: snapshot.scope.filter,
    hasSearch: snapshot.scope.search.length > 0,
    count: records.length,
  };
  return {
    exportMode: "shareable",
    schemaVersion: 2,
    exportedAt: snapshot.exportedAt,
    scope,
    generation: snapshot.generation,
    version: snapshot.version,
    records,
  };
}
/** catch 绑定是 unknown：只在确有字符串 message 时取出，等价于旧的 `error?.message` 读取 */
function errorMessage(error: unknown): string | undefined {
  return isRecord(error) && typeof error.message === "string" ? error.message : undefined;
}

/** 注音请求成员只从我们实际发出的 Chat/Responses 信封与 user payload 读取；畸形一律返回 null。 */
function annotationRequestItemIds(record: Record<string, unknown>): string[] | null {
  const request = isRecord(record.request) ? record.request : null;
  const body = request && typeof request.body === "string" ? request.body : "";
  let envelope: unknown;
  try { envelope = JSON.parse(body); } catch { return null; }
  if (!isRecord(envelope)) return null;
  let payloadText: unknown;
  if (typeof envelope.input === "string") payloadText = envelope.input;
  else if (Array.isArray(envelope.messages)) {
    const user = envelope.messages.find((message) => isRecord(message) && message.role === "user");
    payloadText = user && typeof user.content === "string" ? user.content : undefined;
  }
  if (typeof payloadText !== "string") return null;
  let payload: unknown;
  try { payload = JSON.parse(payloadText); } catch { return null; }
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  return payload.items.map((item) => isRecord(item) && typeof item.id === "string" ? item.id : "").filter(Boolean);
}

export type DiagnosticCapture = StoredDiagnostic & { capturesRaw: () => boolean };
type RawRequest = (capturesRaw: () => boolean) => DiagnosticPayloadPart;

export interface DiagnosticsService {
  handleDiagnosticsMessage(message: JsonObject): Promise<JsonObject>;
  prepareCapture(): Promise<boolean>;
  captureStart(capture: DiagnosticRecord, rawRequest?: RawRequest): Promise<DiagnosticCapture | null>;
  captureFinish(record: DiagnosticCapture): Promise<void>;
  /** content 只经后台校验后拿到非秘密 selection；报文不出后台。 */
  resolveCueRequest(query: { mediaId: string; task: DiagnosticTask; batchId: string; cueId?: string | null }):
    Promise<{ ok: true; record: DiagnosticRecordRef } | { ok: false; errorCode: string }>;
  /** 按已核验的 mediaId + task + batchId 定位唯一诊断批次（不要求单句 cueId）。 */
  resolveBatchRequest(query: { mediaId: string; task: DiagnosticTask; batchId: string }):
    Promise<{ ok: true; record: DiagnosticRecordRef } | { ok: false; errorCode: string }>;
  storageFailed(): void;
}
export function createDiagnosticsService({ runtime, store = diagnosticsStore }: { runtime: typeof chrome; store?: typeof diagnosticsStore }): DiagnosticsService {
  store.onCommitted((change) => {
    try {
      runtime.runtime.sendMessage(change, () => { void runtime.runtime.lastError; });
    } catch { /* 无接收页面时通知可丢失，查询仍是权威。 */ }
  });
  let rawDiagnosticsLoad: Promise<boolean> | null = null;
  let initialized = false;
  let capturePreferenceRevision = 0;
  let rawCapturePreferenceKnown = false;
  let diagnosticsPreferenceWrite: Promise<void> = Promise.resolve();
  // 偏好读取失败前保持关闭；用户 SET 优先于迟到加载。
  let rawCaptureEnabled = false;
  let rawCaptureEpoch = 0;
  let diagnosticsStorageError: string | null | undefined;
  const exports = new Map<string, {
    mode: DiagnosticExportMode;
    snapshotId: string; cursor: string | null; offset: number; text: string;
    metadata: {
      exportMode: DiagnosticExportMode;
      generation: number;
      version: number;
      scope: DiagnosticSnapshot["scope"] | ShareableDiagnosticExportScope;
    } | null;
    expiresAt: number; timer?: ReturnType<typeof setTimeout>;
  }>();
  const EXPORT_TTL_MS = 60_000;
  function releaseExport(clientId: string): void {
    clearTimeout(exports.get(clientId)?.timer);
    exports.delete(clientId);
  }
  function disableRawCapture(): void {
    rawCaptureEpoch++;
    if (!rawCaptureEnabled) return;
    rawCaptureEnabled = false;
    for (const [clientId, session] of exports) {
      if (session.mode === "raw") releaseExport(clientId);
    }
  }
  async function exportChunk(message: JsonObject): Promise<JsonObject> {
    const { clientId } = message;
    if (typeof clientId !== "string" || !clientId || clientId.length > 128) return { ok: false, errorCode: "configuration" };
    let session = exports.get(clientId);
    if (Object.hasOwn(message, "cursor")) {
      if (session?.mode === "raw" && !rawCaptureEnabled) {
        releaseExport(clientId);
        return { ok: false, errorCode: "export_expired" };
      }
      if (!session?.metadata || session.expiresAt <= Date.now() || typeof message.cursor !== "string" || message.cursor !== session.cursor) {
        if (session?.expiresAt && session.expiresAt <= Date.now()) releaseExport(clientId);
        return { ok: false, errorCode: "export_expired" };
      }
    } else {
      if (!["all", "normal", "abnormal"].includes(String(message.filter)) || typeof message.search !== "string") return { ok: false, errorCode: "configuration" };
      let mode: DiagnosticExportMode = "shareable";
      if (message.mode !== undefined) {
        if (message.mode !== "shareable" && message.mode !== "raw") return { ok: false, errorCode: "configuration" };
        mode = message.mode;
      }
      if (mode === "raw" && !rawCaptureEnabled) return { ok: false, errorCode: "raw_capture_disabled" };
      releaseExport(clientId);
      session = { mode, snapshotId: crypto.randomUUID(), cursor: null, offset: 0, text: "", metadata: null, expiresAt: Date.now() + EXPORT_TTL_MS };
      exports.set(clientId, session);
      try {
        const snapshot = await store.exportSnapshot({ filter: message.filter, search: message.search }, mode === "raw");
        if (exports.get(clientId) !== session) return { ok: false, errorCode: "export_expired" };
        if (!snapshot.ok) { releaseExport(clientId); return snapshot; }
        const { ok: _ok, ...bundle } = snapshot;
        if (mode === "shareable") {
          const shareable = projectShareableSnapshot(bundle);
          session.text = JSON.stringify(shareable);
          session.metadata = { exportMode: "shareable", generation: snapshot.generation, version: snapshot.version, scope: shareable.scope };
        } else {
          const rawBundle = { exportMode: "raw" as const, ...bundle };
          session.text = JSON.stringify(rawBundle);
          session.metadata = { exportMode: "raw", generation: snapshot.generation, version: snapshot.version, scope: snapshot.scope };
        }
      } catch (error) {
        if (exports.get(clientId) === session) releaseExport(clientId);
        throw error;
      }
    }
    const offset = session.offset;
    const chunk = session.text.slice(offset, offset + DIAGNOSTIC_EXPORT_CHUNK_CHARS);
    session.offset += chunk.length;
    session.cursor = session.offset < session.text.length ? crypto.randomUUID() : null;
    const reply = { ok: true, schemaVersion: 2, snapshotId: session.snapshotId, offset, totalChars: session.text.length,
      chunk, nextCursor: session.cursor, ...session.metadata };
    if (session.cursor) {
      clearTimeout(session.timer);
      session.expiresAt = Date.now() + EXPORT_TTL_MS;
      session.timer = setTimeout(() => releaseExport(clientId), EXPORT_TTL_MS);
    } else releaseExport(clientId);
    return reply;
  }

  function loadRawDiagnosticsIfNeeded(): Promise<boolean> {
    if (rawDiagnosticsLoad) return rawDiagnosticsLoad;
    rawDiagnosticsLoad = (async () => {
      try {
        const stored = await new Promise<JsonObject>((resolve, reject) => runtime.storage.local.get(["__raw_capture_enabled__"], (value: JsonObject) => {
          if (runtime.runtime?.lastError) reject(new Error("storage_unavailable")); else resolve(value);
        }));
        if (capturePreferenceRevision === 0) rawCaptureEnabled = stored?.__raw_capture_enabled__ === true;
        rawCapturePreferenceKnown = true;
        if (!initialized) { await store.initialize(); initialized = true; }
        diagnosticsStorageError = null;
        return true;
      } catch (error) { diagnosticsStorageError = errorMessage(error) ?? "storage_unavailable"; rawDiagnosticsLoad = null; return false; }
    })();
    return rawDiagnosticsLoad;
  }

  function persistRawCapturePreference(enabled: boolean) {
    const write = diagnosticsPreferenceWrite.catch(() => {}).then(() => new Promise<void>((resolve, reject) => runtime.storage.local.set({ __raw_capture_enabled__: enabled }, () => runtime.runtime?.lastError ? reject(new Error("storage_unavailable")) : resolve())));
    diagnosticsPreferenceWrite = write;
    return write;
  }



  async function handleDiagnosticsMessage(message: JsonObject): Promise<JsonObject> {
    if (message.type === "BILAYER_SET_RAW_DIAGNOSTICS") {
      if (typeof message.enabled !== "boolean") return { ok: false, errorCode: "configuration" };
      const revision = ++capturePreferenceRevision;
      rawCapturePreferenceKnown = true;
      if (!message.enabled) disableRawCapture();
      void loadRawDiagnosticsIfNeeded();
      try {
        await persistRawCapturePreference(message.enabled);
        if (revision === capturePreferenceRevision && message.enabled) rawCaptureEnabled = true;
        return { ok: true, enabled: rawCaptureEnabled, persisted: true };
      } catch {
        if (revision === capturePreferenceRevision) disableRawCapture();
        return { ok: false, enabled: rawCaptureEnabled, persisted: false, errorCode: "storage_unavailable" };
      }
    }
    // 续读仅依赖内存会话；worker 重启后不能重新加载活库拼接旧文件。
    if (message.type === "BILAYER_EXPORT_RAW_DIAGNOSTICS" && Object.hasOwn(message, "cursor")) return exportChunk(message);
    const loaded = await loadRawDiagnosticsIfNeeded();
    if (!loaded) return { ok: false, errorCode: "storage_unavailable", enabled: rawCaptureEnabled,
      preferenceKnown: rawCapturePreferenceKnown, storageError: { reason: diagnosticsStorageError ?? "storage_unavailable" } };
    if (message.type === "BILAYER_CLEAR_RAW_DIAGNOSTICS") return await store.clear();
    if (message.type === "BILAYER_GET_RAW_DIAGNOSTIC") {
      return await store.detail(message.id, message.generation, message.includeBatch === true);
    }
    if (message.type === "BILAYER_EXPORT_RAW_DIAGNOSTICS") return exportChunk(message);
    const page = await store.query({ ...message, enabled: rawCaptureEnabled, preferenceKnown: rawCapturePreferenceKnown });
    return { ...page, storageError: diagnosticsStorageError ? { reason: diagnosticsStorageError } : null };
  }

  async function captureStart(capture: DiagnosticRecord, rawRequest?: RawRequest): Promise<DiagnosticCapture | null> {
    const rawAllowedAtStart = !rawCapturePreferenceKnown || rawCaptureEnabled;
    const epoch = rawCaptureEpoch;
    if (!await loadRawDiagnosticsIfNeeded()) return null;
    const enabledAtStart = rawAllowedAtStart && rawCaptureEnabled;
    const capturesRaw = () => enabledAtStart && rawCaptureEnabled && epoch === rawCaptureEpoch;
    try {
      const record = capturesRaw() && rawRequest ? { ...capture, request: rawRequest(capturesRaw) } : capture;
      const handle = await store.captureStart(record, true, capturesRaw);
      return handle ? { ...handle, capturesRaw } : null;
    }
    catch (error) { diagnosticsStorageError = errorMessage(error) ?? "storage_unavailable"; return null; }
  }
  async function captureFinish(record: DiagnosticCapture) {
    try {
      await store.captureFinish({ id: record.id, generation: record.generation }, record, record.capturesRaw);
      diagnosticsStorageError = null;
    }
    catch (error) { diagnosticsStorageError = errorMessage(error) ?? "storage_unavailable"; }
  }
  async function resolveCueRequest(query: { mediaId: string; task: DiagnosticTask; batchId: string; cueId?: string | null }) {
    if (!query || typeof query.mediaId !== "string" || !query.mediaId
        || typeof query.batchId !== "string" || !query.batchId
        || (query.task !== "translation" && query.task !== "annotation")) {
      return { ok: false as const, errorCode: "configuration" };
    }
    try {
      const found = await store.findByBatch(query.batchId, query.mediaId, query.task);
      if (!found.ok) return { ok: false as const, errorCode: typeof found.errorCode === "string" ? found.errorCode : "storage_unavailable" };
      const records = Array.isArray(found.records) ? found.records as DiagnosticSummary[] : [];
      if (!records.length) return { ok: false as const, errorCode: "not_found" };
      if (records.length > 1) return { ok: false as const, errorCode: "ambiguous" };
      const summary = records[0]!;
      if (!query.cueId) return { ok: false as const, errorCode: "configuration" };
      const selection = { ok: true as const, record: { id: Number(summary.id), generation: Number(found.generation), task: query.task } };
      if (summary.cueIds) {
        return summary.cueIds.includes(query.cueId) ? selection : { ok: false as const, errorCode: "not_found" };
      }
      // 历史记录从原始载荷复核成员；旧 pending 只有批次关联。
      const detail = await store.detail(summary.id, found.generation);
      if (!detail.ok) {
        const code = typeof detail.errorCode === "string" ? detail.errorCode : "storage_unavailable";
        return { ok: false as const, errorCode: code === "not_found" || code === "stale_cursor" ? "not_found" : "storage_unavailable" };
      }
      const record = isRecord(detail.record) ? detail.record : null;
      if (record && record.state !== "pending") {
        if (query.task === "translation") {
          const response = isRecord(record.response) ? record.response : null;
          const block = response && isRecord(response.block) ? response.block : null;
          const input = block && isRecord(block.input) ? block.input : null;
          const expected = Array.isArray(input?.expectedIds) ? input.expectedIds
            : block && Array.isArray(block.expectedIds) ? block.expectedIds : null;
          if (!expected || !expected.includes(query.cueId)) return { ok: false as const, errorCode: "not_found" };
        } else {
          const items = annotationRequestItemIds(record);
          if (!items || !items.includes(query.cueId)) return { ok: false as const, errorCode: "not_found" };
        }
      }
      return selection;
    } catch {
      return { ok: false as const, errorCode: "storage_unavailable" };
    }
  }
  async function resolveBatchRequest(query: { mediaId: string; task: DiagnosticTask; batchId: string }) {
    if (!query || typeof query.mediaId !== "string" || !query.mediaId
        || typeof query.batchId !== "string" || !query.batchId
        || (query.task !== "translation" && query.task !== "annotation")) {
      return { ok: false as const, errorCode: "configuration" };
    }
    try {
      const found = await store.findByBatch(query.batchId, query.mediaId, query.task);
      if (!found.ok) return { ok: false as const, errorCode: typeof found.errorCode === "string" ? found.errorCode : "storage_unavailable" };
      const records = Array.isArray(found.records) ? found.records as DiagnosticSummary[] : [];
      if (!records.length) return { ok: false as const, errorCode: "not_found" };
      if (records.length > 1) return { ok: false as const, errorCode: "ambiguous" };
      const summary = records[0]!;
      return { ok: true as const, record: { id: Number(summary.id), generation: Number(found.generation), task: query.task } };
    } catch {
      return { ok: false as const, errorCode: "storage_unavailable" };
    }
  }
  return { handleDiagnosticsMessage, captureStart, captureFinish, resolveCueRequest, resolveBatchRequest, prepareCapture: loadRawDiagnosticsIfNeeded,
    storageFailed: () => { diagnosticsStorageError = "storage_unavailable"; } };
}
