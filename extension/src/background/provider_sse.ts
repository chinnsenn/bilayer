/**
 * [INPUT]: 接收供应方 SSE 字节流，依赖协议适配器归一化令牌用量。
 * [OUTPUT]: 提供 SSE 帧解码与流事件迭代。
 * [POS]: 位于供应方响应与连通性探测、翻译块执行之间。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { ApiKind } from "../settingsTypes";
import { normalizeTokenUsage, type TokenUsage } from "./provider_protocol_adapter";
import { isRecord } from "./types";

export interface SseFrame { event?: string; data: string }
export type StreamEvent = { kind: "delta"; text: string } | { kind: "usage"; usage: TokenUsage } | { kind: "activity" } | { kind: "completed"; usage?: TokenUsage } | { kind: "failed"; reason: string };

const UTF8_OPTIONS = { fatal: true, ignoreBOM: true };

export class SseDecoder {
  private readonly decoder = new TextDecoder("utf-8", UTF8_OPTIONS);
  private readonly pendingBytes = new Uint8Array(3);
  private pendingLength = 0;
  private atStart = true;
  private line = "";
  private data: string[] = [];
  private event: string | undefined;
  private skipLf = false;
  private finished = false;
  private commentPositions: number[] | undefined;
  reason: "decode_failed" | null = null;

  push(chunk: Uint8Array): SseFrame[] {
    if (this.finished || chunk.length === 0) return [];
    let text: string;
    try { text = this.decoder.decode(chunk, { stream: true }); }
    catch {
      this.reason = "decode_failed";
      this.finished = true;
      return this.consumeValidLines(chunk);
    }
    this.rememberPendingBytes(chunk);
    return this.consume(text);
  }
  takeActivity(): number {
    return this.takeActivityPositions()?.length ?? 0;
  }
  /** 每个注释的位置是本批中排在它前面的帧数。 */
  takeActivityPositions(): number[] | undefined {
    const positions = this.commentPositions;
    this.commentPositions = undefined;
    return positions;
  }
  finish(): SseFrame[] {
    if (this.finished) return [];
    let text: string;
    try { text = this.decoder.decode(); }
    catch {
      this.reason = "decode_failed";
      this.finished = true;
      return [];
    }
    const frames = this.consume(text);
    if (this.line) this.acceptLine(frames);
    this.dispatch(frames);
    this.finished = true;
    return frames;
  }
  // 严格解码已验证该块。只为错误恢复保留尚未输出的 UTF-8 序列。
  private rememberPendingBytes(chunk: Uint8Array): void {
    let start = chunk.length - 1;
    if (chunk[start] < 0x80) { this.pendingLength = 0; return; }
    while (start >= 0 && (chunk[start] & 0xc0) === 0x80) start--;
    const lead = start < 0 ? this.pendingBytes[0] : chunk[start];
    const width = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    const offset = start < 0 ? this.pendingLength : 0;
    const byteStart = Math.max(start, 0);
    const length = offset + chunk.length - byteStart;
    this.pendingLength = length < width ? length : 0;
    if (this.pendingLength) this.pendingBytes.set(chunk.subarray(byteStart), offset);
  }
  private consumeValidLines(chunk: Uint8Array): SseFrame[] {
    const decoder = new TextDecoder("utf-8", UTF8_OPTIONS);
    if (this.pendingLength) decoder.decode(this.pendingBytes.subarray(0, this.pendingLength), { stream: true });
    const frames: SseFrame[] = [];
    let start = 0;
    // CR 和 LF 不可能属于多字节序列。遇到首个坏行立即停止，不按正常 EOF 补帧。
    for (let end = 0; end < chunk.length; end++) {
      if (chunk[end] !== 0x0d && chunk[end] !== 0x0a) continue;
      let text: string;
      try { text = decoder.decode(chunk.subarray(start, end + 1), { stream: true }); }
      catch { break; }
      this.consume(text, frames);
      start = end + 1;
    }
    return frames;
  }
  private consume(text: string, frames: SseFrame[] = []): SseFrame[] {
    // 解码器保留 BOM，由流首统一清除一次，包括错误恢复路径。
    if (this.atStart && text.length > 0) {
      this.atStart = false;
      if (text[0] === "\uFEFF") text = text.slice(1);
    }
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (this.skipLf) {
        this.skipLf = false;
        if (char === "\n") { start = index + 1; continue; }
      }
      if (char !== "\r" && char !== "\n") continue;
      this.line += text.slice(start, index);
      this.acceptLine(frames);
      this.skipLf = char === "\r";
      start = index + 1;
    }
    this.line += text.slice(start);
    return frames;
  }
  private acceptLine(frames: SseFrame[]): void {
    const line = this.line;
    this.line = "";
    if (!line) { this.dispatch(frames); return; }
    if (line.startsWith(":")) { (this.commentPositions ??= []).push(frames.length); return; }
    const separator = line.indexOf(":");
    const field = separator < 0 ? line : line.slice(0, separator);
    let value = separator < 0 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.data.push(value);
    else if (field === "event") this.event = value;
  }
  private dispatch(frames: SseFrame[]): void {
    if (this.data.length) frames.push({ ...(this.event ? { event: this.event } : {}), data: this.data.join("\n") });
    this.data = [];
    this.event = undefined;
  }
}

function parseFrame(apiKind: ApiKind, frame: SseFrame): { event: StreamEvent | null; stopped: boolean } {
  if (apiKind === "chat_completions" && frame.data === "[DONE]") return { event: { kind: "completed" }, stopped: false };
  let value: unknown;
  try { value = JSON.parse(frame.data); }
  catch { return { event: { kind: "failed", reason: "invalid_json" }, stopped: false }; }
  if (!isRecord(value)) return { event: { kind: "failed", reason: "invalid_response" }, stopped: false };
  if (apiKind === "chat_completions") {
    const usage = normalizeTokenUsage(apiKind, value.usage);
    const choice: unknown = Array.isArray(value.choices) ? value.choices[0] : undefined;
    if (!isRecord(choice)) return { event: usage ? { kind: "usage", usage } : null, stopped: false };
    const reason = choice.finish_reason;
    if (typeof reason === "string" && reason !== "stop") return { event: { kind: "failed", reason }, stopped: false };
    const text = isRecord(choice.delta) ? choice.delta.content : undefined;
    if (typeof text === "string" && text.length > 0) return { event: { kind: "delta", text }, stopped: reason === "stop" };
    return { event: usage ? { kind: "usage", usage } : null, stopped: reason === "stop" };
  }
  switch (value.type) {
    case "response.output_text.delta":
      return { event: typeof value.delta === "string" && value.delta.length > 0 ? { kind: "delta", text: value.delta } : null, stopped: false };
    case "response.completed": {
      const response = isRecord(value.response) ? value.response : null;
      const usage = response ? normalizeTokenUsage("responses", response.usage) ?? undefined : undefined;
      return { event: { kind: "completed", ...(usage ? { usage } : {}) }, stopped: false };
    }
    case "response.failed":
    case "response.incomplete":
    case "error": return { event: { kind: "failed", reason: value.type }, stopped: false };
    default: return { event: null, stopped: false };
  }

}
export function mapSseFrame(apiKind: ApiKind, frame: SseFrame): StreamEvent | null {
  return parseFrame(apiKind, frame).event;
}

export async function* readStreamEvents(body: ReadableStream<Uint8Array>, apiKind: ApiKind, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new SseDecoder();
  let stopped = false;
  // cancel 同时唤醒悬挂的 read；已终止的上游可能拒绝 cancel，仍必须释放 reader。
  const cancel = () => reader.cancel().catch(() => { /* 上游已失败，终止原因由读取路径保留。 */ });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) return;
    while (!signal.aborted) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try { result = await reader.read(); }
      catch {
        if (!signal.aborted) yield { kind: "failed", reason: "read_failed" };
        return;
      }
      if (signal.aborted) return;
      const frames = result.done ? decoder.finish() : decoder.push(result.value);
      const activity = decoder.takeActivityPositions();
      let activityIndex = 0;
      for (let index = 0; index <= frames.length; index++) {
        while (activity?.[activityIndex] === index) {
          if (signal.aborted) return;
          yield { kind: "activity" };
          activityIndex++;
        }
        if (index === frames.length) break;
        if (signal.aborted) return;
        const mapped = parseFrame(apiKind, frames[index]);
        stopped ||= mapped.stopped;
        if (!mapped.event) continue;
        yield mapped.event;
        if (mapped.event.kind !== "delta" && mapped.event.kind !== "usage") return;
      }
      if (signal.aborted) return;
      if (decoder.reason) { yield { kind: "failed", reason: decoder.reason }; return; }
      if (result.done) {
        yield stopped ? { kind: "completed" } : { kind: "failed", reason: "unexpected_eof" };
        return;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    await cancel();
    reader.releaseLock();
  }
}
