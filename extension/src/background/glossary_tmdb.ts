// [INPUT]: 受后台请求预算保护的 TMDB 传输、作品标题或外部编号和当前语言对。
// [OUTPUT]: 区分剧集与电影的作品候选、跨源编号和人物/角色名称证据。
// [POS]: TMDB 术语表适配器；不用字幕、凭证或分集简介。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_LABEL_LENGTH, type GlossaryCandidate, type GlossaryEntry,
  type GlossaryLinks, type GlossaryName } from "../glossary";
import { isRecord } from "./types";

export const TMDB_API = "https://api.themoviedb.org/3";
const WORK_ID = /^(tv|movie):([1-9]\d{0,14})$/;
const IMDB_WORK_ID = /^tt\d{1,16}$/;
const IMDB_PERSON_ID = /^nm\d{1,16}$/;
const WIKIDATA_ID = /^Q[1-9]\d{0,15}$/;
const LATIN = /\p{Script=Latin}/u;
const LATIN_NAME = /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\p{Zs}]+$/u;
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const BASE_LOCALE = "en-US";
const CREDITS = { tv: "aggregate_credits", movie: "credits" } as const;
const MAX_ENRICHED_PEOPLE = 2;

type WorkType = "tv" | "movie";
type WorkId = { type: WorkType; id: string };
type Row = Record<string, unknown>;
type Request = (url: string, optional?: true) => Promise<unknown>;
type Person = { id: string; name?: string; original?: string; roles: Array<{ name: string; credit?: string }> };
type Evidence = { name: string; language?: string };

export function parseTmdbWorkId(value: unknown): WorkId | undefined {
  if (typeof value !== "string") return;
  const match = WORK_ID.exec(value);
  if (!match) return;
  const [, type, id] = match;
  if ((type === "tv" || type === "movie") && id) return { type, id };
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const clean = value.trim();
  if (clean && clean.length <= GLOSSARY_MAX_LABEL_LENGTH && !/[\u0000-\u001f\u007f]/.test(clean)) return clean;
}

function idString(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
  if (typeof value === "string" && /^[1-9]\d{0,14}$/.test(value)) return value;
}

function records(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function normalizedName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function cleanId(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value === "string" && pattern.test(value)) return value;
}

function count(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
}

function requestLanguage(language: string): string | undefined {
  const locale = new Intl.Locale(language);
  if (locale.language.length !== 2) return;
  const { region } = locale;
  if (locale.language === "zh") {
    if (locale.script === "Hans") return region && ["CN", "SG", "MY"].includes(region) ? `zh-${region}` : "zh-CN";
    if (locale.script === "Hant") return region && ["TW", "HK", "MO"].includes(region) ? `zh-${region}` : "zh-TW";
  }
  return `${locale.language}-${region ?? locale.maximize().region ?? "US"}`;
}

function workLanguage(work: Row): string | undefined {
  const language = cleanId(work.original_language, /^[a-z]{2}$/);
  if (language !== "zh") return language;
  const countries = Array.isArray(work.origin_country) ? work.origin_country : [];
  const scripts = new Set(countries.map(country => ["CN", "SG", "MY"].includes(country) ? "Hans"
    : ["TW", "HK", "MO"].includes(country) ? "Hant" : undefined).filter(Boolean));
  if (scripts.size === 1) return `zh-${[...scripts][0]}`;
  return "zh";
}

function sameLanguage(requested: string, evidence: string): boolean {
  const a = new Intl.Locale(requested), b = new Intl.Locale(evidence);
  if (a.language !== b.language) return false;
  if (a.language === "zh" && !b.region && !b.script) return !a.region && !a.script;
  if (a.language === "zh" || a.script || b.script) return a.maximize().script === b.maximize().script;
  return true;
}

function fitsScript(name: string, language: string): boolean {
  const script = new Intl.Locale(language).maximize().script;
  if (!script) return false;
  if (script === "Jpan") return KANA.test(name) || HAN.test(name) && !HANGUL.test(name);
  if (script === "Kore") return HANGUL.test(name);
  if (script === "Hans" || script === "Hant") return HAN.test(name) && !KANA.test(name) && !HANGUL.test(name);
  try { return new RegExp(`\\p{Script=${script}}`, "u").test(name); }
  catch { return false; } // ISO 15924 合字代码不总是 Unicode Script 属性。
}

function untaggedLanguage(name: string, native: string | undefined, original: boolean): string | undefined {
  if (KANA.test(name)) return "ja";
  if (HANGUL.test(name)) return "ko";
  if (native && (original || HAN.test(name) || new Intl.Locale(native).language === "en") && fitsScript(name, native))
    return native;
}

function workLinks(work: Row, typed: string): GlossaryLinks {
  const external = isRecord(work.external_ids) ? work.external_ids : {};
  const imdb = cleanId(external.imdb_id, IMDB_WORK_ID) ?? cleanId(work.imdb_id, IMDB_WORK_ID);
  const wikidata = cleanId(external.wikidata_id, WIKIDATA_ID);
  const tvdb = typed.startsWith("tv:") ? idString(external.tvdb_id) : undefined;
  return { tmdb: typed, ...(imdb ? { imdb } : {}), ...(wikidata ? { wikidata } : {}), ...(tvdb ? { tvdb } : {}) };
}

function translatedTitles(work: Row, type: WorkType) {
  const wrapper = isRecord(work.translations) ? work.translations : {};
  return records(wrapper.translations).flatMap(row => {
    const language = cleanId(row.iso_639_1, /^[a-z]{2}$/);
    const region = cleanId(row.iso_3166_1, /^[A-Z]{2}$/);
    const data = isRecord(row.data) ? row.data : {};
    const title = text(type === "tv" ? data.name : data.title);
    return language && title ? [{ title, language: region ? `${language}-${region}` : language }] : [];
  });
}

function titleNames(work: Row, type: WorkType): string[] {
  const wrapper = isRecord(work.alternative_titles) ? work.alternative_titles : {};
  const alternative = records(type === "tv" ? wrapper.results : wrapper.titles);
  return [...new Set([
    text(type === "tv" ? work.name : work.title), text(type === "tv" ? work.original_name : work.original_title),
    ...translatedTitles(work, type).map(row => row.title), ...alternative.map(row => text(row.title)),
  ].filter((title): title is string => title !== undefined))];
}

function candidate(work: Row, type: WorkType): GlossaryCandidate | undefined {
  const id = idString(work.id);
  if (!id || work.adult === true) return;
  const titles = titleNames(work, type);
  const [title] = titles;
  if (!title) return;
  const typed = `${type}:${id}`;
  const date = type === "tv" ? work.first_air_date : work.release_date;
  const year = typeof date === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 4) : undefined;
  return { source: "tmdb", id: typed, title, titles, links: workLinks(work, typed), year,
    kind: type === "tv" ? "series" : "standalone", originalLanguage: workLanguage(work),
    episodeCount: type === "tv" ? count(work.number_of_episodes) : undefined,
    seasonCount: type === "tv" ? count(work.number_of_seasons) : undefined };
}

function parseCast(value: unknown, type: WorkType, workId: string): Person[] {
  if (!isRecord(value) || (value.id !== undefined && idString(value.id) !== workId) || !Array.isArray(value.cast))
    throw new Error("glossary_response");
  return records(value.cast).flatMap(row => {
    const id = idString(row.id);
    if (!id) return [];
    const roles = (type === "tv" ? records(row.roles) : [row]).flatMap(role => {
      const name = text(role.character);
      return name ? [{ name, credit: text(role.credit_id) }] : [];
    });
    return [{ id, name: text(row.name), original: text(row.original_name), roles }];
  });
}

function entryNames(evidence: Evidence[], languages: string[]): Pick<GlossaryEntry, "names" | "bridgeNames"> {
  const names: Record<string, GlossaryName> = {};
  const bridges = new Set<string>();
  for (const { name } of evidence) if (LATIN.test(name) && LATIN_NAME.test(name)) bridges.add(name);
  for (const language of languages) {
    const values = new Set<string>();
    for (const item of evidence) {
      if (item.language && sameLanguage(language, item.language)) values.add(item.name);
      if (values.size > GLOSSARY_MAX_ALIASES) break;
    }
    const [label, ...aliases] = values;
    if (label) names[language] = { label, source: "tmdb", ...(aliases.length ? { aliases } : {}) };
  }
  return { names, ...(bridges.size ? { bridgeNames: [...bridges].slice(0, GLOSSARY_MAX_ALIASES)
    .map((name) => ({ text: name, source: "tmdb" as const })) } : {}) };
}

async function characterId(workId: string, name: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name));
  return `tmdb:${workId}:c:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function castEvidence(samples: Array<{ locale: string; cast: Person[] }>, native: string | undefined) {
  const people = new Map<string, Evidence[]>();
  const characters = new Map<string, { names: Evidence[]; actors: Set<string> }>();
  const personNames = new Map<string, Set<string>>();
  const roleCredits = new Map<string, string | null>();
  for (const { locale, cast } of samples) for (const actor of cast) {
    const baseline = locale === BASE_LOCALE;
    const nativeLocale = !!native && sameLanguage(locale, native);
    const actorNames = people.get(actor.id) ?? [];
    const seenNames = personNames.get(actor.id) ?? new Set<string>();
    people.set(actor.id, actorNames);
    personNames.set(actor.id, seenNames);
    if (actor.original) actorNames.push({ name: actor.original, language: untaggedLanguage(actor.original, native, false) });
    if (actor.name) {
      const name = normalizedName(actor.name), original = actor.original && normalizedName(actor.original);
      const changed = !baseline && seenNames.size > 0 && !seenNames.has(name) && name !== original;
      const english = baseline && original && original !== name && fitsScript(actor.name, BASE_LOCALE);
      const language = english ? BASE_LOCALE : changed && fitsScript(actor.name, locale) ? locale
        : untaggedLanguage(actor.name, native, nativeLocale);
      actorNames.push({ name: actor.name, language });
      if (baseline) seenNames.add(name);
    }
    for (const role of actor.roles) {
      const name = normalizedName(role.name);
      const credit = role.credit ? `${actor.id}:${role.credit}` : undefined;
      const linked = !baseline && credit ? roleCredits.get(credit) : undefined;
      // 演职员记录只用于对齐语言版本，角色键始终取同一作品的基准名称。
      const key = linked ?? name;
      if (baseline && credit) {
        const previous = roleCredits.get(credit);
        roleCredits.set(credit, previous === undefined || previous === name ? name : null);
      }
      const changed = linked && linked !== name;
      const language = changed && fitsScript(role.name, locale) ? locale : untaggedLanguage(role.name, native, nativeLocale);
      const character = characters.get(key) ?? { names: [], actors: new Set<string>() };
      if (changed && nativeLocale && language) for (const evidence of character.names) {
        if (!evidence.language && normalizedName(evidence.name) === key && fitsScript(evidence.name, BASE_LOCALE))
          evidence.language = BASE_LOCALE;
      }
      character.names.push({ name: role.name, language });
      character.actors.add(actor.id);
      characters.set(key, character);
    }
  }
  return { people, characters };
}

export function createTmdbClient(request: Request, sourceLanguage: string, targetLanguage: string) {
  const languages = [...new Set([sourceLanguage, targetLanguage])];
  const locale = requestLanguage(sourceLanguage) ?? BASE_LOCALE;
  const details = new Map<string, Promise<Row | undefined>>();
  function get(path: string, parameters: Record<string, string>, optional?: true) {
    return request(`${TMDB_API}${path}?${new URLSearchParams(parameters)}`, optional);
  }
  function workCandidates(rows: unknown, type?: WorkType): GlossaryCandidate[] {
    const candidates = new Map<string, GlossaryCandidate>();
    for (const row of records(rows)) {
      const mediaType = type ?? row.media_type;
      if (mediaType !== "tv" && mediaType !== "movie") continue;
      const result = candidate(row, mediaType);
      if (result?.id && !candidates.has(result.id)) candidates.set(result.id, result);
    }
    return [...candidates.values()];
  }
  async function search(query: string): Promise<GlossaryCandidate[]> {
    const value = query.trim();
    if (!value) return [];
    const response = await get("/search/multi", { query: value, language: locale, include_adult: "false" });
    if (!isRecord(response) || !Array.isArray(response.results)) throw new Error("glossary_response");
    return workCandidates(response.results);
  }
  async function lookup(links: GlossaryLinks): Promise<GlossaryCandidate[]> {
    const ids = { imdb: cleanId(links.imdb, IMDB_WORK_ID), wikidata: cleanId(links.wikidata, WIKIDATA_ID), tvdb: idString(links.tvdb) };
    for (const key of ["imdb", "wikidata", "tvdb"] as const) {
      const id = ids[key];
      if (!id) continue;
      const found = await get(`/find/${id}`, { external_source: `${key}_id`, language: locale });
      if (!isRecord(found) || !Array.isArray(found.movie_results) || !Array.isArray(found.tv_results))
        throw new Error("glossary_response");
      const matches = [...(key === "tvdb" ? [] : workCandidates(found.movie_results, "movie")), ...workCandidates(found.tv_results, "tv")];
      if (matches.length) return matches.map(match => ({ ...match, links: { ...match.links, [key]: id } }));
    }
    return [];
  }
  async function workDetails(typed: string, work: WorkId, optional?: true): Promise<Row | undefined> {
    let pending = details.get(typed);
    if (!pending) {
      pending = get(`/${work.type}/${work.id}`, {
        language: BASE_LOCALE, append_to_response: `external_ids,translations,alternative_titles,${CREDITS[work.type]}`,
      }, optional).then(value => {
        if (value === undefined && optional) return;
        if (!isRecord(value) || idString(value.id) !== work.id) throw new Error("glossary_response");
        return value;
      });
      details.set(typed, pending);
      void pending.then(value => { if (!value) details.delete(typed); }, () => details.delete(typed));
    }
    return pending;
  }
  async function describe(typed: string): Promise<GlossaryCandidate | undefined> {
    const work = parseTmdbWorkId(typed);
    if (!work) return;
    const value = await workDetails(typed, work, true);
    return value && candidate(value, work.type);
  }
  async function load(typed: string) {
    const work = parseTmdbWorkId(typed);
    if (!work) throw new Error("glossary_invalid");
    const path = `/${work.type}/${work.id}`, creditPath = CREDITS[work.type];
    const value = await workDetails(typed, work);
    const item = value && candidate(value, work.type);
    if (!value || !item) throw new Error("glossary_response");
    const native = item.originalLanguage;
    const samples = [{ locale: BASE_LOCALE, cast: parseCast(value[creditPath], work.type, work.id) }];
    const otherLocales = new Set(languages.map(requestLanguage));
    otherLocales.delete(BASE_LOCALE);
    for (const requested of otherLocales) if (requested) {
      const cast = await get(`${path}/${creditPath}`, { language: requested });
      samples.push({ locale: requested, cast: parseCast(cast, work.type, work.id) });
    }
    const { people, characters } = castEvidence(samples, native);
    const personalRefs = new Map<string, GlossaryLinks>();
    let attempted = 0;
    for (const [id, names] of people) {
      if (attempted >= MAX_ENRICHED_PEOPLE) break;
      attempted++;
      const extra = await get(`/person/${id}`, { language: locale, append_to_response: "external_ids" }, true);
      if (!isRecord(extra) || idString(extra.id) !== id) continue;
      const external = isRecord(extra.external_ids) ? extra.external_ids : {};
      const imdb = cleanId(external.imdb_id, IMDB_PERSON_ID) ?? cleanId(extra.imdb_id, IMDB_PERSON_ID);
      const wikidata = cleanId(external.wikidata_id, WIKIDATA_ID);
      personalRefs.set(id, { ...(imdb ? { imdb } : {}), ...(wikidata ? { wikidata } : {}) });
      for (const value of Array.isArray(extra.also_known_as) ? extra.also_known_as : []) {
        const name = text(value);
        if (name && !names.some(evidence => evidence.name === name && evidence.language))
          names.push({ name, language: untaggedLanguage(name, native, false) });
      }
    }
    const entries: GlossaryEntry[] = [];
    for (const [id, names] of people) entries.push({ entityId: `tmdb:p:${id}`, kind: "person",
      externalRefs: { tmdb: id, ...personalRefs.get(id) }, ...entryNames(names, languages) });
    const roles = await Promise.all([...characters].map(async ([key, character]): Promise<GlossaryEntry> => ({
      entityId: await characterId(typed, key), kind: "character",
      actors: [...character.actors].map(id => ({ entityId: `tmdb:p:${id}`, source: "tmdb" as const, kind: "cast" as const })),
      ...entryNames(character.names, languages),
    })));
    entries.push(...roles);
    const titles: Record<string, string> = {};
    const translated = translatedTitles(value, work.type);
    const originalTitle = text(work.type === "tv" ? value.original_name : value.original_title);
    for (const language of languages) {
      const requested = requestLanguage(language);
      const exact = translated.find(row => row.language === requested);
      const matching = exact?.title ?? (native && sameLanguage(language, native) ? originalTitle : undefined)
        ?? translated.find(row => sameLanguage(language, row.language))?.title;
      if (matching) titles[language] = matching;
    }
    return { title: titles[sourceLanguage] ?? item.title, titles, links: item.links, entries };
  }
  return { search, lookup, describe, load };
}
