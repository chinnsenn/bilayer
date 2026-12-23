
export interface YouTubeCaptionIdentity {
  languageCode: string; vssId: string; kind: string; translationLanguageCode: string; name: string;
}
export interface YouTubeNativeTrack {
  languageCode?: unknown; vss_id?: unknown; kind?: unknown; name?: unknown; displayName?: unknown;
  is_translateable?: unknown; translationLanguage?: { languageCode?: unknown; languageName?: unknown };
  [key: string]: unknown;
}
export interface YouTubeAudioTrack {
  audioTrackId?: unknown; defaultCaptionTrackIndex?: unknown; languageCode?: unknown; [key: string]: unknown;
}
export interface YouTubeCaptionTrackRenderer { captionTracks?: unknown; audioTracks?: unknown; defaultCaptionTrackIndex?: unknown }
export interface YouTubePlayerResponse {
  videoDetails?: { videoId?: unknown };
  playabilityStatus?: { status?: unknown };
  captions?: { playerCaptionsTracklistRenderer?: YouTubeCaptionTrackRenderer };
}
export interface YouTubePlayer {
  getPlayerResponse?(): YouTubePlayerResponse | null | undefined;
  getOption?(module: string, option: string, args?: Record<string, unknown>): unknown;
  setOption?(module: string, option: string, value: unknown): void;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}
export type YouTubeExpectedSelection = { off: true } | YouTubeCaptionIdentity;
export type YouTubeReadSelectionResult = { off: true; identity?: undefined } | { off?: undefined; identity: YouTubeCaptionIdentity };
export type YouTubeRestorableSelection =
  | { off: true; expected: { off: true } }
  | { off: false; entry: YouTubeNativeTrack; expected: YouTubeCaptionIdentity };
export interface YouTubeActiveCueTransaction {
  userChanged: boolean; target: YouTubeCaptionIdentity | null; restore: YouTubeRestorableSelection | null;
  intermediateOff: boolean; mutationAttempted: boolean; restoring: boolean;
}
export interface YouTubeRecommendationFacts { recommendedCaptionIndex: number | null; audioLanguage: string | null }
export type YouTubeSelectionSnapshot =
  | { videoId: string; recommendedCaptionIndex: number | null; audioLanguage: string | null; siteLanguage: string; state: "off" }
  | { videoId: string; recommendedCaptionIndex: number | null; audioLanguage: string | null; siteLanguage: string; state: "selected"; identity: YouTubeCaptionIdentity }
  | { videoId: string; recommendedCaptionIndex: number | null; audioLanguage: string | null; siteLanguage: string; state: "unknown" };
export interface YouTubeSelectionDeps {
  window: Window;
  currentPageVideoId: () => string;
  currentPlayer: () => YouTubePlayer | null;
  currentPlayerResponse: () => YouTubePlayerResponse | null;
  isUsableResponse: (response: unknown, videoId: string) => response is YouTubePlayerResponse;
  getNativeTracklist: (player: YouTubePlayer | null) => YouTubeNativeTrack[];
  routeEpoch: () => number;
  getActiveCueTransaction?: () => YouTubeActiveCueTransaction | null;
  onExternalSelectionDuringTransaction?: () => void;
}
export interface YouTubeSelectionBridge {
  readSelection: (player: YouTubePlayer | null) => YouTubeReadSelectionResult | null;
  isSelectionApiReady: (player: YouTubePlayer | null) => boolean;
  captureRestorableSelection: (player: YouTubePlayer | null, nativeTracklist: YouTubeNativeTrack[]) => YouTubeRestorableSelection | null;
  selectionMatches: (player: YouTubePlayer | null, expected: YouTubeExpectedSelection | null) => boolean;
  recommendationFacts: (player: YouTubePlayer | null) => YouTubeRecommendationFacts;
  subscribe: (player: YouTubePlayer | null) => boolean;
  settleTransaction: (transaction: YouTubeActiveCueTransaction) => void;
  sameBaseIdentity: (entry: YouTubeNativeTrack | null | undefined, identity: { languageCode: string; vssId?: string; kind?: string; name?: string }) => boolean;
  withTranslation: (player: YouTubePlayer | null, track: YouTubeNativeTrack, languageCode: string) => YouTubeNativeTrack | null;
  selectionIdentity: (value: Partial<YouTubeCaptionIdentity> | Record<string, unknown> | null | undefined) => YouTubeCaptionIdentity;
  sameSelectionIdentity: (left: YouTubeCaptionIdentity, right: YouTubeExpectedSelection | null | undefined) => boolean;
  sanitizeIdentity: (value: unknown) => YouTubeCaptionIdentity | null;
  snapshot: (player: YouTubePlayer | null) => YouTubeSelectionSnapshot;
}

interface PendingWrite {
  expected: YouTubeCaptionIdentity; player: YouTubePlayer | null; videoId: string;
  epoch: number; deadline: number; userChanged: boolean; started: boolean;
}
interface SetTrackRequest { requestId: string; videoId: string; identity?: unknown }

export function installYouTubeCaptionSelection(deps: YouTubeSelectionDeps): YouTubeSelectionBridge {
  const QUERY_TYPE = "query-youtube-caption-selection";
  const SET_TYPE = "set-youtube-caption-track";
  const SELECTION_REPLY_TYPE = "youtube-caption-selection";
  const SET_REPLY_TYPE = "youtube-caption-set";
  const CHANGED_TYPE = "youtube-caption-selection-changed";
  const CANCEL_SET_TYPE = "cancel-youtube-caption-set";
  const REQUEST_ID_PATTERN = /^youtube-sel:[A-Za-z0-9_-]{6,64}:[1-9][0-9]{0,14}$/;
  const WRITE_TIMEOUT_MS = 1800;
  // 正文事务上界：lookup 1800 + 两次 selection 1800 + body 4000 + restore 1800 = 11200ms。
  // 留出轮询收尾余量；整个写回最多等待 12000 + 确认 1800ms，content 的 SELECT_TIMEOUT_MS 必须更大。
  const CUE_WAIT_TIMEOUT_MS = 12000;
  const POLL_MS = 50;
  const MAX_AUDIO_TRACKS = 32;
  const { window } = deps;

  const pendingWrites = new Map<string, PendingWrite>();
  const cancelledWrites = new Set<string>();
  let lastOwnWrite: YouTubeCaptionIdentity | null = null;
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastPublished = "";

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = asRecord(event.data);
    if (!data || data.source !== "bilayer-bridge") return;
    if (data.type === QUERY_TYPE) {
      if (typeof data.requestId === "string" && REQUEST_ID_PATTERN.test(data.requestId)) publishSelection(data.requestId);
      return;
    }
    if (data.type === CANCEL_SET_TYPE) {
      if (typeof data.requestId === "string" && REQUEST_ID_PATTERN.test(data.requestId)) cancelWrite(data.requestId);
      return;
    }
    if (data.type !== SET_TYPE) return;
    if (typeof data.requestId !== "string" || !REQUEST_ID_PATTERN.test(data.requestId) ||
        typeof data.videoId !== "string" || !/^[A-Za-z0-9_-]{6,64}$/.test(data.videoId)) return;
    void applySelection({ requestId: data.requestId, videoId: data.videoId, identity: data.identity });
  });

  /** 空对象只在可播放响应与 tracklist 都已就绪时才算 Off；冷启动保持 null（unknown）。 */
  function readSelection(player: YouTubePlayer | null): YouTubeReadSelectionResult | null {
    let selected: unknown;
    try { selected = player?.getOption?.("captions", "track"); } catch { return null; }
    const record = asRecord(selected);
    if (!record) return null;
    if (Object.keys(record).length === 0) return isSelectionApiReady(player) ? { off: true } : null;
    const translationLanguage = asRecord(record.translationLanguage);
    const identity = selectionIdentity({
      languageCode: record.languageCode, vssId: record.vss_id ?? "", kind: record.kind ?? "",
      translationLanguageCode: translationLanguage?.languageCode ?? "", name: record.name ?? record.displayName ?? ""
    });
    return identity.languageCode ? { identity } : null;
  }

  /** 就绪证据只有可播放响应与真实轨道证据；冷启动的“空对象 + 空 tracklist”保持 unknown。 */
  function isSelectionApiReady(player: YouTubePlayer | null): boolean {
    const videoId = deps.currentPageVideoId();
    const response = deps.currentPlayerResponse();
    if (!videoId || !deps.isUsableResponse(response, videoId)) return false;
    const rendererTracks = response.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (Array.isArray(rendererTracks) && rendererTracks.length > 0) return true;
    try { return deps.getNativeTracklist(player).length > 0; } catch { return false; }
  }

  /** 事务前快照：Off 与选中身份都必须能被精确复原，读不到就拒绝读取而不是盲写。 */
  function captureRestorableSelection(player: YouTubePlayer | null, nativeTracklist: YouTubeNativeTrack[]): YouTubeRestorableSelection | null {
    const selected = readSelection(player);
    if (selected?.off) return { off: true, expected: { off: true } };
    if (!selected?.identity) return null;
    const matches = nativeTracklist.filter((entry) => sameBaseIdentity(entry, selected.identity));
    if (matches.length !== 1) return null;
    const entry = withTranslation(player, matches[0], selected.identity.translationLanguageCode);
    return entry ? { off: false, entry, expected: selected.identity } : null;
  }

  function selectionMatches(player: YouTubePlayer | null, expected: YouTubeExpectedSelection | null): boolean {
    const actual = readSelection(player);
    if (isOffExpected(expected)) return actual?.off === true;
    return Boolean(actual?.identity && expected && sameSelectionIdentity(actual.identity, expected));
  }

  /** R8 事实：只发布当前音轨（或唯一默认音轨）的 defaultCaptionTrackIndex 与音轨 id。 */
  function recommendationFacts(player: YouTubePlayer | null): YouTubeRecommendationFacts {
    const renderer = deps.currentPlayerResponse()?.captions?.playerCaptionsTracklistRenderer;
    const rawAudioTracks = Array.isArray(renderer?.audioTracks) ? renderer.audioTracks.slice(0, MAX_AUDIO_TRACKS) : [];
    const audioTracks = rawAudioTracks.map(asRecord).filter((entry): entry is YouTubeAudioTrack => entry !== null);
    const currentAudioTrack = readCurrentAudioTrack(player);
    if (audioTracks.length === 0) {
      return { recommendedCaptionIndex: safeIndex(renderer?.defaultCaptionTrackIndex), audioLanguage: currentAudioTrack.languageCode };
    }
    const matched = currentAudioTrack.id ? (audioTracks.find((entry) => entry.audioTrackId === currentAudioTrack.id) ?? null) : null;
    const defaults = audioTracks.filter((entry) => safeIndex(entry.defaultCaptionTrackIndex) !== null);
    const chosen = matched ?? (defaults.length === 1 ? defaults[0] : null);
    return { recommendedCaptionIndex: safeIndex(chosen?.defaultCaptionTrackIndex), audioLanguage: currentAudioTrack.languageCode };
  }

  function readCurrentAudioTrack(player: YouTubePlayer | null): { id: string | null; languageCode: string | null } {
    try {
      const current = asRecord(player?.getOption?.("captions", "audioTrack"));
      if (!current) return { id: null, languageCode: null };
      return { id: exactString(current.audioTrackId ?? "", 64), languageCode: languageCodeOf(current) };
    } catch { return { id: null, languageCode: null }; }
  }

  function languageCodeOf(current: Record<string, unknown>): string | null {
    const candidate = exactString(current.languageCode ?? "", 35);
    if (!candidate || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(candidate)) return null;
    return candidate === current.audioTrackId ? null : candidate;
  }

  function snapshot(player: YouTubePlayer | null): YouTubeSelectionSnapshot {
    const facts = recommendationFacts(player);
    const selected = readSelection(player);
    const base = {
      videoId: deps.currentPageVideoId(), recommendedCaptionIndex: facts.recommendedCaptionIndex,
      audioLanguage: facts.audioLanguage, siteLanguage: siteLanguage()
    };
    if (selected?.off) return { ...base, state: "off" };
    if (selected?.identity) return { ...base, state: "selected", identity: selected.identity };
    return { ...base, state: "unknown" };
  }

  function siteLanguage(): string {
    const lang = window.document?.documentElement?.lang;
    return typeof lang === "string" && lang.length <= 35 ? lang : "";
  }

  function publishSelection(requestId: string): void {
    const videoId = deps.currentPageVideoId();
    if (!videoId) return;
    window.postMessage(
      { source: "bilayer-bridge", type: SELECTION_REPLY_TYPE, payload: { ...snapshot(deps.currentPlayer()), requestId, videoId } },
      window.location.origin
    );
  }

  /** 写回只改原生 track option；回读确认失败或用户改选都如实回报，不写 Off 冒充成功。 */
  async function applySelection(request: SetTrackRequest): Promise<void> {
    const reply = (status: string): void => window.postMessage(
      { source: "bilayer-bridge", type: SET_REPLY_TYPE, payload: { requestId: request.requestId, videoId: request.videoId, status } },
      window.location.origin
    );
    const videoId = deps.currentPageVideoId();
    const identity = sanitizeIdentity(request.identity);
    if (!videoId || videoId !== request.videoId) { reply("route_mismatch"); return; }
    if (!identity) { reply("invalid_track"); return; }
    const write: PendingWrite = {
      expected: selectionIdentity(identity), player: deps.currentPlayer(), videoId,
      epoch: deps.routeEpoch(), deadline: Date.now() + CUE_WAIT_TIMEOUT_MS + WRITE_TIMEOUT_MS,
      userChanged: false, started: false
    };
    pendingWrites.set(request.requestId, write);
    try {
      await nextTurn();
      const failure = await waitForCueTransactions(write, request.requestId);
      if (failure) { reply(failure); return; }
      const player = write.player;
      const matches = deps.getNativeTracklist(player).filter((entry) => sameBaseIdentity(entry, identity));
      if (matches.length !== 1) { reply("track_unavailable"); return; }
      const entry = withTranslation(player, matches[0], identity.translationLanguageCode);
      if (!entry) { reply("translation_unavailable"); return; }
      const status = writeFailure(write, request.requestId);
      if (status) { reply(status); return; }
      write.started = true;
      lastOwnWrite = write.expected;
      try { player?.setOption?.("captions", "track", { ...entry }); } catch { reply("selection_failed"); return; }
      reply(await confirmSelection(write, request.requestId));
    } finally {
      pendingWrites.delete(request.requestId);
      cancelledWrites.delete(request.requestId);
    }
  }

  function cancelWrite(requestId: string): void {
    cancelledWrites.add(requestId);
    pendingWrites.delete(requestId);
  }

  function writeFailure(write: PendingWrite, requestId: string): string | null {
    if (cancelledWrites.has(requestId)) return "cancelled";
    if (deps.currentPlayer() !== write.player || deps.currentPageVideoId() !== write.videoId || deps.routeEpoch() !== write.epoch) {
      return "route_mismatch";
    }
    if (write.userChanged) return "user_changed";
    if (Date.now() >= write.deadline) return "selection_failed";
    return null;
  }

  async function waitForCueTransactions(write: PendingWrite, requestId: string): Promise<string | null> {
    let transaction = deps.getActiveCueTransaction?.() ?? null;
    while (transaction) {
      if (transaction.userChanged) write.userChanged = true;
      const failure = writeFailure(write, requestId);
      if (failure) return failure;
      await wait(POLL_MS);
      if (transaction.userChanged) write.userChanged = true;
      transaction = deps.getActiveCueTransaction?.() ?? null;
    }
    return writeFailure(write, requestId);
  }

  async function confirmSelection(write: PendingWrite, requestId: string): Promise<string> {
    let deadline = Math.min(Date.now() + WRITE_TIMEOUT_MS, write.deadline);
    while (Date.now() < deadline) {
      const waitingAt = Date.now();
      const failure = await waitForCueTransactions(write, requestId);
      if (failure) return failure;
      deadline = Math.min(deadline + Date.now() - waitingAt, write.deadline);
      const current = readSelection(write.player);
      if (current?.identity && sameSelectionIdentity(current.identity, write.expected)) return "ok";
      if (current?.identity) return "user_changed";
      await wait(POLL_MS);
    }
    return "selection_failed";
  }

  function onCaptionsChanged(): void {
    scheduleChanged(deps.getActiveCueTransaction?.() ?? null);
  }

  function scheduleChanged(eventTransaction: YouTubeActiveCueTransaction | null): void {
    clearTimeout(changeTimer);
    const videoId = deps.currentPageVideoId();
    const player = deps.currentPlayer();
    const epoch = deps.routeEpoch();
    changeTimer = setTimeout(() => {
      changeTimer = undefined;
      if (!videoId || deps.currentPageVideoId() !== videoId || deps.currentPlayer() !== player || deps.routeEpoch() !== epoch) return;
      const current = readSelection(player);
      const activeTransaction = deps.getActiveCueTransaction?.() ?? null;
      const transaction = activeTransaction ?? eventTransaction;
      if (transaction && ownsSelection(transaction, current)) {
        if (!activeTransaction) publishChanged(player, "extension");
        return;
      }
      if (activeTransaction) deps.onExternalSelectionDuringTransaction?.();
      if (current?.identity) {
        for (const write of pendingWrites.values()) {
          if (write.started && write.player === player && write.epoch === epoch && !sameSelectionIdentity(current.identity, write.expected)) {
            write.userChanged = true;
          }
        }
      }
      publishChanged(player, isOwnedWriteSelection(current) ? "extension" : "external");
      lastOwnWrite = null;
    }, 0);
  }

  function settleTransaction(transaction: YouTubeActiveCueTransaction): void {
    scheduleChanged(transaction);
  }

  function isOwnedWriteSelection(current: YouTubeReadSelectionResult | null): boolean {
    if (!current?.identity) return false;
    for (const write of pendingWrites.values()) {
      if (write.started && sameSelectionIdentity(current.identity, write.expected)) return true;
    }
    return Boolean(lastOwnWrite && sameSelectionIdentity(current.identity, lastOwnWrite));
  }

  function ownsSelection(transaction: YouTubeActiveCueTransaction, current: YouTubeReadSelectionResult | null): boolean {
    if (transaction.userChanged) return false;
    const target = transaction.target;
    const expected = transaction.restore?.expected ?? null;
    if (current?.identity && target && sameSelectionIdentity(current.identity, target)) return true;
    if (transaction.intermediateOff && current?.off === true) return true;
    if (!expected || (transaction.mutationAttempted && !transaction.restoring)) return false;
    return isOffExpected(expected)
      ? current?.off === true
      : Boolean(current?.identity && sameSelectionIdentity(current.identity, expected));
  }

  function publishChanged(player: YouTubePlayer | null, cause: "extension" | "external"): void {
    const payload = snapshot(player);
    const fingerprint = JSON.stringify(payload);
    if (fingerprint === lastPublished) return;
    lastPublished = fingerprint;
    window.postMessage({ source: "bilayer-bridge", type: CHANGED_TYPE, payload: { ...payload, cause } }, window.location.origin);
  }

  function selectionIdentity(value: Partial<YouTubeCaptionIdentity> | Record<string, unknown> | null | undefined): YouTubeCaptionIdentity {
    return {
      languageCode: exactString(value?.languageCode ?? "", 32) ?? "",
      vssId: exactString(value?.vssId ?? "", 120) ?? "",
      kind: exactString(value?.kind ?? "", 24) ?? "",
      translationLanguageCode: exactString(value?.translationLanguageCode ?? "", 32) ?? "",
      name: boundedString(value?.name, 160)
    };
  }

  function sameSelectionIdentity(left: YouTubeCaptionIdentity, right: YouTubeExpectedSelection | null | undefined): boolean {
    if (!right || isOffExpected(right)) return false;
    return left.languageCode === right.languageCode && left.vssId === right.vssId &&
      left.kind === right.kind && left.translationLanguageCode === right.translationLanguageCode &&
      (!right.name || !left.name || left.name === right.name);
  }

  function sameBaseIdentity(entry: YouTubeNativeTrack | null | undefined, identity: { languageCode: string; vssId?: string; kind?: string; name?: string }): boolean {
    if (entry?.languageCode !== identity.languageCode || (entry?.kind ?? "") !== (identity.kind ?? "")) return false;
    if (identity.vssId) return entry?.vss_id === identity.vssId;
    return !entry?.vss_id && Boolean(identity.name) && (entry?.name === identity.name || entry?.displayName === identity.name);
  }

  function withTranslation(player: YouTubePlayer | null, track: YouTubeNativeTrack, languageCode: string): YouTubeNativeTrack | null {
    if (!languageCode) return track;
    try {
      const options = player?.getOption?.("captions", "translationLanguages");
      if (!Array.isArray(options)) return null;
      const matches = options.filter((option) => asRecord(option)?.languageCode === languageCode);
      return matches.length === 1 ? { ...track, translationLanguage: matches[0] as YouTubeNativeTrack["translationLanguage"] } : null;
    } catch { return null; }
  }

  /** 隔离侧写入的身份一律重新收窄；不含 URL、账户或签名。 */
  function sanitizeIdentity(value: unknown): YouTubeCaptionIdentity | null {
    const record = asRecord(value);
    if (!record) return null;
    const languageCode = exactString(record.languageCode, 32);
    const vssId = exactString(record.vssId ?? "", 120);
    const kind = exactString(record.kind ?? "", 24);
    const translationLanguageCode = exactString(record.translationLanguageCode ?? "", 32);
    const name = boundedString(record.name, 160);
    if (languageCode == null || vssId == null || kind == null || translationLanguageCode == null ||
        !/^[\w-]{2,32}$/.test(languageCode) ||
        (vssId && !/^[\w.-]{1,120}$/.test(vssId)) ||
        (kind && !/^[\w-]{1,24}$/.test(kind)) ||
        (translationLanguageCode && !/^[\w-]{2,32}$/.test(translationLanguageCode))) return null;
    return { languageCode, vssId, kind, translationLanguageCode, name };
  }

  function subscribe(player: YouTubePlayer | null): boolean {
    if (!player || typeof player.addEventListener !== "function") return false;
    clearTimeout(changeTimer);
    changeTimer = undefined;
    lastPublished = "";
    try { player.addEventListener("captionschanged", onCaptionsChanged); return true; } catch { return false; }
  }

  return {
    readSelection, isSelectionApiReady, captureRestorableSelection, selectionMatches,
    recommendationFacts, subscribe, settleTransaction, sameBaseIdentity, withTranslation,
    selectionIdentity, sameSelectionIdentity, sanitizeIdentity, snapshot
  };

  function wait(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
  function nextTurn(): Promise<void> { return new Promise((resolve) => setTimeout(resolve, 0)); }
}

function isOffExpected(expected: YouTubeExpectedSelection | null | undefined): expected is { off: true } {
  return Boolean(expected && "off" in expected && expected.off === true);
}
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function safeIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function boundedString(value: unknown, maximum: number): string {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}
function exactString(value: unknown, maximum: number): string | null {
  return typeof value === "string" && value.length <= maximum && value === value.trim() ? value : null;
}
