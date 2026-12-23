import { DIAGNOSTIC_EXPORT_CHUNK_CHARS, type DiagnosticExportChunk, type DiagnosticExportMode, type DiagnosticExportRequest,
  type DiagnosticSnapshot, type DiagnosticsFilter, type ShareableDiagnosticSnapshot } from "../../../../extension/src/diagnosticsTypes";

/** 宿主交接失败的可分类原因；界面据此给出可操作文案，而不是一句泛化错误。 */
export type HandoffReason = "unavailable" | "app_group" | "host" | "too_large" | "timeout" | "rejected";

export class ExportError extends Error {
  constructor(readonly code: "export" | "expired" | "handoff", readonly detail?: string, readonly reason?: HandoffReason) {
    super(detail ?? code); this.name = "ExportError";
  }
}
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function scopeMatches(
  actual: unknown,
  filter: DiagnosticsFilter,
  expectedSearch: string,
  mode: DiagnosticExportMode,
): actual is DiagnosticExportChunk["scope"] {
  if (!actual || typeof actual !== "object") return false;
  const s = actual as Record<string, unknown>;
  if (s.filter !== filter || !isCount(s.count) || s.count <= 0) return false;
  if (mode === "shareable") {
    return typeof s.hasSearch === "boolean" && s.hasSearch === (expectedSearch.length > 0);
  }
  return typeof s.search === "string" && s.search === expectedSearch;
}

function isChunk(value: unknown, filter: DiagnosticsFilter, expectedSearch: string, mode: DiagnosticExportMode): value is DiagnosticExportChunk {
  if (!value || typeof value !== "object") return false;
  const part = value as Partial<DiagnosticExportChunk>;
  return part.ok === true && part.schemaVersion === 2 && typeof part.snapshotId === "string" && !!part.snapshotId &&
    isCount(part.offset) && isCount(part.totalChars) && part.totalChars > 0 && typeof part.chunk === "string" &&
    part.chunk.length > 0 && part.chunk.length <= DIAGNOSTIC_EXPORT_CHUNK_CHARS &&
    (part.nextCursor === null || (typeof part.nextCursor === "string" && !!part.nextCursor)) &&
    isCount(part.generation) && isCount(part.version) &&
    scopeMatches(part.scope, filter, expectedSearch, mode);
}

export async function collectSnapshot(fetchChunk: (request: DiagnosticExportRequest) => Promise<unknown>,
  scope: { filter: DiagnosticsFilter; search: string }, clientId: string, mode: DiagnosticExportMode = "shareable"): Promise<string> {
  const expectedSearch = scope.search.trim().toLowerCase();
  let request: DiagnosticExportRequest = { clientId, filter: scope.filter, search: expectedSearch, mode };
  let head: DiagnosticExportChunk | undefined;
  let offset = 0;
  const chunks: string[] = [], cursors = new Set<string>();
  for (;;) {
    const part = await fetchChunk(request);
    if (part && typeof part === "object" && "errorCode" in part && part.errorCode === "export_expired") throw new ExportError("expired");
    if (!isChunk(part, scope.filter, expectedSearch, mode)) throw new ExportError("export");
    head ??= part;
    if (part.snapshotId !== head.snapshotId || part.generation !== head.generation || part.version !== head.version ||
        part.totalChars !== head.totalChars || part.scope.count !== head.scope.count ||
        part.offset !== offset || offset + part.chunk.length > head.totalChars) throw new ExportError("export");
    chunks.push(part.chunk);
    offset += part.chunk.length;
    if (part.nextCursor === null) {
      if (offset !== head.totalChars) throw new ExportError("export");
      const text = chunks.join("");
      let bundle: Partial<DiagnosticSnapshot | ShareableDiagnosticSnapshot>;
      try { bundle = JSON.parse(text) as Partial<DiagnosticSnapshot | ShareableDiagnosticSnapshot>; } catch { throw new ExportError("export"); }
      if (text.length !== head.totalChars || !bundle || typeof bundle !== "object" || bundle.schemaVersion !== 2 ||
          bundle.generation !== head.generation || bundle.version !== head.version || typeof bundle.exportedAt !== "string" ||
          !scopeMatches(bundle.scope, scope.filter, expectedSearch, mode) ||
          bundle.scope.count !== head.scope.count || !Array.isArray(bundle.records) || bundle.records.length !== head.scope.count) throw new ExportError("export");
      if (mode === "shareable" && bundle.exportMode !== "shareable") throw new ExportError("export");
      return JSON.stringify({ ...bundle, versionName: import.meta.env.BILAYER_VERSION_NAME });
    }
    if (offset >= head.totalChars || cursors.has(part.nextCursor)) throw new ExportError("export");
    cursors.add(part.nextCursor);
    request = { clientId, cursor: part.nextCursor };
  }
}

export function exportFilename(now: Date = new Date(), mode: DiagnosticExportMode = "shareable"): string {
  return `bilayer-diagnostics-${mode}-${now.toISOString().replace(/[:T]/g, "-").slice(0, 19)}.json`;
}

const IS_SAFARI = import.meta.env.BROWSER === "safari";
/** Safari 忽略 application.id，只投递给包含扩展的 .appex；仍按任务约定传入宿主 bundle id。 */
const NATIVE_HOST_ID = "com.chinnsenn.bilayer";
const NATIVE_SAVE_ACTION = "saveDiagnostics";
/**
 * 单条原生消息的正文长度（UTF-16 码元）。Safari 对单条消息没有固定上限，但原生消息进程受 80 MB 驻留限制，
 * 因此正文按块交付，单条消息只带一块；分片边界不切断代理对。
 */
const NATIVE_SAVE_CHUNK_CHARS = 256 * 1024;
/** 单条消息等待宿主回复的上限；.appex 退出或卡死时界面不能永久忙碌。 */
const NATIVE_MESSAGE_TIMEOUT_MS = 20_000;
/** 整次交接（含全部分片）的上限。 */
const NATIVE_HANDOFF_DEADLINE_MS = 180_000;

/** downloaded 表示浏览器已接收下载，handed_off 表示已交给宿主保存面板（尚未写盘）。 */
export type DownloadOutcome = "downloaded" | "handed_off";

export async function downloadJson(filename: string, text: string): Promise<DownloadOutcome> {
  if (IS_SAFARI) {
    await handOffToSavePanel(filename, text);
    return "handed_off";
  }
  downloadBlob(filename, text);
  return "downloaded";
}

/** Safari 保底下载：octet-stream 强制下载并保留 download 文件名，Blob 保留 60 秒供异步接管。 */
const SAFARI_FALLBACK_LIFETIME_MS = 60_000;
export function downloadBlob(filename: string, text: string): void {
  const type = IS_SAFARI ? "application/octet-stream" : "application/json";
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), IS_SAFARI ? SAFARI_FALLBACK_LIFETIME_MS : 0);
}

/**
 * Safari 网页 App 的下载会把文件名变成 Unknown，因此改走原生宿主：.appex 把正文按块写进 App Group 共享容器，
 * 写完后只启动宿主，由宿主枚举完成文件并显示保存面板。这里只确认"已交给宿主"，写入用户所选路径由宿主完成。
 * 拿不到共享容器、宿主缺失、超限或超时都带原因拒绝，调用方据此提示并回退到 Blob。
 */
async function handOffToSavePanel(filename: string, text: string): Promise<void> {
  const runtime = (globalThis as { browser?: typeof chrome; chrome?: typeof chrome }).browser ?? globalThis.chrome;
  if (typeof runtime?.runtime?.sendNativeMessage !== "function") {
    throw new ExportError("handoff", "nativeMessaging unavailable", "unavailable");
  }
  const deadline = Date.now() + NATIVE_HANDOFF_DEADLINE_MS;
  const send = (message: Record<string, unknown>, status: string) => sendNative(runtime, { action: NATIVE_SAVE_ACTION, filename, ...message }, status, deadline);
  await send({ op: "begin", totalChars: text.length }, "ready");
  let bytes = 0;
  for (let offset = 0; offset < text.length;) {
    const end = chunkEnd(text, offset);
    const chunk = text.slice(offset, end);
    bytes += new TextEncoder().encode(chunk).length;
    await send({ op: "append", chunk }, "appended");
    offset = end;
  }
  await send({ op: "commit", totalBytes: bytes }, "handed_off");
}

/** 分片边界落在代理对中间时向后扩一个码元，避免把 emoji 拆成两个孤立半区。 */
function chunkEnd(text: string, offset: number): number {
  let end = Math.min(text.length, offset + NATIVE_SAVE_CHUNK_CHARS);
  if (end < text.length) {
    const unit = text.charCodeAt(end - 1);
    if (unit >= 0xd800 && unit <= 0xdbff) end += 1;
  }
  return end;
}

function sendNative(runtime: typeof chrome, message: Record<string, unknown>, status: string, deadline: number): Promise<void> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(new ExportError("handoff", "timeout", "timeout"));
  // 仓库 lib 目标是 ES2022，没有 Promise.withResolvers；这里必须用 executor 形式。
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: ExportError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new ExportError("handoff", "timeout", "timeout")),
      Math.min(remaining, NATIVE_MESSAGE_TIMEOUT_MS));
    const fail = (detail: string) => finish(new ExportError("handoff", detail, reasonFor("", detail)));
    try {
      runtime.runtime.sendNativeMessage(NATIVE_HOST_ID, message, (reply) => {
        // 必须在回调内同步读取，否则事件循环下一轮 lastError 已被清空。
        const error = runtime.runtime.lastError;
        if (error) { fail(String(error.message ?? error)); return; }
        const response = reply as { ok?: unknown; status?: unknown; error?: unknown; errorCode?: unknown } | undefined;
        if (response?.ok === true && response.status === status) { finish(); return; }
        const code = typeof response?.errorCode === "string" ? response.errorCode : "";
        const detail = typeof response?.error === "string" && response.error ? response.error : code || String(response?.status ?? "unknown");
        finish(new ExportError("handoff", detail, reasonFor(code, detail)));
      });
    } catch (cause) {
      fail(String((cause as Error)?.message ?? cause));
    }
  });
}

/** 宿主回复的稳定错误码 → 界面分类；文案回落时按消息内容辨认"宿主未找到"。 */
function reasonFor(code: string, detail: string): HandoffReason {
  if (code === "no_app_group") return "app_group";
  if (code === "host_unavailable") return "host";
  if (code === "too_large") return "too_large";
  if (!code && /not found|could not be launched/i.test(detail)) return "host";
  return "rejected";
}
