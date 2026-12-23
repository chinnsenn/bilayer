import { decodeWireLine, encodeWireLine } from "./translation_line_contract";
import { isRecord } from "./types";

export interface NormalizedLine {
  /** 归一后的 wire 行；null 表示这一行不进入行累积器。 */
  wire: string | null;
  /** 该行是否计入归一丢弃诊断。 */
  dropped: boolean;
}

export interface NormalizedResponse {
  lines: string[];
  dropped: number;
}

// BOM 与零宽字符：模型常从复制文本带入，不属于译文正文。
const INVISIBLE = /[\uFEFF\u200B\u200C\u200D\u2060]/g;
// 只认独占一行的围栏标记（可带语言标注），不碰正文里真正的反引号。
const FENCE_OPEN = /^```[^\s`]*\s*$/;
const FENCE_CLOSE = /^```\s*$/;
// 行首列表编号：只解释行使用；期待 id 先一步匹配，避免把 "17. 译文" 的 id 当编号吃掉。
const LIST_PREFIX = /^(?:[-*•]|\d+[.)、])\s+/u;
// 行首 id 与分隔符：冒号（半角/全角）、管道或至少一个空格。
const ID_SEPARATOR = /^([^\s:：|]+?)\s*(?:[:：|]\s*|\s+)([\s\S]*)$/u;
// 成对包裹的引号/反引号；只剥一对，正文内部的标点保持原样。
const QUOTE_PAIRS: Readonly<Record<string, string>> = {
  '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』",
};

function trimmedLines(text: string): string[] {
  const lines = text.split("\n");
  let start = 0, end = lines.length;
  while (start < end && !lines[start]!.trim()) start++;
  while (end > start && !lines[end - 1]!.trim()) end--;
  return lines.slice(start, end);
}

function trimBlankLines(text: string): string {
  return trimmedLines(text).join("\n");
}

/** 只剥离一个完整的外层 Markdown 围栏；不修改围栏内的正文。 */
function stripOuterFence(text: string): string {
  const lines = trimmedLines(text);
  if (lines.length < 2 || !FENCE_OPEN.test(lines[0]!.trim())) return lines.join("\n");
  if (!FENCE_CLOSE.test(lines[lines.length - 1]!.trim())) return lines.join("\n");
  return trimBlankLines(lines.slice(1, -1).join("\n"));
}

/** 只剥包裹在整段译文外层的引号/反引号和 markdown 粗体；正文内部标点不动。 */
function unwrapText(text: string): string {
  let value = text.trim();
  for (let round = 0; round < 2; round++) {
    if (value.length > 4 && value.startsWith("**") && value.endsWith("**")) {
      value = value.slice(2, -2).trim();
      continue;
    }
    const open = value[0];
    const close = value[value.length - 1];
    const expected = open === undefined ? undefined : QUOTE_PAIRS[open];
    if (value.length > 2 && expected !== undefined && expected === close) {
      value = value.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return value;
}

/** 行首 token 命中期待 id 时拆出译文；句末编号点只作为编号剥掉。 */
function matchExpectedId(line: string, expectedIds: ReadonlySet<string>): { id: string; text: string } | null {
  const match = ID_SEPARATOR.exec(line);
  if (!match) return null;
  const id = match[1]!.replace(/[.)、]+$/u, "");
  if (!expectedIds.has(id)) return null;
  return { id, text: unwrapText(match[2]!.trim()) };
}

/** 整体 JSON 包装：数组 / items / translations / 单对象 / 以期待 id 为键的映射；只认期待 id，按期待顺序产出。 */
function extractJsonLines(text: string, expectedIds: ReadonlySet<string>): NormalizedResponse | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  // items / translations 既可能是行数组，也可能是 { "<id>": "<译文>" } 映射；分别收集后统一按 id 投影。
  const rows: unknown[] = [];
  let idMap: Record<string, unknown> | undefined;
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) { rows.push(...value); return; }
    if (!isRecord(value)) return;
    for (const key of ["items", "translations"]) {
      const nested = value[key];
      if (Array.isArray(nested) || isRecord(nested)) { collect(nested); return; }
    }
    // 任一键命中期待 id 即按映射处理：未知键计入丢弃，不与单行对象混淆。
    if (Object.keys(value).some((key) => expectedIds.has(key))) { idMap = value; return; }
    rows.push(value);
  };
  collect(parsed);
  const byId = new Map<string, string>();
  if (idMap !== undefined) {
    for (const [id, rawText] of Object.entries(idMap)) {
      if (!expectedIds.has(id) || typeof rawText !== "string" || !rawText.trim()) continue;
      byId.set(id, rawText);
    }
  } else {
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const rawId = row.id ?? row.index ?? row.ID;
      const rawText = row.text ?? row.translation ?? row.target;
      if ((typeof rawId !== "string" && typeof rawId !== "number") || typeof rawText !== "string") continue;
      const id = String(rawId);
      if (!expectedIds.has(id) || byId.has(id) || !rawText.trim()) continue;
      byId.set(id, rawText);
    }
  }
  if (!byId.size) return null;
  const lines: string[] = [];
  // Set 保留期待 id 的输入顺序，与提示词第 7 条一致。
  for (const id of expectedIds) {
    const value = byId.get(id);
    if (value !== undefined) lines.push(encodeWireLine(id, unwrapText(value)));
  }
  const candidates = idMap !== undefined ? Object.keys(idMap).length : rows.length;
  return { lines, dropped: candidates - lines.length };
}

/** 单行归一：拒绝粘连的 TAB 行，保留正常 TAB 行，并兼容替代分隔符。 */
export function normalizeResponseLine(line: string, expectedIds: ReadonlySet<string>): NormalizedLine {
  const leadingTrimmed = line.replace(INVISIBLE, "").trimStart();
  const cleaned = leadingTrimmed.trimEnd();
  if (!cleaned) return { wire: null, dropped: false };
  if (FENCE_OPEN.test(cleaned) || FENCE_CLOSE.test(cleaned)) return { wire: null, dropped: false };
  const separator = leadingTrimmed.indexOf("\t");
  const nextTab = separator > 0 ? leadingTrimmed.indexOf("\t", separator + 1) : -1;
  if (nextTab >= 0) {
    // 只有紧邻实际 TAB 的完整期待 id 才会把正文换行判为粘连记录。
    let idStart = -1;
    for (let index = separator + 1; index < leadingTrimmed.length; index++) {
      if (leadingTrimmed[index] === "\\" && leadingTrimmed[index + 1] === "n") {
        idStart = index + 2;
        index++;
      } else if (leadingTrimmed[index] === "\t") {
        if (idStart >= 0 && expectedIds.has(leadingTrimmed.slice(idStart, index))) {
          return { wire: null, dropped: true };
        }
        idStart = -1;
      }
    }
  }
  // 既有 tab 合同不动：未知 id 仍交给累积器记 unknown_id。
  if (decodeWireLine(cleaned)) return { wire: cleaned, dropped: false };
  const direct = matchExpectedId(cleaned, expectedIds);
  if (direct) return { wire: encodeWireLine(direct.id, direct.text), dropped: false };
  const withoutList = cleaned.replace(LIST_PREFIX, "");
  if (withoutList !== cleaned) {
    const listed = matchExpectedId(withoutList, expectedIds);
    if (listed) return { wire: encodeWireLine(listed.id, listed.text), dropped: false };
  }
  return { wire: null, dropped: true };
}

/** 整段响应归一：去 BOM/零宽、统一换行、去首尾空行与一个外层围栏，再识别整体 JSON 或逐行归一。 */
export function normalizeResponseText(raw: string, expectedIds: ReadonlySet<string>): NormalizedResponse {
  const fenced = stripOuterFence(trimBlankLines(raw.replace(INVISIBLE, "").replace(/\r\n?/g, "\n")));
  const json = extractJsonLines(fenced, expectedIds);
  if (json) return json;
  const lines: string[] = [];
  let dropped = 0;
  for (const line of fenced.split("\n")) {
    const normalized = normalizeResponseLine(line, expectedIds);
    if (normalized.wire !== null) lines.push(normalized.wire);
    else if (normalized.dropped) dropped++;
  }
  return { lines, dropped };
}
