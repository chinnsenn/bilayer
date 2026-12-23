// [INPUT]: 已授权作品消息、来源选择、多源查询和本地数据库。
// [OUTPUT]: 提供作品库、缓存保留的明确错误、强制刷新、编辑与真实翻译观看记录。
// [POS]: 后台作品绑定与独立语言对术语表业务边界；手动绑定和修改始终优先。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_DEFAULT_SOURCES, GLOSSARY_MAX_LABEL_LENGTH, GLOSSARY_SOURCES, type GlossaryCandidate, type GlossaryLinks, type GlossaryMessage, type GlossaryResponse, type GlossaryView } from "../glossary";
import { candidateLinks, createLookup, type GlossaryLookup } from "./glossary_lookup";
import { createGlossaryTransport, type GlossaryTransport, type GlossaryTransportSettings } from "./glossary_transport";
import { createGlossaryWikidata, type GlossaryWikidata } from "./glossary_wikidata";
import * as store from "./glossary_store";
import type { InferenceScope, InferenceView } from "./glossary_inference_evidence";

export type GlossaryService = {
  read(mediaId: string, sourceLanguage: string, targetLanguage: string, scope?: InferenceScope): Promise<GlossaryView>;
  inferenceGate?(): Promise<AbortSignal | undefined>;
  reserveInference?: typeof store.reserveInferenceBatch;
  saveInference?: typeof store.saveInferenceBatch;
  saveModel(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string, language: string, label: string, originalView?: GlossaryView, isCurrent?: () => boolean): Promise<void>;
  /** 可选以保留只实现翻译读取/补译的调用方；实际服务始终持久化命中。 */
  markSeen?(mediaId: string, workId: string, sourceLanguage: string, targetLanguage: string, entityIds: string[], at: number, originalView?: GlossaryView): Promise<void>;
  handle(message: GlossaryMessage, ownUi?: boolean): Promise<GlossaryResponse>;
};
const emptyView = (): GlossaryView => ({ workId: "", title: "", entries: [] });
function errorCode(error: unknown): NonNullable<GlossaryResponse["errorCode"]> {
  const message = error instanceof Error ? error.message : "";
  if (message === "glossary_permission") return "permission";
  if (message === "glossary_disabled") return "disabled";
  return message.startsWith("glossary_") || error instanceof Error && error.name === "AbortError" ? "network" : "storage";
}
export function createGlossaryService({ runtime, settings, wikidata: injectedWikidata, transport: injectedTransport, now = Date.now }: {
  runtime: typeof chrome;
  settings: GlossaryTransportSettings;
  wikidata?: GlossaryWikidata;
  transport?: GlossaryTransport;
  now?: () => number;
}): GlossaryService {
  const transport = injectedTransport ?? createGlossaryTransport({ runtime, settings, now });
  const wikidata = injectedWikidata ?? createGlossaryWikidata({ runtime, settings, transport });
  const resolving = new Map<string, Promise<GlossaryResponse>>();
  const selections = new Map<string, GlossaryLinks>();
  const inferenceSettings = { aiGlossaryEnabled: false, aiGlossaryInferenceEnabled: false };
  let inferenceEpoch = new AbortController();
  runtime.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !["aiGlossaryEnabled", "aiGlossaryInferenceEnabled", "aiProviderId", "providers"]
      .some(name => Object.hasOwn(changes, name))) return;
    inferenceEpoch.abort();
    inferenceEpoch = new AbortController();
  });
  async function inferenceGate(): Promise<AbortSignal | undefined> {
    const epoch = inferenceEpoch, preferences = await settings.read(inferenceSettings);
    if (!epoch.signal.aborted && preferences.aiGlossaryEnabled === true && preferences.aiGlossaryInferenceEnabled === true) return epoch.signal;
  }
  function remoteWork(candidate: GlossaryCandidate): store.GlossaryWork {
    const links = candidateLinks(candidate);
    const source = links.wikidata ? "wikidata" : candidate.source!;
    return { workId: `${source}:${links[source]}`, title: candidate.title, links,
      ...(links.wikidata ? { qid: links.wikidata } : {}) };
  }
  async function enabled(): Promise<boolean> {
    return (await settings.read({ aiGlossaryEnabled: false })).aiGlossaryEnabled === true;
  }
  async function refresh(work: store.GlossaryWork, message: GlossaryMessage, lookup: GlossaryLookup) {
    const links = { ...work.links, ...(work.qid ? { wikidata: work.qid } : {}) };
    if (!Object.keys(links).length) return;
    const languages = [...new Set([message.sourceLanguage, message.targetLanguage])];
    const loaded = new Set<string>();
    let changed = false;
    function merge(extra: GlossaryLinks) {
      for (const key of Object.keys(extra) as (keyof GlossaryLinks)[]) {
        if (!links[key] && extra[key]) { links[key] = extra[key]; changed = true; }
      }
    }
    async function fetchLinked() {
      const batches = await Promise.all(lookup.sources.map(async source => {
        const id = links[source];
        if (!id || loaded.has(source)) return;
        loaded.add(source);
        const cached = await store.automatic(work.workId, languages, source);
        if (message.action !== "refresh" && cached.every(row => row?.evidenceVersion === 1 && now() >= row.fetchedAt && now() - row.fetchedAt < store.GLOSSARY_CACHE_MS)) return;
        const fetchedAt = now();
        const data = await lookup.load(source, id);
        if (data) return { data, source, fetchedAt };
      }));
      const rows: store.AutomaticLanguage[] = [];
      for (const batch of batches) {
        if (!batch) continue;
        const { data, source, fetchedAt } = batch;
        if (data.links) merge(data.links);
        for (const language of languages) rows.push({ workId: work.workId, source, language, fetchedAt, evidenceVersion: 1,
          title: data.titles?.[language] || (source === "wikidata" && data.title === links.wikidata ? work.title : data.title),
          entries: data.entries.map(entry => ({ entityId: entry.entityId, kind: entry.kind, name: entry.names[language],
            externalRefs: entry.externalRefs, bridgeNames: entry.bridgeNames, actors: entry.actors })) });
      }
      if (rows.length && await enabled()) await store.refresh(rows, work.generation);
    }
    await fetchLinked();
    const missingTmdb = lookup.sources.includes('tmdb') && !links.tmdb;
    if (message.action !== 'resolve' || lookup.status().queried?.length || missingTmdb) {
      while (lookup.sources.some(source => !links[source])) {
        const before = Object.keys(links).length;
        const matches = await lookup.relay(links);
        for (const source of lookup.sources) {
          if (links[source]) continue;
          const candidates = matches.filter(candidate => (candidate.source ?? 'wikidata') === source);
          if (candidates.length !== 1) continue;
          const extra = candidateLinks(candidates[0]);
          const conflicts = (Object.keys(extra) as Array<keyof GlossaryLinks>).some(key => links[key] && links[key] !== extra[key]);
          if (!conflicts) merge(extra);
        }
        if (Object.keys(links).length === before) break;
        await fetchLinked();
      }
    }
    if (changed) await store.updateLinks(work.workId, links, work.generation);
  }
  async function management(message: GlossaryMessage): Promise<GlossaryView> {
    const binding = message.mediaId ? await store.binding(message.mediaId, message.netflixId) : undefined;
    const workId = message.workId ?? binding?.workId;
    if (!workId) return emptyView();
    const view = await store.view(workId, message.sourceLanguage, message.targetLanguage, true);
    return binding?.workId === workId ? { ...view, manual: binding.manual } : view;
  }
  async function refreshBound(message: GlossaryMessage, lookup: GlossaryLookup): Promise<void> {
    const binding = message.mediaId ? await store.binding(message.mediaId, message.netflixId) : undefined;
    const workId = message.workId ?? binding?.workId;
    const work = workId ? await store.work(workId) : undefined;
    if (!work) return;
    if (binding && !message.workId) await store.bind(message.mediaId, work, false, message.netflixId ?? binding.netflixId, work.generation);
    await refresh(work, message, lookup);
  }
  async function failed(message: GlossaryMessage, error: unknown): Promise<GlossaryResponse> {
    const code = errorCode(error);
    try { return { ok: false, errorCode: code, view: await management(message), ...(message.action === "search" || message.action === "resolve" ? { candidates: [] } : {}) }; }
    catch { return { ok: false, errorCode: "storage" }; }
  }
  async function lookupWork(message: GlossaryMessage, lookup: GlossaryLookup): Promise<GlossaryResponse> {
    const { mediaId, netflixId, action } = message;
    const current = mediaId ? await store.binding(mediaId, netflixId) : undefined;
    if (action === "search" || action === "resolve" && !current) {
      const { automatic, candidates } = await lookup.identify();
      if (!automatic || !await enabled()) {
        for (const candidate of candidates) {
          const work = remoteWork(candidate);
          for (const source of GLOSSARY_SOURCES) {
            const id = work.links?.[source];
            if (id) selections.set(`${source}:${id}`, work.links!);
          }
        }
        while (selections.size > 128) selections.delete(selections.keys().next().value!);
        return { ok: true, candidates, ...(action === 'resolve' ? { view: await management(message) } : {}), ...lookup.status() };
      }
      await store.bind(mediaId, remoteWork(automatic), false, netflixId);
    } else if (action === 'select') {
      if (!mediaId) return { ok: false };
      const id = message.qid ?? message.sourceId;
      const source = message.provider ?? 'wikidata';
      const title = message.title || id!;
      const series = netflixId ?? current?.netflixId;
      const work = id ? remoteWork({ title, source, id, links: selections.get(`${source}:${id}`) })
        : { workId: 'local:' + encodeURIComponent((series ? 'netflix-series:' + series : mediaId) + ':' + title.normalize('NFKC').trim().toLowerCase()), title };
      await store.bind(mediaId, work, true, series);
      message = { ...message, workId: undefined };
    }
    await refreshBound(message, lookup);
    return { ok: true, view: await management(message), ...lookup.status() };
  }
  async function network(message: GlossaryMessage): Promise<GlossaryResponse> {
    const preferences = await settings.read({ aiGlossaryEnabled: false, aiGlossarySources: [...GLOSSARY_DEFAULT_SOURCES] });
    if (preferences.aiGlossaryEnabled !== true && message.action !== 'select')
      return { ok: message.action === 'resolve', view: await management(message), errorCode: 'disabled', candidates: [] };
    const selected = preferences.aiGlossarySources;
    const sources = GLOSSARY_SOURCES.filter(s => preferences.aiGlossaryEnabled === true && Array.isArray(selected) && selected.includes(s));
    if (sources.includes('tmdb') && !await settings.readTmdbApiKey?.().catch(() => '')) sources.splice(sources.indexOf('tmdb'), 1);
    const lookup = createLookup(message, sources, wikidata, transport, now);
    try {
      const scoped = message.netflixKind === 'standalone' ? { ...message, netflixId: undefined } : message;
      return await lookupWork(scoped, lookup);
    } finally { lookup.close(); }
  }
  async function handleGlossary(message: GlossaryMessage): Promise<GlossaryResponse> {
    try {
      if (message.netflixId && message.mediaId === `netflix:${message.netflixId}` && message.netflixKind !== 'standalone')
        return { ok: false };
      if (message.netflixKind === 'standalone' && message.action !== 'resolve') message = { ...message, netflixId: undefined };
      switch (message.action) {
        case 'resolve': {
          const key = JSON.stringify(message);
          const previous = resolving.get(key);
          if (previous) return await previous;
          const task = network(message);
          resolving.set(key, task);
          try { return await task; } finally { resolving.delete(key); }
        }
        case 'refresh': case 'select': case 'search': return await network(message);
        case 'list': return { ok: true, works: await store.list(now()) };
        case 'read': case 'readWork': return { ok: true, view: await management(message) };
        case "acceptInference": case "rejectInference": {
          if (!message.workId || !message.candidateId) return { ok: false };
          const inferenceUndoToken = await store.decideInferenceCandidate(message.workId, message.candidateId, message.sourceLanguage,
            message.targetLanguage, message.action === "acceptInference", message.target, now());
          const view = await management(message).catch(() => undefined);
          return inferenceUndoToken ? { ok: true, view, inferenceUndoToken } : { ok: false, errorCode: "stale", view };
        }
        case "upsert":
        case "delete":
        case "restore":
        case "undo":
        case "unbind":
        case "deleteWork": {
          if (message.action === "undo" && message.inferenceUndoToken) {
            if (!message.workId) return { ok: false };
            const ok = await store.undoInferenceDecision(message.workId, message.inferenceUndoToken, message.sourceLanguage, message.targetLanguage, now());
            const view = await management(message).catch(() => undefined);
            return ok ? { ok, view } : { ok, view, errorCode: "stale" };
          }
          let binding = message.mediaId ? await store.binding(message.mediaId, message.netflixId) : undefined;
          if (!binding && !message.workId && message.action === "upsert" && message.title && message.mediaId) {
            const title = message.title;
            binding = await store.bind(message.mediaId, { workId: "local:" + encodeURIComponent((message.netflixId ? "netflix-series:" + message.netflixId : message.mediaId) + ":" + title.normalize("NFKC").trim().toLowerCase()), title }, true, message.netflixId);
          }
          const workId = message.workId ?? binding?.workId;
          if (!workId || !await store.work(workId)) return { ok: false };
          if (message.action === "deleteWork") { await store.deleteWork(workId); return { ok: true, view: emptyView(), works: await store.list(now()) }; }
          if (message.action === "unbind") {
            await store.unbind(workId, message.mediaId, message.netflixId);
            return { ok: true, view: await management(message), works: await store.list(now()) };
          }
          const entityId = message.entityId || "user:" + crypto.randomUUID();
          if (message.action !== "upsert" && !(await store.view(workId, message.sourceLanguage, message.targetLanguage, true)).entries.some(entry => entry.entityId === entityId)) return { ok: false };
          if (message.action === "upsert") await store.upsert(workId, entityId, message.sourceLanguage, message.targetLanguage,
            message.source, message.target, message.aliases, message.reading);
          else if (message.action === "delete") await store.remove(workId, entityId, message.sourceLanguage, message.targetLanguage);
          else await store.restore(workId, entityId, message.sourceLanguage, message.targetLanguage, message.action !== "undo");
          return { ok: true, view: await management(message) };
        }
      }
    } catch (error) { return failed(message, error); }
  }
  async function handle(message: GlossaryMessage, ownUi = true): Promise<GlossaryResponse> {
    if (!ownUi && (message.action === "acceptInference" || message.action === "rejectInference" || message.inferenceUndoToken)) return { ok: false };
    const response = await handleGlossary(message);
    if (ownUi && response.view?.workId && message.action !== "resolve" && message.action !== "search") {
      try {
        const view = response.view;
        const candidates = await store.listInferenceCandidates(view.workId, message.sourceLanguage, message.targetLanguage, now());
        if (candidates.length) view.inferenceCandidates = candidates;
      } catch { /* 候选存储不影响术语表已有操作。 */ }
    }
    return response;
  }
  async function read(mediaId: string, sourceLanguage: string, targetLanguage: string): Promise<InferenceView> {
    try {
      const preferences = await settings.read(inferenceSettings);
      if (preferences.aiGlossaryEnabled !== true) return emptyView();
      const binding = await store.binding(mediaId);
      // 已撤销的只是公开数据源权限，本地有效名称仍可用于翻译。
      if (!binding) return emptyView();
      // Pending inference never enters effective glossary reads. It is visible only in own-UI management responses.
      return await store.view(binding.workId, sourceLanguage, targetLanguage, false, preferences.aiGlossaryInferenceEnabled === true);
    } catch { return emptyView(); }
  }
  async function saveModel(workId: string, entityId: string, sourceLanguage: string, targetLanguage: string, language: string, label: string, originalView?: GlossaryView, isCurrent?: () => boolean): Promise<void> {
    if (!workId || !entityId || !/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language) || !label.trim() ||
      label.length > GLOSSARY_MAX_LABEL_LENGTH || /[\u0000-\u001f\u007f]/.test(label)) return;
    const work = await store.work(workId);
    const originalGeneration = (originalView as (GlossaryView & { [store.WORK_GENERATION]?: string }) | undefined)?.[store.WORK_GENERATION];
    if (!work || originalView && originalGeneration !== work.generation || !await enabled()) return;
    if (!isCurrent || isCurrent()) await store.saveModel(workId, entityId, sourceLanguage, targetLanguage, language, label.trim(), work.generation, isCurrent);
  }
  async function markSeen(mediaId: string, workId: string, sourceLanguage: string, targetLanguage: string, entityIds: string[], at: number, originalView?: GlossaryView): Promise<void> {
    const generation = (originalView as (GlossaryView & { [store.WORK_GENERATION]?: string }) | undefined)?.[store.WORK_GENERATION];
    try { if (Number.isFinite(at) && at >= 0 && await enabled()) await store.markSeen(mediaId, workId, sourceLanguage, targetLanguage, entityIds, at, generation); }
    catch { /* 本地观看记录失败不改变已接受的译文。 */ }
  }
  return { read, saveModel, markSeen, handle, inferenceGate, reserveInference: store.reserveInferenceBatch, saveInference: store.saveInferenceBatch };
}
