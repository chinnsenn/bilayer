
/** extension/src/siteRegistry.ts 的 siteForUrl 返回形状（站点身份与路由事实） */
interface SiteRoute {
  siteId: string;
  siteName: string;
  active: boolean;
  isPlaybackPage: boolean;
  mediaId: string;
  watchId: string;
  contextKey: string;
  playbackUrl: string;
}

