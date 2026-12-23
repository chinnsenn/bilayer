import { siteForUrl } from "../../../../extension/src/siteRegistry";
import { mediaIdOf } from "../../lib/pageState";
import { cacheAction, clearCache, getTabState, queryActiveTabs, type CacheActionName } from "../../lib/runtime";
import { cacheActionAvailability } from "./cacheModel";

export interface CacheActionResult { ok: boolean; errorCode?: string }

const isActiveSiteUrl = (url: unknown): boolean => Boolean(siteForUrl(url)?.active);

/** 播放页广播：只发给身份匹配 mediaId（clear-all 时为任意已识别视频）的支持站点标签 */
async function broadcast(action: CacheActionName, mediaId?: string): Promise<void> {
  const tabs = await queryActiveTabs();
  const targets: number[] = [];
  for (const tab of tabs) {
    if (tab.url && !isActiveSiteUrl(tab.url)) continue;
    const state = await getTabState(tab.id);
    const candidate = mediaIdOf(state);
    if (candidate && (!mediaId || candidate === mediaId)) targets.push(tab.id);
  }
  await Promise.all(targets.map((tabId) => cacheAction(tabId, action, mediaId)));
}

export async function runCacheAction(action: CacheActionName, mediaId: string | null | undefined): Promise<CacheActionResult> {
  if (!cacheActionAvailability(action, mediaId).enabled) return { ok: false, errorCode: "no_video" };
  const id = mediaId || undefined;
  if (action === "retranslate") {
    await broadcast("retranslate", id);
    return { ok: true };
  }
  const scoped = action === "clear-current" ? id : undefined;
  const result = await clearCache(scoped);
  if (!result.ok) return { ok: false, errorCode: result.errorCode ?? "storage_unavailable" };
  await broadcast(action, scoped);
  return { ok: true };
}
