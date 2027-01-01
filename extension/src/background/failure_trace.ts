import { isRecord, type JsonObject } from "./types";

export const MAX_FAILURE_TRACE_CHARS = 400;

export function failureTrace(content: string): string {
  return content.replace(/\s+/g, " ").trim().slice(0, MAX_FAILURE_TRACE_CHARS);
}

export function errorTrace(error: unknown): string {
  return failureTrace(error instanceof Error ? error.message : String(error));
}

/* 原始返回保留换行，截取开头与结尾各 3000 字符：SSE 的关键结论通常在尾部。 */
export const RAW_EXCERPT_HEAD = 3000;
export const RAW_EXCERPT_TAIL = 3000;
export function rawTrace(content: string): { detail: string; detailTotal: number } {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= RAW_EXCERPT_HEAD + RAW_EXCERPT_TAIL) {
    return { detail: normalized, detailTotal: normalized.length };
  }
  const head = normalized.slice(0, RAW_EXCERPT_HEAD);
  const tail = normalized.slice(-RAW_EXCERPT_TAIL);
  return { detail: `${head}\n\n…\n\n${tail}`, detailTotal: normalized.length };
}

/* 模型已产出的助手文本；空文本不生成字段。 */
export function modelText(text: string): { text?: string; textLength?: number } {
  return text
    ? { text: failureTrace(text), textLength: text.length }
    : {};
}

export function responseShape(content: string, contentType: string, stream: boolean, fallback: boolean): JsonObject {
  const shape: JsonObject = { contentType: contentType.slice(0, 120), stream, fallback };
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { parsed = undefined; }
  if (isRecord(parsed)) {
    shape.jsonKeys = Object.keys(parsed).slice(0, 12);
    const error = isRecord(parsed.error) ? parsed.error : null;
    const rawCode = error?.code ?? parsed.code;
    const rawType = error?.type ?? parsed.type;
    if (typeof rawCode === "string" || typeof rawCode === "number") {
      const code = String(rawCode).trim().slice(0, 80);
      if (code) shape.providerErrorCode = code;
    }
    if (typeof rawType === "string" || typeof rawType === "number") {
      const type = String(rawType).trim().slice(0, 80);
      if (type) shape.providerErrorType = type;
    }
    const message = typeof error?.message === "string" ? error.message
      : typeof parsed.message === "string" ? parsed.message : null;
    if (message) shape.message = failureTrace(message);
    return shape;
  }
  const counts = new Map<string, number>();
  const add = (value: string) => {
    const key = value.trim().slice(0, 80);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  /* 同一帧通常同时有 event: 行与 type 字段，优先按 type 计数，避免翻倍。 */
  for (const match of content.matchAll(/"type"\s*:\s*"([^"]+)"/g)) add(match[1]);
  if (counts.size === 0) {
    for (const match of content.matchAll(/event:\s*([^\r\n]+)/g)) add(match[1]);
  }
  if (counts.size > 0) {
    shape.events = [...counts].slice(0, 8).map(([type, count]) => count > 1 ? `${type}×${count}` : type);
  }
  const message = content.match(/"message"\s*:\s*"([^"]{1,300})"/);
  if (message) shape.message = failureTrace(message[1]);
  return shape;
}
