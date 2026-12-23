// [INPUT]: 用户允许的作品元数据、两种请求语言、交互模式与可选域名授权。
// [OUTPUT]: 返回含简介/年份和已验证外部编号的作品候选及无描述的实体名称。
// [POS]: Wikidata 多语言锚点与跨源编号桥接；通过共享限速网络边界请求。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_LABEL_LENGTH, type GlossaryCandidate, type GlossaryEntry, type GlossaryLinks, type GlossaryName } from "../glossary";
import type { BackgroundSettings } from "./background_settings";
import { createGlossaryTransport, type GlossaryTransport } from "./glossary_transport";
import { parseTmdbWorkId } from "./glossary_tmdb";
import { isRecord } from "./types";

const QID = /^Q[1-9]\d{0,15}$/;
const LINK_PROPERTIES: Array<["tvmaze" | "anilist" | "imdb", string, RegExp]> = [
  ["tvmaze", "P8600", /^[1-9]\d{0,15}$/], ["anilist", "P8729", /^[1-9]\d{0,15}$/], ["imdb", "P345", /^tt\d{1,16}$/],
];
const TMDB_MOVIE = "P4947";
const TMDB_TV = "P4983";
const TMDB_NUMBER = /^[1-9]\d{0,14}$/;
const API = "https://www.wikidata.org/w/api.php";
const QUERY = "https://query.wikidata.org/sparql";
const CHINESE_REGIONS = ["tw", "hk", "mo", "cn", "sg", "my"];
const TRADITIONAL_REGIONS = ["tw", "hk", "mo"];
const SIMPLIFIED_REGIONS = ["cn", "sg", "my"];
const REGIONAL_CODES: Readonly<Record<string, true | undefined>> = {
  "en-us": true, "en-ca": true, "en-gb": true, "pt-br": true, "es-419": true, "de-at": true,
  "de-ch": true, "ko-kp": true, "se-fi": true, "se-no": true, "se-se": true,
};
const SCRIPT_CODES: Readonly<Record<string, true | undefined>> = {
  "aeb-arab": true, "aeb-latn": true, "ady-cyrl": true, "ban-bali": true, "bbc-latn": true, "bug-bugi": true,
  "cdo-hant": true, "cdo-latn": true, "cpx-hans": true, "cpx-hant": true, "cpx-latn": true,
  "crh-cyrl": true, "crh-latn": true, "gan-hans": true, "gan-hant": true, "gju-arab": true, "gju-deva": true,
  "gom-deva": true, "gom-latn": true, "hak-hans": true, "hak-hant": true, "hak-latn": true, "hif-latn": true,
  "hoc-latn": true, "ike-cans": true, "ike-latn": true, "isv-cyrl": true, "isv-latn": true, "jv-java": true,
  "kbd-cyrl": true, "kk-arab": true, "kk-cyrl": true, "kk-latn": true, "ks-arab": true, "ks-deva": true,
  "ku-arab": true, "ku-latn": true, "mnc-latn": true, "mnc-mong": true, "ms-arab": true, "nan-hant": true,
  "osa-latn": true, "ruq-cyrl": true, "ruq-latn": true, "shi-latn": true, "shi-tfng": true, "shy-latn": true,
  "skr-arab": true, "tg-cyrl": true, "tg-latn": true, "tly-cyrl": true, "tt-cyrl": true, "tt-latn": true,
  "ug-arab": true, "ug-latn": true, "uz-cyrl": true, "uz-latn": true, "wuu-hans": true, "wuu-hant": true,
  "yue-hans": true, "yue-hant": true, "zgh-latn": true,
};
export type GlossaryLookupMode = "background" | "interactive";
export type WikidataGlossary = { title: string; titles?: Record<string, string>; entries: GlossaryEntry[]; links?: GlossaryLinks };
export interface GlossaryWikidata {
  resolveLinks?(links: GlossaryLinks, sourceLanguage: string, targetLanguage: string): Promise<GlossaryCandidate[]>;
  scoped?(claim: () => AbortSignal): GlossaryWikidata;
  resolveNetflix(netflixId: string, sourceLanguage: string, targetLanguage: string): Promise<GlossaryCandidate[]>;
  search(query: string, sourceLanguage: string, targetLanguage: string, mode?: GlossaryLookupMode): Promise<GlossaryCandidate[]>;
  load(qid: string, sourceLanguage: string, targetLanguage: string, mode?: GlossaryLookupMode): Promise<WikidataGlossary>;
}

/** 只使用同一语言的 BCP-47 回退；中文地区保留对应文字体系，不跨简繁。 */
export function glossaryLanguages(language: string): string[] {
  const tag = language.toLowerCase();
  const parts = tag.split("-");
  const base = parts[0]!;
  if (base === "zh") {
    const script = parts.find((part, index) => index > 0 && /^[a-z]{4}$/.test(part));
    if (script && !["hans", "hant"].includes(script)) return [];
    const traditional = parts.includes("hant") || (!parts.includes("hans") && parts.some((part) => TRADITIONAL_REGIONS.includes(part)));
    const simplified = parts.includes("hans") || parts.some((part) => SIMPLIFIED_REGIONS.includes(part));
    const region = parts.find((part) => CHINESE_REGIONS.includes(part));
    const compatibleRegion = region && (!parts.includes("hant") || TRADITIONAL_REGIONS.includes(region)) &&
      (!parts.includes("hans") || SIMPLIFIED_REGIONS.includes(region));
    // 显式脚本优先于冲突地区；不请求 zh-hant-cn 或不支持的组合代码。
    return [...new Set([...(compatibleRegion ? ["zh-" + region] : []), ...(traditional ? ["zh-hant"] : simplified ? ["zh-hans"] : ["zh"])])];
  }
  const normalized = base === "iw" ? "he" : base === "in" ? "id" : base === "ji" ? "yi" : base;
  const candidates: string[] = [];
  const exact = tag.replace(/^[^-]+/, normalized);
  if (REGIONAL_CODES[exact] === true) candidates.push(exact);
  // 仅请求 Wikidata 的真实代码；es-MX、ko-KR 等地区标签回到同一语言。
  const script = parts.find((part, index) => index > 0 && /^[a-z]{4}$/.test(part));
  if (script) {
    const code = normalized + "-" + script;
    if (normalized === "sr" && ["latn", "cyrl"].includes(script)) candidates.push(script === "latn" ? "sr-el" : "sr-ec");
    else if (SCRIPT_CODES[code] === true) candidates.push(code);
    // 原语言的默认脚本可安全使用基础代码；绝不借用其它脚本的名称。
    try { if (new Intl.Locale(normalized).maximize().script?.toLowerCase() === script) candidates.push(normalized); } catch { /* 无可用同脚本基础语言。 */ }
  } else candidates.push(normalized);
  return [...new Set(candidates)];
}

export function createGlossaryWikidata({ runtime, settings, fetch: fetcher = globalThis.fetch, now = Date.now,
  timeoutMs = 8000, minIntervalMs = 1000, transport = createGlossaryTransport({ runtime, settings, fetch: fetcher, now, timeoutMs, minIntervalMs }) }: {
  transport?: GlossaryTransport;
  runtime: typeof chrome;
  settings: Pick<BackgroundSettings, "read">;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  timeoutMs?: number;
  minIntervalMs?: number;
}): GlossaryWikidata {
  const languageChains = new Map<string, string[]>();
  function codes(language: string): string[] {
    let values = languageChains.get(language);
    if (!values) { values = glossaryLanguages(language); languageChains.set(language, values); }
    return values;
  }
  function scoped(claim?: () => AbortSignal): GlossaryWikidata {
  function request(url: string): Promise<unknown> {
    return transport("wikidata", url, undefined, claim?.());
  }
  function api(parameters: Record<string, string>, mode: GlossaryLookupMode = "background"): Promise<unknown> {
    // 仅等待结果的编辑器操作省略 maxlag，自动任务遵守 Wikimedia 的后台负载建议。
    return request(API + "?" + new URLSearchParams({ format: "json", formatversion: "2", origin: "*",
      ...(mode === "background" ? { maxlag: "5" } : {}), ...parameters }));
  }
  function sparql(query: string): Promise<unknown> {
    return request(QUERY + "?" + new URLSearchParams({ query, format: "json" }));
  }
  function bindings(data: unknown): Record<string, unknown>[] {
    if (!isRecord(data) || !isRecord(data.results) || !Array.isArray(data.results.bindings) ||
      !data.results.bindings.every(isRecord)) throw new Error("glossary_response");
    return data.results.bindings;
  }
  function qidFrom(value: unknown): string | undefined {
    if (!isRecord(value) || typeof value.value !== "string") return undefined;
    const id = value.value.match(/^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,15})$/)?.[1];
    return id && QID.test(id) ? id : undefined;
  }
  function workIds(data: unknown): string[] {
    const ids = new Set<string>();
    for (const row of bindings(data)) {
      const id = qidFrom(row.work);
      if (!id) throw new Error("glossary_response");
      ids.add(id);
    }
    return [...ids];
  }
  async function entities(ids: string[], sourceLanguage: string, targetLanguage: string,
    mode: GlossaryLookupMode = "background", candidateMetadata = false): Promise<Map<string, Record<string, unknown>>> {
    const entities = new Map<string, Record<string, unknown>>();
    const languages = [...new Set([...codes(sourceLanguage), ...codes(targetLanguage)])];
    if (!languages.length) throw new Error("glossary_language");
    if (!candidateMetadata && !languages.includes("en")) languages.push("en");
    for (let start = 0; start < ids.length; start += 50) {
      const data = await api({ action: "wbgetentities", ids: ids.slice(start, start + 50).join("|"),
        props: candidateMetadata ? "labels|aliases|descriptions|claims" : "labels|aliases", languages: languages.join("|"), redirects: "yes" }, mode);
      if (!isRecord(data) || !isRecord(data.entities)) throw new Error("glossary_response");
      for (const [id, entity] of Object.entries(data.entities)) if (QID.test(id) && isRecord(entity) && entity.missing === undefined)
        entities.set(id, entity);
      // Wikidata 重定向以原请求 QID 绑定结果，避免手动指定别名 QID 后丢失名称。
      if (Array.isArray(data.redirects)) for (const redirect of data.redirects) {
        if (isRecord(redirect) && typeof redirect.from === "string" && typeof redirect.to === "string") {
          const entity = entities.get(redirect.to);
          if (entity) entities.set(redirect.from, entity);
        }
      }
    }
    return entities;
  }
  function name(entity: Record<string, unknown> | undefined, language: string): GlossaryName | undefined {
    if (!entity) return undefined;
    const labels = isRecord(entity.labels) ? entity.labels : {};
    const aliases = isRecord(entity.aliases) ? entity.aliases : {};
    let label: string | undefined;
    const names = new Set<string>();
    for (const code of codes(language)) {
      const value = labels[code];
      if (!label && isRecord(value) && value.language === code && typeof value.value === "string" &&
        value.value.length <= GLOSSARY_MAX_LABEL_LENGTH && value.value.trim()) label = value.value;
      const values = aliases[code];
      if (Array.isArray(values)) for (const alias of values) if (names.size < GLOSSARY_MAX_ALIASES && isRecord(alias) &&
        alias.language === code && typeof alias.value === "string" && alias.value.length <= GLOSSARY_MAX_LABEL_LENGTH && alias.value.trim()) names.add(alias.value);
    }
    return label || names.size ? { ...(label ? { label } : {}), ...(names.size ? { aliases: [...names] } : {}), source: "wikidata" } : undefined;
  }
  function tmdbLink(typedIds: Set<string>): string | undefined {
    if (typedIds.size === 1) return typedIds.values().next().value;
  }
  function tmdbBindingId(rows: Array<Record<string, unknown>>): string | undefined {
    const typedIds = new Set<string>();
    for (const row of rows) for (const [type, key] of [["movie", "tmdbMovie"], ["tv", "tmdbTv"]] as const) {
      const value = row[key];
      if (isRecord(value) && typeof value.value === "string" && TMDB_NUMBER.test(value.value)) typedIds.add(`${type}:${value.value}`);
    }
    return tmdbLink(typedIds);
  }
  function entityLinks(qid: string, claims: Record<string, unknown>): GlossaryLinks {
    const links: GlossaryLinks = { wikidata: qid };
    for (const [source, property, pattern] of LINK_PROPERTIES) {
      const values = claims[property];
      if (!Array.isArray(values)) continue;
      for (const claim of values) {
        if (!isRecord(claim) || claim.rank === "deprecated" || !isRecord(claim.mainsnak) || !isRecord(claim.mainsnak.datavalue)) continue;
        const value = claim.mainsnak.datavalue.value;
        if (typeof value === "string" && pattern.test(value)) { links[source] = value; break; }
      }
    }
    const typedIds = new Set<string>();
    for (const [type, property] of [["movie", TMDB_MOVIE], ["tv", TMDB_TV]] as const) {
      const values = claims[property];
      if (!Array.isArray(values)) continue;
      for (const claim of values) {
        if (!isRecord(claim) || claim.rank === "deprecated" || !isRecord(claim.mainsnak) || !isRecord(claim.mainsnak.datavalue)) continue;
        const value = claim.mainsnak.datavalue.value;
        if (typeof value === "string" && TMDB_NUMBER.test(value)) typedIds.add(`${type}:${value}`);
      }
    }
    const tmdb = tmdbLink(typedIds);
    if (tmdb) links.tmdb = tmdb;
    return links;
  }
  async function candidates(ids: string[], sourceLanguage: string, targetLanguage: string,
    mode: GlossaryLookupMode = "background"): Promise<GlossaryCandidate[]> {
    if (!ids.length) return [];
    const values = await entities(ids, sourceLanguage, targetLanguage, mode, true);
    return ids.map(qid => {
      const entity = values.get(qid), descriptions = isRecord(entity?.descriptions) ? entity.descriptions : {};
      let description: string | undefined;
      for (const code of [...codes(targetLanguage), ...codes(sourceLanguage)]) {
        const value = descriptions[code];
        if (isRecord(value) && value.language === code && typeof value.value === "string" && value.value.trim() &&
          value.value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value.value)) { description = value.value.trim(); break; }
      }
      const claims = isRecord(entity?.claims) ? entity.claims : {};
      const dates: string[] = [];
      for (const property of ["P577", "P580"]) if (Array.isArray(claims[property])) for (const claim of claims[property]) {
        if (!isRecord(claim) || claim.rank === "deprecated" || !isRecord(claim.mainsnak) || !isRecord(claim.mainsnak.datavalue) ||
          !isRecord(claim.mainsnak.datavalue.value)) continue;
        const time = claim.mainsnak.datavalue.value.time, precision = claim.mainsnak.datavalue.value.precision;
        if (typeof time === "string" && typeof precision === "number" && precision >= 9) {
          const year = time.match(/^\+(\d{4})-\d{2}-\d{2}T/)?.[1];
          if (year && year !== "0000") dates.push(year);
        }
      }
      dates.sort();
      const links = entityLinks(qid, claims), tmdb = parseTmdbWorkId(links.tmdb);
      return { qid, links, title: name(entity, targetLanguage)?.label || name(entity, sourceLanguage)?.label || qid,
        ...(tmdb ? { kind: tmdb.type === "tv" ? "series" as const : "standalone" as const } : {}),
        ...(description ? { description } : {}), ...(dates.length ? { year: dates[0] } : {}) };
    });
  }
  async function resolveNetflix(netflixId: string, sourceLanguage: string, targetLanguage: string): Promise<GlossaryCandidate[]> {
    if (!/^\d{1,20}$/.test(netflixId)) throw new Error("glossary_invalid");
    const data = await sparql(`SELECT DISTINCT ?work ?tvmaze ?anilist ?imdb ?tmdbMovie ?tmdbTv WHERE {
      { SELECT DISTINCT ?work WHERE { ?work wdt:P1874 "${netflixId}" . } LIMIT 2 }
      OPTIONAL { ?work wdt:P8600 ?tvmaze . }
      OPTIONAL { ?work wdt:P8729 ?anilist . }
      OPTIONAL { ?work wdt:P345 ?imdb . }
      OPTIONAL { ?work wdt:${TMDB_MOVIE} ?tmdbMovie . }
      OPTIONAL { ?work wdt:${TMDB_TV} ?tmdbTv . }
    }`);
    const ids = workIds(data);
    if (ids.length !== 1) return candidates(ids, sourceLanguage, targetLanguage);
    const [qid] = ids;
    const links: GlossaryLinks = { wikidata: qid };
    const rows = bindings(data);
    for (const row of rows) mergeBindingLinks(links, row);
    const tmdb = tmdbBindingId(rows);
    if (tmdb) links.tmdb = tmdb;
    return [{ qid, links, title: qid }];
  }
  async function resolveLinks(links: GlossaryLinks, sourceLanguage: string, targetLanguage: string): Promise<GlossaryCandidate[]> {
    if (links.wikidata && QID.test(links.wikidata)) return candidates([links.wikidata], sourceLanguage, targetLanguage);
    const clauses: string[] = [];
    for (const [source, property, pattern] of LINK_PROPERTIES) {
      const value = links[source];
      if (value && pattern.test(value)) clauses.push(`{ ?work wdt:${property} "${value}" . }`);
    }
    const tmdb = parseTmdbWorkId(links.tmdb);
    if (tmdb) clauses.push(`{ ?work wdt:${tmdb.type === "movie" ? TMDB_MOVIE : TMDB_TV} "${tmdb.id}" . }`);
    if (!clauses.length) return [];
    const data = await sparql(`SELECT DISTINCT ?work WHERE { ${clauses.join(" UNION ")} } LIMIT 10`);
    const ids = workIds(data);
    return candidates(ids, sourceLanguage, targetLanguage);
  }
  async function search(query: string, sourceLanguage: string, targetLanguage: string,
    mode: GlossaryLookupMode = "background"): Promise<GlossaryCandidate[]> {
    // 搜索只传作品标题；候选简介另从同一语言对的作品实体读取，绝不读取角色简介。
    const languages = [...new Set([...codes(sourceLanguage), ...codes(targetLanguage)])];
    if (!languages.length) throw new Error("glossary_language");
    const phrase = query.replace(/[\\"]/g, "\\$&");
    // 语言列表必须在引号内（WikibaseCirrusSearch 的 inlabel 合同），不带 * / + 回退标记。
    const data = await api({ action: "query", list: "search", srsearch: `inlabel:"${phrase}@${languages.join(",")}"`,
      srnamespace: "0", srlimit: "10", srprop: "", srinfo: "" }, mode);
    if (!isRecord(data) || !isRecord(data.query) || !Array.isArray(data.query.search) ||
      !data.query.search.every((row): row is { title: string } => isRecord(row) && typeof row.title === "string" && QID.test(row.title)))
      throw new Error("glossary_response");
    const ids = [...new Set(data.query.search.map(row => row.title))];
    return candidates(ids, sourceLanguage, targetLanguage, mode);
  }
  function mergeBindingLinks(links: GlossaryLinks, row: Record<string, unknown>) {
    for (const [source, , pattern] of LINK_PROPERTIES) {
      const value = row[source];
      if (!links[source] && isRecord(value) && typeof value.value === "string" && pattern.test(value.value)) links[source] = value.value;
    }
  }
  async function load(qid: string, sourceLanguage: string, targetLanguage: string,
    mode: GlossaryLookupMode = "background"): Promise<WikidataGlossary> {
    if (!QID.test(qid)) throw new Error("glossary_invalid");
    const data = await sparql(`SELECT DISTINCT ?entity ?kind ?actor ?credit ?tvmaze ?anilist ?imdb ?tmdbMovie ?tmdbTv WHERE {
      OPTIONAL {
        { wd:${qid} wdt:P161 ?entity . BIND("person" AS ?kind) }
        UNION { wd:${qid} wdt:P725 ?entity . BIND("person" AS ?kind) }
        UNION { wd:${qid} wdt:P674 ?entity . BIND("character" AS ?kind) }
        UNION { wd:${qid} p:P161 ?statement . ?statement ps:P161 ?actor ; pq:P453 ?entity ; wikibase:rank ?rank .
          FILTER (?rank != wikibase:DeprecatedRank) BIND("character" AS ?kind) BIND("cast" AS ?credit) }
        UNION { wd:${qid} p:P725 ?statement . ?statement ps:P725 ?actor ; pq:P453 ?entity ; wikibase:rank ?rank .
          FILTER (?rank != wikibase:DeprecatedRank) BIND("character" AS ?kind) BIND("voice" AS ?credit) }
      }
      OPTIONAL { wd:${qid} wdt:P8600 ?tvmaze . }
      OPTIONAL { wd:${qid} wdt:P8729 ?anilist . }
      OPTIONAL { wd:${qid} wdt:P345 ?imdb . }
      OPTIONAL { wd:${qid} wdt:${TMDB_MOVIE} ?tmdbMovie . }
      OPTIONAL { wd:${qid} wdt:${TMDB_TV} ?tmdbTv . }
    } LIMIT 1000`);
    const kinds = new Map<string, GlossaryEntry["kind"]>();
    const credits = new Map<string, NonNullable<GlossaryEntry["actors"]>>();
    const links: GlossaryLinks = { wikidata: qid };
    const rows = bindings(data), tmdb = tmdbBindingId(rows);
    if (tmdb) links.tmdb = tmdb;
    for (const row of rows) {
      mergeBindingLinks(links, row);
      const id = qidFrom(row.entity);
      if (!id) {
        if (row.entity !== undefined) throw new Error("glossary_response");
        continue;
      }
      const kind = isRecord(row.kind) && row.kind.value === "character" ? "character" : "person";
      if (kind === "character" || !kinds.has(id)) kinds.set(id, kind);
      const actor = qidFrom(row.actor), credit = isRecord(row.credit) ? row.credit.value : undefined;
      if (kind === "character" && actor && actor !== id && (credit === "cast" || credit === "voice")) {
        if (!kinds.has(actor)) kinds.set(actor, "person");
        const actors = credits.get(id) ?? [];
        if (!actors.some(item => item.entityId === actor && item.kind === credit)) actors.push({ entityId: actor, source: "wikidata", kind: credit });
        credits.set(id, actors);
      }
    }
    const values = await entities([...new Set([qid, ...kinds.keys()])], sourceLanguage, targetLanguage, mode);
    const requested = [...new Set([sourceLanguage, targetLanguage])];
    const entries: GlossaryEntry[] = [];
    for (const [entityId, kind] of kinds) {
      const names: Record<string, GlossaryName> = {};
      for (const language of requested) {
        const value = name(values.get(entityId), language);
        if (value) names[language] = value;
      }
      const english = name(values.get(entityId), "en");
      const bridgeNames = [...new Set([english?.label, ...(english?.aliases ?? [])])]
        .filter((text): text is string => !!text && /\p{Script=Latin}/u.test(text) && /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{Zs}]+$/u.test(text))
        .map(text => ({ text, source: "wikidata" as const }));
      entries.push({ entityId, kind, names, bridgeNames, ...(credits.has(entityId) ? { actors: credits.get(entityId) } : {}) });
    }
    const titles: Record<string, string> = {};
    for (const language of requested) { const title = name(values.get(qid), language)?.label; if (title) titles[language] = title; }
    return { title: titles[targetLanguage] || titles[sourceLanguage] || qid, titles, entries, links };
  }
  return { resolveNetflix, resolveLinks, search, load, scoped };
  }
  return scoped();
}
