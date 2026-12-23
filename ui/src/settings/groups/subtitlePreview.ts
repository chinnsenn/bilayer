/**
 * [INPUT]: 接收字幕行角色、目标语言与日语读音开关。
 * [OUTPUT]: 提供语言样本与日语 ruby 片段。
 * [POS]: 字幕设置预览的纯内容模型，不依赖界面语言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export type PreviewSegment =
  | { kind: "text"; text: string }
  | { kind: "ruby"; base: string; reading: string };

export interface PreviewLine {
  lang: string;
  text: string;
  segments: readonly PreviewSegment[];
}

const EN_LINE = "The train leaves at half past six.";

const JA_FIRST_SEGMENTS: readonly PreviewSegment[] = [
  { kind: "ruby", base: "電車", reading: "でんしゃ" },
  { kind: "text", text: "は" },
  { kind: "ruby", base: "六時半", reading: "ろくじはん" },
  { kind: "text", text: "に" },
  { kind: "ruby", base: "出発", reading: "しゅっぱつ" },
  { kind: "text", text: "します。" },
];

const JA_SECOND_SEGMENTS: readonly PreviewSegment[] = [
  { kind: "ruby", base: "列車", reading: "れっしゃ" },
  { kind: "text", text: "は" },
  { kind: "ruby", base: "六時半", reading: "ろくじはん" },
  { kind: "text", text: "に" },
  { kind: "ruby", base: "出発", reading: "しゅっぱつ" },
  { kind: "text", text: "します。" },
];

function plainText(segments: readonly PreviewSegment[]): string {
  return segments.map((segment) => (segment.kind === "ruby" ? segment.base : segment.text)).join("");
}

const JA_FIRST_TEXT = plainText(JA_FIRST_SEGMENTS);
const JA_SECOND_TEXT = plainText(JA_SECOND_SEGMENTS);

/* 第二行按“我的语言”给样本，覆盖 13 种支持语言 */
const SECOND_LINES: Readonly<Record<string, string>> = {
  "zh-Hans": "火车六点半出发。",
  "zh-Hant": "火車六點半出發。",
  ja: JA_SECOND_TEXT,
  ko: "기차는 여섯 시 반에 출발합니다.",
  en: EN_LINE,
  es: "El tren sale a las seis y media.",
  fr: "Le train part à six heures et demie.",
  de: "Der Zug fährt um halb sieben ab.",
  it: "Il treno parte alle sei e mezza.",
  "pt-BR": "O trem parte às seis e meia.",
  ru: "Поезд отправляется в половине седьмого.",
  ar: "يغادر القطار في السادسة والنصف.",
  hi: "ट्रेन साढ़े छह बजे रवाना होती है।",
};

export function previewSecondLine(target: string): string {
  return SECOND_LINES[target] ?? SECOND_LINES.en;
}

/** 构造预览行内容；开启日语读音时为日语行提供真实 <ruby> 片段。 */
export function previewLine(
  role: "first" | "second",
  targetLanguage: string,
  rubyEnabled: boolean,
): PreviewLine {
  if (role === "first" && targetLanguage === "ja") {
    return { lang: "en", text: EN_LINE, segments: [{ kind: "text", text: EN_LINE }] };
  }
  const japanese = role === "first" || targetLanguage === "ja";
  const text = role === "first" ? JA_FIRST_TEXT : previewSecondLine(targetLanguage);
  return {
    lang: japanese ? "ja" : targetLanguage,
    text,
    segments: japanese && rubyEnabled
      ? role === "first" ? JA_FIRST_SEGMENTS : JA_SECOND_SEGMENTS
      : [{ kind: "text", text }],
  };
}
