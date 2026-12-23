import type { ApiKind } from "../settingsTypes";
import type { AnnotationCandidate, AnnotationRow, AnnotationSelection, AnnotationSpan } from "../runtimeTypes";
import { buildProviderRequestBody } from "./provider_protocol_adapter";

type JsonObject = Record<string, unknown>;
interface RequestOptions { maxBytes?: number; model?: string; apiKind?: ApiKind; parameters?: unknown }
interface AnnotationPrompt { systemInstruction: string; userPayload: JsonObject }
interface AcceptedItem { id: string; bodyVersion: string; selections: AnnotationSelection[] }
interface RejectedItem { id: string; reason: string }
interface ValidationResult {
  ok: boolean;
  reason?: string;
  items?: AcceptedItem[];
  rejected?: RejectedItem[];
}

const SEMANTICS_VERSION = "ja-candidate-selection-v1";
const MAX_REQUEST_BYTES = 32 * 1024;
const HAN = /\p{Script=Han}/u;
const HIRAGANA = /^[\u3041-\u3096\u309d\u309eー]+$/;
const SYSTEM_PROMPT = "你是日语字幕读音候选选择器。只能从每个 items[].spans[].candidates[] 选择已有 candidate.id；结合 contextBefore/contextAfter 和该条完整 body 判断。只返回 JSON：{items:[{id,bodyVersion,selections:[{occurrenceId,candidateId}]}]}。可以返回空 selections 表示不确定/弃答；没有合适候选时必须弃答。不得输出正文、span、surface、reading 或解释，不得修改、拆分、合并字幕。对同一 item，所选 spans 不得重叠。";

/** 系统指令与 user 载荷的唯一构造点：分片测量与真实派发共享同一份正文。 */
function buildAnnotationPrompt(rows: readonly AnnotationRow[], contextBefore: readonly string[], contextAfter: readonly string[]): AnnotationPrompt {
  const userPayload: JsonObject = { task: "select_japanese_reading_candidates", semantics: SEMANTICS_VERSION,
    items: rows.map((row) => ({ id: row.id, bodyVersion: row.bodyVersion, body: row.body,
      contextBefore: row.contextBefore ?? contextBefore, contextAfter: row.contextAfter ?? contextAfter,
      spans: row.spans.map((span) => ({ occurrenceId: span.occurrenceId, start: span.start, end: span.end,
        surface: span.surface, candidates: span.candidates.map(({ id, reading, partOfSpeech }) => ({ id, reading, partOfSpeech })) })) })) };
  return { systemInstruction: SYSTEM_PROMPT, userPayload };
}

/** 与 dispatch 实际发送的正文同形：responses → instructions + input，chat → messages；非流式由共享构造器省略 stream。 */
function buildAnnotationRequestBody({ apiKind, model, rows, contextBefore, contextAfter, parameters }: {
  apiKind: ApiKind;
  model: string;
  rows: readonly AnnotationRow[];
  contextBefore: readonly string[];
  contextAfter: readonly string[];
  parameters?: unknown;
}): string {
  const { systemInstruction, userPayload } = buildAnnotationPrompt(rows, contextBefore, contextAfter);
  return buildProviderRequestBody({ apiKind, model, systemInstruction, userPayload, stream: false, parameters });
}

function splitRows(rows: readonly AnnotationRow[], contextBefore: readonly string[], contextAfter: readonly string[], options: RequestOptions = {}): {
  chunks: AnnotationRow[][];
  oversized: string[];
  maxBytes: number;
  sizes: number[];
} {
  const maxBytes = typeof options.maxBytes === "number" && Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_REQUEST_BYTES;
  const model = typeof options.model === "string" && options.model.length <= 120 ? options.model : "x".repeat(120);
  const apiKind: ApiKind = options.apiKind === "responses" ? "responses" : "chat_completions";
  const chunks: AnnotationRow[][] = [];
  const oversized: string[] = [];
  let current: AnnotationRow[] = [];
  // 分片边界按真实将发送的正文测量：apiKind 改变信封，阈值必须跟着改变。
  const sizeOf = (batch: readonly AnnotationRow[]): number => new TextEncoder().encode(buildAnnotationRequestBody({ apiKind, model, rows: batch,
    contextBefore, contextAfter, parameters: options.parameters })).byteLength;
  for (const row of rows) {
    const next: AnnotationRow[] = [...current, row];
    if (sizeOf(next) <= maxBytes) { current = next; continue; }
    if (current.length) chunks.push(current);
    current = [];
    if (sizeOf([row]) <= maxBytes) current = [row];
    else oversized.push(row.id);
  }
  if (current.length) chunks.push(current);
  return { chunks, oversized, maxBytes, sizes: chunks.map(sizeOf) };
}
/**
 * 只校验助手文本本身（`{items:[...]}` 的 JSON 字符串）；API 信封在 dispatch 已剥离。
 * 逐条判定：一条坏 item 只拒该条，同批其余行照常返回；没有任何一条可接受时才整批失败。
 */
function validateCompletionResponse(assistantText: string, expectedRows: readonly AnnotationRow[]): ValidationResult {
  let payload = assistantText.trim();
  const fenced = payload.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) payload = fenced[1].trim();
  let parsed: unknown;
  try { parsed = JSON.parse(payload); } catch { return { ok: false, reason: "payload_not_json" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "items_mismatch" };
  const object = parsed as JsonObject;
  if (!exactKeys(object, ["items"]) || !Array.isArray(object.items)) return { ok: false, reason: "items_mismatch" };
  const rowsById = new Map(expectedRows.map((row) => [row.id, row]));
  const acceptedById = new Map<string, AcceptedItem>();
  const rejectedById = new Map<string, string>();
  let firstReason: string | null = null;
  for (const rawItem of object.items as unknown[]) {
    const verdict = readAcceptedItem(rawItem, rowsById);
    if ("item" in verdict) {
      if (!acceptedById.has(verdict.item.id)) acceptedById.set(verdict.item.id, verdict.item);
      continue;
    }
    firstReason ??= verdict.reason;
    const rawId = rawItem && typeof rawItem === "object" && !Array.isArray(rawItem) ? (rawItem as JsonObject).id : undefined;
    if (typeof rawId === "string" && !acceptedById.has(rawId) && !rejectedById.has(rawId)) rejectedById.set(rawId, verdict.reason);
  }
  const items: AcceptedItem[] = [];
  const rejected: RejectedItem[] = [];
  for (const row of expectedRows) {
    const accepted = acceptedById.get(row.id);
    if (accepted) { items.push(accepted); continue; }
    rejected.push({ id: row.id, reason: rejectedById.get(row.id) ?? "items_mismatch" });
  }
  if (!items.length) return { ok: false, reason: firstReason ?? rejected[0]?.reason ?? "items_mismatch" };
  return { ok: true, items, rejected };
}

/** 单条 item 的完整判定：结构、身份、候选快照与重叠一次算清，任何失败都只作用于该条。 */
function readAcceptedItem(rawItem: unknown, rowsById: ReadonlyMap<string, AnnotationRow>): { item: AcceptedItem } | { reason: string } {
  if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) return { reason: "item_structure_invalid" };
  const item = rawItem as JsonObject;
  if (!exactKeys(item, ["id", "bodyVersion", "selections"]) || typeof item.id !== "string" ||
      typeof item.bodyVersion !== "string" || !Array.isArray(item.selections)) return { reason: "item_structure_invalid" };
  const row = rowsById.get(item.id);
  if (!row || item.bodyVersion !== row.bodyVersion) return { reason: "identity_mismatch" };
  const spansByOccurrence = new Map<string, AnnotationSpan>();
  for (const span of row.spans) {
    if (!validSpan(row, span) || spansByOccurrence.has(span.occurrenceId)) return { reason: "candidate_snapshot_invalid" };
    spansByOccurrence.set(span.occurrenceId, span);
  }
  const usedOccurrences = new Set<string>();
  const selections: AnnotationSelection[] = [];
  for (const rawSelection of item.selections) {
    if (!rawSelection || typeof rawSelection !== "object" || Array.isArray(rawSelection)) return { reason: "selection_structure_invalid" };
    const selection = rawSelection as JsonObject;
    if (!exactKeys(selection, ["occurrenceId", "candidateId"]) || typeof selection.occurrenceId !== "string" ||
        typeof selection.candidateId !== "string" || usedOccurrences.has(selection.occurrenceId)) {
      return { reason: "selection_structure_invalid" };
    }
    const span = spansByOccurrence.get(selection.occurrenceId);
    const candidate = span?.candidates.find((entry) => entry.id === selection.candidateId);
    if (!candidate || !span) return { reason: "candidate_identity_mismatch" };
    usedOccurrences.add(selection.occurrenceId);
    selections.push({ occurrenceId: span.occurrenceId, candidateId: candidate.id });
  }
  const selectedSpans = selections.map((selection) => spansByOccurrence.get(selection.occurrenceId))
    .filter((span): span is AnnotationSpan => Boolean(span))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < selectedSpans.length; index += 1) {
    if (selectedSpans[index].start < selectedSpans[index - 1].end) return { reason: "selected_spans_overlap" };
  }
  return { item: { id: row.id, bodyVersion: row.bodyVersion, selections } };
}

function materializeSelections(row: AnnotationRow, selections: readonly AnnotationSelection[]): Array<AnnotationSelection & { start: number; end: number; surface: string; reading: string }> {
  const byOccurrence = new Map(row.spans.map((span) => [span.occurrenceId, span]));
  return selections.map(({ occurrenceId, candidateId }) => {
    const span = byOccurrence.get(occurrenceId);
    const candidate = span?.candidates.find((entry) => entry.id === candidateId);
    if (!candidate || !span || !validSpan(row, span)) return null;
    return { occurrenceId, candidateId, start: span.start, end: span.end, surface: span.surface, reading: candidate.reading };
  }).filter((value): value is AnnotationSelection & { start: number; end: number; surface: string; reading: string } => value !== null);
}

function cacheSelections(row: AnnotationRow, selections: readonly AnnotationSelection[]): Array<{ start: number; end: number; candidateId: string }> | null {
  const materialized = materializeSelections(row, selections);
  if (materialized.length !== selections.length) return null;
  return materialized.map(({ start, end, candidateId }) => ({ start, end, candidateId }));
}

function restoreCachedSelections(row: AnnotationRow, cachedSelections: unknown): AnnotationSelection[] | null {
  if (!Array.isArray(cachedSelections)) return null;
  const selections: AnnotationSelection[] = [];
  for (const cached of cachedSelections) {
    if (!cached || typeof cached !== "object" || Array.isArray(cached)) return null;
    const candidate = cached as JsonObject;
    if (!Number.isInteger(candidate.start) || !Number.isInteger(candidate.end) || typeof candidate.candidateId !== "string") return null;
    const span = row.spans.find((entry) => entry.start === candidate.start && entry.end === candidate.end
      && entry.candidates.some((entryCandidate) => entryCandidate.id === candidate.candidateId));
    if (!span) return null;
    selections.push({ occurrenceId: span.occurrenceId, candidateId: candidate.candidateId });
  }
  const checked = validateSelectionSet(row, selections);
  return checked ? selections : null;
}

function validateSelectionSet(row: AnnotationRow, selections: readonly AnnotationSelection[]): boolean {
  const materialized = materializeSelections(row, selections);
  if (materialized.length !== selections.length) return false;
  const sorted = materialized.slice().sort((left, right) => left.start - right.start || left.end - right.end);
  return sorted.every((span, index) => index === 0 || span.start >= sorted[index - 1].end);
}

function validSpan(row: AnnotationRow, span: AnnotationSpan | undefined): boolean {
  if (!span) return false;
  return typeof span.occurrenceId === "string" && Number.isInteger(span.start) && Number.isInteger(span.end)
    && span.start >= 0 && span.end > span.start && span.end <= row.body.length
    && isBoundary(row.body, span.start) && isBoundary(row.body, span.end)
    && typeof span.surface === "string" && span.surface === row.body.slice(span.start, span.end)
    && HAN.test(span.surface) && Array.isArray(span.candidates) && span.candidates.length > 0
    && span.candidates.every((candidate: AnnotationCandidate) => candidate && typeof candidate.id === "string" && candidate.id.length > 0
      && typeof candidate.reading === "string" && HIRAGANA.test(candidate.reading));
}

function isBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  return !(text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff
    && text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff);
}
function exactKeys(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export {
  SEMANTICS_VERSION,
  MAX_REQUEST_BYTES,
  buildAnnotationPrompt,
  buildAnnotationRequestBody,
  splitRows,
  validateCompletionResponse,
  materializeSelections,
  cacheSelections,
  restoreCachedSelections
};
