// [INPUT]: 已启用公开来源、可选域名授权、作品元数据请求与取消信号。
// [OUTPUT]: 分源串行限速的 JSON 响应，撤权立即取消，失败遵守服务端退避。
// [POS]: 术语表公开网络边界；不发送 Cookie 或来源，仅向 TMDB 发送其后台凭证。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { GLOSSARY_DEFAULT_SOURCES, GLOSSARY_SOURCES, GLOSSARY_SOURCE_ORIGINS, type GlossarySource } from "../glossary";
import type { TmdbCredentialCheck } from "../settingsTypes";
import type { BackgroundSettings } from "./background_settings";
import { TMDB_API } from "./glossary_tmdb";
import { isRecord } from "./types";

const AGENT = "Bilayer (https://github.com/chinnsenn/bilayer; glossary, Wikidata CC0)";
const INTERVALS: Record<GlossarySource, number> = { wikidata: 1000, tvmaze: 500, anilist: 2000, tmdb: 50 };
export type GlossaryTransport = (source: GlossarySource, url: string, body?: string, signal?: AbortSignal) => Promise<unknown>;
export type GlossaryTransportSettings = Pick<BackgroundSettings, "read"> & Partial<Pick<BackgroundSettings,
  "readTmdbApiKey" | "readTmdbRequestCredential" | "saveTmdbCheck" | "onTmdbApiKeyChanged">>;
type SourceState = {
  queue: Promise<unknown>; nextRequestAt: number; backoffUntil: number; failures: number;
  controllers: Set<AbortController>; pending: Map<string, Promise<unknown>>;
};

export function createGlossaryTransport({ runtime, settings, fetch: fetcher = globalThis.fetch, now = Date.now,
  timeoutMs = 8000, minIntervalMs }: {
  runtime: typeof chrome; settings: GlossaryTransportSettings; now?: () => number;
  fetch?: typeof globalThis.fetch; timeoutMs?: number; minIntervalMs?: number;
}): GlossaryTransport & { retryTmdb(): Promise<void> } {
  const states = {} as Record<GlossarySource, SourceState>;
  const origins = {} as Record<GlossarySource, string[]>;
  for (const source of GLOSSARY_SOURCES) {
    states[source] = { queue: Promise.resolve(), nextRequestAt: 0, backoffUntil: 0, failures: 0,
      controllers: new Set(), pending: new Map() };
    origins[source] = GLOSSARY_SOURCE_ORIGINS[source].map(pattern => new URL(pattern.slice(0, -1)).origin);
  }
  function abort(source: GlossarySource, reason: string): void {
    for (const controller of states[source].controllers) controller.abort(new Error(reason));
  }
  runtime.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.aiGlossaryEnabled && changes.aiGlossaryEnabled.newValue !== true) {
      for (const source of GLOSSARY_SOURCES) abort(source, "glossary_disabled");
    }
    const selected = changes.aiGlossarySources?.newValue;
    if (Array.isArray(selected)) for (const source of GLOSSARY_SOURCES)
      if (!selected.includes(source)) abort(source, "glossary_disabled");
  });
  settings.onTmdbApiKeyChanged?.(() => {
    const state = states.tmdb;
    abort("tmdb", "glossary_disabled");
    state.pending.clear();
    state.backoffUntil = state.nextRequestAt = state.failures = 0;
  });
  runtime.permissions?.onRemoved?.addListener((permissions) => {
    for (const source of GLOSSARY_SOURCES) if (permissions.origins?.some(origin =>
      origin === "<all_urls>" || GLOSSARY_SOURCE_ORIGINS[source].includes(origin))) abort(source, "glossary_permission");
  });
  async function guard(source: GlossarySource): Promise<void> {
    const stored = await settings.read({ aiGlossaryEnabled: false, aiGlossarySources: [...GLOSSARY_DEFAULT_SOURCES] });
    if (stored.aiGlossaryEnabled !== true || !Array.isArray(stored.aiGlossarySources) ||
      !stored.aiGlossarySources.includes(source)) throw new Error("glossary_disabled");
    const allowed = await new Promise<boolean>((resolve, reject) => runtime.permissions.contains(
      { origins: GLOSSARY_SOURCE_ORIGINS[source] }, granted => {
        if (runtime.runtime.lastError) reject(new Error("glossary_permission")); else resolve(granted);
      }));
    if (!allowed) throw new Error("glossary_permission");
  }
  function approved(source: GlossarySource, url: string): boolean {
    try {
      const parsed = new URL(url);
      return !parsed.username && !parsed.password && origins[source].includes(parsed.origin);
    } catch { return false; }
  }
  function request(source: GlossarySource, url: string, body?: string, signal?: AbortSignal, verifyKey = false): Promise<unknown> {
    if (!approved(source, url)) return Promise.reject(new Error("glossary_invalid"));
    const tmdb = source === "tmdb" ? new URL(url) : undefined;
    if (tmdb && (body !== undefined || !tmdb.pathname.startsWith("/3/") || tmdb.hash ||
      [...tmdb.searchParams.keys()].some(parameter => parameter.toLowerCase() === "api_key")))
      return Promise.reject(new Error("glossary_invalid"));
    const state = states[source], key = signal || verifyKey ? undefined : JSON.stringify([url, body]);
    // 无取消信号的同一请求可以共享；有预算的调用各自保留取消所有权。
    const existing = key === undefined ? undefined : state.pending.get(key);
    if (existing) return existing;
    const controller = new AbortController();
    state.controllers.add(controller);
    function reason(): Error {
      const value: unknown = controller.signal.reason;
      return value instanceof Error && value.message.startsWith("glossary_") ? value : new Error("glossary_network");
    }
    function check(): void { if (controller.signal.aborted) throw reason(); }
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(reason()), { once: true });
    });
    const cancel = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    let timedOut = false;
    const queued = state.queue.catch(() => {}).then(async () => {
      check();
      await guard(source);
      check();
      if (now() < state.backoffUntil) throw new Error("glossary_backoff");
      const delay = state.nextRequestAt - now();
      if (delay > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([new Promise<void>(resolve => { timer = setTimeout(resolve, delay); }), cancelled]); }
        finally { clearTimeout(timer); }
      }
      let authorization: string | undefined;
      const credential = tmdb ? await settings.readTmdbRequestCredential?.() : undefined;
      if (tmdb) {
        const token = credential?.key;
        if (!token) throw new Error("glossary_disabled");
        if (/^[0-9a-f]{32}$/i.test(token)) tmdb.searchParams.set("api_key", token);
        else authorization = `Bearer ${token}`;
      }
      await guard(source);
      check();
      if (now() < state.backoffUntil) throw new Error("glossary_backoff");
      const timer = setTimeout(() => {
        if (controller.signal.aborted) return;
        timedOut = true;
        controller.abort(new Error("glossary_timeout"));
      }, timeoutMs);
      state.nextRequestAt = now() + (minIntervalMs ?? INTERVALS[source]);
      let serverRetryAt: number | undefined;
      let outcome: TmdbCredentialCheck["outcome"] = "valid";
      let failure: Error | undefined;
      let data: unknown;
      try {
        // TVmaze 的编号查找由服务端跳转到同域 /shows；其它端点禁止跳转。
        const lookup = source === "tvmaze" && new URL(url).pathname === "/lookup/shows";
        const response = await Promise.race([fetcher(tmdb?.href ?? url, { credentials: "omit", referrerPolicy: "no-referrer", redirect: lookup ? "follow" : "error",
          ...(body !== undefined ? { method: "POST", body } : {}),
          headers: { Accept: "application/json", ...(source === "wikidata" ? { "Api-User-Agent": AGENT } : {}),
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(authorization ? { Authorization: authorization } : {}) }, signal: controller.signal }), cancelled]);
        if ((tmdb && response.redirected) || (response.url && !approved(source, response.url))) throw new Error("glossary_response");
        // TVmaze 为未收录的外部编号返回 404，这是有效的查无结果而非网络失败。
        if (lookup && response.status === 404) {
          await guard(source);
          check();
          state.failures = 0;
          return null;
        }
        const retryAfter = response.headers.get("Retry-After")?.trim();
        const retryAt = retryAfter && /^\d+$/.test(retryAfter) ? now() + Number(retryAfter) * 1000
          : retryAfter && /^[A-Za-z]{3}/.test(retryAfter) ? Date.parse(retryAfter) : NaN;
        if (Number.isFinite(retryAt)) serverRetryAt = retryAt;
        if (tmdb && (response.status === 401 || response.status === 403)) throw new Error("glossary_invalid_key");
        if (!response.ok) throw new Error(response.status === 429 ? "glossary_backoff" : "glossary_network");
        data = await Promise.race([response.json(), cancelled]);
        if (!isRecord(data) && !Array.isArray(data)) throw new Error("glossary_response");
        if (verifyKey && (!isRecord(data) || data.success !== true)) throw new Error("glossary_response");
        if (isRecord(data) && Array.isArray(data.errors) && data.errors.some(error => isRecord(error) && error.status === 429))
          throw new Error("glossary_backoff");
        if (isRecord(data) && (data.error || (Array.isArray(data.errors) && data.errors.length))) throw new Error("glossary_response");
        // 关闭或撤权期间到达的响应不能写成有效自动数据。
        await guard(source);
        check();
        state.failures = 0;
      } catch (error) {
        if (controller.signal.aborted && !timedOut) throw reason();
        await guard(source);
        if (controller.signal.aborted && !timedOut) throw reason();
        const code = error instanceof Error ? error.message : "";
        if (tmdb && code === "glossary_invalid_key") {
          outcome = "invalid_key";
          failure = new Error(code);
        } else {
          outcome = code === "glossary_backoff" ? "rate_limit" : "network";
          state.failures = Math.min(5, state.failures + 1);
          state.backoffUntil = Math.max(state.backoffUntil, serverRetryAt ?? 0, now() + Math.min(60000, 2000 * 2 ** (state.failures - 1)));
          failure = timedOut ? reason() : new Error(code === "glossary_response" || code === "glossary_backoff" ? code : "glossary_network");
        }
      } finally { clearTimeout(timer); }
      if (credential && (verifyKey || credential.lastCheck?.outcome !== outcome)) {
        const saved = settings.saveTmdbCheck?.(credential.revision, { outcome, at: now() }, verifyKey);
        if (verifyKey) await saved;
        else await saved?.catch(() => {});
      }
      if (!timedOut) check();
      if (verifyKey) return;
      if (failure) throw failure;
      return data;
    });
    state.queue = queued;
    const operation = Promise.race([queued, cancelled.catch(error => {
      if (tmdb && timedOut) return queued;
      throw error;
    })]);
    if (key !== undefined) state.pending.set(key, operation);
    void operation.finally(() => {
      state.controllers.delete(controller);
      signal?.removeEventListener("abort", cancel);
      if (key !== undefined && state.pending.get(key) === operation) state.pending.delete(key);
    }).catch(() => {});
    return operation;
  }
  return Object.assign(request, { async retryTmdb() { await request("tmdb", `${TMDB_API}/authentication`, undefined, undefined, true); } });
}
