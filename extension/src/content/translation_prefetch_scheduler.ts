/**
 * [INPUT]: 依赖翻译块合同、块限额、分发容量与字幕时间索引。
 * [OUTPUT]: 导出预取状态归约器与翻译块并发调度器（含滞回水位、在途纯原文上文与围栏隔离）。
 * [POS]: content/ 的翻译预取调度核心，驱动播放端按块打开并维护在途译文流。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import {
  FIRST_BLOCK_MAX_ITEMS, MAX_BLOCK_ITEMS, MAX_BLOCK_REQUEST_BYTES, MAX_BLOCK_SOURCE_CHARS,
  TRANSLATION_MAX_IN_FLIGHT, TRANSLATION_PREFETCH_REFILL_MS, TRANSLATION_PREFETCH_WINDOW_MS,
  countSourceCharacters as sourceCharacters,
} from "../translationBlockLimits";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import type { ActiveTranslationBlock, ActiveTranslationBlockStage, LiveTranslationCuePreview } from "../diagnosticsTypes";
import type { Cue, TranslationItem } from "../runtimeTypes";
import { createBlockState, reduceBlockState, sameFence } from "../translationBlockContract";
import { computeCueOccurrenceIndices } from "../translationCacheKey";
import type { BlockContextBeforeItem, BlockIdentity, BlockOpenMessage, BlockPortMessage, BlockReducerEvent, BlockState } from "../translationBlockContract";
import type { DispatchCapacity, Lease } from "./translation_dispatch_capacity";
import type { GlossaryCueHitEvidence } from "../glossary";
import { CueEndIndex, isStableTimeline } from "./subtitleTimelineIndex";

export interface PrefetchCue { id: string; text: string; start: number; end: number; occurrenceIndex?: number; approxStartMs?: number }
/** 原生来源按稳定的数组位置编号。仅窗口内候选需要分配调度 cue。 */
type PrefetchTimeline = readonly PrefetchCue[] | { readonly source: readonly Cue[] };
export interface PrefetchContext {
  contextKey: string;
  identity: BlockIdentity;
  mediaId: string;
  sourceTrackKey: string;
  sourceVersion: string;
  sourceLanguage: string;
  targetLanguage: string;
  replaceCachedCues?: true;
}
interface ListenerSlot<T> { addListener(listener: (event: T) => void): void; removeListener(listener: (event: T) => void): void }
export interface PortLike {
  postMessage(message: BlockPortMessage): void;
  onMessage: ListenerSlot<BlockReducerEvent>;
  onDisconnect: ListenerSlot<void>;
  /** 开块消息未能送达（普通传输失败）：进入有界瞬态失败，不等同于 worker 在途回收。 */
  onTransportFailure?: ListenerSlot<void>;
  disconnect(): void;
}
export interface PrefetchClock {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): number;
  clearTimeout(handle: number): void;
}
export type PrefetchPhase = "Idle" | "Planning" | "Opening" | "InFlight" | "Completing" | "Requeue" | "Cooling" | "RateLimited" | "Blocked" | "Full";
export interface PrefetchState {
  phase: PrefetchPhase;
  generation: number;
  planRevision: number;
  consecutiveFailures: number;
  staleEvents: number;
  retryAt: number | null;
}
export type PrefetchStateEvent =
  | { type: "phase"; phase: PrefetchPhase; retryAt?: number }
  | { type: "context" }
  | { type: "seek" }
  | { type: "stale_event" }
  | { type: "failure" }
  | { type: "success" };
export function reducePrefetchState(state: PrefetchState, event: PrefetchStateEvent): PrefetchState {
  switch (event.type) {
    case "phase": return { ...state, phase: event.phase, retryAt: event.retryAt ?? null };
    case "context": return { ...state, phase: "Idle", generation: state.generation + 1, planRevision: 0, consecutiveFailures: 0, retryAt: null };
    case "seek": return { ...state, phase: "Planning", planRevision: state.planRevision + 1 };
    case "stale_event": return { ...state, staleEvents: state.staleEvents + 1 };
    case "failure": return { ...state, consecutiveFailures: state.consecutiveFailures + 1 };
    case "success": return { ...state, consecutiveFailures: 0 };
  }
}
export type PrefetchPrompt = { classification: "transient" | "rate_limit" | "user_action"; reason: string; retryAt?: number; batchId?: string } | null;
export type ProviderHealthGate = { classification: "rate_limit" | "user_action"; reason: string; retryAt?: number | null; batchId?: string | null } | null;
export interface PrefetchFailure { classification: "transient" | "rate_limit" | "user_action"; reason: string; batchId?: string }
export interface PrefetchDependencies {
  capacity: DispatchCapacity;
  /** 同时在途的翻译块上限；默认 1，生产在容量允许时并行预取。 */
  maxInFlight?: number;
  openPort(): PortLike;
  clock: PrefetchClock;
  getAccepted(identity: BlockIdentity, id: string): string | undefined;
  getContextCount?(): number;
  onAccepted(id: string, text: string, blockId: string, glossaryHits?: GlossaryCueHitEvidence): void;
  onPrompt(prompt: PrefetchPrompt): void;
  /** 冷却或终态失败的 cue：渲染据此留空第二行，不用站点机翻顶替。 */
  onFailed?(ids: readonly string[]): void;
  /** 块打开或终态落地后重画第二行与失败提示。 */
  onUpdate?(): void;
  /** 块打开、终态、撤销或实况首次出现，提醒设置页读取最新快照。 */
  onLiveChange?(): void;
  onStaleEvent?(event: BlockReducerEvent): void;
}
interface Retry { attempt: number; at: number }
interface Flight {
  port: PortLike;
  lease: Lease;
  message: BlockOpenMessage;
  block: BlockState;
  cues: readonly PrefetchCue[];
  startMs: number;
  endMs: number;
  startedAt: number;
  firstLineMs: number | null;
  stage: ActiveTranslationBlockStage;
  pendingPreviewKey: string | null;
  nextPreviewTimer?: number;
  onMessage(event: BlockReducerEvent): void;
  onDisconnect(): void;
  onTransportFailure?(): void;
}
const ENCODER = new TextEncoder();
const HIGH_WATER = TRANSLATION_PREFETCH_WINDOW_MS / 1000;
const LOW_WATER = TRANSLATION_PREFETCH_REFILL_MS / 1000;
const COOLDOWN_MS = 30000;
const LIVE_PREVIEW_LIMIT = 4;
const FIRST_LINE_SAMPLE_LIMIT = 8;
const READY_PREVIEW_HOLD_MS = 720;
const CUE_GAP_BOUNDARY_SECONDS = 1;
const SENTENCE_END = /[.!?。！？…]["'”’」』）)]*$/u;


/** 仅序列化 id/text 投影；固定信封、上下文、id 和分隔符均计入请求字节估算。 */
function fillBlock(message: BlockOpenMessage, candidates: readonly PrefetchCue[], limit: number): TranslationItem[] {
  let bytes = ENCODER.encode(JSON.stringify(message)).byteLength;
  let chars = 0, boundary = 0;
  const items: TranslationItem[] = [];
  for (const cue of candidates) {
    const item: TranslationItem = {
      id: cue.id,
      text: cue.text,
      ...(cue.occurrenceIndex !== undefined ? { occurrenceIndex: cue.occurrenceIndex } : {}),
      ...(cue.approxStartMs !== undefined ? { approxStartMs: cue.approxStartMs } : {}),
    };
    const sizeItem = { id: cue.id, text: cue.text };
    const size = ENCODER.encode(JSON.stringify(sizeItem)).byteLength + ENCODER.encode(JSON.stringify(sizeItem.id)).byteLength + (items.length ? 2 : 0);
    const characters = sourceCharacters(cue.text);
    if (items.length >= limit || bytes + size > MAX_BLOCK_REQUEST_BYTES || (items.length && chars + characters > MAX_BLOCK_SOURCE_CHARS)) break;
    items.push(item); bytes += size; chars += characters;
    const next = candidates[items.length];
    if (SENTENCE_END.test(cue.text) || (next && next.start - cue.end >= CUE_GAP_BOUNDARY_SECONDS)) boundary = items.length;
    if (characters > MAX_BLOCK_SOURCE_CHARS) break;
  }
  return items.length < candidates.length && boundary > 0 ? items.slice(0, boundary) : items;
}

export function createTranslationPrefetchScheduler(deps: PrefetchDependencies) {
  let state: PrefetchState = { phase: "Idle", generation: 0, planRevision: 0, consecutiveFailures: 0, staleEvents: 0, retryAt: null };
  let context: PrefetchContext | null = null;
  let cues: readonly PrefetchCue[] = [];
  let source: readonly Cue[] | null = null;
  let occurrenceIndices: number[] = [];
  let stableSource = false;
  let cueEnds: CueEndIndex | undefined;
  let hydrated: Pick<ReadonlySet<string>, "has"> | undefined;
  let head = 0, blockSequence = 0;
  // 水位包含已占位的请求，与单块流式阶段分开。逐行接受不改变预取范围。
  let windowFull = false;
  let firstBlock = true, localBlocked = false, disposed = false, pumping = false, pumpAgain = false;
  let providerGate: ProviderHealthGate = null;
  let rateUntil = 0;
  let timer: number | undefined;
  const requested = deps.maxInFlight ?? 1;
  const maxInFlight = Number.isFinite(requested) ? Math.min(TRANSLATION_MAX_IN_FLIGHT, Math.max(1, Math.floor(requested))) : 1;
  /** 在途块按块所有权持有；任一时刻活动块数不超过 maxInFlight。 */
  let flights: Flight[] = [];
  /** 已占用字幕 id：并发开块时防止两块覆盖同一条 cue。 */
  const busy = new Set<string>();
  const openings = new Set<BlockOpenMessage>();
  let prompt: PrefetchPrompt = null;
  let lastFailure: PrefetchFailure | null = null;
  /** 诊断按 batchId 关联；块 id 必须跨页面重载唯一，不能再用页内序号冒充。 */
  function nextBlockId(): string {
    const random = globalThis.crypto?.randomUUID?.();
    return random ? `block-${random}` : `block-${Date.now().toString(36)}-${++blockSequence}`;
  }
  const confirmed = new Set<string>();
  const texts = new Map<string, string>();
  const retries = new Map<string, Retry>();
  const preview: LiveTranslationCuePreview[] = [];
  const firstLineSamples: number[] = [];
  let lastObservedCueIndex = -1;
  const change = (event: PrefetchStateEvent): void => { state = reducePrefetchState(state, event); };
  const phase = (next: PrefetchPhase, retryAt?: number): void => {
    if (state.phase !== next || state.retryAt !== (retryAt ?? null)) change({ type: "phase", phase: next, retryAt });
    deps.capacity.setTranslationDemand(!disposed && context !== null
      && (flights.length > 0 || openings.size > 0
        || ["Planning", "Opening", "InFlight", "Completing", "Requeue"].includes(next)));
  };
  const acceptedText = (id: string): string | undefined => texts.get(id) ?? deps.getAccepted(context!.identity, id);
  const isAccepted = (id: string): boolean => confirmed.has(id) || acceptedText(id) !== undefined;
  const activePhase = (): PrefetchPhase | null => (flights.length > 0 ? "InFlight" : openings.size > 0 ? "Opening" : null);
  const hasMissingInWindow = (blockCues: readonly PrefetchCue[]): boolean =>
    blockCues.some((cue) => cue.end > head && cue.start < head + HIGH_WATER && !isAccepted(cue.id));

  function notify(next: PrefetchPrompt): void {
    if (prompt?.classification === next?.classification && prompt?.reason === next?.reason
      && prompt?.retryAt === next?.retryAt && prompt?.batchId === next?.batchId) return;
    prompt = next;
    deps.onPrompt(next);
  }
  function clearTimer(): void {
    if (timer !== undefined) deps.clock.clearTimeout(timer);
    timer = undefined;
  }
  function wakeAt(at: number): void {
    clearTimer();
    timer = deps.clock.setTimeout(() => { timer = undefined; pump(); }, Math.max(0, at - deps.clock.now()));
  }
  function previewKey(cue: PrefetchCue): string {
    return `${context!.contextKey}:${state.generation}:${cue.id}`;
  }
  function showCue(cue: PrefetchCue, translatedText: string | null, status: LiveTranslationCuePreview["status"]): string {
    const key = previewKey(cue);
    const existing = preview.findIndex((item) => item.key === key);
    if (existing >= 0) preview.splice(existing, 1);
    preview.unshift({ key, timeMs: Math.round(cue.start * 1000), sourceText: cue.text, translatedText, status });
    if (preview.length > LIVE_PREVIEW_LIMIT) preview.pop();
    return key;
  }
  function showPendingCue(owner: Flight): void {
    owner.nextPreviewTimer = undefined;
    const id = owner.block.missingIds[0];
    const cue = owner.cues.find((cue) => cue.id === id);
    if (cue) owner.pendingPreviewKey = showCue(cue, null, owner.stage === "repairing" ? "repairing" : "translating");
  }
  function releaseFlight(old: Flight, cancelReason?: string): void {
    if (windowFull && !cancelReason && old.block.missingIds.length && hasMissingInWindow(old.cues)) windowFull = false;
    flights = flights.filter((flight) => flight !== old);
    if (old.nextPreviewTimer !== undefined) deps.clock.clearTimeout(old.nextPreviewTimer);
    const pending = preview.findIndex((cue) => cue.key === old.pendingPreviewKey && cue.translatedText === null);
    if (pending >= 0) preview.splice(pending, 1);
    for (const id of old.message.expectedIds) busy.delete(id);
    old.port.onMessage.removeListener(old.onMessage);
    old.port.onDisconnect.removeListener(old.onDisconnect);
    if (old.onTransportFailure) old.port.onTransportFailure?.removeListener(old.onTransportFailure);
    // 先摘监听并作废所有权，disconnect 同步发事件也不能重开旧块。
    try {
      if (cancelReason) old.port.postMessage({ ...old.block.fence, type: "block.cancel", reason: cancelReason });
    } finally {
      try { old.port.disconnect(); } finally { old.lease.release(); }
    }
  }
  function releaseOpenings(): void {
    for (const message of openings) for (const id of message.expectedIds) busy.delete(id);
    openings.clear();
  }
  function release(cancelReason?: string): void {
    releaseOpenings();
    for (const old of [...flights]) releaseFlight(old, cancelReason);
  }
  function stale(event: BlockReducerEvent): void {
    change({ type: "stale_event" });
    deps.onStaleEvent?.(event);
  }
  function retryMissing(block: BlockState): void {
    const now = deps.clock.now();
    for (const id of block.missingIds) {
      if (isAccepted(id)) continue;
      const previous = retries.get(id);
      retries.set(id, { attempt: (previous?.attempt ?? 0) + 1, at: previous ? Infinity : now + COOLDOWN_MS });
    }
  }
  function reportFailed(block: BlockState): void {
    const ids = block.missingIds.filter((id) => !isAccepted(id));
    if (ids.length) deps.onFailed?.(ids);
  }
  function fail(block: BlockState, classification: "transient" | "rate_limit" | "user_action", reason: string, retryAt?: number): void {
    const batchId = block.fence.blockId;
    lastFailure = { classification, reason, batchId };
    phase("Requeue");
    if (classification === "transient") {
      retryMissing(block);
      reportFailed(block);
      change({ type: "failure" });
      if (state.consecutiveFailures >= 3) notify({ classification, reason, batchId });
    } else if (classification === "rate_limit") {
      rateUntil = Math.max(deps.clock.now() + 1, retryAt ?? deps.clock.now() + COOLDOWN_MS);
      providerGate = { classification: "rate_limit", reason, retryAt: rateUntil, batchId: batchId ?? null };
      notify({ classification, reason, retryAt: rateUntil, batchId });
    } else {
      providerGate = { classification: "user_action", reason, batchId: batchId ?? null };
      reportFailed(block);
      notify({ classification, reason, batchId });
    }
  }
  function notifyFlightChange(): void {
    deps.onUpdate?.();
    deps.onLiveChange?.();
  }
  function receive(owner: Flight, event: BlockReducerEvent): void {
    if (disposed) return;
    if (!flights.includes(owner)) { stale(event); return; }
    if (event.type === "block.activity") {
      if (!sameFence(owner.block.fence, event)) { stale(event); return; }
      if (owner.stage !== "repairing" && (event.stage === "repair_prepare" || event.stage === "repair_dispatch")) {
        owner.stage = "repairing";
        if (owner.nextPreviewTimer === undefined) showPendingCue(owner);
      }
      return;
    }
    const before = owner.block;
    const reduced = reduceBlockState(before, event);
    if (reduced.effect === "stale_event") { stale(event); return; }
    owner.block = reduced.state;
    if (event.type === "block.accepted") {
      if (before === owner.block) return;
      const now = deps.clock.now();
      if (owner.firstLineMs === null) {
        owner.firstLineMs = Math.max(0, now - owner.startedAt);
        firstLineSamples.push(owner.firstLineMs);
        if (firstLineSamples.length > FIRST_LINE_SAMPLE_LIMIT) firstLineSamples.shift();
      }
      if (owner.stage === "waiting_first") owner.stage = "streaming";
      if (!confirmed.has(event.id)) {
        const text = acceptedText(event.id) ?? event.text;
        texts.set(event.id, text);
        confirmed.add(event.id);
        retries.delete(event.id);
        const cue = owner.cues.find((cue) => cue.id === event.id)!;
        const key = showCue(cue, text, "ready");
        if (owner.pendingPreviewKey === key) owner.pendingPreviewKey = null;
        // 和原型一样留出显影时间，再把下一条候选句推到焦点。
        if (owner.nextPreviewTimer !== undefined) deps.clock.clearTimeout(owner.nextPreviewTimer);
        owner.nextPreviewTimer = owner.block.missingIds.length
          ? deps.clock.setTimeout(() => showPendingCue(owner), READY_PREVIEW_HOLD_MS) : undefined;
        deps.onAccepted(event.id, text, event.blockId, acceptedText(event.id) === undefined ? event.glossaryHits : undefined);
      }
      phase("InFlight");
      return;
    }
    for (const id of owner.block.acceptedIds) {
      if (!confirmed.has(id)) {
        const text = acceptedText(id);
        if (text !== undefined) {
          texts.set(id, text);
          deps.onAccepted(id, text, event.blockId);
        }
      }
      confirmed.add(id);
    }
    phase(event.type === "block.completed" ? "Completing" : "Requeue");
    releaseFlight(owner);
    if (event.type === "block.failed") {
      // 认证、额度与速率限制属于提供方级状态，其他在途块也不应继续消耗请求。
      if (event.classification !== "transient") {
        windowFull = false;
        release("provider_blocked");
      }
      fail(owner.block, event.classification, event.reason, event.retryAt);
    } else if (event.type === "block.completed") {
      if (owner.block.missingIds.length === 0) {
        change({ type: "success" });
        providerGate = null;
        rateUntil = 0;
        lastFailure = null;
        notify(null);
      } else fail(owner.block, "transient", "missing_lines");
    }
    // interrupted 与断连直接重建缺口；流失败才消耗瞬态重试预算。
    notifyFlightChange();
    pump();
  }
  function setTimeline(timeline: PrefetchTimeline): void {
    source = "source" in timeline ? timeline.source : null;
    cues = "source" in timeline ? [] : timeline;
    occurrenceIndices = source
      ? computeCueOccurrenceIndices(source.map((cue) => cue.text))
      : computeCueOccurrenceIndices(cues.map((cue) => cue.text));
    stableSource = source !== null && isStableTimeline(source);
    cueEnds = undefined;
  }
  function cueAt(index: number): PrefetchCue | undefined {
    if (!source) {
      const cue = cues[index];
      return cue && {
        ...cue,
        occurrenceIndex: cue.occurrenceIndex ?? occurrenceIndices[index] ?? 0,
        approxStartMs: cue.approxStartMs ?? Math.max(0, Math.round(cue.start * 1000)),
      };
    }
    const cue = source[index];
    return cue && {
      id: String(index),
      text: cue.text,
      start: cue.startMs / 1000,
      end: cue.endMs / 1000,
      occurrenceIndex: occurrenceIndices[index] ?? 0,
      approxStartMs: Math.max(0, Math.round(cue.startMs)),
    };
  }
  function beforeContext(index: number): BlockContextBeforeItem[] {
    const limit = deps.getContextCount?.() ?? DEFAULT_SETTINGS.aiContextCount;
    const pairs: BlockContextBeforeItem[] = [];
    for (let i = index - 1; i >= 0 && pairs.length < limit; i--) {
      const cue = cueAt(i);
      if (!cue || !cue.text.trim()) continue;
      const translation = acceptedText(cue.id);
      pairs.unshift(
        translation !== undefined && translation.trim()
          ? { source: cue.text, translation }
          : { source: cue.text },
      );
    }
    return pairs;
  }
  async function open(index: number, candidates: PrefetchCue[]): Promise<void> {
    const current = context!;
    const message: BlockOpenMessage = {
      type: "block.open", contextKey: current.contextKey, generation: state.generation, planRevision: state.planRevision,
      blockId: nextBlockId(), identity: current.identity,
      mediaId: current.mediaId, sourceTrackKey: current.sourceTrackKey, sourceVersion: current.sourceVersion,
      sourceLanguage: current.sourceLanguage, targetLanguage: current.targetLanguage,
      ...(current.replaceCachedCues ? { replaceCachedCues: true as const } : {}),
      items: [], expectedIds: [], contextBefore: beforeContext(index),
    };
    const items = fillBlock(message, candidates, firstBlock ? FIRST_BLOCK_MAX_ITEMS : MAX_BLOCK_ITEMS);
    if (!items.length) {
      windowFull = false;
      localBlocked = true;
      phase("Blocked");
      notify({ classification: "user_action", reason: "request_too_large" });
      return;
    }
    candidates.length = items.length;
    message.items = items;
    message.expectedIds = items.map(({ id }) => id);
    const firstIndex = Number(candidates[0]!.id), lastIndex = Number(candidates.at(-1)!.id);
    const startMs = Math.round(candidates[0]!.start * 1000), endMs = Math.round(candidates.at(-1)!.end * 1000);
    if (Number.isSafeInteger(firstIndex) && Number.isSafeInteger(lastIndex) && firstIndex >= 0 && lastIndex >= firstIndex) {
      message.subtitleRange = { firstIndex, lastIndex, startMs, endMs };
    }
    for (const id of message.expectedIds) busy.add(id);
    const block = createBlockState(message, message.expectedIds);
    phase("Opening");
    openings.add(message);
    // 首个块的上限只给第一条实际开出的块，后续并发块使用完整上限。
    firstBlock = false;
    const isCurrent = (): boolean => !disposed && openings.has(message);
    const lease = await deps.capacity.acquire("translation", isCurrent);
    if (!lease) {
      if (isCurrent()) {
        openings.delete(message);
        for (const id of message.expectedIds) busy.delete(id);
        windowFull = false;
        phase(activePhase() ?? "Idle");
      }
      return;
    }
    if (!isCurrent()) {
      lease.release();
      return;
    }
    openings.delete(message);
    let owner: Flight | null = null;
    try {
      const port = deps.openPort();
      const created: Flight = { port, lease, message, block, cues: candidates, startMs, endMs,
        startedAt: deps.clock.now(), firstLineMs: null, stage: "waiting_first", pendingPreviewKey: null,
        onMessage: (event) => receive(created, event),
        onDisconnect: () => receive(created, { ...created.block.fence, type: "block.interrupted", reason: "port_disconnected", acceptedIds: created.block.acceptedIds, unacceptedIds: created.block.missingIds }),
      };
      owner = created;
      if (port.onTransportFailure) {
        created.onTransportFailure = () => {
          if (disposed || !flights.includes(created)) return;
          releaseFlight(created);
          fail(created.block, "transient", "transport_failed");
          notifyFlightChange();
          pump();
        };
        port.onTransportFailure.addListener(created.onTransportFailure);
      }
      flights.push(created);
      port.onMessage.addListener(created.onMessage);
      port.onDisconnect.addListener(created.onDisconnect);
      showPendingCue(created);
      port.postMessage(message);
      if (flights.includes(created)) { phase("InFlight"); notifyFlightChange(); }
    } catch {
      if (owner && flights.includes(owner)) releaseFlight(owner);
      else {
        lease.release();
        for (const id of message.expectedIds) busy.delete(id);
      }
      if (hasMissingInWindow(candidates)) windowFull = false;
      fail(block, "transient", "port_open_failed");
      notifyFlightChange();
      pump();
    }
  }
  function firstGap(cueCount: number): number {
    const timeline = source;
    if (!timeline) {
      for (let index = 0; index < cueCount; index++) {
        const cue = cues[index]!;
        if (cue.end > head && !isAccepted(cue.id) && !busy.has(cue.id)) return index;
      }
      return -1;
    }
    if (!stableSource) {
      for (let index = 0; index < cueCount; index++) {
        if (!(timeline[index]!.endMs / 1000 > head)) continue;
        const id = String(index);
        if (!isAccepted(id) && !busy.has(id)) return index;
      }
      return -1;
    }
    cueEnds ??= new CueEndIndex(cueCount, (i) => {
      if (hydrated?.has(source ? String(i) : cues[i]!.id)) return -Infinity;
      return source ? source[i]!.endMs / 1000 : cues[i]!.end;
    });
    let index = cueEnds.first(0, cueCount, head);
    while (index >= 0) {
      const id = source ? String(index) : cues[index]!.id;
      if (!isAccepted(id) && !busy.has(id)) return index;
      index = cueEnds.first(index + 1, cueCount, head);
    }
    return -1;
  }
  function syncHighWater(cueCount: number): void {
    const gap = firstGap(cueCount);
    const gapCue = gap >= 0 ? cueAt(gap) : undefined;
    if (!gapCue || gapCue.start >= head + HIGH_WATER) windowFull = true;
  }
  const isBlocked = (): boolean => localBlocked || providerGate?.classification === "user_action";
  function plan(): void {
    const cueCount = (source ?? cues).length;
    if (!context || !cueCount) { windowFull = false; phase("Idle"); return; }
    if (isBlocked()) { phase("Blocked"); return; }
    const now = deps.clock.now();
    if (rateUntil > now) { phase("RateLimited", rateUntil); wakeAt(rateUntil); return; }
    rateUntil = 0;
    if (flights.length + openings.size >= maxInFlight) return;
    // 容量与水位都允许时继续开块；busy 已含刚开出的块，循环不会重叠同一 cue。
    while (flights.length + openings.size < maxInFlight) {
      const gap = firstGap(cueCount);
      const gapCue = gap >= 0 ? cueAt(gap) : undefined;
      if (!gapCue || gapCue.start >= head + HIGH_WATER) {
        windowFull = true;
        phase(activePhase() ?? "Full");
        return;
      }
      if (windowFull && gapCue.start > head + LOW_WATER) {
        phase(activePhase() ?? "Full");
        return;
      }
      windowFull = false;
      phase("Planning");
      let nextWake = Infinity, first = -1;
      const candidates: PrefetchCue[] = [];
      const lookaheadLimit = (firstBlock ? FIRST_BLOCK_MAX_ITEMS : MAX_BLOCK_ITEMS) + 1;
      for (let i = gap; i < cueCount; i++) {
        const cue = i === gap ? gapCue : cueAt(i)!;
        if (cue.start >= head + HIGH_WATER) break;
        const retry = retries.get(cue.id);
        const idle = !isAccepted(cue.id) && !busy.has(cue.id);
        const ready = idle && (!retry || retry.at <= now);
        if (!ready) {
          if (retry && idle) nextWake = Math.min(nextWake, retry.at);
          if (candidates.length) break;
          continue;
        }
        if (first < 0) first = i;
        candidates.push(cue);
        // fillBlock 最多消费一个块。额外一条保留断句判断与截断标记。
        if (candidates.length === lookaheadLimit) break;
      }
      if (!candidates.length) {
        if (Number.isFinite(nextWake)) { phase(activePhase() ?? "Cooling", nextWake); wakeAt(nextWake); }
        else phase(activePhase() ?? "Idle");
        return;
      }
      void open(first, candidates);
      // open 在首个 await 前已登记 opening 与 busy；没有登记则说明同步失败，退出循环。
      if (isBlocked() || openings.size + flights.length <= 0) return;
    }
    // 最后一个槽刚被占用时也要记录水位，后续帧在释放槽位前无需重查。
    syncHighWater(cueCount);
  }
  function staysFull(): boolean {
    return state.phase === "Full" && timer === undefined && flights.length === 0 && openings.size === 0 &&
      cueEnds !== undefined && !cueEnds.hasEndAfter(head);
  }

  function pump(): void {
    if (disposed) return;
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    try {
      do { pumpAgain = false; clearTimer(); plan(); } while (pumpAgain && !disposed);
    } finally { pumping = false; }
  }
  return {
    /** 每次调用表示配置快照更新；新身份必须同时提供时间线，避免用旧片字幕派发。 */
    updateContext(next: PrefetchContext, timeline: PrefetchTimeline = [], accepted?: Pick<ReadonlySet<string>, "has">) {
      if (disposed) return;
      clearTimer();
      const hadLiveState = flights.length > 0 || preview.length > 0 || firstLineSamples.length > 0;
      release("context_changed");
      preview.length = firstLineSamples.length = 0;
      lastObservedCueIndex = -1;
      change({ type: "context" });
      context = { ...next, identity: { ...next.identity } };
      setTimeline(timeline);
      // 播放端为每次 hydration 交付独立快照。动态接受与在途状态仍在候选序号上检查。
      hydrated = accepted;
      confirmed.clear(); texts.clear(); retries.clear();
      firstBlock = true; windowFull = false; localBlocked = false; providerGate = null; rateUntil = 0;
      lastFailure = null;
      notify(null);
      pump();
      if (hadLiveState) deps.onLiveChange?.();
    },
    setProviderGate(nextGate: ProviderHealthGate) {
      if (disposed) return;
      if (nextGate === null) {
        const hadProviderFailure = providerGate !== null || lastFailure?.classification === "user_action" || lastFailure?.classification === "rate_limit";
        if (!hadProviderFailure) return;
        providerGate = null;
        rateUntil = 0;
        if (lastFailure?.classification === "user_action" || lastFailure?.classification === "rate_limit") {
          lastFailure = null;
          notify(null);
        }
        clearTimer();
        windowFull = false;
        notifyFlightChange();
        pump();
        return;
      }
      const sameGate = providerGate !== null
        && providerGate.classification === nextGate.classification
        && providerGate.reason === nextGate.reason
        && (providerGate.retryAt ?? null) === (nextGate.retryAt ?? null)
        && (providerGate.batchId ?? null) === (nextGate.batchId ?? null);
      if (sameGate) return;
      providerGate = { ...nextGate };
      windowFull = false;
      release("provider_blocked");
      const batchId = nextGate.batchId ?? undefined;
      lastFailure = { classification: nextGate.classification, reason: nextGate.reason, ...(batchId ? { batchId } : {}) };
      if (nextGate.classification === "rate_limit") {
        rateUntil = Math.max(deps.clock.now() + 1, nextGate.retryAt ?? deps.clock.now() + COOLDOWN_MS);
        notify({ classification: "rate_limit", reason: nextGate.reason, retryAt: rateUntil, ...(batchId ? { batchId } : {}) });
      } else {
        rateUntil = 0;
        notify({ classification: "user_action", reason: nextGate.reason, ...(batchId ? { batchId } : {}) });
      }
      notifyFlightChange();
      pump();
    },
    updateTimeline(timeline: readonly PrefetchCue[]) {
      if (disposed) return;
      // 时间线修订也必须作废旧计划；调用方追加前先保留已接受正文投影。
      const hadLiveState = flights.length > 0 || preview.length > 0;
      release("timeline_changed");
      windowFull = false;
      preview.length = 0;
      lastObservedCueIndex = -1;
      change({ type: "seek" });
      setTimeline(timeline);
      pump();
      if (hadLiveState) deps.onLiveChange?.();
    },
    updatePlaybackHead(seconds: number) {
      if (disposed) return;
      head = seconds;
      if (staysFull()) deps.capacity.setTranslationDemand(false);
      else pump();
    },
    seek(seconds: number) {
      if (disposed) return;
      head = seconds;
      if (staysFull()) {
        // 无在途、定时器及可搜索 cue 时，seek 仍推进围栏，但保持 Full。
        state = { ...state, planRevision: state.planRevision + 1 };
        deps.capacity.setTranslationDemand(false);
        return;
      }
      clearTimer();
      const hadFlights = flights.length > 0;
      release("seek");
      windowFull = false;
      change({ type: "seek" });
      pump();
      if (hadFlights) deps.onLiveChange?.();
    },
    observeCachedCue(index: number): void {
      if (disposed || !context || index === lastObservedCueIndex) return;
      lastObservedCueIndex = -1;
      const cue = cueAt(index);
      if (!cue || confirmed.has(cue.id)) return;
      const text = deps.getAccepted(context.identity, cue.id);
      if (text === undefined) return;
      lastObservedCueIndex = index;
      const firstPreview = preview.length === 0;
      showCue(cue, text, "cached");
      if (firstPreview) deps.onLiveChange?.();
    },
    livePreview(): readonly LiveTranslationCuePreview[] { return preview.slice(); },
    activeBlocks(): readonly ActiveTranslationBlock[] {
      return flights.map((flight) => ({
        blockId: flight.message.blockId,
        startMs: flight.startMs,
        endMs: flight.endMs,
        expected: flight.block.expectedIds.length,
        accepted: flight.block.acceptedIds.length,
        stage: flight.stage,
        startedAt: flight.startedAt,
        firstLineMs: flight.firstLineMs,
      })).sort((left, right) => left.startMs - right.startMs);
    },
    avgFirstLineMs(): number | null {
      return firstLineSamples.length ? Math.round(firstLineSamples.reduce((sum, ms) => sum + ms, 0) / firstLineSamples.length) : null;
    },
    getState(): Readonly<PrefetchState> { return { ...state }; },
    /** 最近一次块级失败：连续三次瞬态才升级为用户提示，状态快照仍要看到每一次失败。 */
    lastFailure(): PrefetchFailure | null { return lastFailure; },
    /** 当前在途块仍未接受的 id：只有这些 cue 可以显示站点机翻占位。 */
    pendingIds(): readonly string[] { return flights.flatMap((flight) => flight.block.missingIds); },
    isPending(id: string): boolean { return flights.some((flight) => flight.block.missingIds.includes(id)); },
    /** Active worker-owned blocks; openings waiting for capacity are not yet in flight. */
    inFlightCount(): number { return flights.length; },
    /** Earliest finite cooldown deadline among unresolved cue retries, including while another block runs. */
    nextRetryAt(): number | null {
      if (rateUntil > deps.clock.now()) return rateUntil;
      let earliest = Infinity;
      for (const retry of retries.values()) if (Number.isFinite(retry.at)) earliest = Math.min(earliest, retry.at);
      return Number.isFinite(earliest) ? earliest : null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      windowFull = false;
      clearTimer();
      release("disposed");
      setTimeline([]);
      context = null;
      hydrated = undefined;
      preview.length = firstLineSamples.length = 0;
      confirmed.clear(); texts.clear(); retries.clear();
      phase("Idle");
    },
  };
}
