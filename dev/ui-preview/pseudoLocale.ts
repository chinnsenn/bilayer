/**
 * [INPUT]: 依赖英文源文案 Record<string, string>。
 * [OUTPUT]: 生成仅用于 dev/ui-preview 的伪本地化文案（~40% 长度膨胀、重音字符、保留 {{p1}}–{{p3}}）。
 * [POS]: 仅供预览与排版溢出验收使用，绝不进入扩展生产构建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
const ACCENT_MAP: Readonly<Record<string, string>> = {
  a: "á", b: "ƀ", c: "ç", d: "ð", e: "é", f: "ƒ", g: "ğ", h: "ĥ",
  i: "î", j: "ĵ", k: "ķ", l: "ĺ", m: "ɱ", n: "ñ", o: "ö", p: "þ",
  q: "ǫ", r: "ř", s: "š", t: "ţ", u: "ü", v: "ṽ", w: "ŵ", x: "ẋ",
  y: "ý", z: "ž",
  A: "Å", B: "Ɓ", C: "Ç", D: "Đ", E: "É", F: "Ƒ", G: "Ğ", H: "Ĥ",
  I: "Î", J: "Ĵ", K: "Ķ", L: "Ĺ", M: "Ṁ", N: "Ñ", O: "Ö", P: "Þ",
  Q: "Ǫ", R: "Ř", S: "Š", T: "Ţ", U: "Ü", V: "Ṽ", W: "Ŵ", X: "Ẍ",
  Y: "Ý", Z: "Ž",
};

const PLACEHOLDER_PATTERN = /({{\s*p[1-3]\s*}})/g;

export function pseudoText(text: string): string {
  const parts = text.split(PLACEHOLDER_PATTERN);
  let letterCount = 0;
  const accented = parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return [...part]
        .map((ch) => {
          const mapped = ACCENT_MAP[ch];
          if (mapped) letterCount += 1;
          return mapped ?? ch;
        })
        .join("");
    })
    .join("");
  const padLength = Math.max(2, Math.ceil(letterCount * 0.4));
  const padding = "～".repeat(Math.min(padLength, 24));
  return `[${accented} ${padding}]`;
}

export function buildPseudoBundle(source: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, pseudoText(value)]));
}
