/**
 * [INPUT]: 依赖 runtimeTypes 的 TranslationItem 类型。
 * [OUTPUT]: 导出线协议版本、缓存语义版本、七条提示词合同、wire 编解码、流式行切分与行累积验收器。
 * [POS]: background 翻译响应契约层，与 translation_response_normalizer 和 translation_block_executor 协作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { TranslationItem } from "../runtimeTypes";

/** 缓存语义版本：仅在翻译语义变化时升级；线格式哨兵调整不触发旧缓存重翻。 */
export const LINE_CONTRACT_VERSION = "line-v2";
export const CACHE_SEMANTIC_VERSION = LINE_CONTRACT_VERSION;
/** 线协议与提示词定界版本：与缓存语义版本解耦。 */
export const WIRE_PROTOCOL_VERSION = "sentinel-v1";
export const MAX_WIRE_LINE_BYTES = 16000;
export const MAX_WIRE_CARRY_BYTES = 40000;
const UTF8_ENCODER = new TextEncoder();

export const LINE_PROMPT_CONTRACT = [
  "1. 只翻译 items；绝不翻译或输出 contextBefore（contextBefore 只用于理解语境）。",
  "2. 每个期待 id 最多产生一行，原样照抄该条目的 id 并用双方括号包裹（示例：id 为 s9 输出 [[s9]] 晚安。；id 为 42 输出 [[42]] 明白了。），严禁重新编号。",
  "3. 不要写占位符尖括号、Markdown、标题、解释、思考过程、代码围栏或 JSON 包装。",
  "4. 译文正文中的实际换行编码为两个字符 \\n；正文里的实际制表符替换为空格；实际 LF 只能作为行边界。",
  "5. 不因某条 cue 无法翻译而改写其他行；流结束前不输出汇总对象。",
  "6. 译文使用目标语言；必要的人名、专名和拟声词可以按语义保留。",
  "7. 按输入 items 的顺序输出各行。",
].join("\n");


function assertWireId(id: string): void {
  if (!id || id.includes("\n") || id.includes("\r") || id.includes("\t")) {
    throw new Error("invalid_wire_id");
  }
}

/** 将字幕正文编码为单行 wire 文本；仅转义实际 LF，制表符归一为空格。 */
export function encodeWireText(text: string): string {
  return text.replaceAll("\n", "\\n").replaceAll("\t", " ");
}

/** 将 wire 正文还原为字幕正文；只把两个字符 \\n 还原为实际 LF。 */
export function decodeWireText(text: string): string {
  return text.replaceAll("\\n", "\n");
}


export function encodeWireLine(id: string, text: string): string {
  assertWireId(id);
  return `${id}\t${encodeWireText(text)}`;
}

export interface DecodedWireLine {
  id: string;
  text: string;
}

export function decodeWireLine(line: string): DecodedWireLine | null {
  const separator = line.indexOf("\t");
  if (separator <= 0) return null;
  const id = line.slice(0, separator);
  if (!id || id.includes("\n") || id.includes("\r") || id.includes("\t")) return null;
  const wireText = line.slice(separator + 1).replaceAll("\t", " ");
  return { id, text: decodeWireText(wireText) };
}

export type LineParserTermination = "line_too_large" | "carry_too_large" | "finished";

export interface LineParserResult {
  lines: string[];
  terminated: boolean;
  reason?: LineParserTermination;
}

export interface IncrementalLineParserOptions {
  maxLineBytes?: number;
  maxCarryBytes?: number;
}

/** 只按实际 LF 切行；wire 正文中的两个字符 \\n 不会触发行边界。 */
export class IncrementalLineParser {
  private readonly maxLineBytes: number;
  private readonly maxCarryBytes: number;
  private carry = "";
  private terminationReason: LineParserTermination | undefined;
  private ended = false;

  constructor(options: IncrementalLineParserOptions = {}) {
    this.maxLineBytes = options.maxLineBytes ?? MAX_WIRE_LINE_BYTES;
    this.maxCarryBytes = options.maxCarryBytes ?? MAX_WIRE_CARRY_BYTES;
  }

  push(text: string): LineParserResult {
    if (this.ended) return { lines: [], terminated: true, reason: this.terminationReason ?? "finished" };
    return this.consume(text);
  }

  finish(): LineParserResult {
    if (this.ended) return { lines: [], terminated: true, reason: this.terminationReason ?? "finished" };
    this.ended = true;
    if (!this.carry) return { lines: [], terminated: false };
    const line = this.carry.endsWith("\r") ? this.carry.slice(0, -1) : this.carry;
    this.carry = "";
    if (this.byteLength(line) > this.maxLineBytes) return this.terminate("line_too_large");
    return { lines: [line], terminated: false };
  }

  private consume(text: string): LineParserResult {
    this.carry += text;
    const lines: string[] = [];
    while (true) {
      const boundary = this.carry.indexOf("\n");
      if (boundary < 0) break;
      const line = this.carry.slice(0, boundary);
      this.carry = this.carry.slice(boundary + 1);
      const normalized = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (this.byteLength(normalized) > this.maxLineBytes) return this.terminate("line_too_large", lines);
      lines.push(normalized);
    }
    if (this.byteLength(this.carry) > this.maxCarryBytes) return this.terminate("carry_too_large", lines);
    return { lines, terminated: false };
  }

  private byteLength(text: string): number {
    return UTF8_ENCODER.encode(text).byteLength;
  }

  private terminate(reason: LineParserTermination, lines: string[] = []): LineParserResult {
    this.ended = true;
    this.terminationReason = reason;
    return { lines, terminated: true, reason };
  }
}

export type LineDisposition = "accepted" | "malformed" | "unknown_id" | "duplicate_id" | "empty" | "untranslated";

export interface LineCounts {
  accepted: number;
  malformed: number;
  unknown_id: number;
  duplicate_id: number;
  empty: number;
  untranslated: number;
}

export interface AcceptedLine {
  id: string;
  text: string;
}

export interface LineDecision {
  kind: LineDisposition;
  id?: string;
  text?: string;
}

export interface LineAccumulatorState {
  acceptedIds: string[];
  missingIds: string[];
  accepted: AcceptedLine[];
  counts: LineCounts;
  outOfOrder: number;
}

export interface LineAccumulatorOptions {
  expectedIds: readonly string[];
  items: readonly TranslationItem[];
  sourceLanguage?: string;
  targetLanguage?: string;
}

export class LineAccumulator {
  private readonly expectedIds: readonly string[];
  private readonly expected = new Set<string>();
  private readonly sourceById: ReadonlyMap<string, string>;
  private readonly sourceLanguage: string;
  private readonly targetLanguage: string;
  private readonly accepted = new Map<string, AcceptedLine>();
  private readonly counts: LineCounts = {
    accepted: 0, malformed: 0, unknown_id: 0, duplicate_id: 0, empty: 0, untranslated: 0,
  };
  private maxAcceptedExpectedIndex = -1;
  private outOfOrder = 0;

  constructor(options: LineAccumulatorOptions) {
    this.expectedIds = [...options.expectedIds];
    this.expectedIds.forEach((id) => this.expected.add(id));
    this.sourceById = new Map(options.items.map(({ id, text }) => [id, text]));
    this.sourceLanguage = options.sourceLanguage ?? "";
    this.targetLanguage = options.targetLanguage ?? "";
  }

  accept(line: string): LineDecision {
    const decoded = decodeWireLine(line);
    if (!decoded) return this.count("malformed");
    if (!this.expected.has(decoded.id)) return this.count("unknown_id", decoded.id, decoded.text);
    if (this.accepted.has(decoded.id)) return this.count("duplicate_id", decoded.id, decoded.text);
    if (!decoded.text.trim()) return this.count("empty", decoded.id, decoded.text);
    if (isUntranslatedForLine(this.sourceLanguage, this.targetLanguage, this.sourceById.get(decoded.id), decoded.text)) {
      return this.count("untranslated", decoded.id, decoded.text);
    }
    const expectedIndex = this.expectedIds.indexOf(decoded.id);
    if (expectedIndex < this.maxAcceptedExpectedIndex) this.outOfOrder++;
    this.maxAcceptedExpectedIndex = Math.max(this.maxAcceptedExpectedIndex, expectedIndex);
    this.accepted.set(decoded.id, decoded);
    this.counts.accepted++;
    return { kind: "accepted", id: decoded.id, text: decoded.text };
  }

  getState(): LineAccumulatorState {
    const acceptedIds = this.expectedIds.filter((id) => this.accepted.has(id));
    return {
      acceptedIds,
      missingIds: this.expectedIds.filter((id) => !this.accepted.has(id)),
      accepted: acceptedIds.map((id) => this.accepted.get(id) as AcceptedLine),
      counts: { ...this.counts },
      outOfOrder: this.outOfOrder,
    };
  }

  private count(kind: Exclude<LineDisposition, "accepted">, id?: string, text?: string): LineDecision {
    this.counts[kind]++;
    return { kind, ...(id === undefined ? {} : { id }), ...(text === undefined ? {} : { text }) };
  }
}

function isUntranslatedForLine(sourceLanguage: string, targetLanguage: string, source: string | undefined, text: string): boolean {
  if (!isJapanese(sourceLanguage) || !isChinese(targetLanguage) || source === undefined) return false;
  return isUntranslatedJapanese(source, text);
}


export function isJapanese(language: string): boolean {
  return /^(ja|jp)($|[-_])/i.test(language.trim());
}

function isChinese(language: string): boolean {
  return /^zh($|[-_])/i.test(language.trim());
}

function letterForm(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function bigramDice(left: string, right: string): number {
  const grams = (text: string): { map: Map<string, number>; total: number } => {
    const chars = [...text];
    const map = new Map<string, number>();
    for (let index = 0; index < chars.length - 1; index++) {
      const gram = chars[index] + chars[index + 1];
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return { map, total: Math.max(0, chars.length - 1) };
  };
  const a = grams(left), b = grams(right);
  if (!a.total || !b.total) return 0;
  let shared = 0;
  for (const [gram, count] of a.map) shared += Math.min(count, b.map.get(gram) ?? 0);
  return (2 * shared) / (a.total + b.total);
}

const MIN_SOURCE_LETTERS = 6;
const MIN_KANA_IN_TRANSLATION = 4;
const KANA_RATIO_THRESHOLD = 0.3;
const SIMILARITY_THRESHOLD = 0.85;
const KANA_PATTERN = /[\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fd-\u30ff\u31f0-\u31ff\uff66-\uff9d]/gu;
const HAN_PATTERN = /[\p{Script=Han}]/gu;

/** 日语到中文的保守漏译判定；无法可靠判断时返回 false。 */
export function isUntranslatedJapanese(sourceText: unknown, translatedText: unknown): boolean {
  const source = letterForm(String(sourceText ?? ""));
  const translated = letterForm(String(translatedText ?? ""));
  if ([...source].length < MIN_SOURCE_LETTERS || !source.match(KANA_PATTERN)) return false;
  if (translated === source || bigramDice(source, translated) >= SIMILARITY_THRESHOLD) return true;
  const kana = translated.match(KANA_PATTERN)?.length ?? 0;
  const han = translated.match(HAN_PATTERN)?.length ?? 0;
  return kana >= MIN_KANA_IN_TRANSLATION && kana / (kana + han) >= KANA_RATIO_THRESHOLD;
}

export { isChinese, letterForm, bigramDice };
