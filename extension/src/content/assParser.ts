// [INPUT]: 无外部运行依赖，纯字符串输入。
// [OUTPUT]: 导出 isAssSubtitle、parseAssSubtitle 与 ParsedAssCue 类型。
// [POS]: content/subtitleParser.ts 的 ASS/SSA 字幕格式解析器，服务于 Crunchyroll 等动画平台扩站。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export interface ParsedAssCue {
  startMs: number | null;
  endMs: number | null;
  text: string;
}

const DEFAULT_START_INDEX = 1;
const DEFAULT_END_INDEX = 2;
const DEFAULT_TEXT_INDEX = 9;

export function isAssSubtitle(text: string, contentType = ""): boolean {
  const lowerType = contentType.toLowerCase();
  if (lowerType.includes("x-ssa") || lowerType.includes("x-ass") || lowerType.includes("text/ass") || lowerType.includes("text/ssa")) {
    return true;
  }
  const trimmed = text.trimStart();
  if (/^\[script info\]/i.test(trimmed)) return true;
  return /\[events\]/i.test(trimmed) && /\r?\ndialogue:/i.test(trimmed);
}

export function parseAssSubtitle(text: string): ParsedAssCue[] {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let inEvents = false;
  let startIndex = DEFAULT_START_INDEX;
  let endIndex = DEFAULT_END_INDEX;
  let textIndex = DEFAULT_TEXT_INDEX;
  const cues: ParsedAssCue[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(";")) continue;

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      inEvents = /^\[events\]$/i.test(trimmed);
      continue;
    }
    if (!inEvents) continue;

    if (/^format:/i.test(trimmed)) {
      const fields = trimmed
        .slice(7)
        .split(",")
        .map((field) => field.trim().toLowerCase());
      const nextStart = fields.indexOf("start");
      const nextEnd = fields.indexOf("end");
      const nextText = fields.indexOf("text");
      if (nextStart >= 0 && nextEnd >= 0 && nextText >= 0) {
        startIndex = nextStart;
        endIndex = nextEnd;
        textIndex = nextText;
      }
      continue;
    }

    if (!/^dialogue:/i.test(trimmed)) continue;
    const body = trimmed.slice(9).trimStart();
    const parts = splitDialogueColumns(body, textIndex);
    if (!parts) continue;

    const startMs = parseAssTimestamp(parts[startIndex]);
    const endMs = parseAssTimestamp(parts[endIndex]);
    const cleaned = stripAssOverrides(parts[textIndex]);
    if (!cleaned) continue;
    cues.push({ startMs, endMs, text: cleaned });
  }

  return cues;
}

function splitDialogueColumns(body: string, textIndex: number): string[] | null {
  const columns: string[] = [];
  let cursor = 0;
  for (let i = 0; i < textIndex; i += 1) {
    const comma = body.indexOf(",", cursor);
    if (comma < 0) return null;
    columns.push(body.slice(cursor, comma).trim());
    cursor = comma + 1;
  }
  columns.push(body.slice(cursor));
  return columns;
}

function parseAssTimestamp(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = /^(\d+):([0-5]\d):([0-5]\d)[.,](\d{1,3})$/.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4];
  const millis = fraction.length === 1
    ? Number(fraction) * 100
    : fraction.length === 2
      ? Number(fraction) * 10
      : Number(fraction);
  return (hours * 3600 + minutes * 60 + seconds) * 1000 + millis;
}

/** 剥离 ASS 覆盖标签，跳过绘图模式（\p1+）下的矢量路径命令。 */
function stripAssOverrides(raw: string): string {
  let result = "";
  let drawingMode = false;
  let index = 0;
  while (index < raw.length) {
    if (raw[index] === "{") {
      const close = raw.indexOf("}", index + 1);
      if (close < 0) break;
      const tagBlock = raw.slice(index + 1, close);
      const pTags = tagBlock.match(/\\p(\d+)/gi);
      if (pTags) {
        const last = pTags[pTags.length - 1];
        drawingMode = Number(last.slice(2)) > 0;
      }
      index = close + 1;
      continue;
    }
    const nextBrace = raw.indexOf("{", index);
    const segment = nextBrace < 0 ? raw.slice(index) : raw.slice(index, nextBrace);
    if (!drawingMode) result += segment;
    index = nextBrace < 0 ? raw.length : nextBrace;
  }
  return result
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}
