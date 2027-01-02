import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

export const auditMediaId = "netflix:42";
export const auditIdentityKey = "audit-key";

export async function loadCacheStore(indexedDB) {
  const { modules } = await loadModuleGraph({ modules: {
    store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
  }, globals: { indexedDB, IDBKeyRange } });
  return modules.store;
}

export function cacheCue(generation, text) {
  const textHash = "1".repeat(64);
  return { generation, isCurrent: () => true, row: {
    scopeKey: auditIdentityKey,
    contentKey: `${textHash}#0`,
    mediaId: auditMediaId,
    cueId: "0",
    textHash,
    occurrenceIndex: 0,
    approxStartMs: 0,
    text,
    provenance: { blockId: "block", generation: 1, planRevision: 1 },
    createdAt: Date.now(),
    bytes: 0,
  } };
}
