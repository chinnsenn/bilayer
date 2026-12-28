// [INPUT]: 依赖 WXT 产物清单、后台脚本、持久设置快照与 Node VM。
// [OUTPUT]: 导出 startPackagedBackground，交付同步登记的事件与扩展页打开记录。
// [POS]: 三端后台冷启动探针的离线宿主。每次调用均重建脚本全局。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

function event() {
  const listeners = new Set();
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    hasListener: listener => listeners.has(listener),
    snapshot: () => [...listeners],
  };
}

function result(value, callback) {
  const copy = structuredClone(value);
  if (callback) queueMicrotask(() => callback(copy));
  else return Promise.resolve(copy);
}

function storageArea(values) {
  return {
    get(keys, callback) {
      const defaults = keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {};
      const names = keys == null ? Object.keys(values) : typeof keys === "string" ? [keys]
        : Array.isArray(keys) ? keys : Object.keys(defaults);
      const data = { ...defaults };
      for (const key of names) if (Object.hasOwn(values, key)) data[key] = values[key];
      return result(data, callback);
    },
    set(entries, callback) {
      Object.assign(values, structuredClone(entries));
      return result(undefined, callback);
    },
    remove(keys, callback) {
      for (const key of [keys].flat()) delete values[key];
      return result(undefined, callback);
    },
  };
}

const protocols = { chrome: "chrome-extension", firefox: "moz-extension", safari: "safari-web-extension" };

export function startPackagedBackground({ dir, browser, manifest }, stored) {
  const permissions = new Set(manifest.permissions);
  const base = protocols[browser] + "://bilayer/";
  const opened = [];
  const unexpected = [];
  const runtime = {
    id: "bilayer", getURL: path => base + path.replace(/^\//, ""), getManifest: () => structuredClone(manifest),
    onInstalled: event(), onStartup: event(), onMessage: event(), onConnect: event(),
  };
  const api = {
    runtime, extension: { inIncognitoContext: false }, i18n: { getUILanguage: () => "en-US" },
    tabs: {
      onRemoved: event(), onUpdated: event(), query: async () => [],
      create: async ({ url }) => { opened.push(url); return { id: opened.length, url }; },
    },
    permissions: {
      onAdded: event(), onRemoved: event(),
      contains({ origins = [], permissions: required = [] }, callback) {
        const granted = origins.every(origin => manifest.host_permissions.includes(origin)) &&
          required.every(capability => permissions.has(capability));
        return result(granted, callback);
      },
    },
  };
  if (permissions.has("storage")) api.storage = {
    local: storageArea(stored), session: storageArea({}), onChanged: event(),
  };
  if (permissions.has("scripting")) api.scripting = {
    getRegisteredContentScripts: async () => [],
    unregisterContentScripts: async ({ ids }) => unexpected.push(...ids),
    registerContentScripts: async scripts => unexpected.push(...scripts.map(script => script.id)),
  };
  if (permissions.has("declarativeNetRequestWithHostAccess")) api.declarativeNetRequest = {
    getSessionRules: async () => [],
  };

  const sandbox = {
    URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, AbortSignal, DOMException,
    Response, Request, Headers, Blob, ReadableStream, crypto, atob, btoa, performance, structuredClone,
    queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval,
    async fetch(input) {
      const url = typeof input === "string" ? input : input.url;
      if (url === runtime.getURL("locales/content/en.json")) {
        return new Response(readFileSync(join(dir, "locales/content/en.json")));
      }
      unexpected.push("unexpected fetch");
      throw new Error("offline background probe");
    },
  };
  // Exercise each namespace independently. Service workers have no window.
  if (browser === "chrome") sandbox.chrome = api;
  else sandbox.browser = api;
  if (browser === "firefox") sandbox.window = sandbox;
  sandbox.self = sandbox;
  const context = createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  const entries = browser === "firefox" ? manifest.background.scripts : [manifest.background.service_worker];
  for (const entry of entries) {
    runInContext(readFileSync(join(dir, entry), "utf8"), context, { filename: entry, timeout: 5000 });
  }
  // Snapshot before yielding: deferred registration can miss the event that woke the worker.
  return {
    id: runtime.id, getURL: runtime.getURL, opened, unexpected,
    installed: runtime.onInstalled.snapshot(), startup: runtime.onStartup.snapshot(),
    message: runtime.onMessage.snapshot(), added: api.permissions.onAdded.snapshot(),
    removed: api.permissions.onRemoved.snapshot(),
  };
}
