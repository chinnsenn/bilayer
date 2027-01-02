/**
 * [INPUT]: Provider transport, protocol adapters, settings and the subtitle line contract.
 * [OUTPUT]: Provider connection probes, model catalogs, readiness and HTTP error classification.
 * [POS]: Authorizes provider settings operations and shares the request transport with background callers.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { errorTrace, modelText, rawTrace, responseShape } from "./failure_trace";
import { isTranslationCacheIdentity, type TranslationCacheIdentity } from "../runtimeTypes";
import { translator, t } from "../i18n";
import { DEFAULT_SETTINGS } from "../settingsDefaults";
import { LineAccumulator, LINE_PROMPT_CONTRACT } from "./translation_line_contract";
import { createResponseExtractor, type ResponseExtractStep } from "./translation_response_normalizer";
import { buildProviderRequestBody, extractCompletionText, requestsStream, shouldFallbackToNonStreaming } from "./provider_protocol_adapter";
import { readStreamEvents } from "./provider_sse";
import { type Provider, type BackgroundSettings } from "./background_settings";
import type { Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";
import { createProviderHeadersTransport, providerSnapshot, ProviderTransportError, type ProviderSnapshot, type ProviderRequestOptions, type ProviderTransport } from "./provider_headers_transport";
import type { ApiKind } from "../settingsTypes";
import { normalizeProviderProtocol } from "../providerHeaders";
import { LOCAL_ENDPOINT, providerCostInfo, type ProviderCostInfo } from "../providerPresets";
import { hasUrlCredentials } from "../urlSafety";
import { defaultEndpoint, endpointMatchesApiKind } from "../providerProtocol";
import { modelsUrl } from "./provider_protocol_adapter";
import { providerConfigFingerprint, type ProviderHealthEntry } from "../providerHealth";
import { classifyHealthFailure, createProviderHealthStore, type ProviderHealthStore } from "./provider_health_store";
export function parseRetryAfterMs(value: string | null, now = Date.now()): number {
  if (value === null || value.trim() === "") return 30000;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(120000, seconds * 1000);
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at <= now) return 30000;
  return Math.min(120000, at - now);
}
export function classifyProviderError(status: number, content: string): string {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "quota";
  if (status === 429) {
    try {
      const body: unknown = JSON.parse(content);
      if (isRecord(body) && isRecord(body.error) && (body.error.code === "insufficient_quota" || body.error.type === "insufficient_quota")) return "quota";
    } catch { /* HTTP 错误正文可能不是 JSON。 */ }
    return "rate_limit";
  }
  if (status === 400 || status === 404 || status === 422) {
    try {
      const body: unknown = JSON.parse(content);
      if (isRecord(body) && isRecord(body.error) && body.error.code === "model_not_found") return "model_not_found";
    } catch { /* HTTP 错误正文可能不是 JSON。 */ }
    return "configuration";
  }
  return "unavailable";
}
interface ProviderContext { isAllowedTestSender(sender: Sender): boolean }
export interface ProviderService {
  testProviderConnection(target: unknown, sender: Sender): Promise<JsonObject>;
  listProviderModels(message: JsonObject, sender: Sender): Promise<JsonObject>;
  aiReadinessSnapshot(): Promise<{ configured: boolean; cacheIdentity: TranslationCacheIdentity | null; providerName: string | null; billing: ProviderCostInfo; notice: string | null; tracksNotice: string; noSubtitlesNotice: string; unreadNotice: string; health: ProviderHealthEntry | null; healthBootId: string; healthRevision: number }>;
  configurationFailure(provider: Provider | null, stored: JsonObject, annotation?: boolean): string | null;
  hasPermission(endpoint: string): Promise<boolean>;
  fetchCompletion(endpoint: string, options: ProviderRequestOptions & { snapshot: ProviderSnapshot; body: string }): Promise<{ response: Response; content: string }>;
  initializeTransport(): Promise<void>;
  classifyProviderError(status: number, content: string): string;
  isValidEndpoint(raw: unknown, apiKind?: ApiKind): raw is string;
  endpoint: string;
  /** provider HTTP 的唯一传输实例：块执行器复用同一份队列、DNR 规则池与初始化屏障。 */
  transport: ProviderTransport;
  health: ProviderHealthStore;
}
export function createProviderService({ runtime, settings, context, health = createProviderHealthStore() }: {
  runtime: typeof chrome; settings: BackgroundSettings; context: ProviderContext; health?: ProviderHealthStore;
}): ProviderService {
  const { pickProvider } = settings;
  const OPENAI_ENDPOINT = defaultEndpoint("chat_completions");
  const MAX_RESPONSE_BYTES = 80000;
  const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
  const MODEL_PATTERN = /^[^\s\x00-\x1f]{1,120}$/;
  const PROVIDER_PATTERN = /^[\w-]{1,48}$/;
  const transport = createProviderHeadersTransport({ runtime });
  const transportFailure = (error: unknown) => error instanceof ProviderTransportError ? error.code : "unavailable";
  async function resolveTarget(target: unknown): Promise<Provider | null> {
    if (!isRecord(target)) return null;
    if (target.kind === "draft" && isRecord(target.provider)) return {
      ...structuredClone(target.provider), ...normalizeProviderProtocol(target.provider), id: "draft",
    };
    if (target.kind !== "saved" || typeof target.providerId !== "string" || !PROVIDER_PATTERN.test(target.providerId)) return null;
    const stored = await settings.read({ providers: [] });
    const provider = pickProvider(stored.providers, target.providerId);
    return provider ? structuredClone(provider) : null;
  }
  /** 探测用的合成 cue：用与真实首块同量级的 4 条，终点只要求「能解出一行被接受的译文」。 */
  const PROBE_ITEMS = [
    { id: "c1", text: "Hello." },
    { id: "c2", text: "Hold steady." },
    { id: "c3", text: "We should leave." },
    { id: "c4", text: "No one noticed." },
  ];
  const PROBE_LANGUAGES = { sourceLanguage: "en", targetLanguage: "zh-Hans" };

  const PROBE_IDS: ReadonlyArray<string> = PROBE_ITEMS.map(({ id }) => id);
  const PROBE_MIN_ACCEPTED = 3;
  const FOREIGN_PROBE_ID_PATTERN = /(?:^|[\s\p{P}])(c[1-4])(?:$|[\s\p{P}])/gu;

  function hasForeignProbeId(ownId: string, text: string): boolean {
    FOREIGN_PROBE_ID_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FOREIGN_PROBE_ID_PATTERN.exec(text)) !== null) {
      if (match[1] !== ownId) return true;
    }
    return false;
  }

  function consumeProbeStep(step: ResponseExtractStep, accumulator: LineAccumulator): { acceptedAny: boolean; mergedCount: number; duplicateCount: number } {
    let acceptedAny = false;
    let mergedCount = 0;
    let duplicateCount = 0;
    for (const event of step.events) {
      if (event.kind === "wire") {
        if (accumulator.accept(event.wire).kind === "accepted") acceptedAny = true;
      } else if (event.kind === "merged_line") {
        mergedCount++;
      } else if (event.kind === "duplicate_sentinel") {
        duplicateCount++;
      }
    }
    return { acceptedAny, mergedCount, duplicateCount };
  }

  type ProbeResult =
    | { accepted: true; text: string; acceptedAt: number }
    | { accepted: false; reason: "merged_output" | "incomplete_output" | "format_mismatch"; text: string; acceptedAt: 0 };

  function finalizeProbe(received: string, accumulator: LineAccumulator, mergedCount: number): ProbeResult {
    const { accepted } = accumulator.getState();
    if (mergedCount > 0 || accepted.some((entry) => hasForeignProbeId(entry.id, entry.text))) {
      return { accepted: false, reason: "merged_output", text: received, acceptedAt: 0 };
    }
    if (accepted.length >= PROBE_MIN_ACCEPTED) {
      return { accepted: true, text: received, acceptedAt: Date.now() };
    }
    if (accepted.length > 0) {
      return { accepted: false, reason: "incomplete_output", text: received, acceptedAt: 0 };
    }
    return { accepted: false, reason: "format_mismatch", text: received, acceptedAt: 0 };
  }

  /**
   * 与块执行器同一条解析链：provider_sse → provider_protocol_adapter → 流式哨兵状态机。
   * 完整消费 4 条探测句后严格校验：零 merged_line、零混入他 id、至少接受 3/4 条。
   */
  async function probeAccepted(content: string, apiKind: ApiKind, stream: boolean, contentType: string, signal: AbortSignal): Promise<ProbeResult> {
    const accumulator = new LineAccumulator({ expectedIds: PROBE_IDS, items: PROBE_ITEMS, ...PROBE_LANGUAGES });
    const extractor = createResponseExtractor(PROBE_IDS);
    let received = "";
    let mergedCount = 0;
    if (!stream) {
      const completion = extractCompletionText(apiKind, content);
      if (!completion.ok) return { accepted: false, reason: "format_mismatch", text: "", acceptedAt: 0 };
      received = completion.text;
      mergedCount += consumeProbeStep(extractor.push(completion.text), accumulator).mergedCount;
      mergedCount += consumeProbeStep(extractor.finish(), accumulator).mergedCount;
      return finalizeProbe(received, accumulator, mergedCount);
    }
    if (!/^text\/event-stream(?:;|$)/i.test(contentType)) return { accepted: false, reason: "format_mismatch", text: "", acceptedAt: 0 };
    const body = new Response(content).body;
    if (!body) return { accepted: false, reason: "format_mismatch", text: "", acceptedAt: 0 };
    let finished = false;
    for await (const event of readStreamEvents(body, apiKind, signal)) {
      if (event.kind === "delta") {
        received += event.text;
        mergedCount += consumeProbeStep(extractor.push(event.text), accumulator).mergedCount;
      }
      if (event.kind === "failed") return { accepted: false, reason: "format_mismatch", text: received, acceptedAt: 0 };
      if (event.kind === "completed") {
        finished = true;
        mergedCount += consumeProbeStep(extractor.finish(), accumulator).mergedCount;
        break;
      }
    }
    if (!finished) mergedCount += consumeProbeStep(extractor.finish(), accumulator).mergedCount;
    return finalizeProbe(received, accumulator, mergedCount);
  }

  async function resolveHealthOwner(target: unknown, provider: Provider): Promise<{ providerId: string; fingerprint: string } | null> {
    const fingerprint = providerConfigFingerprint(provider);
    if (isRecord(target) && target.kind === "saved") {
      return { providerId: provider.id, fingerprint };
    }
    if (isRecord(target) && target.kind === "draft") {
      try {
        const stored = await settings.read({ providers: [], aiProviderId: "" });
        if (!Array.isArray(stored.providers)) return null;
        const activeId = typeof stored.aiProviderId === "string" ? stored.aiProviderId : "";
        let matchedId: string | null = null;
        for (const item of stored.providers) {
          if (!isRecord(item) || typeof item.id !== "string" || !PROVIDER_PATTERN.test(item.id)) continue;
          const candidate = pickProvider(stored.providers, item.id);
          if (!candidate || providerConfigFingerprint(candidate) !== fingerprint) continue;
          if (candidate.id === activeId) return { providerId: candidate.id, fingerprint };
          if (matchedId === null) matchedId = candidate.id;
        }
        return matchedId ? { providerId: matchedId, fingerprint } : null;
      } catch { return null; }
    }
    return null;
  }

  async function testProviderConnection(target: unknown, sender: Sender): Promise<JsonObject> {
    if (!context.isAllowedTestSender(sender)) return { ok: false, errorCode: "configuration", requestCount: 0 };
    let provider: Provider | null;
    let snapshot: ProviderSnapshot;
    try {
      provider = await resolveTarget(target);
      if (!provider) return { ok: false, errorCode: "configuration", requestCount: 0 };
      const configError = configurationFailure(provider, {}, true);
      if (configError) {
        const owner = await resolveHealthOwner(target, provider);
        const healthFailure = classifyHealthFailure(configError);
        if (owner && healthFailure) health.recordFailure(owner.providerId, owner.fingerprint, healthFailure);
        return { ok: false, errorCode: "configuration", requestCount: 0 };
      }
      snapshot = providerSnapshot(provider);
    } catch { return { ok: false, errorCode: "configuration", requestCount: 0 }; }
    const healthOwner = await resolveHealthOwner(target, provider);
    const apiKind = provider.apiKind ?? "chat_completions";
    const endpoint = String(provider.endpoint || defaultEndpoint(provider.apiKind));
    if (!(await hasPermission(endpoint))) {
      if (healthOwner) health.recordFailure(healthOwner.providerId, healthOwner.fingerprint, { classification: "user_action", reason: "permission_denied" });
      return { ok: false, errorCode: "permission_denied", requestCount: 0 };
    }
    const streamMode = provider.streamMode ?? "auto";
    const userPayload = { ...PROBE_LANGUAGES, contextBefore: [], items: PROBE_ITEMS };
    const systemInstruction = `${LINE_PROMPT_CONTRACT}\n源语言：${PROBE_LANGUAGES.sourceLanguage}\n目标语言：${PROBE_LANGUAGES.targetLanguage}`;
    let stream = requestsStream(streamMode), fallback = false, requestCount = 0;
    while (true) {
      const body = buildProviderRequestBody({ apiKind, model: String(provider.model), systemInstruction, userPayload, stream,
        parameters: provider.modelParameters });
      // 延迟从真正派发算到首行被接受；流式分片到达即计时，回退或重试重置本轮的计时。
      let dispatchedAt = 0, firstLineAt = 0;
      let liveAccumulator = new LineAccumulator({ expectedIds: PROBE_IDS, items: PROBE_ITEMS, ...PROBE_LANGUAGES });
      let liveExtractor = createResponseExtractor(PROBE_IDS);
      try {
        const { response, content } = await fetchCompletion(endpoint, {
          snapshot,
          body,
          signal: new AbortController().signal,
          retry: true,
          onTextChunk: stream ? (text) => {
            if (firstLineAt) return;
            if (consumeProbeStep(liveExtractor.push(text), liveAccumulator).acceptedAny) firstLineAt = Date.now();
          } : undefined,
          onDispatch: () => {
            requestCount++; dispatchedAt = Date.now(); firstLineAt = 0;
            liveAccumulator = new LineAccumulator({ expectedIds: PROBE_IDS, items: PROBE_ITEMS, ...PROBE_LANGUAGES });
            liveExtractor = createResponseExtractor(PROBE_IDS);
          },
        });
        if (!response.ok) {
          if (!fallback && shouldFallbackToNonStreaming({ streamMode, status: response.status, body: content, receivedDelta: false })) {
            fallback = true; stream = false; continue;
          }
          const errorCode = classifyProviderError(response.status, content);
          const retryAt = errorCode === "rate_limit" ? Date.now() + parseRetryAfterMs(response.headers.get("Retry-After")) : null;
          const healthFailure = classifyHealthFailure(errorCode, retryAt);
          if (healthOwner && healthFailure) health.recordFailure(healthOwner.providerId, healthOwner.fingerprint, healthFailure);
          return { ok: false, errorCode, requestCount, status: response.status, ...rawTrace(content), ...responseShape(content, response.headers.get("Content-Type") ?? "", stream, fallback) };
        }
        if (new TextEncoder().encode(content).byteLength > MAX_RESPONSE_BYTES) return { ok: false, errorCode: "invalid_response", requestCount, status: response.status, ...responseShape(content, response.headers.get("Content-Type") ?? "", stream, fallback) };
        const probe = await probeAccepted(content, apiKind, stream, response.headers.get("Content-Type") ?? "",
          new AbortController().signal);
        if (!probe.accepted) return { ok: false, errorCode: "invalid_response", reason: probe.reason, requestCount, status: response.status, ...rawTrace(content), ...responseShape(content, response.headers.get("Content-Type") ?? "", stream, fallback), ...modelText(probe.text) };
        if (healthOwner) health.recordSuccess(healthOwner.providerId, healthOwner.fingerprint);
        const firstLineMs = (firstLineAt || probe.acceptedAt) - dispatchedAt;
        return { ok: true, requestCount, latencyMs: firstLineMs, firstLineMs };
      } catch (error) { return { ok: false, errorCode: transportFailure(error), requestCount, ...rawTrace(errorTrace(error)) }; }
    }
  }
  async function listProviderModels(message: JsonObject, sender: Sender): Promise<JsonObject> {
    if (!context.isAllowedTestSender(sender)) return { ok: false, errorCode: "configuration", requestCount: 0 };
    let provider: Provider | null;
    let snapshot: ProviderSnapshot;
    try {
      provider = await resolveTarget(message.target);
      if (!provider || !providerIsConfigured(provider) || typeof provider.endpoint !== "string" || provider.endpoint && !isValidEndpoint(provider.endpoint, provider.apiKind)) {
        return { ok: false, errorCode: "configuration", requestCount: 0 };
      }
      snapshot = providerSnapshot(provider);
    } catch { return { ok: false, errorCode: "configuration", requestCount: 0 }; }
    const endpoint = String(provider.endpoint || defaultEndpoint(provider.apiKind));
    if (!(await hasPermission(endpoint))) return { ok: false, errorCode: "permission_denied", requestCount: 0 };
    const modelEndpoint = modelsUrl(endpoint, provider.apiKind);
    const controller = new AbortController();
    let requestCount = 0;
    try {
      const { response, content: body } = await transport.requestText(modelEndpoint, "GET", snapshot, {
        signal: controller.signal, maxResponseBytes: MAX_CATALOG_BYTES, onDispatch: () => { requestCount++; },
      });
      const contentType = response.headers.get("content-type") ?? "";
      if (!response.ok) return { ok: false, errorCode: classifyProviderError(response.status, body), requestCount, status: response.status, ...rawTrace(body), ...responseShape(body, contentType, false, false) };
      let data: unknown;
      try { data = JSON.parse(body); } catch { /* Report malformed catalogs as invalid responses. */ }
      const ollamaEmpty = endpoint === LOCAL_ENDPOINT && isRecord(data) && data.data === null;
      if (!isRecord(data) || (!Array.isArray(data.data) && !ollamaEmpty)) {
        return { ok: false, errorCode: "invalid_response", requestCount, status: response.status, ...rawTrace(body), ...responseShape(body, contentType, false, false) };
      }
      const entries: unknown[] = Array.isArray(data.data) ? data.data : [];
      const ids = entries.map((item) => isRecord(item) ? item.id : undefined)
        .filter((id): id is string => typeof id === "string" && MODEL_PATTERN.test(id));
      const partial = ids.length < entries.length
        || data.has_more === true || Boolean(data.next || data.next_page || data.next_cursor || data.next_page_token)
        || /;\s*rel\s*=\s*(?:"next"|next)(?=\s*[,;]|\s*$)/i.test(response.headers.get("link") ?? "");
      return { ok: true, models: [...new Set(ids)].sort(), partial, requestCount };
    } catch (error) { return { ok: false, errorCode: transportFailure(error), requestCount, ...rawTrace(errorTrace(error)) }; }
  }
  function isValidEndpoint(raw: unknown, apiKind: ApiKind = "chat_completions"): raw is string {
    if (typeof raw !== "string" || raw.length > 2048) return false;
    try {
      const url = new URL(raw);
      const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      return (url.protocol === "https:" || url.protocol === "http:" && loopback) && !hasUrlCredentials(url) && !url.search && !url.hash &&
        endpointMatchesApiKind(raw, apiKind) && url.href === raw;
    } catch { return false; }
  }
  function providerIsConfigured(provider: Provider | null): boolean {
    if (!provider) return false;
    return typeof provider.credential === "string" && Boolean(provider.credential.trim()) ||
      provider.endpoint === LOCAL_ENDPOINT;
  }
  async function aiReadinessSnapshot() {
    const stored = await settings.read({ providers: [], aiProviderId: DEFAULT_SETTINGS.aiProviderId, uiLanguage: "auto" });
    const provider = pickProvider(stored.providers, stored.aiProviderId);
    let cacheIdentity: TranslationCacheIdentity | null = null;
    let configured = providerIsConfigured(provider) && !configurationFailure(provider, {}, true);
    if (provider) {
      try {
        const snapshot = providerSnapshot(provider);
        const identity = { providerId: provider.id, model: provider.model, modelParametersKey: snapshot.modelParametersKey };
        if (isTranslationCacheIdentity(identity)) cacheIdentity = identity;
      } catch { configured = false; }
    }
    const healthSnapshot = health.snapshot();
    const healthEntry = provider ? health.entryOf(provider.id, providerConfigFingerprint(provider)) : null;
    await translator.initialize(runtime, { preference: stored.uiLanguage });
    await translator.changeLanguage(stored.uiLanguage);
    return { configured, cacheIdentity, providerName: typeof provider?.name === "string" && provider.name.trim() ? provider.name.trim() : null,
      billing: providerCostInfo(provider), notice: configured ? null : t("noticeProviderMissing", { defaultValue: "" }) || null,
      tracksNotice: t("noticeSubtitleTracksMissing", { defaultValue: "" }), noSubtitlesNotice: t("noticeNoSubtitles", { defaultValue: "" }), unreadNotice: t("noticeSubtitleTracksUnread", { defaultValue: "" }),
      health: healthEntry, healthBootId: healthSnapshot.bootId, healthRevision: healthSnapshot.revision };
  }
  function configurationFailure(provider: Provider | null, stored: JsonObject, annotation = false): string | null {
    if (!provider) return "provider_missing";
    if (!providerIsConfigured(provider)) return "credential_missing";
    if (typeof provider.model !== "string" || !MODEL_PATTERN.test(provider.model)) return "model_invalid";
    if (typeof provider.endpoint !== "string" || provider.endpoint && !isValidEndpoint(provider.endpoint, provider.apiKind)) return "endpoint_invalid";
    try { providerSnapshot(provider); } catch { return "provider_configuration_invalid"; }
    if (!annotation && (typeof stored.aiStyleGuide !== "string" || new TextEncoder().encode(stored.aiStyleGuide).length > 2000)) return "style_invalid";
    return null;
  }
  async function hasPermission(endpoint: string): Promise<boolean> {
    if (endpoint === OPENAI_ENDPOINT) return true;
    try {
      const url = new URL(endpoint);
      const allowed = await runtime.permissions?.contains?.({ origins: [`${url.protocol}//${url.hostname}/*`] });
      return allowed === true;
    } catch {
      return false;
    }
  }
  function fetchCompletion(endpoint: string, options: ProviderRequestOptions & { snapshot: ProviderSnapshot; body: string }) {
    return transport.requestText(endpoint, "POST", options.snapshot, options);
  }
  return { testProviderConnection, listProviderModels, aiReadinessSnapshot, configurationFailure,
    hasPermission, fetchCompletion, classifyProviderError, isValidEndpoint, endpoint: OPENAI_ENDPOINT,
    transport, initializeTransport: transport.initialize, health };
}
export async function fetchSubtitle(url: unknown): Promise<JsonObject> {
  const normalized = String(url ?? "").trim().replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const response = await fetch(normalized, { credentials: "omit", cache: "force-cache", redirect: "error" });
  const text = await response.text();
  return { ok: response.ok, status: response.status, url: response.url, contentType: response.headers.get("content-type") ?? "", text };
}
