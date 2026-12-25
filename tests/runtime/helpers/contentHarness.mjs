import { vi } from "vitest";
import { prepareModuleGraph } from "./esm-test-loader.mjs";
import { DEFAULT_GUIDANCE, createDefaultSettings } from "../../../extension/src/settingsDefaults";
import {
  claimAiDemandPrompt,
  dismissAiDemandPrompts,
  markGuidanceSeen,
} from "../../../extension/src/onboardingPolicy";

import { waitForCondition } from "./test-wait.mjs";
const graph = await prepareModuleGraph({
  modules: { content: new URL("../../../extension/src/content/content.ts", import.meta.url) },
  stubs: [
    ...[
      ["netflix", "Netflix"],
      ["youtube", "YouTube"],
      ["bilibili", "Bilibili"],
    ].map(([site, name]) => ({
      specifier: `./${site}Adapter`,
      code: `export function create${name}Adapter(){return globalThis.adapter}`,
    })),
    {
      specifier: "../i18n",
      code: `export const isRegisteredLocale = (v) => v === "en" || v === "zh_CN";
        export const resolveNativeCopyLocale = (_host, ui) => ui === "zh_CN" ? "zh_CN" : "en";
        export const translator = {
        initialize: async () => {},
        setFallback() {},
        ensureBundle: async () => true,
        setNativeCopyLocale() {},
        nativeCopyT: () => translator.instance.t,
        instance: { on() {}, off() {}, t: (key, values) =>
          key === "playbackNativeMissingTitle" || key === "playbackTranslateToLanguage"
            ? key + ':' + values.p1 : key }
      };`,
    },
    {
      specifier: "./playerSettingsButton",
      code: `export function createPlayerSettingsButton(options) {
        globalThis.menu = options;
        return {
          update() {},
          refresh() {},
          dispose() { globalThis.stats.buttonDisposals++; },
          openMenu(focus) { globalThis.menuPresentation.push({ type: 'open', focus }); return true; },
          enableGlyphFallback() {}
        };
      }`,
    },
    {
      specifier: "./secondarySubtitleColumn",
      code: `export function createSecondarySubtitleColumn() {
        return { status: "unavailable", update() {}, dispose() { globalThis.stats.columnDisposals++; } };
      }`,
    },
    {
      specifier: "./playerPrompts",
      code: `export function createPlayerPrompts(){
        return {
          update: (view) => {
            const key = view?.key ?? null;
            if (key !== globalThis.promptKey) {
              globalThis.promptKey = key;
              (globalThis.promptKeyHistory ??= []).push(key);
            }
            globalThis.promptView = view;
            if (!globalThis.holdPromptExposure) view?.exposure?.observe();
          },
          coach: (steps) => globalThis.coachSteps = steps,
          dispose() { globalThis.stats.promptDisposals++; }
        };
      }`,
    },
    {
      specifier: "./overlay",
      code: `export function createSubtitleOverlay({ onCueVisibilityChange }) {
        let handler = null;
        let visible = false;
        let affordanceRole = null;
        const affordance = {
          shown: null,
          hideCount: 0,
          showCount: 0,
          target: {},
          click() { if (affordanceRole) handler?.({ type: "enter", role: affordanceRole }); }
        };
        globalThis.overlayAffordance = affordance;
        return {
          applySettings() {},
          render(view = {}) {
            globalThis.frames.push(view);
            const next = [view.primaryCues, view.secondaryCues].some((cues) => cues?.some((cue) => cue.text.trim()));
            if (next !== visible) onCueVisibilityChange(visible = next);
          },
          mount() { globalThis.stats.mounts++; },
          refreshLayout() { globalThis.stats.layouts++; },
          unmount() { globalThis.stats.unmounts++; },
          getSubtitleRects: () => [],
          getContextTarget: (x, y) => globalThis.overlayContextTarget ? globalThis.overlayContextTarget(x, y) : null,
          getContextTexts: () => globalThis.overlayContextTexts ?? { primary: "", secondary: "" },
          showEditAffordance(role, label) {
            affordanceRole = role;
            affordance.shown = { role, label };
            affordance.showCount++;
            return true;
          },
          hideEditAffordance() {
            affordanceRole = null;
            affordance.shown = null;
            affordance.hideCount++;
          },
          isEditAffordanceTarget: (target) => target === affordance.target,
          setEditMode(mode) {
            globalThis.overlayEditMode = mode;
            if (mode) { affordanceRole = null; affordance.shown = null; }
          },
          setEditRole(role) { globalThis.overlayEditRole = role; },
          clearEditDraft() { globalThis.overlayDraftClears = (globalThis.overlayDraftClears ?? 0) + 1; },
          setEditIntentHandler(next) { handler = next; globalThis.overlayEditHandler = next; },
          setContextMenuHandler(next) { globalThis.contextMenuHandler = next; },
          setLineLabels(labels) { globalThis.overlayLineLabels = labels; },
          restoreContextFocus() {
            globalThis.stats.overlayContextFocusRestores = (globalThis.stats.overlayContextFocusRestores ?? 0) + 1;
          }
        };
      }`,
    },
    {
      specifier: "./subtitleContextMenu",
      code: `export function createSubtitleContextMenu(options) {
        globalThis.contextMenuOptions = options;
        globalThis.contextMenuHost = {};
        let opened = false;
        return {
          get opened() { return opened; },
          open(request) {
            globalThis.contextMenuOpen = request;
            globalThis.contextMenuViewRequest = () => options.viewRequest(request.request);
            opened = true;
            return true;
          },
          close() {
            opened = false;
            globalThis.stats.contextMenuCloses = (globalThis.stats.contextMenuCloses ?? 0) + 1;
          },
          dispose() {
            opened = false;
            globalThis.stats.contextMenuDisposals = (globalThis.stats.contextMenuDisposals ?? 0) + 1;
          },
          getHost() { return globalThis.contextMenuHost; }
        };
      }`,
    },
    {
      specifier: "./subtitleStore",
      code: "export function createSubtitleStore(){return {load:(track)=>globalThis.load(track),clear(){globalThis.stats.clears++}}}",
    },
  ],
});

// 有界排空用于同步链与否定断言；等待来源散列或派发完成必须使用 waitFor。
export const flush = async () => {
  for (let round = 0; round < 3; round++) {
    for (let n = 0; n < 12; n++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
};

// 虚拟播放时间不影响真实异步工作的截止时间，失败文案保留调用方的条件说明。
export function waitFor(check, message) {
  return waitForCondition(check, `等待超时：${message}`);
}
export const track = (key, language, origin = "human") => ({
  key,
  language,
  origin,
  format: "text",
  type: origin,
  label: key,
});
export const english = track("en", "en"),
  french = track("fr", "fr"),
  chinese = track("zh", "zh-Hans"),
  spanish = track("es", "es"),
  japanese = track("ja", "ja");
export const pref = (value) =>
  JSON.stringify(
    [value.language, value.label, value.type].map((part) => part.trim().toLowerCase()),
  );
export const cues = [{ startMs: 0, endMs: 3000, text: "Hello." }];
export const identity = {
  providerId: "p",
  model: "actual",
  modelParametersKey: '{"temperature":0.2}',
};
export function defer() {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// 页面级实例登记：用例只 `newPage(...)`，收尾由调用方的 afterEach 统一 dispose。
const pages = [];
export function disposeAll() {
  for (const page of pages.splice(0)) page.dispose();
  vi.useRealTimers();
}
export const tag = (page) => pages.push(page);

/** v2 adapter 与浏览器 IO 替身：只实现 content 实际消费的能力，站点细节由 adapter 测试覆盖。 */
export async function page(stored = {}, siteOrOptions = {}, configuredArg = true) {
  // 站点/IO 选项既可从第二参数给，也允许与设置在同一个对象里（取自其中的已知选项键，其余进入设置）。
  const raw =
    typeof siteOrOptions === "string"
      ? { siteId: siteOrOptions, configured: configuredArg }
      : siteOrOptions;
  const options = {
    siteId: raw.siteId ?? stored.siteId,
    configured:
      raw.configured ??
      stored.configured ??
      (typeof siteOrOptions === "string" ? configuredArg : true),
    href: raw.href ?? stored.href,
    deferReadiness: raw.deferReadiness ?? stored.deferReadiness,
    cacheReader: raw.cacheReader ?? stored.cacheReader,
    cueReader: raw.cueReader ?? stored.cueReader,
    cueDiagnosticsHandler: raw.cueDiagnosticsHandler ?? stored.cueDiagnosticsHandler,
    cachedCues: raw.cachedCues ?? stored.cachedCues,
    initialSnapshot: raw.initialSnapshot ?? stored.initialSnapshot,
    guidanceHandler: raw.guidanceHandler ?? stored.guidanceHandler,
    guidance: raw.guidance ?? stored.guidance,
    permissionHandler: raw.permissionHandler,
    extensionOrigin: raw.extensionOrigin ?? "chrome-extension://self",
    incognito: raw.incognito ?? stored.incognito ?? false,
  };
  const siteId = options.siteId ?? "netflix";
  const home = `https://www.${siteId}.com`;
  const watchHref = (id) =>
    siteId === "youtube"
      ? `${home}/watch?v=abcdefgh`
      : siteId === "bilibili"
        ? `${home}/video/BV1TEST00001?p=1`
        : `${home}/watch/${id}`;
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  let href = options.href ?? watchHref("42");
  const stats = {
    mounts: 0,
    layouts: 0,
    clears: 0,
    unmounts: 0,
    buttonDisposals: 0,
    columnDisposals: 0,
    promptDisposals: 0,
  };
  const frames = [];
  const events = {},
    sends = [],
    translations = [],
    ports = [],
    readiness = [],
    annotations = [],
    selects = [],
    hidden = [],
    storageReads = [],
    writes = [],
    loads = [],
    trackRequests = [],
    bridgeCalls = [],
    languageCalls = [],
    order = [];
  const verified = new Map();
  let forced = null,
    revision = 0,
    reportFn = null,
    videoObserver = null,
    geometryFn = null,
    selectionFn = null,
    toggleFn = null;
  let autoReadiness = true;
  let holdingBlocks = false;
  const frameCallbacks = [];
  const heldBlocks = [];
  let readyIdentity = { ...identity },
    granted = raw.granted ?? true,
    holdingAnnotations = false;
  const loadQueues = new Map(),
    defaultCues = new Map();
  function makeVideo() {
    return {
      currentTime: 1,
      playbackRate: 1,
      paused: true,
      playCount: 0,
      pauseCount: 0,
      __handlers: null,
      play() {
        this.paused = false;
        this.playCount++;
        this.__handlers?.play?.();
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
        this.pauseCount++;
        setImmediate(() => this.__handlers?.pause?.());
      },
      emit(type) {
        this.__handlers?.[type]?.();
      },
    };
  }
  const video = makeVideo();
  let current = video;
  function route(value) {
    const url = new URL(value);
    const path = url.pathname;
    let result;
    if (siteId === "netflix") {
      const match = path.match(/^\/watch\/([A-Za-z0-9_-]{1,128})/);
      result = match
        ? {
            isPlaybackPage: true,
            mediaId: `netflix:${match[1]}`,
            contextKey: `netflix:${match[1]}`,
            watchId: match[1],
            playbackUrl: value,
          }
        : { isPlaybackPage: false, mediaId: "", contextKey: "", watchId: "", playbackUrl: home };
    } else if (siteId === "youtube") {
      const ids = url.searchParams.getAll("v");
      result =
        path === "/watch" && ids.length === 1 && /^[A-Za-z0-9_-]{6,64}$/.test(ids[0])
          ? {
              isPlaybackPage: true,
              mediaId: `youtube:${ids[0]}`,
              contextKey: `youtube:${ids[0]}`,
              watchId: ids[0],
              playbackUrl: value,
            }
          : { isPlaybackPage: false, mediaId: "", contextKey: "", watchId: "", playbackUrl: home };
    } else {
      const match = path.match(/^\/video\/(BV[0-9A-Za-z]{10})/);
      const pageNumber = url.searchParams.get("p");
      if (match && pageNumber !== null && /^[1-9][0-9]{0,5}$/.test(pageNumber)) {
        const contextKey = `bilibili:${match[1]}:p:${Number(pageNumber)}`;
        const cid = verified.get(contextKey);
        result = {
          isPlaybackPage: true,
          mediaId: cid ? `bilibili:${match[1]}:${cid}` : "",
          contextKey,
          watchId: match[1],
          playbackUrl: value,
        };
      } else
        result = {
          isPlaybackPage: false,
          mediaId: "",
          contextKey: "",
          watchId: "",
          playbackUrl: home,
        };
    }
    if (forced && result.mediaId === forced.mediaId)
      result = { ...result, contextKey: forced.contextKey };
    return result;
  }
  const mediaContext = (value) => {
    const base = route(value ?? href);
    return { ...base, siteId, siteName: siteId, active: true, url: String(value ?? href) };
  };
  // 原生快照跟随当前路由：真实 adapter 只报告自己上下文的选轨事实。
  let snapshot = {
    contextKey: route(href).contextKey,
    revision: 0,
    state: "selected",
    trackKey: "en",
    audioLanguage: "en",
    recommendedTrackKey: "en",
    siteLanguage: "en",
    ...options.initialSnapshot,
  };
  function currentSnapshot() {
    const base = route(href);
    if (snapshot.contextKey !== base.contextKey)
      snapshot = { ...snapshot, contextKey: base.contextKey, revision: ++revision };
    return { ...snapshot };
  }
  function emit(key, cause = "external", custom = {}) {
    const base = route(href);
    snapshot = {
      ...snapshot,
      contextKey: base.contextKey,
      revision: ++revision,
      state: key ? "selected" : "off",
      trackKey: key ?? null,
      ...custom,
    };
    selectionFn?.({ snapshot: { ...snapshot }, cause });
  }
  const menuPresentation = [];
  const adapter = {
    siteId,
    capabilities: "L1",
    ...(siteId === "netflix" ? { nativeMenu: { close() { menuPresentation.push({ type: "close-native" }); } } } : {}),
    injectBridge: async () => {
      bridgeCalls.push(href);
      return true;
    },
    mediaContext,
    requestTracks(next) {
      trackRequests.push({ href, force: next?.force === true });
    },
    findVideo: () => current,
    observePageData(fn) {
      reportFn = fn;
      order.push("observePageData");
      return () => {
        reportFn = null;
      };
    },
    observeVideos(fn) {
      videoObserver = fn;
      fn(current);
      return () => {
        videoObserver = null;
      };
    },
    bindPlayback(target, handlers = {}) {
      target.__handlers = handlers;
      return () => {
        target.__handlers = null;
      };
    },
    setNativeSubtitlesHidden(value) {
      hidden.push(value);
    },
    clearPlayerContext() {},
    setTranslationLanguage(value) {
      languageCalls.push(value);
      order.push(`language:${value}`);
      return true;
    },
    dispose() {
      reportFn = null;
      videoObserver = null;
      geometryFn = null;
    },
    geometry: {
      coordinateSpace: "viewport",
      getMountTarget: () => null,
      getFrame: () => ({ frame: null }),
      observe(fn) {
        geometryFn = fn;
        return () => {
          geometryFn = null;
        };
      },
    },
    controls: { getMount: () => null, getAnchor: () => null, observe: () => () => {} },
    nativeSelection: {
      read: async () => currentSnapshot(),
      observe(fn) {
        selectionFn = fn;
        return () => {
          selectionFn = null;
        };
      },
      async select(key) {
        selects.push(key);
        emit(key, "extension");
        return { ok: true };
      },
    },
    subtitleToggle: {
      bind({ onToggleVisibility }) {
        toggleFn = onToggleVisibility;
        return { update() {}, dispose() {} };
      },
    },
  };
  const data = {
    ...createDefaultSettings("zh-CN"),
    aiWaitForFirstSubtitle: false,
    ...stored,
  };
  let setImpl = (items, callback) => {
    Object.assign(data, items);
    writes.push({ ...items });
    callback?.();
  };
  const messageListeners = new Set();
  events.message = (...args) => { for (const listener of [...messageListeners]) listener(...args); };
  const failureClassification = (errorCode) =>
    ["network_error", "timeout", "unavailable", "worker_interrupted", "invalid_response"].includes(errorCode)
      ? "transient"
      : errorCode === "rate_limit"
        ? "rate_limit"
        : "user_action";
  /** 一块一条回包入口：接受 / 失败 / 完成都按块 fence 回到调度器。 */
  function blockEntry(message, port) {
    const fence = { contextKey: message.contextKey, generation: message.generation,
      planRevision: message.planRevision, blockId: message.blockId };
    const entry = { port, message, answered: false,
      emit(type, fields) {
        if (port.closed) return;
        events.message({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: { ...fence, type, ...fields } }, { id: "self" }, () => {});
      },
      accept(id, text) { this.emit("block.accepted", { id, text, acceptedAt: Date.now() }); },
      complete(acceptedIds = message.expectedIds) {
        this.emit("block.completed", { acceptedIds,
          missingIds: message.expectedIds.filter((id) => !acceptedIds.includes(id)), timing: {} });
      },
      /** 与旧批次回包同形：ok:false 走块失败分类，成功则逐行接受后完成。 */
      respond(partial = {}) {
        if (entry.answered) return;
        entry.answered = true;
        if (partial.ok === false) {
          const errorCode = partial.errorCode ?? "unavailable";
          const classification = failureClassification(errorCode);
          entry.emit("block.failed", { classification, reason: errorCode, missingIds: message.expectedIds,
            ...(classification === "rate_limit" ? { retryAt: Date.now() + (partial.retryAfterMs ?? 30000) } : {}) });
          return;
        }
        const items = partial.items ?? message.items.map(({ id }) => ({ id, text: `你好。${message.sourceLanguage}` }));
        for (const item of items) entry.accept(item.id, item.text);
        entry.complete(items.map(({ id }) => id));
      },
    };
    return entry;
  }
  /** 后台单块消息替身：开块经 sendMessage，到达的事件经 onMessage 回传。 */
  function openBlockMessage(message) {
    const port = { blockId: message.blockId, closed: false };
    ports.push(port);
    const entry = blockEntry(message, port);
    translations.push(entry);
    if (holdingBlocks) heldBlocks.push(entry);
    else entry.respond();
  }
  function annotationEntry(message, callback) {
    const entry = { message, answered: false };
    entry.respond = (partial = {}) => {
      if (entry.answered) return;
      entry.answered = true;
      callback({
        ok: true,
        requestCount: 0,
        dispatches: [],
        dictionaryFingerprint: "dict",
        annotationSemantics: "sem",
        items: message.items.map(({ id, bodyVersion }) => ({
          id,
          bodyVersion,
          status: "abstain",
          selections: [],
        })),
        ...partial,
      });
    };
    annotations.push(entry);
    if (!holdingAnnotations) entry.respond();
    return entry;
  }
  function dispatchMessage(message, callback) {
    sends.push(message);
    switch (message?.type) {
      case "BILAYER_TRANSLATION_BLOCK": {
        callback({ ok: true });
        if (message.message.type === "block.open") openBlockMessage(message.message);
        else if (message.message.type === "block.abandon") {
          const port = ports.findLast(entry => entry.blockId === message.message.blockId);
          if (port) port.closed = true;
        }
        return;
      }
      case "BILAYER_GET_CONTENT_SITE_ACCESS":
        return options.permissionHandler
          ? options.permissionHandler(message, callback)
          : callback({ ok: true, granted });
      case "BILAYER_AI_READINESS": {
        const entry = { message, answered: false };
        entry.respond = (overrides = {}) => {
          entry.answered = true;
          callback({
            ok: true,
            configured: options.configured ?? true,
            cacheIdentity: readyIdentity,
            notice: null,
            tracksNotice: "",
            unreadNotice: "",
            ...overrides,
          });
        };
        readiness.push(entry);
        if (!options.deferReadiness && autoReadiness) entry.respond();
        return;
      }
      case "BILAYER_READ_TRANSLATION_CUES":
        return options.cueReader
          ? options.cueReader(message, callback)
          : callback({ ok: true, rows: options.cachedCues ?? [] });
      case "BILAYER_OPEN_CUE_DIAGNOSTICS":
        return options.cueDiagnosticsHandler
          ? options.cueDiagnosticsHandler(message, callback)
          : callback({ ok: true });
      case "BILAYER_REGISTER_TRANSLATION_CACHE_SOURCE":
        return callback({ ok: true, sourceId: "source-1" });
      case "BILAYER_READ_TRANSLATION_CACHE":
        return options.cacheReader
          ? options.cacheReader(message, callback)
          : callback({ ok: true, snapshots: [] });
      case "BILAYER_READ_GUIDANCE":
      case "BILAYER_MARK_GUIDANCE":
      case "BILAYER_CLAIM_AI_PROMPT":
      case "BILAYER_RECORD_AI_PROMPT_EXPOSURE":
      case "BILAYER_RELEASE_AI_PROMPT":
      case "BILAYER_DISMISS_AI_PROMPT":
        return guidanceReply(message, callback);
      case "BILAYER_PREPARE_JA_ANNOTATION":
        return annotationEntry(message, callback);
      case "BILAYER_DISPATCH_JA_ANNOTATION":
        annotations.push({ message, answered: true });
        return callback({ ok: false, requestCount: 0, items: [] });
      case "BILAYER_CANCEL_JA_ANNOTATION":
        annotations.push({ message, answered: true });
        return callback({ ok: true, cancelled: true });
      default:
        return callback({ ok: true });
    }
  }
  // 后台引导状态替身：默认按真实 onboardingPolicy 记账，用例可整段替换回包。
  const guidanceCalls = [];
  let guidanceState = { ...DEFAULT_GUIDANCE, ...(options.guidance ?? {}) };
  let demandId = 0;
  const demands = new Map();
  function guidanceReply(message, callback) {
    guidanceCalls.push(message);
    if (options.guidanceHandler) return options.guidanceHandler(message, callback, guidanceState);
    switch (message.type) {
      case "BILAYER_READ_GUIDANCE":
        return callback({ ok: true, guidance: { ...guidanceState } });
      case "BILAYER_MARK_GUIDANCE":
        guidanceState = markGuidanceSeen(guidanceState, message.mark);
        return callback({ ok: true, guidance: { ...guidanceState } });
      case "BILAYER_CLAIM_AI_PROMPT": {
        const claim = claimAiDemandPrompt(guidanceState, message.context);
        if (!claim.allowed) return callback({ ok: true, allowed: false });
        const now = Date.now();
        const reservation = { id: String(++demandId), displayUntil: now + 50_000, expiresAt: now + 60_000 };
        demands.set(reservation.id, message.context);
        return callback({ ok: true, allowed: true, reservation });
      }
      case "BILAYER_RECORD_AI_PROMPT_EXPOSURE": {
        const context = demands.get(message.reservationId);
        if (context) guidanceState = claimAiDemandPrompt(guidanceState, context).guidance;
        demands.delete(message.reservationId);
        return callback({ ok: true });
      }
      case "BILAYER_RELEASE_AI_PROMPT":
        demands.delete(message.reservationId);
        return callback({ ok: true });
      default:
        guidanceState = dismissAiDemandPrompts(guidanceState);
        return callback({ ok: true, guidance: { ...guidanceState } });
    }
  }
  const runtime = {
    extension: { inIncognitoContext: options.incognito },
    runtime: {
      id: "self",
      getURL: (path) => `${options.extensionOrigin}/${path}`,
      lastError: null,
      sendMessage: (message, callback) => dispatchMessage(message, callback),
      onMessage: {
        addListener(fn) { messageListeners.add(fn); },
        removeListener(fn) { messageListeners.delete(fn); },
      },
    },
    storage: {
      local: {
        get(keys, callback) {
          storageReads.push(keys);
          const list = Array.isArray(keys) ? keys : Object.keys(keys ?? {});
          callback(
            Object.fromEntries(
              list.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]),
            ),
          );
        },
        set(items, callback) {
          setImpl(items, callback);
        },
      },
      onChanged: {
        addListener(fn) {
          events.storage = fn;
        },
      },
    },
  };
  const location = {
    get href() {
      return href;
    },
    get origin() {
      return new URL(href).origin;
    },
    get pathname() {
      return new URL(href).pathname;
    },
  };
  const result = graph.run({
    adapter,
    chrome: runtime,
    browser: runtime,
    navigator: { language: "zh-CN" },
    location,
    frames,
    stats,
    menuPresentation,
    window: {
      innerWidth: 1280,
      innerHeight: 720,
      setTimeout,
      clearTimeout,
      addEventListener(type, fn) {
        events[type] = fn;
      },
      removeEventListener() {},
    },
    document: {
      hidden: false,
      documentElement: { lang: "" },
      addEventListener(type, fn) {
        events[`doc:${type}`] = fn;
      },
      removeEventListener() {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    requestAnimationFrame: (fn) => {
      frameCallbacks.push(fn);
      return frameCallbacks.length;
    },
    cancelAnimationFrame() {},
    load: (value) => {
      loads.push(value.key);
      const queue = loadQueues.get(value.key);
      const queued = queue?.length ? queue.shift() : (defaultCues.get(value.key) ?? cues);
      return Promise.resolve(queued);
    },
    promptView: null,
    coachSteps: [],
    menu: null,
  });
  const controller = result.modules.content.startContent();
  pages.push(controller);
  await flush();
  function readState(fields = {}, sender = { id: "self" }) {
    let out;
    events.message?.({ type: "BILAYER_GET_STATE", ...fields }, sender, (value) => {
      out = value;
    });
    return out;
  }
  return {
    ...controller,
    result,
    runtime,
    video,
    events,
    sends,
    translations,
    ports,
    readiness,
    annotations,
    selects,
    hidden,
    storageReads,
    writes,
    loads,
    trackRequests,
    bridgeCalls,
    languageCalls,
    order,
    menuPresentation,
    stats,
    frames,
    pageState: () => result.context.menu?.getState() ?? null,
    frame: () => frames.at(-1),
    prompt: () => result.context.promptView,
    promptKeys: () => result.context.promptKeyHistory ?? [],
    /** 状态胶囊投影：状态行已并入提示宿主，读取同一视图的 pill 变体。 */
    notice: () => {
      const view = result.context.promptView;
      return view?.variant === "pill" ? { text: view.title, tone: view.tone ?? "neutral" } : null;
    },
    coach: () => result.context.coachSteps,
    guidance: () => guidanceCalls,
    /** 同一轨被多个角色（first / source）加载时，默认返回同一份字幕。 */
    setCues(key, value) {
      defaultCues.set(key, value);
    },
    /** 仅对前 N 次加载生效的一次性覆盖，用于断言迟到 cue 被 fence。 */
    queueLoad(key, ...values) {
      const queue = loadQueues.get(key) ?? [];
      queue.push(...values);
      loadQueues.set(key, queue);
    },
    /** 暂停自动回包，用例自己决定迟到/失败顺序。 */
    hold() {
      holdingBlocks = true;
    },
    finish() {
      for (const entry of heldBlocks.splice(0)) entry.respond();
    },
    holdAnnotations() {
      holdingAnnotations = true;
    },
    /** 回包给最近一条未应答的 readiness 请求；都已应答则先发起一次页面状态轮询。 */
    answerReadiness(overrides = {}) {
      let entry = [...readiness].reverse().find((item) => !item.answered);
      if (!entry) {
        // 轮询会重新发起 readiness；本轮禁止自动回包，改由本次断言给出事实。
        autoReadiness = false;
        readState();
        autoReadiness = true;
        entry = readiness.at(-1);
      }
      entry.respond(overrides);
    },
    setStorage(fn) {
      setImpl = fn;
    },
    storageChange(changes) {
      events.storage?.(
        Object.fromEntries(
          Object.entries(changes).map(([key, value]) => [key, { newValue: value }]),
        ),
        "local",
      );
    },
    go(next) {
      href = next;
    },
    advance: (ms) => vi.advanceTimersByTimeAsync(ms),
    /** 执行当前一帧 rAF 回调快照；内容 tick 会再排下一帧，不在此循环。 */
    runFrames() {
      for (const fn of frameCallbacks.splice(0)) fn();
    },
    revoke() {
      this.notifyPermission(false);
    },
    setGranted(value) {
      granted = value;
    },
    notifyPermission(value, sender = { id: "self" }) {
      granted = value;
      events.message?.({ type: "BILAYER_CONTENT_SITE_ACCESS_CHANGED" }, sender, () => {});
    },
    emit,
    toggle: () => toggleFn(),
    state: readState,
    menuAction: (value) => result.context.menu.onAction(value),
    cacheAction(
      action,
      sender = { id: "self", url: "chrome-extension://self/background.js" },
      mediaId,
    ) {
      let out;
      events.message?.(
        { type: "BILAYER_CACHE_ACTION", action, ...(mediaId ? { mediaId } : {}) },
        sender,
        (value) => {
          out = value;
        },
      );
      return out;
    },
    report(list = [english, french, chinese], extra = {}) {
      if (!reportFn) return;
      const base = route(href);
      reportFn({
        tracks: list,
        playerApi: true,
        tracksComplete: true,
        contextKey: base.contextKey,
        mediaId: base.mediaId,
        ...extra,
      });
    },
    reportUnread(list = [], extra = {}) {
      this.report(list, { tracksUnread: true, ...extra });
    },
    reportPartial(list = []) {
      this.report(list, { tracksComplete: false });
    },
    reportManifest(list = []) {
      if (!reportFn) return;
      const base = route(href);
      reportFn({
        tracks: list,
        playerApi: false,
        contextKey: base.contextKey,
        mediaId: base.mediaId,
      });
    },
    announceBilibili(cidValue, list = [], extra = {}) {
      const base = route(href);
      verified.set(base.contextKey, cidValue);
      this.report(list, {
        contextKey: base.contextKey,
        mediaId: `bilibili:${base.watchId}:${cidValue}`,
        ...extra,
      });
    },
    replaceVideo() {
      const next = makeVideo();
      current = next;
      videoObserver?.(next);
      return next;
    },
    fireGeometry() {
      geometryFn?.();
    },
    fireWindow(type, event = {}) {
      events[type]?.(event);
    },
    rebuild() {
      const base = route(href);
      forced = { mediaId: base.mediaId, contextKey: "ctx2" };
      snapshot = { ...snapshot, contextKey: "ctx2", revision: ++revision };
    },
    next() {
      forced = null;
      href = watchHref("43");
      snapshot = { ...snapshot, revision: ++revision };
    },
    parameters(key) {
      readyIdentity = { ...identity, modelParametersKey: key };
      events.storage?.({ providers: { newValue: data.providers } }, "local");
    },
    leave() {
      href = `${home}/browse`;
    },
  };
}
