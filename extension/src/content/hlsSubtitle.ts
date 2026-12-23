// [INPUT]: 依赖 ./subtitleParser 的 parseSubtitle 与 ../runtimeTypes 的 Cue。
// [OUTPUT]: 导出 HLS 字幕播放列表解析器与分片 WebVTT 合并工具。
// [POS]: content/ 层的流媒体分片字幕基础设施，服务于 Disney+ / Apple TV+ 等 HLS 站点扩站。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Cue } from "../runtimeTypes";
import { parseSubtitle } from "./subtitleParser";

export interface HlsSubtitleTrack {
  language: string;
  name: string;
  groupId: string;
  uri: string;
  isDefault: boolean;
  autoselect: boolean;
  forced: boolean;
  characteristics: string;
}

export interface HlsMediaSegment {
  uri: string;
  durationSec: number;
  discontinuity: boolean;
}

export interface HlsSubtitlePlaylist {
  kind: "master" | "media";
  tracks: HlsSubtitleTrack[];
  segments: HlsMediaSegment[];
  initMapUri: string | null;
  targetDurationSec: number | null;
}

export interface SubtitleSegmentInput {
  text: string;
  contentType?: string;
  offsetMs?: number;
  mpegtsOffsetMs?: number;
}

const DEFAULT_COALESCE_GAP_MS = 150;

export function parseHlsSubtitlePlaylist(m3u8Text: string, playlistUrl: string): HlsSubtitlePlaylist {
  const lines = m3u8Text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const tracks: HlsSubtitleTrack[] = [];
  const segments: HlsMediaSegment[] = [];
  let initMapUri: string | null = null;
  let targetDurationSec: number | null = null;
  let pendingDuration: number | null = null;
  let pendingDiscontinuity = false;
  let isMaster = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      isMaster = true;
      continue;
    }

    if (line.startsWith("#EXT-X-MEDIA:")) {
      isMaster = true;
      const attrs = parseAttributeList(line.slice("#EXT-X-MEDIA:".length));
      if ((attrs.TYPE ?? "").toUpperCase() !== "SUBTITLES") continue;
      const resolved = attrs.URI ? resolveSafeHttpUrl(attrs.URI, playlistUrl) : null;
      if (!resolved) continue;
      tracks.push({
        language: attrs.LANGUAGE ?? "",
        name: attrs.NAME ?? "",
        groupId: attrs["GROUP-ID"] ?? "",
        uri: resolved,
        isDefault: (attrs.DEFAULT ?? "").toUpperCase() === "YES",
        autoselect: (attrs.AUTOSELECT ?? "").toUpperCase() === "YES",
        forced: (attrs.FORCED ?? "").toUpperCase() === "YES",
        characteristics: attrs.CHARACTERISTICS ?? "",
      });
      continue;
    }

    if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      const value = Number(line.slice("#EXT-X-TARGETDURATION:".length));
      if (Number.isFinite(value) && value >= 0) targetDurationSec = value;
      continue;
    }

    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseAttributeList(line.slice("#EXT-X-MAP:".length));
      if (attrs.URI) initMapUri = resolveSafeHttpUrl(attrs.URI, playlistUrl);
      continue;
    }

    if (line.startsWith("#EXT-X-DISCONTINUITY")) {
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith("#EXTINF:")) {
      const durationText = line.slice("#EXTINF:".length).split(",", 1)[0]?.trim() ?? "";
      const parsed = Number(durationText);
      pendingDuration = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      continue;
    }

    if (line.startsWith("#")) continue;

    if (pendingDuration !== null) {
      const resolved = resolveSafeHttpUrl(line, playlistUrl);
      if (resolved) {
        segments.push({
          uri: resolved,
          durationSec: pendingDuration,
          discontinuity: pendingDiscontinuity,
        });
      }
      pendingDuration = null;
      pendingDiscontinuity = false;
    }
  }

  return {
    kind: isMaster ? "master" : "media",
    tracks,
    segments,
    initMapUri,
    targetDurationSec,
  };
}

export function mergeSubtitleSegments(
  segments: ReadonlyArray<SubtitleSegmentInput>,
  { coalesceGapMs = DEFAULT_COALESCE_GAP_MS }: { coalesceGapMs?: number } = {},
): Cue[] {
  const collected: Cue[] = [];
  for (const segment of segments) {
    const cues = parseSubtitle(segment.text, segment.contentType ?? "");
    const mpegtsOffset = segment.mpegtsOffsetMs ?? readWebVttTimestampMapOffsetMs(segment.text) ?? 0;
    const totalOffset = (segment.offsetMs ?? 0) + mpegtsOffset;
    for (const cue of cues) {
      const startMs = Math.round(cue.startMs + totalOffset);
      const endMs = Math.round(cue.endMs + totalOffset);
      if (endMs <= startMs) continue;
      collected.push({ startMs, endMs, text: cue.text });
    }
  }

  collected.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs));
  const merged: Cue[] = [];
  for (const cue of collected) {
    const norm = normalizeForMerge(cue.text);
    const prev = merged[merged.length - 1];
    if (prev && normalizeForMerge(prev.text) === norm && cue.startMs <= prev.endMs + coalesceGapMs) {
      prev.endMs = Math.max(prev.endMs, cue.endMs);
      continue;
    }
    merged.push({ ...cue });
  }
  return merged;
}

function normalizeForMerge(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function parseAttributeList(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    const key = match[1].toUpperCase();
    const value = match[3] !== undefined ? match[3] : match[2].trim();
    attrs[key] = value;
  }
  return attrs;
}

function resolveSafeHttpUrl(rawUri: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(rawUri, baseUrl);
    if ((resolved.protocol !== "https:" && resolved.protocol !== "http:") || resolved.username || resolved.password) {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

/** 读取 WebVTT 头部 X-TIMESTAMP-MAP=MPEGTS:...,LOCAL:...，用于多段 MPEG-TS 偏移对齐。 */
function readWebVttTimestampMapOffsetMs(text: string): number | null {
  const match = /X-TIMESTAMP-MAP\s*=\s*([^\r\n]+)/i.exec(text);
  if (!match) return null;
  const spec = match[1];
  const mpegtsMatch = /MPEGTS\s*:\s*(\d+)/i.exec(spec);
  const localMatch = /LOCAL\s*:\s*(\d{2}:\d{2}:\d{2}[.,]\d{1,3})/i.exec(spec);
  if (!mpegtsMatch || !localMatch) return null;
  const mpegtsMs = Math.round((Number(mpegtsMatch[1]) / 90000) * 1000);
  const localMs = parseClockMs(localMatch[1]);
  if (!Number.isFinite(mpegtsMs) || localMs === null) return null;
  return mpegtsMs - localMs;
}

function parseClockMs(clock: string): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(clock.trim());
  if (!match) return null;
  return (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000
    + Number(match[4].padEnd(3, "0"));
}
