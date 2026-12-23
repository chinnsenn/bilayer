// [INPUT]: Bilibili 播放路由、pagelist、原生播放器快照与正文授权复核。
// [OUTPUT]: 提供规范播放身份、轨道列表与字幕正文。
// [POS]: 在后台解析轨道身份，并在访问字幕 CDN 前核验请求仍有效。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { bilibiliPlaybackPath } from "../siteRegistry";
import { isRecord, type JsonObject } from "./types";

type VideoKind = "bvid" | "aid";
export interface PlaybackRoute {
  siteId: "bilibili";
  videoId: string;
  videoKind: VideoKind;
  page: number;
  contextKey: string;
}
interface ReadDiagnostic {
  stage: string;
  reason?: string;
  httpStatus?: number;
  [key: string]: unknown;
}
interface PlayerSubtitleRow {
  id?: number;
  id_str?: string;
  lan: string;
  lan_doc: string;
  type?: unknown;
  ai_type?: unknown;
  ai_status?: number;
  is_lock?: boolean;
  subtitle_url: string;
}
interface PlayerSnapshot {
  bvid: string;
  aid: number;
  needLogin?: boolean;
  subtitles: PlayerSubtitleRow[] | null;
  reportedTrackCount: number | null;
  trackListComplete: boolean;
}
export interface PagePlayerRequest {
  route: PlaybackRoute;
  cid: number;
  signal?: AbortSignal;
}
export interface PagePlayerResponse {
  ok?: boolean;
  reason?: unknown;
  status?: unknown;
  apiCode?: unknown;
  player?: unknown;
}
export type RequestPagePlayer = (request: PagePlayerRequest) => Promise<PagePlayerResponse>;
interface TrackEntry {
  key: string;
  id: string;
  rawLanguage: string;
  sourceIdentity: string;
  label: string;
  language: string;
  url: URL;
  row: JsonObject;
}
interface SnapshotOk {
  ok: true;
  cid: number;
  player: PlayerSnapshot;
  playerStatus: number | null;
}
interface SnapshotFailure {
  ok: false;
  errorCode: string;
  readDiagnostic: ReadDiagnostic;
}
type SnapshotResult = SnapshotOk | SnapshotFailure;
interface JsonResult {
  ok: boolean;
  status: number | null;
  reason?: string;
  payload?: unknown;
}
export interface ResolvedTrack {
  key: string;
  label: string;
  language: string;
  type: string;
  needsResolution: boolean;
  format: string;
}
export interface ResolveFailure {
  ok: false;
  errorCode: string;
  readDiagnostic: ReadDiagnostic;
}
export interface ResolveSuccess {
  ok: true;
  contextKey: string;
  mediaId: string;
  watchId: string;
  page: number;
  cid: number;
  aid: number;
  availability: "available" | "unread" | "none";
  readDiagnostic: ReadDiagnostic;
  tracksUnread: boolean;
  tracks: ResolvedTrack[];
}
export type ResolveResult = ResolveSuccess | ResolveFailure;
export type FetchTrackResult =
  | { ok: true; status: number | null; contentType: string; text: string }
  | { ok: false; status?: number | null; errorCode: string; readDiagnostic: ReadDiagnostic };
interface ServiceOptions {
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}

const API_ORIGIN = "https://api.bilibili.com";
const SUBTITLE_HOST = "aisubtitle.hdslb.com";
const REQUEST_TIMEOUT_MS = 8000;
const MAX_API_BODY_BYTES = 2_000_000;
const MAX_SUBTITLE_BODY_BYTES = 8_000_000;
const VIDEO_ID_PATTERN = /^(BV[0-9A-Za-z]{10}|av[1-9][0-9]{0,15})$/;
const TRACK_ID_PATTERN = /^[\w.-]{1,80}$/;
const TRACK_KEY_PATTERN = /^bilibili:[\w.-]{1,80}:[\w-]{1,32}:[\w.-]{1,65}$/;
/** 页面桥可交付的失败原因；新增原因必须同时登记在 sender_context 与 content 的白名单。 */
const READ_REASONS = new Set([
  "http_error",
  "response_unreadable",
  "request_failed",
  "page_changed",
  "native_unobserved",
  "bridge_unavailable"
]);

function parsePlaybackUrl(value: unknown): Readonly<PlaybackRoute> | null {
  let url: URL;
  try { url = new URL(String(value)); } catch { return null; }
  if (url.protocol !== "https:" || !["bilibili.com", "www.bilibili.com"].includes(url.hostname) ||
      url.username || url.password || url.port) return null;
  const match = url.pathname.match(bilibiliPlaybackPath);
  if (!match) return null;
  const pages = url.searchParams.getAll("p");
  if (pages.length > 1 || (pages.length === 1 && !/^[1-9][0-9]{0,5}$/.test(pages[0]))) return null;
  const page = pages.length ? Number(pages[0]) : 1;
  if (!Number.isSafeInteger(page) || page < 1) return null;
  const videoId = match[1];
  return Object.freeze({
    siteId: "bilibili",
    videoId,
    videoKind: videoId.startsWith("BV") ? "bvid" : "aid",
    page,
    contextKey: "bilibili:" + videoId + ":p:" + page
  });
}

function routeMatches(value: unknown, contextKey: string): boolean {
  const route = parsePlaybackUrl(value);
  return Boolean(route && route.contextKey === contextKey);
}

function createService({ fetchImpl = globalThis.fetch, requestTimeoutMs = REQUEST_TIMEOUT_MS }: ServiceOptions = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("Bilibili context requires fetch");
  const timeoutMs = Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs >= 1 && requestTimeoutMs <= 30000
    ? requestTimeoutMs : REQUEST_TIMEOUT_MS;
  const snapshotRequests = new Map<string, Promise<SnapshotResult>>();

  async function resolve(
    pageUrl: unknown,
    expectedContextKey: string,
    requestPagePlayer: RequestPagePlayer | undefined,
    requestScope: unknown = ""
  ): Promise<ResolveResult> {
    const route = parsePlaybackUrl(pageUrl);
    if (!route || route.contextKey !== expectedContextKey) {
      return { ok: false, errorCode: "context_mismatch", readDiagnostic: diagnostic("context", "route_mismatch") };
    }
    const snapshot = await singleFlight(
      snapshotRequests,
      scopeKey(requestScope, route.contextKey),
      () => loadSnapshot(route, requestPagePlayer)
    );
    if (!snapshot.ok) return snapshot;
    const hasReadableTrackList = Array.isArray(snapshot.player.subtitles) && snapshot.player.trackListComplete;
    const tracks = hasReadableTrackList ? normalizeTracks(snapshot.player.subtitles ?? []) : [];
    const needLogin = snapshot.player.needLogin;
    const availability = tracks.length && hasReadableTrackList ? "available"
      : !hasReadableTrackList || typeof needLogin !== "boolean" || needLogin ||
        (snapshot.player.reportedTrackCount ?? 0) > 0 ? "unread" : "none";
    return {
      ok: true,
      contextKey: route.contextKey,
      mediaId: "bilibili:" + snapshot.player.bvid + ":" + snapshot.cid,
      watchId: snapshot.player.bvid,
      page: route.page,
      cid: snapshot.cid,
      aid: snapshot.player.aid,
      availability,
      readDiagnostic: trackListDiagnostic(snapshot.player, snapshot.playerStatus, tracks.length),
      tracksUnread: availability === "unread",
      tracks
    };
  }

  async function fetchTrack(
    pageUrl: unknown,
    expectedContextKey: string,
    expectedMediaId: string,
    trackKey: unknown,
    requestPagePlayer: RequestPagePlayer | undefined,
    signal?: AbortSignal,
    requestScope: unknown = "",
    isCurrent?: () => Promise<boolean>,
  ): Promise<FetchTrackResult> {
    const route = parsePlaybackUrl(pageUrl);
    if (!route || route.contextKey !== expectedContextKey) {
      return { ok: false, errorCode: "context_mismatch", readDiagnostic: diagnostic("context", "page_changed") };
    }
    const snapshot = await singleFlight(
      snapshotRequests,
      scopeKey(requestScope, route.contextKey),
      () => loadSnapshot(route, requestPagePlayer, signal)
    );
    if (!snapshot.ok) {
      return { ok: false, errorCode: snapshot.errorCode ?? "player_unreadable",
        readDiagnostic: snapshot.readDiagnostic ?? diagnostic("player", "request_failed") };
    }
    if ("bilibili:" + snapshot.player.bvid + ":" + snapshot.cid !== expectedMediaId) {
      return { ok: false, errorCode: "context_mismatch", readDiagnostic: diagnostic("player", "identity_mismatch", snapshot.playerStatus) };
    }
    if (!Array.isArray(snapshot.player.subtitles) || snapshot.player.trackListComplete !== true) {
      return { ok: false, errorCode: "tracks_unreadable", readDiagnostic: diagnostic("tracks", "list_unreadable", snapshot.playerStatus) };
    }
    const trackEntries = normalizedTrackEntries(snapshot.player.subtitles, true);
    const candidate = resolveCurrentTrack(trackEntries, trackKey);
    if (!candidate) {
      return {
        ok: false,
        errorCode: "track_unavailable",
        readDiagnostic: diagnostic("tracks", "track_unavailable", snapshot.playerStatus, {
          trackLookup: {
            source: "native-wbi",
            ...(TRACK_KEY_PATTERN.test(String(trackKey)) ? { requestedTrackKey: trackKey } : {}),
            availableTrackCount: trackEntries.length,
            availableTrackKeys: trackEntries.slice(0, 8).map(({ key }) => key)
          }
        })
      };
    }
    const url = normalizeSubtitleUrl(candidate.url);
    if (!url) {
      return {
        ok: false,
        errorCode: "subtitle_url_untrusted",
        readDiagnostic: diagnostic("tracks", "subtitle_url_untrusted", snapshot.playerStatus)
      };
    }

    if (isCurrent && !await isCurrent()) {
      return { ok: false, errorCode: "context_changed", readDiagnostic: diagnostic("context", "page_changed") };
    }
    try {
      return await fetchWithTimeout(fetchImpl, url.href, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal
      }, async (response) => {
        const status = safeHttpStatus(response.status);
        if (!response.ok) {
          return { ok: false, status, errorCode: "subtitle_http_error",
            readDiagnostic: diagnostic("subtitle", "http_error", status) };
        }
        const text = await response.text();
        if (new TextEncoder().encode(text).length > MAX_SUBTITLE_BODY_BYTES) {
          return { ok: false, status, errorCode: "subtitle_too_large",
            readDiagnostic: diagnostic("subtitle", "response_unreadable", status) };
        }
        return {
          ok: true,
          status,
          contentType: response.headers?.get?.("content-type") ?? "",
          text
        };
      }, timeoutMs);
    } catch {
      return { ok: false, status: null, errorCode: "subtitle_unavailable",
        readDiagnostic: diagnostic("subtitle", "request_failed") };
    }
  }

  async function loadSnapshot(
    route: PlaybackRoute,
    requestPagePlayer: RequestPagePlayer | undefined,
    signal?: AbortSignal
  ): Promise<SnapshotResult> {
    const pages = await requestJson(pageListUrl(route), { credentials: "omit", signal });
    if (!pages.ok) {
      return { ok: false, errorCode: "api_unavailable", readDiagnostic: diagnostic("pagelist", pages.reason, pages.status) };
    }
    if (!isRecord(pages.payload) || pages.payload.code !== 0) {
      return { ok: false, errorCode: "api_unreadable", readDiagnostic: diagnostic("pagelist", "api_rejected", pages.status) };
    }
    const cid = cidForPage(pages.payload, route.page);
    if (!cid) {
      return { ok: false, errorCode: "page_unavailable", readDiagnostic: diagnostic("pagelist", "page_unavailable", pages.status) };
    }

    if (typeof requestPagePlayer !== "function") {
      return { ok: false, errorCode: "api_unavailable", readDiagnostic: diagnostic("player", "request_failed") };
    }
    let playerResponse: PagePlayerResponse;
    try { playerResponse = await requestPagePlayer({ route, cid, signal }); }
    catch { playerResponse = { ok: false, reason: "request_failed" }; }
    const playerStatus = safeHttpStatus(playerResponse?.status);
    if (playerResponse?.ok !== true) {
      const reason = typeof playerResponse.reason === "string" && READ_REASONS.has(playerResponse.reason)
        ? playerResponse.reason
        : "request_failed";
      return { ok: false, errorCode: "api_unavailable", readDiagnostic: diagnostic("player", reason, playerStatus) };
    }
    if (playerResponse.apiCode !== 0) {
      return { ok: false, errorCode: "api_unreadable", readDiagnostic: diagnostic("player", "api_rejected", playerStatus) };
    }
    const player = readPlayerSnapshot(playerResponse.player, route, cid);
    if (!player) {
      return { ok: false, errorCode: "player_unreadable", readDiagnostic: diagnostic("player", "identity_mismatch", playerStatus) };
    }

    // CID 权威来自后台 pagelist；页面登录会话的原生 WBI 响应仅给候选身份与轨道，后台逐项复核。
    return { ok: true, cid, player, playerStatus };
  }

  async function requestJson(url: string, options: RequestInit): Promise<JsonResult> {
    try {
      return await fetchWithTimeout(fetchImpl, url, options, async (response) => {
        const status = safeHttpStatus(response.status);
        if (!response.ok) return { ok: false, status, reason: "http_error" };
        const contentType = response.headers?.get?.("content-type") ?? "";
        if (!/\bjson\b/i.test(contentType)) return { ok: false, status, reason: "response_unreadable" };
        const text = await response.text();
        if (new TextEncoder().encode(text).length > MAX_API_BODY_BYTES) {
          return { ok: false, status, reason: "response_unreadable" };
        }
        try { return { ok: true, status, payload: JSON.parse(text) }; }
        catch { return { ok: false, status, reason: "response_unreadable" }; }
      }, timeoutMs);
    } catch {
      return { ok: false, status: null, reason: "request_failed" };
    }
  }

  return Object.freeze({ resolve, fetchTrack });

  async function fetchWithTimeout<T>(
    fetcher: typeof fetch,
    url: string,
    options: RequestInit,
    consume: (response: Response) => Promise<T>,
    timeoutDurationMs: number
  ): Promise<T> {
    const controller = new AbortController();
    const externalSignal = options.signal;
    const abort = () => controller.abort();
    if (externalSignal?.aborted) controller.abort();
    else externalSignal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, timeoutDurationMs);
    try {
      const response = await fetcher(url, {
        ...options,
        signal: controller.signal,
        cache: "no-store",
        redirect: "error"
      });
      return await consume(response);
    } finally {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", abort);
    }
  }

  async function singleFlight<T>(pending: Map<string, Promise<T>>, key: string, task: () => Promise<T>): Promise<T> {
    const existing = pending.get(key);
    if (existing) return existing;
    const request = Promise.resolve().then(task);
    pending.set(key, request);
    try { return await request; }
    finally { if (pending.get(key) === request) pending.delete(key); }
  }
}

function pageListUrl(route: PlaybackRoute): string {
  const url = new URL("/x/player/pagelist", API_ORIGIN);
  url.searchParams.set(route.videoKind, route.videoKind === "aid" ? route.videoId.slice(2) : route.videoId);
  return url.href;
}

function scopeKey(scope: unknown, contextKey: string): string {
  return (typeof scope === "string" ? scope.slice(0, 80) : "") + "|" + contextKey;
}

function cidForPage(payload: unknown, page: number): number {
  if (!isRecord(payload) || payload.code !== 0 || !Array.isArray(payload.data)) return 0;
  const matches = payload.data.filter((item: unknown): item is JsonObject & { cid: number } =>
    isRecord(item) && item.page === page && typeof item.cid === "number" && Number.isSafeInteger(item.cid) && item.cid > 0);
  return matches.length === 1 ? matches[0].cid : 0;
}

function trackListDiagnostic(player: PlayerSnapshot, status: number | null, normalizedTrackCount: number): ReadDiagnostic {
  if (normalizedTrackCount > 0) return diagnostic("tracks", "available", status);
  if (!Array.isArray(player.subtitles) || player.trackListComplete !== true ||
      player.reportedTrackCount === null || !Number.isSafeInteger(player.reportedTrackCount)) {
    return diagnostic("tracks", "list_unreadable", status);
  }
  if (player.needLogin === true) return diagnostic("tracks", "login_required", status);
  if (typeof player.needLogin !== "boolean") return diagnostic("tracks", "login_state_unreadable", status);
  if (player.reportedTrackCount > 0) return diagnostic("tracks", "tracks_unrecognized", status);
  return diagnostic("tracks", "none", status);
}

function diagnostic(stage: string, reason: string | undefined, status: unknown = null, metadata: JsonObject | null = null): ReadDiagnostic {
  const httpStatus = safeHttpStatus(status);
  return {
    stage,
    reason,
    ...(httpStatus ? { httpStatus } : {}),
    ...(metadata && typeof metadata === "object" ? metadata : {})
  };
}

function safeHttpStatus(value: unknown): number | null {
  const status = Number(value);
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
}

function readPlayerSnapshot(source: unknown, route: PlaybackRoute, expectedCid: number): PlayerSnapshot | null {
  if (!isRecord(source)) return null;
  const bvid = typeof source?.bvid === "string" ? source.bvid : "";
  const aid = Number(source?.aid);
  const cid = Number(source?.cid);
  if (!VIDEO_ID_PATTERN.test(bvid) || !bvid.startsWith("BV") ||
      !Number.isSafeInteger(aid) || aid < 1 || cid !== expectedCid ||
      (route.videoKind === "bvid" && bvid !== route.videoId) ||
      (route.videoKind === "aid" && aid !== Number(route.videoId.slice(2)))) return null;
  const subtitles = Array.isArray(source.subtitles) ? source.subtitles.slice(0, 128).map((row: unknown): PlayerSubtitleRow | null => {
    if (!isRecord(row)) return null;
    const lan = safeText(row.lan, 32);
    const id = normalizeTrackId(row.id_str ?? row.id);
    const url = normalizeSubtitleUrl(row.subtitle_url, aid, cid);
    if (!id || !lan || !url) return null;
    return {
      ...(typeof row.id === "number" && Number.isSafeInteger(row.id) && row.id > 0 ? { id: row.id } : {}),
      ...(typeof row.id_str === "string" && TRACK_ID_PATTERN.test(row.id_str) ? { id_str: row.id_str } : {}),
      lan,
      lan_doc: safeText(row.lan_doc, 160),
      ...(safeToken(row.type) ? { type: row.type } : {}),
      ...(safeToken(row.ai_type) ? { ai_type: row.ai_type } : {}),
      ...(typeof row.ai_status === "number" && Number.isSafeInteger(row.ai_status) ? { ai_status: row.ai_status } : {}),
      ...(typeof row.is_lock === "boolean" ? { is_lock: row.is_lock } : {}),
      subtitle_url: url.href
    };
  }).filter((row): row is PlayerSubtitleRow => row !== null) : null;
  return {
    bvid,
    aid,
    ...(typeof source.needLogin === "boolean" ? { needLogin: source.needLogin } : {}),
    subtitles,
    reportedTrackCount: typeof source.reportedTrackCount === "number" &&
      Number.isSafeInteger(source.reportedTrackCount) && source.reportedTrackCount >= 0
      ? source.reportedTrackCount
      : null,
    trackListComplete: source.trackListComplete === true
  };
}

function normalizedTrackEntries(rows: unknown[], includeDuplicateKeys = false): TrackEntry[] {
  const candidates: TrackEntry[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const rawLanguage = safeText(row.lan, 32);
    const language = normalizeLanguage(rawLanguage);
    const id = normalizeTrackId(row.id_str ?? row.id);
    if (!rawLanguage || !/^[\w-]{1,32}$/.test(rawLanguage) || !language || !id) continue;
    const label = safeText(row.lan_doc, 160) || language;
    const url = normalizeSubtitleUrl(row.subtitle_url);
    if (!url) continue;
    const sourceIdentity = (safeToken(row.ai_type) || "u") + "-" + (safeToken(row.type) || "u");
    const key = "bilibili:" + encodeURIComponent(id) + ":" + encodeURIComponent(rawLanguage) + ":" + encodeURIComponent(sourceIdentity);
    candidates.push({ key, id, rawLanguage, sourceIdentity, label, language, url, row });
  }
  if (includeDuplicateKeys) return candidates;
  const counts = new Map<string, number>();
  for (const item of candidates) counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
  return candidates.filter((item) => counts.get(item.key) === 1);
}

function resolveCurrentTrack(trackEntries: TrackEntry[], requestedKey: unknown): TrackEntry | null {
  const exact = trackEntries.filter((item) => item.key === requestedKey);
  return exact.length === 1 ? exact[0] : null;
}

function normalizeTracks(rows: unknown[]) {
  return normalizedTrackEntries(rows).map(({ key, label, language }) => ({
    key, label, language, type: "native", needsResolution: true, format: "bilibili-subtitle-json"
  }));
}

function normalizeTrackId(value: unknown): string {
  if (typeof value === "string") return TRACK_ID_PATTERN.test(value) ? value : "";
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return "";
}

function safeToken(value: unknown): string {
  if (typeof value === "string" && /^[\w.-]{1,32}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return "";
}

/**
 * ai- 前缀只表示自动生成来源，不改变语言：剥掉后统一大小写形式，
 * 让 asr 轨与同语言人工轨落到同一语言族（否则 R8 的族内 human 优先永远匹配不上）。
 */
function normalizeLanguage(value: unknown): string {
  const language = safeText(value, 32);
  const base = language.replace(/^ai[-_]/i, "");
  return /^jp$/i.test(base) || /^ja$/i.test(base) ? "ja" : base;
}

function normalizeSubtitleUrl(value: unknown, expectedAid = 0, expectedCid = 0): URL | null {
  let url: URL;
  try { url = new URL(String(value ?? ""), "https://" + SUBTITLE_HOST + "/"); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== SUBTITLE_HOST || url.username || url.password || url.port ||
      !url.pathname.startsWith("/") || url.pathname.startsWith("//") ||
      !subtitlePathMatchesPlayer(url, expectedAid, expectedCid)) return null;
  return url;
}

function subtitlePathMatchesPlayer(url: URL, expectedAid: number, expectedCid: number): boolean {
  if (!Number.isSafeInteger(expectedAid) || expectedAid < 1 ||
      !Number.isSafeInteger(expectedCid) || expectedCid < 1) return true;
  let segments: string[];
  try { segments = url.pathname.split("/").map((segment) => decodeURIComponent(segment)); }
  catch { return false; }
  const productionIndexes = segments.flatMap((segment, index) => segment === "prod" ? [index] : []);
  if (productionIndexes.length === 0) return true;
  if (productionIndexes.length !== 1) return false;
  const index = productionIndexes[0];
  const productionIdentity = segments[index + 1] ?? "";
  const verifiedPrefix = String(expectedAid) + String(expectedCid);
  return productionIdentity.startsWith(verifiedPrefix) &&
    /^[0-9a-f]{32}$/i.test(productionIdentity.slice(verifiedPrefix.length)) &&
    segments.slice(index + 2).every((segment) => segment === "");
}

function safeText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

export { parsePlaybackUrl, routeMatches, normalizeSubtitleUrl, createService };
