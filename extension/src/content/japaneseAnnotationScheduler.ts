// [INPUT]: 依赖字幕行、共享翻译容量与异步调度接口。
// [OUTPUT]: 导出 createJapaneseAnnotationScheduler 和 classifyAnnotationFailure。
// [POS]: 播放页日语注音任务、重试和失效判定。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type {
  AnnotationReadingSpan,
  Cue,
  JapaneseAnnotationDispatchRequest,
  JapaneseAnnotationDispatchResponse,
  JapaneseAnnotationPrepareItem,
  JapaneseAnnotationPrepareItemResult,
  JapaneseAnnotationPrepareRequest,
  JapaneseAnnotationPrepareResponse,
  JapaneseAnnotationRowInput,
  JapaneseAnnotationScheduler,
  JapaneseAnnotationSchedulerOptions,
  JapaneseAnnotationStatus,
  JapaneseAnnotationUpdate,
} from "./types";
import type { Lease } from "./translation_dispatch_capacity";
import { createDeferred } from "./deferred";

interface RowState {
  key: string;
  body: string;
  bodyVersion: string;
  contextBefore: string[];
  contextAfter: string[];
  cacheKey: string;
  priority: boolean;
  keys: string[];
}

interface AnnotationResult {
  cacheKey: string;
  body: string;
  spans: AnnotationReadingSpan[];
  /** 真实派生该结果的诊断 batchId；本地缓存或未派发时缺失。 */
  batchId?: string;
  /** 该 batch 请求 payload 中的实际 item id；用于后台成员复核。 */
  cueId?: string;
}

interface AnnotationTask {
  nonce: string | null;
  expiresAt?: number;
  request: JapaneseAnnotationPrepareRequest;
  rows: RowState[];
  renewed: boolean;
  lease?: Lease;
  stopWaiting?: () => void;
}

/** 计时器句柄：window.setTimeout 返回 number，Node 类型声明下的全局返回 NodeJS.Timeout。 */
type TimerHandle = number | NodeJS.Timeout;

/** 失败分类与重试预算：瞬态（网络 / 容量 / 超时 / 429）冷却后自动重试一次；永久失败保持会话内栅栏。 */
const RETRY_COOLDOWN_MS = 30_000;
const MAX_TRANSIENT_RETRIES = 1;

type AnnotationFailureKind = "transient" | "permanent";
type AnnotationFailure = { kind: AnnotationFailureKind; reason: string; at: number; attempts: number };

/** 把上游 errorCode 归一到稳定 reason；未知代码按格式失败处理，宁可停注音也不空耗请求。 */
function classifyAnnotationFailure(errorCode: string | undefined, requestCount?: number): Pick<AnnotationFailure, "kind" | "reason"> {
  switch (errorCode) {
    case "rate_limit": return { kind: "transient", reason: "http_429" };
    case "unavailable": return { kind: "transient", reason: "provider_unavailable" };
    case "busy":
    case "storage_unavailable":
    case "prepare_failed": return { kind: "transient", reason: "prepare_failed" };
    case "prepare_timeout":
    case "prepare_expired":
    case "capacity_unavailable":
    case "dispatch_timeout":
    case "dispatch_failed": return { kind: "transient", reason: errorCode };
    case "context_changed": return { kind: "permanent", reason: "cancelled" };
    // 未发生付费请求的配置拒绝是死 nonce（worker 重建 / 到期清理），不是配置错误：
    // 复用 BIL-002 的短期重试预算重新 prepare，避免一次重建把该正文永久判死。
    case "model_not_found":
    case "configuration": return requestCount === 0
      ? { kind: "transient", reason: "nonce_rejected" }
      : { kind: "permanent", reason: "provider_or_permission" };
    case "auth":
    case "quota":
    case "permission_denied": return { kind: "permanent", reason: "provider_or_permission" };
    default: return { kind: "permanent", reason: "format_error" };
  }
}

function retryEligible(failure: AnnotationFailure | undefined): boolean {
  if (!failure) return true;
  return failure.kind === "transient" && failure.attempts <= MAX_TRANSIENT_RETRIES
    && Date.now() - failure.at >= RETRY_COOLDOWN_MS;
}

function createJapaneseAnnotationScheduler({
  prepare,
  dispatch,
  cancel,
  capacity,
  onUpdate,
}: JapaneseAnnotationSchedulerOptions): JapaneseAnnotationScheduler {
  const MAX_SESSION_ROWS = 400;
  const MAX_SESSION_CODE_UNITS = 160000;
  const MAX_BATCH_ROWS = 20;
  const MIN_PREFETCH_BATCH_ROWS = 4;
  const PREPARE_TIMEOUT_MS = 10_000;
  // 后台 HTTP 上限 20 秒，预留后台准备及浏览器消息回传时间。
  const DISPATCH_REPLY_TIMEOUT_MS = 30_000;
  const MESSAGE_TIMEOUT = Symbol("annotation message timeout");
  const MESSAGE_CANCELLED = Symbol("annotation message cancelled");
  let generation = 0, identity = "", enabled = false, contextKey = "", contextCount = 0;
  const DEFAULT_ANNOTATION_SEMANTICS = "ja-candidate-selection-v1";
  let dictionaryFingerprint = "", annotationSemantics = DEFAULT_ANNOTATION_SEMANTICS;
  let currentRows = new Map<string, RowState>(), results = new Map<string, AnnotationResult>(),
    pending = new Map<string, string>(), failed = new Map<string, AnnotationFailure>();
  const activeTasks = new Set<AnnotationTask>();
  let session = new Map<string, AnnotationResult>(), sessionCodeUnits = 0, running = false, queued = false;
  let retryTimer: TimerHandle | null = null;
  const notify = (): void => onUpdate?.();

  function update(source: JapaneseAnnotationUpdate = {}): void {
    const nextEnabled = source.enabled === true && source.visible !== false;
    const nextIdentity = typeof source.identity === "string" ? source.identity : "";
    const nextContextKey = typeof source.contextKey === "string" ? source.contextKey : "";
    const nextContextCount = typeof source.contextCount === "number" && Number.isInteger(source.contextCount)
      ? Math.max(0, Math.min(4, source.contextCount)) : 0;
    const sessionChanged = identity !== nextIdentity || contextKey !== nextContextKey || contextCount !== nextContextCount
      || enabled !== nextEnabled;
    if (sessionChanged) {
      generation += 1;
      cancelPending();
      results = new Map(); pending = new Map();
      identity = nextIdentity; contextKey = nextContextKey; contextCount = nextContextCount; enabled = nextEnabled;
    }
    if (!enabled && !sessionChanged && Array.isArray(source.rows) && source.rows.length === 0 &&
      currentRows.size === 0 && results.size === 0 && pending.size === 0 && activeTasks.size === 0) {
      generation += 1;
      return;
    }
    const rows = normalizeRows(source.rows);
    for (const row of rows.values()) row.cacheKey = sessionCacheKey(row);
    currentRows = rows;
    for (const [key, value] of [...results]) if (rows.get(key)?.cacheKey !== value.cacheKey) results.delete(key);
    for (const [key, cacheKey] of [...pending]) if (rows.get(key)?.cacheKey !== cacheKey) pending.delete(key);
    // 窗口前移时保留仍覆盖同身份 cue 的 nonce；整批都已离开窗口时撤销，避免回包污染或空发请求。
    for (const task of [...activeTasks]) {
      if (!task.rows.some(rowIsCurrent)) cancelTask(task);
    }
    if (!enabled || !identity || !contextKey || rows.size === 0) {
      if (!sessionChanged) generation += 1;
      cancelPending(); pending.clear();
      return;
    }
    for (const [key, row] of rows) {
      const cached = session.get(row.cacheKey);
      if (cached) results.set(key, cached);
    }
    pump();
  }

  function clear({ clearSession = true }: { clearSession?: boolean } = {}): void {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    generation += 1; cancelPending(); currentRows.clear(); results.clear(); pending.clear(); failed.clear();
    identity = ""; contextKey = ""; enabled = false; dictionaryFingerprint = "";
    annotationSemantics = DEFAULT_ANNOTATION_SEMANTICS;
    if (clearSession) { session.clear(); sessionCodeUnits = 0; }
    notify();
  }

  function decorate<T extends Cue>(
    cues: readonly T[] | null | undefined,
    roleKey?: string | ((cue: T, index: number) => string | undefined),
  ): Array<T & { annotations?: AnnotationReadingSpan[] }> {
    if (!Array.isArray(cues)) return [];
    return cues.map((cue, index) => {
      const key = typeof roleKey === "function" ? roleKey(cue, index) : `${roleKey ?? ""}:${index}`;
      // 回调可以拒绝给出键（例如该行不在注音范围内），此时保留原 cue。
      if (key === undefined) return cue;
      const annotation = results.get(key);
      const row = currentRows.get(key);
      if (!annotation || !row || !annotation.spans.length) return cue;
      return annotation.cacheKey === row.cacheKey && annotation.body === cue.text && row.body === cue.text
        ? { ...cue, annotations: annotation.spans } : cue;
    });
  }

  function status(): JapaneseAnnotationStatus {
    return { enabled, count: results.size, pending: pending.size, failed: failed.size, sessionEntries: session.size };
  }

  function requestFor(key: string): { task: "annotation"; batchId: string; cueId: string } | null {
    const result = results.get(key);
    return result?.batchId && result.cueId
      ? { task: "annotation", batchId: result.batchId, cueId: result.cueId } : null;
  }

  function pump(): void {
    if (running) { queued = true; return; }
    void drain();
  }

  async function drain(): Promise<void> {
    running = true;
    try { await prepareMissing(); } catch { /* 本轮异常以 failed fence 收敛，下一次内容身份变化才重新评估。 */ }
    running = false;
    if (queued) { queued = false; pump(); }
  }

  async function prepareMissing(): Promise<void> {
    if (!enabled || !identity || !contextKey) return;
    const runGeneration = generation;
    // 首次知道词典版本之前已失败的行，不能因另一行带回版本而重新请求。
    const checkUnversionedFailure = failed.size > 0
      && (dictionaryFingerprint !== "" || annotationSemantics !== DEFAULT_ANNOTATION_SEMANTICS);
    const wanted = [...currentRows.entries()].filter(([key, row]) => {
      const result = results.get(key), failure = failed.get(row.cacheKey);
      // 失败派发写入的空选择只为保留诊断引用；瞬态冷却到期后该行仍算待补，否则唯一一次重试会被吞掉。
      const retryDue = result?.cacheKey === row.cacheKey && result.spans.length === 0
        && failure?.kind === "transient" && retryEligible(failure);
      return (result?.cacheKey !== row.cacheKey || retryDue)
        && pending.get(key) !== row.cacheKey && retryEligible(failure)
        && (!checkUnversionedFailure || retryEligible(failed.get(sessionCacheKey(row, "", DEFAULT_ANNOTATION_SEMANTICS))));
    });
    if (!wanted.length) return;
    // 同一屏上正文与逐 cue 上下文完全相同才合并，重复表面但语境不同仍保留独立身份。
    const unique = new Map<string, RowState>();
    for (const [key, row] of wanted) {
      const prior = unique.get(row.cacheKey);
      if (prior) { prior.keys.push(key); prior.priority ||= row.priority; }
      else unique.set(row.cacheKey, { ...row, keys: [key] });
    }
    const entries = [...unique.values()];
    // 活跃行立即补充；滑动前瞻尾部则等到攒够一小批再请求，避免每进入一条字幕就单独发一次。
    if (entries.length < MIN_PREFETCH_BATCH_ROWS && !entries.some((row) => row.priority)) return;
    for (const entry of entries) for (const key of entry.keys) pending.set(key, entry.cacheKey);
    notify();
    for (let offset = 0; offset < entries.length; offset += MAX_BATCH_ROWS) {
      if (runGeneration !== generation || !enabled) return;
      const batch = entries.slice(offset, offset + MAX_BATCH_ROWS).filter(rowIsCurrent);
      if (!batch.length) continue;
      const request: JapaneseAnnotationPrepareRequest = {
        type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey, contextCount,
        contextBefore: [], contextAfter: [],
        items: batch.map((row, index): JapaneseAnnotationPrepareItem => ({ id: `a${offset + index}`, bodyVersion: row.bodyVersion,
          body: row.body, contextBefore: row.contextBefore, contextAfter: row.contextAfter }))
      };
      const initial: AnnotationTask = { nonce: null, request, rows: batch, renewed: false };
      activeTasks.add(initial);
      let tasks: AnnotationTask[];
      try { tasks = await prepareTasks(initial, batch, request, false); }
      finally { activeTasks.delete(initial); }
      await dispatchPrepared(tasks, runGeneration);
      if (runGeneration !== generation || !enabled) return;
      for (const row of batch) {
        for (const key of row.keys) if (currentRows.get(key)?.cacheKey === row.cacheKey && results.get(key)?.cacheKey !== row.cacheKey) clearPending(key, row.cacheKey);
      }
    }
    notify();
  }

  function waitForReply<T>(
    task: AnnotationTask, timeoutMs: number, send: () => T | undefined | Promise<T | undefined>,
    onLateReply?: (response: T | undefined) => void,
  ): Promise<T | undefined | typeof MESSAGE_TIMEOUT | typeof MESSAGE_CANCELLED> {
    type Outcome = T | undefined | typeof MESSAGE_TIMEOUT | typeof MESSAGE_CANCELLED;
    const { promise, resolve } = createDeferred<Outcome>();
    const stop = () => finish(MESSAGE_CANCELLED);
    task.stopWaiting = stop;
    const timer = setTimeout(() => finish(MESSAGE_TIMEOUT), timeoutMs);

    function finish(outcome: Outcome): boolean {
      if (task.stopWaiting !== stop) return false;
      task.stopWaiting = undefined;
      clearTimeout(timer);
      resolve(outcome);
      return true;
    }

    try {
      void Promise.resolve(send()).then((response) => {
        if (!finish(response)) onLateReply?.(response);
      }, () => finish(undefined));
    } catch {
      finish(undefined);
    }
    return promise;
  }

  async function prepareTasks(task: AnnotationTask, rows: RowState[], request: JapaneseAnnotationPrepareRequest,
    renewed: boolean): Promise<AnnotationTask[]> {
    const reply = await waitForReply(task, PREPARE_TIMEOUT_MS, () => prepare?.(request),
      (late) => cancelPrepared(late, request.contextKey));
    if (reply === MESSAGE_CANCELLED) return [];
    // 回包已结算时窗口也可能换出整批，再在本次 await 恢复前换回。
    if (!activeTasks.has(task)) {
      if (reply !== MESSAGE_TIMEOUT) cancelPrepared(reply, request.contextKey);
      return [];
    }
    if (reply === MESSAGE_TIMEOUT) {
      settleBatch(rows.filter(rowIsCurrent), { kind: "transient", reason: "prepare_timeout" });
      return [];
    }
    return acceptPrepared(rows, request, reply, renewed);
  }

  function acceptPrepared(batch: RowState[], request: JapaneseAnnotationPrepareRequest,
    prepared: JapaneseAnnotationPrepareResponse | undefined, renewed: boolean): AnnotationTask[] {
    if (!prepared?.ok || !Array.isArray(prepared.items) || !Array.isArray(prepared.dispatches)) {
      settleBatch(batch.filter(rowIsCurrent), classifyAnnotationFailure(prepared?.errorCode ?? "prepare_failed"));
      return [];
    }
    if (typeof prepared.dictionaryFingerprint === "string" && prepared.dictionaryFingerprint) dictionaryFingerprint = prepared.dictionaryFingerprint;
    if (typeof prepared.annotationSemantics === "string" && prepared.annotationSemantics) annotationSemantics = prepared.annotationSemantics;
    for (const row of batch) {
      const oldCacheKey = row.cacheKey;
      row.cacheKey = sessionCacheKey(row);
      for (const key of row.keys) {
        const current = currentRows.get(key);
        if (current && sameRowContent(current, row)) {
          current.cacheKey = sessionCacheKey(current);
          if (pending.get(key) === oldCacheKey) pending.set(key, current.cacheKey);
        }
      }
    }
    applyResults(batch, request.items, prepared.items);
    const tasks: AnnotationTask[] = [];
    for (const plan of prepared.dispatches) {
      const rows: RowState[] = [], items: JapaneseAnnotationPrepareItem[] = [];
      for (const [index, item] of request.items.entries()) {
        if (!plan.cueIds?.includes(item.id)) continue;
        rows.push(batch[index]!);
        items.push(item);
      }
      if (!rows.length) { cancelNonce(plan.nonce, request.contextKey); continue; }
      const task: AnnotationTask = { nonce: plan.nonce, expiresAt: plan.expiresAt, request: { ...request, items }, rows, renewed };
      activeTasks.add(task);
      tasks.push(task);
    }
    return tasks;
  }

  async function dispatchPrepared(tasks: AnnotationTask[], runGeneration: number): Promise<void> {
    const isCurrent = (task: AnnotationTask) => runGeneration === generation && enabled
      && activeTasks.has(task) && task.rows.some(rowIsCurrent);
    for (let index = 0; index < tasks.length; index++) {
      const queuedTask = tasks[index]!;
      if (!isCurrent(queuedTask)) { cancelTask(queuedTask); continue; }
      let lease: Lease | null;
      try { lease = await capacity.acquire("annotation", () => isCurrent(queuedTask)); } catch { lease = null; }
      if (!lease) {
        if (isCurrent(queuedTask)) settleBatch(queuedTask.rows.filter(rowIsCurrent), { kind: "transient", reason: "capacity_unavailable" });
        cancelTask(queuedTask);
        continue;
      }
      let task = queuedTask;
      try {
        if (!isCurrent(task)) { cancelTask(task); continue; }
        task.lease = lease;
        if (hasExpired(task) && !task.renewed) {
          const [first, ...rest] = await renewTask(task, () => isCurrent(queuedTask));
          if (!first) continue;
          activeTasks.delete(queuedTask);
          tasks.splice(index + 1, 0, ...rest);
          task = first;
          task.lease = lease;
        }
        if (!isCurrent(task)) { cancelTask(task); continue; }
        if (hasExpired(task)) {
          settleBatch(task.rows.filter(rowIsCurrent), { kind: "transient", reason: "prepare_expired" });
          cancelTask(task);
          continue;
        }
        // 仅在派发前续期；后台仍负责实际发起 HTTP 前的最终期限校验。
        await dispatchTask(task, () => isCurrent(task));
      } finally {
        activeTasks.delete(task);
        lease.release();
      }
    }
  }

  function hasExpired(task: AnnotationTask): boolean {
    return task.expiresAt !== undefined && Date.now() >= task.expiresAt;
  }

  async function renewTask(task: AnnotationTask, isCurrent: () => boolean): Promise<AnnotationTask[]> {
    const rows: RowState[] = [], items: JapaneseAnnotationPrepareItem[] = [];
    for (const [index, row] of task.rows.entries()) {
      if (!rowIsCurrent(row)) continue;
      rows.push(row);
      items.push(task.request.items[index]!);
    }
    const request = { ...task.request, items };
    const expiredNonce = task.nonce;
    task.nonce = null;
    if (expiredNonce) cancelNonce(expiredNonce, request.contextKey);
    if (!isCurrent()) return [];
    return prepareTasks(task, rows, request, true);
  }

  async function dispatchTask(task: AnnotationTask, isCurrent: () => boolean): Promise<void> {
    const { nonce, request, rows } = task;
    if (!nonce) return;
    const dispatched: JapaneseAnnotationDispatchRequest = { type: "BILAYER_DISPATCH_JA_ANNOTATION", nonce, contextKey: request.contextKey };
    const reply = await waitForReply(task, DISPATCH_REPLY_TIMEOUT_MS, () => dispatch?.(dispatched));
    if (reply === MESSAGE_CANCELLED || !isCurrent()) return;
    const timedOut = reply === MESSAGE_TIMEOUT;
    const response = timedOut ? undefined : reply;
    // 整批失败按错误码分级；成功回包里的单条缺口只归该行，不拖累同批其余行。
    const batchFailure = response?.ok === true && Array.isArray(response.items)
      ? null : classifyAnnotationFailure(timedOut ? "dispatch_timeout" : response ? response.errorCode : "dispatch_failed",
        timedOut ? undefined : response?.requestCount);
    const batchId = typeof response?.batchId === "string" && response.batchId ? response.batchId : undefined;
    for (const item of response?.items ?? []) {
      const index = request.items.findIndex((entry) => entry.id === item?.id);
      const row = rows[index];
      if (!row || item.bodyVersion !== row.bodyVersion || !Array.isArray(item.selections)) continue;
      const spans = validateSelections(row.body, item.selections);
      const value: AnnotationResult = { cacheKey: row.cacheKey, body: row.body, spans,
        ...(batchId ? { batchId } : {}), ...(batchId && typeof item.id === "string" && item.id ? { cueId: item.id } : {}) };
      for (const key of row.keys) {
        if (currentRows.get(key)?.cacheKey !== row.cacheKey) continue;
        results.set(key, value); clearPending(key, row.cacheKey); remember(row.cacheKey, value);
      }
      if (spans.length) { failed.delete(row.cacheKey); continue; }
      if (batchFailure) rememberFailure(row.cacheKey, batchFailure.kind, batchFailure.reason);
      else rememberFailure(row.cacheKey, "permanent", item.reason ?? "format_error");
    }
    for (const row of rows) {
      if (row.keys.some((key) => currentRows.get(key)?.cacheKey === row.cacheKey && results.get(key)?.cacheKey === row.cacheKey)) continue;
      for (const key of row.keys) clearPending(key, row.cacheKey);
      if (!rowIsCurrent(row)) continue;
      if (batchFailure) rememberFailure(row.cacheKey, batchFailure.kind, batchFailure.reason);
      else rememberFailure(row.cacheKey, "permanent", "format_error");
    }
    if (timedOut) cancelTask(task);
  }

  function applyResults(batch: readonly RowState[], inputs: readonly JapaneseAnnotationPrepareItem[], outputs: readonly JapaneseAnnotationPrepareItemResult[]): void {
    const byId = new Map(inputs.map((item, index) => [item.id, batch[index]!]));
    for (const item of outputs) {
      const row = byId.get(item?.id ?? "");
      if (!row || item.bodyVersion !== row.bodyVersion || !Array.isArray(item.selections)) continue;
      if (item.status === "pending") continue;
      const spans = validateSelections(row.body, item.selections);
      const value: AnnotationResult = { cacheKey: row.cacheKey, body: row.body, spans };
      for (const key of row.keys) {
        if (currentRows.get(key)?.cacheKey !== row.cacheKey) continue;
        results.set(key, value); clearPending(key, row.cacheKey); remember(row.cacheKey, value);
      }
      if (spans.length) failed.delete(row.cacheKey);
      else if (item.status === "abstain") rememberFailure(row.cacheKey, "permanent", item.reason ?? "model_abstained");
    }
  }

  function settleBatch(batch: readonly RowState[], failure: Pick<AnnotationFailure, "kind" | "reason">): void {
    for (const row of batch) {
      rememberFailure(row.cacheKey, failure.kind, failure.reason);
      for (const key of row.keys) clearPending(key, row.cacheKey);
    }
  }

  function remember(key: string, value: AnnotationResult): void {
    const prior = session.get(key);
    if (prior) {
      sessionCodeUnits -= prior.body.length + JSON.stringify(prior.spans).length;
      session.delete(key);
    }
    const size = value.body.length + JSON.stringify(value.spans).length;
    session.set(key, { cacheKey: key, body: value.body, spans: value.spans.map((span) => ({ ...span })),
      ...(value.batchId ? { batchId: value.batchId } : {}), ...(value.cueId ? { cueId: value.cueId } : {}) });
    sessionCodeUnits += size;
    while (session.size > MAX_SESSION_ROWS || sessionCodeUnits > MAX_SESSION_CODE_UNITS) {
      const first = session.keys().next().value;
      if (first === undefined) break;
      const removed = session.get(first);
      if (!removed) { session.delete(first); continue; }
      sessionCodeUnits -= removed.body.length + JSON.stringify(removed.spans).length;
      session.delete(first);
    }
  }

  function rememberFailure(key: string, kind: AnnotationFailureKind, reason: string): void {
    const prior = failed.get(key);
    const attempts = prior && prior.kind === kind && prior.reason === reason ? prior.attempts + 1 : 1;
    failed.delete(key);
    failed.set(key, { kind, reason, at: Date.now(), attempts });
    while (failed.size > MAX_SESSION_ROWS) {
      const first = failed.keys().next().value;
      if (first === undefined) break;
      failed.delete(first);
    }
    if (kind === "transient" && !retryTimer) {
      retryTimer = setTimeout(() => { retryTimer = null; pump(); }, RETRY_COOLDOWN_MS);
    }
  }

  function cancelPending(): void {
    for (const task of activeTasks) cancelTask(task);
    pending.clear();
  }

  function rowIsCurrent(row: RowState): boolean {
    return row.keys.some((key) => currentRows.get(key)?.cacheKey === row.cacheKey);
  }

  function cancelPrepared(prepared: JapaneseAnnotationPrepareResponse | undefined, requestContext: string): void {
    for (const plan of prepared?.dispatches ?? []) cancelNonce(plan.nonce, requestContext);
  }

  function cancelNonce(nonce: string, requestContext: string): void {
    void cancel?.({ type: "BILAYER_CANCEL_JA_ANNOTATION", nonce, contextKey: requestContext });
  }

  function cancelTask(task: AnnotationTask): void {
    if (!activeTasks.delete(task)) return;
    task.stopWaiting?.();
    task.lease?.release();
    if (task.nonce) cancelNonce(task.nonce, task.request.contextKey);
    for (const row of task.rows) for (const key of row.keys) clearPending(key, row.cacheKey);
  }

  function clearPending(key: string, cacheKey: string): void {
    if (pending.get(key) === cacheKey) pending.delete(key);
  }

  function sameRowContent(left: RowState, right: RowState): boolean {
    return left.body === right.body && JSON.stringify(left.contextBefore) === JSON.stringify(right.contextBefore)
      && JSON.stringify(left.contextAfter) === JSON.stringify(right.contextAfter);
  }

  // 缓存键绑定当前身份、语境与词典/语义版本；正文与逐 cue 上下文相同时才共用同一份注音。
  function sessionCacheKey(row: { body: string; contextBefore: string[]; contextAfter: string[] },
    fingerprint = dictionaryFingerprint, semantics = annotationSemantics): string {
    return JSON.stringify([identity, contextKey, fingerprint, semantics, row.body, row.contextBefore, row.contextAfter]);
  }

  function normalizeRows(input: unknown): Map<string, RowState> {
    const rows = new Map<string, RowState>();
    if (!Array.isArray(input)) return rows;
    let codeUnits = 0;
    for (const value of input) {
      if (!value || typeof value !== "object") continue;
      const row: JapaneseAnnotationRowInput = value;
      if (typeof row.key !== "string" || typeof row.body !== "string" || !row.body.trim()) continue;
      const body = row.body;
      const before = normalizeContext(row.contextBefore), after = normalizeContext(row.contextAfter);
      const rowCodeUnits = body.length + before.join("").length + after.join("").length;
      if (rows.size >= MAX_SESSION_ROWS || codeUnits + rowCodeUnits > MAX_SESSION_CODE_UNITS) break;
      const bodyVersion = typeof row.bodyVersion === "string" && row.bodyVersion ? row.bodyVersion : hashBody(body);
      const cacheKey = sessionCacheKey({ body, contextBefore: before, contextAfter: after });
      rows.set(row.key, { key: row.key, body, bodyVersion, contextBefore: before, contextAfter: after,
        cacheKey, priority: row.active !== false, keys: [] });
      codeUnits += rowCodeUnits;
    }
    return rows;
  }

  return { update, clear, decorate, requestFor, status };
}

function hashBody(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return `body-${(hash >>> 0).toString(16)}`;
}

function normalizeContext(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").slice(-4) : [];
}

function isBoundary(text: string, index: number): boolean {
  return !(index > 0 && index < text.length && /[\uD800-\uDBFF]/.test(text[index - 1]!) && /[\uDC00-\uDFFF]/.test(text[index]!));
}

function validateSelections(body: string, selections: readonly unknown[]): AnnotationReadingSpan[] {
  const spans: AnnotationReadingSpan[] = [];
  for (const value of selections) {
    if (!value || typeof value !== "object") continue;
    const span: Record<string, unknown> = { ...value };
    if (typeof span.start !== "number" || typeof span.end !== "number" || typeof span.surface !== "string" || typeof span.reading !== "string") continue;
    spans.push({ start: span.start, end: span.end, surface: span.surface, reading: span.reading });
  }
  if (spans.some((span) => !Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0 || span.end > body.length
      || span.start >= span.end || !isBoundary(body, span.start) || !isBoundary(body, span.end)
      || body.slice(span.start, span.end) !== span.surface || !/^[\u3041-\u3096\u309d\u309eー]+$/.test(span.reading))) return [];
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  if (spans.some((span, index) => index > 0 && span.start < spans[index - 1]!.end)) return [];
  return spans;
}

export { classifyAnnotationFailure, createJapaneseAnnotationScheduler };
