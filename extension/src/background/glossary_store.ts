// [INPUT]: 作品绑定、共享自动缓存、语言对隔离的用户修改、模型补译与真实翻译命中。
// [OUTPUT]: 提供作品库、有效语言对视图、刷新、删除、观看记录，并重导共享类型与推断接口。
// [POS]: bilayer-background 的术语表主存储入口，刷新不覆盖人工或模型数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { openBackgroundDb } from "./background_db";
import type { GlossaryEntry, GlossaryLinks, GlossaryName, GlossarySource, GlossaryWorkSummary } from "../glossary";
import { alignAutomaticEntities } from "./glossary_entities";
import { GLOSSARY_BRIDGE_ENTRIES, type InferenceView } from "./glossary_inference_evidence";
import {
  GLOSSARY_CACHE_MS,
  INFERENCE_STORE,
  LEGACY_STORES,
  WORK_GENERATION,
  WORK_STORES,
  done,
  ensurePair,
  entityKey,
  pairKey,
  readBinding,
  result,
  seriesKey,
  type AutomaticLanguage,
  type GlossaryBinding,
  type GlossaryWork,
  type ModelName,
  type Override,
  type Seen,
} from "./glossary_store_shared";
import {
  decideInferenceCandidate,
  listInferenceCandidates,
  pendingInference,
  reserveInferenceBatch,
  saveInferenceBatch,
  undoInferenceDecision,
  type InferenceRecord,
  type InferenceRow,
} from "./glossary_inference_store";

export {
  GLOSSARY_CACHE_MS,
  WORK_GENERATION,
  reserveInferenceBatch,
  saveInferenceBatch,
  listInferenceCandidates,
  decideInferenceCandidate,
  undoInferenceDecision,
};
export type { GlossaryWork, GlossaryBinding, AutomaticLanguage };

const SOURCE_ORDER = ["wikidata", "tmdb", "anilist", "tvmaze"];
function linksFor(id: string, links?: GlossaryLinks, qid?: string): GlossaryLinks {
  const match = /^(wikidata|anilist|tvmaze):(.+)$/.exec(id);
  const tmdb = /^tmdb:((?:tv|movie):[1-9]\d{0,15})$/.exec(id)?.[1];
  return { ...(match ? { [match[1]]: match[2].replace(/^[cp]:/, "") } : /^Q\d+$/.test(id) ? { wikidata: id } : {}),
    ...(tmdb ? { tmdb } : {}),
    ...(qid ? { wikidata: qid } : {}), ...links };
}
function sharedLinks(a: GlossaryLinks, b: GlossaryLinks): boolean {
  if (a.tmdb && b.tmdb && a.tmdb !== b.tmdb) return false;
  return (Object.keys(a) as Array<keyof GlossaryLinks>).some(source => a[source] && a[source] === b[source]);
}
function orderedRows(rows: AutomaticLanguage[]): AutomaticLanguage[] {
  return rows.slice().sort((a, b) => SOURCE_ORDER.indexOf(a.source ?? "wikidata") - SOURCE_ORDER.indexOf(b.source ?? "wikidata"));
}
/** 自动来源的落选写法仍可命中原文，但不改变主来源。 */
function mergeNames(primary: GlossaryName | undefined, other: GlossaryName): GlossaryName {
  if (!primary) return other;
  const preferred = primary.label ? primary : other, secondary = preferred === primary ? other : primary;
  const sources = new Set([...(preferred.sources ?? [preferred.source]), ...(secondary.sources ?? [secondary.source])]
    .filter((source): source is GlossarySource => source !== "llm" && source !== "user"));
  const aliases = new Set([...(preferred.aliases ?? []), ...(secondary.aliases ?? []), ...(secondary.label ? [secondary.label] : [])]);
  if (preferred.label) aliases.delete(preferred.label);
  return { ...preferred, ...(preferred.reading || secondary.reading ? { reading: preferred.reading || secondary.reading } : {}),
    ...(aliases.size ? { aliases: [...aliases] } : {}),
    ...(sources.size > 1 || sources.size && (preferred.source === "llm" || preferred.source === "user") ? { sources: [...sources] } : {}) };
}

export async function binding(mediaId: string, netflixId?: string): Promise<GlossaryBinding | undefined> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryBindings", "readonly"), completion = done(tx);
  let chosen: GlossaryBinding | undefined;
  readBinding(tx, mediaId, netflixId, value => { chosen = value; });
  await completion;
  return chosen;
}

/** netflixId 只接受剧集父 ID；单体作品由调用方省略。共享外部 ID 不改变已落库 workId。 */
export async function bind(mediaId: string, work: GlossaryWork, manual: boolean, netflixId?: string, expectedGeneration?: string): Promise<GlossaryBinding> {
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryBindings", "glossaryWorks"], "readwrite"), completion = done(tx);
  const store = tx.objectStore("glossaryBindings"), works = tx.objectStore("glossaryWorks");
  let chosen: GlossaryBinding = { mediaId, workId: work.workId, manual, ...(netflixId ? { netflixId } : {}) };
  const mediaRequest = store.get(mediaId), key = seriesKey(netflixId), seriesRequest = key ? store.get(key) : null;
  const metadataRequest = works.getAll();
  let pending = seriesRequest ? 3 : 2;
  const finish = () => {
    if (--pending) return;
    const media = mediaRequest.result as GlossaryBinding | undefined, series = seriesRequest?.result as GlossaryBinding | undefined;
    const allWorks = metadataRequest.result as GlossaryWork[], links = linksFor(work.workId, work.links, work.qid);
    const exact = allWorks.find(row => row.workId === work.workId);
    const storedTmdb = exact && linksFor(exact.workId, exact.links, exact.qid).tmdb;
    const requestedId = storedTmdb && links.tmdb && links.tmdb !== storedTmdb ? `tmdb:${links.tmdb}` : work.workId;
    const existing = allWorks.find(row => row.workId === requestedId) ?? allWorks.find(row => sharedLinks(linksFor(row.workId, row.links, row.qid), links));
    if (expectedGeneration !== undefined && existing?.generation !== expectedGeneration) return;
    const retained = series?.manual ? series : media?.manual ? media : media ?? series;
    if (!manual && retained) chosen = { ...retained, mediaId };
    else {
      chosen.workId = existing?.workId ?? requestedId;
      const mergedLinks = { ...linksFor(chosen.workId, existing?.links, existing?.qid), ...links };
      const title = !manual && work.title === work.qid && existing?.title ? existing.title : work.title;
      works.put({ ...existing, ...work, title, workId: chosen.workId, links: mergedLinks,
        ...(mergedLinks.wikidata ? { qid: mergedLinks.wikidata } : {}), generation: existing?.generation ?? crypto.randomUUID() });
    }
    store.put(chosen);
    if (key && (manual || !series?.manual)) store.put({ ...chosen, mediaId: key });
    if (key && manual) {
      const episodes = store.openCursor();
      episodes.onsuccess = () => {
        const cursor = episodes.result;
        if (!cursor) return;
        const row = cursor.value as GlossaryBinding;
        if (row.netflixId === netflixId && row.mediaId !== key && row.mediaId !== mediaId)
          cursor.update({ ...chosen, mediaId: row.mediaId });
        cursor.continue();
      };
    }
  };
  mediaRequest.onsuccess = finish; metadataRequest.onsuccess = finish;
  if (seriesRequest) seriesRequest.onsuccess = finish;
  await completion;
  return chosen;
}

export async function work(workId: string): Promise<GlossaryWork | undefined> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryWorks", "readonly"), completion = done(tx);
  const value = await result<GlossaryWork | undefined>(tx.objectStore("glossaryWorks").get(workId));
  await completion;
  return value;
}

export async function automatic(workId: string, languages: string[], source: GlossarySource = "wikidata"): Promise<Array<AutomaticLanguage | undefined>> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryAutomatic", "readonly"), completion = done(tx);
  const values = await Promise.all(languages.map(language => result<AutomaticLanguage | undefined>(tx.objectStore("glossaryAutomatic").get([workId, source, language]))));
  await completion;
  return values;
}

export async function lookupMiss(key: string, now: number): Promise<boolean> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryLookupCache", "readwrite"), completion = done(tx);
  const store = tx.objectStore("glossaryLookupCache"), request = store.get(key);
  let hit = false;
  request.onsuccess = () => {
    const row = request.result as { expiresAt: number } | undefined;
    hit = !!row && row.expiresAt > now;
    if (row && !hit) store.delete(key);
  };
  await completion;
  return hit;
}

export async function saveMiss(key: string, expiresAt: number): Promise<void> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryLookupCache", "readwrite"), completion = done(tx);
  const store = tx.objectStore("glossaryLookupCache"), request = store.openCursor(), now = Date.now();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) { store.put({ lookupKey: key, expiresAt }); return; }
    if (cursor.value.expiresAt <= now) cursor.delete();
    cursor.continue();
  };
  await completion;
}

export async function updateLinks(workId: string, links: GlossaryLinks, generation?: string): Promise<void> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryWorks", "readwrite"), completion = done(tx);
  const store = tx.objectStore("glossaryWorks"), request = store.get(workId);
  request.onsuccess = () => {
    const work = request.result as GlossaryWork | undefined;
    if (!work || generation !== undefined && work.generation !== generation) return;
    const merged = { ...linksFor(workId, work.links, work.qid), ...links };
    store.put({ ...work, links: merged, ...(merged.wikidata ? { qid: merged.wikidata } : {}) });
  };
  await completion;
}

/** 删除和刷新争用同一作品事务；实体共享标识只对齐到既有键，不移动用户数据。 */
export async function refresh(rows: AutomaticLanguage[], generation?: string): Promise<void> {
  if (!rows.length) return;
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryWorks", "glossaryAutomatic"], "readwrite"), completion = done(tx);
  const grouped = new Map<string, AutomaticLanguage[]>();
  for (const row of rows) {
    const group = grouped.get(row.workId);
    if (group) group.push(row); else grouped.set(row.workId, [row]);
  }
  for (const [workId, incoming] of grouped) {
    const metadata = tx.objectStore("glossaryWorks").get(workId), store = tx.objectStore("glossaryAutomatic");
    const cached = store.index("workId").getAll(workId);
    let pending = 2;
    const finish = () => {
      if (--pending) return;
      const work = metadata.result as GlossaryWork | undefined;
      if (!work || work.generation !== generation) return;
      const existing = cached.result as AutomaticLanguage[], byKey = new Map(existing.map(row => [JSON.stringify([row.source ?? "wikidata", row.language]), row]));
      const accepted = new Map<string, AutomaticLanguage>();
      for (const row of incoming) {
        const key = JSON.stringify([row.source ?? "wikidata", row.language]), previous = accepted.get(key) ?? byKey.get(key);
        if (!previous || previous.fetchedAt <= row.fetchedAt) accepted.set(key, row);
      }
      for (const row of alignAutomaticEntities(existing, orderedRows([...accepted.values()]))) store.put(row);
    };
    metadata.onsuccess = finish; cached.onsuccess = finish;
  }
  await completion;
}

function availableLanguages(rows: AutomaticLanguage[], overrides: Override[], models: ModelName[]): string[] {
  const languages = new Set(rows.map(row => row.language));
  for (const row of overrides) for (const language of Object.keys(row.names)) languages.add(language);
  for (const row of models) languages.add(row.language);
  return [...languages].sort();
}

export async function view(workId: string, sourceLanguage: string, targetLanguage: string, includeDeleted: boolean,
  includeInferenceBridges = false): Promise<InferenceView & { [WORK_GENERATION]?: string }> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction(WORK_STORES, "readonly"), completion = done(tx);
  const languages = [...new Set([sourceLanguage, targetLanguage])];
  const [metadata, allRows, overrides, allModels, seen, workOverrides, workModels] = await Promise.all([
    result<GlossaryWork | undefined>(tx.objectStore("glossaryWorks").get(workId)),
    result<AutomaticLanguage[]>(tx.objectStore("glossaryAutomatic").index("workId").getAll(workId)),
    result<Override[]>(tx.objectStore("glossaryPairOverrides").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<ModelName[]>(tx.objectStore("glossaryPairModels").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<Seen[]>(tx.objectStore("glossaryPairSeen").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<Override[]>(tx.objectStore("glossaryPairOverrides").index("workId").getAll(workId)),
    result<ModelName[]>(tx.objectStore("glossaryPairModels").index("workId").getAll(workId)),
  ]);
  await completion;
  if (!metadata) return { workId: "", title: "", entries: [] };
  const rows = orderedRows(allRows.filter(row => languages.includes(row.language))), models = allModels.filter(row => languages.includes(row.language));
  const entries = new Map<string, GlossaryEntry>(), userNames = new Map<string, Record<string, GlossaryName>>();
  const actorIds = new Map<string, string>();
  for (const row of rows) for (const entry of row.entries) if (entry.kind === "person")
    actorIds.set(JSON.stringify([row.source ?? "wikidata", entry.originId ?? entry.entityId]), entry.entityId);
  for (const row of rows) for (const entry of row.entries) {
    const effective: GlossaryEntry = entries.get(entry.entityId) ?? { entityId: entry.entityId, kind: entry.kind, names: {} };
    if (entry.name) {
      effective.names[row.language] = mergeNames(effective.names[row.language], entry.name);
      (effective.automaticNames ??= {})[row.language] = effective.names[row.language];
    }
    effective.externalRefs = { ...effective.externalRefs, ...linksFor(entry.entityId, entry.externalRefs) };
    for (const bridge of entry.bridgeNames ?? []) {
      const names = effective.bridgeNames ??= [];
      if (!names.some(previous => previous.source === bridge.source && previous.text === bridge.text)) names.push(bridge);
    }
    for (const actor of entry.actors ?? []) {
      const actors = effective.actors ??= [];
      const entityId = actorIds.get(JSON.stringify([actor.source, actor.entityId])) ?? actor.entityId;
      if (!actors.some(previous => previous.source === actor.source && previous.entityId === entityId && previous.kind === actor.kind)) actors.push({ ...actor, entityId });
    }
    if (entry.kind === "character") effective.kind = "character";
    entries.set(entry.entityId, effective);
  }
  // 管理视图：其他语言（如 TVmaze 英文）里的名字作为桥接名带上，只有这些名字的词条也能被看到并补原名。
  if (includeDeleted) for (const row of orderedRows(allRows.filter(row => !languages.includes(row.language)))) for (const entry of row.entries) {
    const source = row.source ?? "wikidata";
    const texts = [entry.name?.label, ...(entry.name?.aliases ?? []), ...(entry.bridgeNames ?? []).map(name => name.text)].filter((text): text is string => Boolean(text));
    if (!texts.length) continue;
    const effective: GlossaryEntry = entries.get(entry.entityId) ?? { entityId: entry.entityId, kind: entry.kind, names: {} };
    const names = effective.bridgeNames ??= [];
    for (const text of texts) if (!names.some(previous => previous.text === text && previous.source === source)) names.push({ text, source });
    if (entry.kind === "character") effective.kind = "character";
    entries.set(entry.entityId, effective);
  }
  if (includeDeleted) {
    for (const override of overrides) if (!override.deleted) {
      const outsideNames = Object.entries(override.names).filter(([language]) => !languages.includes(language));
      const texts = outsideNames.flatMap(([, name]) => [name.label, ...(name.aliases ?? [])].filter((text): text is string => Boolean(text)));
      if (!texts.length) continue;
      const entry = entries.get(override.entityId) ?? { entityId: override.entityId, kind: override.kind, names: {} };
      const names = entry.bridgeNames ??= [];
      for (const text of texts) if (!names.some(previous => previous.text === text && previous.source === "user")) names.push({ text, source: "user" });
      entries.set(override.entityId, entry);
    }
    for (const model of allModels) if (!languages.includes(model.language) && !overrides.some(override => !override.deleted && override.entityId === model.entityId && override.names[model.language]?.label)) {
      const entry = entries.get(model.entityId) ?? { entityId: model.entityId, kind: "term", names: {} };
      const names = entry.bridgeNames ??= [];
      if (!names.some(previous => previous.text === model.label && previous.source === "llm")) names.push({ text: model.label, source: "llm" });
      entries.set(model.entityId, entry);
    }
  }
  for (const override of overrides) {
    userNames.set(override.entityId, override.names);
    const entry: GlossaryEntry = entries.get(override.entityId) ?? { entityId: override.entityId, kind: override.kind, names: {} };
    for (const language of languages) if (override.names[language]) entry.names[language] = { ...entry.names[language], ...override.names[language] };
    if (override.deleted) entry.deleted = true;
    if (override.custom) entry.custom = true;
    entries.set(override.entityId, entry);
  }
  // 已保存的补译优先于后来的自动译名，只有用户的译名可以覆盖它。
  for (const model of models) {
    if (userNames.get(model.entityId)?.[model.language]?.label) continue;
    const entry: GlossaryEntry = entries.get(model.entityId) ?? { entityId: model.entityId, kind: "term", names: {} };
    entry.names[model.language] = mergeNames({ label: model.label, source: "llm" }, entry.names[model.language] ?? { source: "llm" });
    entries.set(model.entityId, entry);
  }
  for (const row of seen) {
    const entry = entries.get(row.entityId);
    if (entry) { entry.seenAt = row.seenAt; entry.firstSeenAt = row.firstSeenAt ?? row.seenAt; }
  }
  const fetchedAt = rows.length ? Math.min(...rows.map(row => row.fetchedAt)) : undefined;
  const deletedIds = new Set(overrides.filter(row => row.deleted).map(row => row.entityId));
  const missingSourceNames = ![...entries.values()].some(entry => !entry.deleted &&
    (entry.names[sourceLanguage]?.label || entry.names[sourceLanguage]?.aliases?.length)) &&
    (allRows.some(row => row.entries.some(entry => !deletedIds.has(entry.entityId) &&
      (row.source === 'tvmaze' || entry.bridgeNames?.length || entry.name?.label || entry.name?.aliases?.length))) ||
      overrides.some(row => !row.deleted && Object.values(row.names).some(name => name.label || name.aliases?.length)) ||
      allModels.some(row => !deletedIds.has(row.entityId)));
  return { workId, [WORK_GENERATION]: metadata.generation,
    title: rows.find(row => row.language === targetLanguage)?.title || rows.find(row => row.language === sourceLanguage)?.title || metadata.title,
    ...(metadata.qid ? { qid: metadata.qid } : {}), ...(metadata.links ? { links: metadata.links } : {}),
    ...(fetchedAt !== undefined ? { fetchedAt } : {}), ...(missingSourceNames ? { missingSourceNames: true } : {}),
    languages: availableLanguages(allRows, workOverrides, workModels),
    ...(includeInferenceBridges ? { [GLOSSARY_BRIDGE_ENTRIES]: [...entries.values()].filter(entry => !entry.deleted && entry.bridgeNames?.length) } : {}),
    // 管理视图（includeDeleted）也保留只有其他语言名字的词条，供用户补原名；翻译读取仍只用当前语言对有名字的词条。
    entries: [...entries.values()].filter(entry => (includeDeleted || !entry.deleted) &&
      (entry.deleted || languages.some(language => entry.names[language]?.label || entry.names[language]?.aliases?.length) ||
        includeDeleted && Boolean(entry.bridgeNames?.length))) };
}

export async function list(now = Date.now()): Promise<GlossaryWorkSummary[]> {
  const db = await openBackgroundDb(), tx = db.transaction([...WORK_STORES, INFERENCE_STORE, ...LEGACY_STORES], "readonly"), completion = done(tx);
  const [works, automatic, overrides, models, bindings, inference, legacyOverrides, legacyModels] = await Promise.all([
    result<GlossaryWork[]>(tx.objectStore("glossaryWorks").getAll()), result<AutomaticLanguage[]>(tx.objectStore("glossaryAutomatic").getAll()),
    result<Override[]>(tx.objectStore("glossaryPairOverrides").getAll()), result<ModelName[]>(tx.objectStore("glossaryPairModels").getAll()),
    result<GlossaryBinding[]>(tx.objectStore("glossaryBindings").getAll()),
    result<InferenceRecord[]>(tx.objectStore(INFERENCE_STORE).getAll()),
    result<Override[]>(tx.objectStore("glossaryOverrides").getAll()),
    result<ModelName[]>(tx.objectStore("glossaryModels").getAll()),
  ]);
  await completion;
  const grouped = new Map(works.map(work => [work.workId, { work, rows: [] as AutomaticLanguage[], overrides: [] as Override[], models: [] as ModelName[],
    mediaIds: [] as string[], bindings: [] as GlossaryBinding[], inference: [] as InferenceRow[] }]));
  for (const row of inference) if ("candidates" in row && row.expiresAt > now) grouped.get(row.workId)?.inference.push(row);
  for (const row of automatic) grouped.get(row.workId)?.rows.push(row);
  for (const row of overrides) grouped.get(row.workId)?.overrides.push(row);
  for (const row of models) grouped.get(row.workId)?.models.push(row);
  const sharedBindings = new Map(bindings.filter(row => row.mediaId.startsWith("netflix-series:")).map(row => [row.mediaId, row]));
  for (const row of bindings) if (!row.mediaId.startsWith("netflix-series:")) {
    const shared = sharedBindings.get(seriesKey(row.netflixId)), effective = shared?.manual ? shared : row;
    grouped.get(effective.workId)?.mediaIds.push(row.mediaId);
    grouped.get(effective.workId)?.bindings.push({ ...effective, mediaId: row.mediaId });
  }
  return [...grouped.values()].map(({ work, rows, overrides, models, mediaIds, bindings, inference }) => {
    const archivedOverrides = legacyOverrides.filter(row => row.workId === work.workId);
    const archivedModels = legacyModels.filter(row => row.workId === work.workId);
    const ids = new Set([...rows.flatMap(row => row.entries.map(entry => entry.entityId)),
      ...overrides.map(row => row.entityId), ...models.map(row => row.entityId),
      ...archivedOverrides.map(row => row.entityId), ...archivedModels.map(row => row.entityId)]);
    for (const id of ids) {
      const changed = overrides.filter(row => row.entityId === id);
      const legacyDeleted = archivedOverrides.some(row => row.entityId === id && row.deleted);
      if (changed.length ? changed.every(row => row.deleted) : legacyDeleted) ids.delete(id);
    }
    const pendingInferenceCount = pendingInference(inference, rows, overrides, models, now, work.generation).size;
    return { workId: work.workId, title: orderedRows(rows).find(row => row.title)?.title || work.title,
      ...(pendingInferenceCount ? { pendingInferenceCount } : {}),
      ...(work.qid ? { qid: work.qid } : {}), ...(work.links ? { links: work.links } : {}), entryCount: ids.size,
      languages: availableLanguages(rows, [...archivedOverrides, ...overrides], [...archivedModels, ...models]), mediaIds: mediaIds.sort(),
      bindings: bindings.sort((a, b) => a.mediaId.localeCompare(b.mediaId)).map(row => ({ mediaId: row.mediaId, ...(row.netflixId ? { netflixId: row.netflixId } : {}) })),
      ...(rows.length ? { fetchedAt: Math.min(...rows.map(row => row.fetchedAt)) } : {}) };
  }).sort((a, b) => a.title.localeCompare(b.title) || a.workId.localeCompare(b.workId));
}

export async function upsert(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string,
  source?: string, target?: string, aliases?: string[], reading?: string): Promise<void> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryWorks", "glossaryPairOverrides", "glossaryAutomatic"], "readwrite"), completion = done(tx);
  const store = tx.objectStore("glossaryPairOverrides"), request = store.get(entityKey(workId, sourceLanguage, targetLanguage, entityId));
  const auto = tx.objectStore("glossaryAutomatic").index("workId").getAll(workId), metadata = tx.objectStore("glossaryWorks").get(workId);
  let pending = 3;
  const finish = () => {
    if (--pending || !metadata.result) return;
    const original = (auto.result as AutomaticLanguage[]).flatMap(row => row.entries).find(entry => entry.entityId === entityId);
    const row: Override = request.result ?? { workId, entityId, sourceLanguage, targetLanguage, kind: original?.kind ?? "term", names: {}, custom: !original };
    delete row.inferenceRevision;
    row.deleted = false;
    if (source !== undefined || aliases !== undefined || reading !== undefined) row.names[sourceLanguage] = {
      ...row.names[sourceLanguage], ...(source !== undefined ? { label: source } : {}), ...(aliases !== undefined ? { aliases } : {}),
      ...(reading !== undefined ? { reading } : {}), source: "user",
    };
    if (target !== undefined) row.names[targetLanguage] = { ...row.names[targetLanguage], label: target, source: "user" };
    store.put(row);
  };
  request.onsuccess = finish; auto.onsuccess = finish; metadata.onsuccess = finish;
  await completion;
}

export async function remove(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string): Promise<void> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryWorks", "glossaryPairOverrides"], "readwrite"), completion = done(tx);
  const metadata = tx.objectStore("glossaryWorks").get(workId);
  metadata.onsuccess = () => {
    if (!metadata.result) return;
    const store = tx.objectStore("glossaryPairOverrides"), request = store.get(entityKey(workId, sourceLanguage, targetLanguage, entityId));
    request.onsuccess = () => {
      const row: Override = request.result ?? { workId, entityId, sourceLanguage, targetLanguage, kind: "term", names: {} };
      delete row.inferenceRevision;
      store.put({ ...row, deleted: true });
    };
  };
  await completion;
}

/** 撤销只清除删除标记；恢复自动值另行清除当前语言的用户/模型覆盖。 */
export async function restore(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string, resetAutomatic = true): Promise<void> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const languages = [...new Set([sourceLanguage, targetLanguage])];
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryWorks", "glossaryPairOverrides", "glossaryPairModels"], "readwrite"), completion = done(tx);
  const metadata = tx.objectStore("glossaryWorks").get(workId);
  metadata.onsuccess = () => {
    if (!metadata.result) return;
    const store = tx.objectStore("glossaryPairOverrides"), request = store.get(entityKey(workId, sourceLanguage, targetLanguage, entityId));
    request.onsuccess = () => {
      const row = request.result as Override | undefined;
      if (row) delete row.inferenceRevision;
      if (row?.custom || !resetAutomatic) { if (row) store.put({ ...row, deleted: false }); return; }
      if (row) {
        for (const language of languages) delete row.names[language];
        row.deleted = false;
        if (Object.keys(row.names).length) store.put(row); else store.delete(entityKey(workId, sourceLanguage, targetLanguage, entityId));
      }
      for (const language of languages) tx.objectStore("glossaryPairModels").delete([...entityKey(workId, sourceLanguage, targetLanguage, entityId), language]);
    };
  };
  await completion;
}

export async function saveModel(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string, language: string, label: string, generation?: string, isCurrent?: () => boolean): Promise<void> {
  if (language !== sourceLanguage && language !== targetLanguage) return;
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction(["glossaryWorks", "glossaryAutomatic", "glossaryPairOverrides", "glossaryPairModels"], "readwrite"), completion = done(tx);
  const modelStore = tx.objectStore("glossaryPairModels"), metadata = tx.objectStore("glossaryWorks").get(workId);
  const automaticRequest = tx.objectStore("glossaryAutomatic").index("workId").getAll(workId);
  const overrideRequest = tx.objectStore("glossaryPairOverrides").get(entityKey(workId, sourceLanguage, targetLanguage, entityId)), modelRequest = modelStore.get([...entityKey(workId, sourceLanguage, targetLanguage, entityId), language]);
  let pending = 4;
  const finish = () => {
    if (--pending) return;
    const work = metadata.result as GlossaryWork | undefined, override = overrideRequest.result as Override | undefined;
    const rows = automaticRequest.result as AutomaticLanguage[];
    if (!work || work.generation !== generation || isCurrent && !isCurrent() || override?.deleted || override?.names[language]?.label || modelRequest.result ||
      !override && !rows.some(row => row.entries.some(entry => entry.entityId === entityId)) ||
      rows.some(row => row.language === language && row.entries.some(entry => entry.entityId === entityId && entry.name?.label))) return;
    modelStore.put({ workId, entityId, sourceLanguage, targetLanguage, language, label } satisfies ModelName);
  };
  for (const request of [metadata, automaticRequest, overrideRequest, modelRequest]) request.onsuccess = finish;
  await completion;
}

function deleteByWork(tx: IDBTransaction, name: string, workId: string): void {
  const request = tx.objectStore(name).index("workId").openCursor(workId);
  request.onsuccess = () => { const cursor = request.result; if (!cursor) return; cursor.delete(); cursor.continue(); };
}

function clearBindings(tx: IDBTransaction, workId: string): void {
  const bindings = tx.objectStore("glossaryBindings"), request = bindings.getAll();
  request.onsuccess = () => {
    const rows = request.result as GlossaryBinding[];
    const deletedSeries = new Set(rows.filter(row => row.workId === workId && row.mediaId.startsWith("netflix-series:")).map(row => row.netflixId));
    for (const row of rows) if (row.workId === workId || row.netflixId && deletedSeries.has(row.netflixId)) bindings.delete(row.mediaId);
  };
}

export async function deleteWork(workId: string): Promise<void> {
  const stores = [...WORK_STORES, INFERENCE_STORE, "glossaryPairs", ...LEGACY_STORES];
  const db = await openBackgroundDb(), tx = db.transaction(stores, "readwrite"), completion = done(tx);
  tx.objectStore("glossaryWorks").delete(workId);
  for (const name of stores) if (name !== "glossaryWorks" && name !== "glossaryBindings") deleteByWork(tx, name, workId);
  clearBindings(tx, workId);
  await completion;
}

export async function unbind(workId: string, mediaId: string, netflixId?: string): Promise<void> {
  const db = await openBackgroundDb(), tx = db.transaction("glossaryBindings", "readwrite"), completion = done(tx);
  if (!mediaId) clearBindings(tx, workId);
  else readBinding(tx, mediaId, netflixId, chosen => {
    if (chosen?.workId !== workId) return;
    const series = chosen.netflixId;
    if (!series) { tx.objectStore("glossaryBindings").delete(mediaId); return; }
    const request = tx.objectStore("glossaryBindings").openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const row = cursor.value as GlossaryBinding;
      if (row.netflixId === series || row.mediaId === seriesKey(series)) cursor.delete();
      cursor.continue();
    };
  });
  await completion;
}

/** 只在当前媒体仍绑定同一作品时保存名称命中，记录与诊断保留期完全独立。 */
export async function markSeen(mediaId: string, workId: string, sourceLanguage: string, targetLanguage: string, entityIds: string[], seenAt: number, generation?: string): Promise<void> {
  if (!entityIds.length) return;
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction(WORK_STORES, "readwrite"), completion = done(tx);
  readBinding(tx, mediaId, undefined, chosen => {
    if (chosen?.workId !== workId) return;
    const metadata = tx.objectStore("glossaryWorks").get(workId);
    metadata.onsuccess = () => {
      if (!metadata.result || generation !== undefined && metadata.result.generation !== generation) return;
      const rows = tx.objectStore("glossaryAutomatic").index("workId").getAll(workId);
      const overrides = tx.objectStore("glossaryPairOverrides").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage));
      let pending = 2;
      const finish = () => {
        if (--pending) return;
        const valid = new Set((rows.result as AutomaticLanguage[]).flatMap(row => row.entries.map(entry => entry.entityId)));
        for (const row of overrides.result as Override[]) { if (row.deleted) valid.delete(row.entityId); else valid.add(row.entityId); }
        const store = tx.objectStore("glossaryPairSeen");
        for (const entityId of new Set(entityIds)) if (valid.has(entityId)) {
          const request = store.get(entityKey(workId, sourceLanguage, targetLanguage, entityId));
          request.onsuccess = () => {
            const previous = request.result as Seen | undefined;
            const firstSeenAt = Math.min(previous?.firstSeenAt ?? previous?.seenAt ?? seenAt, seenAt);
            if (!previous || previous.seenAt < seenAt || previous.firstSeenAt !== firstSeenAt)
              store.put({ workId, entityId, sourceLanguage, targetLanguage, seenAt: Math.max(previous?.seenAt ?? seenAt, seenAt), firstSeenAt } satisfies Seen);
          };
        }
      };
      rows.onsuccess = finish; overrides.onsuccess = finish;
    };
  });
  await completion;
}
