/**
 * [INPUT]: WebExtension runtime API 与共享后台消息合同。
 * [OUTPUT]: 提供 UI 后台调用、诊断/术语抽屉授权与本地术语导航。
 * [POS]: UI 通过此适配器调用后台，覆盖 Promise 与回调式 API。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { DiagnosticsFilter, DiagnosticExportRequest, DiagnosticsChanged, DiagnosticDrawerSelection, DailyUsageRow, LiveTranslationCuePreview, PlaybackDiagnosticsState } from "../../../extension/src/diagnosticsTypes";
export type { PlaybackDiagnosticsState } from "../../../extension/src/diagnosticsTypes";
import type { ExportedProvider, SettingsImportCommitResult, SettingsImportPatch } from "../../../extension/src/settingsTransfer";
import type { ProviderMutation, ProviderMutationResult, ProviderRequestTarget, SettingsTab, TmdbCredentialOperation, TmdbCredentialResult } from "../../../extension/src/settingsTypes";
export type { DiagnosticsFilter } from "../../../extension/src/diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../../../extension/src/glossary";
export type { GlossaryDrawerSelection } from "../../../extension/src/glossary";
import { isProviderHealthSnapshot, PROVIDER_HEALTH_CHANGED, type ProviderHealthSnapshot } from "../../../extension/src/providerHealth";
export type { ProviderHealthEntry, ProviderHealthSnapshot } from "../../../extension/src/providerHealth";

/* ===== 回包类型：只描述页面实际读取的字段，其余保持开放 ===== */
export interface BackgroundResult {
  ok: boolean;
  errorCode?: string;
  error?: string;
  /** 连接测试失败时的 HTTP 状态与有界响应摘录（不含请求头与凭证）。 */
  status?: number;
  detail?: string;
  /** 原始正文总字符数；大于 detail.length 时摘录已截断。 */
  detailTotal?: number;
  /** 探测失败时模型已产出的助手文本与总长度。 */
  text?: string;
  textLength?: number;
  requestCount?: number;
  [field: string]: unknown;
}
export interface DailyUsageResult extends BackgroundResult { rows?: DailyUsageRow[] }

/** 后台 verifiedSettingsSource 的回包：设置页从哪个播放器打开 */
export interface SettingsSource {
  tabId: number;
  siteId: string;
  contextKey: string;
  title?: string;
  [field: string]: unknown;
}

export interface TabTrack {
  key: string;
  language: string;
  label: string;
  type: string;
  origin?: "human" | "asr" | "site-translation";
  [field: string]: unknown;
}

/** 播放状态回包；句流仅由设置页显式请求。 */
export interface PageState {
  settings?: Record<string, unknown>;
  tracks?: TabTrack[];
  selectedTrackKeys?: Record<string, string>;
  loadStatus?: Record<string, { error?: unknown; cueCount?: number } | undefined>;
  translationStatus?: Record<string, unknown>;
  playbackDiagnostics?: PlaybackDiagnosticsState;
  liveTranslationPreview?: readonly LiveTranslationCuePreview[];
  subtitleAvailability?: unknown;
  nativeSelection?: { state?: unknown; trackKey?: string | null };
  resolved?: {
    first?: {
      source?: { kind?: unknown; key?: string; language?: string };
      status?: unknown;
      reason?: unknown;
    };
  };
  providerReadiness?: { configured?: boolean; notice?: unknown };
  youtubeTranslationLanguages?: unknown[];
  mediaId?: string;
  siteId?: string;
  siteName?: string;
  contextKey?: string;
  watchId?: string;
  url?: string;
  [field: string]: unknown;
}

export interface TabRef { id: number; url?: string; title?: string }

export type CacheActionName = "retranslate" | "clear-current" | "clear-all";
/* 诊断分类与后台共享；pending 保留在统计中，不是顶层筛选。 */

/* ===== 页面 WebExtension 请求 ===== */
type RuntimeApi = typeof chrome;

function api(): RuntimeApi | undefined {
  const g = globalThis as { browser?: RuntimeApi; chrome?: RuntimeApi };
  return g.browser ?? g.chrome;
}

function lastErrorMessage(rt: RuntimeApi): string | null {
  const err = rt?.runtime?.lastError;
  return err ? String(err.message ?? err) : null;
}

/** 请求立即发起，以保留 permissions.request 所需的用户手势。 */
export async function callExtension<T>(
  promiseCall: (rt: RuntimeApi) => Promise<T>,
  callbackCall: (rt: RuntimeApi, done: (value: T) => void) => void,
): Promise<T> {
  if (globalThis.browser) return promiseCall(globalThis.browser);
  const rt = globalThis.chrome;
  return new Promise<T>((resolve, reject) => {
    callbackCall(rt, value => {
      const error = lastErrorMessage(rt);
      if (error) reject(new Error(error));
      else resolve(value);
    });
  });
}

function requestBackground<T>(message: Record<string, unknown>): Promise<T | undefined> | undefined {
  if (!api()?.runtime?.sendMessage) return undefined;
  return callExtension<T | undefined>(
    rt => rt.runtime.sendMessage(message),
    (rt, done) => rt.runtime.sendMessage(message, done),
  );
}

/** 发往后台：lastError 或缺失 API 都收敛为 {ok:false}，不 reject */
async function sendBackground<T extends BackgroundResult = BackgroundResult>(message: Record<string, unknown>): Promise<T> {
  try {
    const response = await requestBackground<T>(message);
    return response ?? { ok: false, errorCode: "unavailable" } as T;
  } catch (error) {
    return { ok: false, errorCode: "unavailable", error: String((error as Error)?.message ?? error) } as T;
  }
}

/* ===== 设置页 -> 后台 ===== */
/** 显式打开独立完整设置页，不走播放器抽屉路由；浏览器窗口/标签操作仍由后台完成。 */
export const openSettingsPage = (tab: SettingsTab): Promise<BackgroundResult> =>
  sendBackground({ type: "BILAYER_OPEN_SETTINGS", tab });

export async function updateTmdbCredential(operation: TmdbCredentialOperation): Promise<TmdbCredentialResult> {
  const message = { type: "BILAYER_TMDB_CREDENTIAL", ...operation };
  try {
    return await requestBackground<TmdbCredentialResult>(message) ?? { ok: false, errorCode: "storage_unavailable" };
  } catch { return { ok: false, errorCode: "storage_unavailable" }; }
}

export const getSettingsSource = () =>
  sendBackground<BackgroundResult & { source?: SettingsSource | null }>({ type: "BILAYER_GET_SETTINGS_SOURCE" });

export interface SettingsDrawerAuthorization extends BackgroundResult {
  request?: DiagnosticDrawerSelection | null;
  glossary?: GlossaryDrawerSelection | null;
}
/** 内嵌抽屉复核授权并读取本次定位；字幕预填只在授权回包中出现。 */
export const authorizeSettingsDrawer = () =>
  sendBackground<SettingsDrawerAuthorization>({ type: "BILAYER_AUTHORIZE_SETTINGS_DRAWER" });

const glossaryDrawerListeners = new Set<(selection: GlossaryDrawerSelection) => void>();
let glossaryDrawerGeneration = 0;
/** 设置外壳监听自有设置页的直接导航，不把词条或字幕写入 URL/历史。 */
export function onGlossaryDrawer(handler: (selection: GlossaryDrawerSelection) => void): () => void {
  glossaryDrawerListeners.add(handler);
  return () => { glossaryDrawerListeners.delete(handler); };
}
export async function openGlossaryDrawer(target: Omit<GlossaryDrawerSelection, "token">): Promise<SettingsDrawerAuthorization> {
  const generation = ++glossaryDrawerGeneration;
  const result = await sendBackground<SettingsDrawerAuthorization>({ type: "BILAYER_OPEN_GLOSSARY", target });
  if (generation !== glossaryDrawerGeneration) return { ok: false, errorCode: "context_changed" };
  if (result.ok && result.glossary) {
    for (const handler of glossaryDrawerListeners) handler(result.glossary);
  }
  return result;
}

export const mutateProvider = (operation: ProviderMutation) =>
  sendBackground<ProviderMutationResult>({ type: "BILAYER_MUTATE_PROVIDER", operation });

/** undefined 表示未获得提交结果。后台已提交时，传输也可能失败。 */
export async function commitSettingsImport(
  settings: SettingsImportPatch,
  providers?: readonly ExportedProvider[],
  schemaVersion?: 1 | 2,
): Promise<SettingsImportCommitResult | undefined> {
  try {
    const response = await requestBackground<SettingsImportCommitResult>({
      type: "BILAYER_MUTATE_PROVIDER",
      operation: {
        kind: "importSettings",
        settings,
        ...(providers !== undefined ? { providers } : {}),
        ...(schemaVersion !== undefined ? { schemaVersion } : {}),
      },
    });
    if (response?.ok === false && typeof response.errorCode === "string") return response;
    if (response?.ok === true && response.update && typeof response.update === "object"
      && !Array.isArray(response.update) && typeof response.skippedProviderId === "boolean") return response;
  } catch {
    // 传输异常没有提供后台的提交结果。
  }
  return undefined;
}

/** 已保存服务或私有草稿共用后台 provider target。 */
export const testProvider = (target: ProviderRequestTarget) =>
  sendBackground({ type: "BILAYER_TEST_PROVIDER", target });

export type ListModelsRequest = { target: ProviderRequestTarget };
export const listModels = (request: ListModelsRequest) =>
  sendBackground<BackgroundResult & { models?: unknown[] }>({ type: "BILAYER_LIST_MODELS", ...request });

export const getCacheStats = (mediaId?: string) =>
  sendBackground({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS", ...(mediaId ? { mediaId } : {}) });

export const clearCache = (mediaId?: string) =>
  sendBackground({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", ...(mediaId ? { mediaId } : {}) });

export const flushSessionCache = () =>
  sendBackground({ type: "BILAYER_FLUSH_SESSION_CACHE" });

/* ===== 设置页 -> 后台：诊断与账本（后台要求 sender 为自有 settings 页） ===== */
export interface QueryDiagnosticsRequest {
  filter: DiagnosticsFilter;
  search?: string;
  limit?: number;
  cursor?: unknown;
  view?: "status" | "summaries";
  ids?: number[];
}
export const queryDiagnostics = ({ filter, search, limit = 100, cursor, view, ids }: QueryDiagnosticsRequest) =>
  sendBackground({
    type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter,
    ...(search ? { search } : {}), limit, ...(cursor ? { cursor } : {}), ...(view ? { view } : {}), ...(ids ? { ids } : {}),
  });

export const getDiagnostic = (id: number | string, generation: unknown, includeBatch = false) =>
  sendBackground({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id, generation, includeBatch });

export const exportDiagnostics = (request: DiagnosticExportRequest) =>
  sendBackground({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", ...request });

export const setDiagnosticsCapture = (enabled: boolean) =>
  sendBackground({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled });

export const clearDiagnostics = () => sendBackground({ type: "BILAYER_CLEAR_RAW_DIAGNOSTICS" });
export const getDailyUsageSummary = (): Promise<DailyUsageResult> =>
  sendBackground<DailyUsageResult>({ type: "BILAYER_GET_DAILY_USAGE" });
export const clearDailyUsageSummary = () => sendBackground({ type: "BILAYER_CLEAR_DAILY_USAGE" });

/* ===== 设置页 -> 后台代理 -> 播放标签页 / 欢迎页 ===== */
export async function getTabState(tabId: number, includeLivePreview = false): Promise<PageState | null> {
  const res = await sendBackground<BackgroundResult & { state?: PageState | null }>({
    type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId, ...(includeLivePreview ? { includeLivePreview: true } : {}),
  });
  return res.ok && res.state && typeof res.state === "object" ? res.state : null;
}

export async function reloadTab(tabId: number): Promise<{ ok: boolean } | null> {
  const res = await sendBackground<BackgroundResult & { result?: { ok: boolean } | null }>({
    type: "BILAYER_SETTINGS_RELOAD_TAB", tabId,
  });
  return res.ok && res.result && typeof res.result === "object" ? res.result : null;
}

export async function cacheAction(tabId: number, action: CacheActionName, mediaId?: string): Promise<BackgroundResult | null> {
  const res = await sendBackground<BackgroundResult & { result?: BackgroundResult | null }>({
    type: "BILAYER_SETTINGS_CACHE_ACTION", tabId, action, ...(mediaId ? { mediaId } : {}),
  });
  return res.ok && res.result && typeof res.result === "object" ? res.result : null;
}

/** 经后台查询候选播放标签，按 tab.id 去重。当前播放视图可以区分失败与空列表。 */
export async function queryActiveTabs({ throwOnFailure = false } = {}): Promise<TabRef[]> {
  const res = await sendBackground<BackgroundResult & { tabs?: TabRef[]; incomplete?: boolean }>({
    type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS",
  });
  const tabs = res.ok && Array.isArray(res.tabs) ? res.tabs : null;
  if (throwOnFailure && (!tabs || res.incomplete === true)) throw new Error("Could not query playback tabs");
  return tabs ?? [];
}
export const activatePlaybackTab = (tabId: number): Promise<BackgroundResult> =>
  sendBackground({ type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId });

/** 经后台新建欢迎页标签，避免在嵌入子帧中直调 tabs.create */
export const openOnboardingPage = () => sendBackground({ type: "BILAYER_OPEN_ONBOARDING" });

/* ===== 后台 -> 设置页：复用窗口时切到指定分组 ===== */
/**
 * 注册 BILAYER_SELECT_SETTINGS_TAB 接收器。handler 返回 true 表示接受该分组名；
 * 回包 {ok:true, tab} 或 {ok:false, errorCode:"configuration"}（含非自有 sender）。返回取消注册函数
 */
export function onSelectSettingsTab(handler: (tab: string) => boolean): () => void {
  const rt = api();
  const onMessage = rt?.runtime?.onMessage;
  const runtimeId = rt?.runtime.id;
  if (!onMessage?.addListener || !runtimeId) return () => {};
  const listener = (message: { type?: string; tab?: unknown } | undefined, sender: { id?: string } | undefined,
    sendResponse?: (response: unknown) => void) => {
    if (message?.type !== "BILAYER_SELECT_SETTINGS_TAB" || sender?.id !== runtimeId) return;
    const tab = typeof message.tab === "string" ? message.tab : "";
    if (!tab || !handler(tab)) {
      sendResponse?.({ ok: false, errorCode: "configuration" });
      return;
    }
    sendResponse?.({ ok: true, tab });
  };
  onMessage.addListener(listener);
  return () => onMessage.removeListener?.(listener);
}

/** 广播仅是刷新提示；陌生 sender 或损坏的版本/编号不触发读取。 */
export function onDiagnosticsChanged(handler: (change: DiagnosticsChanged) => void): () => void {
  const rt = api(), onMessage = rt?.runtime?.onMessage, runtimeId = rt?.runtime.id;
  if (!onMessage?.addListener || !runtimeId) return () => {};
  const listener = (message: unknown, sender: chrome.runtime.MessageSender): void => {
    if (sender?.id !== runtimeId || !message || typeof message !== "object") return;
    const value = message as Record<string, unknown>;
    if (
      value.type !== "BILAYER_DIAGNOSTICS_CHANGED"
      || !Number.isSafeInteger(value.generation)
      || Number(value.generation) < 0
      || !Number.isSafeInteger(value.version)
      || Number(value.version) < 0
      || (value.kind !== "start" && value.kind !== "finish" && value.kind !== "prune" && value.kind !== "clear")
      || !Array.isArray(value.changedIds)
      || value.changedIds.length > 1001
      || !value.changedIds.every((id) => Number.isSafeInteger(id) && id > 0)
    ) return;
    handler({ type: "BILAYER_DIAGNOSTICS_CHANGED", generation: Number(value.generation), version: Number(value.version),
      kind: value.kind, changedIds: value.changedIds });
  };
  onMessage.addListener(listener);
  return () => onMessage.removeListener(listener);
}

/** 播放脚本只广播失效信号，标签身份由浏览器提供。 */
export function onPlaybackDiagnosticsChanged(handler: (tabId: number) => void): () => void {
  const rt = api(), onMessage = rt?.runtime?.onMessage, runtimeId = rt?.runtime.id;
  if (!onMessage?.addListener || !runtimeId) return () => {};
  const listener = (message: { type?: unknown } | null, sender: chrome.runtime.MessageSender): void => {
    const tabId = sender?.tab?.id;
    if (message?.type === "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED" && sender?.id === runtimeId
      && sender.frameId === 0 && typeof tabId === "number" && Number.isSafeInteger(tabId) && tabId >= 0) handler(tabId);
  };
  onMessage.addListener(listener);
  return () => onMessage.removeListener(listener);
}

/** 读取后台内存中的 AI 服务健康快照。 */
export async function getProviderHealth(): Promise<ProviderHealthSnapshot | null> {
  const res = await sendBackground<BackgroundResult & { snapshot?: unknown }>({ type: "BILAYER_GET_PROVIDER_HEALTH" });
  return res.ok && isProviderHealthSnapshot(res.snapshot) ? res.snapshot : null;
}

/** 重置指定或当前活跃服务的健康阻断态并广播给所有页面。 */
export async function retryProvider(providerId?: string): Promise<ProviderHealthSnapshot | null> {
  const res = await sendBackground<BackgroundResult & { snapshot?: unknown }>({
    type: "BILAYER_RETRY_PROVIDER",
    ...(providerId ? { providerId } : {}),
  });
  return res.ok && isProviderHealthSnapshot(res.snapshot) ? res.snapshot : null;
}

/** 订阅后台广播的 AI 服务健康态变更。 */
export function onProviderHealthChanged(handler: (snapshot: ProviderHealthSnapshot) => void): () => void {
  const rt = api(), onMessage = rt?.runtime?.onMessage, runtimeId = rt?.runtime.id;
  if (!onMessage?.addListener || !runtimeId) return () => {};
  const listener = (message: unknown, sender: chrome.runtime.MessageSender): void => {
    if (sender?.id !== runtimeId || !message || typeof message !== "object") return;
    const value = message as Record<string, unknown>;
    if (value.type === PROVIDER_HEALTH_CHANGED && isProviderHealthSnapshot(value.snapshot)) {
      handler(value.snapshot);
    }
  };
  onMessage.addListener(listener);
  return () => onMessage.removeListener(listener);
}
