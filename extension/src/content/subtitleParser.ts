
import type { Cue, SubtitleJsonObject, SubtitleTiming } from "./types";
import { isAssSubtitle, parseAssSubtitle } from "./assParser";

/** 解析中间态：时间可能读不到，校验前允许 null。 */
interface ParsedCue {
  startMs: number | null;
  endMs: number | null;
  text: string;
}

const DEFAULT_TIMING: SubtitleTiming = { tickRate: 10000000, frameRate: 30 };

/** ASR 只合并原 cue，不按字符比例制造没有词级证据的时间码。 */
export function normalizeAsrCues(cues: Cue[]): Cue[] {
  const result: Cue[] = [];
  let group: Cue | null = null;
  let count = 0;
  const flush = (): void => {
    if (group) {
      // 后组起点终结前组；同起点或倒序导致前组无显示时长时，由后组替代。
      while (result.length > 0) {
        const previous = result[result.length - 1]!;
        if (previous.endMs <= group.startMs) break;
        previous.endMs = group.startMs;
        if (previous.endMs > previous.startMs) break;
        result.pop();
      }
      result.push(group);
    }
    group = null;
    count = 0;
  };
  for (const cue of cues) {
    if (group && (cue.startMs - group.endMs >= 1000 || count === 3
        || group.text.length + 1 + cue.text.length > 240)) {
      flush();
    }
    if (group) {
      group.text = collapseSubtitleLines(`${group.text}\n${cue.text}`);
      group.endMs = Math.max(group.endMs, cue.endMs);
    } else {
      group = { startMs: cue.startMs, endMs: cue.endMs, text: cue.text };
    }
    count++;
    if (/[.!?。！？…]["'”’」』）)\]]*$/.test(cue.text.trim()) || count === 3 || group.text.length >= 240) {
      flush();
    }
  }
  flush();
  return result;
}

function parseSubtitle(text: string, contentType = ""): Cue[] {
  const trimmed = text.trim();

  if (isAssSubtitle(trimmed, contentType)) {
    return dedupeCues(
      parseAssSubtitle(trimmed).map((cue) => ({
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cleanCueText(cue.text),
      })),
    );
  }

  if (contentType.includes("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return dedupeCues(parseJsonSubtitle(trimmed));
  }

  if (trimmed.startsWith("WEBVTT")) {
    return dedupeCues(parseWebVtt(trimmed));
  }

  if (trimmed.startsWith("<")) {
    return dedupeCues(parseTimedTextXml(trimmed));
  }

  return [];
}

function parseTimedTextXml(text: string): ParsedCue[] {
  const document = new DOMParser().parseFromString(text, "text/xml");
  const timing = readXmlTiming(document);

  return Array.from(document.querySelectorAll("p"), (node) => {
    const startMs = parseTime(node.getAttribute("begin"), timing);
    const durationMs = parseTime(node.getAttribute("dur"), timing);
    const endMs = parseTime(node.getAttribute("end"), timing)
      ?? (isFiniteNumber(startMs) && isFiniteNumber(durationMs) ? startMs + durationMs : null);
    const cueText = cleanCueText(readCueText(node));
    return { startMs, endMs, text: cueText };
  });
}

function parseWebVtt(text: string): ParsedCue[] {
  const blocks = (text.includes("\r") ? text.replace(/\r/g, "") : text).split(/\n\n+/);
  const cues: ParsedCue[] = [];
  for (const block of blocks) {
    const arrow = block.indexOf("-->");
    if (arrow < 0) continue;
    const startOfTiming = block.lastIndexOf("\n", arrow) + 1;
    const endOfTiming = block.indexOf("\n", arrow + 3);
    if (endOfTiming < 0) continue;
    const repeatedArrow = block.indexOf("-->", arrow + 3);
    const endOfToken = repeatedArrow >= 0 && repeatedArrow < endOfTiming ? repeatedArrow : endOfTiming;
    const start = block.slice(startOfTiming, arrow).match(/\S+/)?.[0];
    const end = block.slice(arrow + 3, endOfToken).match(/\S+/)?.[0];
    const cueText = cleanCueText(block.slice(endOfTiming + 1).trim());
    cues.push({ startMs: parseTime(start), endMs: parseTime(end), text: cueText });
  }
  return cues;
}

function parseJsonSubtitle(text: string): ParsedCue[] {
  const payload: unknown = JSON.parse(text);
  const nodes = collectObjects(payload);
  return nodes
    .map((node) => {
      const startMs = numberOrTime(node.startMs ?? node.startTime ?? node.start ?? node.begin);
      const durationMs = numberOrTime(node.durationMs ?? node.duration ?? node.dur);
      const endMs = numberOrTime(node.endMs ?? node.endTime ?? node.end)
        ?? (isFiniteNumber(startMs) && isFiniteNumber(durationMs) ? startMs + durationMs : null);
      const cueText = cleanCueText(readJsonCueText(node));
      return { startMs, endMs, text: cueText };
    });
}

function collectObjects(value: unknown, result: SubtitleJsonObject[] = []): SubtitleJsonObject[] {
  if (!value || typeof value !== "object") return result;
  if (!Array.isArray(value)) result.push(value as SubtitleJsonObject);
  for (const child of Object.values(value as Record<string, unknown>)) collectObjects(child, result);
  return result;
}

function readXmlTiming(document: Document): SubtitleTiming {
  const root = document.documentElement;
  const tickRate = Number(root.getAttribute("ttp:tickRate") ?? root.getAttribute("tickRate") ?? DEFAULT_TIMING.tickRate);
  const frameRate = Number(root.getAttribute("ttp:frameRate") ?? root.getAttribute("frameRate") ?? DEFAULT_TIMING.frameRate);
  return { tickRate, frameRate };
}

function readCueText(node: Element): string {
  const lines: string[] = [];

  for (const child of node.childNodes) {
    if (child.nodeName.toLowerCase() === "br") {
      lines.push("\n");
      continue;
    }

    lines.push(child.textContent ?? "");
  }

  return lines.join("").replace(/[ \t\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

function readJsonCueText(node: SubtitleJsonObject): string {
  if (Array.isArray(node.text)) return node.text.map(String).join("\n").trim();
  if (Array.isArray(node.content)) return node.content.map(String).join("\n").trim();
  return String(node.text ?? node.content ?? node.body ?? node.value ?? "").trim();
}

function parseTime(value: unknown, timing: Partial<SubtitleTiming> = {}): number | null {
  if (!value) return null;
  const input = String(value).trim();
  const tickRate = isFiniteNumber(timing.tickRate) ? timing.tickRate : DEFAULT_TIMING.tickRate;
  const frameRate = isFiniteNumber(timing.frameRate) ? timing.frameRate : DEFAULT_TIMING.frameRate;

  const offset = /^(\d+(?:\.\d+)?)(ms|[stf])?$/.exec(input);
  if (offset) {
    const value = Number(offset[1]);
    switch (offset[2]) {
      case "s": return Math.round(value * 1000);
      case "ms": return Math.round(value);
      case "t": return Math.round(value * 1000 / tickRate);
      case "f": return Math.round(value * 1000 / frameRate);
      default: return value;
    }
  }

  const match = input.match(/^(?:(\d+):)?(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!match) return null;

  const [, hours = "0", minutes, seconds, millis = "0"] = match;
  return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
    + Number(millis.padEnd(3, "0"));
}

function numberOrTime(value: unknown): number | null {
  if (value == null) return null;
  return typeof value === "number" ? value : parseTime(value);
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return Number.isFinite(value);
}

function isValidCue(cue: ParsedCue): cue is Cue {
  return isFiniteNumber(cue.startMs)
    && isFiniteNumber(cue.endMs)
    && cue.endMs > cue.startMs
    && cue.text.length > 0;
}

function dedupeCues(cues: ParsedCue[]): Cue[] {
  const seen = new Set<string>();
  let count = 0;
  for (const cue of cues) {
    if (!isValidCue(cue)) continue;
    const key = `${Math.round(cue.startMs)}:${Math.round(cue.endMs)}:${normalizeCueText(cue.text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cues[count++] = cue;
  }
  cues.length = count;
  return cues as Cue[];
}

function normalizeCueText(text: string | null | undefined): string {
  return String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 仅移除行首严格 SRT 时码及其紧邻序号，不把独立数字对白当成序号。 */
export function stripSrtMetadata(text: string): string {
  if (!text.includes("-->")) return text.trim();
  return text.replace(/^[ \t]*(?:\d+[ \t]*(?:\r?\n|[ \t]+))?\d{2}:[0-5]\d:[0-5]\d,\d{3}[ \t]+-->[ \t]+\d{2}:[0-5]\d:[0-5]\d,\d{3}(?=[ \t]|\r?$)[ \t]*(?:\r?\n)?/gm, "").trim();
}

function cleanCueText(text: string): string {
  const cleaned = stripSrtMetadata(decodeEntities(stripCueMarkup(String(text ?? ""))))
    .replace(/[ \t\f\v]+/g, " ")
    .trim();
  return collapseSubtitleLines(cleaned);
}

function collapseSubtitleLines(text: string): string {
  if (!text || typeof text !== "string") return "";
  if (!text.includes("\n")) return text.trim();
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length <= 1) return lines[0] ?? "";

  const result = [lines[0]];
  const dialogueDashPattern = /^[-–—―・]\s*/;
  const cjkCharPattern = /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

  for (let index = 1; index < lines.length; index++) {
    const prevLine = result[result.length - 1];
    const currLine = lines[index];

    if (dialogueDashPattern.test(currLine)) {
      result.push(currLine);
      continue;
    }

    const prevPlain = prevLine.replace(/\{[^|{}]+\|[^|{}]+\}/g, (match) => match.slice(1, match.indexOf("|")));
    const currPlain = currLine.replace(/\{[^|{}]+\|[^|{}]+\}/g, (match) => match.slice(1, match.indexOf("|")));
    const prevLastChar = prevPlain.slice(-1);
    const currFirstChar = currPlain.slice(0, 1);

    if (cjkCharPattern.test(prevLastChar) && cjkCharPattern.test(currFirstChar)) {
      result[result.length - 1] = prevLine + currLine;
    } else {
      result[result.length - 1] = prevLine + " " + currLine;
    }
  }

  return result.join("\n");
}

function stripCueMarkup(text: string): string {
  if (!text.includes("<")) return text;
  return text
    .replace(/<\d{2}:\d{2}:\d{2}[.,]\d{3}>/g, "")
    .replace(/<\/?[^>\n]+>/g, "");
}

function decodeEntities(text: string): string {
  if (text.includes("&")) {
    text = text
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&(?:lrm|rlm);/gi, "")
      .replace(/&#(?:x200[ef]|820[67]);/gi, "");
  }
  return text.replace(/[\u200E\u200F\u200B-\u200D\uFEFF]/g, "");
}

export { parseSubtitle, collapseSubtitleLines };
