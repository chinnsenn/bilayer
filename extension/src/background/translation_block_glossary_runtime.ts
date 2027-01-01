// [INPUT]: 已授权块术语读取、块正文与前文、派发快照核验与可选补译/推断服务。
// [OUTPUT]: 有界术语命中、 payload 拼装、冻结状态、观看记录、软检查与逐句命中证据。
// [POS]: 翻译块执行器的术语生命周期协作者，隔离术语逻辑与主传输状态机。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossaryMismatch } from "../diagnosticsTypes";
import type { GlossaryCueHitEvidence, GlossaryView } from "../glossary";
import type { BlockContextBeforeItem } from "../translationBlockContract";
import { MAX_BLOCK_REQUEST_BYTES } from "../translationBlockLimits";
import type { Provider } from "./background_settings";
import type { DailyUsageRecorder } from "./daily_usage_store";
import type { InferenceScope } from "./glossary_inference_evidence";
import type { GlossaryService } from "./glossary_service";
import type { ProviderSnapshot, ProviderTransport } from "./provider_headers_transport";
import type { ProviderHealthStore } from "./provider_health_store";
import {
  BLOCK_GLOSSARY_LIMITS,
  blockGlossaryPayload,
  checkGlossaryLine,
  completeBlockGlossaryTargets,
  matchBlockGlossary,
  matchedGlossaryEntityIds,
  readBlockGlossary,
  type GlossaryHit,
} from "./translation_block_glossary";
import { requestGlossaryCompletion } from "./translation_glossary_completion";
import { inferGlossaryFromBlock } from "./translation_glossary_inference";

const UTF8_ENCODER = new TextEncoder();

interface Clock {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): number;
  clearTimeout(handle: number | undefined): void;
}

export interface BlockGlossaryRuntimeDeps {
  glossary?: GlossaryService;
  transport: Pick<ProviderTransport, "request">;
  provider: Provider;
  endpoint: string;
  snapshot: ProviderSnapshot;
  mediaId: string;
  sourceLanguage: string;
  targetLanguage: string;
  contextBefore: readonly BlockContextBeforeItem[];
  scope?: InferenceScope;
  playbackSignal?: AbortSignal;
  blockSignal: AbortSignal;
  clock: Clock;
  usage?: DailyUsageRecorder;
  health?: ProviderHealthStore;
  capturesRaw(): boolean;
  wait<T>(work: Promise<T>): Promise<T>;
  verifyContext(): Promise<void>;
  onCompletionAttempt(attempt: Parameters<Parameters<typeof requestGlossaryCompletion>[0]["onDispatch"]>[0], body: string): void;
  onCompletionResponse(response: Response, body: string): void;
}

export function createBlockGlossaryRuntime(deps: BlockGlossaryRuntimeDeps) {
  let glossaryHits: GlossaryHit[] = [];
  let dispatchedGlossaryHits: readonly GlossaryHit[] = [];
  let glossarySeenHits: GlossaryHit[] = [];
  let dispatchedSeenHits: readonly GlossaryHit[] = [];
  let glossarySeenView: GlossaryView | undefined;
  let dispatchedSeenView: GlossaryView | undefined;
  let glossaryWorkId = "";
  let dispatchedSeenWorkId = "";
  let initialGlossaryWorkId: string | undefined;
  let initialGlossaryIds: Set<string> | undefined;
  let initialSeenIds: Set<string> | undefined;
  let glossaryCompletion: Promise<void> | undefined;
  let inferenceStarted = false;

  const cueGlossaryMismatches = new Map<string, readonly GlossaryMismatch[]>();
  const glossaryMismatchCueIds = new Set<string>();
  let glossaryMismatchCount = 0;

  const currentScope = () => deps.playbackSignal?.aborted ? undefined : deps.scope;

  async function refresh(items: readonly { id: string; text: string }[], repairMode: boolean): Promise<void> {
    if (!deps.glossary) return;
    const view = await deps.wait(readBlockGlossary(
      deps.glossary,
      deps.mediaId,
      deps.sourceLanguage,
      deps.targetLanguage,
      deps.clock,
      currentScope(),
    ));
    glossaryWorkId = view.workId;
    glossarySeenView = view;
    const seenView = repairMode ? { ...view, entries: view.entries.filter(entry => initialSeenIds?.has(entry.entityId)) } : view;
    glossarySeenHits = repairMode && glossaryWorkId !== initialGlossaryWorkId
      ? []
      : matchBlockGlossary(seenView, deps.sourceLanguage, deps.targetLanguage, items, deps.contextBefore);
    if (repairMode && (glossaryWorkId !== initialGlossaryWorkId || !initialGlossaryIds?.size)) {
      glossaryHits = [];
      return;
    }
    // 先限制原命中实体，再匹配/限额，避免新自动项或新用户项挤掉本块修复的原命中。
    const currentView = repairMode ? { ...view, entries: view.entries.filter(entry => initialGlossaryIds!.has(entry.entityId)) } : view;
    glossaryHits = repairMode
      ? matchBlockGlossary(currentView, deps.sourceLanguage, deps.targetLanguage, items, deps.contextBefore)
      : glossarySeenHits;
  }

  function preparePayload<T extends { acceptedTranslations?: Array<{ id: string; text: string }> }>(payload: T, repairMode: boolean) {
    const candidates = glossaryHits.filter(hit => hit.target);
    if (!candidates.length) return { payload, hits: [] as GlossaryHit[] };
    const pairs = blockGlossaryPayload(candidates);
    const pairBytes = pairs.map(pair => UTF8_ENCODER.encode(JSON.stringify(pair)).byteLength);
    let bytes = UTF8_ENCODER.encode(JSON.stringify(payload)).byteLength;
    const overhead = 14; // ,"glossary":[] 的 UTF-8 字节数，不改变原有字段顺序。
    const fullBytes = pairBytes.reduce((sum, size) => sum + size, overhead + Math.max(0, pairs.length - 1));
    // 修复沿用原命中：可选的已接受句上下文先让位，不因额外术语拒绝普通翻译。
    if (repairMode) {
      while (payload.acceptedTranslations?.length && bytes + fullBytes > MAX_BLOCK_REQUEST_BYTES) {
        payload.acceptedTranslations.pop();
        bytes = UTF8_ENCODER.encode(JSON.stringify(payload)).byteLength;
      }
      if (bytes + fullBytes > MAX_BLOCK_REQUEST_BYTES && payload.acceptedTranslations) {
        delete payload.acceptedTranslations;
        bytes = UTF8_ENCODER.encode(JSON.stringify(payload)).byteLength;
      }
    }
    const selected: typeof pairs = [];
    const hits: GlossaryHit[] = [];
    for (const [index, pair] of pairs.entries()) {
      const extra = pairBytes[index]! + (selected.length ? 1 : overhead);
      if (bytes + extra > MAX_BLOCK_REQUEST_BYTES) continue;
      bytes += extra;
      selected.push(pair);
      hits.push(candidates[index]!);
    }
    return { payload: { ...payload, ...(selected.length ? { glossary: selected } : {}) }, hits };
  }

  function startTargets(view: GlossaryView | undefined, hits: readonly GlossaryHit[], items: readonly { id: string; text: string }[]): void {
    const glossary = deps.glossary;
    if (glossaryCompletion || !glossary || !view || !hits.some(hit => !hit.target && !hit.userTarget)) return;
    // 延后到普通请求已经获得派发槽；不等待本地重读、名称请求或写回。
    glossaryCompletion = Promise.resolve().then(() => completeBlockGlossaryTargets(
      glossary,
      view,
      hits,
      deps.mediaId,
      deps.sourceLanguage,
      deps.targetLanguage,
      deps.clock,
      (missing, completionSignal) => requestGlossaryCompletion({
        glossary,
        transport: deps.transport,
        provider: deps.provider,
        endpoint: deps.endpoint,
        snapshot: deps.snapshot,
        workId: view.workId,
        originalView: view,
        mediaId: deps.mediaId,
        sourceLanguage: deps.sourceLanguage,
        targetLanguage: deps.targetLanguage,
        items,
        contextBefore: deps.contextBefore,
        missing,
        signal: completionSignal,
        clock: deps.clock,
        usage: deps.usage,
        health: deps.health,
        scope: currentScope(),
        beforeDispatch: deps.verifyContext,
        verifyContext: deps.verifyContext,
        onDispatch: deps.onCompletionAttempt,
        onResponse: deps.onCompletionResponse,
      }),
      deps.blockSignal,
      deps.verifyContext,
      currentScope(),
    )).catch(() => { /* 补译失败不改变普通翻译。 */ });
  }

  function startInference(view: GlossaryView | undefined, items: readonly { id: string; text: string }[]): void {
    const glossary = deps.glossary;
    const scope = deps.scope;
    if (inferenceStarted || !glossary?.inferenceGate || !view?.workId || !scope) return;
    inferenceStarted = true;
    void Promise.resolve().then(() => inferGlossaryFromBlock({
      glossary,
      originalView: view,
      scope,
      targetLanguage: deps.targetLanguage,
      cues: items,
      transport: deps.transport,
      provider: deps.provider,
      endpoint: deps.endpoint,
      snapshot: deps.snapshot,
      usage: deps.usage,
      health: deps.health,
      clock: deps.clock,
      blockSignal: deps.blockSignal,
      playbackSignal: deps.playbackSignal,
      verifyContext: deps.verifyContext,
    })).catch(() => { /* 推断独立于字幕派发和诊断。 */ });
  }

  function onDispatch(preparedHits: readonly GlossaryHit[], repairMode: boolean, items: readonly { id: string; text: string }[]): void {
    dispatchedGlossaryHits = preparedHits;
    dispatchedSeenHits = glossarySeenHits;
    dispatchedSeenWorkId = glossaryWorkId;
    dispatchedSeenView = glossarySeenView;
    if (!repairMode && initialGlossaryIds === undefined) {
      initialGlossaryIds = new Set(preparedHits.map(hit => hit.entityId));
      initialGlossaryWorkId = glossaryWorkId;
      initialSeenIds = new Set(glossarySeenHits.map(hit => hit.entityId));
    }
    if (!repairMode) {
      startTargets(dispatchedSeenView, dispatchedSeenHits, items);
      startInference(dispatchedSeenView, items);
    }
  }

  function cueHitEvidence(sourceText: string): GlossaryCueHitEvidence | undefined {
    if (!dispatchedSeenWorkId) return undefined;
    return {
      workId: dispatchedSeenWorkId,
      entityIds: matchedGlossaryEntityIds(dispatchedSeenHits, sourceText, deps.sourceLanguage),
    };
  }

  async function noteSeenLine(sourceText: string): Promise<void> {
    if (!deps.glossary?.markSeen || !dispatchedSeenHits.length) return;
    const entityIds = matchedGlossaryEntityIds(dispatchedSeenHits, sourceText, deps.sourceLanguage);
    if (!entityIds.length) return;
    let timer: number | undefined;
    try {
      await deps.wait(Promise.race([
        deps.glossary.markSeen(deps.mediaId, dispatchedSeenWorkId, deps.sourceLanguage, deps.targetLanguage, entityIds, deps.clock.now(), dispatchedSeenView),
        new Promise<void>(resolve => { timer = deps.clock.setTimeout(resolve, BLOCK_GLOSSARY_LIMITS.readMs); }),
      ]));
    } catch { /* 观看记录不改变已经提交的译文。 */ }
    finally { deps.clock.clearTimeout(timer); }
    deps.blockSignal.throwIfAborted();
  }

  function noteMismatchLine(id: string, sourceText: string, text: string): readonly GlossaryMismatch[] | undefined {
    if (!dispatchedGlossaryHits.length) return undefined;
    const mismatches = checkGlossaryLine(dispatchedGlossaryHits, id, sourceText, text, deps.sourceLanguage, deps.targetLanguage);
    if (mismatches.length) {
      glossaryMismatchCount += mismatches.length;
      glossaryMismatchCueIds.add(id);
      if (deps.capturesRaw()) cueGlossaryMismatches.set(id, mismatches);
    }
    return mismatches;
  }

  return {
    workId: () => glossaryWorkId,
    hasTargetedHits: () => glossaryHits.some(hit => hit.target),
    completionPromise: () => glossaryCompletion,
    refresh,
    preparePayload,
    onDispatch,
    cueHitEvidence,
    noteSeenLine,
    noteMismatchLine,
    cueMismatchesFor: (id: string) => cueGlossaryMismatches.get(id),
    hasCueMismatches: (id: string) => cueGlossaryMismatches.has(id),
    allMismatches: () => [...cueGlossaryMismatches.values()].flat(),
    mismatchSummary: () => glossaryMismatchCount
      ? { glossaryMismatchCount, glossaryMismatchCueIds: [...glossaryMismatchCueIds] }
      : {},
    clearRawMismatches: () => cueGlossaryMismatches.clear(),
  };
}
