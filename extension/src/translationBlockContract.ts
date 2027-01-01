/**
 * [INPUT]: 依赖运行时翻译项、缓存身份与术语软检查类型。
 * [OUTPUT]: 提供翻译块消息、上下文条目合同、非阻断句详情、围栏与状态归约器。
 * [POS]: 播放调度器与后台执行器共享的块合同。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { TranslationCacheIdentity, TranslationItem } from "./runtimeTypes";
import type { GlossaryMismatch } from "./diagnosticsTypes";
import type { GlossaryCueHitEvidence } from "./glossary";

/** 三端共用的单块消息载体；执行器与调度器仍消费同一份块合同。 */
export const TRANSLATION_BLOCK_MESSAGE = "BILAYER_TRANSLATION_BLOCK";
export const TRANSLATION_BLOCK_EVENT = "BILAYER_TRANSLATION_BLOCK_EVENT";

/**
 * content 判定 worker 已回收的静默上限：后台最迟要等「prepare 10s + 首行硬上限 30s」才会发终态，
 * 再加 5 秒余量，保证 block.failed/block.completed 先于本看门狗到达。
 * 后台上界在 background/translation_block_executor 的 BLOCK_TIMEOUTS（prepareMs=10000、firstLineHardMs=30000）；
 * 根层不能反向 import background，因此改任一侧都必须同时改这里。
 */
export const TRANSLATION_BLOCK_WATCHDOG_MS = 45000;

export interface BlockFence {
  contextKey: string;
  generation: number;
  planRevision: number;
  blockId: string;
}

export function sameFence(left: BlockFence, right: BlockFence): boolean {
  return left.contextKey === right.contextKey && left.generation === right.generation
    && left.planRevision === right.planRevision && left.blockId === right.blockId;
}

export type BlockIdentity = TranslationCacheIdentity;

/** 块前上文条目：已译好时带原文与译文，在途或未译时仅带原文。 */
export interface BlockContextBeforeItem {
  source: string;
  translation?: string;
}

interface BlockMessageBase extends BlockFence {
  type: string;
}

export interface BlockOpenMessage extends BlockMessageBase {
  type: "block.open";
  identity: BlockIdentity;
  /** 播放身份自报：mediaId 由后台按 sender 核验，sourceTrackKey 与 sourceVersion 由 content 声明并由后台校验格式。 */
  mediaId: string;
  sourceTrackKey: string;
  sourceVersion: string;
  /** 用户主动重译时，成功的 cue 可替换同一完整缓存身份的旧译文。 */
  replaceCachedCues?: true;
  items: readonly TranslationItem[];
  expectedIds: readonly string[];
  /** 上下文传有效原文及已译好时的译文；后台在使用前投影这两个字段。 */
  contextBefore: readonly BlockContextBeforeItem[];
  /** Planned source cue bounds; omitted when cue ids do not represent contiguous timeline indices. */
  subtitleRange?: { firstIndex: number; lastIndex: number; startMs: number; endMs: number };
  sourceLanguage: string;
  /** 当前有效 AI 译文目标语言（effectiveAiTarget 或本片目标覆盖）。 */
  targetLanguage: string;
}

export interface BlockCancelMessage extends BlockMessageBase {
  type: "block.cancel";
  reason: string;
}

export interface BlockAcceptedMessage extends BlockMessageBase {
  type: "block.accepted";
  id: string;
  text: string;
  acceptedAt: number;
  /** Content-only hit evidence; absent for cached/unchecked cues, never a diagnostic field. */
  glossaryHits?: GlossaryCueHitEvidence;
  /** 软检查不改变接受状态，不触发修复或自动重译。 */
  glossaryMismatches?: readonly GlossaryMismatch[];
}

export interface BlockCompletedMessage extends BlockMessageBase {
  type: "block.completed";
  acceptedIds: readonly string[];
  missingIds: readonly string[];
  timing: Readonly<Record<string, number>>;
}

export type BlockFailureClassification = "transient" | "rate_limit" | "user_action";

export interface BlockFailedMessage extends BlockMessageBase {
  type: "block.failed";
  classification: BlockFailureClassification;
  reason: string;
  missingIds: readonly string[];
  retryAt?: number;
}

export interface BlockInterruptedMessage extends BlockMessageBase {
  type: "block.interrupted";
  reason: string;
  acceptedIds: readonly string[];
  unacceptedIds: readonly string[];
}

/** 非终态心跳：后台在修复准备与实际派发时发出，content 据此按阶段续期看门狗。 */
export interface BlockActivityMessage extends BlockMessageBase {
  type: "block.activity";
  stage: string;
}

export type BlockPortMessage =
  | BlockOpenMessage
  | BlockCancelMessage
  | BlockAcceptedMessage
  | BlockCompletedMessage
  | BlockFailedMessage
  | BlockInterruptedMessage
  | BlockActivityMessage;

export type BlockReducerEvent = BlockAcceptedMessage | BlockCompletedMessage | BlockFailedMessage | BlockInterruptedMessage | BlockActivityMessage;

export interface BlockAbandonMessage { type: "block.abandon"; blockId: string }
export interface BlockMessageEnvelope {
  type: typeof TRANSLATION_BLOCK_MESSAGE;
  message: BlockOpenMessage | BlockCancelMessage | BlockAbandonMessage;
}
export interface BlockEventEnvelope {
  type: typeof TRANSLATION_BLOCK_EVENT;
  message: BlockReducerEvent;
}
export type BlockStatus = "in_flight" | "complete" | "partial" | "failed" | "interrupted";

export interface BlockFailureState {
  classification: BlockFailureClassification;
  reason: string;
  retryAt?: number;
}

export interface BlockState {
  fence: BlockFence;
  expectedIds: readonly string[];
  acceptedIds: readonly string[];
  missingIds: readonly string[];
  status: BlockStatus;
  failure?: BlockFailureState;
}

export type BlockReducerEffect = "applied" | "stale_event";

export interface BlockReducerResult {
  state: BlockState;
  effect: BlockReducerEffect;
}

export function createBlockState(fence: BlockFence, expectedIds: readonly string[]): BlockState {
  const expected = [...expectedIds];
  return {
    fence: { ...fence },
    expectedIds: expected,
    acceptedIds: [],
    missingIds: expected,
    status: "in_flight",
  };
}

export function reduceBlockState(state: BlockState, event: BlockReducerEvent): BlockReducerResult {
  // 心跳只续期消费者看门狗，不改变块状态。
  if (event.type === "block.activity") return { state, effect: "applied" };
  if (!sameFence(state.fence, event)) return { state, effect: "stale_event" };
  if (event.type === "block.accepted") return applyAccepted(state, event.id);
  if (event.type === "block.completed") {
    const next = mergeAccepted(state, event.acceptedIds);
    return { state: { ...next, status: next.missingIds.length === 0 ? "complete" : "partial" }, effect: "applied" };
  }
  if (event.type === "block.failed") {
    return {
      state: {
        ...state,
        status: "failed",
        failure: { classification: event.classification, reason: event.reason, ...(event.retryAt === undefined ? {} : { retryAt: event.retryAt }) },
      },
      effect: "applied",
    };
  }
  const next = mergeAccepted(state, event.acceptedIds);
  return {
    state: {
      ...next,
      missingIds: missingFrom(state.expectedIds, next.acceptedIds),
      status: "interrupted",
      failure: undefined,
    },
    effect: "applied",
  };
}

function applyAccepted(state: BlockState, id: string): BlockReducerResult {
  if (!state.expectedIds.includes(id) || state.acceptedIds.includes(id)) return { state, effect: "applied" };
  const acceptedIds = [...state.acceptedIds, id];
  return {
    state: { ...state, acceptedIds, missingIds: missingFrom(state.expectedIds, acceptedIds) },
    effect: "applied",
  };
}

function mergeAccepted(state: BlockState, ids: readonly string[]): BlockState {
  const acceptedIds = [...state.acceptedIds];
  for (const id of ids) {
    if (state.expectedIds.includes(id) && !acceptedIds.includes(id)) acceptedIds.push(id);
  }
  return { ...state, acceptedIds, missingIds: missingFrom(state.expectedIds, acceptedIds) };
}

function missingFrom(expectedIds: readonly string[], acceptedIds: readonly string[]): string[] {
  return expectedIds.filter((id) => !acceptedIds.includes(id));
}
