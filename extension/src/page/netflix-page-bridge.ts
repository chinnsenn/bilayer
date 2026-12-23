import { MAX_BRIDGE_SCAN_NODES } from "../ingestLimits";
import { netflixWorkFromPlayer } from "./netflix-work-metadata";
import {
  asRecord, installNetflixDiscoveryHooks, readTrackId, safeCall, safeSubtitleUrl, safeTrackField,
  sanitizeDownloadables, sanitizePublishedPayload, sanitizeUrlMap,
  type NetflixSanitizedTrack, type UnknownRecord
} from "./netflix-bridge-discovery";

export type NetflixApiDriftReason =
  | "app_context_missing" | "player_app_missing" | "player_api_missing" | "video_player_api_missing"
  | "player_session_missing" | "player_instance_missing" | "player_api_threw"
  | "repository_shape_drift" | "repository_state_threw";

interface NetflixAudioTrack { bcp47?: unknown; language?: unknown }
interface NetflixCadmiumPlayer {
  getTimedTextTrack(): unknown;
  getTimedTextTrackList(): unknown;
  getMovieId(): unknown;
  getMovieMetadata?(): unknown;
  getVideoMetadata?(): unknown;
  getAudioTrack?(): NetflixAudioTrack | null | undefined;
  setTimedTextTrack(track: unknown): unknown;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  on?(type: string, listener: () => void): void;
  off?(type: string, listener: () => void): void;
}
interface NetflixVideoPlayerApi {
  getAllPlayerSessionIds?(): unknown;
  getVideoPlayerBySessionId?(sessionId: string): NetflixCadmiumPlayer | null | undefined;
}
interface NetflixPlayerApp {
  getAPI?(): { videoPlayer?: NetflixVideoPlayerApi } | null | undefined;
  getState?(): unknown;
}
interface NetflixWindow extends Window {
  __BilayerBridgeInstalled?: boolean;
  netflix?: { appContext?: { state?: { playerApp?: NetflixPlayerApp } } };
}
type PlayerProbeResult =
  | { ok: true; player: NetflixCadmiumPlayer; videoPlayer: NetflixVideoPlayerApi; sessionId: string }
  | { ok: false; reason: NetflixApiDriftReason; hasNetflixRoot: boolean };
interface NetflixTrackTransaction {
  player: NetflixCadmiumPlayer; movie: string; path: string; previous: unknown;
  expected: unknown; controller: AbortController; external: boolean;
}
interface TrackRequestMessage {
  type: "resolve-track-url" | "select-native-track"; requestId: string;
  movieId?: unknown; path?: unknown; trackId?: unknown;
}
interface TrackRequestResult { ok: boolean; reason?: string; url?: string; diagnosticReason?: NetflixApiDriftReason }
type QueryReason = "boot" | "lifecycle" | "request" | "external" | "extension";
type DiagnosticStage = "boot" | "lifecycle" | "request" | "transaction" | "repository";

const SOURCE = "bilayer-bridge";
const SERIALIZE_TRACK_KEYS = [
  "trackId", "id", "new_track_id", "bcp47", "language", "displayName", "languageDescription",
  "rawTrackType", "trackType", "type", "isNoneTrack", "isForcedNarrative", "isForced",
  "isImageBased", "rank", "trackVariant"
] as const;

export function installNetflixPageBridge(): void {
  const win = window as NetflixWindow;
  let disposed = false;
  let boundPlayer: NetflixCadmiumPlayer | null = null;
  let boundMovie = "";
  let unbindPlayer: () => void = () => {};
  let transaction: NetflixTrackTransaction | null = null;
  let queue: Promise<void> = Promise.resolve();
  let selectionEpoch = 0;
  const requests = new Map<string, AbortController>();
  const cleanups: Array<() => void> = [];
  const reportedDiagnostics = new Set<string>();

  if (win.__BilayerBridgeInstalled) return;
  win.__BilayerBridgeInstalled = true;

  const discovery = installNetflixDiscoveryHooks({ isDisposed: () => disposed, onPayload: publish });
  cleanups.push(() => discovery.dispose());

  bindContentRequests();
  queryPlayerApi("boot");

  const refresh = (): void => queryPlayerApi("lifecycle");
  for (const type of ["popstate", "pageshow"] as const) win.addEventListener(type, refresh);
  const doc = win.document;
  for (const type of ["loadedmetadata", "emptied", "play"] as const) doc?.addEventListener(type, refresh, true);
  cleanups.push(() => {
    for (const type of ["popstate", "pageshow"] as const) win.removeEventListener(type, refresh);
    for (const type of ["loadedmetadata", "emptied", "play"] as const) doc?.removeEventListener(type, refresh, true);
  });

  function publish(_url: string, payload: unknown): void {
    if (disposed) return;
    const safePayload = sanitizePublishedPayload(payload);
    if (!safePayload) return;
    win.postMessage({ source: SOURCE, payload: safePayload }, win.location.origin);
  }

  function post(message: UnknownRecord): void {
    win.postMessage({ source: SOURCE, ...message }, win.location.origin);
  }

  function emitDiagnostic(stage: DiagnosticStage, reason: NetflixApiDriftReason): void {
    if (disposed) return;
    const path = win.location.pathname;
    const key = `${path}|${stage}|${reason}`;
    if (reportedDiagnostics.has(key)) return;
    if (reportedDiagnostics.size >= 64) reportedDiagnostics.clear();
    reportedDiagnostics.add(key);
    post({ type: "netflix-bridge-diagnostic", stage, reason, path });
  }

  function bindContentRequests(): void {
    const listener = (event: MessageEvent): void => {
      if (event.source !== win || event.origin !== win.location.origin) return;
      const message = asRecord(event.data);
      if (!message || message.source !== SOURCE) return;
      if (message.type === "dispose-netflix-bridge") { dispose(); return; }
      if (disposed) return;
      if (message.type === "query-player-tracks") { queryPlayerApi("request"); return; }
      if (message.type === "cancel-netflix-request") {
        if (typeof message.requestId === "string") requests.get(message.requestId)?.abort();
        return;
      }
      if (typeof message.requestId !== "string" || message.requestId.length > 160) return;
      if (message.type === "query-episode-plot") {
        const probe = isWatchPage() ? probeActivePlayer() : null;
        const watchId = /^\/watch\/(\d+)/.exec(win.location.pathname)?.[1] ?? "";
        const plot = probe?.ok && watchId && message.movieId === watchId && message.path === win.location.pathname &&
          String(readMovieId(probe.player)) === watchId
          ? netflixWorkFromPlayer(probe.player, win.netflix?.appContext?.state?.playerApp, watchId, probe.sessionId, true)?.plot : undefined;
        post({ type: "query-episode-plot-result", requestId: message.requestId, ...(plot ? { plot } : {}) });
        return;
      }
      if (message.type === "load-subtitle") { void loadSubtitle(message.requestId, message.url); return; }
      if (message.type !== "resolve-track-url" && message.type !== "select-native-track") return;
      const trackMessage: TrackRequestMessage = {
        type: message.type, requestId: message.requestId,
        movieId: message.movieId, path: message.path, trackId: message.trackId
      };
      if (trackMessage.type === "select-native-track") transaction?.controller.abort();
      const probe = probeActivePlayer();
      bindPlayer(probe.ok ? probe.player : null);
      const epoch = selectionEpoch;
      const controller = new AbortController();
      requests.set(trackMessage.requestId, controller);
      queue = queue.then(() => runTrackRequest(trackMessage, controller, epoch)).finally(() => {
        requests.delete(trackMessage.requestId);
      });
    };
    win.addEventListener("message", listener);
    cleanups.push(() => win.removeEventListener("message", listener));
  }

  async function loadSubtitle(requestId: string, url: unknown): Promise<void> {
    const controller = new AbortController();
    requests.set(requestId, controller);
    try {
      const safeUrl = safeSubtitleUrl(url);
      if (!safeUrl) throw new Error("Subtitle URL is outside the Netflix site boundary");
      const response = await fetch(safeUrl, { credentials: "omit", redirect: "error", signal: controller.signal });
      const text = await response.text();
      if (!controller.signal.aborted) {
        post({
          type: "load-subtitle-result", requestId, ok: response.ok, status: response.status,
          contentType: response.headers.get("content-type") ?? "", text
        });
      }
    } catch (error) {
      post({ type: "load-subtitle-result", requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      requests.delete(requestId);
    }
  }

  function bindPlayer(player: NetflixCadmiumPlayer | null): void {
    const movie = String(readMovieId(player));
    if (boundPlayer === player && boundMovie === movie) return;
    selectionEpoch += 1;
    transaction?.controller.abort();
    unbindPlayer();
    boundPlayer = player;
    boundMovie = movie;
    if (!player) { unbindPlayer = () => {}; return; }
    const detach: Array<() => void> = [];
    const changed = (audioChanged: boolean): void => {
      const current = safeCall(() => player.getTimedTextTrack());
      if (transaction?.player === player) {
        if (!audioChanged && isSameTrack(current, transaction.expected)) return;
        transaction.external = true;
        transaction.controller.abort();
      }
      selectionEpoch += 1;
      queryPlayerApi("external");
    };
    for (const type of ["timedtexttrackchanged", "audiotrackchanged", "audiochanged"] as const) {
      const listener = (): void => changed(type !== "timedtexttrackchanged");
      if (typeof player.addEventListener === "function") {
        player.addEventListener(type, listener);
        detach.push(() => player.removeEventListener?.(type, listener));
      } else if (typeof player.on === "function" && typeof player.off === "function") {
        player.on(type, listener);
        detach.push(() => player.off?.(type, listener));
      }
    }
    unbindPlayer = () => { for (const remove of detach) remove(); };
  }

  function queryPlayerApi(reason: QueryReason, requestId?: string): void {
    if (disposed) return;
    if (!isWatchPage()) { bindPlayer(null); return; }
    const probe = probeActivePlayer();
    if (!probe.ok) {
      bindPlayer(null);
      // 正常冷启动（window.netflix 尚未挂载）保持静默；仅显式请求或宿主形态漂移/抛错时上报。
      if (reason === "request" || probe.hasNetflixRoot) {
        emitDiagnostic(reason === "boot" || reason === "lifecycle" ? reason : "request", probe.reason);
      }
      return;
    }
    const { player, sessionId } = probe;
    bindPlayer(player);
    const watchId = /^\/watch\/(\d+)/.exec(win.location.pathname)?.[1] ?? "";
    const work = watchId && String(readMovieId(player)) === watchId
      ? netflixWorkFromPlayer(player, win.netflix?.appContext?.state?.playerApp, watchId, sessionId) : null;
    const urlMap = timedTextUrlsByTrackId(sessionId);
    const current = transaction && !transaction.external ? transaction.previous : safeCall(() => player.getTimedTextTrack());
    const audio = safeCall(() => player.getAudioTrack?.());
    publish("player-api", {
      playerApi: true,
      movieId: readMovieId(player),
      ...(work ? { work } : {}),
      activeTrack: serializeTrack(current, urlMap),
      selectionKnown: current != null,
      audioLanguage: String(audio?.bcp47 ?? audio?.language ?? "").slice(0, 80),
      siteLanguage: String(win.document?.documentElement?.lang ?? "").slice(0, 80),
      cause: reason === "extension" ? "extension" : "external",
      operationId: requestId,
      tracks: readTimedTextTrackList(player)
        .map((track) => serializeTrack(track, urlMap))
        .filter((track): track is NetflixSanitizedTrack => track !== null)
    });
  }

  function contextMatches(tx: NetflixTrackTransaction): boolean {
    const probe = isWatchPage() ? probeActivePlayer() : null;
    return Boolean(probe?.ok && probe.player === tx.player && String(readMovieId(tx.player)) === tx.movie && win.location.pathname === tx.path);
  }

  async function runTrackRequest(message: TrackRequestMessage, controller: AbortController, epoch: number): Promise<void> {
    const type = `${message.type}-result`;
    const reply = (result: TrackRequestResult): void => post({ type, requestId: message.requestId, ...result });
    if (controller.signal.aborted || disposed) { reply({ ok: false, reason: "aborted" }); return; }
    const probe = isWatchPage() ? probeActivePlayer() : null;
    if (!probe || !probe.ok) {
      if (probe && !probe.ok) emitDiagnostic("transaction", probe.reason);
      reply({ ok: false, reason: "context_changed", ...(probe && !probe.ok ? { diagnosticReason: probe.reason } : {}) });
      return;
    }
    const { player, sessionId } = probe;
    const movie = String(readMovieId(player));
    if (message.movieId !== movie || message.path !== win.location.pathname) { reply({ ok: false, reason: "context_changed" }); return; }
    bindPlayer(player);
    if (epoch !== selectionEpoch) { reply({ ok: false, reason: "superseded" }); return; }
    const track = findTrack(readTimedTextTrackList(player), message);
    if (!track || asRecord(track)?.isNoneTrack === true) { reply({ ok: false, reason: "track_unavailable" }); return; }
    if (asRecord(track)?.isImageBased === true) { reply({ ok: false, reason: "not_text" }); return; }
    const previous = safeCall(() => player.getTimedTextTrack());
    if (message.type === "resolve-track-url" && previous == null) { reply({ ok: false, reason: "unavailable" }); return; }
    const tx: NetflixTrackTransaction = {
      player, movie, path: win.location.pathname, previous, expected: track, controller, external: false
    };
    let result: TrackRequestResult = { ok: false, reason: "confirmation_failed" };
    transaction = tx;
    try {
      const existingUrl = safeSubtitleUrl(timedTextUrlsByTrackId(sessionId).get(readTrackId(track)));
      if (message.type !== "resolve-track-url" || !existingUrl) {
        await boundedSet(tx, track);
        if (!contextMatches(tx)) throw new Error("context_changed");
        if (controller.signal.aborted || tx.external) throw new Error("aborted");
        if (!isSameTrack(safeCall(() => player.getTimedTextTrack()), track)) throw new Error("confirmation_failed");
      }
      if (message.type === "resolve-track-url") {
        const url = existingUrl || safeSubtitleUrl(await waitForTrackUrl(readTrackId(track), 7000, tx));
        if (!url) throw new Error("confirmation_failed");
        result = { ok: true, url };
      } else {
        result = { ok: true };
      }
    } catch {
      const reason = !contextMatches(tx) ? "context_changed" : tx.external ? "superseded" : controller.signal.aborted ? "aborted" : "confirmation_failed";
      result = { ok: false, reason };
    } finally {
      if ((message.type === "resolve-track-url" || !result.ok) && previous != null && contextMatches(tx) && !tx.external &&
          isSameTrack(safeCall(() => player.getTimedTextTrack()), track) && !isSameTrack(previous, track)) {
        tx.expected = previous;
        try {
          await boundedSet(tx, previous);
          if (!isSameTrack(safeCall(() => player.getTimedTextTrack()), previous)) result = { ok: false, reason: "confirmation_failed" };
        } catch {
          result = { ok: false, reason: "confirmation_failed" };
        }
      }
      transaction = null;
      queryPlayerApi(message.type === "select-native-track" && result.ok ? "extension" : "external", message.requestId);
      reply(result);
    }
  }

  async function boundedSet(tx: NetflixTrackTransaction, track: unknown): Promise<void> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve(tx.player.setTimedTextTrack(track)),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("confirmation_failed")), 1800); })
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const controller of requests.values()) controller.abort();
    unbindPlayer();
    for (const cleanup of cleanups) cleanup();
    cleanups.length = 0;
    void queue.finally(() => { win.__BilayerBridgeInstalled = false; });
  }

  function probeActivePlayer(): PlayerProbeResult {
    const netflix = win.netflix;
    if (!netflix || typeof netflix !== "object") return { ok: false, reason: "app_context_missing", hasNetflixRoot: false };
    try {
      const appContext = netflix.appContext;
      if (!appContext || typeof appContext !== "object") return { ok: false, reason: "app_context_missing", hasNetflixRoot: true };
      const playerApp = appContext.state?.playerApp;
      if (!playerApp || typeof playerApp !== "object") return { ok: false, reason: "player_app_missing", hasNetflixRoot: true };
      if (typeof playerApp.getAPI !== "function") return { ok: false, reason: "player_api_missing", hasNetflixRoot: true };
      const videoPlayer = playerApp.getAPI()?.videoPlayer;
      if (!videoPlayer || typeof videoPlayer.getAllPlayerSessionIds !== "function") {
        return { ok: false, reason: "video_player_api_missing", hasNetflixRoot: true };
      }
      const sessionIds = videoPlayer.getAllPlayerSessionIds();
      const sessionId = Array.isArray(sessionIds) ? sessionIds[sessionIds.length - 1] : undefined;
      if (typeof sessionId !== "string" || !sessionId) return { ok: false, reason: "player_session_missing", hasNetflixRoot: true };
      const player = typeof videoPlayer.getVideoPlayerBySessionId === "function" ? (videoPlayer.getVideoPlayerBySessionId(sessionId) ?? null) : null;
      if (!player) return { ok: false, reason: "player_instance_missing", hasNetflixRoot: true };
      return { ok: true, player, videoPlayer, sessionId };
    } catch {
      return { ok: false, reason: "player_api_threw", hasNetflixRoot: true };
    }
  }

  function readTimedTextTrackList(activePlayer: NetflixCadmiumPlayer): unknown[] {
    const tracks = safeCall(() => activePlayer.getTimedTextTrackList()) ?? [];
    return Array.isArray(tracks) ? tracks : [];
  }

  function readMovieId(activePlayer: NetflixCadmiumPlayer | null): unknown {
    return activePlayer ? (safeCall(() => activePlayer.getMovieId()) ?? "") : "";
  }

  function timedTextUrlsByTrackId(knownSessionId?: string): Map<string, string> {
    const result = new Map<string, string>();
    const sessionId = knownSessionId ?? (() => { const probe = probeActivePlayer(); return probe.ok ? probe.sessionId : ""; })();
    if (!sessionId) return result;
    let root: unknown;
    try {
      const playerApp = win.netflix?.appContext?.state?.playerApp;
      if (typeof playerApp?.getState !== "function") return result;
      const videoPlayerState = asRecord(asRecord(playerApp.getState())?.videoPlayer);
      if (!videoPlayerState) return result;
      const playersById = asRecord(asRecord(videoPlayerState.cadmiumPlayerRepository)?.playersById);
      if (!playersById) { emitDiagnostic("repository", "repository_shape_drift"); return result; }
      root = playersById[sessionId];
    } catch {
      emitDiagnostic("repository", "repository_state_threw");
      return result;
    }
    if (!root || typeof root !== "object") return result;

    const seenObjects = new WeakSet<object>();
    const stack: Array<{ node: object; depth: number }> = [{ node: root, depth: 0 }];
    let visited = 0;
    while (stack.length > 0 && visited < MAX_BRIDGE_SCAN_NODES) {
      const current = stack.pop();
      if (!current || current.depth > 22 || seenObjects.has(current.node)) continue;
      seenObjects.add(current.node);
      if (current.node instanceof ArrayBuffer || ArrayBuffer.isView(current.node)) continue;
      visited += 1;
      try {
        const record = current.node as UnknownRecord;
        if (record.type === "timedtext" && typeof record.trackId === "string" && Array.isArray(record.urls)) {
          const url = asRecord(record.urls.find((item) => typeof asRecord(item)?.url === "string"))?.url;
          if (typeof url === "string" && url && !result.has(record.trackId)) result.set(record.trackId, url);
        }
      } catch { /* Netflix 内部状态节点可能包含会抛错的 getter。 */ }
      const keys = safeCall(() => Object.keys(current.node));
      if (!keys) continue;
      for (const key of keys) {
        const value = safeCall(() => (current.node as UnknownRecord)[key]);
        if (value && typeof value === "object") stack.push({ node: value, depth: current.depth + 1 });
      }
    }
    return result;
  }

  function serializeTrack(track: unknown, urlMap: Map<string, string>): NetflixSanitizedTrack | null {
    const record = asRecord(track);
    if (!record) return null;
    const output: UnknownRecord = {};
    for (const key of SERIALIZE_TRACK_KEYS) {
      const safeValue = safeTrackField(key, safeCall(() => record[key]));
      if (safeValue !== undefined) output[key] = safeValue;
    }
    const trackId = readTrackId(output);
    const url = safeSubtitleUrl(safeCall(() => record.url ?? record.downloadUrl)) || safeSubtitleUrl(trackId ? urlMap.get(trackId) : "");
    if (url) output.url = url;
    const downloadUrls = sanitizeUrlMap(safeCall(() => record.downloadUrls));
    if (downloadUrls) output.downloadUrls = downloadUrls;
    for (const key of ["downloadables", "ttDownloadables"] as const) {
      const value = sanitizeDownloadables(safeCall(() => record[key]));
      if (value) output[key] = value;
    }
    output.source = "player-api";
    return output as NetflixSanitizedTrack;
  }

  function findTrack(tracks: unknown[], message: TrackRequestMessage): unknown {
    return typeof message.trackId === "string" ? (tracks.find((track) => readTrackId(track) === message.trackId) ?? null) : null;
  }

  function isSameTrack(left: unknown, right: unknown): boolean {
    const leftId = readTrackId(left);
    const rightId = readTrackId(right);
    return leftId && rightId ? leftId === rightId : left === right;
  }

  function waitForTrackUrl(trackId: string, timeoutMs: number, tx: NetflixTrackTransaction): Promise<string> {
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (url: string): void => {
        clearTimeout(timer);
        tx.controller.signal.removeEventListener("abort", abort);
        resolve(url);
      };
      const abort = (): void => finish("");
      const poll = (): void => {
        if (!contextMatches(tx) || tx.controller.signal.aborted) { finish(""); return; }
        if (!isSameTrack(safeCall(() => tx.player.getTimedTextTrack()), tx.expected)) { tx.external = true; finish(""); return; }
        const url = timedTextUrlsByTrackId().get(trackId);
        if (url || Date.now() >= deadline) { finish(url ?? ""); return; }
        timer = setTimeout(poll, 150);
      };
      tx.controller.signal.addEventListener("abort", abort, { once: true });
      poll();
    });
  }

  function isWatchPage(): boolean {
    return /^\/watch\/[^/?#]+/.test(win.location.pathname);
  }
}
