import type * as AnnotationContract from "./japanese_annotation_contract";
import type { AnnotationRow, AnnotationSelection, TranslationCacheIdentity } from "../runtimeTypes";
import type { CandidateBatch, CandidateRow } from "./japanese_candidates";
import type {
  CacheSettings, CommitJapaneseAnnotationInput, Generation, JapaneseAnnotationCommit, JapaneseAnnotationRead
} from "./translation_cache_store";
import { isRecord, type JsonObject } from "./types";
import { normalizeModelParameters } from "../providerHeaders";

/** 注音服务只依赖的扩展 runtime 表面，真实 browser/chrome 对象结构兼容 */
export interface AnnotationRuntime {
  runtime: { id?: string };
  storage?: {
    onChanged?: {
      addListener?(listener: (changes: Record<string, unknown> | undefined, areaName: string) => void): void;
    };
  };
  crypto?: { randomUUID?: () => string };
}
export interface ContentSender {
  id?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}
type ValidatedSender = ContentSender & { id?: string; url: string; tab: { id: number } };
export interface VerifiedContext {
  mediaId: string;
  contextKey: string;
}
export interface AnnotationSettings {
  enabled: boolean;
  aiJapaneseRuby: boolean;
  cacheIdentity: TranslationCacheIdentity | null;
  aiCacheMode: string;
  aiCacheRetentionDays: number;
  aiCacheMaxBytes: number;
  aiContextCount: unknown;
  provider: unknown;
  [key: string]: unknown;
}
/** 带本 cue 上下文的候选行；与注音契约的 AnnotationRow 同构 */
export type ServiceRow = AnnotationRow & { status: string; reason: string | null };
export interface DispatchBatchRequest {
  sender: ContentSender;
  rows: ServiceRow[];
  mediaId: string;
  contextKey: string;
  provider: unknown;
  signal: AbortSignal;
  expiresAt: number;
  onDispatch: () => void;
}
export interface DispatchBatchResponse {
  ok?: boolean;
  errorCode?: string;
  items?: Array<{ id: string; bodyVersion: string; selections: AnnotationSelection[] }>;
  /** 契约逐 item 拒绝的条目：只写进该行 abstain 原因，不改变整批 ok。 */
  rejected?: Array<{ id: string; reason: string }>;
  /** 真实派发对应的诊断 batchId；缓存或未派发时缺失。 */
  batchId?: string;
}
export interface AnnotationServiceDeps {
  runtime: AnnotationRuntime;
  candidateService: { getCandidateBatch(cues: unknown): Promise<CandidateBatch> };
  cacheStore: {
    generation(mediaId?: unknown): Promise<Generation>;
    hash(value: string): Promise<string>;
    readJapaneseAnnotation(cacheKey: unknown, identityJson: unknown, settings?: CacheSettings): Promise<JapaneseAnnotationRead>;
    commitJapaneseAnnotation(input: CommitJapaneseAnnotationInput, settings?: CacheSettings): Promise<JapaneseAnnotationCommit>;
  };
  contract: Pick<typeof AnnotationContract, "SEMANTICS_VERSION" | "splitRows" | "restoreCachedSelections" | "materializeSelections" | "cacheSelections">;
  verifyContext(sender: ContentSender, contextKey: string): Promise<VerifiedContext | null>;
  readSettings(): Promise<AnnotationSettings | null>;
  dispatchBatch(request: DispatchBatchRequest): Promise<DispatchBatchResponse | null | undefined>;
}
interface PrepareItem {
  id: string;
  bodyVersion: string;
  body: string;
  contextBefore?: string[];
  contextAfter?: string[];
}
interface PrepareMessage {
  type: string;
  contextKey: string;
  items: PrepareItem[];
  contextBefore: string[];
  contextAfter: string[];
  contextCount: number;
}
interface InputRow {
  id: string;
  bodyVersion: string;
  text: string;
}
interface CueContext {
  contextBefore: string[];
  contextAfter: string[];
}
interface AnnotationResult {
  id: string;
  bodyVersion: string;
  status: string;
  reason: string | null;
  selections: unknown[];
}
interface RowGroup {
  cacheKey: string;
  identityJson: string;
  representative: ServiceRow;
  members: ServiceRow[];
  cached?: boolean;
}
interface BatchTask {
  senderId: string | undefined;
  tabId: number;
  senderUrl: string;
  contextKey: string;
  mediaId: string;
  generation: Generation;
  preferenceGeneration: number;
  cacheIdentity: TranslationCacheIdentity;
  rowsById: Map<string, ServiceRow>;
  inputRows: InputRow[];
  groups: Map<string, RowGroup>;
  results: Map<string, AnnotationResult>;
  expiresAt: number;
  cancelled: boolean;
  tokenIds: Set<string>;
}
interface DispatchToken {
  nonce: string;
  task: BatchTask;
  rows: ServiceRow[];
  status: string;
  controller: AbortController;
}

function toServiceRow(row: CandidateRow, context: CueContext | undefined): ServiceRow {
  return { ...row, spans: row.spans, ...context };
}

const MAX_ITEMS = 20, MAX_CONTEXT_ITEMS = 4, MAX_TEXT_LENGTH = 2000;
const MAX_CONTEXT_CODE_UNITS = 16000, MAX_PENDING_BATCHES = 8, NONCE_TTL_MS = 30000;

function create({ runtime, candidateService, cacheStore, contract, verifyContext, readSettings, dispatchBatch }: AnnotationServiceDeps) {
  const tokens = new Map<string, DispatchToken>();
  const batches = new Set<BatchTask>();
  let preferenceGeneration = 0;
  runtime.storage?.onChanged?.addListener?.((changes, areaName) => {
    if (areaName !== "local" || !["enabled", "aiJapaneseRuby", "providers", "aiProviderId"].some((key) => Object.hasOwn(changes ?? {}, key))) return;
    preferenceGeneration += 1;
    for (const state of tokens.values()) {
      state.task.cancelled = true;
      state.controller.abort();
    }
    tokens.clear();
    batches.clear();
  });

  async function prepare(message: unknown, sender: ContentSender | undefined) {
    const parsed = parsePrepare(message);
    if (!parsed || !validContentSender(sender)) return { ok: false, errorCode: "configuration" };
    const request = parsed.message;
    const context = await verifyContext(sender, request.contextKey);
    if (!context) return { ok: false, errorCode: "configuration" };
    const settings = await readSettings();
    if (!settings) return { ok: false, errorCode: "configuration" };
    const inputRows: InputRow[] = request.items.map((item) => ({ id: item.id, bodyVersion: String(item.bodyVersion), text: item.body }));
    // 正文级非法只让该 item 弃答；它们不进候选、不进 nonce，也不拖累同批其余行。
    const results = new Map<string, AnnotationResult>();
    for (const item of request.items) {
      const reason = parsed.rejected.get(item.id);
      if (reason) results.set(item.id, resultFor(item, [], "abstain", reason));
    }
    const preparedItems = request.items.filter((item) => !parsed.rejected.has(item.id));
    const preparedRows = inputRows.filter((row) => !parsed.rejected.has(row.id));
    const empty = (reason: string) => inputRows.map((row) => resultFor(row, [], "abstain", reason));
    if (!settings.enabled) return { ok: true, requestCount: 0, items: empty("extension_disabled"), dispatches: [] };
    if (!settings.aiJapaneseRuby) return { ok: true, requestCount: 0, items: empty("annotation_disabled"), dispatches: [] };
    if (!settings.cacheIdentity) return { ok: false, errorCode: "configuration", requestCount: 0, dispatches: [] };
    const preferenceAtStart = preferenceGeneration;
    let generation: Generation;
    try { generation = await cacheStore.generation(context.mediaId); }
    catch { return { ok: false, errorCode: "storage_unavailable" }; }
    const configuredContextCount = typeof settings.aiContextCount === "number" && Number.isInteger(settings.aiContextCount) && settings.aiContextCount >= 0 && settings.aiContextCount <= MAX_CONTEXT_ITEMS
      ? settings.aiContextCount : 2;
    const contextCount = Math.min(request.contextCount, configuredContextCount);
    const contexts = contextsFor({ ...request, items: preparedItems }, contextCount);
    let candidateBatch: CandidateBatch | null;
    try { candidateBatch = await candidateService.getCandidateBatch(preparedRows); }
    catch { candidateBatch = null; }
    if (preferenceAtStart !== preferenceGeneration) return { ok: false, errorCode: "context_changed" };
    const dictionaryFingerprint = candidateBatch?.dictionary?.fingerprint ?? "unavailable";
    const candidateRows: ServiceRow[] = (candidateBatch && Array.isArray(candidateBatch.rows)
      ? candidateBatch.rows.map((row) => toServiceRow(row, contexts.get(row.id)))
      : preparedRows.map((row): ServiceRow => ({
        ...row, body: row.text, status: "abstain", reason: "candidate_unavailable", spans: [], ...contexts.get(row.id)
      })));
    const rowsById = new Map(candidateRows.map((row) => [row.id, row]));
    const groups = new Map<string, RowGroup>();

    for (const row of candidateRows) {
      if (row.status !== "ready" || !Array.isArray(row.spans) || !row.spans.length) {
        results.set(row.id, resultFor(row, [], "abstain", row.reason ?? "no_candidates"));
        continue;
      }
      const identityJson = JSON.stringify({ annotationSemantics: contract.SEMANTICS_VERSION, dictionaryFingerprint,
        ...settings.cacheIdentity, contextKey: context.contextKey, language: "ja", mediaId: context.mediaId,
        bodyVersion: row.bodyVersion, body: row.body,
        contextBefore: row.contextBefore, contextAfter: row.contextAfter });
      let cacheKey: string;
      try { cacheKey = await cacheStore.hash(identityJson); }
      catch { return { ok: false, errorCode: "storage_unavailable" }; }
      let group = groups.get(cacheKey);
      if (!group) groups.set(cacheKey, group = { cacheKey, identityJson, representative: row, members: [] });
      group.members.push(row);
    }

    if (settings.aiCacheMode === "local") {
      for (const group of groups.values()) {
        let cached: JapaneseAnnotationRead;
        try { cached = await cacheStore.readJapaneseAnnotation(group.cacheKey, group.identityJson, {
          retentionDays: settings.aiCacheRetentionDays, maxBytes: settings.aiCacheMaxBytes
        }); }
        catch { continue; }
        if (!cached.ok) continue;
        if (!cached.value) continue;
        const restored = group.members.map((row) => contract.restoreCachedSelections(row, cached.value?.selections));
        if (restored.some((value) => value === null)) continue;
        group.members.forEach((row, index) => {
          const selections = restored[index] as AnnotationSelection[];
          results.set(row.id, resultFor(row,
            contract.materializeSelections(row, selections), selections.length ? "cached" : "abstain",
            selections.length ? null : "model_abstained"));
        });
        group.cached = true;
      }
    }

    const missingGroups = [...groups.values()].filter((group) => !group.cached);
    // 用最长模型名测量，覆盖请求体的最大序列化体积；信封形状随当前 provider 的 apiKind 变化。
    const splitProvider = isRecord(settings.provider) ? settings.provider : null;
    const split = contract.splitRows(missingGroups.map((group) => group.representative), [], [], {
      model: "x".repeat(120),
      apiKind: splitProvider?.apiKind === "responses" ? "responses" : "chat_completions",
      ...(splitProvider && normalizeModelParameters(splitProvider.modelParameters).ok ? { parameters: splitProvider.modelParameters } : {}),
    });
    const oversized = new Set(split.oversized);
    for (const id of oversized) markPreparationAbstained(groups, results, id, "candidate_payload_limit");
    const eligibleGroups = missingGroups.filter((group) => !oversized.has(group.representative.id));
    if (!eligibleGroups.length) {
      const latest = await cacheStore.generation(context.mediaId);
      const latestContext = await verifyContext(sender, request.contextKey);
      if (!sameGeneration(generation, latest) || !sameContext(context, latestContext) || preferenceAtStart !== preferenceGeneration) {
        return { ok: false, errorCode: "context_changed" };
      }
      return { ok: true, requestCount: 0, dispatches: [], items: orderResults(inputRows, results), dictionaryFingerprint, annotationSemantics: contract.SEMANTICS_VERSION };
    }

    const latestGeneration = await cacheStore.generation(context.mediaId);
    const latestContext = await verifyContext(sender, request.contextKey);
    const latestSettings = await readSettings();
    if (!sameGeneration(generation, latestGeneration) || !sameContext(context, latestContext)
        || preferenceAtStart !== preferenceGeneration || !latestSettings?.enabled || !latestSettings.aiJapaneseRuby ||
        JSON.stringify(latestSettings.cacheIdentity) !== JSON.stringify(settings.cacheIdentity)) {
      return { ok: false, errorCode: "context_changed" };
    }
    expireTokens();
    if (batches.size >= MAX_PENDING_BATCHES) return { ok: false, errorCode: "busy" };
    const dispatchChunks = (split.chunks as ServiceRow[][]).map((chunk) => chunk.filter((row) => eligibleGroups.some((group) => group.representative.id === row.id)))
      .filter((chunk) => chunk.length > 0);
    if (tokens.size + dispatchChunks.length > MAX_PENDING_BATCHES) return { ok: false, errorCode: "busy" };
    const task: BatchTask = { senderId: sender.id, tabId: sender.tab.id, senderUrl: sender.url ?? "", contextKey: request.contextKey,
      mediaId: context.mediaId, generation, preferenceGeneration: preferenceAtStart, cacheIdentity: settings.cacheIdentity, rowsById, inputRows,
      groups: new Map(eligibleGroups.map((group) => [group.representative.id, group])), results,
      expiresAt: Date.now() + NONCE_TTL_MS, cancelled: false, tokenIds: new Set() };
    batches.add(task);
    const dispatches: Array<{ nonce: string; cueIds: string[]; characters: number; expiresAt: number }> = [];
    for (const rows of dispatchChunks) {
      const nonce = runtime.crypto?.randomUUID?.() ?? globalThis.crypto?.randomUUID?.();
      if (typeof nonce !== "string" || !nonce) { cancelTask(task); return { ok: false, errorCode: "unavailable" }; }
      const token: DispatchToken = { nonce, task, rows, status: "pending", controller: new AbortController() };
      tokens.set(nonce, token);
      task.tokenIds.add(nonce);
      const cueIds = rows.flatMap((row) => groupOf(task, row.id).members.map((member) => member.id));
      const characters = rows.reduce((sum, row) => sum + row.body.length
        + (row.contextBefore ?? []).reduce((total, text) => total + text.length, 0)
        + (row.contextAfter ?? []).reduce((total, text) => total + text.length, 0), 0);
      dispatches.push({ nonce, cueIds, characters, expiresAt: task.expiresAt });
      for (const row of rows) for (const member of groupOf(task, row.id).members) results.set(member.id, resultFor(member, [], "pending", null));
    }
    return { ok: true, requestCount: 0, dispatches, items: orderResults(inputRows, results), dictionaryFingerprint, annotationSemantics: contract.SEMANTICS_VERSION };
  }

  async function dispatch(message: unknown, sender: ContentSender | undefined) {
    if (!isRecord(message) || !exactKeys(message, ["type", "nonce", "contextKey"]) || message.type !== "BILAYER_DISPATCH_JA_ANNOTATION"
        || typeof message.nonce !== "string" || typeof message.contextKey !== "string" || !validContentSender(sender)) {
      return { ok: false, errorCode: "configuration", requestCount: 0 };
    }
    expireTokens();
    const token = tokens.get(message.nonce);
    if (!token || token.status !== "pending" || token.task.contextKey !== message.contextKey || !sameSender(token.task, sender)) {
      return { ok: false, errorCode: token ? "already_dispatched" : "configuration", requestCount: 0 };
    }
    token.status = "dispatching";
    let requestCount = 0, errorCode: string | null = null;
    try {
      const task = token.task;
      const context = await verifyContext(sender, task.contextKey);
      const settings = await readSettings();
      const generation = await cacheStore.generation(task.mediaId);
      if (task.cancelled || token.controller.signal.aborted || Date.now() >= task.expiresAt
          || !sameContext({ mediaId: task.mediaId, contextKey: task.contextKey }, context) || !sameGeneration(task.generation, generation)
          || task.preferenceGeneration !== preferenceGeneration || !settings?.enabled || !settings.aiJapaneseRuby ||
          JSON.stringify(settings.cacheIdentity) !== JSON.stringify(task.cacheIdentity)) {
        errorCode = "context_changed";
        markTokenAbstained(token, "cancelled");
        return { ok: false, errorCode, requestCount, items: tokenItems(token) };
      }
      const response = await dispatchBatch({ sender, rows: token.rows, mediaId: task.mediaId, contextKey: task.contextKey,
        provider: settings.provider, signal: token.controller.signal, expiresAt: task.expiresAt,
        onDispatch: () => { requestCount += 1; } });
      if (task.cancelled || token.controller.signal.aborted) {
        markTokenAbstained(token, "cancelled");
        return { ok: false, errorCode: "context_changed", requestCount, items: tokenItems(token) };
      }
      if (!response?.ok || !Array.isArray(response.items)) {
        errorCode = response?.errorCode ?? "unavailable";
        markTokenAbstained(token, "request_failed");
        return { ok: false, errorCode, requestCount, items: tokenItems(token),
          ...(typeof response?.batchId === "string" && response.batchId ? { batchId: response.batchId } : {}) };
      }
      const outputById = new Map(response.items.map((item) => [item.id, item] as const));
      const rejectedById = new Map((response.rejected ?? []).flatMap((entry) =>
        isRecord(entry) && typeof entry.id === "string" && typeof entry.reason === "string" ? [[entry.id, entry.reason] as const] : []));
      for (const row of token.rows) {
        const output = outputById.get(row.id), group = task.groups.get(row.id) as RowGroup;
        if (!output || output.bodyVersion !== row.bodyVersion) {
          errorCode = "invalid_response";
          markGroupAbstained(task, group, rejectedById.get(row.id) ?? "invalid_response");
          continue;
        }
        const cachedSelections = contract.cacheSelections(row, output.selections);
        if (!cachedSelections) {
          errorCode = "invalid_response";
          markGroupAbstained(task, group, "invalid_response");
          continue;
        }
        if (settings.aiCacheMode === "local") {
          try {
            const saved = await cacheStore.commitJapaneseAnnotation({ cacheKey: group.cacheKey,
              identityJson: group.identityJson, mediaId: task.mediaId, selections: cachedSelections, generation: task.generation },
            { maxBytes: settings.aiCacheMaxBytes });
            if (!saved.ok) errorCode = saved.errorCode ?? null;
          } catch { errorCode = "storage_unavailable"; }
        }
        for (const member of group.members) {
          const selections = contract.restoreCachedSelections(member, cachedSelections);
          if (selections === null) { task.results.set(member.id, resultFor(member, [], "abstain", "invalid_response")); continue; }
          const materialized = contract.materializeSelections(member, selections);
          task.results.set(member.id, resultFor(member, materialized, materialized.length ? "annotated" : "abstain",
            materialized.length ? null : "model_abstained"));
        }
      }
      return { ok: true, ...(errorCode ? { errorCode } : {}), requestCount, items: tokenItems(token),
        ...(typeof response.batchId === "string" && response.batchId ? { batchId: response.batchId } : {}) };
    } finally {
      token.status = "done";
      cleanupTask(token.task);
    }
  }

  function cancel(message: unknown, sender: ContentSender | undefined) {
    if (!isRecord(message) || !exactKeys(message, ["type", "nonce", "contextKey"]) || message.type !== "BILAYER_CANCEL_JA_ANNOTATION"
        || typeof message.nonce !== "string" || typeof message.contextKey !== "string" || !validContentSender(sender)) {
      return { ok: false, errorCode: "configuration" };
    }
    const token = tokens.get(message.nonce);
    if (!token || token.task.contextKey !== message.contextKey || !sameSender(token.task, sender)) return { ok: false, errorCode: "configuration" };
    token.status = "cancelled";
    token.controller.abort();
    markTokenAbstained(token, "cancelled");
    cleanupTask(token.task);
    return { ok: true, cancelled: true };
  }

  /** 信封/身份/上下文属于整条消息合同；正文内容只影响该 item，以稳定原因进入 rejected 后弃答。 */
  function parsePrepare(message: unknown): { message: PrepareMessage; rejected: Map<string, string> } | null {
    if (!isRecord(message) || !exactKeys(message, ["type", "contextKey", "items", "contextBefore", "contextAfter", "contextCount"])
        || message.type !== "BILAYER_PREPARE_JA_ANNOTATION" || typeof message.contextKey !== "string"
        || !message.contextKey || message.contextKey.length > 256 || !Array.isArray(message.items)
      || message.items.length === 0 || message.items.length > MAX_ITEMS
        || typeof message.contextCount !== "number" || !Number.isInteger(message.contextCount) || message.contextCount < 0 || message.contextCount > MAX_CONTEXT_ITEMS
        || !Array.isArray(message.contextBefore) || !Array.isArray(message.contextAfter)
        || message.contextBefore.length > MAX_CONTEXT_ITEMS || message.contextAfter.length > MAX_CONTEXT_ITEMS) return null;
    const messageItems: unknown[] = message.items;
    const ids = new Set<string>(), rejected = new Map<string, string>(), items: PrepareItem[] = [];
    for (const item of messageItems) {
      if (!isRecord(item)) return null;
      const hasPerItemContext = exactKeys(item, ["id", "bodyVersion", "body", "contextBefore", "contextAfter"]);
      if ((!exactKeys(item, ["id", "bodyVersion", "body"]) && !hasPerItemContext) || typeof item.id !== "string"
          || !item.id || item.id.length > 80 || ids.has(item.id) || typeof item.bodyVersion !== "string"
          || !item.bodyVersion || item.bodyVersion.length > 160) return null;
      if (hasPerItemContext && (!Array.isArray(item.contextBefore) || !Array.isArray(item.contextAfter)
          || item.contextBefore.length > MAX_CONTEXT_ITEMS || item.contextAfter.length > MAX_CONTEXT_ITEMS
          || [...item.contextBefore, ...item.contextAfter].some((text: unknown) => typeof text !== "string" || text.length > MAX_TEXT_LENGTH))) return null;
      ids.add(item.id);
      if (typeof item.body !== "string") rejected.set(item.id, "invalid_body");
      else if (!item.body.trim()) rejected.set(item.id, "empty_body");
      else if (item.body.length > MAX_TEXT_LENGTH) rejected.set(item.id, "cue_text_limit");
      items.push({
        id: item.id, bodyVersion: item.bodyVersion,
        body: typeof item.body === "string" ? item.body : "",
        ...(hasPerItemContext ? { contextBefore: item.contextBefore as string[], contextAfter: item.contextAfter as string[] } : {}),
      });
    }
    const contexts: unknown[] = [...message.contextBefore, ...message.contextAfter,
      ...messageItems.flatMap((item) => isRecord(item) ? [...(Array.isArray(item.contextBefore) ? item.contextBefore : []), ...(Array.isArray(item.contextAfter) ? item.contextAfter : [])] : [])];
    if (!contexts.every((value): value is string => typeof value === "string" && value.length <= MAX_TEXT_LENGTH)
        || contexts.reduce<number>((sum, value) => sum + (value as string).length, 0) > MAX_CONTEXT_CODE_UNITS) return null;
    return { message: {
      type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey: message.contextKey, items,
      contextBefore: message.contextBefore as string[], contextAfter: message.contextAfter as string[], contextCount: message.contextCount,
    }, rejected };
  }

  function contextsFor(message: PrepareMessage, contextCount: number): Map<string, CueContext> {
    const texts = message.items.map((item) => item.body), result = new Map<string, CueContext>();
    for (let index = 0; index < message.items.length; index += 1) {
      const item = message.items[index];
      const before = contextCount ? (Array.isArray(item.contextBefore)
        ? item.contextBefore.slice(-contextCount) : [...message.contextBefore, ...texts.slice(0, index)].slice(-contextCount)) : [];
      const after = contextCount ? (Array.isArray(item.contextAfter)
        ? item.contextAfter.slice(0, contextCount) : [...texts.slice(index + 1), ...message.contextAfter].slice(0, contextCount)) : [];
      result.set(message.items[index].id, { contextBefore: before, contextAfter: after });
    }
    return result;
  }

  function validContentSender(sender: ContentSender | undefined): sender is ValidatedSender {
    return sender?.id === runtime.runtime.id && Number.isSafeInteger(sender?.tab?.id)
      && sender?.frameId === 0 && typeof sender?.url === "string";
  }
  function sameSender(task: BatchTask, sender: ValidatedSender): boolean {
    return task.senderId === sender.id && task.tabId === sender.tab.id && task.senderUrl === (sender.url ?? "");
  }
  function sameContext(left: Partial<VerifiedContext> | null | undefined, right: Partial<VerifiedContext> | null | undefined): boolean {
    return Boolean(left && right && left.mediaId === right.mediaId && left.contextKey === right.contextKey);
  }
  function sameGeneration(left: Generation | null | undefined, right: Generation | null | undefined): boolean {
    return Boolean(left && right && left.global === right.global && left.episode === right.episode);
  }
  function resultFor(row: { id: string; bodyVersion: string }, selections: unknown, status: string, reason: string | null): AnnotationResult {
    return { id: row.id, bodyVersion: row.bodyVersion, status, reason, selections: Array.isArray(selections) ? selections : [] };
  }
  function orderResults(inputRows: InputRow[], results: Map<string, AnnotationResult>): AnnotationResult[] {
    return inputRows.map((row) => results.get(row.id) ?? resultFor(row, [], "abstain", "not_available"));
  }
  function groupOf(task: BatchTask, rowId: string): RowGroup {
    return task.groups.get(rowId) as RowGroup;
  }
  function tokenItems(token: DispatchToken) {
    const memberIds = new Set(token.rows.flatMap((row) => groupOf(token.task, row.id).members.map((member) => member.id)));
    return token.task.inputRows.filter((row) => memberIds.has(row.id)).map((row) => token.task.results.get(row.id));
  }
  function markGroupAbstained(task: BatchTask, group: RowGroup | undefined, reason: string): void {
    if (group) for (const row of group.members) task.results.set(row.id, resultFor(row, [], "abstain", reason));
  }
  function markTokenAbstained(token: DispatchToken, reason: string): void {
    for (const row of token.rows) markGroupAbstained(token.task, token.task.groups.get(row.id), reason);
  }
  function cleanupTask(task: BatchTask): void {
    const hasLive = [...task.tokenIds].some((nonce) => ["pending", "dispatching"].includes(tokens.get(nonce)?.status ?? ""));
    if (hasLive) return;
    for (const nonce of task.tokenIds) tokens.delete(nonce);
    task.tokenIds.clear();
    batches.delete(task);
  }
  function cancelTask(task: BatchTask): void {
    task.cancelled = true;
    for (const nonce of task.tokenIds) {
      const token = tokens.get(nonce);
      token?.controller.abort();
      if (token) token.status = "cancelled";
      tokens.delete(nonce);
    }
    task.tokenIds.clear();
    batches.delete(task);
  }
  function expireTokens(): void {
    const now = Date.now();
    for (const [nonce, token] of tokens) {
      if (now < token.task.expiresAt) continue;
      token.status = "expired";
      token.controller.abort();
      markTokenAbstained(token, "expired");
      tokens.delete(nonce);
      token.task.tokenIds.delete(nonce);
      cleanupTask(token.task);
    }
  }
  function pendingCount(): number { return tokens.size; }
  return Object.freeze({ prepare, dispatch, cancel, pendingCount });
}

function markPreparationAbstained(groups: Map<string, RowGroup>, results: Map<string, AnnotationResult>, representativeId: string, reason: string): void {
  const group = [...groups.values()].find((entry) => entry.representative.id === representativeId);
  if (group) for (const row of group.members) results.set(row.id, { id: row.id, bodyVersion: row.bodyVersion, status: "abstain", reason, selections: [] });
}
function exactKeys(value: JsonObject, keys: readonly string[]): boolean { return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)); }

export { create };
