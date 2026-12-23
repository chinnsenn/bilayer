import { isValidMediaId, siteForUrl } from "../../../extension/src/siteRegistry";
import type { PageState } from "./runtime";

/** 页面状态声称的媒体身份必须与真实 URL 派生的身份一致，否则视为无媒体。 */
export function mediaIdOf(state: PageState | null | undefined, tabUrl?: string): string {
  if (typeof state?.url !== "string") return "";
  const context = siteForUrl(state.url);
  if (!context?.active || !context.isPlaybackPage) return "";
  if (tabUrl !== undefined && siteForUrl(tabUrl)?.contextKey !== context.contextKey) return "";
  const claimed = state.mediaId;
  if (!isValidMediaId(claimed, { includePlanned: false }) || state.siteId !== context.siteId) return "";
  if (state.contextKey !== context.contextKey) return "";
  if (context.siteId === "bilibili") {
    if (typeof claimed !== "string" || !claimed.startsWith("bilibili:")) return "";
    if (context.watchId.startsWith("BV") && !claimed.startsWith("bilibili:" + context.watchId + ":")) return "";
    return claimed;
  }
  if (!context.mediaId) return "";
  return typeof claimed === "string" && claimed === context.mediaId ? context.mediaId : "";
}

