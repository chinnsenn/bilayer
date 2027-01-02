/**
 * [INPUT]: 依赖 translation_line_contract 的 wire 编解码与字节上限常量，以及 types 的 isRecord。
 * [OUTPUT]: 导出 createResponseExtractor 流式按序哨兵状态机提取器、normalizeResponseLine 与 normalizeResponseText。
 * [POS]: background 翻译响应归一边界；块执行器、测试连接 Probe 与基准校验共用同一提取链。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import {
  decodeWireLine,
  encodeWireLine,
  MAX_WIRE_CARRY_BYTES,
  MAX_WIRE_LINE_BYTES,
  type LineParserTermination,
} from "./translation_line_contract";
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

export type ResponseExtractEvent =
  | { kind: "wire"; wire: string }
  | { kind: "merged_line"; id?: string }
  | { kind: "missing_line"; id?: string }
  | { kind: "duplicate_sentinel"; id: string }
  | { kind: "dropped" }
  | { kind: "json_fallback"; dropped: number };

export interface ResponseExtractStep {
  events: ResponseExtractEvent[];
  terminated: boolean;
  reason?: LineParserTermination;
}

export interface ResponseExtractorOptions {
  maxLineBytes?: number;
  maxCarryBytes?: number;
  /** 整块全部编号（如补译时传入整块 expectedIds），仅用作边界截断而不接收。 */
  boundaryIds?: readonly string[];
}

export interface ResponseExtractor {
  push(chunk: string): ResponseExtractStep;
  finish(): ResponseExtractStep;
}

type FallbackDecision =
  | { kind: "wire"; wire: string }
  | { kind: "merged_line"; id?: string }
  | { kind: "dropped" }
  | { kind: "ignore" };

interface SentinelToken {
  token: string;
  index: number;
  id: string;
}

interface SentinelMatch {
  pos: number;
  end: number;
  index: number;
  id: string;
  outOfScope?: boolean;
}

interface PendingSentinel {
  index: number;
  id: string;
  text: string;
  sealed?: boolean;
}

const UTF8_ENCODER = new TextEncoder();
// BOM 与零宽字符：模型常从复制文本带入，不属于译文正文。
const INVISIBLE = /[\uFEFF\u200B\u200C\u200D\u2060]/g;
// 只认独占一行的围栏标记（可带语言标注），不碰正文里真正的反引号。
const FENCE_OPEN = /^```[^\s`]*\s*$/;
const FENCE_CLOSE = /^```\s*$/;
// 行首列表编号：只解释行使用；期待 id 先一步匹配，避免把 "17. 译文" 的 id 当编号吃掉。
const LIST_PREFIX = /^(?:[-*•]|\d+[.)、])\s+/u;
// 行首 id 与分隔符：冒号（半角/全角）、管道或至少一个空格。
const ID_SEPARATOR = /^([^\s:：|]+?)\s*(?:[:：|]\s*|\s+)([\s\S]*)$/u;
// 哨兵紧跟后的可选标点分隔符（模型有时会写 [[1]]: 你好 或 <c1> | 你好）。
const LEADING_SENTINEL_SEPARATOR = /^[\s\t:：|]+/u;
// 紧贴下一个哨兵之前可能属于列表项的前缀（例如 "\n- "、"\n1. "）。
const TRAILING_LIST_PREFIX = /\n(?:[-*•]|\d+[.)、])\s*$/u;
// 末尾独立行 Markdown 闭围栏。
const TRAILING_FENCE_CLOSE = /\n?\s*```\s*$/;
// 纯数字判定。
const DIGITS_ONLY = /^\d+$/;
// token 边界：空白或标点。
const BOUNDARY_CHAR = /[\s\p{P}]/u;
// 明确的记录分隔符：纯数字仅剩一个后续 id 时要求紧邻这些字符才判粘连。
const EXPLICIT_RECORD_SEP = /[\t:：|;；]/;
// 数字枚举/区间连接符与日期/时间/量词后缀：避免把 "12 今天 13、14、15 号都行。" 误判为粘连。
const NUMERIC_LIST_SEP_BEFORE = /[、,，/／\-~～至到和与跟]/;
const NUMERIC_LIST_SEP_AFTER = /[、,，/／\-~～]/;
const NUMERIC_UNIT_SUFFIX = /^(?:号|日|月|年|点|分|秒|天|周|个|岁|次|遍|名|位|人|元|块|毛|折|倍|%|％|度|米|厘米|公里|克|千克|斤|小时|分钟|秒钟)/;
const SENTENCE_END_BEFORE_ID = /[.!?。！？…]["'”’」』）)]*\s+$/;
const MULTI_SPACE_BEFORE_ID = /[ \t]{2,}$/;
// 未知 [[...]] 边界哨兵：非闭合标记，最多 64 字符。
const UNKNOWN_BRACKET_SENTINEL = /\[\[([^\[\]\/\r\n][^\[\]\r\n]{0,63})\]\]/g;
// 思考标签（大小写不敏感）。
const THINK_OPEN = /<think(?:\s[^>]*)?>/i;
const THINK_CLOSE = /<\/think\s*>/i;
const THINK_PREFIX_MAX_LEN = 128;
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;
// 成对包裹的引号/反引号；只剥一对，正文内部的标点保持原样。
const QUOTE_PAIRS: Readonly<Record<string, string>> = {
  '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』",
};

function byteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function trimmedLines(text: string): string[] {
  const lines = text.split("\n");
  let start = 0;
  let end = lines.length;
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

function isBoundaryChar(ch: string | undefined): boolean {
  return ch === undefined || BOUNDARY_CHAR.test(ch);
}

function isNumericListOrUnit(body: string, found: number, idLen: number, before: string | undefined, after: string | undefined): boolean {
  if (before !== undefined && NUMERIC_LIST_SEP_BEFORE.test(before)) return true;
  if (after !== undefined && NUMERIC_LIST_SEP_AFTER.test(after)) return true;
  const tail = body.slice(found + idLen).replace(/^[ \t]+/, "");
  return NUMERIC_UNIT_SUFFIX.test(tail);
}

function hasStrongRecordBoundary(body: string, found: number, idLen: number, before: string | undefined, after: string | undefined): boolean {
  if (before !== undefined && EXPLICIT_RECORD_SEP.test(before)) return true;
  if (after !== undefined && EXPLICIT_RECORD_SEP.test(after)) return true;
  const head = body.slice(0, found);
  return SENTENCE_END_BEFORE_ID.test(head) || MULTI_SPACE_BEFORE_ID.test(head);
}

/** 在正文从 from 起查找处于 token 边界的精确 id。 */
function findBoundedId(body: string, id: string, from: number, requireRecordSep: boolean): number {
  const numeric = DIGITS_ONLY.test(id);
  let pos = from;
  while (pos <= body.length - id.length) {
    const found = body.indexOf(id, pos);
    if (found < 0) return -1;
    const before = found === 0 ? undefined : body[found - 1];
    const after = found + id.length >= body.length ? undefined : body[found + id.length];
    if (isBoundaryChar(before) && isBoundaryChar(after)) {
      if (numeric && isNumericListOrUnit(body, found, id.length, before, after)) {
        pos = found + 1;
        continue;
      }
      if (!requireRecordSep || hasStrongRecordBoundary(body, found, id.length, before, after)) {
        return found + id.length;
      }
    }
    pos = found + 1;
  }
  return -1;
}

/** 后备路径同行粘连判定：拦截剩余全部 id 按序出现，或下一期待 id 以明确记录边界紧随其后。 */
function hasMergedFallbackIds(body: string, currentId: string, orderedIds: readonly string[]): boolean {
  const currentIndex = orderedIds.indexOf(currentId);
  if (currentIndex < 0) return false;
  const remaining = orderedIds.slice(currentIndex + 1);
  if (remaining.length === 0) return false;
  const nextId = remaining[0]!;
  if (findBoundedId(body, nextId, 0, DIGITS_ONLY.test(nextId)) >= 0) {
    if (remaining.length === 1 || !DIGITS_ONLY.test(nextId)) return true;
    // 4 条批处理中前两条挤在一行（"12 第一句。 13 第二句。"）：检查是否具备句末/分隔符强边界。
    let pos = 0;
    while (pos <= body.length - nextId.length) {
      const found = body.indexOf(nextId, pos);
      if (found < 0) break;
      const before = found === 0 ? undefined : body[found - 1];
      const after = found + nextId.length >= body.length ? undefined : body[found + nextId.length];
      if (isBoundaryChar(before) && isBoundaryChar(after)
        && !isNumericListOrUnit(body, found, nextId.length, before, after)
        && hasStrongRecordBoundary(body, found, nextId.length, before, after)) {
        return true;
      }
      pos = found + 1;
    }
  }
  if (remaining.length === 1) return false;
  const singleNumeric = false;
  let cursor = 0;
  for (const id of remaining) {
    const end = findBoundedId(body, id, cursor, singleNumeric);
    if (end < 0) return false;
    cursor = end;
  }
  return true;
}

/** 整体 JSON 包装：数组 / items / translations / 单对象 / 以期待 id 为键的映射；只认期待 id，按期待顺序产出。 */
function extractJsonLines(text: string, expectedIds: ReadonlySet<string>): NormalizedResponse | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  const rows: unknown[] = [];
  let idMap: Record<string, unknown> | undefined;
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) { rows.push(...value); return; }
    if (!isRecord(value)) return;
    for (const key of ["items", "translations"]) {
      const nested = value[key];
      if (Array.isArray(nested) || isRecord(nested)) { collect(nested); return; }
    }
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
  for (const id of expectedIds) {
    const value = byId.get(id);
    if (value !== undefined) lines.push(encodeWireLine(id, unwrapText(value)));
  }
  const candidates = idMap !== undefined ? Object.keys(idMap).length : rows.length;
  return { lines, dropped: candidates - lines.length };
}

/** 单行后备解析：拦截粘连的 TAB 与替代分隔符行，保留正常 TAB 行并兼容空格/冒号/管道分隔。 */
function normalizeFallbackLine(
  line: string,
  orderedIds: readonly string[],
  expectedSet: ReadonlySet<string>,
): FallbackDecision {
  const leadingTrimmed = line.replace(INVISIBLE, "").trimStart();
  const cleaned = leadingTrimmed.trimEnd();
  if (!cleaned) return { kind: "ignore" };
  if (FENCE_OPEN.test(cleaned) || FENCE_CLOSE.test(cleaned)) return { kind: "ignore" };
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
        if (idStart >= 0 && expectedSet.has(leadingTrimmed.slice(idStart, index))) {
          return { kind: "merged_line", id: leadingTrimmed.slice(0, separator) };
        }
        idStart = -1;
      }
    }
  }
  const decoded = decodeWireLine(cleaned);
  if (decoded) {
    if (expectedSet.has(decoded.id) && hasMergedFallbackIds(decoded.text, decoded.id, orderedIds)) {
      return { kind: "merged_line", id: decoded.id };
    }
    return { kind: "wire", wire: cleaned };
  }
  const direct = matchExpectedId(cleaned, expectedSet);
  if (direct) {
    if (hasMergedFallbackIds(direct.text, direct.id, orderedIds)) {
      return { kind: "merged_line", id: direct.id };
    }
    return { kind: "wire", wire: encodeWireLine(direct.id, direct.text) };
  }
  const withoutList = cleaned.replace(LIST_PREFIX, "");
  if (withoutList !== cleaned) {
    const listed = matchExpectedId(withoutList, expectedSet);
    if (listed) {
      if (hasMergedFallbackIds(listed.text, listed.id, orderedIds)) {
        return { kind: "merged_line", id: listed.id };
      }
      return { kind: "wire", wire: encodeWireLine(listed.id, listed.text) };
    }
  }
  return { kind: "dropped" };
}

function cleanSentinelText(raw: string, id: string, isTail: boolean): string {
  let value = raw.replace(INVISIBLE, "").replace(/\r\n?/g, "\n");
  value = value.replace(LEADING_SENTINEL_SEPARATOR, "");
  // 去掉闭合标签 </id> 与 [[/id]] 及其后残留内容。
  const escapedId = id.replace(REGEXP_SPECIAL, "\\$&");
  const closingTag = new RegExp(`(?:\\[\\[\\s*\\/\\s*${escapedId}\\s*\\]\\]|<\\s*\\/\\s*${escapedId}\\s*>)`, "i");
  const closeMatch = closingTag.exec(value);
  if (closeMatch) value = value.slice(0, closeMatch.index);
  if (isTail) {
    const lines = value.split("\n");
    let start = 0;
    while (start < lines.length && !lines[start]!.trim()) start++;
    const kept: string[] = [];
    for (let i = start; i < lines.length; i++) {
      const line = lines[i]!;
      // 最后一条遇到空行或围栏行即截断，丢弃末尾说明。
      if (!line.trim() || /^\s*```/.test(line)) break;
      kept.push(line);
    }
    value = kept.join("\n").replace(TRAILING_FENCE_CLOSE, "").trimEnd();
  } else {
    value = value.trimEnd();
    value = value.replace(TRAILING_LIST_PREFIX, "").trimEnd();
  }
  // 哨兵路径保留对话引号（如 「行くぞ」）。
  return value.trim();
}

function partialTagPrefixLength(text: string, target: string): number {
  const lt = text.lastIndexOf("<");
  if (lt < 0) return 0;
  const suffix = text.slice(lt);
  if (suffix.length > THINK_PREFIX_MAX_LEN) return 0;
  const lower = suffix.toLowerCase();
  if (target.startsWith(lower)) return suffix.length;
  if (target === "<think" && lower.startsWith("<think") && !suffix.includes(">")) return suffix.length;
  if (target === "</think" && lower.startsWith("</think") && !suffix.includes(">")) return suffix.length;
  return 0;
}

function unknownBracketPrefixLength(text: string): number {
  const openDouble = text.lastIndexOf("[[");
  if (openDouble >= 0) {
    const suffix = text.slice(openDouble);
    if (suffix.length <= 68 && !suffix.includes("]]") && !suffix.includes("\n") && !suffix.includes("\r")) {
      return suffix.length;
    }
  }
  return text.endsWith("[") ? 1 : 0;
}

/**
 * 构建流式按序哨兵状态机提取器：
 * - 提取前流式跳过 `<think>...</think>` 思考过程；
 * - 优先识别 `[[id]]` 与 `<id>` 自定界哨兵，按滞后 1 条规则确认上屏；
 * - 整块全部编号与未知 `[[...]]` 均作边界，只接收本次期待的编号；
 * - 跳号或结尾缺号发 `missing_line` 拒收；重复哨兵发 `duplicate_sentinel` 并封口前条等待下一编号确认；
 * - 首个完整内容无哨兵时自动退回逐行后备解析，并拦截同行粘连（不误伤枚举与量词）；
 * - 流结束且 0 产出时尝试一次整段 JSON 回退。
 */
export function createResponseExtractor(
  expectedIds: Iterable<string>,
  options: ResponseExtractorOptions = {},
): ResponseExtractor {
  const maxLineBytes = options.maxLineBytes ?? MAX_WIRE_LINE_BYTES;
  const maxCarryBytes = options.maxCarryBytes ?? MAX_WIRE_CARRY_BYTES;

  const orderedIds: string[] = [];
  const expectedSet = new Set<string>();
  for (const id of expectedIds) {
    if (!expectedSet.has(id)) {
      expectedSet.add(id);
      orderedIds.push(id);
    }
  }
  const extraBoundaryIds: string[] = [];
  const boundarySeen = new Set<string>(expectedSet);
  for (const id of options.boundaryIds ?? []) {
    if (!boundarySeen.has(id)) {
      boundarySeen.add(id);
      extraBoundaryIds.push(id);
    }
  }

  // 纯字面量前缀表：支持 [[id]] 与 <id>，仅按 [ 与 < 触发比对，杜绝正则回溯。
  const tokens: SentinelToken[] = [];
  const tokensByFirstChar = new Map<string, SentinelToken[]>();
  let maxTokenLen = 0;
  const registerToken = (token: string, index: number, id: string) => {
    const entry: SentinelToken = { token, index, id };
    tokens.push(entry);
    if (token.length > maxTokenLen) maxTokenLen = token.length;
    const first = token[0]!;
    let bucket = tokensByFirstChar.get(first);
    if (!bucket) tokensByFirstChar.set(first, bucket = []);
    bucket.push(entry);
  };
  orderedIds.forEach((id, index) => {
    registerToken(`[[${id}]]`, index, id);
    registerToken(`<${id}>`, index, id);
  });
  extraBoundaryIds.forEach((id) => {
    registerToken(`[[${id}]]`, -1, id);
    registerToken(`<${id}>`, -1, id);
  });
  // 同首字符按长度降序，避免短前缀抢先命中。
  for (const bucket of tokensByFirstChar.values()) {
    bucket.sort((a, b) => b.token.length - a.token.length);
  }

  const findNextSentinel = (text: string, from = 0, includeUnknownBracket = false): SentinelMatch | null => {
    let best: SentinelMatch | null = null;
    for (let i = from; i < text.length; i++) {
      const bucket = tokensByFirstChar.get(text[i]!);
      if (!bucket) continue;
      for (const candidate of bucket) {
        if (text.startsWith(candidate.token, i)) {
          // 在 undecided 模式中跳过越界编号，避免无关文本误入 sentinel 模式。
          if (!includeUnknownBracket && candidate.index < 0) continue;
          best = {
            pos: i,
            end: i + candidate.token.length,
            index: candidate.index,
            id: candidate.id,
            ...(candidate.index < 0 ? { outOfScope: true } : {}),
          };
          break;
        }
      }
      if (best) break;
    }
    if (!includeUnknownBracket) return best;
    UNKNOWN_BRACKET_SENTINEL.lastIndex = from;
    const unknown = UNKNOWN_BRACKET_SENTINEL.exec(text);
    if (unknown && (!best || unknown.index < best.pos)) {
      const candidateId = unknown[1]!;
      const knownIndex = expectedSet.has(candidateId) ? orderedIds.indexOf(candidateId) : -1;
      return {
        pos: unknown.index,
        end: unknown.index + unknown[0].length,
        index: knownIndex,
        id: candidateId,
        ...(knownIndex < 0 ? { outOfScope: true } : {}),
      };
    }
    return best;
  };

  /** 计算缓冲区末尾可能构成某个哨兵真前缀的最大保留长度。 */
  const trailingPrefixLength = (text: string, includeUnknownBracket = false): number => {
    let keep = 0;
    if (text && maxTokenLen > 1) {
      const maxCheck = Math.min(text.length, maxTokenLen - 1);
      for (let len = maxCheck; len > 0; len--) {
        const suffix = text.slice(text.length - len);
        const bucket = tokensByFirstChar.get(suffix[0]!);
        if (!bucket) continue;
        for (const candidate of bucket) {
          if (candidate.token.length > len && candidate.token.startsWith(suffix)) {
            keep = len;
            break;
          }
        }
        if (keep > 0) break;
      }
    }
    if (includeUnknownBracket) {
      const unknownKeep = unknownBracketPrefixLength(text);
      if (unknownKeep > keep) keep = unknownKeep;
    }
    return keep;
  };

  let inThink = false;
  let thinkCarry = "";
  const stripThinkChunks = (chunk: string, isFinal: boolean): string => {
    thinkCarry += chunk;
    let out = "";
    while (thinkCarry.length > 0) {
      if (inThink) {
        const close = THINK_CLOSE.exec(thinkCarry);
        if (!close) {
          const keep = isFinal ? 0 : partialTagPrefixLength(thinkCarry, "</think");
          thinkCarry = keep > 0 ? thinkCarry.slice(thinkCarry.length - keep) : "";
          break;
        }
        thinkCarry = thinkCarry.slice(close.index + close[0].length);
        inThink = false;
      } else {
        const open = THINK_OPEN.exec(thinkCarry);
        if (!open) {
          const keep = isFinal ? 0 : partialTagPrefixLength(thinkCarry, "<think");
          out += keep > 0 ? thinkCarry.slice(0, thinkCarry.length - keep) : thinkCarry;
          thinkCarry = keep > 0 ? thinkCarry.slice(thinkCarry.length - keep) : "";
          break;
        }
        out += thinkCarry.slice(0, open.index);
        thinkCarry = thinkCarry.slice(open.index + open[0].length);
        inThink = true;
      }
    }
    return out;
  };

  let mode: "undecided" | "sentinel" | "fallback" = "undecided";
  let carry = "";
  let pending: PendingSentinel | null = null;
  let discarding = false;
  const seenIndices = new Set<number>();
  let emittedWireCount = 0;
  let rawText = "";
  let ended = false;
  let terminationReason: LineParserTermination | undefined;

  const terminate = (reason: LineParserTermination, events: ResponseExtractEvent[]): ResponseExtractStep => {
    ended = true;
    terminationReason = reason;
    return { events, terminated: true, reason };
  };

  const emitFallbackDecision = (decision: FallbackDecision, events: ResponseExtractEvent[]): void => {
    if (decision.kind === "wire") {
      events.push({ kind: "wire", wire: decision.wire });
      emittedWireCount++;
    } else if (decision.kind === "merged_line") {
      events.push({ kind: "merged_line", ...(decision.id === undefined ? {} : { id: decision.id }) });
    } else if (decision.kind === "dropped") {
      events.push({ kind: "dropped" });
    }
  };

  const confirmPending = (isTail: boolean, events: ResponseExtractEvent[]): void => {
    if (!pending) return;
    const cleaned = cleanSentinelText(pending.text, pending.id, isTail);
    if (cleaned) {
      events.push({ kind: "wire", wire: encodeWireLine(pending.id, cleaned) });
      emittedWireCount++;
    }
    pending = null;
  };

  const appendPendingText = (chunk: string, events: ResponseExtractEvent[]): boolean => {
    if (!pending || pending.sealed || discarding || !chunk) return true;
    pending.text += chunk;
    if (byteLength(pending.text) > maxLineBytes) {
      terminate("line_too_large", events);
      return false;
    }
    return true;
  };

  const handleSentinelHit = (match: SentinelMatch, events: ResponseExtractEvent[]): void => {
    // 越界或未知哨兵：仅作为边界，丢弃其后文本。
    if (match.outOfScope || match.index < 0) {
      discarding = true;
      if (pending !== null) {
        if (pending.index === orderedIds.length - 1) {
          confirmPending(false, events);
        } else {
          pending.sealed = true;
        }
      }
      return;
    }
    // 编号重复：不立刻拒收前一条，封口等待其下一个编号到了再确认。
    if (seenIndices.has(match.index)) {
      events.push({ kind: "duplicate_sentinel", id: match.id });
      discarding = true;
      if (pending !== null) pending.sealed = true;
      return;
    }
    discarding = false;
    if (pending === null) {
      seenIndices.add(match.index);
      pending = { index: match.index, id: match.id, text: "" };
      return;
    }
    if (match.index === pending.index + 1) {
      confirmPending(false, events);
      seenIndices.add(match.index);
      pending = { index: match.index, id: match.id, text: "" };
      return;
    }
    if (match.index > pending.index + 1) {
      // 中间跳号：发专用 missing_line 事件，拒收上一条并继续向后恢复。
      events.push({ kind: "missing_line", id: pending.id });
      seenIndices.add(match.index);
      pending = { index: match.index, id: match.id, text: "" };
      return;
    }
    // 乱序且未见过的哨兵：边界不可信，拒收上一条并丢弃当前冲突。
    events.push({ kind: "merged_line", id: pending.id });
    pending = null;
    discarding = true;
  };

  const consumeSentinel = (isFinal: boolean, events: ResponseExtractEvent[]): boolean => {
    while (carry.length > 0) {
      const hit = findNextSentinel(carry, 0, true);
      if (!hit) {
        const keep = isFinal ? 0 : trailingPrefixLength(carry, true);
        const safe = carry.slice(0, carry.length - keep);
        carry = carry.slice(carry.length - keep);
        if (safe) {
          if (pending !== null && !pending.sealed && !discarding) {
            if (!appendPendingText(safe, events)) return false;
          } else if (!discarding) {
            const nonEmpty = safe.split("\n").some((line) => {
              const t = line.trim();
              return t && !FENCE_OPEN.test(t) && !FENCE_CLOSE.test(t);
            });
            if (nonEmpty) events.push({ kind: "dropped" });
          }
        }
        break;
      }
      const before = carry.slice(0, hit.pos);
      carry = carry.slice(hit.end);
      if (before) {
        if (pending !== null && !pending.sealed && !discarding) {
          if (!appendPendingText(before, events)) return false;
        } else if (!discarding) {
          const nonEmpty = before.split("\n").some((line) => {
            const t = line.trim();
            return t && !FENCE_OPEN.test(t) && !FENCE_CLOSE.test(t);
          });
          if (nonEmpty) events.push({ kind: "dropped" });
        }
      }
      handleSentinelHit(hit, events);
    }
    if (!isFinal && byteLength(carry) > maxCarryBytes) {
      terminate("carry_too_large", events);
      return false;
    }
    return true;
  };

  const consumeFallback = (isFinal: boolean, events: ResponseExtractEvent[]): boolean => {
    while (true) {
      const boundary = carry.indexOf("\n");
      if (boundary < 0) break;
      const line = carry.slice(0, boundary);
      carry = carry.slice(boundary + 1);
      const normalized = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (byteLength(normalized) > maxLineBytes) {
        terminate("line_too_large", events);
        return false;
      }
      emitFallbackDecision(normalizeFallbackLine(normalized, orderedIds, expectedSet), events);
    }
    if (isFinal && carry) {
      const normalized = carry.endsWith("\r") ? carry.slice(0, -1) : carry;
      carry = "";
      if (byteLength(normalized) > maxLineBytes) {
        terminate("line_too_large", events);
        return false;
      }
      emitFallbackDecision(normalizeFallbackLine(normalized, orderedIds, expectedSet), events);
      return true;
    }
    if (!isFinal && byteLength(carry) > maxCarryBytes) {
      terminate("carry_too_large", events);
      return false;
    }
    return true;
  };

  const consumeUndecided = (isFinal: boolean, events: ResponseExtractEvent[]): boolean => {
    while (mode === "undecided") {
      const newlineAt = carry.indexOf("\n");
      if (newlineAt >= 0) {
        const line = carry.slice(0, newlineAt);
        const normalized = line.endsWith("\r") ? line.slice(0, -1) : line;
        if (byteLength(normalized) > maxLineBytes) {
          terminate("line_too_large", events);
          return false;
        }
        // 只在当前行内查找哨兵，避免无哨兵长流下反复扫描整块 carry 造成 O(N^2)。
        const lineSentinel = findNextSentinel(normalized, 0);
        if (lineSentinel !== null) {
          const prefix = normalized.slice(0, lineSentinel.pos).trim();
          if (prefix && !FENCE_OPEN.test(prefix) && !FENCE_CLOSE.test(prefix)) {
            events.push({ kind: "dropped" });
          }
          carry = carry.slice(lineSentinel.end);
          mode = "sentinel";
          handleSentinelHit(lineSentinel, events);
          return consumeSentinel(isFinal, events);
        }
        carry = carry.slice(newlineAt + 1);
        const decision = normalizeFallbackLine(normalized, orderedIds, expectedSet);
        if (decision.kind === "wire") {
          mode = "fallback";
          emitFallbackDecision(decision, events);
          return consumeFallback(isFinal, events);
        }
        emitFallbackDecision(decision, events);
        continue;
      }
      const sentinelHit = findNextSentinel(carry, 0);
      if (sentinelHit !== null) {
        const prefix = carry.slice(0, sentinelHit.pos).trim();
        if (prefix && !FENCE_OPEN.test(prefix) && !FENCE_CLOSE.test(prefix)) {
          events.push({ kind: "dropped" });
        }
        carry = carry.slice(sentinelHit.end);
        mode = "sentinel";
        handleSentinelHit(sentinelHit, events);
        return consumeSentinel(isFinal, events);
      }
      if (isFinal) {
        if (carry) {
          const normalized = carry.endsWith("\r") ? carry.slice(0, -1) : carry;
          carry = "";
          if (byteLength(normalized) > maxLineBytes) {
            terminate("line_too_large", events);
            return false;
          }
          emitFallbackDecision(normalizeFallbackLine(normalized, orderedIds, expectedSet), events);
        }
        return true;
      }
      if (byteLength(carry) > maxCarryBytes) {
        terminate("carry_too_large", events);
        return false;
      }
      return true;
    }
    return true;
  };

  const feedNormalized = (chunk: string, isFinal: boolean, events: ResponseExtractEvent[]): boolean => {
    if (chunk) {
      if (emittedWireCount === 0 && rawText.length < maxCarryBytes * 4) rawText += chunk;
      carry += chunk;
    }
    if (mode === "undecided") {
      return consumeUndecided(isFinal, events);
    }
    if (mode === "sentinel") {
      return consumeSentinel(isFinal, events);
    }
    return consumeFallback(isFinal, events);
  };

  return {
    push(chunk: string): ResponseExtractStep {
      if (ended) return { events: [], terminated: true, reason: terminationReason ?? "finished" };
      const events: ResponseExtractEvent[] = [];
      const normalized = stripThinkChunks(chunk.replace(INVISIBLE, "").replace(/\r\n?/g, "\n"), false);
      if (!feedNormalized(normalized, false, events)) return { events, terminated: true, reason: terminationReason };
      return { events, terminated: false };
    },
    finish(): ResponseExtractStep {
      if (ended) return { events: [], terminated: true, reason: terminationReason ?? "finished" };
      const events: ResponseExtractEvent[] = [];
      const tail = stripThinkChunks("", true);
      if (!feedNormalized(tail, true, events)) return { events, terminated: true, reason: terminationReason };
      if (mode === "sentinel" && pending !== null) {
        // 仅当结尾无缺号时才确认最后一条；否则发 missing_line 等待补译。
        if (pending.index === orderedIds.length - 1) {
          confirmPending(true, events);
        } else {
          events.push({ kind: "missing_line", id: pending.id });
          pending = null;
        }
      }
      ended = true;
      // 整段 JSON 回退：仅当流结束且全过程 0 产出时触发。
      if (emittedWireCount === 0 && rawText.trim()) {
        const json = extractJsonLines(stripOuterFence(trimBlankLines(rawText)), expectedSet);
        if (json) {
          events.push({ kind: "json_fallback", dropped: json.dropped });
          for (const wire of json.lines) {
            events.push({ kind: "wire", wire });
            emittedWireCount++;
          }
        }
      }
      return { events, terminated: false };
    },
  };
}

/** 单行归一：拒绝粘连的 TAB 与替代分隔符行，保留正常 TAB 行，并兼容替代分隔符。 */
export function normalizeResponseLine(line: string, expectedIds: ReadonlySet<string>): NormalizedLine {
  const decision = normalizeFallbackLine(line, [...expectedIds], expectedIds);
  if (decision.kind === "wire") return { wire: decision.wire, dropped: false };
  if (decision.kind === "ignore") return { wire: null, dropped: false };
  return { wire: null, dropped: true };
}

/** 整段响应归一：去 BOM/零宽、统一换行、识别整体 JSON，否则走流式哨兵与后备解析。 */
export function normalizeResponseText(raw: string, expectedIds: ReadonlySet<string>): NormalizedResponse {
  const fenced = stripOuterFence(trimBlankLines(raw.replace(INVISIBLE, "").replace(/\r\n?/g, "\n")));
  const json = extractJsonLines(fenced, expectedIds);
  if (json) return json;
  const extractor = createResponseExtractor(expectedIds);
  const lines: string[] = [];
  let dropped = 0;
  for (const step of [extractor.push(fenced), extractor.finish()]) {
    for (const event of step.events) {
      if (event.kind === "wire") lines.push(event.wire);
      else if (event.kind === "json_fallback") dropped = event.dropped;
      else dropped++;
    }
  }
  return { lines, dropped };
}
