// [INPUT]: 依赖 ./siteManifest.json 的静态站点域名与清单配置。
// [OUTPUT]: 导出站点路由解析、媒体身份校验、匹配模式、字幕域名白名单及清单枚举方法。
// [POS]: 全仓库唯一的站点元数据与路由事实源，供后台、内容脚本与 UI 共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import siteManifest from "./siteManifest.json";

export type SiteRegistration = "static" | "optional";

export interface SiteDescriptor {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly registration: SiteRegistration;
  readonly homeUrl: string;
  readonly matches: readonly string[];
}

/** 需单独授权的动态注册项。scriptPath 收窄注入路径，enabledBy 指向共用开关的站点。 */
export interface OptionalSiteSpec {
  id: string;
  matches: readonly string[];
  allFrames?: boolean;
  scriptPath?: string;
  enabledBy?: string;
}

interface ManifestSiteEntry {
  id: string;
  name: string;
  homeUrl: string;
  hosts: readonly string[];
  subtitleHostPermissions: readonly string[];
  pageBridge: string | null;
}

interface ResolvedPlaybackRoute {
  mediaId: string;
  watchId: string;
  contextKey: string;
  playbackUrl: string;
}

interface SiteDefinition {
  id: string;
  name: string;
  active: boolean;
  registration: SiteRegistration;
  allFrames?: boolean;
  hosts: Set<string>;
  homeUrl: string;
  mediaPattern: RegExp;
  mediaId(primary: string, secondary?: string | number): string;
  watchUrl(id: string, page?: number): string;
  resolveRoute(url: URL): ResolvedPlaybackRoute | null;
  resolveNonPlaybackRoute?(url: URL): SiteRoute | null;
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
const netflixPlaybackPath = /^\/watch\/([A-Za-z0-9_-]{1,128})(?:\/|$)/;
const youtubePlaybackPath = /^\/watch\/?$/;
const youtubeLivePath = /^\/live\/([A-Za-z0-9_-]{6,64})\/?$/;

const manifestSitesById = new Map<string, ManifestSiteEntry>(
  (siteManifest.staticSites as readonly ManifestSiteEntry[]).map((entry) => [entry.id, entry]),
);

function requireManifestSite(id: string): ManifestSiteEntry {
  const entry = manifestSitesById.get(id);
  if (!entry) throw new Error(`site_manifest_missing_entry:${id}`);
  return entry;
}

function bilibiliPage(url: URL): number {
  const values = url.searchParams.getAll("p");
  if (values.length > 1 || (values.length === 1 && !/^[1-9][0-9]{0,5}$/.test(values[0]))) return 0;
  const page = values.length ? Number(values[0]) : 1;
  return Number.isSafeInteger(page) && page > 0 ? page : 0;
}

export function youtubeEmbedId(value: unknown): string {
  const url = parseUrl(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password ||
      !siteManifest.youtubeEmbedHosts.includes(url.hostname) || url.searchParams.has("v")) return "";
  const id = /^\/embed\/([A-Za-z0-9_-]{6,64})\/?$/.exec(url.pathname)?.[1] ?? "";
  return id === "videoseries" || id === "live_stream" ? "" : id;
}

function youtubeVideoId(url: URL): string {
  if (youtubePlaybackPath.test(url.pathname)) {
    const values = url.searchParams.getAll("v");
    return values.length === 1 ? values[0] : "";
  }
  if (url.hostname === "www.youtube.com") {
    const liveId = youtubeLivePath.exec(url.pathname)?.[1] ?? "";
    if (liveId) return liveId;
  }
  return youtubeEmbedId(url);
}

function makeStaticDefinition(
  id: string,
  spec: Omit<SiteDefinition, "id" | "name" | "homeUrl" | "hosts" | "registration"> & ThisType<SiteDefinition>,
): SiteDefinition {
  const entry = requireManifestSite(id);
  return {
    id: entry.id,
    name: entry.name,
    homeUrl: entry.homeUrl,
    hosts: new Set(entry.hosts),
    registration: "static",
    ...spec,
  };
}

const definitions: SiteDefinition[] = [
  {
    id: "ted",
    name: "TED",
    active: true,
    registration: "optional",
    hosts: new Set(siteManifest.tedHosts),
    homeUrl: "https://www.ted.com/talks",
    mediaPattern: /^ted:[a-z0-9][a-z0-9_-]{0,191}$/,
    mediaId(slug) { return `ted:${slug}`; },
    watchUrl(slug) { return `https://www.ted.com/talks/${encodeURIComponent(slug)}`; },
    resolveRoute(url) {
      const watchId = /^\/talks\/([a-z0-9][a-z0-9_-]{0,191})\/?$/.exec(url.pathname)?.[1];
      if (!watchId) return null;
      const mediaId = this.mediaId(watchId);
      return { watchId, mediaId, contextKey: mediaId, playbackUrl: this.watchUrl(watchId) };
    },
  },
  {
    id: "vimeo",
    name: "Vimeo",
    active: true,
    registration: "optional",
    allFrames: true,
    hosts: new Set(siteManifest.vimeoHosts),
    homeUrl: "https://vimeo.com",
    mediaPattern: /^vimeo:[1-9][0-9]{0,15}$/,
    mediaId(id) { return "vimeo:" + id; },
    watchUrl(id) { return "https://vimeo.com/" + encodeURIComponent(id); },
    resolveRoute(url) {
      const match = url.hostname === "player.vimeo.com"
        ? /^\/video\/([1-9][0-9]{0,15})\/?$/.exec(url.pathname)
        : /^\/(?:(?:channels\/[A-Za-z0-9_-]+|groups\/[A-Za-z0-9_-]+\/videos|album\/[1-9][0-9]{0,15}\/video|showcase\/[1-9][0-9]{0,15}\/video)\/)?([1-9][0-9]{0,15})(?:\/[0-9a-f]{6,32})?\/?$/i.exec(url.pathname);
      const watchId = match?.[1];
      if (!watchId) return null;
      const mediaId = this.mediaId(watchId);
      return { watchId, mediaId, contextKey: mediaId, playbackUrl: this.watchUrl(watchId) };
    },
  },
  makeStaticDefinition("netflix", {
    active: true,
    mediaPattern: /^netflix:[A-Za-z0-9_-]{1,128}$/,
    mediaId(watchId) { return `netflix:${watchId}`; },
    watchUrl(watchId) { return `https://www.netflix.com/watch/${encodeURIComponent(watchId)}`; },
    resolveRoute(url) {
      const match = url.pathname.match(netflixPlaybackPath);
      const watchId = match?.[1] ?? "";
      if (!watchId) return null;
      const mediaId = this.mediaId(watchId);
      if (!this.mediaPattern.test(mediaId)) return null;
      return { mediaId, watchId, contextKey: mediaId, playbackUrl: this.watchUrl(watchId) };
    },
    allowsSubtitleUrl(pageUrl, subtitleUrl) {
      const page = parseUrl(pageUrl);
      const subtitle = parseUrl(subtitleUrl, page?.origin);
      if (!page || !subtitle || !netflixPlaybackPath.test(page.pathname) || page.username || page.password || page.port) return false;
      return subtitle.protocol === "https:" && !subtitle.username && !subtitle.password && !subtitle.port &&
        (this.hosts.has(subtitle.hostname) || subtitle.hostname === "nflxvideo.net" || subtitle.hostname.endsWith(".nflxvideo.net"));
    },
  }),
  makeStaticDefinition("youtube", {
    active: true,
    mediaPattern: /^youtube:[A-Za-z0-9_-]{6,64}$/,
    mediaId(videoId) { return `youtube:${videoId}`; },
    watchUrl(videoId) { return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`; },
    resolveRoute(url) {
      const watchId = youtubeVideoId(url);
      if (!watchId) return null;
      const mediaId = this.mediaId(watchId);
      if (!this.mediaPattern.test(mediaId)) return null;
      return { mediaId, watchId, contextKey: mediaId, playbackUrl: this.watchUrl(watchId) };
    },
    allowsSubtitleUrl(pageUrl, subtitleUrl) {
      const page = parseUrl(pageUrl);
      const subtitle = parseUrl(subtitleUrl, page?.origin);
      const pageVideoId = page ? youtubeVideoId(page) : "";
      if (!page || !subtitle || page.username || page.password || page.port ||
          !this.mediaPattern.test(this.mediaId(pageVideoId))) return false;
      const subtitleVideoIds = subtitle.searchParams.getAll("v");
      return subtitle.protocol === "https:" && !subtitle.username && !subtitle.password && !subtitle.port &&
        (subtitle.hostname === "www.youtube.com" || subtitle.origin === page.origin) && subtitle.pathname === "/api/timedtext" &&
        subtitleVideoIds.length === 1 && subtitleVideoIds[0] === pageVideoId;
    },
  }),
  makeStaticDefinition("bilibili", {
    active: true,
    mediaPattern: /^bilibili:BV[0-9A-Za-z]{10}:[1-9][0-9]*$/,
    mediaId(bvid, cid) { return "bilibili:" + bvid + ":" + cid; },
    watchUrl(videoId, page = 1) {
      return "https://www.bilibili.com/video/" + encodeURIComponent(videoId) + (page > 1 ? "?p=" + page : "");
    },
    resolveRoute(url) {
      const match = url.pathname.match(bilibiliPlaybackPath);
      const page = bilibiliPage(url);
      if (!match || !page) return null;
      const watchId = match[1];
      return {
        mediaId: "",
        watchId,
        contextKey: `bilibili:${watchId}:p:${page}`,
        playbackUrl: this.watchUrl(watchId, page),
      };
    },
    resolveNonPlaybackRoute(url) {
      if (url.hostname !== "www.bilibili.com" || !bilibiliEpisodePath.test(url.pathname)) return null;
      return Object.freeze({
        siteId: this.id,
        siteName: this.name,
        active: this.active,
        isPlaybackPage: false,
        mediaId: "",
        watchId: "",
        contextKey: "",
        playbackUrl: url.href,
        url: url.href,
        episodePage: true,
      });
    },
  }),
];

const byId = new Map(definitions.map((site) => [site.id, site]));

/**
 * 增强隐私模式的嵌入域名不属于必需权限：新增必需域名会让 Chrome / Edge 在升级时停用扩展，直到用户重新同意。
 * 域名从嵌入清单里减去 YouTube 静态域名得出，与 YouTube 共用开关，不是独立站点。
 */
export const YOUTUBE_PRIVACY_EMBED_ID = "youtube-nocookie";
const youtubePrivacyEmbed: Readonly<OptionalSiteSpec> = Object.freeze({
  id: YOUTUBE_PRIVACY_EMBED_ID,
  matches: Object.freeze(siteManifest.youtubeEmbedHosts
    .filter((host) => !requireManifestSite("youtube").hosts.includes(host)).map((host) => `https://${host}/*`)),
  allFrames: true,
  scriptPath: "/embed/*",
  enabledBy: "youtube",
});

function parseUrl(value: unknown, base?: string): URL | null {
  try { return new URL(String(value), base); } catch { return null; }
}

function hostMatches(site: SiteDefinition, url: URL): boolean {
  return url.protocol === "https:" && !url.username && !url.password && !url.port &&
    (site.hosts.has(url.hostname) || (site.id === "youtube" && Boolean(youtubeEmbedId(url))));
}

function matchesForDefinition(site: SiteDefinition): string[] {
  return [...site.hosts].map((host) => `https://${host}/*`);
}

function siteForUrl(value: unknown, { includePlanned = false }: { includePlanned?: boolean } = {}): SiteRoute | null {
  const url = parseUrl(value);
  if (!url) return null;
  for (const site of definitions) {
    if (!includePlanned && !site.active) continue;
    const special = site.resolveNonPlaybackRoute?.(url);
    if (special) return special;
  }
  for (const site of definitions) {
    if ((!includePlanned && !site.active) || !hostMatches(site, url)) continue;
    const resolved = site.resolveRoute(url);
    if (!resolved) continue;
    return Object.freeze({
      siteId: site.id,
      siteName: site.name,
      active: site.active,
      isPlaybackPage: true,
      mediaId: resolved.mediaId,
      watchId: resolved.watchId,
      contextKey: resolved.contextKey,
      playbackUrl: resolved.playbackUrl,
      url: url.href,
    });
  }
  const site = definitions.find((candidate) => (includePlanned || candidate.active) && hostMatches(candidate, url));
  return site ? Object.freeze({
    siteId: site.id,
    siteName: site.name,
    active: site.active,
    isPlaybackPage: false,
    mediaId: "",
    watchId: "",
    contextKey: "",
    playbackUrl: site.homeUrl,
    url: url.href,
  }) : null;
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

function activeMatchPatterns(registration?: SiteRegistration): string[] {
  return definitions.filter((site) => site.active && (!registration || site.registration === registration))
    .flatMap(matchesForDefinition);
}

function siteMatchPatterns(siteId: string): string[] {
  if (siteId === youtubePrivacyEmbed.id) return [...youtubePrivacyEmbed.matches];
  const site = byId.get(siteId);
  return site ? matchesForDefinition(site) : [];
}

function listSites({
  includePlanned = false,
  registration,
}: { includePlanned?: boolean; registration?: SiteRegistration } = {}): readonly SiteDescriptor[] {
  return Object.freeze(
    definitions
      .filter((site) => (includePlanned || site.active) && (!registration || site.registration === registration))
      .map((site) => Object.freeze({
        id: site.id,
        name: site.name,
        active: site.active,
        registration: site.registration,
        homeUrl: site.homeUrl,
        matches: Object.freeze(matchesForDefinition(site)),
      })),
  );
}

function staticSiteIds(): string[] {
  return definitions.filter((site) => site.active && site.registration === "static").map((site) => site.id);
}

function optionalSiteSpecs(): OptionalSiteSpec[] {
  return [
    ...definitions
      .filter((site) => site.active && site.registration === "optional")
      .map((site) => ({ id: site.id, matches: Object.freeze(matchesForDefinition(site)), ...(site.allFrames ? { allFrames: true } : {}) })),
    youtubePrivacyEmbed,
  ];
}

function allowsSubtitleUrl(pageUrl: string, subtitleUrl: string): boolean {
  const context = siteForUrl(pageUrl);
  if (!context?.mediaId) return false;
  return byId.get(context.siteId)?.allowsSubtitleUrl?.(pageUrl, subtitleUrl) === true;
}

function getSite(siteId: string): { id: string; name: string; active: boolean; registration: SiteRegistration; homeUrl: string } | null {
  const site = byId.get(siteId);
  return site
    ? Object.freeze({ id: site.id, name: site.name, active: site.active, registration: site.registration, homeUrl: site.homeUrl })
    : null;
}

export {
  bilibiliPlaybackPath,
  siteForUrl,
  mediaIdFromUrl,
  canonicalMediaId,
  isValidMediaId,
  activeMatchPatterns,
  siteMatchPatterns,
  listSites,
  staticSiteIds,
  optionalSiteSpecs,
  allowsSubtitleUrl,
  getSite,
};
