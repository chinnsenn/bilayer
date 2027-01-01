// [INPUT]: 当前播放路由、站点偏好、权限与帧内状态快照。
// [OUTPUT]: 导出嵌入地址校验、工具栏状态模型和单站偏好补丁。
// [POS]: 工具栏复用设置页的媒体身份校验，按本片和本站区分停用状态。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { siteForUrl, youtubeEmbedId } from "../../../extension/src/siteRegistry";
import { isPlaybackDiagnosticsState, type PlaybackDiagnosticsState } from "../../../extension/src/diagnosticsTypes";
import { mediaIdOf } from "../lib/pageState";
import type { StoredSettings } from "../../../extension/src/settingsTypes";
import type { RowStatus } from "../contracts/view";
export type PopupStatus =
  | "unsupported"
  | "unsupportedEpisode"
  | "notVideo"
  | "unauthorized"
  | "disabled"
  | "embedOff"
  | "disconnected"
  | "reading"
  | "unavailable"
  | "firstOnly"
  | "secondUnavailable"
  | "ready";
export type PopupTone = "neutral" | "success" | "warning" | "error" | "pending";
export interface PopupStatusStyle {
  tone: PopupTone;
  symbol: string;
}

const rowStatuses: Record<RowStatus, true> = {
  ready: true,
  off: true,
  unavailable: true,
  waiting: true,
  error: true,
};

/** 原型状态行的圆底符号：成功对勾、错误叉、进行中省略号、停用横杠、提示斜体 i、警告叹号。 */
const statusStyles: Record<PopupStatus, PopupStatusStyle> = {
  unsupported: { tone: "neutral", symbol: "i" },
  unsupportedEpisode: { tone: "neutral", symbol: "—" },
  notVideo: { tone: "neutral", symbol: "—" },
  unauthorized: { tone: "warning", symbol: "!" },
  disabled: { tone: "neutral", symbol: "—" },
  embedOff: { tone: "neutral", symbol: "—" },
  disconnected: { tone: "error", symbol: "×" },
  reading: { tone: "pending", symbol: "…" },
  unavailable: { tone: "error", symbol: "×" },
  firstOnly: { tone: "neutral", symbol: "i" },
  secondUnavailable: { tone: "neutral", symbol: "i" },
  ready: { tone: "success", symbol: "✓" },
};

/** 信任边界：content 回包的 status 只接受合同内取值，其余按未知处理。 */
function rowStatus(row: unknown): RowStatus | null {
  const status = row && typeof row === "object" && "status" in row ? row.status : null;
  if (typeof status !== "string" || !Object.hasOwn(rowStatuses, status)) return null;
  return status as RowStatus;
}

/**
 * 第一字幕必须是 ready；第二字幕的 waiting 是已配置 AI 的按需翻译而非故障，故与 ready 同报就绪。
 * off 是用户关闭，unavailable / error 才是第二行不可用，两者都不能再落回第一字幕不可用的文案。
 */
function subtitleStatus(first: unknown, second: unknown): PopupStatus {
  if (rowStatus(first) !== "ready") return "unavailable";
  const status = rowStatus(second);
  if (status === "ready" || status === "waiting") return "ready";
  if (status === "off") return "firstOnly";
  return "secondUnavailable";
}
export interface PopupModel {
  siteId: string | null;
  siteName: string;
  enabled: boolean;
  siteEnabled: boolean;
  canToggleSite: boolean;
  canAuthorize: boolean;
  status: PopupStatus;
  playbackDiagnostics?: PlaybackDiagnosticsState;
  waitingForAi: boolean;
  siteOff: boolean;
  style: PopupStatusStyle;
}
/** 仅接纳当前标签中由后台授予焦点的嵌入播放器返回的规范地址。 */
export function activeEmbedUrl(response: unknown): string {
  if (!response || typeof response !== "object" || !("url" in response) || typeof response.url !== "string") return "";
  const videoId = youtubeEmbedId(response.url);
  if (!videoId || response.url !== new URL(response.url).origin + "/embed/" + videoId) return "";
  return mediaIdOf(response as Parameters<typeof mediaIdOf>[0], response.url) ? response.url : "";
}
export function buildPopupModel(
  url: string,
  settings: Pick<StoredSettings, "enabled" | "sites">,
  authorized: boolean,
  response: unknown,
): PopupModel {
  const route = siteForUrl(url);
  const base = {
    siteId: route?.siteId ?? null,
    siteName: route?.siteName ?? "",
    enabled: settings.enabled,
    siteEnabled: route ? settings.sites[route.siteId] === true : false,
    // 许可与本站意愿分离：没有网站许可也能先改本站在此的自有意愿。
    canToggleSite: Boolean(route && settings.enabled),
    // 未授权的站点开关在总关时也不出现：页面已停用，先让用户看到停用原因。
    canAuthorize: Boolean(route && route.isPlaybackPage && settings.enabled && !authorized),
  };
  const done = (
    status: PopupStatus,
    flags: { waitingForAi?: boolean; siteOff?: boolean; playbackDiagnostics?: PlaybackDiagnosticsState | null } = {},
  ): PopupModel => ({
    ...base,
    status,
    ...(flags.playbackDiagnostics ? { playbackDiagnostics: flags.playbackDiagnostics } : {}),
    waitingForAi: flags.waitingForAi === true,
    siteOff: flags.siteOff === true,
    style: flags.waitingForAi ? { tone: "pending", symbol: "…" } : statusStyles[status],
  });
  if (!route) return done(base.enabled ? "unsupported" : "disabled");
  if (route.episodePage) return done("unsupportedEpisode");
  if (!route.isPlaybackPage) return done("notVideo");
  if (!base.enabled) return done("disabled");
  // 未授权先于本站停用：授权与本站意愿是两件事，缺许可时不能把站点写成「已关闭」。
  if (!authorized) return done("unauthorized");
  if (!base.siteEnabled) return done("disabled", { siteOff: true });
  if (!response || typeof response !== "object") return done("disconnected");
  const data = response as Record<string, unknown>;
  // 复用设置页同一媒体身份校验：Bilibili av 路由的规范媒体身份是 BV…:cid，不能按 av 前缀比较。
  if (!mediaIdOf(data as Parameters<typeof mediaIdOf>[0], url)) return done("disconnected");
  if (data.embedOff === true && youtubeEmbedId(url)) return done("embedOff");
  if (data.subtitleAvailability === "unknown") return done("reading");
  if (data.subtitleAvailability === "unread") return done("unavailable");
  const playbackDiagnostics = isPlaybackDiagnosticsState(data.playbackDiagnostics) ? data.playbackDiagnostics : null;
  if (data.subtitleAvailability === "none") return done("unavailable", { playbackDiagnostics });
  const resolved = data.resolved;
  if (!resolved || typeof resolved !== "object") return done("unavailable", { playbackDiagnostics });
  const { first, second } = resolved as { first?: unknown; second?: unknown };
  const status = subtitleStatus(first, second);
  return done(status, { waitingForAi: status === "ready" && rowStatus(second) === "waiting", playbackDiagnostics });
}
export function siteToggleUpdate(
  siteId: string,
  sites: Readonly<Record<string, boolean>>,
  enabled: boolean,
): Pick<StoredSettings, "sites"> {
  return { sites: { ...sites, [siteId]: enabled } };
}
