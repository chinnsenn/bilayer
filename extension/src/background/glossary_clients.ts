// [INPUT]: 已经授权并受后台请求预算与限速保护的公开数据源传输、作品检索词和当前语言对。
// [OUTPUT]: TVmaze / AniList 作品候选、外部编号及仅含当前语言对的角色与演职员名称。
// [POS]: 免密钥公开数据源适配器；不接触字幕、账户、凭证或分集简介。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_LABEL_LENGTH, type GlossaryCandidate, type GlossaryEntry,
  type GlossaryBridgeName, type GlossaryLinks, type GlossaryName } from "../glossary";
import { isRecord } from "./types";

const TVMAZE = "https://api.tvmaze.com";
const ANILIST = "https://graphql.anilist.co";
const ID = /^[1-9]\d{0,15}$/;
const LATIN_NAME = /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{Zs}]+$/u;
const LANGUAGES: Readonly<Record<string, string>> = {
  English: "en", Japanese: "ja", Chinese: "zh", Korean: "ko", Spanish: "es", French: "fr", German: "de",
  Portuguese: "pt", Italian: "it", Russian: "ru", Dutch: "nl", Arabic: "ar", Hindi: "hi", Turkish: "tr",
  Swedish: "sv", Danish: "da", Norwegian: "no", Finnish: "fi", Polish: "pl", Thai: "th", Vietnamese: "vi",
  Indonesian: "id", Hebrew: "he", Greek: "el", Czech: "cs", Ukrainian: "uk", Persian: "fa",
};
const MEDIA_FIELDS = `id title { native romaji english } synonyms format countryOfOrigin startDate { year } episodes
  externalLinks { url }`;
const SEARCH = `query ($search: String!) { Page(page: 1, perPage: 10) { media(search: $search, type: ANIME) {
  ${MEDIA_FIELDS}
} } }`;
const LOAD = `query ($id: Int!, $page: Int!) { Media(id: $id, type: ANIME) {
  ${MEDIA_FIELDS}
  characters(page: $page, perPage: 50, sort: [ROLE, ID]) {
    pageInfo { hasNextPage }
    edges { node { id name { native full alternative } }
      voiceActors(language: JAPANESE) { id name { native full alternative } }
    }
  }
} }`;

export type GlossaryClient = {
  search(query: string): Promise<GlossaryCandidate[]>;
  load(id: string, sourceLanguage: string, targetLanguage: string): Promise<{
    title: string; entries: GlossaryEntry[]; links?: GlossaryLinks;
  }>;
};
export type GlossaryClients = Record<"tvmaze" | "anilist", GlossaryClient> & {
  tvmaze: GlossaryClient & {
    lookup(links: GlossaryLinks): Promise<GlossaryCandidate[]>;
    akas(id: string): Promise<string[]>;
  };
};

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim();
  return clean && clean.length <= GLOSSARY_MAX_LABEL_LENGTH && !/[\u0000-\u001f\u007f]/.test(clean) ? clean : undefined;
}
function identifier(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  return typeof value === "string" && ID.test(value) ? value : undefined;
}
function uniqueNames(values: unknown[], limit = GLOSSARY_MAX_ALIASES): string[] {
  const names = new Set<string>();
  for (const value of values) {
    const clean = text(value);
    if (clean) names.add(clean);
    if (names.size >= limit) break;
  }
  return [...names];
}
function languageBase(language: string): string { return language.toLowerCase().split("-")[0]!; }
function nativeLanguage(country: unknown): string | undefined {
  return country === "JP" ? "ja" : country === "CN" ? "zh" : country === "KR" ? "ko" : undefined;
}
function scriptLanguage(value: string, native?: string): string | undefined {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value)) return "ja";
  if (/\p{Script=Hangul}/u.test(value)) return "ko";
  if (/\p{Script=Han}/u.test(value)) return native === "ja" || native === "zh" ? native : undefined;
  return LATIN_NAME.test(value) && /\p{Script=Latin}/u.test(value) ? "en" : undefined;
}
function anilistLinks(media: Record<string, unknown>, id: string): GlossaryLinks {
  const links: GlossaryLinks = { anilist: id };
  if (Array.isArray(media.externalLinks)) for (const link of media.externalLinks) {
    if (!isRecord(link) || typeof link.url !== "string") continue;
    const imdb = link.url.match(/^https?:\/\/(?:www\.)?imdb\.com\/title\/(tt\d{1,15})(?:[/?#]|$)/i)?.[1];
    if (imdb) { links.imdb = imdb; break; }
  }
  return links;
}
function tvmazeLinks(show: Record<string, unknown>, id: string): GlossaryLinks {
  const links: GlossaryLinks = { tvmaze: id };
  if (isRecord(show.externals)) {
    const imdb = show.externals.imdb;
    if (typeof imdb === "string" && /^tt\d{1,15}$/.test(imdb)) links.imdb = imdb;
    const tvdb = identifier(show.externals.thetvdb);
    if (tvdb) links.tvdb = tvdb;
  }
  return links;
}
function tvmazeCandidate(value: unknown): GlossaryCandidate | undefined {
  if (!isRecord(value)) return undefined;
  const id = identifier(value.id), title = text(value.name);
  if (!id || !title) return undefined;
  const year = typeof value.premiered === "string" ? value.premiered.match(/^(\d{4})-\d{2}-\d{2}$/)?.[1] : undefined;
  const originalLanguage = typeof value.language === "string" ? LANGUAGES[value.language] : undefined;
  return { source: "tvmaze", id, title, titles: [title], links: tvmazeLinks(value, id), kind: "series",
    ...(year && year !== "0000" ? { year } : {}), ...(originalLanguage ? { originalLanguage } : {}) };
}
function anilistCandidate(value: unknown): GlossaryCandidate | undefined {
  if (!isRecord(value) || !isRecord(value.title)) return undefined;
  const id = identifier(value.id);
  const titles = uniqueNames([value.title.native, value.title.romaji, value.title.english,
    ...(Array.isArray(value.synonyms) ? value.synonyms : [])], 32);
  if (!id || !titles.length) return undefined;
  const year = isRecord(value.startDate) && typeof value.startDate.year === "number" &&
    Number.isInteger(value.startDate.year) && value.startDate.year > 0 && value.startDate.year <= 9999 ? String(value.startDate.year) : undefined;
  const originalLanguage = nativeLanguage(value.countryOfOrigin);
  const episodes = typeof value.episodes === "number" && Number.isSafeInteger(value.episodes) && value.episodes > 0 ? value.episodes : undefined;
  const kind = value.format === "MOVIE" || value.format === "MUSIC" || episodes === 1 ? "standalone" :
    value.format === "TV" || value.format === "TV_SHORT" || (episodes !== undefined && episodes > 1) ? "series" : undefined;
  return { source: "anilist", id, title: text(value.title.english) || text(value.title.romaji) || titles[0]!, titles,
    links: anilistLinks(value, id), ...(year ? { year } : {}), ...(originalLanguage ? { originalLanguage } : {}),
    ...(episodes ? { episodeCount: episodes } : {}), ...(kind ? { kind } : {}) };
}
function anilistNames(value: unknown, languages: string[], native?: string): Record<string, GlossaryName> {
  const names: Record<string, GlossaryName> = {};
  if (!isRecord(value)) return names;
  const full = text(value.full), original = text(value.native);
  const alternatives = Array.isArray(value.alternative) ? uniqueNames(value.alternative, value.alternative.length) : [];
  for (const language of languages) {
    const base = languageBase(language);
    // 中国作品的原名不冒充繁体译名；日本角色的汉字原名只属于日语。
    if (base === "zh" && /(?:^|-)(?:hant|tw|hk|mo)(?:-|$)/i.test(language)) continue;
    const label = base === "en" && full && scriptLanguage(full, native) === "en" ? full :
      original && scriptLanguage(original, native) === base ? original : undefined;
    const aliases = uniqueNames([original, full, ...alternatives].filter((name): name is string =>
      name !== undefined && scriptLanguage(name, native) === base && name !== label));
    if (label || aliases.length) names[language] = { ...(label ? { label } : {}),
      ...(aliases.length ? { aliases } : {}), source: "anilist" };
  }
  return names;
}
function bridgeNames(value: unknown, source: GlossaryBridgeName["source"]): GlossaryBridgeName[] {
  const values = isRecord(value) ? [value.full, value.native, ...(Array.isArray(value.alternative) ? value.alternative : [])] : [value];
  return uniqueNames(values.filter(name => typeof name === "string" && scriptLanguage(name) === "en"))
    .map(text => ({ text, source }));
}
function mergeEntry(entries: Map<string, GlossaryEntry>, entry: GlossaryEntry): void {
  const existing = entries.get(entry.entityId);
  if (!existing) { entries.set(entry.entityId, entry); return; }
  for (const actor of entry.actors ?? []) {
    const actors = existing.actors ??= [];
    if (!actors.some(previous => previous.entityId === actor.entityId && previous.kind === actor.kind)) actors.push(actor);
  }
  for (const [language, name] of Object.entries(entry.names)) {
    const previous = existing.names[language];
    if (!previous) { existing.names[language] = name; continue; }
    const label = previous.label || name.label;
    const aliases = uniqueNames([...(previous.aliases || []), ...(name.aliases || []), name.label]
      .filter(alias => alias !== label));
    existing.names[language] = { ...(label ? { label } : {}), ...(aliases.length ? { aliases } : {}), source: name.source };
  }
}

/** 网络授权、超时、重定向、限速与总请求预算由传输边界统一处理。 */
export function createGlossaryClients(request: (source: "tvmaze" | "anilist", url: string, body?: string) => Promise<unknown>): GlossaryClients {
  async function graphql(query: string, variables: Record<string, string | number>): Promise<Record<string, unknown>> {
    const response = await request("anilist", ANILIST, JSON.stringify({ query, variables }));
    if (!isRecord(response) || (Array.isArray(response.errors) && response.errors.length) || !isRecord(response.data))
      throw new Error("glossary_network");
    return response.data;
  }
  function validId(id: string): void { if (!ID.test(id)) throw new Error("glossary_invalid"); }
  const tvmaze: GlossaryClients["tvmaze"] = {
    async search(query) {
      const value = text(query);
      if (!value) return [];
      const response = await request("tvmaze", `${TVMAZE}/search/shows?q=${encodeURIComponent(value)}`);
      if (!Array.isArray(response)) throw new Error("glossary_network");
      const candidates = new Map<string, GlossaryCandidate>();
      for (const row of response) {
        const candidate = tvmazeCandidate(isRecord(row) ? row.show : undefined);
        if (candidate) candidates.set(candidate.id!, candidate);
        if (candidates.size >= 10) break;
      }
      return [...candidates.values()];
    },
    async lookup(links) {
      const imdb = typeof links.imdb === "string" && /^tt\d{1,15}$/.test(links.imdb) ? links.imdb : undefined;
      const tvdb = identifier(links.tvdb);
      if (!imdb && !tvdb) return [];
      const response = await request("tvmaze", `${TVMAZE}/lookup/shows?${imdb ? `imdb=${imdb}` : `thetvdb=${tvdb}`}`);
      if (response === null) return [];
      const candidate = tvmazeCandidate(response);
      if (!candidate) throw new Error("glossary_network");
      return [candidate];
    },
    async akas(id) {
      validId(id);
      const response = await request("tvmaze", `${TVMAZE}/shows/${id}/akas`);
      if (!Array.isArray(response)) throw new Error("glossary_network");
      return uniqueNames(response.filter(isRecord).map(row => row.name), 32);
    },
    async load(id, sourceLanguage, targetLanguage) {
      validId(id);
      // 同源串行；不让演员请求越过后台每域名的限速与识别预算。
      const show = await request("tvmaze", `${TVMAZE}/shows/${id}`);
      const candidate = tvmazeCandidate(show);
      if (!candidate || candidate.id !== id) throw new Error("glossary_network");
      const cast = await request("tvmaze", `${TVMAZE}/shows/${id}/cast`);
      if (!Array.isArray(cast)) throw new Error("glossary_network");
      const languages = [...new Set([sourceLanguage, targetLanguage])];
      const entries = new Map<string, GlossaryEntry>();
      for (const row of cast) {
        if (!isRecord(row)) continue;
        for (const [key, kind, prefix] of [["person", "person", "p"], ["character", "character", "c"]] as const) {
          const entity = row[key];
          if (!isRecord(entity)) continue;
          const entityId = identifier(entity.id), label = text(entity.name);
          if (!entityId || !label) continue;
          const names: Record<string, GlossaryName> = {};
          // TVmaze 的无语言标签拉丁字母名称只作为英文锚点，不伪造日语或其它译名。
          if (scriptLanguage(label) === "en") for (const language of languages)
            if (languageBase(language) === "en") names[language] = { label, source: "tvmaze" };
          const actorId = kind === "character" && isRecord(row.person) ? identifier(row.person.id) : undefined;
          mergeEntry(entries, { entityId: `tvmaze:${prefix}:${entityId}`, kind, names, externalRefs: { tvmaze: entityId },
            bridgeNames: bridgeNames(label, "tvmaze"), ...(actorId ? { actors: [{ entityId: `tvmaze:p:${actorId}`,
              source: "tvmaze", kind: row.voice === true ? "voice" : "cast" }] } : {}) });
        }
      }
      return { title: candidate.title, entries: [...entries.values()], links: candidate.links };
    },
  };
  const anilist: GlossaryClient = {
    async search(query) {
      const value = text(query);
      if (!value) return [];
      const data = await graphql(SEARCH, { search: value });
      if (!isRecord(data.Page) || !Array.isArray(data.Page.media)) throw new Error("glossary_network");
      const candidates = new Map<string, GlossaryCandidate>();
      for (const row of data.Page.media) {
        const candidate = anilistCandidate(row);
        if (candidate) candidates.set(candidate.id!, candidate);
      }
      return [...candidates.values()];
    },
    async load(id, sourceLanguage, targetLanguage) {
      validId(id);
      const numericId = Number(id);
      if (!Number.isSafeInteger(numericId) || numericId > 2147483647) throw new Error("glossary_invalid");
      const languages = [...new Set([sourceLanguage, targetLanguage])];
      const entries = new Map<string, GlossaryEntry>();
      let candidate: GlossaryCandidate | undefined, title: string | undefined;
      for (let page = 1; ; page++) {
        const data = await graphql(LOAD, { id: numericId, page });
        const media = data.Media;
        if (!isRecord(media) || identifier(media.id) !== id || !isRecord(media.characters) || !Array.isArray(media.characters.edges) ||
          !isRecord(media.characters.pageInfo) || typeof media.characters.pageInfo.hasNextPage !== "boolean")
          throw new Error("glossary_network");
        if (!candidate) {
          candidate = anilistCandidate(media);
          if (!candidate) throw new Error("glossary_network");
          if (isRecord(media.title)) {
            title = languageBase(targetLanguage) === candidate.originalLanguage ? text(media.title.native) :
              languageBase(targetLanguage) === "en" ? text(media.title.english) || text(media.title.romaji) :
              languageBase(sourceLanguage) === candidate.originalLanguage ? text(media.title.native) : undefined;
          }
          title ||= candidate.title;
        }
        for (const edge of media.characters.edges) {
          if (!isRecord(edge)) continue;
          const actors: NonNullable<GlossaryEntry["actors"]> = [];
          if (Array.isArray(edge.voiceActors)) for (const actor of edge.voiceActors) {
            if (!isRecord(actor)) continue;
            const entityId = identifier(actor.id);
            if (!entityId) continue;
            const actorId = `anilist:p:${entityId}`;
            mergeEntry(entries, { entityId: actorId, kind: "person", bridgeNames: bridgeNames(actor.name, "anilist"),
              names: anilistNames(actor.name, languages, "ja"), externalRefs: { anilist: entityId } });
            actors.push({ entityId: actorId, source: "anilist", kind: "voice" });
          }
          if (isRecord(edge.node)) {
            const entityId = identifier(edge.node.id);
            if (entityId) mergeEntry(entries, { entityId: `anilist:c:${entityId}`, kind: "character", actors,
              bridgeNames: bridgeNames(edge.node.name, "anilist"),
              names: anilistNames(edge.node.name, languages, candidate.originalLanguage), externalRefs: { anilist: entityId } });
          }
        }
        if (!media.characters.pageInfo.hasNextPage) break;
        // 不能把失败或预算耗尽的后续页当成完整作品缓存；由传输边界中止并报告该源失败。
      }
      return { title: title!, entries: [...entries.values()], links: candidate!.links };
    },
  };
  return { tvmaze, anilist };
}
