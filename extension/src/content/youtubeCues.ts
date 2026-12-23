
// [INPUT]: YouTube 页面桥正文回包、轨道身份与当前播放世代。
// [OUTPUT]: 提供串行正文读取与取消，失败附带白名单诊断。
// [POS]: YouTube 适配器的正文传输边界。等原生选择恢复后释放读取队列。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Track } from "../runtimeTypes";
import type { SubtitleResponse } from "./siteAdapter";
import type { SubtitleParseError } from "./types";
import type { YouTubeTrackIdentity } from "./youtubeTracks";
import { createDeferred } from "./deferred";

const CUE_READ_TIMEOUT_MS = 9500;
const CUE_DRAIN_TIMEOUT_MS = 2300;
const MAX_CUE_BODY_LENGTH = 2_000_000;

/** 页面桥可回报的终态码；其余一律按 unread 处理，不回显原始正文或原因。 */
export const CUE_FAILURE_CODES: ReadonlySet<string> = new Set([
  "busy", "body_too_large", "body_unreadable", "cancelled", "invalid_track", "read_failed",
  "restore_failed", "route_mismatch", "selection_failed", "selection_unreadable",
  "stale_or_user_changed", "track_unavailable", "translation_unavailable",
  "transport_unavailable", "user_changed", "unread"
]);

type CueReadReason = "request_failed" | "page_changed" | "track_unavailable" | "response_unreadable" | "subtitle_too_large" | "no_cues";

export function youtubeCueReadError(reason: CueReadReason, message = "YouTube subtitle read failed: " + reason): SubtitleParseError {
  const error: SubtitleParseError = new Error(message);
  error.readDiagnostic = { stage: "subtitle", reason };
  return error;
}

interface PendingCueRead {
  requestId: string;
  contextKey: string;
  generation: number;
  videoId: string;
  identity: YouTubeTrackIdentity;
  resolve(response: SubtitleResponse): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  drainTimer: ReturnType<typeof setTimeout> | undefined;
  signal?: AbortSignal;
  abort(): void;
  releaseQueue(): void;
  cancelled: boolean;
  callerSettled: boolean;
}

export interface YouTubeCueContext {
  contextKey: string;
  watchId: string;
  isPlaybackPage: boolean;
}

export interface YouTubeCueReaderDeps {
  post(message: Record<string, unknown>): void;
  origin(): string;
  context(): YouTubeCueContext | null;
  identityFor(trackKey: string): YouTubeTrackIdentity | null;
  /** 当前 route 世代：迟到的回包与取消 acks 都要与它一致。 */
  generation(): number;
}

export interface YouTubeCueReader {
  loadTrack(track: Track, options?: { signal?: AbortSignal }): Promise<SubtitleResponse>;
  /** 消费一条桥消息；返回 true 表示已归属正文读取。 */
  handleMessage(payload: Record<string, unknown> | null): boolean;
  /** route / dispose：取消在途读取；forceDrain 立即释放队列（卸载时不再等回执）。 */
  cancelAll(forceDrain?: boolean): void;
}

export function createYouTubeCueReader(deps: YouTubeCueReaderDeps): YouTubeCueReader {
  const pendingReads = new Map<string, PendingCueRead>();
  let queue: Promise<void> = Promise.resolve();
  let sequence = 0;

  function loadTrack(track: Track, { signal }: { signal?: AbortSignal } = {}): Promise<SubtitleResponse> {
    const previous = queue.catch(() => {});
    const { promise: queueTurn, resolve: releaseQueue } = createDeferred<void>();
    queue = previous.then(() => queueTurn);
    return previous.then(() => read(track, signal, releaseQueue));
  }

  function read(track: Track, signal: AbortSignal | undefined, releaseQueue: () => void): Promise<SubtitleResponse> {
    if (signal?.aborted) {
      releaseQueue();
      return Promise.reject(abortError());
    }
    const context = deps.context();
    const identity = context?.isPlaybackPage ? deps.identityFor(track?.key ?? "") : null;
    if (!context || !identity) {
      releaseQueue();
      return Promise.reject(youtubeCueReadError(context?.isPlaybackPage ? "track_unavailable" : "page_changed", "YouTube subtitle context changed"));
    }
    sequence += 1;
    const requestId = "youtube-cue:" + context.watchId + ":" + sequence;
    const { promise, resolve, reject } = createDeferred<SubtitleResponse>();
    const pending: PendingCueRead = {
      requestId,
      contextKey: context.contextKey,
      generation: deps.generation(),
      videoId: context.watchId,
      identity,
      resolve,
      reject,
      timer: setTimeout(
        () => finish(pending, youtubeCueReadError("request_failed", "YouTube subtitle read timed out"), true), CUE_READ_TIMEOUT_MS
      ),
      drainTimer: undefined,
      signal,
      abort: () => {},
      releaseQueue,
      cancelled: false,
      callerSettled: false
    };
    pending.abort = () => finish(pending, abortError(), true);
    pendingReads.set(requestId, pending);
    signal?.addEventListener?.("abort", pending.abort, { once: true });
    if (signal?.aborted) {
      pending.abort();
      return promise;
    }
    try {
      deps.post({
        source: "bilayer-bridge",
        type: "read-youtube-caption-body",
        requestId,
        videoId: context.watchId,
        identity
      });
    } catch {
      finish(pending, youtubeCueReadError("request_failed", "YouTube subtitle bridge unavailable"), true);
    }
    return promise;
  }

  function handleMessage(payload: Record<string, unknown> | null): boolean {
    if (!payload || typeof payload.requestId !== "string") return false;
    const pending = pendingReads.get(payload.requestId);
    if (!pending) return false;
    const replyIdentity = identityFrom(payload.identity);
    if (pending.cancelled) {
      const status = typeof payload.status === "string" ? payload.status : "";
      const terminal = status === "ok" || CUE_FAILURE_CODES.has(status);
      if (payload.videoId !== pending.videoId || !replyIdentity ||
          !sameIdentity(replyIdentity, pending.identity) || !terminal) return true;
      finish(pending, null, false);
      return true;
    }
    const context = deps.context();
    if (!context || payload.videoId !== pending.videoId || context.watchId !== pending.videoId ||
        context.contextKey !== pending.contextKey || pending.generation !== deps.generation() ||
        !replyIdentity || !sameIdentity(replyIdentity, pending.identity)) return true;
    const status = typeof payload.status === "string" ? payload.status : "";
    if (status !== "ok") {
      const reason = status === "body_too_large" ? "subtitle_too_large"
        : status === "body_unreadable" ? "response_unreadable"
        : status === "track_unavailable" || status === "invalid_track" ? "track_unavailable"
        : status === "route_mismatch" ? "page_changed"
        : "request_failed";
      const code = CUE_FAILURE_CODES.has(status) ? status : "unread";
      finish(pending, youtubeCueReadError(reason, "YouTube subtitle read failed: " + code), false);
      return true;
    }
    const text = typeof payload.text === "string" ? payload.text : "";
    if (text.length > MAX_CUE_BODY_LENGTH || payload.contentType !== "application/json" || !text.length) {
      const reason = text.length > MAX_CUE_BODY_LENGTH ? "subtitle_too_large" : "response_unreadable";
      finish(pending, youtubeCueReadError(reason, "YouTube subtitle body was unreadable"), false);
      return true;
    }
    finish(pending, null, false, { text, contentType: payload.contentType });
    return true;
  }

  /** 取消后仍保持队列占用，直到桥确认原生选择已恢复；forceDrain 由卸载路径使用。 */
  function finish(
    pending: PendingCueRead,
    error: Error | null,
    notifyBridge: boolean,
    response: SubtitleResponse | null = null
  ): void {
    if (pendingReads.get(pending.requestId) !== pending) return;
    clearTimeout(pending.timer);
    if (notifyBridge) {
      if (pending.cancelled) return;
      pending.cancelled = true;
      pending.signal?.removeEventListener?.("abort", pending.abort);
      pending.callerSettled = true;
      pending.reject(error ?? abortError());
      pending.drainTimer = setTimeout(() => finish(pending, null, false), CUE_DRAIN_TIMEOUT_MS);
      try {
        deps.post({
          source: "bilayer-bridge",
          type: "cancel-youtube-caption-body",
          requestId: pending.requestId
        });
      } catch { /* 路由已变或页面已卸载时不再需要取消回执。 */ }
      return;
    }
    pendingReads.delete(pending.requestId);
    clearTimeout(pending.drainTimer);
    pending.signal?.removeEventListener?.("abort", pending.abort);
    if (!pending.callerSettled) {
      pending.callerSettled = true;
      if (error) pending.reject(error);
      else pending.resolve(response ?? {});
    }
    pending.releaseQueue();
  }

  function cancelAll(forceDrain = false): void {
    for (const pending of [...pendingReads.values()]) {
      finish(pending, abortError(), true);
      if (forceDrain) finish(pending, null, false);
    }
  }

  return { loadTrack, handleMessage, cancelAll };
}

export function abortError(): Error {
  try { return new DOMException("The operation was aborted", "AbortError"); }
  catch {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    return error;
  }
}

/** 桥回包的身份与 adapter 内部身份同形；字段不合法时返回 null。 */
export function identityFrom(value: unknown): YouTubeTrackIdentity | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const languageCode = typeof candidate.languageCode === "string" ? candidate.languageCode : "";
  if (!languageCode) return null;
  return {
    languageCode,
    vssId: typeof candidate.vssId === "string" ? candidate.vssId : "",
    kind: typeof candidate.kind === "string" ? candidate.kind : "",
    translationLanguageCode:
      typeof candidate.translationLanguageCode === "string" ? candidate.translationLanguageCode : "",
    name: typeof candidate.name === "string" ? candidate.name : ""
  };
}

function sameIdentity(left: YouTubeTrackIdentity, right: YouTubeTrackIdentity): boolean {
  return left.languageCode === right.languageCode && left.vssId === right.vssId &&
    left.kind === right.kind && left.translationLanguageCode === right.translationLanguageCode &&
    Boolean(right.vssId || !right.name || !left.name || left.name === right.name);
}
