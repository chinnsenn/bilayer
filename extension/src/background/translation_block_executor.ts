/**
 * [INPUT]: 含原文或双语前文的块消息、播放身份核验、provider transport、缓存会话与有效作品术语。
 * [OUTPUT]: 字幕优先派发、有界补译、逐行提交、内容侧临时命中证据与非阻断诊断。
 * [POS]: 后台翻译块的派发与提交边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { isTranslationCacheIdentity } from "../runtimeTypes";
import { boundedInteger, type Provider } from "./background_settings";
import { DEFAULT_SETTINGS, NUMBER_RANGES } from "../settingsDefaults";
import type { DiagnosticContext } from "../diagnosticsTypes";
import type { DiagnosticCapture } from "./diagnostics_service";
import { sameFence, type BlockContextBeforeItem, type BlockFence, type BlockOpenMessage, type BlockFailureClassification,
  type BlockAcceptedMessage, type BlockActivityMessage, type BlockCompletedMessage, type BlockFailedMessage } from "../translationBlockContract";
import { isTranslationSourceVersion } from "../translationCacheKey";
import { isRecord } from "./types";
import { IncrementalLineParser, LineAccumulator, LINE_PROMPT_CONTRACT, type LineParserResult } from "./translation_line_contract";
import { normalizeResponseLine, normalizeResponseText } from "./translation_response_normalizer";
import { MAX_BLOCK_ITEMS, MAX_BLOCK_SOURCE_CHARS, MAX_BLOCK_REQUEST_BYTES, countSourceCharacters } from "../translationBlockLimits";
import { MAX_TRANSLATION_RESPONSE_BYTES } from "../ingestLimits";
import { defaultEndpoint, endpointMatchesApiKind } from "../providerProtocol";
import { buildProviderRequestBody, extractCompletionText, rejectsChatUsageOption, requestsStream, shouldFallbackToNonStreaming } from "./provider_protocol_adapter";
import { readStreamEvents } from "./provider_sse";
import { providerSnapshot, ProviderTransportError, type ProviderSnapshot, type ProviderTransport, type ProviderRequestOptions } from "./provider_headers_transport";
import { classifyProviderError, parseRetryAfterMs } from "./provider_service";
import { completeTranslationIdentity, type TranslationCacheCommitService, type PlaybackTranslationIdentity } from "./translation_cache_commit";
import type { TranslationBlockRecord, TranslationBlockRecordCapture, TranslationUpstreamAttempt } from "./translation_block_record";
import type { DailyUsageRecorder } from "./daily_usage_store";
import { buildProviderHeaders } from "../providerHeaders";
import type { GlossaryService } from "./glossary_service";
import { BLOCK_GLOSSARY_INSTRUCTION, type GlossaryHit } from "./translation_block_glossary";
import { createBlockGlossaryRuntime } from "./translation_block_glossary_runtime";
import type { PlotContextRequest, TranslationPlot } from "./translation_plot_context";

export const BLOCK_TIMEOUTS = Object.freeze({ prepareMs: 10000, firstLineMs: 20000, firstLineHardMs: 30000, idleMs: 8000 });
/** 一块最多一次修复请求与一次能力回退（含 Chat usage 参数兼容）；实际派发上限为 4。 */
export const BLOCK_REPAIR_LIMITS = Object.freeze({ maxRepairAttempts: 1 });
const UTF8_ENCODER = new TextEncoder();
interface PortEvent<T> { addListener(listener: T): void; removeListener(listener: T): void }
export interface PortLike {
  postMessage(message: unknown): void;
  onMessage: PortEvent<(message: unknown) => void>;
  onDisconnect: PortEvent<() => void>;
  disconnect(): void;
}
type BlockSettings = { provider: Provider; aiStyleGuide: string; aiContextCount?: unknown; aiGlossaryPlotEnabled?: boolean };
const contextLimit = (value: unknown): number => boundedInteger(value, NUMBER_RANGES.aiContextCount, DEFAULT_SETTINGS.aiContextCount);
export interface TranslationBlockExecutorDeps {
  readSettings(block: BlockOpenMessage): Promise<BlockSettings>;
  resolveContext(block: BlockOpenMessage): Promise<Pick<PlaybackTranslationIdentity, "mediaId" | "sourceTrackKey" | "sourceVersion"> & { subtitleRange: DiagnosticContext["subtitleRange"] }>;
  transport: Pick<ProviderTransport, "request">;
  cache: Pick<TranslationCacheCommitService, "prepare">;
  records: TranslationBlockRecordCapture;
  clock: { now(): number; setTimeout(callback: () => void, milliseconds: number): number; clearTimeout(handle: number | undefined): void };
  usage?: DailyUsageRecorder;
  glossary?: GlossaryService;
  inferencePlaybackSignal?(block: BlockOpenMessage): AbortSignal;
  plot?(input: Omit<PlotContextRequest, "tabId">): TranslationPlot | undefined;
}
class BlockFailure extends Error {
  constructor(readonly reason: string, readonly classification: BlockFailureClassification = "transient", readonly retryAt?: number) { super(reason); }
}
function validSubtitleRange(value: unknown, expectedIds: readonly string[]): boolean {
  if (!isRecord(value) || !Number.isSafeInteger(value.firstIndex) || !Number.isSafeInteger(value.lastIndex) ||
    !Number.isFinite(value.startMs) || !Number.isFinite(value.endMs) || Number(value.startMs) < 0 || Number(value.endMs) < Number(value.startMs)) return false;
  const first = Number(value.firstIndex), last = Number(value.lastIndex);
  return first >= 0 && last >= first && last - first + 1 === expectedIds.length &&
    expectedIds.every((id, index) => id === String(first + index));
}
function validFence(value: unknown): value is BlockFence {
  return isRecord(value) && typeof value.contextKey === "string" && value.contextKey.length > 0 &&
    typeof value.blockId === "string" && value.blockId.length > 0 && Number.isSafeInteger(value.generation) && Number(value.generation) >= 0 &&
    Number.isSafeInteger(value.planRevision) && Number(value.planRevision) >= 0;
}
function validOpen(value: unknown): value is BlockOpenMessage {
  if (!isRecord(value) || value.type !== "block.open" || !validFence(value) || !isTranslationCacheIdentity(value.identity) ||
    typeof value.mediaId !== "string" || !value.mediaId.trim() || value.mediaId.length > 200 ||
    typeof value.sourceTrackKey !== "string" || !value.sourceTrackKey.trim() || value.sourceTrackKey.length > 200 ||
    !isTranslationSourceVersion(value.sourceVersion) || (value.replaceCachedCues !== undefined && value.replaceCachedCues !== true) ||
    typeof value.sourceLanguage !== "string" || !value.sourceLanguage.trim() || typeof value.targetLanguage !== "string" || !value.targetLanguage.trim() ||
    !Array.isArray(value.items) || !value.items.length || value.items.length > MAX_BLOCK_ITEMS ||
    !Array.isArray(value.expectedIds) || value.expectedIds.length !== value.items.length || !Array.isArray(value.contextBefore)) return false;
  if (value.subtitleRange !== undefined && !validSubtitleRange(value.subtitleRange, value.expectedIds as string[])) return false;
  const ids = new Set<string>();
  let chars = 0;
  for (const [index, item] of value.items.entries()) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || /[\t\r\n]/.test(item.id) || ids.has(item.id) ||
      typeof item.text !== "string" || !item.text.trim() || value.expectedIds[index] !== item.id) return false;
    chars += countSourceCharacters(item.text); ids.add(item.id);
  }
  if ((value.items.length > 1 && chars > MAX_BLOCK_SOURCE_CHARS) || value.contextBefore.length > NUMBER_RANGES.aiContextCount) return false;
  for (const pair of value.contextBefore) {
    if (!isRecord(pair) || Array.isArray(pair) || !Object.hasOwn(pair, "source") ||
      typeof pair.source !== "string" || !pair.source.trim()) return false;
    if (Object.hasOwn(pair, "translation") &&
      (typeof pair.translation !== "string" || !pair.translation.trim())) return false;
  }
  return true;
}
function projectContextBefore(contextBefore: readonly BlockContextBeforeItem[]): BlockContextBeforeItem[] {
  return contextBefore.map((pair) => (
    Object.hasOwn(pair, "translation") && pair.translation !== undefined
      ? { source: pair.source, translation: pair.translation }
      : { source: pair.source }
  ));
}
interface CapturedResponse { status: number; statusText: string; headers: [string, string][]; body: string; oversize?: true }
/**
 * 原始字节在送进 SSE 适配器的同一路径收集，不创建无人消费的 tee 分支；
 * 累计超过 MAX_TRANSLATION_RESPONSE_BYTES 立即停止累计、标记 oversize，并以 response_oversize 结束该响应。
 */
function observeBody(response: Response, signal: AbortSignal, captured: CapturedResponse | null, capturesRaw: () => boolean) {
  if (!response.body) throw new BlockFailure("body_missing");
  const reader = response.body.getReader();
  let decoder = captured ? new TextDecoder() : null;
  const fragments: string[] = [];
  let ended = false, receivedBytes = 0, oversize = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    if (captured && decoder && capturesRaw()) {
      fragments.push(decoder.decode());
      captured.body = fragments.join("");
    }
    fragments.length = 0;
    signal.removeEventListener("abort", abort);
  };
  let cancelling: Promise<void> | undefined;
  const cancel = () => {
    finish();
    return cancelling ??= reader.cancel().finally(() => reader.releaseLock());
  };
  const abort = () => { void cancel().catch(() => { /* 读取失败由块失败责任保留。 */ }); };
  signal.addEventListener("abort", abort, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) { finish(); reader.releaseLock(); controller.close(); return; }
        if (decoder && !capturesRaw()) { decoder = null; fragments.length = 0; }
        const keep = MAX_TRANSLATION_RESPONSE_BYTES - receivedBytes;
        receivedBytes += chunk.value.byteLength;
        if (receivedBytes > MAX_TRANSLATION_RESPONSE_BYTES) {
          oversize = true;
          if (captured && decoder) {
            captured.oversize = true;
            if (keep > 0) fragments.push(decoder.decode(chunk.value.subarray(0, keep)));
          }
          finish();
          void cancel().catch(() => { /* 读取失败由块失败责任保留。 */ });
          controller.error(new BlockFailure("response_oversize"));
          return;
        }
        if (decoder) fragments.push(decoder.decode(chunk.value, { stream: true }));
        controller.enqueue(chunk.value);
      } catch (error) { finish(); controller.error(error); }
    }, cancel,
  });
  return { body, get oversize() { return oversize; } };
}
export function createTranslationBlockExecutor(deps: TranslationBlockExecutorDeps) {
  const { clock } = deps;
  function runBlockPort(port: PortLike): Promise<void> {
    const controller = new AbortController(), { signal } = controller;
    const record: TranslationBlockRecord = { at: clock.now(), completedAt: clock.now(), blockId: "", outcome: "pending", stage: "await_open" };
    const timing: Record<string, number> = {};
    const requests: unknown[] = [], responses: CapturedResponse[] = [], upstreamAttempts: TranslationUpstreamAttempt[] = [], fenceDrops: unknown[] = [];
    const lineIds: Record<string, string[]> = { malformed: [], unknown_id: [], duplicate_id: [], empty: [], untranslated: [] };
    const committed = new Set<string>();
    const acceptedText = new Map<string, string>();
    let glossaryRuntime: ReturnType<typeof createBlockGlossaryRuntime> | undefined;
    // 归一丢弃与修复请求的生命周期事实：只进诊断，不改变已接受行。
    let normalizedDropped = 0;
    const repair = { attempts: 0, requestedIds: [] as string[], missingBefore: [] as string[], skipped: "", exhausted: false };
    let activeFence: BlockFence = { contextKey: "", generation: 0, planRevision: 0, blockId: "" };
    const conflicts: Array<{ id: string; text: string; existingText: string | undefined }> = [];
    let block: BlockOpenMessage | undefined, connected = true, started = false, finished = false;
    let terminalSent = false;
    let recordStart: Promise<DiagnosticCapture | null> | null = null;
    let recordStartSettled = false;
    let recordHandle: DiagnosticCapture | null = null;
    // 带简介的模型回复可能复述简介，整块只保留摘要诊断。
    const capturesRaw = () => record.plotContextChars === undefined && recordHandle !== null && recordHandle.capturesRaw();
    let recordFinished = false;
    let finalRecord: TranslationBlockRecord | null = null;
    let interruption: string | undefined, failure: BlockFailure | undefined;
    let accumulator: LineAccumulator | undefined;
    let deadline: number | undefined, guard: number | undefined;
    let prepareDeadline: number | undefined;
    // 首行窗口按每次实际派发（含修复请求）重开；硬上限也从该次派发起算。
    let firstLineOpen = false, dispatchStartedAt = 0;
    let usageIdentity: { providerId: string; providerName: string | null; model: string } | null = null;
    let firstDispatchAt: number | null = null;
    let newlyTranslatedCues = 0;
    let resolveDone!: () => void, rejectDone!: (error: unknown) => void;
    // Chrome 111 不支持 Promise.withResolvers；沿用项目的事件 Promise 模式。
    const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
    const aborted = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    // 端口尚未 open 时也允许断开；保留一个被处理的拒绝供所有异步边界竞速。
    void aborted.catch(() => { /* 取消会由 execute 的竞速边界消费；open 前断开也必须处理此拒绝。 */ });
    const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);
    const missing = () => (block?.expectedIds ?? []).filter(id => !committed.has(id));
    /** 单次 start；迟到的 captureStart 由 finishRecord 补写同一 handle。 */
    function beginRecord(): Promise<DiagnosticCapture | null> {
      if (recordStart) return recordStart;
      recordStart = Promise.resolve()
        .then(() => deps.records.start(record))
        .then((handle) => { recordHandle = handle; return handle; }, () => { recordHandle = null; return null; })
        .finally(() => { recordStartSettled = true; });
      return recordStart;
    }
    /** 单次终结；start 未落地时只挂接，不阻塞终态，也不重复 finish。 */
    function finishRecord(): Promise<void> {
      if (recordFinished || !finalRecord) return Promise.resolve();
      if (!recordStartSettled) {
        void recordStart!.then(() => { void finishRecord().catch(() => { /* 迟到诊断写失败不改已发终态。 */ }); });
        return Promise.resolve();
      }
      if (!recordHandle) return Promise.resolve();
      recordFinished = true;
      if (capturesRaw()) {
        const allMismatches = glossaryRuntime?.allMismatches() ?? [];
        Object.assign(finalRecord, { input: block, requests, responses, fenceDrops, lineIds,
          accepted: [...acceptedText].map(([id, text]) => ({ id, text,
            ...(glossaryRuntime?.hasCueMismatches(id) ? { glossaryMismatches: glossaryRuntime.cueMismatchesFor(id) } : {}) })),
          ...(allMismatches.length ? { glossaryMismatches: allMismatches } : {}),
          acceptedIds: (block?.expectedIds ?? []).filter(id => committed.has(id)), missingIds: missing() });
      }
      return deps.records.finish(recordHandle, finalRecord);
    }
    function post(message: BlockAcceptedMessage | BlockActivityMessage | BlockCompletedMessage | BlockFailedMessage): void {
      if (!connected || interruption || finished || terminalSent) return;
      // 心跳与逐行接受都不是终态：后续仍必须允许 completed / failed 送出。
      terminalSent = message.type !== "block.accepted" && message.type !== "block.activity";
      try { port.postMessage(message); }
      catch { terminalSent = false; onDisconnect(); }
    }
    function stop(reason: string): void {
      interruption ??= reason;
      controller.abort(new Error(reason));
    }
    function timeout(reason: string): void {
      if (failure || interruption || finished) return;
      failure = new BlockFailure(reason);
      record.timeoutPhase = reason;
      controller.abort(failure);
    }
    function dispatched(pendingCount: number): void {
      clock.clearTimeout(prepareDeadline);
      clock.clearTimeout(deadline);
      clock.clearTimeout(guard);
      const at = clock.now();
      timing.dispatchedAt ??= at;
      dispatchStartedAt = at;
      firstLineOpen = true;
      record.stage = "dispatched";
      deadline = clock.setTimeout(() => timeout("first_line_timeout"), BLOCK_TIMEOUTS.firstLineMs);
      // 保护上界只按本次请求实际追问的行数推导；修复请求不会沿用首轮整块上界。
      guard = clock.setTimeout(() => timeout("guard_timeout"), BLOCK_TIMEOUTS.firstLineHardMs + BLOCK_TIMEOUTS.idleMs * Math.max(1, pendingCount));
    }
    /** 注释行只说明连接仍活着：未接受首行时续期首行截止，绝不越过本次派发的硬上限。 */
    function noteActivity(): void {
      timing.firstActivityAt ??= clock.now();
      timing.keepalives = (timing.keepalives ?? 0) + 1;
      if (!firstLineOpen) return;
      const next = Math.min(clock.now() + BLOCK_TIMEOUTS.firstLineMs, dispatchStartedAt + BLOCK_TIMEOUTS.firstLineHardMs);
      clock.clearTimeout(deadline);
      deadline = clock.setTimeout(() => timeout("first_line_timeout"), Math.max(0, next - clock.now()));
    }
    // 派发前每一步都可能永不 settle（Safari worker 回收、IndexedDB、同 URL 队列、initialize）：
    // 从端口被接受起只设一个总时限，记录保留超时那一刻停在哪个 stage。
    prepareDeadline = clock.setTimeout(() => {
      timeout("prepare_timeout");
      // open 从未到达时没有 execute 的 finally，这里补一次终态与记录。
      if (!started) { started = true; void finish(); }
    }, BLOCK_TIMEOUTS.prepareMs);
    async function finish(): Promise<void> {
      if (finished) return;
      clock.clearTimeout(prepareDeadline); clock.clearTimeout(deadline); clock.clearTimeout(guard);
      timing.completedAt = clock.now();
      for (const attempt of upstreamAttempts) if (attempt.kind !== "glossary") attempt.finishedAt ??= timing.completedAt;
      if (newlyTranslatedCues > 0 && usageIdentity && firstDispatchAt !== null) {
        void deps.usage?.recordTranslatedCues({ ...usageIdentity, at: firstDispatchAt, count: newlyTranslatedCues })
          .catch(() => { /* 用量统计失败不改变已提交译文或终态。 */ });
      }
      const state = accumulator?.getState();
      const repairRecord = repair.attempts || repair.skipped ? {
        attempts: repair.attempts, requestedIds: [...repair.requestedIds], missingBefore: [...repair.missingBefore],
        recoveredIds: repair.missingBefore.filter(id => committed.has(id)),
        ...(repair.skipped ? { skipped: repair.skipped } : {}), ...(repair.exhausted ? { exhausted: true } : {}),
      } : undefined;
      let lastAttempt: TranslationUpstreamAttempt | undefined;
      for (let index = upstreamAttempts.length - 1; index >= 0; index--) {
        if (upstreamAttempts[index]!.kind !== "glossary") { lastAttempt = upstreamAttempts[index]; break; }
      }
      if (lastAttempt?.usage.status === "pending") {
        lastAttempt.usage = { status: "missing" };
        if (interruption || record.timeoutPhase) lastAttempt.outcome = "cancelled";
      }
      Object.assign(record, { completedAt: timing.completedAt, timing, upstreamAttempts,
        counts: { ...state?.counts, expected: block?.expectedIds.length ?? 0, accepted: committed.size, missing: missing().length }, outOfOrder: state?.outOfOrder ?? 0,
        normalizedDropped, ...(repairRecord ? { repair: repairRecord } : {}),
        ...(glossaryRuntime?.mismatchSummary() ?? {}) });
      if (!capturesRaw()) {
        requests.length = responses.length = conflicts.length = 0;
        acceptedText.clear(); glossaryRuntime?.clearRawMismatches();
      }
      if (interruption) Object.assign(record, { outcome: "interrupted", reason: interruption, workerInterruption: interruption });
      else if (failure) Object.assign(record, { outcome: "failed", reason: failure.reason, classification: failure.classification });
      if (!interruption && failure) post({ ...activeFence, type: "block.failed", classification: failure.classification, reason: failure.reason, missingIds: missing(),
        ...(failure.retryAt === undefined ? {} : { retryAt: failure.retryAt }) } satisfies BlockFailedMessage);
      finished = true;
      port.onMessage.removeListener(onMessage); port.onDisconnect.removeListener(onDisconnect);
      if (connected) { connected = false; port.disconnect(); }
      finalRecord = { ...record };
      if (!recordStart) beginRecord();
      // 字幕终态及端口不等待补译；同一诊断记录稍后结清真实补译用量，不伪造完成时间。
      const glossaryCompletion = glossaryRuntime?.completionPromise();
      if (glossaryCompletion) {
        void glossaryCompletion.then(finishRecord).catch(() => { /* 后台诊断失败不改变字幕终态。 */ });
        resolveDone();
        return;
      }
      try {
        await finishRecord();
        resolveDone();
      } catch (error) { rejectDone(error); }
    }
    function onDisconnect(): void {
      connected = false;
      if (finished || terminalSent) return;
      stop("port_disconnected");
      if (!started) { started = true; void finish(); }
    }
    function onMessage(message: unknown): void {
      if (finished || interruption || terminalSent) return;
      if (!started) {
        started = true;
        if (validFence(message)) {
          activeFence = { contextKey: message.contextKey, generation: message.generation, planRevision: message.planRevision, blockId: message.blockId };
          Object.assign(record, activeFence);
        }
        if (!validOpen(message)) {
          failure = new BlockFailure("invalid_block");
          void finish(); return;
        }
        block = structuredClone({ ...message, contextBefore: projectContextBefore(message.contextBefore) });
        Object.assign(record, { blockId: block.blockId, contextKey: block.contextKey, generation: block.generation, planRevision: block.planRevision,
          expectedIds: block.expectedIds });
        void execute(block).catch(error => {
          if (interruption) return;
          failure ??= error instanceof BlockFailure ? error : error instanceof ProviderTransportError ?
            new BlockFailure(error.code, error.code === "context_changed" ? "transient" : "user_action") : new BlockFailure("network_error");
          controller.abort(failure);
        }).finally(finish);
      } else if (isRecord(message) && message.type === "block.cancel" && validFence(message) && typeof message.reason === "string") {
        if (!sameFence(block!, message)) {
          if (capturesRaw()) fenceDrops.push({ reason: "stale_event", fence: message });
          return;
        }
        stop(message.reason);
      } else {
        failure = new BlockFailure("invalid_block"); controller.abort(failure);
      }
    }
    async function execute(input: BlockOpenMessage): Promise<void> {
      record.stage = "read_settings";
      const settings = await wait(deps.readSettings(input));
      record.stage = "resolve_context";
      const context = await wait(deps.resolveContext(input));
      if (!isTranslationSourceVersion(context.sourceVersion)) throw new BlockFailure("invalid_block");
      async function verifyCurrentMedia(): Promise<void> {
        const live = await wait(deps.resolveContext(input));
        if (live.mediaId !== context.mediaId) throw new BlockFailure("context_changed");
        signal.throwIfAborted();
      }
      const playback = { ...context, sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage,
        styleGuide: settings.aiStyleGuide };
      const inferencePlaybackSignal = deps.inferencePlaybackSignal?.(input);
      const inferenceScope = inferencePlaybackSignal?.aborted ? undefined : { mediaId: context.mediaId,
        sourceTrackKey: context.sourceTrackKey, sourceVersion: context.sourceVersion, sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage };
      const provider = structuredClone(settings.provider), snapshot = providerSnapshot(provider);
      const limit = contextLimit(settings.aiContextCount);
      const contextBefore = limit === 0 ? [] : input.contextBefore.slice(-limit);
      const sourceTextById = new Map(input.items.map(item => [item.id, item.text]));
      record.stage = "identity";
      // 术语不参与缓存身份：用户编辑只影响后续新请求，不主动废弃已交付或已缓存的句子、产生付费重译。
      const identity = await wait(completeTranslationIdentity(playback, provider));
      Object.assign(record, { siteId: playback.mediaId.split(":")[0] ?? null, identity, mediaId: playback.mediaId, sourceTrackKey: playback.sourceTrackKey, sourceLanguage: playback.sourceLanguage,
        targetLanguage: playback.targetLanguage, subtitleRange: playback.subtitleRange, providerId: provider.id,
        providerName: typeof provider.name === "string" && provider.name.trim() ? provider.name.trim() : null,
        endpoint: identity.endpoint, apiKind: provider.apiKind ?? "chat_completions", model: String(provider.model) });
      usageIdentity = { providerId: provider.id, providerName: typeof provider.name === "string" ? provider.name.trim() || null : null, model: String(provider.model) };
      /**
       * 派发前复核：缓存身份字段与完整私有快照任一变化都不再复用这一次请求。
       * 凭证值与自定义头名值只在本闭包内比较，不写回请求、诊断或缓存身份。
       */
      async function checkDispatchSnapshot({ provider: current, aiStyleGuide, aiContextCount }: BlockSettings): Promise<void> {
        if (contextLimit(aiContextCount) !== limit) throw new BlockFailure("context_changed");
        const currentIdentity = await completeTranslationIdentity({ ...playback, styleGuide: aiStyleGuide }, current);
        if (input.identity.providerId !== currentIdentity.providerId || input.identity.model !== currentIdentity.model ||
          input.identity.modelParametersKey !== currentIdentity.modelParametersKey ||
          currentIdentity.styleGuideKey !== identity.styleGuideKey ||
          currentIdentity.endpoint !== identity.endpoint || currentIdentity.apiKind !== identity.apiKind) {
          throw new BlockFailure("context_changed");
        }
        const currentSnapshot: ProviderSnapshot = providerSnapshot(current);
        if (currentSnapshot.credential !== snapshot.credential || currentSnapshot.modelParametersKey !== snapshot.modelParametersKey ||
          currentSnapshot.headers.length !== snapshot.headers.length ||
          !currentSnapshot.headers.every((header, index) => header.name === snapshot.headers[index]!.name && header.value === snapshot.headers[index]!.value)) {
          throw new BlockFailure("context_changed");
        }
      }
      await checkDispatchSnapshot({ ...settings, provider });
      const endpoint = provider.endpoint ? String(provider.endpoint) : defaultEndpoint(provider.apiKind);
      if (!endpointMatchesApiKind(endpoint, provider.apiKind)) throw new BlockFailure("endpoint_invalid", "user_action");
      record.stage = "cache_prepare";
      const session = await wait(deps.cache.prepare(identity, () => !signal.aborted));
      accumulator = new LineAccumulator({ expectedIds: input.expectedIds, items: input.items, sourceLanguage: playback.sourceLanguage, targetLanguage: playback.targetLanguage });
      const expectedSet = new Set(input.expectedIds);
      // 冲突 id 已由缓存保留首文：修复请求重发只会再撞一次，不进入可修复集合。
      const unrepairable = new Set<string>();
      let wireLines = 0;
      async function consumeWire(line: string): Promise<void> {
        signal.throwIfAborted();
        wireLines++;
        const decision = accumulator!.accept(line);
        if (decision.kind !== "accepted") {
          if (capturesRaw()) lineIds[decision.kind]!.push(decision.id ?? "");
          return;
        }
        // 响应可能在导航后到达。写入前复核媒体，事务内继续使用现有取消检查。
        await verifyCurrentMedia();
        const sourceText = sourceTextById.get(decision.id!) ?? "";
        const cueHits = glossaryRuntime?.cueHitEvidence(sourceText);
        const result = await wait(session.commit({ identity, id: decision.id!, text: decision.text!,
          ...(cueHits ? { glossaryHits: cueHits } : {}), blockId: input.blockId,
          generation: input.generation, planRevision: input.planRevision, replaceExisting: input.replaceCachedCues }));
        signal.throwIfAborted();
        if (!result.ok) {
          if (result.reason === "conflict") {
            if (capturesRaw()) {
              conflicts.push({ id: decision.id!, text: decision.text!, existingText: result.existingText });
              record.conflicts = conflicts;
            }
            unrepairable.add(decision.id!);
            // 缓存已有首文：即便本次生成不同，也把它作为接受行回推，避免当前会话永久留空。
            const existing = typeof result.existingText === "string" && result.existingText.trim()
              ? result.existingText : decision.text!;
            committed.add(decision.id!);
            if (capturesRaw()) acceptedText.set(decision.id!, existing);
            firstLineOpen = false;
            timing.firstAcceptedAt ??= clock.now(); timing.lastAcceptedAt = clock.now();
            clock.clearTimeout(deadline);
            deadline = clock.setTimeout(() => timeout("idle_timeout"), BLOCK_TIMEOUTS.idleMs);
            await glossaryRuntime?.noteSeenLine(sourceText);
            const glossaryMismatches = glossaryRuntime?.noteMismatchLine(decision.id!, sourceText, existing);
            post({ ...activeFence, type: "block.accepted", id: decision.id!, text: existing, acceptedAt: clock.now(),
              ...(result.existingGlossaryHits ? { glossaryHits: result.existingGlossaryHits } : {}),
              ...(glossaryMismatches?.length ? { glossaryMismatches } : {}) } satisfies BlockAcceptedMessage);
            return;
          }
          throw new BlockFailure(result.reason);
        }
        committed.add(decision.id!);
        if (capturesRaw()) acceptedText.set(decision.id!, decision.text!);
        if (result.inserted === true || input.replaceCachedCues === true) newlyTranslatedCues++;
        firstLineOpen = false;
        timing.firstAcceptedAt ??= clock.now(); timing.lastAcceptedAt = clock.now();
        clock.clearTimeout(deadline);
        deadline = clock.setTimeout(() => timeout("idle_timeout"), BLOCK_TIMEOUTS.idleMs);
        await glossaryRuntime?.noteSeenLine(sourceText);
        const glossaryMismatches = glossaryRuntime?.noteMismatchLine(decision.id!, sourceText, decision.text!);
        const acceptedHits = result.glossaryHits ?? (result.inserted === true ? cueHits : undefined);
        post({ ...activeFence, type: "block.accepted", id: decision.id!, text: decision.text!, acceptedAt: clock.now(),
          ...(acceptedHits ? { glossaryHits: acceptedHits } : {}),
          ...(glossaryMismatches?.length ? { glossaryMismatches } : {}) } satisfies BlockAcceptedMessage);
      }
      async function consumeParsed(parsed: LineParserResult, drops: { value: number }): Promise<void> {
        for (const line of parsed.lines) {
          signal.throwIfAborted();
          const normalized = normalizeResponseLine(line, expectedSet);
          if (normalized.wire === null) { if (normalized.dropped) drops.value++; continue; }
          await consumeWire(normalized.wire);
        }
        if (parsed.terminated) throw new BlockFailure(parsed.reason!);
      }
      const streamMode = provider.streamMode ?? "auto";
      const apiKind = provider.apiKind ?? "chat_completions";
      let chatUsageUnsupported = false, usageFallbackPending = false;
      record.streamMode = streamMode;
      record.fallback = false;
      const baseInstruction = (withGlossary: boolean, speakerOnly: boolean, plot?: TranslationPlot): string =>
        `${LINE_PROMPT_CONTRACT}\n源语言：${input.sourceLanguage}\n目标语言：${input.targetLanguage}${settings.aiStyleGuide ? `\n${settings.aiStyleGuide}` : ""}${plot ? `\n${plot.instruction}` : ""}${withGlossary ? `\n${BLOCK_GLOSSARY_INSTRUCTION}` : ""}${speakerOnly ? "\nEntries marked speakerOnly apply only inside subtitle speaker labels." : ""}`;
      let plotSnapshot: TranslationPlot | null | undefined;
      // 修复沿用同一份块前上下文，已接受译文只占用剩余的上下文配额。
      const repairContextLimit = limit - contextBefore.length;
      const userPayloadFor = (items: readonly { id: string; text: string }[], repairMode: boolean) => ({
        sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage, contextBefore,
        items: items.map(({ id, text }) => ({ id, text })),
        ...(repairMode ? { acceptedTranslations: accumulator!.getState().accepted.slice(0, repairContextLimit)
          .map(({ id, text }) => ({ id, text })) } : {}),
      });
      const exceedsRequestLimit = (payload: unknown): boolean => UTF8_ENCODER.encode(JSON.stringify(payload)).byteLength > MAX_BLOCK_REQUEST_BYTES;
      const preparePayload = (items: readonly { id: string; text: string }[], repairMode: boolean) => {
        const payload = userPayloadFor(items, repairMode);
        return glossaryRuntime ? glossaryRuntime.preparePayload(payload, repairMode) : { payload, hits: [] as GlossaryHit[] };
      };
      function captureRequest(body: string): void {
        if (!capturesRaw()) return;
        const { headers } = buildProviderHeaders(snapshot.headers, { method: "POST", credential: snapshot.credential, userAgentTransport: "fetch" });
        requests.push({ endpoint, credential: snapshot.credential, customHeaders: snapshot.headers, headers, body,
          rawRequest: `POST ${endpoint} HTTP/1.1\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\r\n")}\r\n\r\n${body}` });
      }
      async function verifyGlossaryContext(): Promise<void> {
        const live = await deps.resolveContext(input);
        if (live.mediaId !== context.mediaId || live.sourceTrackKey !== context.sourceTrackKey || live.sourceVersion !== context.sourceVersion)
          throw new BlockFailure("context_changed");
        await checkDispatchSnapshot(await deps.readSettings(input));
        signal.throwIfAborted();
        inferencePlaybackSignal?.throwIfAborted();
      }
      glossaryRuntime = deps.glossary ? createBlockGlossaryRuntime({
        glossary: deps.glossary, transport: deps.transport, provider, endpoint, snapshot,
        mediaId: context.mediaId, sourceLanguage: input.sourceLanguage, targetLanguage: input.targetLanguage,
        contextBefore, scope: inferenceScope, playbackSignal: inferencePlaybackSignal, blockSignal: signal,
        clock, usage: deps.usage, capturesRaw, wait, verifyContext: verifyGlossaryContext,
        onCompletionAttempt: (attempt, body) => { upstreamAttempts.push(attempt); captureRequest(body); },
        onCompletionResponse: (response, body) => {
          if (capturesRaw()) responses.push({ status: response.status, statusText: response.statusText, headers: [...response.headers.entries()], body });
        },
      }) : undefined;
      /** 一次逻辑请求（含流式能力回退）；修复请求复用同一条逐行提交路径。 */
      async function requestAttempt(items: readonly { id: string; text: string }[], repairMode: boolean): Promise<void> {
        // 修复实际派发前发一次非终态心跳：首轮本身有 45 秒上界，只有修复需要额外续期。
        if (repairMode) post({ ...activeFence, type: "block.activity" as const, stage: "repair_dispatch" });
        // 已经为流式能力回退过的块不再消耗第二次回退：一个块总共只回退一次。
        let stream = record.fallback === true ? false : requestsStream(streamMode);
        let rawText = "";
        const drops = { value: 0 };
        while (true) {
          signal.throwIfAborted();
          let prepared = preparePayload(items, repairMode);
          const includeUsage = apiKind === "chat_completions" && stream && !chatUsageUnsupported;
          function buildBody(plot?: TranslationPlot): string {
            const speakerOnly = prepared.hits.some(hit => hit.variants.some(variant => [...variant].length === 1));
            const instruction = baseInstruction(prepared.hits.length > 0, speakerOnly, plot);
            return buildProviderRequestBody({ apiKind, model: String(provider.model),
              systemInstruction: repairMode
                ? `${instruction}\n本次是修复请求：只输出仍缺失 id 的行（${items.map(({ id }) => id).join("、")}），不要重复已接受的 id，不要解释或包装。`
                : instruction,
              userPayload: prepared.payload, stream, includeUsage, parameters: provider.modelParameters });
          }
          let body = buildBody(), plotCharacters: number | undefined;
          if (exceedsRequestLimit(prepared.payload)) {
            // 首轮超限是块合同失败；修复请求超限只放弃修复，保留 partial。
            if (repairMode) { repair.skipped = "payload_too_large"; return; }
            throw new BlockFailure("invalid_block");
          }
          const attempt: TranslationUpstreamAttempt = {
            kind: repairMode ? "repair" : record.fallback === true ? "stream_fallback" : "initial",
            startedAt: clock.now(), itemCount: items.length, stream, dispatched: false, outcome: "pending", usage: { status: "pending" },
            ...(usageFallbackPending ? { compatibilityFallback: "chat_usage" } : {}),
          };
          let usageRecorded = false;
          const recordAttemptUsage = () => {
            if (attempt.dispatched) attempt.finishedAt ??= clock.now();
            if (usageRecorded || !attempt.dispatched || attempt.usage.status !== "reported" || !usageIdentity) return;
            usageRecorded = true;
            void deps.usage?.recordUsage({ ...usageIdentity, at: attempt.dispatchedAt ?? attempt.startedAt, usage: attempt.usage })
              .catch(() => { /* usage 统计失败不改变翻译结果。 */ });
          };
          usageFallbackPending = false;
          let response: Response;
          try {
            const options: ProviderRequestOptions = { body, signal, retry: false, lane: "translation",
              onStage: stage => { record.stage = stage; },
              beforeDispatch: async () => {
                record.stage = "before_dispatch";
                await wait(beginRecord());
                const current = await wait(deps.readSettings(input));
                await checkDispatchSnapshot(current);
                // 排队后读取当前有效术语：编辑、删除或关闭只重建正文，不把术语变化当成普通翻译失败。
                if (glossaryRuntime) {
                  await glossaryRuntime.refresh(input.items, repairMode);
                  // 关闭或未命中时保留已构造的普通请求，不重复构造/序列化同一正文。
                  if (prepared.hits.length || glossaryRuntime.hasTargetedHits()) {
                    prepared = preparePayload(items, repairMode);
                    if (exceedsRequestLimit(prepared.payload)) throw new BlockFailure(repairMode ? "payload_too_large" : "invalid_block");
                    body = buildBody(); options.body = body;
                  }
                }
                // transport 已取得派发槽，此后只剩同步派发逻辑。
                await verifyCurrentMedia();
                if (!repairMode && current.aiGlossaryPlotEnabled === true && context.mediaId.startsWith("netflix:")) {
                  const ready = deps.plot?.({ mediaId: context.mediaId, contextKey: input.contextKey,
                    targetLanguage: input.targetLanguage, workId: glossaryRuntime?.workId() ?? "" });
                  if (plotSnapshot === undefined) plotSnapshot = ready ?? null;
                  if (ready && ready === plotSnapshot) {
                    const contextualBody = buildBody(ready);
                    if (UTF8_ENCODER.encode(contextualBody).byteLength <= MAX_BLOCK_REQUEST_BYTES) {
                      body = contextualBody;
                      options.body = body;
                      plotCharacters = ready.characters;
                    }
                  }
                } else if (!repairMode) plotSnapshot = null;
              },
              onDispatch: () => {
                attempt.dispatched = true;
                attempt.dispatchedAt = clock.now();
                attempt.outcome = "awaiting_response";
                upstreamAttempts.push(attempt);
                glossaryRuntime?.onDispatch(prepared.hits, repairMode, items);
                if (plotCharacters !== undefined) record.plotContextChars = plotCharacters;
                captureRequest(body);
                dispatched(items.length); if (repairMode) timing.repairDispatchedAt ??= clock.now();
                if (usageIdentity) {
                  firstDispatchAt ??= attempt.dispatchedAt;
                  void deps.usage?.recordDispatch({ ...usageIdentity, at: attempt.dispatchedAt })
                    .catch(() => { /* 统计存储失败不得阻止 provider 请求。 */ });
                }
              },
            };
            response = await wait(deps.transport.request(endpoint, "POST", snapshot, options));
          } catch (error) {
            if (repairMode && error instanceof BlockFailure && error.reason === "payload_too_large") {
              repair.skipped = "payload_too_large"; return;
            }
            attempt.outcome = signal.aborted ? "cancelled" : "transport_error";
            attempt.errorCode = error instanceof ProviderTransportError ? error.code : "network_error";
            recordAttemptUsage();
            throw error;
          }
          attempt.status = response.status;
          attempt.outcome = response.ok ? "http_success" : "http_error";
          const captured: CapturedResponse | null = capturesRaw()
            ? { status: response.status, statusText: response.statusText, headers: [...response.headers.entries()], body: "" }
            : null;
          if (captured) responses.push(captured);
          const observed = observeBody(response, signal, captured, capturesRaw);
          record.actualStreaming = stream;
          if (!response.ok || !stream) {
            const raw = await wait(new Response(observed.body).text());
            if (!response.ok) {
              attempt.usage = { status: "missing" };
              recordAttemptUsage();
              if (rejectsChatUsageOption({ apiKind, status: response.status, body: raw, stream, included: includeUsage })) {
                chatUsageUnsupported = true;
                usageFallbackPending = true;
                continue;
              }
              if (record.fallback !== true && shouldFallbackToNonStreaming({ streamMode, status: response.status, body: raw, receivedDelta: false })) {
                stream = false; record.fallback = true; continue;
              }
              const code = classifyProviderError(response.status, raw);
              throw new BlockFailure(code, code === "rate_limit" ? "rate_limit" : code === "unavailable" ? "transient" : "user_action",
                code === "rate_limit" ? clock.now() + parseRetryAfterMs(response.headers.get("Retry-After"), clock.now()) : undefined);
            }
            const completion = extractCompletionText(apiKind, raw);
            attempt.usage = completion.usage ? { status: "reported", ...completion.usage } : { status: "missing" };
            recordAttemptUsage();
            // 空正文是格式偏差，留给有界修复请求；非 JSON 正文仍是协议失败。
            if (!completion.ok) {
              if (completion.reason === "missing_text") return;
              throw new BlockFailure(completion.reason);
            }
            const normalized = normalizeResponseText(completion.text, expectedSet);
            normalizedDropped += normalized.dropped;
            for (const line of normalized.lines) await consumeWire(line);
            return;
          }
          if (!/^text\/event-stream(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
            const reader = observed.body.getReader();
            try {
              while (!(await wait(reader.read())).done) { /* 只消费字节以执行响应上限。 */ }
            } finally { reader.releaseLock(); }
            recordAttemptUsage();
            throw new BlockFailure("non_sse_response");
          }
          const parser = new IncrementalLineParser();
          const before = wireLines;
          try {
            for await (const event of readStreamEvents(observed.body, apiKind, signal)) {
              signal.throwIfAborted();
              if (event.kind === "activity") { noteActivity(); continue; }
              if (event.kind === "usage") { attempt.usage = { status: "reported", ...event.usage }; continue; }
              if (event.kind === "delta") {
                timing.firstDeltaAt ??= clock.now();
                if (wireLines === before) rawText += event.text;
                await consumeParsed(parser.push(event.text), drops);
                if (wireLines !== before) rawText = "";
              } else if (event.kind === "failed") { record.sseEnd = event.reason; throw new BlockFailure(observed.oversize ? "response_oversize" : event.reason); }
              else {
                if (event.usage) attempt.usage = { status: "reported", ...event.usage };
                else if (attempt.usage.status === "pending") attempt.usage = { status: "missing" };
                record.sseEnd = "completed"; await consumeParsed(parser.finish(), drops);
              }
            }
          } catch (error) {
            recordAttemptUsage();
            throw error;
          }
          recordAttemptUsage();
          signal.throwIfAborted();
          if (wireLines === before && rawText.trim()) {
            // 逐行没有任何产出：流式正文可能整体是围栏 JSON，用完整正文再归一一次。
            const normalized = normalizeResponseText(rawText, expectedSet);
            normalizedDropped += normalized.dropped;
            for (const line of normalized.lines) await consumeWire(line);
          } else {
            normalizedDropped += drops.value;
          }
          return;
        }
      }
      // 只读本地术语；缺名补译仅在普通请求实际派发后后台启动。
      if (glossaryRuntime) await glossaryRuntime.refresh(input.items, false);
      const repairableMissing = (): string[] => input.expectedIds.filter(id => !committed.has(id) && !unrepairable.has(id));
      let attempt = 0;
      let repairIds: string[] = [];
      let items = input.items;
      for (;;) {
        signal.throwIfAborted();
        const repairMode = attempt > 0;
        if (repairMode) {
          repair.attempts++;
          if (capturesRaw()) {
            repair.requestedIds = repairIds;
            repair.missingBefore = repairIds;
          }
          // 修复准备同样可能持续到接近看门狗上限：先报阶段，再进入派发前时限。
          post({ ...activeFence, type: "block.activity" as const, stage: "repair_prepare" });
          // 修复请求重新受派发前总时限约束；派发后由 dispatched 换成首行/行间/保护上界。
          record.stage = "repair_prepare";
          prepareDeadline = clock.setTimeout(() => timeout("prepare_timeout"), BLOCK_TIMEOUTS.prepareMs);
        }
        await requestAttempt(items, repairMode);
        clock.clearTimeout(deadline); clock.clearTimeout(guard);
        repairIds = repairableMissing();
        if (!repairIds.length) break;
        if (attempt >= BLOCK_REPAIR_LIMITS.maxRepairAttempts) { repair.exhausted = true; break; }
        const remaining = new Set(repairIds);
        items = input.items.filter(({ id }) => remaining.has(id));
        if (exceedsRequestLimit(preparePayload(items, true).payload)) { repair.skipped = "payload_too_large"; break; }
        attempt++;
      }
      record.outcome = missing().length ? "partial" : "completed";
      post({ ...activeFence, type: "block.completed", acceptedIds: input.expectedIds.filter(id => committed.has(id)), missingIds: missing(), timing: { ...timing, completedAt: clock.now() } } satisfies BlockCompletedMessage);
    }
    port.onMessage.addListener(onMessage); port.onDisconnect.addListener(onDisconnect);
    return done;
  }
  return { runBlockPort };
}
