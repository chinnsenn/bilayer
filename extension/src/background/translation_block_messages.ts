/**
 * [INPUT]: WebExtension 消息、标签页、后台播放身份核验与可选本地术语服务。
 * [OUTPUT]: 绑定顶帧的翻译块会话、实时播放身份复核与当前有效术语依赖。
 * [POS]: 后台翻译块消息入口，衔接执行器与浏览器标签页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { createTranslationBlockExecutor, type PortLike } from "./translation_block_executor";
import { createTranslationBlockRecord, type BlockDiagnosticCapture } from "./translation_block_record";
import { ProviderTransportError } from "./provider_headers_transport";
import type { BackgroundSettings, Provider } from "./background_settings";
import type { ProviderService } from "./provider_service";
import type { TranslationCacheCommitService } from "./translation_cache_commit";
import type { Sender } from "./sender_context";
import { TRANSLATION_BLOCK_EVENT } from "../translationBlockContract";
import type { BlockOpenMessage } from "../translationBlockContract";
import { isRecord } from "./types";
import { systemClock } from "../systemClock";
import type { DailyUsageRecorder } from "./daily_usage_store";
import { siteForUrl } from "../siteRegistry";
import type { GlossaryService } from "./glossary_service";
import type { TranslationPlotContext } from "./translation_plot_context";
import type { ProviderHealthStore } from "./provider_health_store";

export interface TranslationBlockMessagesDeps {
  runtime: typeof chrome;
  settings: BackgroundSettings;
  provider: Pick<ProviderService, "configurationFailure" | "hasPermission" | "transport">;
  cache: Pick<TranslationCacheCommitService, "prepare">;
  diagnostics: BlockDiagnosticCapture;
  isContentSender(sender: Sender): boolean;
  /** 复用旧批次核验：content 自报的媒体身份必须等于 sender 当前播放页证明出的规范身份。 */
  verifyPlaybackMediaId(sender: Sender, mediaId: unknown, contextKey: unknown): Promise<string>;
  usage?: DailyUsageRecorder;
  glossary?: GlossaryService;
  plot?: TranslationPlotContext;
  health?: ProviderHealthStore;
}
interface MessagePort extends PortLike { receive(message: unknown): void }
export function createTranslationBlockMessages({ runtime, settings, provider, cache, diagnostics, isContentSender, verifyPlaybackMediaId, usage, glossary, plot, health }: TranslationBlockMessagesDeps) {
  const records = createTranslationBlockRecord(diagnostics);
  const ports = new Map<number, Map<string, MessagePort>>();
  const inferenceScopes = new Map<number, { contextKey: string; key: string; ordinal: number; controller: AbortController }>();
  let blockOrdinal = 0;
  const cancelled = AbortSignal.abort();
  runtime.tabs?.onRemoved?.addListener(tabId => {
    inferenceScopes.get(tabId)?.controller.abort();
    inferenceScopes.delete(tabId);
  });
  runtime.tabs?.onUpdated?.addListener((tabId, changes) => {
    const current = inferenceScopes.get(tabId);
    if (changes.url && current && siteForUrl(changes.url)?.contextKey !== current.contextKey) current.controller.abort();
  });

  function handle(raw: unknown, sender: Sender): { ok: boolean; reason?: string } {
    const reason = !sender || sender.id !== runtime.runtime.id ? "sender_id"
      : sender.frameId !== 0 ? "frame"
        : !Number.isSafeInteger(sender.tab?.id) ? "tab"
          : !isContentSender(sender) ? "content_sender" : null;
    if (reason) {
      const at = Date.now();
      const rejected = { at, completedAt: at, blockId: "", outcome: "rejected", reason, sender: sender ?? null };
      void records.start(rejected)
        .then((handle) => handle ? records.finish(handle, rejected) : undefined)
        .catch(() => { /* 拒绝诊断失败不改变同步拒绝结果。 */ });
      return { ok: false, reason };
    }
    // 信任边界只校验载体字段；块正文与 fence 继续由原执行器校验。
    if (!isRecord(raw) || typeof raw.blockId !== "string" || !raw.blockId
      || (raw.type !== "block.open" && raw.type !== "block.cancel" && raw.type !== "block.abandon")) {
      return { ok: false, reason: "invalid_message" };
    }
    const tabId = sender.tab!.id!;
    const blockId = raw.blockId;
    let blocks = ports.get(tabId);
    const existing = blocks?.get(blockId);
    if (raw.type !== "block.open") {
      if (!existing) return { ok: false, reason: "unknown_block" };
      if (raw.type === "block.abandon") existing.disconnect();
      else existing.receive(raw);
      return { ok: true };
    }
    if (existing) return { ok: false, reason: "duplicate_block" };
    const ordinal = ++blockOrdinal;
    if (!blocks) { blocks = new Map(); ports.set(tabId, blocks); }
    const messages = new Set<(message: unknown) => void>();
    const disconnected = new Set<() => void>();
    let closed = false;
    async function deliver(message: unknown): Promise<void> {
      await runtime.tabs.sendMessage(tabId, { type: TRANSLATION_BLOCK_EVENT, message }, { frameId: 0 });
    }
    const port: MessagePort = {
      receive(message) { for (const listener of messages) listener(message); },
      postMessage(message) {
        void deliver(message).catch(() => port.disconnect());
      },
      onMessage: { addListener: listener => { messages.add(listener); }, removeListener: listener => { messages.delete(listener); } },
      onDisconnect: { addListener: listener => { disconnected.add(listener); }, removeListener: listener => { disconnected.delete(listener); } },
      disconnect() {
        if (closed) return;
        closed = true;
        blocks.delete(blockId);
        if (!blocks.size) ports.delete(tabId);
        for (const listener of disconnected) listener();
      },
    };
    blocks.set(blockId, port);
    async function readSettings(): Promise<{ provider: Provider; aiStyleGuide: string; aiContextCount: unknown; aiGlossaryPlotEnabled: boolean }> {
      const { provider: current, aiStyleGuide, stored } = await settings.readTranslation();
      const failure = provider.configurationFailure(current, stored);
      if (!current || failure) throw new ProviderTransportError("configuration");
      if (current.endpoint && !(await provider.hasPermission(String(current.endpoint)))) {
        throw new ProviderTransportError("permission_denied");
      }
      return { provider: current, aiStyleGuide, aiContextCount: stored.aiContextCount,
        aiGlossaryPlotEnabled: stored.aiGlossaryEnabled === true && stored.aiGlossaryPlotEnabled === true };
    }
    let verifiedMediaId = "";
    async function resolveContext(block: BlockOpenMessage): Promise<{ mediaId: string; sourceTrackKey: string; sourceVersion: string; subtitleRange: Exclude<BlockOpenMessage["subtitleRange"], undefined> | null }> {
      if (verifiedMediaId && typeof runtime.tabs.get === "function") {
        // 初次核验已绑定规范媒体；后续只读实时路由，避免 Bilibili 每行重复请求 pagelist。
        let tab: chrome.tabs.Tab;
        try { tab = await runtime.tabs.get(tabId); }
        catch { throw new ProviderTransportError("context_changed"); }
        const route = siteForUrl(tab?.url);
        if (!tab || tab.incognito || tab.pendingUrl || !route?.isPlaybackPage || route.contextKey !== block.contextKey) {
          throw new ProviderTransportError("context_changed");
        }
      } else {
        verifiedMediaId = await verifyPlaybackMediaId(sender, block.mediaId, block.contextKey);
        if (!verifiedMediaId) throw new ProviderTransportError("context_changed");
      }
      return { mediaId: verifiedMediaId, sourceTrackKey: block.sourceTrackKey, sourceVersion: block.sourceVersion, subtitleRange: block.subtitleRange ?? null };
    }
    function inferencePlaybackSignal(block: BlockOpenMessage): AbortSignal {
      if (sender.tab?.incognito) return cancelled;
      const key = JSON.stringify([block.contextKey, verifiedMediaId, block.sourceTrackKey, block.sourceVersion,
        block.sourceLanguage, block.targetLanguage, block.generation]);
      const current = inferenceScopes.get(tabId);
      if (current?.key === key && !current.controller.signal.aborted) {
        current.ordinal = Math.max(current.ordinal, ordinal);
        return current.controller.signal;
      }
      if (current && current.ordinal >= ordinal) return cancelled;
      current?.controller.abort();
      const controller = new AbortController();
      inferenceScopes.set(tabId, { contextKey: block.contextKey, key, ordinal, controller });
      return controller.signal;
    }
    void createTranslationBlockExecutor({ readSettings, resolveContext, transport: provider.transport, cache, records,
      usage, glossary, health, inferencePlaybackSignal, clock: systemClock,
      ...(plot && !sender.tab?.incognito ? { plot: input => plot.read({ ...input, tabId }) } : {}) }).runBlockPort(port);
    port.receive(raw);
    return { ok: true };
  }
  return { handle };
}
