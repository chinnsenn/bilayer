
import { parseSubtitle } from "./subtitleParser";
import { snapshotTimeline } from "./subtitleTimelineIndex";
import type { SiteAdapter } from "./siteAdapter";
import type {
  SubtitleStoreTrack,
  Cue,
  LoadingSubtitleRequest,
  PendingSubtitleRequest,
  SubtitleFetchResponse,
  SubtitleParseError,
  SubtitleResponse,
  SubtitleStore
} from "./types";

/**
 * 字幕下载端口：与冻结合同 SubtitleFetchRuntime 同形，唯一差别是 lastError 允许 null——
 * 浏览器在没有错误时给的就是 null，而冻结合同写的是可选对象。合同不在本任务范围内，因此用本地端口表达。
 */
interface SubtitleFetchPort {
  runtime?: {
    sendMessage?(message: unknown, callback: (response?: unknown) => void): void;
    lastError?: { message?: string } | null;
  };
}

function createSubtitleStore(
  adapter: SiteAdapter | null = null,
  transport: SubtitleFetchPort | null = null,
): SubtitleStore {
  // WXT 注入 browser 全局，Chrome 构建只保证 chrome；两者结构同源，这里按 content 实际用到的子集读取。
  const globals = globalThis as { browser?: SubtitleFetchPort; chrome?: SubtitleFetchPort };
  const runtime = transport ?? globals.browser ?? globals.chrome;
  const cache = new Map<string, readonly Cue[]>();
  const pending = new Map<string, PendingSubtitleRequest>();
  const loading = new Map<string, LoadingSubtitleRequest>();
  let generation = 0;
  let nextRequestId = 1;

  return {
    async load(track: SubtitleStoreTrack): Promise<readonly Readonly<Cue>[]> {
      const cached = cache.get(track.key);
      if (cached) return cached;
      const inflight = loading.get(track.key);
      if (inflight) return inflight.job;

      const epoch = generation;
      const controller = new AbortController();
      const job = (async () => {
        if (adapter?.getSubtitleCues) {
          const cues = await adapter.getSubtitleCues(track, { signal: controller.signal });
          if (!cues.length) throw new Error("Subtitle parsed 0 cues");
          const snapshot = snapshotTimeline(cues);
          if (epoch === generation && !controller.signal.aborted) cache.set(track.key, snapshot);
          return snapshot;
        }
        const response = typeof adapter?.loadTrack === "function"
          ? await adapter.loadTrack(track, { signal: controller.signal })
          : await loadSubtitle(resolveTrackUrl(track), controller.signal);
        const cues = typeof adapter?.normalizeSubtitleResponse === "function"
          ? adapter.normalizeSubtitleResponse(response, track)
          : parseSubtitle(response.text ?? "", response.contentType ?? "");
        if (cues.length === 0) {
          const error: SubtitleParseError = new Error("Subtitle parsed 0 cues");
          const readDiagnostic = adapter?.subtitleReadDiagnostic?.(response, cues);
          if (readDiagnostic && typeof readDiagnostic === "object") error.readDiagnostic = readDiagnostic;
          throw error;
        }
        const snapshot = snapshotTimeline(cues);
        if (epoch === generation && !controller.signal.aborted) cache.set(track.key, snapshot);
        return snapshot;
      })();
      const request: LoadingSubtitleRequest = { job, controller };
      loading.set(track.key, request);
      try {
        return await job;
      } finally {
        if (loading.get(track.key) === request) loading.delete(track.key);
      }
    },

    clear() {
      generation++;
      cache.clear();
      for (const { controller } of loading.values()) controller.abort();
      for (const request of pending.values()) request.reject(abortError());
      pending.clear();
      loading.clear();
    }
  };

  // 没有 v2 loadTrack 时只能下载轨道自带地址；需要站点解析的轨道必须由 adapter 自己实现 loadTrack。
  function resolveTrackUrl(track: SubtitleStoreTrack): string {
    if (track.needsResolution) throw new Error("Subtitle adapter cannot resolve this track");
    return String(track.url ?? "");
  }

  async function loadSubtitle(url: string, signal: AbortSignal): Promise<SubtitleResponse> {
    try {
      return await loadViaBackground(url, signal);
    } catch (error) {
      if (signal.aborted) throw abortError();
      throw new Error(`background: ${errorMessage(error)}`);
    }
  }

  function loadViaBackground(url: string, signal: AbortSignal): Promise<SubtitleResponse> {
    const requestId = `subtitle-${nextRequestId++}`;
    return new Promise<SubtitleResponse>((resolve, reject) => {
      const finish = (error: Error | null, response?: SubtitleFetchResponse): void => {
        const request = pending.get(requestId);
        if (!request) return;
        pending.delete(requestId);
        request.cleanup();
        if (error) reject(error);
        else if (!response?.ok) reject(new Error(response?.error || `HTTP ${response?.status ?? 0}`));
        else resolve({ text: response.text ?? "", contentType: response.contentType ?? "", url: response.url ?? url });
      };
      const abort = () => finish(abortError());
      const cleanup = () => signal.removeEventListener("abort", abort);
      pending.set(requestId, { reject: (error: Error) => finish(error), cleanup });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      const runtimeApi = runtime?.runtime;
      if (!runtimeApi?.sendMessage) { finish(new Error("runtime unavailable")); return; }

      try {
        runtimeApi.sendMessage({ type: "BILAYER_FETCH_SUBTITLE", requestId, url }, (response?: unknown) => {
          if (runtimeApi.lastError) finish(new Error(runtimeApi.lastError.message));
          else finish(null, isFetchResponse(response) ? response : undefined);
        });
      } catch (error) { finish(toError(error)); }
    });
  }

  function abortError(): Error {
    try { return new DOMException("The operation was aborted", "AbortError"); }
    catch { const error = new Error("The operation was aborted"); error.name = "AbortError"; return error; }
  }
}

function isFetchResponse(value: unknown): value is SubtitleFetchResponse {
  return typeof value === "object" && value !== null;
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "object" && value !== null && "message" in value) {
    const { message } = value;
    if (typeof message === "string") return message;
  }
  return String(value);
}

export { createSubtitleStore };
