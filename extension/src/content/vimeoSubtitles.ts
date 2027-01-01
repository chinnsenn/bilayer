// [INPUT]: 依赖 Vimeo 播放器的字幕元素与浏览器 WebVTT 解析器。
// [OUTPUT]: 提供 readVimeoTracks 与 readVimeoCues。签名地址只留在适配器内部。
// [POS]: content/ 的 Vimeo 字幕边界。离屏读轨保留站点的原生选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Cue, Track } from "../runtimeTypes";
import { hasUrlCredentials } from "../urlSafety";

const LOAD_TIMEOUT_MS = 12_000;
const MAX_CUES = 50_000;
const MAX_TEXT_LENGTH = 2 * 1024 * 1024;
const MAX_TRACKS = 128;

export interface VimeoTrack {
  track: Track;
  src: string;
  kind: string;
  active: boolean;
}

export function readVimeoTracks(video: HTMLVideoElement, mediaId: string) {
  const tracks = new Map<string, VimeoTrack>();
  // HLS 还会生成同语言的 TextTrack。只接收带有可核验 ID 的公开文本轨。
  for (const node of video.querySelectorAll("track")) {
    if (tracks.size >= MAX_TRACKS) break;
    const { kind, srclang, label, src } = node;
    if (kind !== "captions" && kind !== "subtitles") continue;
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(srclang)) continue;
    const id = /^telecine-track-([1-9]\d{0,15})$/.exec(node.id)?.[1];
    if (!id) continue;
    let url: URL;
    try { url = new URL(src); } catch { continue; }
    if (url.origin !== "https://captions.vimeo.com" || hasUrlCredentials(url) ||
        url.pathname !== "/captions/" + id + ".vtt") continue;
    const key = mediaId + ":" + id;
    if (tracks.has(key)) continue;
    const asr = /\bauto(?:matic(?:ally)?)?\b/i.test(label) || /-x-autogen$/i.test(srclang);
    tracks.set(key, {
      track: {
        key, language: srclang.replace(/-x-autogen$/i, ""), label: label.slice(0, 128) || srclang,
        format: "text", origin: asr ? "asr" : "human", type: asr ? "asr" : "manual",
      },
      src, kind, active: node.track.mode !== "disabled",
    });
  }
  return tracks;
}

function readTimeline(list: TextTrackCueList | null): Cue[] {
  if (!list?.length || list.length > MAX_CUES) throw new Error("Vimeo cues unavailable");
  let size = 0;
  const result: Cue[] = [];
  for (const item of Array.from(list)) {
    const startMs = Math.round(item.startTime * 1000);
    const endMs = Math.round(item.endTime * 1000);
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs) continue;
    const text = (item as VTTCue).getCueAsHTML().textContent?.trim();
    if (!text) continue;
    size += text.length;
    if (size > MAX_TEXT_LENGTH) throw new Error("Vimeo subtitles too large");
    result.push({ startMs, endMs, text });
  }
  if (!result.length) throw new Error("Vimeo subtitles empty");
  return result;
}

export async function readVimeoCues(doc: Document, entry: VimeoTrack, signal: AbortSignal): Promise<Cue[]> {
  signal.throwIfAborted();
  const video = doc.createElement("video");
  video.crossOrigin = "anonymous";
  const copy = doc.createElement("track");
  copy.kind = entry.kind;
  copy.srclang = entry.track.language;
  copy.src = entry.src;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      const fail = () => reject(new Error("Vimeo track unavailable"));
      timeout = setTimeout(fail, LOAD_TIMEOUT_MS);
      copy.onload = () => resolve();
      copy.onerror = fail;
      video.append(copy);
      copy.track.mode = "hidden";
    });
    signal.throwIfAborted();
    return readTimeline(copy.track.cues);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    copy.onload = copy.onerror = null;
    copy.track.mode = "disabled";
    copy.remove();
    copy.removeAttribute("src");
  }
}
