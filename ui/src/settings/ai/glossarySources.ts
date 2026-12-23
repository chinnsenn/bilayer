// [INPUT]: Configured sources, provider identifiers and multi-source lookup outcomes.
// [OUTPUT]: Consistent attribution, safe work links, candidate selections and localized lookup status.
// [POS]: Pure source presentation shared by settings and player glossary views.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_DEFAULT_SOURCES, GLOSSARY_SOURCES, isGlossarySource, type GlossaryCandidate, type GlossaryLinks, type GlossaryMessage, type GlossaryResponse, type GlossarySource } from '../../../../extension/src/glossary';

export const sourceLabels: Record<GlossarySource | 'llm' | 'user', string> = {
  wikidata: 'glossarySourceWikidata', tvmaze: 'glossarySourceTvmaze', anilist: 'glossarySourceAnilist', tmdb: 'glossarySourceTmdb',
  llm: 'glossarySourceLlm', user: 'glossarySourceUser',
};
export const sourceAttribution: Record<GlossarySource, { url: string; license: string; hint: string }> = {
  wikidata: { url: 'https://www.wikidata.org/', license: 'CC0 1.0', hint: 'aiGlossaryWikidataHint' },
  tvmaze: { url: 'https://www.tvmaze.com/', license: 'CC BY-SA 4.0', hint: 'aiGlossaryTvmazeHint' },
  anilist: { url: 'https://anilist.co/', license: '', hint: 'aiGlossaryAnilistHint' },
  tmdb: { url: 'https://www.themoviedb.org/', license: '', hint: 'aiTmdbHint' },
};
export function configuredSources(sources?: readonly GlossarySource[]): readonly GlossarySource[] { return sources ?? GLOSSARY_DEFAULT_SOURCES; }
export function workSourceIds(work: { links?: GlossaryLinks; qid?: string; workId?: string }): GlossaryLinks {
  const links = { ...work.links };
  if (work.qid && !links.wikidata) links.wikidata = work.qid;
  const workId = work.workId ?? '';
  const separator = workId.indexOf(':');
  const source = workId.slice(0, separator);
  if (separator !== -1 && isGlossarySource(source) && !links[source]) links[source] = workId.slice(separator + 1);
  return links;
}
export function workLinks(work: { links?: GlossaryLinks; qid?: string; workId?: string }) {
  const ids = workSourceIds(work);
  return GLOSSARY_SOURCES.flatMap<{ source: GlossarySource; id: string; url: string }>((source) => {
    const id = ids[source];
    if (!id) return [];
    if (source === 'tmdb') {
      const typedId = /^(tv|movie):([1-9]\d{0,15})$/.exec(id);
      return typedId ? [{ source, id, url: `https://www.themoviedb.org/${typedId[1]}/${typedId[2]}` }] : [];
    }
    if (!(source === 'wikidata' ? /^Q[1-9]\d{0,15}$/ : /^[1-9]\d{0,15}$/).test(id)) return [];
    const url = source === 'wikidata' ? `https://www.wikidata.org/wiki/${id}`
      : source === 'tvmaze' ? `https://www.tvmaze.com/shows/${id}` : `https://anilist.co/anime/${id}`;
    return [{ source, id, url }];
  });
}
export type WorkSelection = Pick<GlossaryMessage, 'qid' | 'provider' | 'sourceId' | 'title'>;
export function candidateSelection(candidate: GlossaryCandidate): WorkSelection {
  return { title: candidate.title, ...(candidate.source && candidate.id
    ? { provider: candidate.source, sourceId: candidate.id } : { qid: candidate.qid }) };
}
export function candidateLinks(candidate: GlossaryCandidate) {
  return workLinks({ qid: candidate.qid, links: { ...candidate.links, ...(candidate.source && candidate.id ? { [candidate.source]: candidate.id } : {}) } });
}
export function candidateKey(candidate: GlossaryCandidate): string { return candidate.source && candidate.id ? `${candidate.source}:${candidate.id}` : candidate.qid ?? candidate.title; }
export function candidateSource(candidate: GlossaryCandidate): GlossarySource | undefined { return candidate.source ?? (candidate.qid ? 'wikidata' : undefined); }

type Translate = (key: string, options?: Record<string, unknown>) => string;
export function lookupFailureText(value: Pick<GlossaryResponse, 'queried' | 'failures'>, t: Translate): string {
  const failed = GLOSSARY_SOURCES.filter((source) => value.failures?.[source]);
  const partial = Boolean(value.queried?.some((source) => !value.failures?.[source]));
  return failed.map((source) => {
    const reason = value.failures![source]!;
    if (reason === 'invalid_key') return t('aiTmdbKeyRejected');
    const key = reason === 'permission' ? 'glossarySourcePermission' : reason === 'rate_limit' ? 'glossarySourceRateLimit' : 'glossarySourceNetwork';
    return t(`${key}${partial ? 'Partial' : ''}`, { p1: t(sourceLabels[source]) });
  }).join(' ');
}
export function lookupStatusText(value: Pick<GlossaryResponse, 'queried' | 'failures' | 'errorCode'> & {
  status?: string; ai?: boolean; activeTitle?: string; title?: string; candidateCount?: number; missingSourceNames?: boolean;
}, t: Translate): string {
  if (value.ai === false) return t('glossaryAiOnly');
  const failure = lookupFailureText(value, t);
  if (failure) return [failure, value.missingSourceNames ? t('glossaryMissingSourceNames') : ''].filter(Boolean).join(' ');
  if (value.errorCode) return t(value.errorCode === 'permission' ? 'glossaryPermissionPaused' : 'glossaryConnectionUnavailable');
  if (value.missingSourceNames) return t('glossaryMissingSourceNames');
  const sources = value.queried?.map((source) => t(sourceLabels[source])).join(' · ');
  if (sources && value.status === 'loading') return t('glossaryQueryingSources', { p1: sources });
  if (sources && value.status === 'unbound') return t('glossaryNoWorkInSources', { p1: sources, p2: value.title ?? '' });
  return '';
}
