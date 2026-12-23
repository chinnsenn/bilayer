/**
 * [INPUT]: 本地有效作品术语、当前块正文与块前上下文。
 * [OUTPUT]: 有界命中、逐句本地观看记录投影、模型补全去重与非阻断软检查。
 * [POS]: 后台翻译块的术语数据边界，不请求公开数据源或改变缓存身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { GLOSSARY_MAX_LABEL_LENGTH, GLOSSARY_MAX_ALIASES, type GlossaryView } from "../glossary";
import type { GlossaryMismatch } from "../diagnosticsTypes";
import type { GlossaryService } from "./glossary_service";
import { WORK_GENERATION } from "./glossary_store";
import { hasSpeakerMark, isCommonGlossaryWord, type InferenceScope } from "./glossary_inference_evidence";

export const BLOCK_GLOSSARY_LIMITS = Object.freeze({ entries: 32, scannedEntries: 1024, variants: GLOSSARY_MAX_ALIASES + 2,
  nameChars: GLOSSARY_MAX_LABEL_LENGTH, modelEntries: 16, modelResponseBytes: 16384, readMs: 500, modelMs: 3500,
  failureCooldownMs: 30000, failureEntries: 256, pendingEntries: 256 });
export const BLOCK_GLOSSARY_INSTRUCTION =
  "glossary lists proper nouns matched in this block and their agreed translations. When a source name or any listed alias appears, use the exact target. Apply single-character source names only inside speaker labels or complete quotes. Do not add explanations, and strictly follow the line-by-line output contract.";
interface Clock { now(): number; setTimeout(callback: () => void, milliseconds: number): number; clearTimeout(handle: number | undefined): void }
export interface GlossaryHit {
  entityId: string;
  source: string;
  variants: readonly string[];
  aliases?: readonly string[];
  bridgeNames?: readonly string[];
  reading?: string;
  target?: string;
  userTarget: boolean;
}
const normalize = (text: string): string => text.normalize("NFKC").toLowerCase();
const name = (text: string | undefined): string | undefined => {
  const value = text?.trim();
  return value && value.length <= BLOCK_GLOSSARY_LIMITS.nameChars && !/[\r\n\u0000-\u001f\u007f]/.test(value) ? value : undefined;
};
const word = /[\p{L}\p{M}\p{N}_]/u;
const latinOnly = /^[\p{Script=Latin}\p{M}'’-]+$/u;
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const SHORT_NAME_STOPWORDS = new Set([
  "mr", "mrs", "ms", "miss", "dr", "prof", "sir", "madam", "king", "queen", "prince", "princess",
  "lord", "lady", "captain", "commander", "general", "officer", "detective", "agent", "master",
  "saint", "character", "the", "van", "von", "del", "de", "da", "la", "le", "el",
]);
function shortNameTokens(label: string | undefined): string[] {
  const cleaned = name(label);
  if (!cleaned) return [];
  let raw = cleaned.split(/[\p{Zs}・·]+/u).filter(Boolean);
  if (raw.length === 1) {
    const jpMixed = /^(\p{Script=Han}{2,})(\p{Script=Katakana}{2,})$/u.exec(cleaned)
      ?? /^(\p{Script=Katakana}{2,})(\p{Script=Han}{2,})$/u.exec(cleaned);
    if (jpMixed) raw = [jpMixed[1]!, jpMixed[2]!];
  }
  if (raw.length < 2) return [];
  const tokens: string[] = [];
  for (const part of raw) {
    const token = name(part);
    if (!token) continue;
    const lowered = normalize(token);
    if (isCommonGlossaryWord(token) || SHORT_NAME_STOPWORDS.has(lowered)) continue;
    if (unspaced.test(token)) {
      if ([...token].length >= 2) tokens.push(token);
    } else if ([...token].length >= 4 && latinOnly.test(token)) {
      tokens.push(token);
    }
  }
  return tokens;
}
function isWordEnd(text: string, index: number): boolean {
  if (index === text.length) return true;
  const afterEnd = index + ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
  return !word.test(text.slice(index, afterEnd));
}
function contains(text: string, term: string, language: string): boolean {
  if ([...term].length === 1) return hasSpeakerMark(text, term) || [["「", "」"], ["『", "』"], ["“", "”"], ['"', '"']]
    .some(([left, right]) => text.includes(`${left}${term}${right}`));
  if (unspaced.test(term) || /^(?:ja|zh|ko|th|lo|km|my)(?:-|$)/i.test(language)) return text.includes(term);
  const allowLatinPlural = latinOnly.test(term) && [...term].length >= 4 && !term.endsWith("s");
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
    const end = at + term.length;
    const beforeStart = at > 1 && /[\uDC00-\uDFFF]/.test(text[at - 1]!) ? at - 2 : at - 1;
    if (at !== 0 && word.test(text.slice(beforeStart, at))) continue;
    if (isWordEnd(text, end)) return true;
    if (allowLatinPlural && text[end] === "s" && isWordEnd(text, end + 1)) return true;
  }
  return false;
}
export async function readBlockGlossary(service: GlossaryService, mediaId: string, sourceLanguage: string,
  targetLanguage: string, clock: Clock, scope?: InferenceScope): Promise<GlossaryView> {
  let timer: number | undefined;
  try {
    return await Promise.race([service.read(mediaId, sourceLanguage, targetLanguage, scope),
      // Chrome 111 不支持 Promise.withResolvers；此处只等待本地读取的有界时限。
      new Promise<GlossaryView>(resolve => { timer = clock.setTimeout(() => resolve({ workId: "", title: "", entries: [] }), BLOCK_GLOSSARY_LIMITS.readMs); })]);
  } catch { return { workId: "", title: "", entries: [] }; }
  finally { clock.clearTimeout(timer); }
}
export function matchBlockGlossary(view: GlossaryView, sourceLanguage: string, targetLanguage: string,
  items: readonly { text: string }[], contextBefore: readonly { source: string }[]): GlossaryHit[] {
  if (!view.workId || !view.entries.length) return [];
  const current = items.map(item => normalize(item.text));
  const texts = [...current, ...contextBefore.map(pair => normalize(pair.source))];
  const owners = new Map<string, { entityId: string; priority: number; ambiguous: boolean }>();
  const tokenOwners = new Map<string, Set<string>>();
  let preScanned = 0;
  for (const entry of view.entries) {
    const source = entry.names[sourceLanguage];
    if (entry.deleted || entry.entityId.length > 200 || !source) continue;
    if (++preScanned > BLOCK_GLOSSARY_LIMITS.scannedEntries) break;
    const recordOwner = (raw: string | undefined) => {
      const value = name(raw);
      if (!value) return;
      const key = normalize(value);
      const set = tokenOwners.get(key);
      if (set) set.add(entry.entityId);
      else tokenOwners.set(key, new Set([entry.entityId]));
    };
    for (const raw of [source.label, source.reading, ...(source.aliases ?? []).slice(0, GLOSSARY_MAX_ALIASES)]) recordOwner(raw);
    if (entry.kind === "character" || entry.kind === "person") {
      for (const token of shortNameTokens(source.label)) recordOwner(token);
    }
  }
  const possible: Array<GlossaryHit & { priority: number; order: number }> = [];
  let scanned = 0;
  // 用户名优先于直接来源；同级多义词不注入。全作品唯一的简称安全派生，避免重名误伤。
  for (const priority of [0, 1]) {
    for (const entry of view.entries) {
      const source = entry.names[sourceLanguage], target = entry.names[targetLanguage];
      const rank = source?.source === "user" || target?.source === "user" || entry.entityId.startsWith("user:") ? 0 : 1;
      if (priority !== rank || entry.deleted || entry.entityId.length > 200 || !source) continue;
      if (++scanned > BLOCK_GLOSSARY_LIMITS.scannedEntries) break;
      const variants = new Map<string, string>();
      for (const raw of [source.label, source.reading, ...(source.aliases ?? []).slice(0, GLOSSARY_MAX_ALIASES)]) {
        const value = name(raw);
        if (value) variants.set(normalize(value), value);
      }
      if (entry.kind === "character" || entry.kind === "person") {
        for (const token of shortNameTokens(source.label)) {
          const key = normalize(token);
          if (!variants.has(key) && tokenOwners.get(key)?.size === 1) variants.set(key, token);
        }
      }
      const matched: string[] = [];
      for (const [normalized, value] of variants) {
        if (!texts.some(text => contains(text, normalized, sourceLanguage))) continue;
        const owner = owners.get(normalized);
        if (!owner) owners.set(normalized, { entityId: entry.entityId, priority, ambiguous: false });
        else if (owner.priority === priority && owner.entityId !== entry.entityId) owner.ambiguous = true;
        matched.push(value);
      }
      if (!matched.length) continue;
      const label = name(source.label) ?? matched[0]!, targetLabel = name(target?.label), userTarget = target?.source === "user";
      const needsCompletion = !targetLabel && !userTarget;
      const aliases = needsCompletion ? [...new Set([...(source.aliases ?? []), entry.names.en?.label]
        .map(value => name(value)).filter((value): value is string => !!value && value !== label))].slice(0, GLOSSARY_MAX_ALIASES) : [];
      const bridgeNames = needsCompletion ? [...new Set((entry.bridgeNames ?? []).map(bridge => name(bridge.text))
        .filter((value): value is string => !!value && value !== label))].slice(0, 4) : [];
      const reading = needsCompletion ? name(source.reading) : undefined;
      possible.push({ entityId: entry.entityId, source: label, variants: matched, priority, order: possible.length,
        ...(aliases.length ? { aliases } : {}), ...(bridgeNames.length ? { bridgeNames } : {}),
        ...(reading ? { reading } : {}), target: targetLabel, userTarget });
    }
  }
  // 当前块正文命中优先于仅出现在块前上下文的词条，再按优先级和命中句数截断到 32 条。
  const surviving: Array<{ hit: GlossaryHit; inCurrent: boolean; priority: number; currentHits: number; order: number }> = [];
  for (const { priority, order, ...hit } of possible) {
    const variants = hit.variants.filter(value => {
      const owner = owners.get(normalize(value));
      return owner?.priority === priority && owner.entityId === hit.entityId && !owner.ambiguous;
    });
    if (!variants.length) continue;
    const primary = owners.get(normalize(hit.source));
    const currentHits = current.filter(text => variants.some(value => contains(text, normalize(value), sourceLanguage))).length;
    surviving.push({
      hit: { ...hit, source: primary && (primary.ambiguous || primary.entityId !== hit.entityId) ? variants[0]! : hit.source, variants },
      inCurrent: currentHits > 0,
      priority,
      currentHits,
      order,
    });
  }
  surviving.sort((a, b) =>
    Number(b.inCurrent) - Number(a.inCurrent)
    || a.priority - b.priority
    || b.currentHits - a.currentHits
    || a.order - b.order);
  return surviving.slice(0, BLOCK_GLOSSARY_LIMITS.entries).map(item => item.hit);
}
export function blockGlossaryPayload(hits: readonly GlossaryHit[]): Array<{ source: string; target: string; aliases?: string[] }> {
  return hits.flatMap(hit => hit.target ? [{ source: hit.source, target: hit.target,
    ...(hit.variants.some(variant => variant !== hit.source) ? { aliases: hit.variants.filter(variant => variant !== hit.source) } : {}) }] : []);
}
/** 只有真实接受行的原文命中可计为已看过；块前上下文不作为观看记录。 */
export function matchedGlossaryEntityIds(hits: readonly GlossaryHit[], sourceText: string, sourceLanguage: string): string[] {
  const source = normalize(sourceText);
  return hits.filter(hit => hit.variants.some(variant => contains(source, normalize(variant), sourceLanguage))).map(hit => hit.entityId);
}
export function checkGlossaryLine(hits: readonly GlossaryHit[], id: string, sourceText: string, translation: string,
  sourceLanguage: string, targetLanguage: string): GlossaryMismatch[] {
  const source = normalize(sourceText), translated = normalize(translation);
  const mismatches: GlossaryMismatch[] = [];
  for (const hit of hits) {
    if (!hit.target || ([...hit.target].length === 1 ? translated.includes(normalize(hit.target)) : contains(translated, normalize(hit.target), targetLanguage))) continue;
    const matched = hit.variants.find(variant => contains(source, normalize(variant), sourceLanguage));
    if (matched) mismatches.push({ id, entityId: hit.entityId, source: matched, target: hit.target });
  }
  return mismatches;
}
interface SupplementState { failures: Map<string, { until: number; source: string }>; pending: Map<string, Promise<void>> }
const supplementStates = new WeakMap<GlossaryService, SupplementState>();
/** 同一作品生命周期共享补译；从排队到写回均有界，超时或取消后的结果永不写入。 */
export async function completeBlockGlossaryTargets(service: GlossaryService, view: GlossaryView, hits: readonly GlossaryHit[],
  mediaId: string, sourceLanguage: string, targetLanguage: string, clock: Clock,
  translate: (missing: readonly GlossaryHit[], signal: AbortSignal) => Promise<ReadonlyMap<string, string>>, signal: AbortSignal,
  verifyContext: () => Promise<void>, scope?: InferenceScope): Promise<void> {
  if (signal.aborted) return;
  let state = supplementStates.get(service);
  if (!state) { state = { failures: new Map(), pending: new Map() }; supplementStates.set(service, state); }
  for (const [key, failure] of state.failures) if (failure.until <= clock.now()) state.failures.delete(key);
  const generation = (view as GlossaryView & { [WORK_GENERATION]?: string })[WORK_GENERATION];
  const keyFor = (hit: GlossaryHit) => JSON.stringify([view.workId, generation, hit.entityId, targetLanguage]);
  const missing: GlossaryHit[] = [], waits = new Set<Promise<void>>();
  for (const hit of hits) {
    if (hit.target || hit.userTarget) continue;
    const key = keyFor(hit), pending = state.pending.get(key), failure = state.failures.get(key);
    if (pending) waits.add(pending);
    else if ((!failure || failure.source !== hit.source) && missing.length < BLOCK_GLOSSARY_LIMITS.modelEntries &&
      state.pending.size + missing.length < BLOCK_GLOSSARY_LIMITS.pendingEntries) missing.push(hit);
  }
  if (missing.length) {
    const keys = missing.map(keyFor), succeeded = new Set<string>();
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    const isCurrent = () => !signal.aborted && !controller.signal.aborted;
    const timer = clock.setTimeout(() => controller.abort(new Error("glossary_timeout")), BLOCK_GLOSSARY_LIMITS.modelMs);
    // Chrome 111 不支持 Promise.withResolvers；保留事件 Promise 的兼容写法。
    const cancelled = new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve(), { once: true }));
    const completion = Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      const translated = await translate(missing, controller.signal);
      if (!translated.size || !isCurrent()) return;
      const current = await readBlockGlossary(service, mediaId, sourceLanguage, targetLanguage, clock, scope);
      if (current.workId !== view.workId || (current as GlossaryView & { [WORK_GENERATION]?: string })[WORK_GENERATION] !== generation || !isCurrent()) return;
      await verifyContext();
      if (!isCurrent()) return;
      const effective = new Map(current.entries.map(entry => [entry.entityId, entry]));
      await Promise.all(missing.map(async hit => {
        const entry = effective.get(hit.entityId), source = entry?.names[sourceLanguage], target = entry?.names[targetLanguage];
        const label = translated.get(hit.entityId), sourceLabel = name(source?.label);
        const sameSource = sourceLabel ? sourceLabel === hit.source
          : [source?.reading, ...(source?.aliases ?? [])].some(value => name(value) === hit.source);
        if (!isCurrent() || !label || !entry || entry.deleted || !sameSource) return;
        if (target?.source !== "user" && !name(target?.label)) {
          await service.saveModel(view.workId, hit.entityId, sourceLanguage, targetLanguage, targetLanguage, label, view, isCurrent);
          if (!isCurrent()) return;
        }
        succeeded.add(keyFor(hit));
      }));
    }).catch(() => { /* 术语补译或保存失败不改变普通翻译。 */ });
    const work = Promise.race([completion, cancelled]).finally(() => {
      clock.clearTimeout(timer); signal.removeEventListener("abort", cancel);
      controller.abort(new Error("glossary_finished"));
      for (const [index, key] of keys.entries()) {
        state!.pending.delete(key);
        state!.failures.delete(key);
        if (!succeeded.has(key)) state!.failures.set(key, { until: clock.now() + BLOCK_GLOSSARY_LIMITS.failureCooldownMs, source: missing[index]!.source });
      }
      while (state!.failures.size > BLOCK_GLOSSARY_LIMITS.failureEntries) state!.failures.delete(state!.failures.keys().next().value!);
    });
    for (const key of keys) state.pending.set(key, work);
    waits.add(work);
  }
  await Promise.all(waits);
}
/** 只接受本批实体、唯一 id、完整且有界的译名；模型解释、额外实体及控制字符均不写回。 */
export function parseGlossaryTargets(text: string, missing: readonly GlossaryHit[]): ReadonlyMap<string, string> {
  let parsed: unknown;
  try { parsed = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, "$1")); }
  catch { return new Map(); }
  if (!Array.isArray(parsed) || parsed.length !== missing.length) return new Map();
  const expected = new Set(missing.map(hit => hit.entityId)), labels = new Map<string, string>();
  for (const row of parsed) {
    if (row === null || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some(key => key !== "id" && key !== "target")) return new Map();
    const { id, target } = row as { id?: unknown; target?: unknown };
    const label = typeof target === "string" ? name(target) : undefined;
    if (typeof id !== "string" || !expected.has(id) || labels.has(id) || !label) return new Map();
    labels.set(id, label);
  }
  return labels;
}
