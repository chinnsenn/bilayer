// [INPUT]: 已核验的播放线索、已启用来源和后台网络通道。
// [OUTPUT]: 有请求预算的作品候选、自动选择和分源加载结果。
// [POS]: 共享识别、接力和刷新预算，失败不污染负缓存。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_SOURCES, type GlossaryCandidate, type GlossaryLinks, type GlossaryMessage, type GlossaryResponse, type GlossarySource } from '../glossary';
import { createGlossaryClients } from './glossary_clients';
import { rankCandidates, searchTerms } from './glossary_rank';
import { lookupMiss, saveMiss } from './glossary_store';
import { createTmdbClient } from './glossary_tmdb';
import type { GlossaryTransport } from './glossary_transport';
import type { GlossaryWikidata, WikidataGlossary } from './glossary_wikidata';

const DEADLINE_MS = 10000, REQUEST_LIMIT = 12, MISS_MS = 86400000;
export interface GlossaryLookup {
  identify(): Promise<Result>;
  relay(links: GlossaryLinks): Promise<GlossaryCandidate[]>;
  load(source: GlossarySource, id: string): Promise<Names | undefined>;
  status(): Partial<GlossaryResponse>;
  sources: GlossarySource[];
  close(): void;
}
type Result = { candidates: GlossaryCandidate[]; automatic?: GlossaryCandidate };
type Names = WikidataGlossary;
export function candidateLinks(candidate: GlossaryCandidate): GlossaryLinks {
  return { ...candidate.links, ...(candidate.qid ? { wikidata: candidate.qid } : {}),
    ...(candidate.source && candidate.id ? { [candidate.source]: candidate.id } : {}) };
}
export function createLookup(message: GlossaryMessage, sources: GlossarySource[], client: GlossaryWikidata,
  transport: GlossaryTransport, now: () => number): GlossaryLookup {
  const { sourceLanguage: from, targetLanguage: to } = message;
  const mode = message.action === 'resolve' ? 'background' : 'interactive';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('glossary_timeout')), DEADLINE_MS);
  async function bounded<T>(operation: () => Promise<T>): Promise<T> {
    const signal = controller.signal;
    if (signal.aborted) throw signal.reason;
    let cancel!: () => void;
    const timeout = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    });
    try { return await Promise.race([operation(), timeout]); }
    finally { signal.removeEventListener('abort', cancel); }
  }
  let remaining = REQUEST_LIMIT;
  const failures: NonNullable<GlossaryResponse['failures']> = {};
  const queried = new Set<GlossarySource>();
  const allowed = new Set(sources.filter(source => source !== 'tvmaze' || message.netflixKind !== 'standalone'));
  function claim() {
    if (controller.signal.aborted || remaining <= 0) throw new Error('glossary_timeout');
    remaining--;
    return controller.signal;
  }
  const wiki = client.scoped?.(claim) ?? client;
  const clients = createGlossaryClients((source, url, body) => transport(source, url, body, claim()));
  const tmdb = createTmdbClient(async (url, optional) => {
    if (!optional) return transport('tmdb', url, undefined, claim());
    if (remaining <= 2 || controller.signal.aborted || failures.tmdb) return;
    try { return await transport('tmdb', url, undefined, claim()); }
    catch (error) {
      if (error instanceof Error && error.message === 'glossary_invalid_key') throw error;
      return undefined;
    }
  }, from, to);
  async function attempt<T>(source: GlossarySource, operation: () => Promise<T>): Promise<T | undefined> {
    queried.add(source);
    try { return await bounded(operation); }
    catch (error) {
      const code = error instanceof Error ? error.message : '';
      failures[source] = code === 'glossary_permission' ? 'permission' : code === 'glossary_backoff' ? 'rate_limit'
        : source === 'tmdb' && code === 'glossary_invalid_key' ? 'invalid_key' : 'network';
      return undefined;
    }
  }
  function status(): Partial<GlossaryResponse> {
    if (!queried.size) return {};
    const errors = Object.values(failures);
    const errorCode = errors.length === queried.size ? errors.every(e => e === 'permission') ? 'permission' : 'network' : undefined;
    return { queried: [...queried], ...(errors.length ? { failures } : {}), ...(errorCode ? { ok: false, errorCode } : {}) };
  }
  const relayed = new Map<string, Promise<GlossaryCandidate[] | undefined>>();
  function relaySource(source: GlossarySource, ids: Array<string | undefined>, operation: () => Promise<GlossaryCandidate[]>) {
    const key = JSON.stringify([source, ids]);
    let pending = relayed.get(key);
    if (!pending && !failures[source]) {
      pending = source === 'tmdb' && mode === 'background' ? (async () => {
        const cacheKey = `relay:${key}`;
        if (await lookupMiss(cacheKey, now())) return [];
        const matches = await attempt(source, operation);
        if (matches && !matches.length && !controller.signal.aborted) await saveMiss(cacheKey, now() + MISS_MS);
        return matches;
      })() : attempt(source, operation);
      relayed.set(key, pending);
    }
    return pending;
  }
  async function relay(links: GlossaryLinks): Promise<GlossaryCandidate[]> {
    const tasks: Array<Promise<GlossaryCandidate[] | undefined> | undefined> = [];
    if (!links.wikidata && allowed.has('wikidata') && wiki.resolveLinks && (links.tvmaze || links.anilist || links.imdb || links.tmdb))
      tasks.push(relaySource('wikidata', [links.tvmaze, links.anilist, links.imdb, links.tmdb], () => wiki.resolveLinks!(links, from, to)));
    if (!links.tvmaze && allowed.has('tvmaze') && (links.imdb || links.tvdb))
      tasks.push(relaySource('tvmaze', [links.imdb, links.tvdb], () => clients.tvmaze.lookup(links)));
    if (!links.tmdb && allowed.has('tmdb') && (links.imdb || links.wikidata || links.tvdb))
      tasks.push(relaySource('tmdb', [links.imdb, links.wikidata, links.tvdb], () => tmdb.lookup(links)));
    return (await Promise.all(tasks)).flatMap(rows => rows ?? []);
  }
  async function identify(): Promise<Result> {
    const manual = message.action === 'search';
    const inputs = manual ? [message.query] : [message.title, ...message.titles ?? []];
    const anime = /^ja(?:-|$)/i.test(from) || /^ja(?:-|$)/i.test(message.originalLanguage ?? '') ||
      inputs.some(t => t && /[\p{Script=Han}\p{Script=Hangul}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(t));
    const active = [...allowed].filter(s => s !== 'anilist' || anime);
    const key = JSON.stringify([message.mediaId.split(':')[0], message.netflixId, message.netflixKind,
      inputs.map(t => t?.normalize('NFKC').trim().toLowerCase()),
      message.year, from, to, active]);
    if (!manual && await lookupMiss(key, now())) {
      for (const source of active) queried.add(source);
      return { candidates: [] };
    }
    const rows: GlossaryCandidate[] = [];
    if (!manual && message.netflixId && message.mediaId.startsWith('netflix:') && allowed.has('wikidata')) {
      const direct = await attempt('wikidata', () => wiki.resolveNetflix(message.netflixId!, from, to));
      if (direct?.length === 1) {
        const [match] = direct;
        const title = match.title === match.qid ? inputs.find(input => input?.trim()) ?? match.title : match.title;
        const automatic = { ...match, title };
        return { automatic, candidates: [automatic] };
      }
      if (direct) rows.push(...direct);
    }
    let romanized: string | undefined;
    if (!active.length || controller.signal.aborted) return { candidates: rows };
    const terms = await bounded(() => searchTerms(message, term => { romanized = term; }));
    const searched = new Map<GlossarySource, Set<string>>();
    async function search(source: GlossarySource, queries: string[]) {
      const tried = searched.get(source) ?? new Set<string>();
      searched.set(source, tried);
      for (const query of queries) {
        if (failures[source] || tried.size >= 4 || (tried.size > 0 && allowed.has('tmdb') && remaining <= 3)) break;
        if (tried.has(query) || (source === 'wikidata' && query === romanized)) continue;
        tried.add(query);
        const hits = await attempt(source, () => source === 'wikidata' ? wiki.search(query, from, to, mode)
          : source === 'tmdb' ? tmdb.search(query) : clients[source].search(query));
        if (hits?.length) { rows.push(...hits); break; }
      }
    }
    await Promise.all(active.map(source => search(source, terms)));
    if (!rows.length) {
      if (!manual && active.length && queried.size && !Object.keys(failures).length && !controller.signal.aborted
        && (!allowed.has('tmdb') || remaining > 3))
        await saveMiss(key, now() + MISS_MS);
      return { candidates: [] };
    }
    let initial = rankCandidates(message, terms, rows);
    const tmdbId = initial.candidates.find(row => row.source === 'tmdb')?.id;
    if (tmdbId && !failures.tmdb) {
      const details = await attempt('tmdb', () => tmdb.describe(tmdbId));
      if (details) {
        rows.push(details);
        initial = rankCandidates(message, terms, rows);
      }
    }
    const top = initial.candidates[0];
    if (!top) return initial;
    const links = candidateLinks(top);
    rows.push(...await relay(links));
    if (links.tvmaze && !links.wikidata && allowed.has('tvmaze') && allowed.has('wikidata') && remaining > 3) {
      const aliases = await attempt('tvmaze', () => clients.tvmaze.akas(links.tvmaze!));
      if (aliases?.length) rows.push({ ...top, titles: [...top.titles ?? [], ...aliases] });
    }
    const linkSources = Object.keys(links) as Array<keyof GlossaryLinks>;
    const otherTitles = [...new Set(rows.filter(row => {
      const other = candidateLinks(row);
      return linkSources.some(source => links[source] && links[source] === other[source]);
    })
      .flatMap(row => [...row.titles ?? [], row.title]).concat(top.title, top.titles ?? []))]
      .filter(t => t && !terms.includes(t) && t !== top.qid);
    await Promise.all(active.filter(s => !links[s]).map(s => search(s, otherTitles.slice(0, 1))));
    const result = rankCandidates(message, terms, rows);
    return manual ? { candidates: result.candidates } : result;
  }
  function load(source: GlossarySource, id: string): Promise<Names | undefined> {
    if (source === 'tmdb' && failures.tmdb) return Promise.resolve(undefined);
    return attempt<Names>(source, () => source === 'wikidata' ? wiki.load(id, from, to, mode)
      : source === 'tmdb' ? tmdb.load(id) : clients[source].load(id, from, to));
  }
  return { identify, relay, load, status, sources: GLOSSARY_SOURCES.filter(s => allowed.has(s)),
    close() { clearTimeout(timer); controller.abort(); } };
}
