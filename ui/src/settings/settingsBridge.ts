// [INPUT]: 活动站点注册表、站点偏好、扩展权限与后台消息。
// [OUTPUT]: 提供单站授权、按需启用、撤权、状态订阅与字幕来源。
// [POS]: 引导、设置和工具栏共用的站点访问适配层。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { getSite, siteMatchPatterns } from "../../../extension/src/siteRegistry";
import { normalizeSitePreferences } from "../../../extension/src/settingsDefaults";
import type { GuidanceMark } from "../../../extension/src/onboardingPolicy";
import { callExtension, getSettingsSource, getTabState, reloadTab } from "../lib/runtime";
import { onSettingsChanged, readStoredSettings, writeSettings } from "../lib/storage";
import { deriveFirstSubtitleStatus, type FirstSubtitleStatus } from "./firstSubtitle";
export type { FirstSubtitleOrigin, FirstSubtitleStatus } from "./firstSubtitle";

export interface PlaybackFirstSubtitleSnapshot {
  tabId: number;
  siteId: string;
  status: FirstSubtitleStatus;
}
export interface SiteAccessState {
  /** 宿主 permissions.contains 的真实结果；未知站点不出现 */
  granted: boolean;
  registration: string;
}

export type SiteAccessResult =
  | { ok: true; sites: Record<string, SiteAccessState> }
  | { ok: false; errorCode: string };

type RuntimeApi = typeof chrome;

function api(): RuntimeApi | undefined {
  const scope = globalThis as { browser?: RuntimeApi; chrome?: RuntimeApi };
  return scope.browser ?? scope.chrome;
}

/** 逐站 origin 匹配模式；与 onboarding/environment 同一来源，不另写站点表。附属授权项没有站点定义，直接取其匹配模式。 */
export function siteOrigins(id: string): string[] {
  return getSite(id)?.active === false ? [] : siteMatchPatterns(id);
}

/* 保持 Chrome 111 / Safari 18 支持，不用 Promise.withResolvers。 */
async function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const unavailable = { ok: false, errorCode: "unavailable" };
  try {
    return await callExtension<Record<string, unknown> | undefined>(
      rt => rt.runtime.sendMessage(message),
      (rt, done) => rt.runtime.sendMessage(message, done),
    ) ?? unavailable;
  } catch {
    return unavailable;
  }
}

/** 后台 reconcile 后的真实许可快照；不缓存，每次进组重读 */
export async function readSiteAccess(): Promise<SiteAccessResult> {
  const response = await send({ type: "BILAYER_GET_SITE_ACCESS" });
  return parseAccess(response);
}

/** 用户刚授权后请后台重排动态注册，再回报真实许可 */
export async function syncSiteAccess(): Promise<SiteAccessResult> {
  const response = await send({ type: "BILAYER_SYNC_SITE_ACCESS" });
  return parseAccess(response);
}

function parseAccess(response: Record<string, unknown>): SiteAccessResult {
  if (response.ok !== true || !Array.isArray(response.sites)) {
    return { ok: false, errorCode: typeof response.errorCode === "string" ? response.errorCode : "unavailable" };
  }
  const sites: Record<string, SiteAccessState> = {};
  for (const entry of response.sites) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { siteId?: unknown; granted?: unknown; registration?: unknown };
    if (typeof record.siteId !== "string") continue;
    sites[record.siteId] = {
      granted: record.granted === true,
      registration: typeof record.registration === "string" ? record.registration : "unavailable",
    };
  }
  return { ok: true, sites };
}

/**
 * 在用户手势内申请单站 origins 权限。Safari/Chrome 走回调、Firefox 走 Promise，两种形态都接；
 * 只有宿主返回 true 且无 lastError 才算授权成功。
 */
export async function requestSiteAccess(id: string): Promise<"granted" | "denied" | "unsupported"> {
  const origins = siteOrigins(id);
  if (!origins.length || !api()?.permissions?.request) return "unsupported";
  try {
    const granted = await callExtension<boolean>(
      rt => rt.permissions.request({ origins }),
      (rt, done) => rt.permissions.request({ origins }, done),
    );
    return granted === true ? "granted" : "denied";
  } catch {
    return "denied";
  }
}

/** 引导和工具栏只读取站点字段，按授权完成时的最新偏好合并。 */
export async function setOptionalSiteEnabled(id: string, enabled: boolean): Promise<boolean> {
  const site = getSite(id);
  if (!site?.active || site.registration !== "optional") return false;
  try {
    const stored = await readStoredSettings(["sites"]);
    await writeSettings({ sites: { ...normalizeSitePreferences(stored.sites), [id]: enabled } });
    return true;
  } catch {
    return false;
  }
}

/** 手势内先请求单站权限。获准、偏好落盘且后台确认动态注册后才报告成功。 */
export async function authorizeAndEnableSite(
  id: string,
  setEnabled = setOptionalSiteEnabled,
  sync = syncSiteAccess,
): Promise<"granted" | "denied" | "unsupported" | "failed"> {
  const site = getSite(id);
  if (!site?.active || site.registration !== "optional") return "unsupported";
  const permission = await requestSiteAccess(id);
  if (permission !== "granted") return permission;
  try {
    if (!await setEnabled(id, true)) return "failed";
    const result = await sync();
    const entry = result.ok ? result.sites[id] : undefined;
    return entry?.granted && entry.registration === "dynamic" ? "granted" : "failed";
  } catch {
    return "failed";
  }
}

export async function revokeSiteAccess(id: string): Promise<boolean> {
  const origins = siteOrigins(id);
  if (!origins.length || getSite(id)?.registration !== "optional") return false;
  return callExtension<boolean>(
    rt => rt.permissions.remove({ origins }),
    (rt, done) => rt.permissions.remove({ origins }, done),
  ).catch(() => false);
}

export function watchSiteAccess(refresh: () => void): () => void {
  const permissions = api()?.permissions;
  permissions?.onAdded?.addListener(refresh);
  permissions?.onRemoved?.addListener(refresh);
  const stopSettings = onSettingsChanged((changes) => {
    if (Object.hasOwn(changes, "sites")) refresh();
  });
  return () => {
    stopSettings();
    permissions?.onAdded?.removeListener(refresh);
    permissions?.onRemoved?.removeListener(refresh);
  };
}

/** 引导标记由后台串行读改写；保存失败如实返回 false，调用方不得宣称已记住 */
export async function markGuidanceSeen(mark: GuidanceMark): Promise<boolean> {
  const response = await send({ type: "BILAYER_MARK_GUIDANCE", mark });
  return response.ok === true;
}

/** 仅在设置页关联了有效播放来源页时读取只读第一字幕状态；独立设置页返回 null。 */
export async function readFirstSubtitleStatus(): Promise<PlaybackFirstSubtitleSnapshot | null> {
  const source = await getSettingsSource();
  if (!source.ok || !source.source) return null;
  const { tabId, siteId } = source.source;
  const page = await getTabState(tabId);
  return { tabId, siteId, status: deriveFirstSubtitleStatus(page) };
}

/** 触发来源播放页重读轨道并返回最新只读第一字幕状态。 */
export async function reloadFirstSubtitle(tabId: number, siteId: string): Promise<PlaybackFirstSubtitleSnapshot> {
  await reloadTab(tabId);
  const page = await getTabState(tabId);
  return { tabId, siteId, status: deriveFirstSubtitleStatus(page) };
}
