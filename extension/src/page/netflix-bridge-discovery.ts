import { MAX_BRIDGE_SCAN_NODES, oversizeBodyText } from "../ingestLimits";
import { hasUrlCredentials } from "../urlSafety";
import type { NetflixPlotMetadata } from "../episodePlotContext";

export interface NetflixWorkMetadata {
  netflixId: string;
  netflixKind: "series" | "standalone";
  title?: string;
  titles?: string[];
  year?: number;
  originalLanguage?: string;
  seasonCount?: number;
  episodeCount?: number;
  plot?: NetflixPlotMetadata;
}

export type UnknownRecord = Record<string, unknown>;
export interface NetflixDownloadableEntry { downloadUrls?: Record<string, string>; urls?: Array<{ url: string }> }
export interface NetflixSanitizedTrack {
  trackId?: string; id?: string; new_track_id?: string; downloadableId?: string;
  bcp47?: string; language?: string; languageCode?: string; locale?: string;
  displayName?: string; languageDescription?: string; label?: string; name?: string;
  rawTrackType?: string; trackType?: string; type?: string; trackVariant?: string;
  isNoneTrack?: boolean; isForcedNarrative?: boolean; isForced?: boolean; isImageBased?: boolean;
  rank?: number; url?: string; downloadUrl?: string; downloadUrls?: Record<string, string>;
  downloadables?: Record<string, NetflixDownloadableEntry>;
  ttDownloadables?: Record<string, NetflixDownloadableEntry>;
  source?: "player-api";
}
export type NetflixPublishedPayload =
  | {
      source: "player-api"; playerApi: true; movieId: string; activeTrack: NetflixSanitizedTrack | null;
      selectionKnown: boolean; audioLanguage: string; siteLanguage: string;
      cause: "extension" | "external"; operationId: string; tracks: NetflixSanitizedTrack[];
      work?: NetflixWorkMetadata;
    }
  | { source: "manifest"; movieId: string; timedtexttracks: NetflixSanitizedTrack[] }
  | { source: "network"; tracks: NetflixSanitizedTrack[] };
export interface NetflixDiscoveryOptions { isDisposed: () => boolean; onPayload: (url: string, payload: unknown) => void }
export interface NetflixDiscoveryHandle { dispose: () => void }
export interface ObjectScanResult { objects: UnknownRecord[]; complete: boolean; isManifest: boolean }

const PROFILE_HINTS = ["webvtt-lssdh-ios8", "webvtt-lssdh", "dfxp-ls-sdh", "dfxp-ls-sdh-ios8", "simplesdh"] as const;
const MAX_SCAN_DEPTH = 14;
const SANITIZE_TRACK_KEYS = [
  "trackId", "id", "new_track_id", "downloadableId", "bcp47", "language", "languageCode", "locale",
  "displayName", "languageDescription", "label", "name", "rawTrackType", "trackType", "type",
  "trackVariant", "isNoneTrack", "isForcedNarrative", "isForced", "isImageBased", "rank"
] as const;
const BOOLEAN_TRACK_KEYS: Record<string, true> = { isNoneTrack: true, isForcedNarrative: true, isForced: true, isImageBased: true };
const MANIFEST_URL_PATTERN = /manifest|licensedManifest/i;

export function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}
export function safeCall<T>(callback: () => T): T | undefined {
  try { return callback(); } catch { return undefined; }
}
export function readTrackId(track: unknown): string {
  const record = asRecord(track);
  return record ? String(record.trackId ?? record.id ?? record.new_track_id ?? "") : "";
}
export function looksRelevant(value: unknown): boolean {
  const text = String(value ?? "");
  return /timedtext|timed-text|subtitle|subtitles|closedcaptions|dfxp|webvtt|ttml/i.test(text) ||
    /nflxvideo.*(?:text|vtt|dfxp)|[?&](?:bcp47|lang|language|locale|tlang|trackLang)=/i.test(text);
}

export function safeSubtitleUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 8192) return "";
  try {
    const url = new URL(value, window.location.href);
    const host = url.hostname.toLowerCase();
    const allowed = host === "netflix.com" || host.endsWith(".netflix.com") || host === "nflxvideo.net" || host.endsWith(".nflxvideo.net");
    if (url.protocol !== "https:" || !allowed || hasUrlCredentials(url) || (url.port && url.port !== "443")) return "";
    return url.href;
  } catch { return ""; }
}

export function safeTrackField(key: string, value: unknown): string | number | boolean | undefined {
  if (value == null) return undefined;
  if (BOOLEAN_TRACK_KEYS[key] === true) return Boolean(value);
  if (key === "rank") return Number.isFinite(Number(value)) ? Number(value) : undefined;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
  const maxLength = key === "movieId" ? 128 : key.toLowerCase().includes("id") ? 512 : 500;
  const text = String(value).slice(0, maxLength);
  return key === "movieId" && !/^[\w:-]+$/.test(text) ? undefined : text;
}

export function sanitizeUrlMap(value: unknown): Record<string, string> | null {
  const record = asRecord(value);
  if (!record) return null;
  const result: Record<string, string> = {};
  for (const [key, rawUrl] of Object.entries(record).slice(0, 8)) {
    const url = safeSubtitleUrl(rawUrl);
    if (url) result[String(key).slice(0, 80)] = url;
  }
  return Object.keys(result).length ? result : null;
}

export function sanitizeDownloadables(value: unknown): Record<string, NetflixDownloadableEntry> | null {
  const record = asRecord(value);
  if (!record) return null;
  const result: Record<string, NetflixDownloadableEntry> = {};
  for (const [format, rawEntry] of Object.entries(record).slice(0, 24)) {
    const entry = asRecord(rawEntry);
    if (!entry) continue;
    const clean: NetflixDownloadableEntry = {};
    const downloadUrls = sanitizeUrlMap(entry.downloadUrls);
    if (downloadUrls) clean.downloadUrls = downloadUrls;
    if (Array.isArray(entry.urls)) {
      const urls = entry.urls.map((item) => safeSubtitleUrl(asRecord(item)?.url)).filter(Boolean).slice(0, 8);
      if (urls.length) clean.urls = urls.map((url) => ({ url }));
    }
    if (Object.keys(clean).length) result[String(format).slice(0, 80)] = clean;
  }
  return Object.keys(result).length ? result : null;
}

export function sanitizeTrack(track: unknown): NetflixSanitizedTrack | null {
  const record = asRecord(track);
  if (!record) return null;
  const output: UnknownRecord = {};
  for (const key of SANITIZE_TRACK_KEYS) {
    const value = safeTrackField(key, safeCall(() => record[key]));
    if (value !== undefined) output[key] = value;
  }
  for (const key of ["url", "downloadUrl"] as const) {
    const value = safeSubtitleUrl(safeCall(() => record[key]));
    if (value) output[key] = value;
  }
  const downloadUrls = sanitizeUrlMap(safeCall(() => record.downloadUrls));
  if (downloadUrls) output.downloadUrls = downloadUrls;
  for (const key of ["downloadables", "ttDownloadables"] as const) {
    const value = sanitizeDownloadables(safeCall(() => record[key]));
    if (value) output[key] = value;
  }
  if (record.source === "player-api") output.source = "player-api";
  return Object.keys(output).length ? (output as NetflixSanitizedTrack) : null;
}

export function sanitizePublishedPayload(payload: unknown): NetflixPublishedPayload | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (record.playerApi === true && Array.isArray(record.tracks)) {
    const tracks = record.tracks.map(sanitizeTrack).filter((track): track is NetflixSanitizedTrack => track !== null).slice(0, 100);
    const movieId = safeTrackField("movieId", record.movieId);
    const workRecord = asRecord(record.work);
    const netflixId = typeof workRecord?.netflixId === "string" ? workRecord.netflixId : "";
    const title = typeof workRecord?.title === "string" ? workRecord.title.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500) : "";
    const netflixKind = workRecord?.netflixKind;
    const work: NetflixWorkMetadata | null = /^\d{1,20}$/.test(netflixId)
      && (netflixKind === "series" && netflixId !== movieId || netflixKind === "standalone" && netflixId === movieId)
      ? { netflixId, netflixKind, ...(title ? { title } : {}) } : null;
    if (work && workRecord) {
      for (const field of ["year", "seasonCount", "episodeCount"] as const) {
        const value = workRecord[field];
        if (typeof value === "number" && Number.isSafeInteger(value) && value > 0
          && (field !== "year" || value >= 1000 && value <= 9999)) work[field] = value;
      }
      if (typeof workRecord.originalLanguage === "string" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(workRecord.originalLanguage)) {
        work.originalLanguage = workRecord.originalLanguage;
      }
      if (Array.isArray(workRecord.titles)) {
        const titles = workRecord.titles.slice(0, 4).filter((value): value is string => typeof value === "string")
          .map((value) => value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500)).filter(Boolean);
        if (titles.length) work.titles = [...new Set(titles)];
      }
    }
    return {
      source: "player-api", playerApi: true, movieId: typeof movieId === "string" ? movieId : "",
      activeTrack: sanitizeTrack(record.activeTrack), selectionKnown: record.selectionKnown === true,
      audioLanguage: String(record.audioLanguage ?? "").slice(0, 80),
      siteLanguage: String(record.siteLanguage ?? "").slice(0, 80),
      cause: record.cause === "extension" ? "extension" : "external",
      operationId: typeof record.operationId === "string" ? record.operationId.slice(0, 160) : "",
      tracks,
      ...(work ? { work } : {})
    };
  }
  const root = asRecord(record.result) ?? record;
  const tracks = collectObjects(root, { filter: isTrackCandidate, limit: 100 }).objects
    .map(sanitizeTrack).filter((track): track is NetflixSanitizedTrack => track !== null).slice(0, 100);
  if (!tracks.length) return null;
  const movieId = safeTrackField("movieId", safeCall(() => root.movieId));
  return typeof movieId === "string" && movieId ? { source: "manifest", movieId, timedtexttracks: tracks } : { source: "network", tracks };
}

/** 有界迭代扫描：节点预算与深度限制共存，超预算返回 incomplete，调用方放弃该条提取。 */
export function collectObjects(
  value: unknown,
  options?: { filter?: (record: UnknownRecord) => boolean; limit?: number }
): ObjectScanResult {
  const objects: UnknownRecord[] = [];
  const seenObjects = new WeakSet<object>();
  const stack: Array<{ node: object; depth: number }> = [];
  const filter = options?.filter;
  const limit = options?.limit ?? Number.POSITIVE_INFINITY;
  let visited = 0;
  let isManifest = false;
  if (isTraversableObject(value)) stack.push({ node: value, depth: 0 });
  while (stack.length > 0 && objects.length < limit) {
    if (visited >= MAX_BRIDGE_SCAN_NODES) return { objects, complete: false, isManifest };
    const current = stack.pop();
    if (!current || current.depth > MAX_SCAN_DEPTH || seenObjects.has(current.node)) continue;
    seenObjects.add(current.node);
    visited += 1;
    if (!Array.isArray(current.node)) {
      const record = current.node as UnknownRecord;
      if (!filter || filter(record)) objects.push(record);
      if (!isManifest && isManifestRequestObject(record)) isManifest = true;
    }
    const keys = safeCall(() => Object.keys(current.node));
    if (!keys) continue;
    for (const key of keys) {
      const child = safeCall(() => (current.node as UnknownRecord)[key]);
      if (isTraversableObject(child)) stack.push({ node: child, depth: current.depth + 1 });
    }
  }
  return { objects, complete: true, isManifest };
}

function isTraversableObject(value: unknown): value is object {
  return Boolean(
    value && typeof value === "object" &&
    !(value instanceof Date || value instanceof RegExp || value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value) || value instanceof Error || value instanceof URL)
  );
}
function isManifestPayload(value: unknown): boolean {
  const record = asRecord(value);
  const result = asRecord(record?.result) ?? record;
  return Boolean(result?.movieId && (Array.isArray(result.timedtexttracks) || Array.isArray(result.textTracks)));
}
function isManifestRequestObject(record: UnknownRecord): boolean {
  const rawUrl = safeCall(() => record.url);
  return typeof rawUrl === "string" && MANIFEST_URL_PATTERN.test(rawUrl);
}
function isTrackCandidate(value: UnknownRecord): boolean {
  const downloadables = asRecord(safeCall(() => value.ttDownloadables));
  const hasLanguage = Boolean(value.bcp47 ?? value.language ?? value.languageCode ?? value.locale ?? downloadables?.bcp47);
  const hasTrackIdentity = Boolean(value.trackId ?? value.id ?? value.new_track_id ?? value.downloadableId);
  const hasDownload = Boolean(value.url ?? value.downloadUrl ?? value.downloadUrls ?? value.downloadables ?? value.ttDownloadables);
  return hasLanguage && (hasTrackIdentity || hasDownload);
}

function maybeInjectManifestProfileHints(value: unknown): void {
  if (!isTraversableObject(value)) return;
  if (Array.isArray(value)) {
    if (value.length === 0) return;
  } else {
    const record = value as UnknownRecord;
    const keys = safeCall(() => Object.keys(record));
    if (!keys) return;
    let hasObjectChild = false;
    for (const key of keys) {
      const child = safeCall(() => record[key]);
      if (child && typeof child === "object") { hasObjectChild = true; break; }
    }
    if (!hasObjectChild) {
      if (isManifestRequestObject(record) && record.showAllSubDubTracks != null) record.showAllSubDubTracks = true;
      return;
    }
  }
  const scan = collectObjects(value);
  if (!scan.complete || !scan.isManifest) return;
  for (const object of scan.objects) {
    if (Array.isArray(object.profiles)) {
      for (const profile of PROFILE_HINTS) if (!object.profiles.includes(profile)) object.profiles.unshift(profile);
    }
    if (object.showAllSubDubTracks != null) object.showAllSubDubTracks = true;
  }
}

export function installNetflixDiscoveryHooks({ isDisposed, onPayload }: NetflixDiscoveryOptions): NetflixDiscoveryHandle {
  const seen = new Set<string>();
  const cleanups: Array<() => void> = [];
  const originalJsonParse = JSON.parse;
  const originalJsonStringify = JSON.stringify;
  let tornDown = false;

  const parseJson = (text: string): unknown => {
    const trimmed = text.trim();
    if (!trimmed) return {};
    try { return originalJsonParse.call(JSON, trimmed); } catch { return {}; }
  };

  const publishResponse = async (url: string, response: Response): Promise<void> => {
    if (isDisposed() || !looksRelevant(url) || seen.has(url)) return;
    seen.add(url);
    const text = await response.text().catch(() => "");
    if (oversizeBodyText(text) || !looksRelevant(text)) return;
    onPayload(url, parseJson(text));
  };

  JSON.parse = function parse(text: string, reviver?: Parameters<typeof JSON.parse>[1]): unknown {
    const parsed: unknown = originalJsonParse.call(this, text, reviver);
    if (!isDisposed() && typeof text === "string" && text.length >= 24 && !oversizeBodyText(text) &&
        (text.includes("timedtexttracks") || text.includes("textTracks"))) {
      try {
        if (isManifestPayload(parsed)) {
          onPayload("json-parse:manifest", { source: "manifest-json-parse", result: asRecord(parsed)?.result ?? parsed });
        }
      } catch { /* 被动发现失败不得污染宿主 JSON.parse。 */ }
    }
    return parsed;
  };

  JSON.stringify = (function stringify(this: unknown, value: unknown): string {
    if (!isDisposed()) {
      try { maybeInjectManifestProfileHints(value); } catch { /* 被动发现失败不得污染宿主 JSON.stringify。 */ }
    }
    return Reflect.apply(originalJsonStringify, this, arguments) as string;
  }) as typeof JSON.stringify;
  cleanups.push(() => { JSON.parse = originalJsonParse; JSON.stringify = originalJsonStringify; });

  const nativeFetch = window.fetch;
  if (typeof nativeFetch === "function") {
    window.fetch = function bilayerNetflixFetch(...args: Parameters<typeof fetch>): Promise<Response> {
      const input = args[0];
      const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : String(asRecord(input)?.url ?? "");
      const promise = Reflect.apply(nativeFetch, this, args) as Promise<Response>;
      if (isDisposed() || (requestUrl && (!looksRelevant(requestUrl) || seen.has(requestUrl)))) return promise;
      void Promise.resolve(promise).then((response) => {
        if (isDisposed() || !response || typeof response.clone !== "function") return;
        const url = requestUrl || String(response.url ?? "");
        if (looksRelevant(url) && !seen.has(url)) void publishResponse(url, response.clone());
      }).catch(() => {});
      return promise;
    };
    cleanups.push(() => { window.fetch = nativeFetch; });
  }

  if (typeof XMLHttpRequest === "function" && XMLHttpRequest.prototype) {
    const prototype = XMLHttpRequest.prototype;
    const nativeOpen = prototype.open;
    const nativeSend = prototype.send;
    const xhrUrls = new WeakMap<XMLHttpRequest, string>();
    const xhrListeners = new Map<XMLHttpRequest, EventListener>();

    prototype.open = function bilayerNetflixOpen(this: XMLHttpRequest, _method: string, url: string | URL): void {
      xhrUrls.set(this, typeof url === "string" ? url : url instanceof URL ? url.href : String(url ?? ""));
      Reflect.apply(nativeOpen, this, arguments);
    };

    prototype.send = function bilayerNetflixSend(this: XMLHttpRequest): void {
      const xhr = this;
      const loaded: EventListener = () => {
        xhrListeners.delete(xhr);
        if (isDisposed()) return;
        try {
          if (typeof xhr.status === "number" && xhr.status > 0 && (xhr.status < 200 || xhr.status >= 300)) return;
          const responseType = xhr.responseType;
          if (responseType && responseType !== "text" && responseType !== "json") return;
          const url = xhrUrls.get(xhr) ?? "";
          if (responseType === "json") {
            const response: unknown = safeCall(() => xhr.response);
            if (!response || typeof response !== "object") return;
            const scan = collectObjects(response);
            if (!scan.complete) return;
            if (looksRelevant(url) || isManifestPayload(response) || scan.objects.some(isTrackCandidate)) onPayload(url, response);
            return;
          }
          const responseText = safeCall(() => xhr.responseText) ?? "";
          if (!responseText || oversizeBodyText(responseText)) return;
          if (!looksRelevant(url) && !looksRelevant(responseText)) return;
          onPayload(url, parseJson(responseText));
        } catch { /* XHR 被动观察失败不得影响宿主回调。 */ }
      };
      xhrListeners.set(xhr, loaded);
      xhr.addEventListener("load", loaded, { once: true });
      Reflect.apply(nativeSend, this, arguments);
    };

    cleanups.push(() => {
      prototype.open = nativeOpen;
      prototype.send = nativeSend;
      for (const [xhr, listener] of xhrListeners) xhr.removeEventListener("load", listener);
      xhrListeners.clear();
    });
  }

  const scanPerformance = (): void => {
    if (isDisposed() || typeof performance?.getEntriesByType !== "function") return;
    for (const entry of performance.getEntriesByType("resource")) {
      const url = entry.name;
      if (!looksRelevant(url) || seen.has(url)) continue;
      seen.add(url);
      onPayload(url, { url });
    }
  };
  scanPerformance();
  if (typeof PerformanceObserver === "function") {
    const observer = new PerformanceObserver(scanPerformance);
    observer.observe({ type: "resource", buffered: true });
    cleanups.push(() => observer.disconnect());
  }

  return {
    dispose(): void {
      if (tornDown) return;
      tornDown = true;
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
    }
  };
}
