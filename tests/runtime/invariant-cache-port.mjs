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
  return { generation, isCurrent: () => true, row: {
    identityKey: auditIdentityKey,
    identity: { mediaId: auditMediaId, sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en",
      targetLanguage: "ja", providerId: "fixture", endpoint: "https://example.invalid/v1", apiKind: "chat_completions",
      model: "fixture", modelParametersKey: "{}", promptVersion: "line-v2", styleGuideKey: "" },
    cueId: "0", text, provenance: { blockId: "block", generation: 1, planRevision: 1 },
    createdAt: Date.now(), lastUsedAt: Date.now(), bytes: 0,
  } };
}
