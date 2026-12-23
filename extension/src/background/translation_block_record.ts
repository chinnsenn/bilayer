/**
 * [INPUT]: 翻译块生命周期、用量与术语软检查事实。
 * [OUTPUT]: 单块诊断记录、无名称摘要与有界授权原始详情。
 * [POS]: 后台翻译块到诊断持久层的投影边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { DiagnosticFailureClassification, DiagnosticRecord, GlossaryMismatch } from "../diagnosticsTypes";
import type { DiagnosticCapture } from "./diagnostics_service";

export interface TranslationUpstreamAttempt {
  kind: "initial" | "repair" | "stream_fallback" | "glossary";
  startedAt: number;
  itemCount: number;
  stream: boolean;
  dispatched: boolean;
  dispatchedAt?: number;
  finishedAt?: number;
  outcome: "pending" | "awaiting_response" | "http_success" | "http_error" | "cancelled" | "transport_error";
  status?: number;
  errorCode?: string;
  compatibilityFallback?: "chat_usage";
  usage: { status: "pending" | "missing" | "reported"; inputTokens?: number; outputTokens?: number; totalTokens?: number };
}
export const MAX_BLOCK_RECORD_BYTES = 2 * 1024 * 1024;
export interface TranslationBlockRecord {
  [key: string]: unknown;
  at: number;
  completedAt: number;
  blockId: string;
  outcome: string;
  reason?: string;
  siteId?: string | null;
  mediaId?: string;
  sourceLanguage?: string | null;
  targetLanguage?: string | null;
  subtitleRange?: { firstIndex: number; lastIndex: number; startMs: number; endMs: number } | null;
  accepted?: Array<{ id: string; text: string; glossaryMismatches?: readonly GlossaryMismatch[] }>;
  glossaryMismatches?: readonly GlossaryMismatch[];
  glossaryMismatchCount?: number;
  glossaryMismatchCueIds?: readonly string[];
  plotContextChars?: number;
  expectedIds?: readonly string[];
  providerId?: string;
  providerName?: string | null;
  model?: string;
  endpoint?: string;
  apiKind?: "responses" | "chat_completions";
  stage?: string;
  classification?: DiagnosticFailureClassification;
  timing?: { dispatchedAt?: number; firstAcceptedAt?: number; lastAcceptedAt?: number; completedAt?: number; repairDispatchedAt?: number };
  counts?: { expected?: number; accepted?: number; missing?: number };
  repair?: { attempts?: number };
  normalizedDropped?: number;
  upstreamAttempts?: TranslationUpstreamAttempt[];
}
const encoder = new TextEncoder();
const size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
function mapStrings(value: unknown, visit: (text: string) => string): unknown {
  if (typeof value === "string") return visit(value);
  if (Array.isArray(value)) return value.map(item => mapStrings(item, visit));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, visit)]));
  return value;
}
function prefixWithin(text: string, bytes: number): string {
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    // JSON 会把孤立高代理转义为六字节；测量完整字符前缀，保持二分条件单调。
    const end = middle > 0 && /[\uD800-\uDBFF]/.test(text[middle - 1]!) ? middle - 1 : middle;
    if (size(text.slice(0, end)) - 2 <= bytes) low = middle; else high = middle - 1;
  }
  // 不留下孤立的 UTF-16 高代理；UTF-8 编码因此不会引入替换字符。
  if (low > 0 && /[\uD800-\uDBFF]/.test(text[low - 1]!)) low--;
  return text.slice(0, low);
}
export function boundBlockRecord(input: TranslationBlockRecord): unknown {
  const full = { ...input, truncated: false };
  if (size(full) <= MAX_BLOCK_RECORD_BYTES) return full;
  const marked = { ...input, truncated: true };
  let budget = MAX_BLOCK_RECORD_BYTES - size(mapStrings(marked, () => ""));
  if (budget < 0) throw new Error("block_metadata_exceeds_capacity");
  return mapStrings(marked, text => {
    const prefix = prefixWithin(text, budget);
    budget -= size(prefix) - 2;
    return prefix;
  });
}
export interface BlockDiagnosticCapture {
  captureStart(capture: DiagnosticRecord): Promise<DiagnosticCapture | null>;
  captureFinish(record: DiagnosticCapture): Promise<void>;
}
/** 单块诊断生命周期：先建 pending，再以同一 handle 完成；绝不生成第二条同 batch 记录。 */
export interface TranslationBlockRecordCapture {
  start(input: TranslationBlockRecord): Promise<DiagnosticCapture | null>;
  finish(handle: DiagnosticCapture, input: TranslationBlockRecord): Promise<void>;
}
export function createTranslationBlockRecord(capture: BlockDiagnosticCapture): TranslationBlockRecordCapture {
  return {
    start(input) {
      const expectedCount = typeof input.counts?.expected === "number"
        ? input.counts.expected
        : Array.isArray(input.expectedIds) ? input.expectedIds.length : null;
      return capture.captureStart({ at: input.at, task: "translation", batchId: input.blockId,
        mediaId: input.mediaId, providerId: input.providerId,
        providerName: typeof input.providerName === "string" ? input.providerName : null,
        model: input.model,
        siteId: typeof input.siteId === "string" ? input.siteId : null,
        sourceLanguage: typeof input.sourceLanguage === "string" ? input.sourceLanguage : null,
        targetLanguage: typeof input.targetLanguage === "string" ? input.targetLanguage : null,
        subtitleRange: input.subtitleRange ?? null,
        stage: typeof input.stage === "string" ? input.stage : null,
        expectedCount,
        cueIds: input.expectedIds,
        request: { kind: "translation_block", url: input.endpoint, method: input.endpoint ? "POST" : null,
          protocol: input.apiKind } });
    },
    async finish(handle, input) {
      const block = input.plotContextChars === undefined && handle.capturesRaw() ? boundBlockRecord(input) : null;
      const expectedCount = typeof input.counts?.expected === "number"
        ? input.counts.expected
        : Array.isArray(input.expectedIds) ? input.expectedIds.length : null;
      const acceptedCount = typeof input.counts?.accepted === "number"
        ? input.counts.accepted
        : Array.isArray(input.accepted) ? input.accepted.length : null;
      const dispatchBase = typeof input.timing?.dispatchedAt === "number" ? input.timing.dispatchedAt : input.at;
      const firstLineMs = typeof input.timing?.firstAcceptedAt === "number" && typeof dispatchBase === "number"
        ? Math.max(0, input.timing.firstAcceptedAt - dispatchBase) : null;
      const classification: DiagnosticFailureClassification | null =
        input.classification === "transient" || input.classification === "rate_limit" || input.classification === "user_action"
          ? input.classification : null;
      await capture.captureFinish({ ...handle, completedAt: input.completedAt,
        providerName: typeof input.providerName === "string" ? input.providerName : undefined,
        validated: input.outcome === "completed", error: input.outcome === "completed" ? null : input.reason,
        stage: typeof input.stage === "string" ? input.stage : null,
        classification,
        acceptedCount,
        expectedCount,
        firstLineMs,
        repairAttempts: typeof input.repair?.attempts === "number" ? input.repair.attempts : null,
        normalizedDropped: typeof input.normalizedDropped === "number" ? input.normalizedDropped : null,
        glossaryMismatchCount: input.glossaryMismatchCount ?? null,
        glossaryMismatchCueIds: input.glossaryMismatchCueIds,
        ...(input.plotContextChars !== undefined ? { plotContextChars: input.plotContextChars } : {}),
        upstreamAttempts: input.upstreamAttempts,
        httpStatus: input.upstreamAttempts?.at(-1)?.status,
        response: block ? { block } : null });
    },
  };
}
