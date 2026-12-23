import vue from "@vitejs/plugin-vue";
import { DomElement, DomText, createDom } from "./domFixture.mjs";
import { prepareModuleGraph } from "./esm-test-loader.mjs";

const graph = await prepareModuleGraph({
  modules: {
    content: new URL("../../../extension/src/content/content.ts", import.meta.url),
    netflix: new URL("../../../extension/src/content/netflixAdapter.ts", import.meta.url),
    youtube: new URL("../../../extension/src/content/youtubeAdapter.ts", import.meta.url),
  },
  plugins: [],
  stubs: [
    { specifier: /^wxt\/utils\/inject-script$/, code: "export async function injectScript() {}" },
    ...[
      ["netflix", "Netflix"],
      ["youtube", "YouTube"],
      ["bilibili", "Bilibili"],
    ].map(([site, name]) => ({
      specifier: `./${site}Adapter`,
      code: `export function create${name}Adapter(){return globalThis.adapter}`,
    })),
  ],
});

const RECT = Object.freeze({ left: 0, top: 0, width: 800, height: 450, right: 800, bottom: 450 });
const MENU_RECT = Object.freeze({ left: 0, top: 0, width: 360, height: 260, right: 360, bottom: 260 });
const GUIDANCE = Object.freeze({
  entrySeen: true,
  settingsSeen: true,
  panelSeen: true,
  aiDemandSeen: true,
  aiPromptCount: 0,
});

/** 原生菜单替身：按冻结合同把真实节点挂进播放器面板，dispose 时自己撤掉。 */
function createNativeMenu(dom) {
  const panel = dom.document.createElement("div");
  panel.id = "native-subtitle-panel";
  dom.player.appendChild(panel);
  let controller = null;
  const menu = {
    close() {},
    observe(options) {
      const column = dom.document.createElement("div");
      column.id = "native-subtitle-column";
      column.rect = RECT;
      panel.appendChild(column);
      const model = options.render();
      for (const item of model.items) {
        const node = dom.document.createElement("button");
        node.setAttribute("data-bilayer-item", item.id);
        node.textContent = item.label;
        column.appendChild(node);
      }
      let status = "mounted";
      controller = {
        get status() {
          return status;
        },
        update() {},
        dispose() {
          column.remove();
          status = "unavailable";
        },
      };
      return controller;
    },
  };
  return { menu, panel, column: () => controller };
}

export async function openSurfaces({
  siteId = "netflix",
  href = "https://www.netflix.com/watch/42",
  nativeMenu = true,
  guidance = GUIDANCE,
  sendMessage,
  playback = false,
} = {}) {
  const dom = createDom({ href });
  const { document, window } = dom;
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === "div") {
      const measure = element.getBoundingClientRect.bind(element);
      element.getBoundingClientRect = () => {
        // 浏览器会给实际面板与探针的 Vue 根节点计算自然尺寸。
        const parent = element.parentElement?.className;
        return parent === "stage" || parent === "probe"
          ? { left: 0, top: 0, width: 320, height: 270, right: 320, bottom: 270 }
          : measure();
      };
    }
    return element;
  };
  const player = document.createElement("div");
  player.id = playback && siteId === "youtube" ? "movie_player" : "player";
  player.className = playback && siteId === "netflix" ? "watch-video" : "";
  player.style.position = "relative";
  player.rect = playback ? { ...RECT, width: 0, right: 0 } : RECT;
  const video = playback ? document.createElement("video") : null;
  if (video) {
    Object.assign(video, { currentTime: 1, playbackRate: 1, paused: true, videoWidth: 800, videoHeight: 450, rect: RECT });
    player.appendChild(video);
  }
  const track = { key: "en", label: "English", language: "en", origin: "human", type: "manual", format: "text" };
  const controlsHost = document.createElement("div");
  controlsHost.id = "controls-host";
  controlsHost.rect = RECT;
  player.appendChild(controlsHost);
  document.body.appendChild(player);

  const native = nativeMenu ? createNativeMenu({ document, player }) : null;
  const sends = [];
  const pendingCallbacks = [];
  const reportHandlers = new Set();
  const geometryHandlers = new Set();
  const id = siteId === "youtube" ? new URL(href).searchParams.get("v") : "42";
  const route = { mediaId: `${siteId}:${id}`, contextKey: `${siteId}:${id}` };
  let liveAdapter;
  let captured = { reports: [], geometries: [], settingsClicks: [], replies: [] };
  const adapter = {
    siteId,
    capabilities: "L1",
    ...(native ? { nativeMenu: native.menu } : {}),
    injectBridge: async () => true,
    mediaContext: () => ({
      active: true,
      isPlaybackPage: true,
      siteId,
      mediaId: route.mediaId,
      contextKey: route.contextKey,
      watchId: "42",
      playbackUrl: href,
    }),
    requestTracks() {},
    findVideo: () => video,
    observePageData(handler) {
      reportHandlers.add(handler);
      return () => reportHandlers.delete(handler);
    },
    observeVideos(handler) {
      if (video) handler(video);
      return () => {};
    },
    bindPlayback(target, handlers) {
      return liveAdapter?.bindPlayback(target, handlers) ?? (() => {});
    },
    setNativeSubtitlesHidden(value) { liveAdapter?.setNativeSubtitlesHidden(value); },
    clearPlayerContext() {},
    dispose() { liveAdapter?.dispose(); },
    async loadTrack() {
      return { text: '[{"startMs":0,"endMs":2000,"text":"Replacement"}]', contentType: "application/json" };
    },
    geometry: {
      coordinateSpace: "viewport",
      getMountTarget: () => player,
      getFrame: () => ({
        playerBounds: RECT,
        frame: RECT,
        controlsVisible: true,
        controlsBounds: RECT,
      }),
      observe(handler) {
        geometryHandlers.add(handler);
        return () => geometryHandlers.delete(handler);
      },
    },
    controls: {
      getMount: () => ({ host: controlsHost, before: null }),
      getAnchor: () => null,
      observe() {
        return () => {};
      },
    },
    nativeSelection: {
      read: async () => ({ contextKey: route.contextKey, revision: 0,
        state: playback ? "selected" : "off", trackKey: playback ? track.key : null }),
      observe() {
        return () => {};
      },
      select: async () => ({ ok: true }),
    },
  };

  function respond(message, callback) {
    switch (message?.type) {
      case "BILAYER_GET_CONTENT_SITE_ACCESS":
        return callback({ ok: true, granted: true });
      case "BILAYER_READ_GUIDANCE":
        return callback({ ok: true, guidance: { ...guidance } });
      case "BILAYER_MARK_GUIDANCE":
        return callback({ ok: true, guidance: { ...guidance } });
      case "BILAYER_CLAIM_AI_PROMPT":
        return callback({ ok: true, allowed: false });
      default:
        return callback({ ok: true });
    }
  }

  const runtime = {
    id: "self",
    getURL: (path) => `chrome-extension://self/${path}`,
    lastError: null,
    sendMessage(message, callback) {
      sends.push(message);
      if (callback) pendingCallbacks.push(callback);
      if (sendMessage) return sendMessage(message, callback, runtime);
      return respond(message, callback);
    },
    onMessage: { addListener() {}, removeListener() {} },
  };

  const handles = new Set();
  const intervals = new Map();
  const storageListeners = new Set();
  let nextInterval = 0;

  const context = {
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    DOMException,
    structuredClone,
    Response,
    Request,
    Headers,
    Blob,
    performance,
    atob,
    btoa,
    console,
    queueMicrotask,
    crypto: globalThis.crypto,
    // 固定装置自己的时钟：断言“迟到回调”时不需要真实等待。
    setTimeout: (fn) => {
      const handle = globalThis.setTimeout(fn, 0);
      handles.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      handles.delete(handle);
      globalThis.clearTimeout(handle);
    },
    setInterval: (fn) => {
      nextInterval += 1;
      intervals.set(nextInterval, fn);
      return nextInterval;
    },
    clearInterval: (handle) => {
      intervals.delete(handle);
    },
    requestAnimationFrame: (fn) => {
      const handle = globalThis.setTimeout(fn, 0);
      handles.add(handle);
      return handle;
    },
    cancelAnimationFrame: (handle) => {
      handles.delete(handle);
      globalThis.clearTimeout(handle);
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    FontFace: class {
      load() {
        return Promise.resolve(this);
      }
    },
    getComputedStyle: (node) => ({ color: node?.computedColor ?? "#fff", getPropertyValue: () => "" }),
    document,
    window,
    navigator: { language: "en" },
    // Vue 运行时按 instanceof 判断元素与文本；固定装置必须暴露自己的构造器。
    Node: DomElement,
    Element: DomElement,
    HTMLElement: DomElement,
    SVGElement: DomElement,
    Text: DomText,
    Comment: DomText,
    DocumentFragment: DomElement,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    Event: class {
      constructor(type, init) {
        this.type = type;
        this.bubbles = init?.bubbles ?? false;
      }
    },
    location: { href, origin: new URL(href).origin },
    browser: { runtime, i18n: { getUILanguage: () => "en" }, storage: storageApi(storageListeners) },
    chrome: null,
  };
  context.chrome = context.browser;
  context.adapter = adapter;
  context.globalThis = context;

  const { modules } = graph.run(context);
  if (playback) {
    window.Element = DomElement;
    window.postMessage = () => {};
    window.requestAnimationFrame = context.requestAnimationFrame;
    window.cancelAnimationFrame = context.cancelAnimationFrame;
    window.getComputedStyle = (node) => node.style;
    const createAdapter = siteId === "youtube" ? modules.youtube.createYouTubeAdapter : modules.netflix.createNetflixAdapter;
    liveAdapter = createAdapter({ pageWindow: window, pageDocument: document, runtime: { runtime } });
    const geometry = liveAdapter.geometry;
    adapter.geometry = { ...geometry, observe(handler) {
      geometryHandlers.add(handler);
      const stop = geometry.observe(handler);
      return () => { geometryHandlers.delete(handler); stop(); };
    } };
  }
  const controller = modules.content.startContent();
  await settle();
  if (playback) {
    for (const report of reportHandlers) report({ ...route, tracks: [track], playerApi: true, tracksComplete: true });
    await settle();
  }

  return {
    dom,
    document,
    window,
    adapter,
    player,
    video,
    runtime,
    sends,
    controller,
    byId: (id) => document.getElementById(id),
    /** 点 glyph 打开真实精简面板。 */
    openMenu() {
      const glyph = document.getElementById("bilayer-player-settings-button");
      glyph?.dispatchEvent("click");
      // The DOM fixture has no layout engine. Supply stage and probe measurements before Vue's next tick.
      const shadow = document.getElementById("bilayer-player-quick-menu-portal")?.shadowRoot;
      for (const selector of [".stage", ".probe"]) {
        const root = shadow?.querySelector(selector)?.firstElementChild;
        if (root) root.rect = MENU_RECT;
      }
      return glyph;
    },
    /** 面板头部的“详细设置”图标：真实 Panel 的 openSettings('subtitles')。 */
    clickPanelSettings() {
      const portal = document.getElementById("bilayer-player-quick-menu-portal");
      const header = portal?.shadowRoot?.querySelector(".bl2-video-panel-header");
      const button = header?.querySelector('[data-fid="settings"]') ?? header?.querySelectorAll("button").at(-1) ?? null;
      button?.dispatchEvent("click");
      return button;
    },
    /** 真实的 storage 变更：content 的既有订阅据此发起消息往返。 */
    storageChange(changes) {
      const payload = Object.fromEntries(
        Object.entries(changes).map(([key, value]) => [key, { newValue: value }]),
      );
      for (const listener of [...storageListeners]) listener(payload, "local");
    },
    /** 推进一次 content 的周期评估（路由同步与引导评估）。 */
    tick() {
      for (const fn of [...intervals.values()]) fn();
    },
    /**
     * 卸载前抓取页面这一侧已经拿到的回调与控件：adapter 的轨道报告、几何信号，
     * 以及真实面板“详细设置”按钮上的监听器。卸载会退订，这些引用仍指向同一次播放会话。
     */
    captureLate() {
      const portal = document.getElementById("bilayer-player-quick-menu-portal");
      const header = portal?.shadowRoot?.querySelector(".bl2-video-panel-header") ?? null;
      const settingsButton = header?.querySelector('[data-fid="settings"]') ?? header?.querySelectorAll("button").at(-1) ?? null;
      captured = {
        reports: [...reportHandlers],
        geometries: [...geometryHandlers],
        // 面板按钮上的监听器在卸载后仍握在手里；直接调用它们，才算真的投递了迟到动作。
        settingsClicks: [...(settingsButton?.listeners.get("click") ?? [])],
        // 卸载时仍在飞的往返：后台的回包在这之后才到，走的是同一条结算。
        replies: [...pendingCallbacks],
      };
      return captured;
    },
    /** 卸载后投递这些迟到动作，返回真正执行过的条数：为 0 说明断言只是空跑。 */
    deliverLate() {
      route.mediaId = "netflix:99";
      route.contextKey = "netflix:99";
      let ran = 0;
      for (const handler of captured.reports) {
        handler({ tracks: [], playerApi: true, tracksComplete: true, contextKey: "netflix:99", mediaId: "netflix:99" });
        ran += 1;
      }
      for (const handler of captured.geometries) {
        handler();
        ran += 1;
      }
      for (const listener of captured.settingsClicks) {
        listener({ type: "click", preventDefault() {}, stopPropagation() {} });
        ran += 1;
      }
      for (const reply of captured.replies) {
        reply({ ok: true, guidance: { ...guidance } });
        ran += 1;
      }
      return ran;
    },
    /** 卸载是否真的退订：这些集合空掉才说明生产代码解除了订阅。 */
    subscriptionCounts() {
      return { reports: reportHandlers.size, geometries: geometryHandlers.size };
    },
    /** 已经交给 transport、但还没回包的往返回调；卸载后投递它，验证迟到结算不重挂 UI。 */
    pendingCallbacks,
    settle,
    dispose() {
      controller.dispose();
      for (const handle of handles) globalThis.clearTimeout(handle);
      handles.clear();
      intervals.clear();
    },
  };
}

function storageApi(listeners) {
  return {
    local: {
      get(_keys, callback) {
        callback({});
      },
      set(_items, callback) {
        callback?.();
      },
    },
    onChanged: {
      addListener(listener) {
        listeners.add(listener);
      },
      removeListener(listener) {
        listeners.delete(listener);
      },
    },
  };
}

/** 让 Vue 挂载、字体加载与消息往返结算；固定装置用真实宏任务，不伪造时序。 */
async function settle(rounds = 12) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  }
}
