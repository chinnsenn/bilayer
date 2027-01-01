/**
 * [INPUT]: Provider headers, browser transport APIs and translation lane limits.
 * [OUTPUT]: Authorized provider requests with bounded catalog reads and optional streaming callbacks.
 * [POS]: Shares the provider dispatch queues and applies browser-specific header rules.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { TRANSLATION_MAX_IN_FLIGHT } from "../translationBlockLimits";
import { normalizeProviderHeaders, normalizeModelParameters, modelParametersKey, buildProviderHeaders, type UserAgentTransport } from "../providerHeaders";
import type { ProviderHeader, NormalizedModelParameters } from "../settingsTypes";

export class ProviderTransportError extends Error {
  constructor(public readonly code: "configuration" | "headers_unsupported" | "permission_denied" | "context_changed" | "invalid_response") { super(code); }
}
export interface ProviderSnapshot {
  readonly headers: readonly ProviderHeader[];
  readonly credential: string;
  readonly parameters: Readonly<NormalizedModelParameters>;
  readonly modelParametersKey: string;
}
/** 执行器要能分辨“还卡在排队/initialize”与“已进入 beforeDispatch”。 */
export type ProviderTransportStage = "transport_queue";
export interface ProviderRequestOptions {
  body?: string;
  signal: AbortSignal;
  /** 翻译块使用独立并发通道；探测、模型发现与注音仍走单槽共享通道。 */
  lane?: "shared" | "translation";
  onStage?: (stage: ProviderTransportStage) => void;
  beforeDispatch?: () => Promise<void>;
  onDispatch?: () => void;
  /** 正文分片回调：只用于探测首行到达时间，不改变累积结果或重试语义。 */
  onTextChunk?: (text: string) => void;
  maxResponseBytes?: number;
  onRetry?: () => Promise<void>;
  retry?: boolean;
}
export interface ProviderTransport {
  initialize(): Promise<void>;
  request(url: string, method: "GET" | "POST", snapshot: ProviderSnapshot, options: ProviderRequestOptions): Promise<Response>;
  requestText(url: string, method: "GET" | "POST", snapshot: ProviderSnapshot, options: ProviderRequestOptions): Promise<{ response: Response; content: string }>;
}
export function providerSnapshot(provider: { headers?: unknown; credential?: unknown; modelParameters?: unknown }): ProviderSnapshot {
  const headers = normalizeProviderHeaders(provider.headers);
  const parameters = normalizeModelParameters(provider.modelParameters);
  if (!headers.ok || !parameters.ok || typeof provider.credential !== "string") throw new ProviderTransportError("configuration");
  return Object.freeze({ headers: Object.freeze(headers.headers.map((header) => Object.freeze(header))), credential: provider.credential,
    parameters: Object.freeze(parameters.requestParameters), modelParametersKey: modelParametersKey(parameters.requestParameters) });
}
export const UA_RULE_IDS = Object.freeze({ first: 740000, last: 740999 });
interface LaneWaiter { signal: AbortSignal; resolve(release: (() => void) | null): void; detach(): void }
/** 同端点通道：共享通道 1 槽，翻译通道按 TRANSLATION_MAX_IN_FLIGHT 槽；排队同样服从调用方 abort。 */
function createLaneGate() {
  const lanes = new Map<string, { active: number; waiters: LaneWaiter[] }>();
  function drain(key: string, limit: number): void {
    const lane = lanes.get(key);
    if (!lane) return;
    for (let i = 0; i < lane.waiters.length;) {
      const waiter = lane.waiters[i]!;
      if (!waiter.signal.aborted) { i++; continue; }
      lane.waiters.splice(i, 1);
      waiter.detach();
      waiter.resolve(null);
    }
    while (lane.active < limit) {
      const waiter = lane.waiters.shift();
      if (!waiter) break;
      waiter.detach();
      lane.active++;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        lane.active--;
        drain(key, limit);
      });
    }
    if (!lane.active && !lane.waiters.length) lanes.delete(key);
  }
  return function acquire(key: string, limit: number, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    const lane = lanes.get(key) ?? { active: 0, waiters: [] };
    lanes.set(key, lane);
    return new Promise((resolve, reject) => {
      const abort = () => drain(key, limit);
      const detach = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      lane.waiters.push({ signal, detach, resolve: (release) => release ? resolve(release) : reject(signal.reason) });
      drain(key, limit);
    });
  };
}
async function readBody(response: Response, { onTextChunk, maxResponseBytes }: ProviderRequestOptions): Promise<string> {
  if ((!onTextChunk && maxResponseBytes === undefined) || !response.body) {
    const content = await response.text();
    if (maxResponseBytes !== undefined && new TextEncoder().encode(content).length > maxResponseBytes) {
      throw new ProviderTransportError("invalid_response");
    }
    return content;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let content = "";
  let receivedBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      receivedBytes += value.byteLength;
      if (maxResponseBytes !== undefined && receivedBytes > maxResponseBytes) {
        void reader.cancel().catch(() => undefined);
        throw new ProviderTransportError("invalid_response");
      }
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      content += chunk;
      onTextChunk?.(chunk);
    }
    content += decoder.decode();
    return content;
  } finally {
    try { reader.releaseLock(); } catch { /* abort 时读取仍未结算，锁随流关闭释放 */ }
  }
}

export function createProviderHeadersTransport({ runtime, fetcher = fetch, userAgentTransport }: {
  runtime: typeof chrome; fetcher?: typeof fetch; userAgentTransport?: UserAgentTransport;
}): ProviderTransport {
  const scheme = runtime.runtime.getURL("").split(":")[0];
  const mode = userAgentTransport ?? (scheme === "moz-extension" ? "fetch" : scheme === "chrome-extension" ? "dnr" : "unsupported");
  const acquireLane = createLaneGate();
  const held = new Set<number>();
  let barrier: Promise<void> | null = null;
  let poisoned = false;
  const dnr = runtime.declarativeNetRequest;
  async function initialize() {
    if (mode !== "dnr" || !dnr) return;
    if (!barrier) barrier = (async () => {
      try {
        const rules = await dnr.getSessionRules();
        const removeRuleIds = rules.filter(({ id }) => id >= UA_RULE_IDS.first && id <= UA_RULE_IDS.last).map(({ id }) => id);
        if (removeRuleIds.length) await dnr.updateSessionRules({ removeRuleIds });
      } catch { throw new ProviderTransportError("headers_unsupported"); }
    })().catch((error: unknown) => { barrier = null; throw error; });
    await barrier;
  }
  async function request(url: string, method: "GET" | "POST", snapshot: ProviderSnapshot, options: ProviderRequestOptions) {
    const built = buildProviderHeaders(snapshot.headers, { method, credential: snapshot.credential, userAgentTransport: mode });
    if (!built.ok) throw new ProviderTransportError(built.reason);
    // 排队与 initialize 都可能不 settle：先让执行器知道块停在派发前阶段。
    options.onStage?.("transport_queue");
    const translation = options.lane === "translation";
    const releaseSlot = await acquireLane(`${translation ? "translation" : "shared"}:${url}`,
      translation ? TRANSLATION_MAX_IN_FLIGHT : 1, options.signal);
    let ruleId: number | null = null;
    try {
      await initialize();
      if (poisoned) throw new ProviderTransportError("headers_unsupported");
      options.signal.throwIfAborted();
      if (built.userAgent !== null) {
        if (!dnr) throw new ProviderTransportError("headers_unsupported");
        let permission = false;
        const endpoint = new URL(url);
        try {
          permission = await runtime.permissions.contains({ permissions: ["declarativeNetRequestWithHostAccess"], origins: [`${endpoint.protocol}//${endpoint.hostname}/*`] });
        } catch { throw new ProviderTransportError("permission_denied"); }
        if (!permission) throw new ProviderTransportError("permission_denied");
        const regex = `^${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
        try {
          const supported = await dnr.isRegexSupported({ regex, isCaseSensitive: true });
          if (!supported.isSupported) throw new ProviderTransportError("headers_unsupported");
          for (let id = UA_RULE_IDS.first; id <= UA_RULE_IDS.last; id++) if (!held.has(id)) { ruleId = id; held.add(id); break; }
          if (ruleId === null) throw new ProviderTransportError("headers_unsupported");
          await dnr.updateSessionRules({ removeRuleIds: [ruleId], addRules: [{ id: ruleId, priority: 1,
            action: { type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
              requestHeaders: [{ header: "user-agent", operation: "set" as chrome.declarativeNetRequest.HeaderOperation, value: built.userAgent }] },
            condition: { regexFilter: regex, isUrlFilterCaseSensitive: true, requestMethods: [method.toLowerCase() as chrome.declarativeNetRequest.RequestMethod],
              resourceTypes: ["xmlhttprequest" as chrome.declarativeNetRequest.ResourceType],
              initiatorDomains: [new URL(runtime.runtime.getURL("/")).hostname], tabIds: [-1] } }] });
        } catch { throw new ProviderTransportError("headers_unsupported"); }
      }
      await options.beforeDispatch?.();
      options.signal.throwIfAborted();
      options.onDispatch?.();
      return await fetcher(url, { method, headers: built.headers, body: options.body, signal: options.signal, credentials: "omit", redirect: "error" });
    } finally {
      try {
        if (ruleId !== null) {
          try { await dnr.updateSessionRules({ removeRuleIds: [ruleId] }); }
          catch { poisoned = true; throw new ProviderTransportError("headers_unsupported"); }
          finally { held.delete(ruleId); }
        }
      } finally { releaseSlot(); }
    }
  }
  async function requestText(url: string, method: "GET" | "POST", snapshot: ProviderSnapshot, options: ProviderRequestOptions) {
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const cancel = () => controller.abort(options.signal.reason);
      if (options.signal.aborted) cancel();
      else options.signal.addEventListener("abort", cancel, { once: true });
      let firstByte: ReturnType<typeof setTimeout> | undefined;
      let total: ReturnType<typeof setTimeout> | undefined;
      let rejectAbort!: (reason: unknown) => void;
      const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
      const rejectCancelled = () => rejectAbort(controller.signal.reason);
      controller.signal.addEventListener("abort", rejectCancelled, { once: true });
      try {
        controller.signal.throwIfAborted();
        const response = await Promise.race([request(url, method, snapshot, {
          ...options, signal: controller.signal, onDispatch: () => {
            firstByte = setTimeout(() => controller.abort(new Error("timeout")), 15000);
            total = setTimeout(() => controller.abort(new Error("timeout")), 60000);
            options.onDispatch?.();
          },
        }), aborted]);
        clearTimeout(firstByte);
        const content = await Promise.race([readBody(response, options), aborted]);
        if (response.status < 500 || response.status > 599 || attempt > 0 || options.retry === false) return { response, content };
      } catch (error) {
        if (options.signal.aborted || error instanceof ProviderTransportError || attempt > 0 || options.retry === false) throw error;
      } finally {
        clearTimeout(firstByte);
        clearTimeout(total);
        options.signal.removeEventListener("abort", cancel);
        controller.signal.removeEventListener("abort", rejectCancelled);
      }
      await options.onRetry?.();
    }
  }
  return { initialize, request, requestText };
}
