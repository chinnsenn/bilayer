// [INPUT]: Stored glossary entries, the selected language pair and local form values.
// [OUTPUT]: Settings glossary transport, localized-language lookup, spoiler-safe partitions and field validation.
// [POS]: Pure and transport boundaries shared by the full glossary editor and its component tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  GLOSSARY_MAX_ALIASES, GLOSSARY_MAX_LABEL_LENGTH,
  type GlossaryEntry, type GlossaryMessage, type GlossaryResponse,
} from '../../../../extension/src/glossary';
import { callExtension } from '../../lib/runtime';
import { languageLabelKey } from './languages';
import { sourceLabels } from './glossarySources';

export async function requestGlossary(message: Omit<GlossaryMessage, 'type'>): Promise<GlossaryResponse> {
  const payload: GlossaryMessage = { type: 'glossary', ...message };
  try {
    return await callExtension<GlossaryResponse | undefined>(
      (rt) => rt.runtime.sendMessage(payload),
      (rt, done) => rt.runtime.sendMessage(payload, done),
    ) ?? { ok: false, errorCode: 'storage' };
  } catch { return { ok: false, errorCode: 'storage' }; }
}

export function languageName(code: string, t: (key: string) => string, locale = 'en'): string {
  const normalized = /^zh-(CN|SG|Hans)$/i.test(code) ? 'zh-Hans' : /^zh-(TW|HK|Hant)$/i.test(code) ? 'zh-Hant' : code;
  const key = languageLabelKey(normalized);
  if (key) return t(key);
  try { return new Intl.DisplayNames([locale.replace(/_/g, '-')], { type: 'language' }).of(code) ?? code; }
  catch { return code; }
}

export function entryMissingSource(entry: GlossaryEntry, sourceLanguage: string): boolean {
  return !entry.deleted && !entry.names[sourceLanguage]?.label && !entry.names[sourceLanguage]?.aliases?.length;
}
export function entryDisplaySource(entry: GlossaryEntry, sourceLanguage: string): string {
  return entry.names[sourceLanguage]?.label ?? entry.bridgeNames?.[0]?.text ?? entry.entityId;
}
export function entrySource(entry: GlossaryEntry, sourceLanguage: string, targetLanguage: string) {
  const source = entry.names[sourceLanguage]?.source;
  const target = entry.names[targetLanguage]?.source;
  if (source === 'user' || target === 'user') return 'user';
  return target ?? source ?? entry.bridgeNames?.[0]?.source ?? 'user';
}
export function entrySourceKey(entry: GlossaryEntry, sourceLanguage: string, targetLanguage: string): string {
  const source = entrySource(entry, sourceLanguage, targetLanguage);
  if (source === 'user' && !entry.custom && entry.automaticNames) return 'glossarySourceUserEdited';
  return sourceLabels[source];
}
export function partitionEntries(entries: readonly GlossaryEntry[], options: {
  sourceLanguage: string; targetLanguage: string; search: string; kind: string; source: string; order: string;
}) {
  const search = options.search.trim().toLocaleLowerCase();
  const sorted = entries.filter((entry) => {
    if (options.kind !== 'all' && entry.kind !== options.kind) return false;
    if (options.source !== 'all' && entrySource(entry, options.sourceLanguage, options.targetLanguage) !== options.source) return false;
    return !search || [options.sourceLanguage, options.targetLanguage].some((language) => {
      const name = entry.names[language];
      return [name?.label, ...(name?.aliases ?? [])].some((value) => value?.toLocaleLowerCase().includes(search));
    }) || entry.bridgeNames?.some((name) => name.text.toLocaleLowerCase().includes(search));
  }).sort((a, b) => {
    if (options.order === 'seen') {
      const aFirstSeen = a.firstSeenAt ?? a.seenAt;
      const bFirstSeen = b.firstSeenAt ?? b.seenAt;
      if (aFirstSeen !== bFirstSeen) return (aFirstSeen ?? Infinity) - (bFirstSeen ?? Infinity);
    }
    return entryDisplaySource(a, options.sourceLanguage).localeCompare(entryDisplaySource(b, options.sourceLanguage));
  });
  return {
    visible: sorted.filter((entry) => !entry.deleted && (entry.seenAt !== undefined || entry.custom)),
    unseen: sorted.filter((entry) => !entry.deleted && entry.seenAt === undefined && !entry.custom),
    deleted: sorted.filter((entry) => entry.deleted),
  };
}
export interface TermValues { source: string; target: string; aliases: string; reading: string }
export type TermErrors = Partial<Record<keyof TermValues, string>>;
export function parseAliases(raw: string): string[] { return raw.split(/[,，\n]/).map((part) => part.trim()).filter(Boolean); }
export function validateTerm(values: TermValues, t: (key: string, values?: Record<string, unknown>) => string,
  options?: { targetOptional?: boolean }): TermErrors {
  const errors: TermErrors = {};
  for (const field of ['source', 'target'] as const) {
    if (!values[field].trim() && !(field === 'target' && options?.targetOptional)) errors[field] = t('glossaryFieldRequired');
    else if (values[field].trim().length > GLOSSARY_MAX_LABEL_LENGTH) errors[field] = t('glossaryLabelTooLong', { p1: GLOSSARY_MAX_LABEL_LENGTH });
  }
  if (values.reading.trim().length > GLOSSARY_MAX_LABEL_LENGTH) errors.reading = t('glossaryLabelTooLong', { p1: GLOSSARY_MAX_LABEL_LENGTH });
  const aliases = parseAliases(values.aliases);
  if (aliases.length > GLOSSARY_MAX_ALIASES) errors.aliases = t('glossaryTooManyAliases', { p1: GLOSSARY_MAX_ALIASES });
  else if (aliases.some((alias) => alias.length > GLOSSARY_MAX_LABEL_LENGTH)) errors.aliases = t('glossaryAliasTooLong', { p1: GLOSSARY_MAX_LABEL_LENGTH });
  return errors;
}
