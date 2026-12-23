import type { TFunction } from "i18next";
import { normalizeItems, normalizeReadings, requestPayload, responsePayload, type DiagnosticBodies, type NormalizedItem } from "./payload";

export interface Seg { text: string; reading?: string }
export interface SubtitleCard { id: string; source?: Seg[]; target?: Seg[]; annotation?: Seg[] }
export type SubtitleRecord = DiagnosticBodies & { task?: string };

const RUBY_TAG = /<ruby>\s*([^<]+?)\s*<rt>\s*([^<]+?)\s*<\/rt>\s*<\/ruby>/gi;
const isJa = (language: unknown): boolean => /^ja(?:[-_]|$)/i.test(String(language ?? ""));

/** 把 surface -> reading 映射写成 {surface|reading} 标记；长词优先，避免短词截断长词 */
export function annotateText(text: unknown, readings: Map<string, string>, legacyRuby: unknown = ""): string {
  const mappings = new Map(readings);
  for (const match of String(legacyRuby ?? "").matchAll(RUBY_TAG)) mappings.set(match[1], match[2]);
  let annotated = String(text ?? "");
  for (const [surface, reading] of [...mappings].sort(([left], [right]) => right.length - left.length)) {
    if (!surface || !annotated.includes(surface)) continue;
    const escaped = surface.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    annotated = annotated.replace(new RegExp(escaped, "g"), `{${surface}|${String(reading).replace(/[{}|]/g, "")}}`);
  }
  return annotated;
}

/** 含 <ruby> 标签、{字(かな)}、{字|かな} 的文本 -> 片段序列 */
export function parseRubySegments(raw: unknown): Seg[] {
  let text = String(raw ?? "").replace(RUBY_TAG, "{$1|$2}");
  text = text.replace(/\{([一-龯々〆ヵヶ]+)[(（]([ぁ-ん]+)[)）]\}/g, "{$1|$2}");
  const segs: Seg[] = [];
  const pattern = /\{([^|{}]+)\|([^|{}]+)\}/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) segs.push({ text: text.slice(last, match.index) });
    segs.push({ text: match[1], reading: match[2] });
    last = pattern.lastIndex;
  }
  const tail = text.slice(last).replace(/\{([^|{}]+)\}/g, "$1");
  if (tail) segs.push({ text: tail });
  return segs;
}

function utf16Boundary(text: string, index: number): boolean {
  return !(index > 0 && index < text.length && /[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index]));
}

/** 候选选择 -> 带读音片段；任何一项校验失败整行退回纯文本 */
function candidateSegments(bodyValue: unknown, candidateSpans: unknown, selections: unknown): Seg[] {
  const body = String(bodyValue ?? "");
  const spansById = new Map((Array.isArray(candidateSpans) ? candidateSpans : []).map((span: any) => [span?.occurrenceId, span]));
  const selected: Array<{ start: number; end: number; surface: string; reading: string }> = [];
  for (const choice of Array.isArray(selections) ? selections : []) {
    const span: any = spansById.get(choice?.occurrenceId);
    const candidate = span?.candidates?.find((entry: any) => entry?.id === choice?.candidateId);
    if (!span || !candidate || !Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0
        || span.end <= span.start || span.end > body.length || body.slice(span.start, span.end) !== span.surface
        || !utf16Boundary(body, span.start) || !utf16Boundary(body, span.end)
        || typeof candidate.reading !== "string" || !/^[ぁ-ゖゝゞー]+$/.test(candidate.reading)) {
      return [{ text: body }];
    }
    selected.push({ start: span.start, end: span.end, surface: span.surface, reading: candidate.reading });
  }
  selected.sort((left, right) => left.start - right.start || left.end - right.end);
  if (selected.some((span, index) => index > 0 && span.start < selected[index - 1].end)) return [{ text: body }];
  const segs: Seg[] = [];
  let offset = 0;
  for (const span of selected) {
    if (span.start > offset) segs.push({ text: body.slice(offset, span.start) });
    segs.push({ text: span.surface, reading: span.reading });
    offset = span.end;
  }
  if (offset < body.length) segs.push({ text: body.slice(offset) });
  return segs;
}

const isAnnotation = (record: SubtitleRecord, request: any): boolean =>
  record.task === "annotation" || request?.task === "select_japanese_reading_candidates";

export function buildSubtitleCards(record: SubtitleRecord): SubtitleCard[] {
  const request = requestPayload(record) ?? {};
  const sources: any[] = Array.isArray(request.items) ? request.items : [];
  const translated = normalizeItems(responsePayload(record));
  const byId = new Map<string, NormalizedItem>(translated.map((item, index) => [item.id || String(sources[index]?.id ?? index), item]));
  const annotation = isAnnotation(record, request);
  const sourceJa = isJa(request.sourceLanguage);
  const targetJa = isJa(request.targetLanguage);
  return sources.map((source, index) => {
    const id = String(source.id ?? index);
    const target = byId.get(id) as any;
    const card: SubtitleCard = { id };
    if (annotation) {
      card.annotation = candidateSegments(source.body ?? source.text ?? "", source.spans, target?.selections);
      return card;
    }
    if (source.text) {
      const useReadings = sourceJa && !targetJa;
      card.source = parseRubySegments(annotateText(source.text, useReadings ? normalizeReadings(target?.readings) : new Map(), useReadings ? target?.ruby : ""));
    }
    if (target?.text) {
      card.target = parseRubySegments(annotateText(target.text, targetJa ? normalizeReadings(target.readings) : new Map(), targetJa ? target.ruby : ""));
    }
    return card;
  });
}


export function subtitleCopyText(record: SubtitleRecord, t: TFunction): string {
  const request = requestPayload(record) ?? {};
  const sources: any[] = Array.isArray(request.items) ? request.items : [];
  if (isAnnotation(record, request)) {
    return sources.map((source, index) =>
      `[#${source.id ?? index}]\n${t("diagnosticsAnnotationLabel", { p1: String(source.body ?? source.text ?? "") })}`).join("\n\n");
  }
  const byId = new Map(normalizeItems(responsePayload(record)).map((item, index) => [item.id || String(index), item]));
  return sources.map((source, index) => {
    const id = String(source.id ?? index);
    const target = byId.get(id);
    if (!target) return null;
    return `[#${id}]\n${t("diagnosticsSourceLabel", { p1: String(source.text ?? "") })}\n${t("diagnosticsTargetLabel", { p1: String(target.text ?? "") })}`;
  }).filter(Boolean).join("\n\n");
}
