// [INPUT]: 依赖 TED 公开 HLS 清单、匿名 CORS 请求与 hlsSubtitle 的 WebVTT 合并能力。
// [OUTPUT]: 导出 readTedSource、readTedTracks 与 readTedCues。
// [POS]: TED 适配器的字幕读取边界。清单地址与分片地址只在当前媒体内流转。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Track } from "../runtimeTypes";
import { mergeSubtitleSegments, parseHlsSubtitlePlaylist, type SubtitleSegmentInput } from "./hlsSubtitle";

const HLS_ORIGIN = "https://hls.ted.com";
const MAX_BYTES = 512 * 1024;
const MAX_SEGMENTS = 240;
const PARALLEL_READS = 4;
const REQUEST_TIMEOUT_MS = 12000;

export function readTedSource(raw: string, mediaId: string) {
  try {
    const video = JSON.parse(raw)?.props?.pageProps?.videoData;
    if (!video || typeof video.slug !== "string" || mediaId !== 'ted:' + video.slug) return null;
    const master = new URL(video.hlsUrl);
    const project = master.pathname.match(/^\/project_masters\/(\d+)\/manifest\.m3u8$/)?.[1];
    if (!project || !allowed(master) || !/^([?]intro_master_id=\d+)?$/.test(master.search)) return null;
    return {
      project, mediaId, master,
      language: String(video.audioInternalLanguageCode || video.language || "").toLowerCase(),
    };
  } catch {
    return null;
  }
}

type TedSource = NonNullable<ReturnType<typeof readTedSource>>;
export type TedTrack = { track: Track; playlist: URL };

function allowed(url: URL) {
  return url.origin === HLS_ORIGIN && !url.username && !url.password && !url.hash;
}

async function readPublicText(url: URL, fetcher: typeof fetch, signal: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetcher(url.href, {
      signal: controller.signal, mode: "cors", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    });
    if (!response.ok || response.redirected || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES)
      throw new Error("TED subtitle unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("TED subtitle too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    abort();
  }
}

export async function readTedTracks(source: TedSource, fetcher: typeof fetch, signal: AbortSignal) {
  const manifest = await readPublicText(source.master, fetcher, signal);
  const tracks = new Map<string, TedTrack>();
  const { project, mediaId, master } = source;
  for (const entry of parseHlsSubtitlePlaylist(manifest, master.href).tracks) {
    const playlist = new URL(entry.uri);
    const language = entry.language.toLowerCase();
    if (entry.forced || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(language) ||
        !allowed(playlist) || playlist.search !== master.search ||
        playlist.pathname.toLowerCase() !== '/project_masters/' + project + '/subtitles/' + language + '.m3u8') continue;
    const key = mediaId + ':' + language;
    tracks.set(key, {
      playlist,
      track: { key, language, label: entry.name || language, format: "text", origin: "human", type: "manual" },
    });
  }
  if (!tracks.size) throw new Error("TED subtitles unavailable");
  return tracks;
}

export async function readTedCues({ playlist }: TedTrack, fetcher: typeof fetch, signal: AbortSignal) {
  const text = await readPublicText(playlist, fetcher, signal);
  const { segments, kind, initMapUri } = parseHlsSubtitlePlaylist(text, playlist.href);
  if (kind !== "media" || initMapUri || !segments.length || segments.length > MAX_SEGMENTS ||
      segments.length !== (text.match(/^#EXTINF:/gm) ?? []).length ||
      !/^#EXT-X-ENDLIST\s*$/m.test(text) || /^#EXT-X-KEY:/m.test(text)) throw new Error("Unsupported TED VOD");
  let elapsed = 0;
  let epoch = 0;
  const parts = segments.map(({ uri, durationSec, discontinuity }) => {
    const url = new URL(uri);
    if (!allowed(url) || url.pathname !== playlist.pathname.replace(/\.m3u8$/, ".vtt") ||
        !/^\?segment=-?\d+&duration=\d+$/.test(url.search) || durationSec <= 0)
      throw new Error("Invalid TED subtitle segment");
    // TED timestamps are absolute within a discontinuity period. Adjacent fragments overlap.
    if (discontinuity) epoch = Math.round(elapsed * 1000);
    elapsed += durationSec;
    return { url, offsetMs: epoch };
  });
  const result: SubtitleSegmentInput[] = [];
  let next = 0;
  const group = new AbortController();
  const abort = () => group.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    async function worker() {
      while (next < parts.length) {
        const index = next++;
        const { url, offsetMs } = parts[index]!;
        const fragment = await readPublicText(url, fetcher, group.signal);
        if (!/^WEBVTT(?:\s|$)/.test(fragment)) throw new Error("Invalid TED WebVTT");
        result[index] = { text: fragment, contentType: "text/vtt", offsetMs };
      }
    }
    await Promise.all(Array.from({ length: Math.min(parts.length, PARALLEL_READS) }, worker));
    signal.throwIfAborted();
    return mergeSubtitleSegments(result, { coalesceGapMs: 0 }).filter(cue => cue.text.trim());
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
  }
}
