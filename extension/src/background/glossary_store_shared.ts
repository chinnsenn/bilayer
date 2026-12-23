// [INPUT]: background_db 连接与共享术语表类型。
// [OUTPUT]: 术语表存储层共用的事务工具、代次标识、键构造、绑定读取与旧库初始化。
// [POS]: glossary_store 与 glossary_inference_store 的共享基础层，无循环依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { openBackgroundDb } from "./background_db";
import type { GlossaryEntry, GlossaryLinks, GlossaryName, GlossarySource } from "../glossary";

export const GLOSSARY_CACHE_MS = 30 * 24 * 60 * 60 * 1000;
/** 仅在后台内存传递，不进入运行时管理响应、日志或字幕请求。 */
export const WORK_GENERATION = Symbol("glossaryWorkGeneration");
export type GlossaryWork = { workId: string; title: string; qid?: string; links?: GlossaryLinks; generation?: string };
export type GlossaryBinding = { mediaId: string; workId: string; manual: boolean; netflixId?: string };
export type AutomaticLanguage = {
  workId: string; language: string; source?: GlossarySource; fetchedAt: number; title: string; evidenceVersion?: 1;
  entries: Array<Pick<GlossaryEntry, "entityId" | "kind" | "externalRefs" | "bridgeNames" | "actors"> & {
    name?: GlossaryName; originId?: string; alignment?: { evidence: "source" | "external_id" | "name" | "cast" };
  }>;
};
export type Pair = { sourceLanguage: string; targetLanguage: string };
export type Override = Pair & {
  workId: string; entityId: string; kind: GlossaryEntry["kind"]; names: Record<string, GlossaryName>;
  deleted?: boolean; custom?: boolean; inferenceRevision?: string;
};
export type ModelName = Pair & { workId: string; entityId: string; language: string; label: string };
export type Seen = Pair & { workId: string; entityId: string; seenAt: number; firstSeenAt?: number };

export const WORK_STORES = ["glossaryWorks", "glossaryAutomatic", "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen", "glossaryBindings"];
export const INFERENCE_STORE = "glossaryPairInference";
export const LEGACY_STORES = ["glossaryOverrides", "glossaryModels", "glossarySeen", "glossaryInference"];

export const pairKey = (workId: string, sourceLanguage: string, targetLanguage: string) => [workId, sourceLanguage, targetLanguage];
export const entityKey = (workId: string, sourceLanguage: string, targetLanguage: string, entityId: string) => [...pairKey(workId, sourceLanguage, targetLanguage), entityId];
export const inPair = (row: Pair, sourceLanguage: string, targetLanguage: string) => row.sourceLanguage === sourceLanguage && row.targetLanguage === targetLanguage;
export const seriesKey = (netflixId?: string) => netflixId ? "netflix-series:" + netflixId : "";

export function done(tx: IDBTransaction): Promise<void> {
  const promise = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("storage_unavailable"));
    tx.onerror = () => reject(tx.error ?? new Error("storage_unavailable"));
  });
  // 请求先失败时调用方可能来不及 await completion；原 Promise 仍向 await 方传播失败。
  void promise.catch(() => {});
  return promise;
}

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("storage_unavailable"));
  });
}

/** v11: immutable legacy seeds are copied exactly once per pair, in the same transaction as its marker. */
export async function ensurePair(workId: string, sourceLanguage: string, targetLanguage: string): Promise<void> {
  const db = await openBackgroundDb(), key = pairKey(workId, sourceLanguage, targetLanguage);
  const read = db.transaction("glossaryPairs", "readonly"), readCompletion = done(read);
  const initialized = await result(read.objectStore("glossaryPairs").get(key));
  await readCompletion;
  if (initialized) return;
  const tx = db.transaction(["glossaryWorks", "glossaryPairs", ...LEGACY_STORES.slice(0, 3),
    "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen"], "readwrite"), completion = done(tx);
  const markers = tx.objectStore("glossaryPairs");
  const metadata = tx.objectStore("glossaryWorks").get(workId), marker = markers.get(key);
  const overrides = tx.objectStore("glossaryOverrides").index("workId").getAll(workId);
  const models = tx.objectStore("glossaryModels").index("workId").getAll(workId);
  const seen = tx.objectStore("glossarySeen").index("workId").getAll(workId);
  let pending = 5;
  const seed = () => {
    if (--pending || !metadata.result || marker.result) return;
    const pair = { sourceLanguage, targetLanguage }, languages = new Set([sourceLanguage, targetLanguage]);
    for (const row of overrides.result as Override[]) {
      const names = Object.fromEntries(Object.entries(row.names).filter(([language]) => languages.has(language)));
      if (!Object.keys(names).length && !row.deleted) continue;
      const { inferenceRevision: _revision, ...legacy } = row;
      tx.objectStore("glossaryPairOverrides").put({ ...legacy, ...pair, names });
    }
    for (const row of models.result as ModelName[]) if (languages.has(row.language))
      tx.objectStore("glossaryPairModels").put({ ...row, ...pair });
    for (const row of seen.result as Seen[]) tx.objectStore("glossaryPairSeen").put({ ...row, ...pair });
    markers.put({ workId, ...pair });
  };
  for (const request of [metadata, marker, overrides, models, seen]) request.onsuccess = seed;
  await completion;
}

export function readBinding(tx: IDBTransaction, mediaId: string, netflixId: string | undefined,
  finish: (value: GlossaryBinding | undefined) => void): void {
  const store = tx.objectStore("glossaryBindings"), request = store.get(mediaId);
  request.onsuccess = () => {
    const media = request.result as GlossaryBinding | undefined, series = netflixId ?? media?.netflixId;
    if (!series) { finish(media); return; }
    const sharedRequest = store.get(seriesKey(series));
    sharedRequest.onsuccess = () => {
      const shared = sharedRequest.result as GlossaryBinding | undefined;
      const effective = shared?.manual ? shared : media?.manual ? media : media ?? shared;
      finish(effective ? { ...effective, mediaId } : undefined);
    };
  };
}
