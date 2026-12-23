
import type { NativeSelectionEvent, NativeSelectionSnapshot } from "../runtimeTypes";
import type { Disposer, NativeSelection, NativeSelectionResult } from "./siteAdapter";
import type { YouTubeTrackIdentity } from "./youtubeTracks";
import { createDeferred } from "./deferred";

const READ_TIMEOUT_MS = 2600;
// 必须大于选择桥 CUE_WAIT_TIMEOUT_MS(12000) + WRITE_TIMEOUT_MS(1800) + POLL_MS(50)。
const SELECT_TIMEOUT_MS = 15000;
const BASELINE_RETRY_MS = 2500;
const MAX_BASELINE_READS = 8;

export const QUERY_SELECTION_TYPE = "query-youtube-caption-selection";
export const SELECTION_REPLY_TYPE = "youtube-caption-selection";
export const SET_TRACK_TYPE = "set-youtube-caption-track";
export const CANCEL_SET_TYPE = "cancel-youtube-caption-set";
export const SET_REPLY_TYPE = "youtube-caption-set";
export const SELECTION_CHANGED_TYPE = "youtube-caption-selection-changed";

export interface YouTubeSelectionDeps {
  post(message: Record<string, unknown>, origin: string): void;
  origin(): string;
  context(): { contextKey: string; watchId: string } | null;
  recommendedKeyFor(index: unknown): string | null;
  trackKeyFor(identity: YouTubeTrackIdentity | null): string | null;
  identityFor(trackKey: string): YouTubeTrackIdentity | null;
  nextRequestId(): string;
}

export interface YouTubeNativeSelection extends NativeSelection {
  /** 消费一条桥消息；返回 true 表示已归属本模块。 */
  handleMessage(type: string, payload: Record<string, unknown>): boolean;
  /** 轨道报告后补读尚未知的开播基线，并通知现有订阅者。 */
  refreshBaseline(): void;
  /** route / dispose：作废在途请求并清空缓存快照。 */
  clear(): void;
}

interface PendingRead {
  contextKey: string;
  resolve(snapshot: NativeSelectionSnapshot): void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingSelect {
  contextKey: string;
  resolve(result: NativeSelectionResult): void;
  timer: ReturnType<typeof setTimeout>;
  signal: AbortSignal;
  onAbort(): void;
}

export function createYouTubeNativeSelection(deps: YouTubeSelectionDeps): YouTubeNativeSelection {
  const reads = new Map<string, PendingRead>();
  const writes = new Map<string, PendingSelect>();
  const listeners = new Set<(event: NativeSelectionEvent) => void>();
  let revisions = new Map<string, number>();
  let cached: { contextKey: string; snapshot: NativeSelectionSnapshot } | null = null;
  let baselineTimer: ReturnType<typeof setTimeout> | undefined;
  let baselineReads = 0;
  let baselineGeneration = 0;
  let baselineReading = false;

  function nextRevision(contextKey: string): number {
    const next = (revisions.get(contextKey) ?? 0) + 1;
    revisions.set(contextKey, next);
    return next;
  }

  function snapshotFrom(payload: Record<string, unknown>, contextKey: string): NativeSelectionSnapshot {
    const identity = selectionIdentity(payload.identity);
    const trackKey = identity ? deps.trackKeyFor(identity) : null;
    const base = {
      contextKey,
      revision: nextRevision(contextKey),
      audioLanguage: typeof payload.audioLanguage === "string" && payload.audioLanguage ? payload.audioLanguage : null,
      recommendedTrackKey: deps.recommendedKeyFor(payload.recommendedCaptionIndex),
      siteLanguage: typeof payload.siteLanguage === "string" ? payload.siteLanguage : ""
    };
    if (payload.state === "selected" && trackKey) return { ...base, state: "selected", trackKey };
    if (payload.state === "off") return { ...base, state: "off", trackKey: null };
    return { ...base, state: "unknown", trackKey: null };
  }

  function read(): Promise<NativeSelectionSnapshot> {
    const context = deps.context();
    if (!context) return Promise.resolve(unknownSnapshot(""));
    const requestId = deps.nextRequestId();
    const { promise, resolve } = createDeferred<NativeSelectionSnapshot>();
    const timer = setTimeout(() => finishRead(requestId, unknownSnapshot(context.contextKey)), READ_TIMEOUT_MS);
    reads.set(requestId, { contextKey: context.contextKey, resolve, timer });
    try {
      deps.post({ source: "bilayer-bridge", type: QUERY_SELECTION_TYPE, requestId }, deps.origin());
    } catch {
      finishRead(requestId, unknownSnapshot(context.contextKey));
    }
    return promise;
  }

  function finishRead(requestId: string, snapshot: NativeSelectionSnapshot): void {
    const pending = reads.get(requestId);
    if (!pending) return;
    reads.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(snapshot);
  }

  function select(trackKey: string, options: { signal: AbortSignal }): Promise<NativeSelectionResult> {
    const context = deps.context();
    if (!context) return Promise.resolve({ ok: false, reason: "unavailable" });
    const identity = deps.identityFor(trackKey);
    if (!identity) return Promise.resolve({ ok: false, reason: "track_unavailable" });
    if (options.signal.aborted) return Promise.resolve({ ok: false, reason: "aborted" });

    const requestId = deps.nextRequestId();
    const { promise, resolve } = createDeferred<NativeSelectionResult>();
    // 中止不只是隔离侧放弃：必须通知页面桥作废这条排队请求，避免它稍后仍写原生轨。
    const onAbort = (): void => {
      cancelQueuedWrite(requestId);
      finishWrite(requestId, { ok: false, reason: "aborted" });
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      cancelQueuedWrite(requestId);
      finishWrite(requestId, { ok: false, reason: "unavailable" });
    }, SELECT_TIMEOUT_MS);
    writes.set(requestId, { contextKey: context.contextKey, resolve, timer, signal: options.signal, onAbort });
    try {
      deps.post({
        source: "bilayer-bridge", type: SET_TRACK_TYPE, requestId, videoId: context.watchId, identity
      }, deps.origin());
    } catch {
      finishWrite(requestId, { ok: false, reason: "unavailable" });
    }
    return promise;
  }

  function cancelQueuedWrite(requestId: string): void {
    try {
      deps.post({
        source: "bilayer-bridge", type: CANCEL_SET_TYPE, requestId
      }, deps.origin());
    } catch { /* 页面已卸载时无需再撤单。 */ }
  }

  /** 写回结束（回包、超时、中止）统一走这里，保证监听与计时器只清理一次。 */
  function finishWrite(requestId: string, result: NativeSelectionResult): void {
    const pending = writes.get(requestId);
    if (!pending) return;
    writes.delete(requestId);
    clearTimeout(pending.timer);
    pending.signal.removeEventListener("abort", pending.onAbort);
    pending.resolve(result);
  }

  /**
   * 初订阅交付当前已知快照：已有缓存直接给出，否则发起一次有界读取。
   * cause=extension 表示这是基线而非用户动作，状态机不会据此判定“用户手动选择”。
   */
  function observe(listener: (event: NativeSelectionEvent) => void): Disposer {
    listeners.add(listener);
    if (cached && cached.snapshot.state !== "unknown") {
      listener({ snapshot: cached.snapshot, cause: "extension" });
      return () => { listeners.delete(listener); };
    }
    void read().then((snapshot) => {
      if (!listeners.has(listener) || snapshot.state === "unknown" || cached?.snapshot !== snapshot) return;
      listener({ snapshot, cause: "extension" });
    });
    return () => { listeners.delete(listener); };
  }

  function refreshBaseline(): void {
    if (cached && cached.snapshot.state !== "unknown") return;
    if (baselineReading || baselineReads === MAX_BASELINE_READS) return;
    clearTimeout(baselineTimer);
    baselineReading = true;
    baselineReads += 1;
    const generation = baselineGeneration;
    void read().then((snapshot) => {
      if (generation !== baselineGeneration) return;
      baselineReading = false;
      if (snapshot.state === "unknown") {
        baselineTimer = setTimeout(refreshBaseline, BASELINE_RETRY_MS);
        return;
      }
      if (cached?.snapshot !== snapshot) return;
      for (const listener of listeners) listener({ snapshot, cause: "extension" });
    });
  }

  function handleMessage(type: string, payload: Record<string, unknown>): boolean {
    if (type === SELECTION_REPLY_TYPE) {
      const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
      const pending = reads.get(requestId);
      const context = deps.context();
      if (!pending || !context || pending.contextKey !== context.contextKey ||
          payload.videoId !== context.watchId) {
        finishRead(requestId, unknownSnapshot(context?.contextKey ?? ""));
        return true;
      }
      const snapshot = snapshotFrom(payload, context.contextKey);
      cached = { contextKey: context.contextKey, snapshot };
      finishRead(requestId, snapshot);
      return true;
    }
    if (type === SET_REPLY_TYPE) {
      const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
      const pending = writes.get(requestId);
      if (!pending) return true;
      const context = deps.context();
      if (!context || pending.contextKey !== context.contextKey || payload.videoId !== context.watchId) {
        finishWrite(requestId, { ok: false, reason: "context_changed" });
        return true;
      }
      finishWrite(requestId, selectResult(payload.status));
      return true;
    }
    if (type !== SELECTION_CHANGED_TYPE) return false;
    const context = deps.context();
    if (!context || payload.videoId !== context.watchId) return true;
    const snapshot = snapshotFrom(payload, context.contextKey);
    cached = { contextKey: context.contextKey, snapshot };
    const cause = payload.cause === "extension" ? "extension" : "external";
    for (const listener of listeners) listener({ snapshot, cause });
    return true;
  }

  function clear(): void {
    clearTimeout(baselineTimer);
    baselineGeneration += 1;
    baselineReads = 0;
    baselineReading = false;
    for (const requestId of [...reads.keys()]) {
      const pending = reads.get(requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pending.resolve(unknownSnapshot(pending.contextKey));
      }
      reads.delete(requestId);
    }
    for (const requestId of [...writes.keys()]) {
      // 换片 / 卸载同样撤回页面排队中的写回，再走统一的清理路径。
      cancelQueuedWrite(requestId);
      finishWrite(requestId, { ok: false, reason: "context_changed" });
    }
    revisions = new Map();
    cached = null;
  }

  return { read, select, observe, refreshBaseline, handleMessage, clear };
}

function selectResult(status: unknown): NativeSelectionResult {
  if (status === "ok") return { ok: true };
  if (status === "user_changed" || status === "stale_or_user_changed") return { ok: false, reason: "superseded" };
  if (status === "route_mismatch" || status === "cancelled") return { ok: false, reason: "context_changed" };
  if (status === "invalid_track" || status === "track_unavailable" || status === "translation_unavailable") {
    return { ok: false, reason: "track_unavailable" };
  }
  if (status === "selection_unreadable" || status === "selection_failed") {
    return { ok: false, reason: "confirmation_failed" };
  }
  return { ok: false, reason: "unavailable" };
}

function unknownSnapshot(contextKey: string): NativeSelectionSnapshot {
  return {
    contextKey, revision: -1, state: "unknown", trackKey: null,
    audioLanguage: null, recommendedTrackKey: null, siteLanguage: ""
  };
}

/** 桥回包身份与 adapter 内部身份同形；字段不合法时返回 null。 */
export function selectionIdentity(value: unknown): YouTubeTrackIdentity | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const identity: YouTubeTrackIdentity = {
    languageCode: typeof candidate.languageCode === "string" ? candidate.languageCode : "",
    vssId: typeof candidate.vssId === "string" ? candidate.vssId : "",
    kind: typeof candidate.kind === "string" ? candidate.kind : "",
    translationLanguageCode: typeof candidate.translationLanguageCode === "string"
      ? candidate.translationLanguageCode : "",
    name: typeof candidate.name === "string" ? candidate.name : ""
  };
  return /^[\w-]{2,32}$/.test(identity.languageCode) ? identity : null;
}
