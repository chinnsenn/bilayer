import { parseRetryAfterMs, type ProviderService } from "./provider_service";
import * as japaneseAnnotationContract from "./japanese_annotation_contract";
import type { AnnotationSettings, DispatchBatchRequest, DispatchBatchResponse } from "./japanese_annotation_service";
import { boundedInteger, type BackgroundSettings, type Provider } from "./background_settings";
import type { DiagnosticCapture, DiagnosticsService } from "./diagnostics_service";
import type { Sender } from "./sender_context";
import type { DiagnosticRecord } from "../diagnosticsTypes";
import { isRecord, type JsonObject } from "./types";
import { providerSnapshot, ProviderTransportError } from "./provider_headers_transport";
import { buildProviderRequestBody, extractCompletionText } from "./provider_protocol_adapter";
import { errorTrace, rawTrace, responseShape } from "./failure_trace";
import { defaultEndpoint } from "../providerProtocol";
import { providerConfigFingerprint } from "../providerHealth";
import { classifyOptionalHealthFailure } from "./provider_health_store";

export interface AnnotationDispatchContext {
  verifyJapaneseAnnotationContext(sender: Sender, contextKey: unknown): Promise<{ mediaId: string; contextKey: string } | null>;
  isPotentialContentSender(sender: Sender): boolean;
}
export interface JapaneseAnnotationDispatch {
  readJapaneseAnnotationSettings(): Promise<AnnotationSettings | null>;
  dispatchJapaneseAnnotationBatch(task: DispatchBatchRequest): Promise<DispatchBatchResponse>;
}
/** Chat 信封里的拒绝与终止原因不属于助手文本；Responses 没有等价字段，交给文本提取统一判定。 */
function chatEnvelopeFailure(raw: string): string | null {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value)) return null;
  const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
  if (!isRecord(choice)) return null;
  const message = isRecord(choice.message) ? choice.message : null;
  if (message?.refusal) return "refusal";
  return choice.finish_reason === "stop" ? null : "finish_reason";
}
export function createJapaneseAnnotationDispatch({ runtime, settings: settingsStore, context, provider: providerService, diagnostics }: {
  runtime: typeof chrome;
  settings: BackgroundSettings;
  context: AnnotationDispatchContext;
  provider: ProviderService;
  diagnostics: DiagnosticsService;
}): JapaneseAnnotationDispatch {
  const { pickProvider, defaultProviderId: DEFAULT_PROVIDER_ID } = settingsStore;
  const { verifyJapaneseAnnotationContext, isPotentialContentSender } = context;
  const { classifyProviderError } = providerService;
  const MAX_RESPONSE_BYTES = 80000;
  const DISPATCH_TIMEOUT_MS = 20000;

  async function readJapaneseAnnotationSettings(): Promise<AnnotationSettings | null> {
    try {
      const stored = await new Promise<JsonObject>((resolve, reject) => runtime.storage.local.get({
        enabled: true, aiJapaneseRuby: false, aiProviderId: DEFAULT_PROVIDER_ID, providers: [], aiCacheMode: "session",
        aiCacheRetentionDays: 30, aiCacheMaxMiB: 256, aiContextCount: 2
      }, (value: JsonObject) => runtime.runtime.lastError ? reject(new Error("storage_unavailable")) : resolve(value)));
      const provider = pickProvider(stored.providers, stored.aiProviderId);
      const retentionDays = boundedInteger(stored.aiCacheRetentionDays, 3650, 30);
      const maxMiB = boundedInteger(stored.aiCacheMaxMiB, 65536, 256);
      const contextCount = boundedInteger(stored.aiContextCount, 4, 2);
      return { enabled: stored.enabled !== false, aiJapaneseRuby: stored.aiJapaneseRuby !== false,
        cacheIdentity: provider ? { providerId: provider.id, model: String(provider.model), modelParametersKey: providerSnapshot(provider).modelParametersKey } : null,
        aiCacheMode: stored.aiCacheMode === "local" ? "local" : "session",
        aiCacheRetentionDays: retentionDays, aiCacheMaxBytes: maxMiB * 1048576, aiContextCount: contextCount,
        provider: provider ? structuredClone(provider) : null };
    } catch { return null; }
  }

  /** 一次注音派发：出队后复核身份、配置与实时播放页，任一变化即零新增请求。 */
  async function dispatchJapaneseAnnotationBatch(task: DispatchBatchRequest): Promise<DispatchBatchResponse> {
    const sender = task.sender;
    const senderMediaId = task.mediaId;
    if (!senderMediaId || !isPotentialContentSender(sender)) return { ok: false, errorCode: "configuration" };
    const association = { batchId: crypto.randomUUID(), attempt: 1, split: false, retryReason: null,
      siteId: senderMediaId.split(":")[0] ?? null, mediaId: senderMediaId, subtitleRange: null };
    let providerRequestCount = 0;
    // 捕获只在派发回调里赋值；对象持有避免控制流把闭包外的赋值当作未发生。
    const captured: { record: DiagnosticRecord | null } = { record: null };
    const pending: { handle: Promise<DiagnosticCapture | null> | null } = { handle: null };
    let capturesRaw = () => false;
    const reject = (errorCode: string, stage: string, details: JsonObject = {}): DispatchBatchResponse => {
      if (captured.record) {
        captured.record.validated = false;
        captured.record.failureCategory = errorCode === "invalid_response" ? details.reason === "untranslated" ? "untranslated" : "format" : "request";
        const failure: JsonObject = { errorCode, reason: details.reason ?? stage };
        captured.record.stage = stage;
        captured.record.errorCode = errorCode;
        for (const key of ["status", "detail", "detailTotal", "contentType", "stream", "fallback", "events", "jsonKeys", "message", "acceptedCount", "expectedCount"]) {
          const value = details[key];
          if (value !== undefined) failure[key] = value;
        }
        captured.record.failure = failure;
      }
      return { ok: false, errorCode, ...(captured.record ? { batchId: association.batchId } : {}) };
    };

    let stored: JsonObject;
    try {
      stored = await settingsStore.read({
        enabled: true, aiProviderId: DEFAULT_PROVIDER_ID, providers: [], aiCacheMode: "session", aiCacheRetentionDays: 30, aiCacheMaxMiB: 256
      });
    } catch {
      return reject("configuration", "rejected", { reason: "storage_unavailable" });
    }
    if (stored.enabled === false || stored.aiJapaneseRuby === false) {
      return reject("context_changed", "rejected", { reason: stored.enabled === false ? "extension_disabled" : "annotation_disabled" });
    }
    const provider: Provider | null = isRecord(task.provider) && typeof task.provider.id === "string"
      ? { ...task.provider, id: task.provider.id } : null;
    const configurationError = providerService.configurationFailure(provider, stored, true);
    if (configurationError || !provider) return reject("configuration", "rejected", { reason: configurationError ?? "provider_missing" });
    const snapshot = providerSnapshot(provider);
    const healthFingerprint = providerConfigFingerprint(provider);
    const apiKind = provider.apiKind ?? "chat_completions";
    // 未显式配置时按 apiKind 推导官方端点：responses 不能落到 chat/completions 路径。
    const endpoint = provider.endpoint ? String(provider.endpoint) : defaultEndpoint(apiKind);
    if (provider.endpoint && !(await providerService.hasPermission(endpoint))) {
      providerService.health?.recordFailure(provider.id, healthFingerprint, { classification: "user_action", reason: "permission_denied", batchId: association.batchId });
      return reject("permission_denied", "rejected", { reason: "host_permission_missing" });
    }
    const gate = providerService.health?.gate(provider.id, healthFingerprint);
    if (gate && !gate.allowed) {
      return reject(gate.reason, "rejected", { reason: gate.reason });
    }

    const controller = new AbortController();
    const cancellation: { reason: "cancelled" | "timeout" | null } = { reason: null };
    const abortRequest = (reason: "cancelled" | "timeout") => {
      if (controller.signal.aborted) return;
      cancellation.reason = reason;
      controller.abort();
    };
    const abortForAnnotation = () => abortRequest("cancelled");
    if (task.signal?.aborted) abortForAnnotation();
    else task.signal?.addEventListener?.("abort", abortForAnnotation, { once: true });
    const canDispatch = async () => {
      if (controller.signal.aborted || Date.now() >= task.expiresAt) return false;
      const liveContext = await verifyJapaneseAnnotationContext(sender, task.contextKey);
      return Boolean(liveContext && liveContext.mediaId === senderMediaId && !controller.signal.aborted
        && Date.now() < task.expiresAt);
    };
    const timeout = setTimeout(() => abortRequest("timeout"), DISPATCH_TIMEOUT_MS);
    const startedAt = Date.now();
    try {
      // 与块执行器共用同一个构造器：responses 得到 instructions + input，chat 得到 messages。
      // 参数取存储原形状，null 表示显式不发送，避免重新引入已删除的默认 temperature。
      const prompt = japaneseAnnotationContract.buildAnnotationPrompt(task.rows, [], []);
      const serializedBody = buildProviderRequestBody({ apiKind, model: String(provider.model),
        systemInstruction: prompt.systemInstruction, userPayload: prompt.userPayload, stream: false,
        parameters: provider.modelParameters });
      if (new TextEncoder().encode(serializedBody).length > japaneseAnnotationContract.MAX_REQUEST_BYTES) {
        return reject("configuration", "rejected", { reason: "candidate_payload_limit" });
      }
      const request = { url: endpoint, method: "POST", protocol: apiKind };
      if (!(await canDispatch())) return reject("context_changed", "rejected", { reason: "context_changed" });
      const captureReady = await diagnostics.prepareCapture();
      if (controller.signal.aborted || !(await canDispatch())) return reject("context_changed", "rejected", { reason: "context_changed" });
      const { response, content } = await providerService.fetchCompletion(endpoint, { snapshot, body: serializedBody, signal: controller.signal,
        retry: false,
        beforeDispatch: async () => {
          const latest = await settingsStore.read({ providers: [], aiProviderId: DEFAULT_PROVIDER_ID });
          const current = pickProvider(latest.providers, latest.aiProviderId);
          if (!current || JSON.stringify(current) !== JSON.stringify(provider) || !(await canDispatch())) {
            throw new ProviderTransportError("context_changed");
          }
        },
        onDispatch: () => {
          task.onDispatch();
          captured.record = { at: Date.now(), model: String(provider.model), task: "annotation", request, response: null,
            ...association, attempt: association.attempt + providerRequestCount,
            providerId: provider.id, providerName: typeof provider.name === "string" ? provider.name : null,
            siteId: association.siteId, mediaId: senderMediaId, sourceLanguage: "ja", targetLanguage: null,
            cueIds: task.rows.map(({ id }) => id), expectedCount: task.rows.length };
          pending.handle = captureReady ? diagnostics.captureStart({ ...captured.record }, (capturePolicy) => {
            capturesRaw = capturePolicy;
            return { ...request, headers: {
              ...Object.fromEntries(snapshot.headers.map(({ name, value }) => [name, value])),
              ...(snapshot.credential.trim() ? { authorization: `Bearer ${snapshot.credential.trim()}` } : {}),
              "content-type": "application/json",
            }, body: serializedBody };
          }) : null;
          providerRequestCount++;
        },
      });
      const responseBytes = new TextEncoder().encode(content).length;
      const responseTrace = () => {
        if (!capturesRaw()) return {};
        const contentType = response.headers.get("Content-Type") ?? "";
        return { ...rawTrace(content), ...responseShape(content, contentType, false, false) };
      };
      if (captured.record) captured.record.response = { status: response.status,
        ...(capturesRaw() ? { statusText: response.statusText, headers: Object.fromEntries(response.headers.entries()), body: content } : {}),
      };
      if (!response.ok) {
        const errorCode = classifyProviderError(response.status, content);
        const retryAfterMs = errorCode === "rate_limit" ? parseRetryAfterMs(response.headers.get("retry-after")) : undefined;
        const healthFailure = classifyOptionalHealthFailure(errorCode, retryAfterMs !== undefined ? Date.now() + retryAfterMs : null);
        if (healthFailure) providerService.health?.recordFailure(provider.id, healthFingerprint, { ...healthFailure, batchId: association.batchId });
        return reject(errorCode, "rejected", { reason: "http_error", status: response.status, ...responseTrace(),
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
      }
      if (responseBytes > MAX_RESPONSE_BYTES) {
        return reject("invalid_response", "rejected", { reason: "response_too_large", responseBytes, status: response.status,
          ...(capturesRaw() ? { contentType: response.headers.get("Content-Type") ?? "" } : {}) });
      }
      if (apiKind === "chat_completions") {
        const envelopeFailure = chatEnvelopeFailure(content);
        if (envelopeFailure) return reject("invalid_response", "rejected", { reason: envelopeFailure, status: response.status, ...responseTrace() });
      }
      const completion = extractCompletionText(apiKind, content);
      if (!completion.ok) {
        return reject("invalid_response", "rejected", {
          reason: completion.reason === "invalid_json" ? "envelope_not_json" : "content_missing",
          status: response.status, ...responseTrace(),
        });
      }
      const verdict = japaneseAnnotationContract.validateCompletionResponse(completion.text, task.rows);
      if (!verdict.ok) return reject("invalid_response", "rejected", { reason: verdict.reason, status: response.status, ...responseTrace() });
      providerService.health?.recordSuccess(provider.id, healthFingerprint);
      if (captured.record) {
        captured.record.validated = true;
        captured.record.acceptedCount = verdict.items?.length ?? 0;
        if (captured.record.response) captured.record.response.rejectedCount = verdict.rejected?.length ?? 0;
      }
      return { ok: true, items: verdict.items ?? [], rejected: verdict.rejected ?? [], batchId: association.batchId };
    } catch (error) {
      const failureReason = cancellation.reason ?? "network_error";
      if (captured.record) captured.record.error = failureReason;
      return reject(error instanceof ProviderTransportError ? error.code : failureReason === "cancelled" ? "context_changed" : "unavailable",
        "rejected", { reason: failureReason, durationMs: Date.now() - startedAt,
          ...(capturesRaw() ? rawTrace(errorTrace(error)) : {}) });
    } finally {
      clearTimeout(timeout);
      task.signal?.removeEventListener?.("abort", abortForAnnotation);
      const handle = await pending.handle;
      if (handle && captured.record) {
        await diagnostics.captureFinish({ ...captured.record, ...handle, completedAt: Date.now() });
      }
    }
  }

  return { readJapaneseAnnotationSettings, dispatchJapaneseAnnotationBatch };
}
