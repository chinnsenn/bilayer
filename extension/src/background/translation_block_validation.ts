// [INPUT]: 依赖 runtimeTypes、background_settings、settingsDefaults、translationBlockContract、translationCacheKey、translationBlockLimits 与 ingestLimits。
// [OUTPUT]: 导出 BLOCK_TIMEOUTS、BLOCK_REPAIR_LIMITS、PortLike、BlockFailure、validOpen、projectContextBefore 与 observeBody。
// [POS]: background/translation_block_executor.ts 的输入校验、错误类型与流式响应字节观测子模块。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { isTranslationCacheIdentity } from "../runtimeTypes";
import { boundedInteger, type Provider } from "./background_settings";
import { DEFAULT_SETTINGS, NUMBER_RANGES } from "../settingsDefaults";
import type {
  BlockContextBeforeItem,
  BlockFence,
  BlockOpenMessage,
  BlockFailureClassification,
} from "../translationBlockContract";
import { isTranslationSourceVersion } from "../translationCacheKey";
import { isRecord } from "./types";
import { MAX_BLOCK_ITEMS, MAX_BLOCK_SOURCE_CHARS, countSourceCharacters } from "../translationBlockLimits";
import { MAX_TRANSLATION_RESPONSE_BYTES } from "../ingestLimits";

export const BLOCK_TIMEOUTS = Object.freeze({ prepareMs: 10000, firstLineMs: 20000, firstLineHardMs: 30000, idleMs: 8000 });
/** 一块最多一次修复请求与一次能力回退（含 Chat usage 参数兼容）；实际派发上限为 4。 */
export const BLOCK_REPAIR_LIMITS = Object.freeze({ maxRepairAttempts: 1 });

export interface PortEvent<T> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}
export interface PortLike {
  postMessage(message: unknown): void;
  onMessage: PortEvent<(message: unknown) => void>;
  onDisconnect: PortEvent<() => void>;
  disconnect(): void;
}

export type BlockSettings = {
  provider: Provider;
  aiStyleGuide: string;
  aiContextCount?: unknown;
  aiGlossaryPlotEnabled?: boolean;
};

export const contextLimit = (value: unknown): number =>
  boundedInteger(value, NUMBER_RANGES.aiContextCount, DEFAULT_SETTINGS.aiContextCount);

export class BlockFailure extends Error {
  constructor(
    readonly reason: string,
    readonly classification: BlockFailureClassification = "transient",
    readonly retryAt?: number,
  ) {
    super(reason);
  }
}

export function validSubtitleRange(value: unknown, expectedIds: readonly string[]): boolean {
  if (!isRecord(value) || !Number.isSafeInteger(value.firstIndex) || !Number.isSafeInteger(value.lastIndex) ||
    !Number.isFinite(value.startMs) || !Number.isFinite(value.endMs) || Number(value.startMs) < 0 || Number(value.endMs) < Number(value.startMs)) return false;
  const first = Number(value.firstIndex), last = Number(value.lastIndex);
  return first >= 0 && last >= first && last - first + 1 === expectedIds.length &&
    expectedIds.every((id, index) => id === String(first + index));
}

export function validFence(value: unknown): value is BlockFence {
  return isRecord(value) && typeof value.contextKey === "string" && value.contextKey.length > 0 &&
    typeof value.blockId === "string" && value.blockId.length > 0 && Number.isSafeInteger(value.generation) && Number(value.generation) >= 0 &&
    Number.isSafeInteger(value.planRevision) && Number(value.planRevision) >= 0;
}

export function validOpen(value: unknown): value is BlockOpenMessage {
  if (!isRecord(value) || value.type !== "block.open" || !validFence(value) || !isTranslationCacheIdentity(value.identity) ||
    typeof value.mediaId !== "string" || !value.mediaId.trim() || value.mediaId.length > 200 ||
    typeof value.sourceTrackKey !== "string" || !value.sourceTrackKey.trim() || value.sourceTrackKey.length > 200 ||
    !isTranslationSourceVersion(value.sourceVersion) || (value.replaceCachedCues !== undefined && value.replaceCachedCues !== true) ||
    typeof value.sourceLanguage !== "string" || !value.sourceLanguage.trim() || typeof value.targetLanguage !== "string" || !value.targetLanguage.trim() ||
    !Array.isArray(value.items) || !value.items.length || value.items.length > MAX_BLOCK_ITEMS ||
    !Array.isArray(value.expectedIds) || value.expectedIds.length !== value.items.length || !Array.isArray(value.contextBefore)) return false;
  if (value.subtitleRange !== undefined && !validSubtitleRange(value.subtitleRange, value.expectedIds as string[])) return false;
  const ids = new Set<string>();
  let chars = 0;
  for (const [index, item] of value.items.entries()) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || /[\t\r\n]/.test(item.id) || ids.has(item.id) ||
      typeof item.text !== "string" || !item.text.trim() || value.expectedIds[index] !== item.id) return false;
    if (item.occurrenceIndex !== undefined && (!Number.isSafeInteger(item.occurrenceIndex) || Number(item.occurrenceIndex) < 0)) return false;
    if (item.approxStartMs !== undefined && (typeof item.approxStartMs !== "number" || !Number.isFinite(item.approxStartMs) || item.approxStartMs < 0)) return false;
    chars += countSourceCharacters(item.text); ids.add(item.id);
  }
  if ((value.items.length > 1 && chars > MAX_BLOCK_SOURCE_CHARS) || value.contextBefore.length > NUMBER_RANGES.aiContextCount) return false;
  for (const pair of value.contextBefore) {
    if (!isRecord(pair) || Array.isArray(pair) || !Object.hasOwn(pair, "source") ||
      typeof pair.source !== "string" || !pair.source.trim()) return false;
    if (Object.hasOwn(pair, "translation") &&
      (typeof pair.translation !== "string" || !pair.translation.trim())) return false;
  }
  return true;
}

export function projectContextBefore(contextBefore: readonly BlockContextBeforeItem[]): BlockContextBeforeItem[] {
  return contextBefore.map((pair) => (
    Object.hasOwn(pair, "translation") && pair.translation !== undefined
      ? { source: pair.source, translation: pair.translation }
      : { source: pair.source }
  ));
}

export interface CapturedResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  oversize?: true;
}

/**
 * 原始字节在送进 SSE 适配器的同一路径收集，不创建无人消费的 tee 分支；
 * 累计超过 MAX_TRANSLATION_RESPONSE_BYTES 立即停止累计、标记 oversize，并以 response_oversize 结束该响应。
 */
export function observeBody(
  response: Response,
  signal: AbortSignal,
  captured: CapturedResponse | null,
  capturesRaw: () => boolean,
) {
  if (!response.body) throw new BlockFailure("body_missing");
  const reader = response.body.getReader();
  let decoder = captured ? new TextDecoder() : null;
  const fragments: string[] = [];
  let ended = false, receivedBytes = 0, oversize = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    if (captured && decoder && capturesRaw()) {
      fragments.push(decoder.decode());
      captured.body = fragments.join("");
    }
    fragments.length = 0;
    signal.removeEventListener("abort", abort);
  };
  let cancelling: Promise<void> | undefined;
  const cancel = () => {
    finish();
    return cancelling ??= reader.cancel().finally(() => reader.releaseLock());
  };
  const abort = () => { void cancel().catch(() => { /* 读取失败由块失败责任保留。 */ }); };
  signal.addEventListener("abort", abort, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) { finish(); reader.releaseLock(); controller.close(); return; }
        if (decoder && !capturesRaw()) { decoder = null; fragments.length = 0; }
        const keep = MAX_TRANSLATION_RESPONSE_BYTES - receivedBytes;
        receivedBytes += chunk.value.byteLength;
        if (receivedBytes > MAX_TRANSLATION_RESPONSE_BYTES) {
          oversize = true;
          if (captured && decoder) {
            captured.oversize = true;
            if (keep > 0) fragments.push(decoder.decode(chunk.value.subarray(0, keep)));
          }
          finish();
          void cancel().catch(() => { /* 读取失败由块失败责任保留。 */ });
          controller.error(new BlockFailure("response_oversize"));
          return;
        }
        if (decoder) fragments.push(decoder.decode(chunk.value, { stream: true }));
        controller.enqueue(chunk.value);
      } catch (error) { finish(); controller.error(error); }
    },
    cancel,
  });
  return { body, get oversize() { return oversize; } };
}
