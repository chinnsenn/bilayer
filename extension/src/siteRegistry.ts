interface SiteDefinition {
  id: string;
  name: string;
  active: boolean;
  hosts: Set<string>;
  playbackPath: RegExp;
  mediaPattern: RegExp;
  homeUrl: string;
  mediaId(primary: string, secondary?: string | number): string;
  watchUrl(id: string, page?: number): string;
  videoId?(url: URL): string;
  page?(url: URL): number;
  allowsSubtitleUrl?(pageUrl: string, subtitleUrl: string): boolean;
}

interface SiteRoute {
  siteId: string;
  siteName: string;
  active: boolean;
  isPlaybackPage: boolean;
  mediaId: string;
  watchId: string;
  contextKey: string;
  playbackUrl: string;
  url: string;
  episodePage?: boolean;
}

/** Bilibili 普通投稿路径的唯一规则：可选语言前缀只参与路径匹配，不进入任何规范身份。 */
const bilibiliPlaybackPath = /^\/(?:[a-z]{2,3}(?:-[A-Za-z]{2,4})?\/)?video\/(BV[0-9A-Za-z]{10}|av[1-9][0-9]{0,15})(?:\/|$)/;
const bilibiliEpisodePath = /^\/bangumi\/play\//;
const definitions: SiteDefinition[] = [
  {
    id: "netflix",
    name: "Netflix",
    active: true,
    hosts: new Set(["netflix.com", "www.netflix.com"]),
    playbackPath: /^\/watch\/([A-Za-z0-9_-]{1,128})(?:\/|$)/,
    mediaPattern: /^netflix:[A-Za-z0-9_-]{1,128}$/,
    homeUrl: "https://www.netflix.com",
    mediaId(watchId) { return `netflix:${watchId}`; },
    watchUrl(watchId) { return `https://www.netflix.com/watch/${encodeURIComponent(watchId)}`; },
    allowsSubtitleUrl(pageUrl, subtitleUrl) {
      const page = parseUrl(pageUrl);
      const subtitle = parseUrl(subtitleUrl, page?.origin);
      if (!page || !subtitle || !isPlaybackPath(page) || page.username || page.password || page.port) return false;
      return subtitle.protocol === "https:" && !subtitle.username && !subtitle.password && !subtitle.port &&
        (this.hosts.has(subtitle.hostname) || subtitle.hostname === "nflxvideo.net" || subtitle.hostname.endsWith(".nflxvideo.net"));
    }
  },
  {
    id: "youtube",
    name: "YouTube",
    active: true,
    // 首期只启用桌面 /watch；其它 YouTube 主机尚无已验证的适配范围。
    hosts: new Set(["www.youtube.com"]),
    playbackPath: /^\/watch\/?$/,
    mediaPattern: /^youtube:[A-Za-z0-9_-]{6,64}$/,
    homeUrl: "https://www.youtube.com",
    mediaId(videoId) { return `youtube:${videoId}`; },
    watchUrl(videoId) { return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`; },
    videoId(url) {
      const values = url.searchParams.getAll("v");
      return values.length === 1 ? values[0] : "";
    },
    allowsSubtitleUrl(pageUrl, subtitleUrl) {
      const page = parseUrl(pageUrl);
      const subtitle = parseUrl(subtitleUrl, page?.origin);
      const pageVideoId = page ? this.videoId?.(page) ?? "" : "";
      if (!page || !subtitle || !this.playbackPath.test(page.pathname) || page.username || page.password || page.port ||
          !this.mediaPattern.test(this.mediaId(pageVideoId))) return false;
      const subtitleVideoIds = subtitle.searchParams.getAll("v");
      return subtitle.protocol === "https:" && !subtitle.username && !subtitle.password && !subtitle.port &&
        subtitle.hostname === "www.youtube.com" && subtitle.pathname === "/api/timedtext" &&
        subtitleVideoIds.length === 1 && subtitleVideoIds[0] === pageVideoId;
    }
  },
  {
    id: "bilibili",
    name: "Bilibili",
    active: true,
    hosts: new Set(["bilibili.com", "www.bilibili.com"]),
    playbackPath: bilibiliPlaybackPath,
    mediaPattern: /^bilibili:BV[0-9A-Za-z]{10}:[1-9][0-9]*$/,
    homeUrl: "https://www.bilibili.com",
    mediaId(bvid, cid) { return "bilibili:" + bvid + ":" + cid; },
    watchUrl(videoId, page = 1) {
      return "https://www.bilibili.com/video/" + encodeURIComponent(videoId) + (page > 1 ? "?p=" + page : "");
    },
    page(url) {
      const values = url.searchParams.getAll("p");
      if (values.length > 1 || (values.length === 1 && !/^[1-9][0-9]{0,5}$/.test(values[0]))) return 0;
      const page = values.length ? Number(values[0]) : 1;
      return Number.isSafeInteger(page) && page > 0 ? page : 0;
    }
  }
];
const byId = new Map(definitions.map((site) => [site.id, site]));

function parseUrl(value: unknown, base?: string): URL | null {
  try { return new URL(String(value), base); } catch { return null; }
}

function hostMatches(site: SiteDefinition, url: URL): boolean {
  return url.protocol === "https:" && !url.username && !url.password && !url.port && site.hosts.has(url.hostname);
}

function isPlaybackPath(url: URL): boolean {
  return Boolean(definitions[0].playbackPath.test(url.pathname));
}

function siteForUrl(value: unknown, { includePlanned = false }: { includePlanned?: boolean } = {}): SiteRoute | null {
  const url = parseUrl(value);
  if (!url) return null;
  if (url.hostname === "www.bilibili.com" && bilibiliEpisodePath.test(url.pathname)) {
    const site = byId.get("bilibili")!;
    return Object.freeze({ siteId: site.id, siteName: site.name, active: site.active, isPlaybackPage: false,
      mediaId: "", watchId: "", contextKey: "", playbackUrl: url.href, url: url.href, episodePage: true });
  }
  for (const site of definitions) {
    if ((!includePlanned && !site.active) || !hostMatches(site, url) || !site.playbackPath.test(url.pathname)) continue;
    const match = url.pathname.match(site.playbackPath);
    let candidateWatchId = "";
    if (site.id === "netflix") candidateWatchId = match?.[1] ?? "";
    else if (site.id === "youtube") candidateWatchId = site.videoId?.(url) ?? "";
    else if (site.id === "bilibili" && site.page?.(url)) candidateWatchId = match?.[1] ?? "";
    if (!candidateWatchId) continue;
    const candidateMediaId = site.id === "bilibili" ? "" : site.mediaId(candidateWatchId);
    const siteMedia = site.mediaPattern.test(candidateMediaId) ? candidateMediaId : "";
    const watchId = site.id === "bilibili" ? candidateWatchId : siteMedia ? candidateWatchId : "";
    const contextKey = site.id === "bilibili"
      ? "bilibili:" + candidateWatchId + ":p:" + (site.page?.(url) ?? 0) : siteMedia;
    return Object.freeze({
      siteId: site.id,
      siteName: site.name,
      active: site.active,
      isPlaybackPage: Boolean(siteMedia || site.id === "bilibili"),
      mediaId: siteMedia,
      watchId,
      contextKey,
      playbackUrl: site.id === "bilibili"
        ? site.watchUrl(candidateWatchId, site.page?.(url) ?? 0)
        : siteMedia ? site.watchUrl(watchId || site.videoId?.(url) || "") : url.origin + url.pathname + url.search,
      url: url.href
    });
  }
  const site = definitions.find((candidate) => (includePlanned || candidate.active) && hostMatches(candidate, url));
  return site ? Object.freeze({ siteId: site.id, siteName: site.name, active: site.active,
    isPlaybackPage: false, mediaId: "", watchId: "", contextKey: "", playbackUrl: site.homeUrl, url: url.href }) : null;
}

function isValidMediaId(mediaId: unknown, { includePlanned = true }: { includePlanned?: boolean } = {}): boolean {
  if (typeof mediaId !== "string") return false;
  const separator = mediaId.indexOf(":");
  if (separator < 1) return false;
  const site = byId.get(mediaId.slice(0, separator));
  return Boolean(site && (includePlanned || site.active) && site.mediaPattern.test(mediaId));
}

/** 规范媒体身份只接受带站点前缀的完整 mediaId；裸编号等旧形态一律视为无效，不再补前缀。 */
function canonicalMediaId(value: unknown): string {
  return typeof value === "string" && isValidMediaId(value) ? value : "";
}

function mediaIdFromUrl(value: unknown, options?: { includePlanned?: boolean }): string {
  return siteForUrl(value, options)?.mediaId ?? "";
}

function activeMatchPatterns() {
  return definitions.filter((site) => site.active).flatMap((site) => [...site.hosts].map((host) => `https://${host}/*`));
}

function allowsSubtitleUrl(pageUrl: string, subtitleUrl: string): boolean {
  const context = siteForUrl(pageUrl);
  if (!context?.mediaId) return false;
  return byId.get(context.siteId)?.allowsSubtitleUrl?.(pageUrl, subtitleUrl) === true;
}

function getSite(siteId: string): { id: string; name: string; active: boolean; homeUrl: string } | null {
  const site = byId.get(siteId);
  return site ? Object.freeze({ id: site.id, name: site.name, active: site.active, homeUrl: site.homeUrl }) : null;
}

export {
  bilibiliPlaybackPath,
  siteForUrl,
  mediaIdFromUrl,
  canonicalMediaId,
  isValidMediaId,
  activeMatchPatterns,
  allowsSubtitleUrl,
  getSite
};
