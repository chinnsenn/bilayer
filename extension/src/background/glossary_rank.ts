// [INPUT]: 页面作品线索、手动搜索词与公开来源的作品候选。
// [OUTPUT]: 有限多语言搜索词、按外部 ID 聚类的候选及 Netflix 自动绑定结果。
// [POS]: 术语表识别的纯打分边界；日文读音只读取打包的 IPADIC 词表。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossaryCandidate, GlossaryLinks, GlossaryMessage, GlossarySource } from "../glossary";
import { create as createJapaneseCandidates, type CandidateBatch, type CandidateSpan } from "./japanese_candidates";
import { parseTmdbWorkId } from "./glossary_tmdb";

const MAX_TERMS = 4;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const HAN = /\p{Script=Han}/u;
const KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー\s・]+$/u;
const SOURCES: GlossarySource[] = ["wikidata", "tmdb", "anilist", "tvmaze"];
const LINK_SOURCES = ["tmdb", "wikidata", "anilist", "tvmaze", "imdb", "tvdb"] as const;
type LinkSource = typeof LINK_SOURCES[number];
type TitleDictionary = { getCandidateBatch(cues: unknown): Promise<CandidateBatch> };
let japaneseCandidates: TitleDictionary | undefined;

function cleanTitle(title: string): string {
  return title.normalize("NFKC")
    .replace(/第\s*[\d〇零一二三四五六七八九十百]+\s*[季期]/gu, " ")
    .replace(/\bseason\s*\d+\b|\bs\s*\d+\b/giu, " ")
    .replace(/シーズン\s*[\d〇零一二三四五六七八九十百]+/gu, " ")
    .replace(/[（(【\[]\s*(?:字幕版|吹替版|中字|中文字幕|日本語字幕|subbed|dubbed)\s*[）)】\]]/giu, " ")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ").trim();
}

function splitLatin(title: string): string {
  return title.replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
}

/** 原名和去装饰变体优先；读音噪音最多占剩余的一个位置。 */
export async function searchTerms(message: GlossaryMessage, onRomanized?: (term: string) => void): Promise<string[]> {
  const titles = message.action === "search"
    ? [message.query ?? ""] : [message.title ?? "", ...(message.titles ?? [])];
  const originals: string[] = [];
  const seen = new Set<string>();
  function add(term: string, target: string[]): void {
    const value = term.normalize("NFKC").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key) || target.length >= MAX_TERMS) return;
    seen.add(key);
    target.push(value);
  }
  for (const title of titles) add(title, originals);
  const terms = [...originals];
  for (const title of originals) add(cleanTitle(title), terms);
  for (const title of originals) add(splitLatin(cleanTitle(title)), terms);
  if (terms.length === MAX_TERMS) return terms;

  const cleaned = originals.map(cleanTitle);
  for (const title of cleaned) {
    if (!KANA.test(title)) continue;
    const romanized = romanizeKana(title);
    if (romanized && !seen.has(romanized.toLowerCase())) {
      add(romanized, terms);
      onRomanized?.(romanized);
      return terms;
    }
  }
  // 词表不是分词器：只对日语且每个汉字都能被无歧义读音覆盖的短标题尝试。
  if (language(message.originalLanguage ?? message.sourceLanguage) !== "ja") return terms;
  const dictionaryTitles = cleaned.filter(title => HAN.test(title) && title.length <= 256);
  if (!dictionaryTitles.length) return terms;
  japaneseCandidates ??= createJapaneseCandidates();
  const batch = await japaneseCandidates.getCandidateBatch(dictionaryTitles.map((text, index) => ({
    id: `glossary-title-${index}`, bodyVersion: 1, text,
  })));
  if (!batch.ok) return terms;
  for (const row of batch.rows) {
    if (row.status !== "ready") continue;
    const reading = titleReading(row.body, row.spans);
    const romanized = reading && romanizeKana(reading);
    if (romanized && !seen.has(romanized.toLowerCase())) {
      add(romanized, terms);
      onRomanized?.(romanized);
      break;
    }
  }
  return terms;
}

function titleReading(title: string, spans: CandidateSpan[]): string | undefined {
  let reading = "";
  for (let offset = 0; offset < title.length;) {
    let longest: CandidateSpan | undefined;
    for (const span of spans) {
      if (span.start === offset && (!longest || span.end > longest.end)) longest = span;
    }
    if (longest) {
      const readings = new Set(longest.candidates.map(candidate => candidate.reading));
      if (readings.size !== 1) return;
      reading += longest.candidates[0].reading;
      offset = longest.end;
    } else {
      const point = String.fromCodePoint(title.codePointAt(offset)!);
      if (HAN.test(point) || !KANA.test(point)) return;
      reading += point;
      offset += point.length;
    }
  }
  return reading;
}

const KANA_ROWS = [
  ["あいうえお", ["a", "i", "u", "e", "o"]],
  ["かきくけこ", ["ka", "ki", "ku", "ke", "ko"]],
  ["がぎぐげご", ["ga", "gi", "gu", "ge", "go"]],
  ["さしすせそ", ["sa", "shi", "su", "se", "so"]],
  ["ざじずぜぞ", ["za", "ji", "zu", "ze", "zo"]],
  ["たちつてと", ["ta", "chi", "tsu", "te", "to"]],
  ["だぢづでど", ["da", "ji", "zu", "de", "do"]],
  ["なにぬねの", ["na", "ni", "nu", "ne", "no"]],
  ["はひふへほ", ["ha", "hi", "fu", "he", "ho"]],
  ["ばびぶべぼ", ["ba", "bi", "bu", "be", "bo"]],
  ["ぱぴぷぺぽ", ["pa", "pi", "pu", "pe", "po"]],
  ["まみむめも", ["ma", "mi", "mu", "me", "mo"]],
  ["らりるれろ", ["ra", "ri", "ru", "re", "ro"]],
  ["やゆよわゐゑをんゔぁぃぅぇぉゃゅょゎ", ["ya", "yu", "yo", "wa", "i", "e", "o", "n", "vu", "a", "i", "u", "e", "o", "ya", "yu", "yo", "wa"]],
] as const;
const ROMAJI = new Map<string, string>();
for (const [kana, readings] of KANA_ROWS) {
  for (let index = 0; index < kana.length; index++) ROMAJI.set(kana[index], readings[index]);
}
for (const [kana, stem] of Object.entries({ き: "ky", ぎ: "gy", し: "sh", じ: "j", ち: "ch", ぢ: "j",
  に: "ny", ひ: "hy", び: "by", ぴ: "py", み: "my", り: "ry" })) {
  for (const [small, vowel] of [["ゃ", "a"], ["ゅ", "u"], ["ょ", "o"]]) ROMAJI.set(kana + small, stem + vowel);
}
for (const [kana, romaji] of Object.entries({ いぇ: "ye", うぃ: "wi", うぇ: "we", うぉ: "wo",
  しぇ: "she", じぇ: "je", ちぇ: "che", てぃ: "ti", でぃ: "di", とぅ: "tu", どぅ: "du",
  てゅ: "tyu", でゅ: "dyu", つぁ: "tsa", つぃ: "tsi", つぇ: "tse", つぉ: "tso",
  ふぁ: "fa", ふぃ: "fi", ふぇ: "fe", ふぉ: "fo", ふゅ: "fyu",
  ゔぁ: "va", ゔぃ: "vi", ゔぇ: "ve", ゔぉ: "vo", ゔゅ: "vyu" })) ROMAJI.set(kana, romaji);

/** ASCII 平文式读音；长音写为重复元音，避免来源对变音符号支持不一致。 */
export function romanizeKana(title: string): string | undefined {
  const kana = title.replace(/[ァ-ヶ]/gu, value => String.fromCharCode(value.charCodeAt(0) - 0x60));
  let result = "";
  let geminate = false;
  for (let index = 0; index < kana.length;) {
    const current = kana[index];
    if (/\s|・/u.test(current)) {
      if (geminate) return;
      result += " ";
      index++;
      continue;
    }
    if (current === "っ") { geminate = true; index++; continue; }
    if (current === "ー") {
      const vowel = result.match(/[aeiou]$/u)?.[0];
      if (!vowel || geminate) return;
      result += vowel;
      index++;
      continue;
    }
    const pair = ROMAJI.get(kana.slice(index, index + 2));
    const value = pair ?? ROMAJI.get(current);
    if (!value) return;
    if (geminate) {
      if (!/^[bcdfghjklmpqrstvwxyz]/u.test(value)) return;
      result += value.startsWith("ch") ? "t" : value[0];
      geminate = false;
    }
    result += value;
    index += pair ? 2 : 1;
    if (current === "ん" && /^[あいうえおやゆよゃゅょ]/u.test(kana[index] ?? "")) result += "'";
  }
  return !geminate && result.trim() ? result.replace(/\s+/gu, " ").trim() : undefined;
}

function normalizeLink(source: LinkSource, value: string): string | undefined {
  let id = value.normalize("NFKC").trim();
  if (/^https?:\/\//iu.test(id)) {
    let url: URL;
    try { url = new URL(id); } catch { return; }
    const host = url.hostname.toLowerCase().replace(/^www\./u, "");
    if (source === "wikidata" && host === "wikidata.org") id = url.pathname.match(/^\/(?:wiki|entity)\/(Q\d+)\/?$/iu)?.[1] ?? "";
    else if (source === "tmdb" && (host === "themoviedb.org" || host === "api.themoviedb.org")) {
      const match = url.pathname.match(/^\/(?:3\/)?(tv|movie)\/([1-9]\d{0,14})\/?$/u);
      id = match ? `${match[1]}:${match[2]}` : "";
    } else if (source === "imdb" && host === "imdb.com") id = url.pathname.match(/^\/title\/(tt\d+)(?:\/|$)/iu)?.[1] ?? "";
    else if (source === "tvmaze" && (host === "tvmaze.com" || host === "api.tvmaze.com")) id = url.pathname.match(/^\/shows\/(\d+)(?:\/|$)/u)?.[1] ?? "";
    else if (source === "anilist" && host === "anilist.co") id = url.pathname.match(/^\/anime\/(\d+)(?:\/|$)/u)?.[1] ?? "";
    else if (source === "tvdb" && host === "thetvdb.com") id = url.pathname.match(/^\/dereferrer\/series\/(\d+)\/?$/u)?.[1] ?? url.searchParams.get("id") ?? "";
    else return;
  } else id = id.replace(new RegExp(`^${source}:`, "iu"), "");
  if (source === "wikidata") return /^q[1-9]\d*$/iu.test(id) ? id.toUpperCase() : undefined;
  if (source === "imdb") return /^tt\d+$/iu.test(id) ? id.toLowerCase() : undefined;
  if (source === "tmdb") return parseTmdbWorkId(id) ? id : undefined;
  if (!/^\d+$/u.test(id)) return;
  id = id.replace(/^0+(?=\d)/u, "");
  return id === "0" ? undefined : id;
}

function candidateLinks(candidate: GlossaryCandidate): GlossaryLinks {
  const links: GlossaryLinks = {};
  for (const source of LINK_SOURCES) {
    const raw = source === "wikidata" ? candidate.qid ?? candidate.links?.wikidata : candidate.links?.[source];
    const id = raw && normalizeLink(source, raw);
    if (id) links[source] = id;
  }
  if (candidate.source && candidate.id) {
    const id = normalizeLink(candidate.source, candidate.id);
    if (id) links[candidate.source] = id;
  }
  return links;
}

function language(value: string | undefined): string {
  const base = value?.toLowerCase().split(/[-_]/u)[0] ?? "";
  return ({ japanese: "ja", english: "en", spanish: "es", chinese: "zh", korean: "ko",
    french: "fr", german: "de", italian: "it", portuguese: "pt" } as Record<string, string>)[base] ?? base;
}

function normalizedTitle(title: string): string {
  return splitLatin(cleanTitle(title)).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function titleSimilarity(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (CJK.test(left) || CJK.test(right)) {
    const a = Array.from(left.replace(/\s/gu, "")), b = Array.from(right.replace(/\s/gu, ""));
    if (a.length < 2 || b.length < 2) return 0;
    const pairs = new Map<string, number>();
    for (let index = 1; index < a.length; index++) {
      const pair = a[index - 1] + a[index];
      pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
    }
    let common = 0;
    for (let index = 1; index < b.length; index++) {
      const pair = b[index - 1] + b[index], count = pairs.get(pair) ?? 0;
      if (count) { common++; pairs.set(pair, count - 1); }
    }
    return 2 * common / (a.length + b.length - 2);
  }
  const a = left.split(/\s+/u), b = right.split(/\s+/u);
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const previous = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = previous;
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

function countSimilarity(expected: number | undefined, actual: number | undefined): number | undefined {
  if (!expected || !actual || expected < 0 || actual < 0) return;
  const difference = Math.abs(expected - actual);
  // 一两集或一季的差异常来自 Netflix 分季，不作为不一致。
  return difference <= Math.max(1, Math.floor(expected * 0.1)) ? 1 : Math.min(expected, actual) / Math.max(expected, actual);
}

function scores(message: GlossaryMessage, terms: string[], candidate: GlossaryCandidate): number[] {
  let title = 0;
  for (const value of [candidate.title, ...(candidate.titles ?? [])]) {
    const normalized = normalizedTitle(value);
    for (const term of terms) title = Math.max(title, titleSimilarity(term, normalized));
  }
  const year = candidate.year && /^\d{4}/u.test(candidate.year) ? Number(candidate.year.slice(0, 4)) : undefined;
  const yearDifference = message.year !== undefined && year !== undefined ? Math.abs(message.year - year) : undefined;
  const expectedLanguage = language(message.originalLanguage ?? message.sourceLanguage);
  const actualLanguage = language(candidate.originalLanguage);
  const counts = [countSimilarity(message.episodeCount, candidate.episodeCount),
    countSimilarity(message.seasonCount, candidate.seasonCount)].filter((value): value is number => value !== undefined);
  return [title * 0.45, (yearDifference === 0 ? 1 : yearDifference === 1 ? 0.5 : 0) * 0.20,
    (message.netflixKind && candidate.kind === message.netflixKind ? 1 : 0) * 0.15,
    (expectedLanguage && actualLanguage === expectedLanguage ? 1 : 0) * 0.10,
    (counts.length ? counts.reduce((sum, value) => sum + value, 0) / counts.length : 0) * 0.10];
}

function sourceOf(candidate: GlossaryCandidate): GlossarySource | undefined {
  return candidate.source ?? (candidate.qid ? "wikidata" : undefined);
}

/** 标题本身永不聚类；只有公开外部 ID 相同才可提供多源一致证据。 */
export function rankCandidates(message: GlossaryMessage, terms: string[], candidates: GlossaryCandidate[]): {
  candidates: GlossaryCandidate[]; automatic?: GlossaryCandidate;
} {
  const normalizedTerms = terms.map(normalizedTitle).filter(Boolean);
  const links = candidates.map(candidateLinks);
  const parents = candidates.map((_, index) => index);
  const tmdbIds = links.map(link => link.tmdb);
  function root(index: number): number {
    while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; }
    return index;
  }
  const ids = new Map<string, number[]>();
  // 先合并确定的 TMDB 类型与编号，再接受其他外部编号，防止不一致的外链混合电影和剧集。
  for (const source of LINK_SOURCES) {
    for (let index = 0; index < candidates.length; index++) {
      const id = links[index][source];
      if (!id) continue;
      const key = `${source}:${id}`;
      const owners = ids.get(key) ?? [];
      let current = root(index);
      for (const owner of owners) {
        const previous = root(owner);
        if (previous === current || tmdbIds[current] && tmdbIds[previous] && tmdbIds[current] !== tmdbIds[previous]) continue;
        parents[current] = previous;
        tmdbIds[previous] ??= tmdbIds[current];
        current = previous;
      }
      owners.push(index);
      ids.set(key, owners);
    }
  }
  const groups = new Map<number, number[]>();
  for (let index = 0; index < candidates.length; index++) {
    const key = root(index), group = groups.get(key);
    if (group) group.push(index); else groups.set(key, [index]);
  }
  const ranked = [...groups.values()].map(group => {
    const components = [0, 0, 0, 0, 0];
    const sources = new Set<GlossarySource>();
    for (const index of group) {
      const values = scores(message, normalizedTerms, candidates[index]);
      values.forEach((value, component) => { components[component] = Math.max(components[component], value); });
      const source = sourceOf(candidates[index]);
      if (source) sources.add(source);
    }
    const ordered = [...group].sort((a, b) => {
      const priority = (index: number) => { const source = sourceOf(candidates[index]); return source ? SOURCES.indexOf(source) : SOURCES.length; };
      return priority(a) - priority(b) || a - b;
    });
    const representative: GlossaryCandidate = { ...candidates[ordered[0]] };
    const mergedLinks: GlossaryLinks = {};
    const titles = new Set<string>();
    for (const index of ordered) {
      const candidate = candidates[index];
      for (const source of LINK_SOURCES) mergedLinks[source] ??= links[index][source];
      for (const title of [candidate.title, ...(candidate.titles ?? [])]) if (title) titles.add(title);
      if (candidate.year) representative.year ??= candidate.year;
      if (candidate.kind) representative.kind ??= candidate.kind;
      if (candidate.description) representative.description ??= candidate.description;
      if (candidate.originalLanguage) representative.originalLanguage ??= candidate.originalLanguage;
      if (candidate.episodeCount) representative.episodeCount ??= candidate.episodeCount;
      if (candidate.seasonCount) representative.seasonCount ??= candidate.seasonCount;
    }
    // 不保存值为 undefined 的链接，保持消息与存储合同为纯公开编号。
    representative.links = Object.fromEntries(Object.entries(mergedLinks).filter(([, value]) => value !== undefined));
    if (representative.links.wikidata) representative.qid = representative.links.wikidata;
    representative.source ??= sourceOf(representative);
    if (representative.source) representative.id = representative.links[representative.source] ?? representative.id;
    representative.titles = [...titles];
    return { candidate: representative, score: Math.min(1, components.reduce((sum, value) => sum + value, 0) + (sources.size >= 2 ? 0.15 : 0)),
      sources: sources.size, order: group[0] };
  }).sort((a, b) => b.score - a.score || a.order - b.order);
  const top = ranked[0];
  const automatic = message.action === "resolve" && message.mediaId.startsWith("netflix:") && top && top.sources >= 2
    && top.score >= 0.85 - 1e-12 && top.score - (ranked[1]?.score ?? 0) >= 0.15 - 1e-12 ? top.candidate : undefined;
  return { candidates: ranked.map(item => item.candidate), ...(automatic ? { automatic } : {}) };
}
