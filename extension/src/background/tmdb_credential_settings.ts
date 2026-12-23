// [INPUT]: Settings-only TMDB credential operations, local source preference and browser host grants.
// [OUTPUT]: Redacted settings status, explicit credential checks and a background-only activated credential.
// [POS]: The credential stays in extension-origin IndexedDB, outside shared storage and glossary databases.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_DEFAULT_SOURCES, GLOSSARY_SOURCE_ORIGINS, isGlossarySource } from "../glossary";
import type { TmdbCredentialCheck, TmdbCredentialResult } from "../settingsTypes";
import type { Sender } from "./sender_context";
import type { JsonObject } from "./types";

const RECORD_ID = "tmdb";
const STORE = "credentials";
const ORIGINS = { origins: GLOSSARY_SOURCE_ORIGINS.tmdb };
const MAX_CREDENTIAL_LENGTH = 4096;
type RequestCredential = { key: string; revision?: string; lastCheck?: TmdbCredentialCheck };
type Credential = RequestCredential & { id: typeof RECORD_ID; enabled: boolean };

function credentialValue(input: unknown): string | undefined {
  if (typeof input !== "string" || input.length > MAX_CREDENTIAL_LENGTH) return;
  const key = input.trim();
  if (/^[A-Za-z0-9._~+/\-]{16,}={0,2}$/.test(key)) return key;
}

async function openCredentials(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("bilayer-credentials", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("storage_unavailable"));
  });
}

async function transact<T>(mode: IDBTransactionMode, operate: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openCredentials();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = operate(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(new Error("storage_unavailable"));
    });
  } finally { database.close(); }
}

function readCredential(): Promise<Credential | undefined> {
  return transact("readonly", (store) => store.get(RECORD_ID));
}

export interface TmdbCredentialSettings {
  handleTmdbCredential(message: JsonObject): Promise<TmdbCredentialResult>;
  readTmdbApiKey(): Promise<string>;
  readTmdbRequestCredential(): Promise<RequestCredential | undefined>;
  saveTmdbCheck(revision: string | undefined, check: TmdbCredentialCheck, refresh: boolean): Promise<void>;
  onTmdbApiKeyChanged(listener: () => void): () => void;
}

export function createTmdbCredentialHandler({ settings, isSettingsSender, authorizeDrawer, retryTmdb }: {
  settings: Pick<TmdbCredentialSettings, "handleTmdbCredential">;
  retryTmdb?: () => Promise<void>;
  isSettingsSender(sender: Sender): boolean;
  authorizeDrawer(sender: Sender): Promise<JsonObject>;
}) {
  return async (message: JsonObject, sender: Sender): Promise<TmdbCredentialResult> => {
    if (!isSettingsSender(sender) || (sender.frameId === undefined && sender.tab) ||
        (sender.frameId !== undefined && sender.frameId !== 0 && (await authorizeDrawer(sender)).ok !== true)) {
      return { ok: false, errorCode: "configuration" };
    }
    if (message.action !== "retry") return settings.handleTmdbCredential(message);
    const status = await settings.handleTmdbCredential({ action: "status" });
    if (!status.ok) return status;
    if (!status.configured) return { ok: false, errorCode: "missing_key" };
    if (!status.authorized) return { ok: false, errorCode: "permission" };
    if (!status.enabled) return { ok: false, errorCode: "disabled" };
    if (!retryTmdb) return { ok: false, errorCode: "configuration" };
    // The shared transport reads the credential after admission. Do not hold the settings mutation queue while it runs.
    try { await retryTmdb(); }
    catch (error) {
      const code = error instanceof Error ? error.message : "";
      return { ok: false, errorCode: code === "glossary_permission" ? "permission"
        : code === "glossary_disabled" ? "disabled" : code === "glossary_backoff" ? "rate_limit" : "storage_unavailable" };
    }
    return settings.handleTmdbCredential({ action: "status" });
  };
}

export function createTmdbCredentialSettings(runtime: typeof chrome): TmdbCredentialSettings {
  const listeners = new Set<() => void>();
  let pending: Promise<unknown> = Promise.resolve();

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function replace(record: Credential | undefined): Promise<void> {
    if (record) await transact("readwrite", (store) => store.put(record));
    else await transact("readwrite", (store) => store.delete(RECORD_ID));
    for (const listener of listeners) listener();
  }

  async function setSource(enabled: boolean): Promise<void> {
    const { aiGlossarySources } = await runtime.storage.local.get({ aiGlossarySources: [...GLOSSARY_DEFAULT_SOURCES] });
    const sources = (Array.isArray(aiGlossarySources) ? aiGlossarySources : GLOSSARY_DEFAULT_SOURCES).filter(isGlossarySource);
    if (sources.includes("tmdb") === enabled) return;
    await runtime.storage.local.set({ aiGlossarySources: enabled ? [...sources, "tmdb"] : sources.filter((source) => source !== "tmdb") });
  }

  async function status(record: Credential | undefined): Promise<TmdbCredentialResult> {
    const authorized = await runtime.permissions.contains(ORIGINS);
    const lastCheck = record?.lastCheck;
    return { ok: true, configured: Boolean(record), enabled: record?.enabled === true, authorized,
      ...(lastCheck ? { lastCheck: { outcome: lastCheck.outcome, at: lastCheck.at } } : {}) };
  }

  async function update(message: JsonObject): Promise<TmdbCredentialResult> {
    const action = message.action;
    if (action !== "status" && action !== "save" && action !== "remove" && action !== "enable" && action !== "disable") {
      return { ok: false, errorCode: "configuration" };
    }
    const key = action === "save" ? credentialValue(message.key) : undefined;
    if (action === "save" && !key) return { ok: false, errorCode: "invalid_key" };
    const record = await readCredential();
    if (action === "status") return status(record);
    if (action === "save" || action === "remove") {
      if (key === record?.key) return status(record);
      const next = key ? { id: RECORD_ID, key, enabled: false, revision: crypto.randomUUID() } as const : undefined;
      await replace(next);
      try {
        if (record) await runtime.permissions.remove(ORIGINS);
      } finally { await setSource(false); }
      return status(next);
    }
    if (action === "enable") {
      if (!record) return { ok: false, errorCode: "missing_key" };
      if (!await runtime.permissions.contains(ORIGINS)) return { ok: false, errorCode: "permission" };
      await setSource(true);
      if (!record.enabled) await replace({ ...record, enabled: true, revision: crypto.randomUUID() });
      return status({ ...record, enabled: true });
    }
    if (record?.enabled) await replace({ ...record, enabled: false, revision: crypto.randomUUID() });
    await setSource(false);
    return status(record && { ...record, enabled: false });
  }

  function handleTmdbCredential(message: JsonObject): Promise<TmdbCredentialResult> {
    return serialize(() => update(message)).catch(() => ({ ok: false, errorCode: "storage_unavailable" }));
  }

  async function readTmdbRequestCredential(): Promise<RequestCredential | undefined> {
    await pending;
    const record = await readCredential();
    if (record?.enabled) return { key: record.key, revision: record.revision, lastCheck: record.lastCheck };
  }

  async function readTmdbApiKey(): Promise<string> {
    return (await readTmdbRequestCredential())?.key ?? "";
  }

  function saveTmdbCheck(revision: string | undefined, check: TmdbCredentialCheck, refresh: boolean): Promise<void> {
    return serialize(async () => {
      await transact<Credential | undefined>("readwrite", (store) => {
        const read = store.get(RECORD_ID);
        read.onsuccess = () => {
          const record: Credential | undefined = read.result;
          if (!record?.enabled || record.revision !== revision || (!refresh && record.lastCheck?.outcome === check.outcome)) return;
          store.put({ ...record, lastCheck: check });
        };
        return read;
      });
    });
  }

  function onTmdbApiKeyChanged(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { handleTmdbCredential, readTmdbApiKey, readTmdbRequestCredential, saveTmdbCheck, onTmdbApiKeyChanged };
}
