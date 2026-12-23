import { activeMatchPatterns, siteForUrl } from "../../../extension/src/siteRegistry";
import type { GuidanceMark } from "../../../extension/src/onboardingPolicy";
import { getSettingsSource, getTabState, reloadTab } from "../lib/runtime";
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

function lastErrorMessage(rt: RuntimeApi): string | null {
  const error = rt?.runtime?.lastError;
  return error ? String(error.message ?? error) : null;
}

/** 逐站 origin 匹配模式；与 onboarding/environment 同一来源，不另写站点表 */
export function siteOrigins(id: string): string[] {
  return activeMatchPatterns().filter((pattern) => siteForUrl(pattern.replace("*", ""))?.siteId === id);
}

/* 保持 Chrome 111 / Safari 18 支持，不用 Promise.withResolvers。 */
function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const rt = api();
    if (!rt?.runtime?.sendMessage) {
      resolve({ ok: false, errorCode: "unavailable" });
      return;
    }
    try {
      rt.runtime.sendMessage(message, (response: Record<string, unknown> | undefined) => {
        if (lastErrorMessage(rt)) {
          resolve({ ok: false, errorCode: "unavailable" });
          return;
        }
        resolve(response ?? { ok: false, errorCode: "unavailable" });
      });
    } catch {
      resolve({ ok: false, errorCode: "unavailable" });
    }
  });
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
export function requestSiteAccess(id: string): Promise<"granted" | "denied" | "unsupported"> {
  return new Promise((resolve) => {
    const rt = api();
    if (!rt?.permissions?.request) {
      resolve("unsupported");
      return;
    }
    let settled = false;
    const finish = (granted: boolean | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(!lastErrorMessage(rt) && granted === true ? "granted" : "denied");
    };
    try {
      // Chrome 回调形态返回 void，Firefox 的 browser.* 返回 Promise；用 unknown 接住两种形态
      const returned: unknown = rt.permissions.request({ origins: siteOrigins(id) }, finish);
      if (returned && typeof (returned as { then?: unknown }).then === "function") {
        (returned as Promise<boolean>).then(finish, () => finish(false));
      }
    } catch {
      finish(false);
    }
  });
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
