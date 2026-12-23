import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const subtitleBody = readFileSync(new URL("../../cases/bilibili/subtitle-body.json", import.meta.url), "utf8");
// WXT 的 injectScript 需要真实扩展 runtime/WAR；用构建期替身记录注入（等价于浏览器 append script 的契约）。
const adapterGraph = await prepareModuleGraph({
  modules: {
    registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
    adapter: new URL("../../extension/src/content/bilibiliAdapter.ts", import.meta.url),
    store: new URL("../../extension/src/content/subtitleStore.ts", import.meta.url),
    rendering: new URL("../../extension/src/content/playbackRendering.ts", import.meta.url)
  },
  stubs: [{
    specifier: /^wxt\/utils\/inject-script$/,
    code: [
      "export async function injectScript(path, options) {",
      "  globalThis.__injectScriptCalls.push({ path, options });",
      "  if (globalThis.__injectScriptFailures > 0) {",
      "    globalThis.__injectScriptFailures -= 1;",
      "    throw new Error(\"transient injection failure\");",
      "  }",
      "  return { script: {} };",
      "}",
      ""
    ].join("\n")
  }]
});

// ---- 合成 DOM：只实现 adapter 实际使用的选择器子集与控制栏/菜单结构 ----

function parseSelector(selector) {
  const [tagPart, ...classParts] = selector.split(".");
  return { tag: tagPart || "", classes: classParts.filter(Boolean) };
}

function createElement(tagName, options = {}) {
  const classes = options.classes ?? [];
  const attributes = options.attributes ?? {};
  const listeners = new Map();
  const classSet = new Set(classes);
  const attributeMap = new Map(Object.entries(attributes));
  const element = {
    tagName: tagName.toUpperCase(),
    textContent: "",
    children: [],
    parentElement: null,
    isConnected: true,
    clientLeft: 0,
    clientTop: 0,
    scrollLeft: 0,
    scrollTop: 0,
    rect: options.rect ?? null,
    classList: {
      contains: (name) => classSet.has(name),
      add: (name) => { classSet.add(name); },
      remove: (name) => { classSet.delete(name); }
    },
    getAttribute: (name) => attributeMap.get(name) ?? null,
    setAttribute: (name, value) => { attributeMap.set(name, String(value)); },
    removeAttribute: (name) => { attributeMap.delete(name); },
    getBoundingClientRect: () => element.rect ?? { left: 0, top: 0, width: 0, height: 0 },
    append(...nodes) {
      for (const child of nodes) {
        child.parentElement = element;
        element.children.push(child);
      }
    },
    remove() {
      const parent = element.parentElement;
      if (!parent) return;
      parent.children = parent.children.filter((child) => child !== element);
      element.parentElement = null;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    },
    dispatchEvent(event) {
      for (const listener of listeners.get(event?.type) ?? []) listener.call(element, event);
      return true;
    },
    click() {
      element.dispatchEvent({ type: "click" });
    },
    contains(candidate) {
      if (candidate === element) return true;
      return element.children.some((child) => child.contains?.(candidate));
    },
    closest(selector) {
      let node = element;
      while (node) {
        if (matches(node, parseSelector(selector))) return node;
        node = node.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const parsed = parseSelector(selector);
      return descendants(element).filter((node) => matches(node, parsed));
    },
    querySelector(selector) {
      const parsed = parseSelector(selector);
      return descendants(element).find((node) => matches(node, parsed)) ?? null;
    },
    /** N012 的 DOM 不变断言：属性、class 与子树顺序的确定性序列化。 */
    markup() {
      const attributes = [...attributeMap].map(([name, value]) => ` ${name}="${value}"`).join("");
      const className = classSet.size ? ` class="${[...classSet].join(" ")}"` : "";
      return `<${element.tagName.toLowerCase()}${attributes}${className}>${element.innerHTML}</${element.tagName.toLowerCase()}>`;
    },
    get innerHTML() {
      return `${element.textContent}${element.children.map((child) => child.markup()).join("")}`;
    }
  };
  return element;
}

function descendants(node) {
  const out = [];
  for (const child of node.children) {
    out.push(child, ...descendants(child));
  }
  return out;
}

function matches(node, selector) {
  if (selector.tag && node.tagName?.toLowerCase() !== selector.tag) return false;
  return selector.classes.every((name) => node.classList.contains(name));
}

/** 播放器 + 控制栏 + 字幕菜单的标准合成页面。 */
function createPageDom() {
  const documentElement = createElement("html", { attributes: { lang: "zh-CN" } });
  const playerRoot = createElement("div", {
    classes: ["bpx-player-container"],
    rect: { left: 10, top: 20, width: 1000, height: 800 }
  });
  const videoWrap = createElement("div", {
    classes: ["bpx-player-video-wrap"],
    rect: { left: 110, top: 220, width: 800, height: 600 }
  });
  const video = createElement("video", { rect: { left: 110, top: 220, width: 800, height: 600 } });
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  const controlWrap = createElement("div", {
    classes: ["bpx-player-control-wrap"],
    rect: { left: 10, top: 700, width: 1000, height: 100 }
  });
  const controlRight = createElement("div", { classes: ["bpx-player-control-bottom-right"] });
  const settingsButton = createElement("div", { classes: ["bpx-player-ctrl-setting"] });
  const subtitleButton = createElement("div", { classes: ["bpx-player-ctrl-subtitle"] });
  const menu = createElement("div", { classes: ["bpx-player-ctrl-subtitle-menu"] });
  const majorGroup = createElement("div", { classes: ["bili-subtitle-x-subtitle-panel-major-group"] });
  const minorGroup = createElement("div", { classes: ["bili-subtitle-x-subtitle-panel-minor-group"] });
  const closeSwitch = createElement("div", {
    classes: ["bpx-player-ctrl-subtitle-close-switch", "bpx-state-active"]
  });
  const zhItem = createElement("div", {
    classes: ["bpx-player-ctrl-subtitle-language-item"],
    attributes: { "data-lan": "zh-CN" }
  });
  const aiItem = createElement("div", {
    classes: ["bpx-player-ctrl-subtitle-language-item"],
    attributes: { "data-lan": "ai-zh" }
  });
  const enItem = createElement("div", {
    classes: ["bpx-player-ctrl-subtitle-language-item"],
    attributes: { "data-lan": "en" }
  });

  videoWrap.append(video);
  controlRight.append(settingsButton, subtitleButton);
  controlWrap.append(controlRight);
  // 副轨道组里也有一个"语言项"，第一字幕绝不能被它影响。
  const minorItem = createElement("div", {
    classes: ["bpx-player-ctrl-subtitle-language-item", "bpx-state-active"],
    attributes: { "data-lan": "ai-zh" }
  });
  minorGroup.append(minorItem);
  majorGroup.append(closeSwitch, zhItem, aiItem, enItem);
  menu.append(majorGroup, minorGroup);
  playerRoot.append(videoWrap, controlWrap, menu);
  documentElement.append(playerRoot);

  // 宿主菜单点击行为：点语言项把 active 类从关闭开关与其它项移到该项。
  const items = [zhItem, aiItem, enItem];
  for (const item of items) {
    item.addEventListener("click", () => {
      closeSwitch.classList.remove("bpx-state-active");
      for (const other of items) other.classList.remove("bpx-state-active");
      item.classList.add("bpx-state-active");
    });
  }

  return {
    documentElement, playerRoot, videoWrap, video, controlWrap, controlRight,
    settingsButton, subtitleButton, menu, majorGroup, minorGroup, minorItem, closeSwitch, items
  };
}

function createHarness(startUrl = "https://www.bilibili.com/video/BV1TEST00001?p=1", body = subtitleBody) {
  let now = 1000;
  const callbacks = [];
  const requests = [];
  const reports = [];
  const windowListeners = new Map();
  const documentListeners = new Map();
  const resizeObservers = [];
  const mutationObservers = [];
  const animationFrames = new Map();
  let nextAnimationFrame = 1;
  const dom = createPageDom();
  const pageWindow = {
    location: new URL(startUrl),
    top: null,
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type) ?? [];
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    },
    requestAnimationFrame(callback) {
      const id = nextAnimationFrame++;
      animationFrames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      animationFrames.delete(id);
    },
    postMessage() {},
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.targets = new Set();
        resizeObservers.push(this);
      }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
      trigger() { this.callback([...this.targets].map((target) => ({ target })), this); }
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.targets = [];
        mutationObservers.push(this);
      }
      observe(target, options) { this.targets.push({ target, options }); }
      disconnect() { this.targets = []; }
      trigger() { this.callback([], this); }
    }
  };
  pageWindow.top = pageWindow;
  const pageDocument = {
    documentElement: dom.documentElement,
    head: {},
    body: {},
    createElement: (tagName) => createElement(tagName),
    querySelector(selector) {
      const parsed = parseSelector(selector);
      return descendants(dom.documentElement).find((node) => matches(node, parsed)) ?? null;
    },
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = documentListeners.get(type) ?? [];
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    }
  };
  const runtime = {
    runtime: {
      id: "extension-id",
      lastError: null,
      sendMessage(message, callback) {
        if (this !== runtime.runtime) return;
        requests.push(message);
        if (message.type === "BILAYER_FETCH_BILIBILI_SUBTITLE") {
          callback({ ok: true, text: body, contentType: "application/json", status: 200 });
          return;
        }
        callbacks.push(callback);
      },
      onMessage: { addListener() {}, removeListener() {} }
    }
  };
  const browserDate = class extends Date {
    static now() { return now; }
  };
  const { modules } = adapterGraph.run({
    Date: browserDate,
    document: pageDocument,
    window: pageWindow,
    __injectScriptCalls: [],
    __injectScriptFailures: 0
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow, pageDocument
  });
  adapter.observePageData((report) => reports.push(report));
  // content 的 boot 在桥安装后立即请求一次轨道；harness 保持同一顺序。
  adapter.requestTracks();

  return {
    adapter, callbacks, requests, reports, pageWindow, pageDocument, dom, modules,
    resizeObservers, mutationObservers,
    flushAnimationFrames() {
      const pending = [...animationFrames.values()];
      animationFrames.clear();
      for (const callback of pending) callback(0);
    },
    triggerResizeObservers() { for (const observer of resizeObservers) observer.trigger(); },
    triggerMutationObservers() { for (const observer of mutationObservers) observer.trigger(); },
    emitWindow(type, event = { type }) {
      for (const listener of windowListeners.get(type) ?? []) listener(event);
    },
    emitDocument(type, event = { type }) {
      for (const listener of documentListeners.get(type) ?? []) listener(event);
    },
    /** 模拟主世界桥发出的原生播放器响应观察通知。 */
    emitObserved(cid, observationId, videoId = "BV1TEST00001") {
      for (const listener of windowListeners.get("message") ?? []) {
        listener({
          source: pageWindow,
          origin: pageWindow.location.origin,
          data: {
            source: "bilayer-bridge",
            type: "bilibili-player-v2-observed",
            videoId,
            cid,
            observationId
          }
        });
      }
    },
    /** 模拟主世界桥发出的原生事件绑定状态。 */
    emitNativeEventState({ bound, unavailable }) {
      for (const listener of windowListeners.get("message") ?? []) {
        listener({
          source: pageWindow,
          origin: pageWindow.location.origin,
          data: { source: "bilayer-bridge", type: "bilibili-native-subtitle-event-state", bound, unavailable }
        });
      }
    },
    /** 模拟主世界桥发出的原生字幕变化通知。 */
    emitNativeChange(observationId, contextKey = "bilibili:BV1TEST00001:p:1") {
      for (const listener of windowListeners.get("message") ?? []) {
        listener({
          source: pageWindow,
          origin: pageWindow.location.origin,
          data: {
            source: "bilayer-bridge",
            type: "bilibili-native-subtitle-change",
            contextKey,
            observationId
          }
        });
      }
    },
    advance(ms) { now += ms; }
  };
}

const contextResponse = (overrides = {}) => ({
  ok: true,
  contextKey: "bilibili:BV1TEST00001:p:1",
  mediaId: "bilibili:BV1TEST00001:99887766",
  watchId: "BV1TEST00001",
  cid: 99887766,
  availability: "available",
  tracksUnread: false,
  readDiagnostic: { stage: "tracks", reason: "available", httpStatus: 200 },
  tracks: [
    { key: "bilibili:101:zh-CN:0-0", label: "中文（中国）", language: "zh-CN", type: "native" },
    { key: "bilibili:102:ai-zh:1-1", label: "中文（自动）", language: "zh-CN", type: "native" },
    { key: "bilibili:103:en:0-0", label: "English", language: "en", type: "native" }
  ],
  ...overrides
});

/** 标准 player/control 元素的 computed style：positioned root + 可见控制栏。 */
function stubPlayerStyles(harness, overrides = {}) {
  harness.pageWindow.getComputedStyle = (element) => element === harness.dom.video
    ? {
        objectFit: "contain", objectPosition: "50% 50%",
        display: "block", visibility: "visible", opacity: "1", ...overrides.video
      }
    : {
        position: "relative", transform: "none", filter: "none", perspective: "none",
        backdropFilter: "none", contain: "none", willChange: "auto", contentVisibility: "visible",
        display: "block", visibility: "visible", opacity: "1", ...overrides.player
      };
}

test("Bilibili L1 projection carries origin/format and never leaks URLs or track ids", () => {
  const harness = createHarness("https://www.bilibili.com/video/BV1TEST00001?p=1");
  assert.deepEqual(JSON.parse(JSON.stringify(harness.requests.at(-1))), {
    type: "BILAYER_GET_BILIBILI_CONTEXT",
    contextKey: "bilibili:BV1TEST00001:p:1"
  });
  harness.callbacks.at(-1)(contextResponse({
    readDiagnostic: { stage: "tracks", reason: "available", httpStatus: 200, subtitle_url: "https://secret.example/x" },
    tracks: [
      { key: "bilibili:101:zh-CN:0-0", label: "中文", language: "zh-CN", type: "native", url: "https://evil.example" },
      { key: "bilibili:102:ai-zh:1-1", label: "中文（自动）", language: "zh-CN", type: "native" },
      { key: "not-a-track-key", label: "伪造", language: "en", type: "native" }
    ]
  }));

  const report = harness.reports.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(report.tracks)), [
    { key: "bilibili:101:zh-CN:0-0", label: "中文", language: "zh-CN", type: "native", origin: "human", format: "text" },
    { key: "bilibili:102:ai-zh:1-1", label: "中文（自动）", language: "zh-CN", type: "native", origin: "asr", format: "text" }
  ], "ai- prefixed lan is asr, everything else is human; a malformed key is dropped");
  assert.deepEqual(JSON.parse(JSON.stringify(report.readDiagnostic)), {
    stage: "tracks", reason: "available", httpStatus: 200
  });
  assert.equal(JSON.stringify(report).includes("secret.example"), false);
  assert.equal(JSON.stringify(report).includes("evil.example"), false);
  harness.adapter.dispose();
});

test("subtitle body reads preserve the runtime receiver required by Safari", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  try {
    const response = await Promise.race([
      harness.adapter.loadTrack(harness.reports.at(-1).tracks[0]),
      new Promise((resolve) => setImmediate(() => resolve(null)))
    ]);
    assert.equal(response?.text, subtitleBody);
  } finally {
    harness.adapter.dispose();
  }
});

test("manual Bilibili captions render by time while equal starts retain reply order", async () => {
  const text = JSON.stringify({ body: [
    { from: 2, to: 3, content: "Later" },
    { from: 0, to: 1, content: "Long" },
    { from: 0, to: 0.5, content: "Short" },
  ] });
  const { adapter, callbacks, reports, modules } = createHarness(undefined, text);
  try {
    callbacks.at(-1)(contextResponse());
    const firstTrack = reports.at(-1).tracks[0];
    const first = await modules.store.createSubtitleStore(adapter).load(firstTrack);
    for (const [timeMs, expected] of [[500, ["Long", "Short"]], [501, ["Long"]], [1500, []], [2000, ["Later"]]]) {
      let drawn;
      modules.rendering.renderPlayback({
        settings: { aiJapaneseRuby: false, aiContextCount: 0 },
        session: { subtitlesVisible: true, firstSubtitleOnTop: true },
        resolved: { firstTrack, second: { source: { kind: "none" } }, targetLanguage: "en" },
        timelines: { first, second: [], source: [], placeholder: [] },
        active: true, epoch: 1, timeMs,
        annotation: { update() {}, decorate: (rows) => rows },
        overlay: { render: ({ primaryCues }) => { drawn = Array.from(primaryCues, ({ text }) => text); } },
      });
      assert.deepEqual(drawn, expected, String(timeMs));
    }
  } finally {
    adapter.dispose();
  }
});

test("Bilibili unread keeps the verified media scope and still exposes a finite reason", () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  assert.equal(harness.adapter.mediaContext().mediaId, "bilibili:BV1TEST00001:99887766");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "request_failed", response: "private" } });
  const unread = harness.reports.at(-1);
  assert.equal(unread.tracksUnread, true);
  assert.deepEqual(JSON.parse(JSON.stringify(unread.tracks)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(unread.readDiagnostic)), {
    stage: "player", reason: "request_failed"
  });
  assert.equal(unread.mediaId, "bilibili:BV1TEST00001:99887766");
  assert.equal(harness.adapter.mediaContext().mediaId, "bilibili:BV1TEST00001:99887766");
  harness.adapter.dispose();
});

test("unread reasons stay specific: bridge, native observation and identity failures are distinguishable", () => {
  const harness = createHarness();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "bridge_unavailable" } });
  assert.equal(harness.reports.at(-1).readDiagnostic.reason, "bridge_unavailable",
    "an installable-but-missing bridge is its own reason, not request_failed");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "native_unobserved" } });
  assert.equal(harness.reports.at(-1).readDiagnostic.reason, "native_unobserved",
    "the native response arrived before the bridge or was never repeated");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "player_unreadable",
    readDiagnostic: { stage: "player", reason: "identity_mismatch", httpStatus: 200 } });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.reports.at(-1).readDiagnostic)), {
    stage: "player", reason: "identity_mismatch", noticeKey: "bilibiliUnreadIdentityMismatch", httpStatus: 200
  });

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, readDiagnostic: { stage: "player", reason: "unknown_reason" } });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.reports.at(-1).readDiagnostic)), {
    stage: "background", reason: "request_failed"
  }, "an unknown reason is never echoed; the failure itself is still reported as unread");
  assert.equal(harness.reports.at(-1).tracksUnread, true);
  harness.adapter.dispose();
});

test("read diagnostics carry the locale key for each specific reason", () => {
  const harness = createHarness();
  const diag = (reason) => JSON.parse(JSON.stringify(
    harness.reports.at(-1)?.readDiagnostic ?? null));

  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "bridge_unavailable" } });
  assert.deepEqual(diag(), {
    stage: "player", reason: "bridge_unavailable", noticeKey: "bilibiliUnreadBridgeUnavailable"
  }, "the content layer gets a concrete key instead of mapping reasons again");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "native_unobserved" } });
  assert.equal(diag().noticeKey, "bilibiliUnreadNativeUnobserved");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "player_unreadable",
    readDiagnostic: { stage: "player", reason: "identity_mismatch", httpStatus: 200 } });
  assert.equal(diag().noticeKey, "bilibiliUnreadIdentityMismatch");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "tracks", reason: "login_required", httpStatus: 200 } });
  assert.equal(diag().noticeKey, "bilibiliUnreadLoginRequired");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "tracks", reason: "list_unreadable", httpStatus: 200 } });
  assert.equal(Object.hasOwn(diag(), "noticeKey"), false,
    "a reason without a dedicated message gets no key, never a generic fallback");
  harness.adapter.dispose();
});

test("nativeSelection reads the real DOM selection, distinguishes off from unknown, and confirms a click write-back", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());

  assert.deepEqual(JSON.parse(JSON.stringify(await harness.adapter.nativeSelection.read())), {
    contextKey: "bilibili:BV1TEST00001:p:1",
    revision: 0,
    state: "off",
    trackKey: null,
    audioLanguage: null,
    recommendedTrackKey: "bilibili:101:zh-CN:0-0",
    siteLanguage: "zh-CN"
  }, "the close switch is active, so this is Off (not unknown), and R8 recommends the asr language's human track");

  const abort = new AbortController();
  const selected = harness.adapter.nativeSelection.select("bilibili:103:en:0-0", { signal: abort.signal });
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(await selected)), { ok: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await harness.adapter.nativeSelection.read())), {
    contextKey: "bilibili:BV1TEST00001:p:1",
    revision: 0,
    state: "selected",
    trackKey: "bilibili:103:en:0-0",
    audioLanguage: null,
    recommendedTrackKey: "bilibili:101:zh-CN:0-0",
    siteLanguage: "zh-CN"
  }, "the actual selection and the R8 recommendation stay independent facts");
  harness.adapter.dispose();
});

test("taking over Bilibili never rewrites the native subtitle button or menu DOM", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  const before = harness.dom.menu.innerHTML;
  const buttonBefore = harness.dom.subtitleButton.innerHTML;
  await harness.adapter.nativeSelection.read();
  harness.adapter.setNativeSubtitlesHidden(true);
  await harness.adapter.nativeSelection.read();
  assert.equal(harness.dom.menu.innerHTML, before, "接管读取不得增删、重排或改写字幕菜单节点");
  assert.equal(harness.dom.subtitleButton.innerHTML, buttonBefore, "原生字幕按钮保持宿主节点");
  assert.equal(harness.dom.menu.querySelectorAll(".bpx-player-ctrl-subtitle-language-item").length, 4);
  harness.adapter.dispose();
});

test("an external pick during a pending write-back makes the extension operation superseded", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  // 宿主点击不移动 active 类：写回会一直等到外部介入。
  const stalled = harness.dom.items[0];
  stalled.dispatchEvent = (event) => {
    if (event?.type !== "click") return true;
    // 用户在同一次交互里另选了 en：宿主把 active 移到 en。
    harness.dom.items[2].click();
    return true;
  };
  const events = [];
  harness.adapter.nativeSelection.observe((event) => events.push(event));
  const abort = new AbortController();
  const result = await harness.adapter.nativeSelection.select("bilibili:101:zh-CN:0-0", { signal: abort.signal });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: false, reason: "superseded" },
    "a later user pick wins; the extension never reports its own stale target as success");
  assert.equal(events.at(-1).cause, "external");
  assert.equal(events.at(-1).snapshot.trackKey, "bilibili:103:en:0-0");
  harness.adapter.dispose();
});

test("the first subtitle reads the major group only, never the dual-subtitle minor group", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  // 副组自身带 active 项（双字幕开启时的真实形态）：第一字幕必须仍读成 Off。
  assert.equal(harness.dom.minorItem.classList.contains("bpx-state-active"), true);
  const snapshot = await harness.adapter.nativeSelection.read();
  assert.equal(snapshot.state, "off",
    "the minor group is a phase-five concern and cannot define the first subtitle");

  // 主组选中 en 后，副组仍是 ai-zh：第一字幕只认 en。
  harness.dom.items[2].click();
  assert.equal((await harness.adapter.nativeSelection.read()).trackKey, "bilibili:103:en:0-0");
  harness.adapter.dispose();
});

test("nativeSelection returns unknown without a menu and rejects unknown, non-text and aborted tracks", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  harness.dom.menu.remove();

  assert.equal((await harness.adapter.nativeSelection.read()).state, "unknown",
    "a missing menu is unknown, never a fabricated Off");
  const abort = new AbortController();
  assert.deepEqual(JSON.parse(JSON.stringify(
    await harness.adapter.nativeSelection.select("bilibili:999:xx:0-0", { signal: abort.signal }))),
  { ok: false, reason: "track_unavailable" });
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(JSON.parse(JSON.stringify(
    await harness.adapter.nativeSelection.select("bilibili:103:en:0-0", { signal: aborted.signal }))),
  { ok: false, reason: "aborted" });
  harness.adapter.dispose();
});

test("nativeSelection reports confirmation_failed when the host never moves its active class", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  // 宿主拒绝该点选（例如账号/轨道限制）：不移动 active 类，必须如实失败而不是假装成功。
  harness.dom.items[2].dispatchEvent = () => true;
  const abort = new AbortController();
  const result = await harness.adapter.nativeSelection.select("bilibili:103:en:0-0", { signal: abort.signal });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: false, reason: "confirmation_failed" });
  harness.adapter.dispose();
});

test("nativeSelection publishes one event per native change and marks extension-caused changes", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  const events = [];
  const dispose = harness.adapter.nativeSelection.observe((event) => events.push(event));
  assert.equal(events[0].snapshot.state, "off", "initial subscription delivers the current known snapshot");

  harness.dom.items[2].click();
  harness.emitNativeChange(1);
  await Promise.resolve();
  await Promise.resolve();
  const external = events.at(-1);
  assert.equal(external.cause, "external");
  assert.equal(external.snapshot.state, "selected");
  assert.equal(external.snapshot.trackKey, "bilibili:103:en:0-0");
  assert.equal(external.snapshot.revision, 1);

  const before = events.length;
  harness.emitNativeChange(1);
  await Promise.resolve();
  assert.equal(events.length, before, "a repeated observation id is ignored");

  harness.emitNativeChange(2);
  await Promise.resolve();
  assert.equal(events.length, before, "identical DOM state publishes nothing");

  // 扩展自己的写回：目标命中时才标 extension。
  const abort = new AbortController();
  const written = await harness.adapter.nativeSelection.select("bilibili:101:zh-CN:0-0", { signal: abort.signal });
  assert.deepEqual(JSON.parse(JSON.stringify(written)), { ok: true });
  assert.equal(events.at(-1).cause, "extension", "the select target is recognised as our own write");
  assert.equal(events.at(-1).snapshot.trackKey, "bilibili:101:zh-CN:0-0");

  // 写回之后用户立刻在宿主里另选：这不是扩展的动作，即使紧接在同一毫秒也必须 external。
  harness.dom.items[2].click();
  harness.emitNativeChange(4);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(events.at(-1).cause, "external",
    "ownership is decided by the operation target, never by a time window");
  dispose();
  harness.adapter.dispose();
});

test("R8 recommendation takes the asr language first, then the single human track, then the first human track", async () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  const readRecommendation = async () => (await harness.adapter.nativeSelection.read()).recommendedTrackKey;

  // 唯一的 asr 轨是 ai-zh：语言族是 zh，因此族内的 human 轨（zh-CN）优先于族内的 asr 本身。
  assert.equal(await readRecommendation(), "bilibili:101:zh-CN:0-0",
    "the asr language anchors the family and a human track inside it wins");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)(contextResponse({
    tracks: [{ key: "bilibili:201:ja:0-0", label: "日本語", language: "ja", type: "native" }]
  }));
  assert.equal(await readRecommendation(), "bilibili:201:ja:0-0", "a single human track defines the language");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)(contextResponse({
    tracks: [
      { key: "bilibili:301:fr:0-0", label: "Français", language: "fr", type: "native" },
      { key: "bilibili:302:fr:1-1", label: "Français (auto)", language: "fr", type: "native" },
      { key: "bilibili:303:de:0-0", label: "Deutsch", language: "de", type: "native" }
    ]
  }));
  assert.equal(await readRecommendation(), "bilibili:301:fr:0-0",
    "without asr the first human track supplies the language");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)(contextResponse({
    tracks: [
      { key: "bilibili:401:ai-en:1-1", label: "English (auto)", language: "en", type: "native" },
      { key: "bilibili:402:en:0-0", label: "English", language: "en", type: "native" }
    ]
  }));
  assert.equal(await readRecommendation(), "bilibili:402:en:0-0",
    "host list order within a language never overrides human over asr");

  harness.advance(12001);
  harness.adapter.requestTracks();
  harness.callbacks.at(-1)(contextResponse({ tracks: [] }));
  assert.equal(await readRecommendation(), null, "no readable track means no recommendation, not a guessed one");
  harness.adapter.dispose();
});

test("forced refresh bypasses throttle, queues behind an in-flight request, and republishes a snapshot", () => {
  const harness = createHarness("https://www.bilibili.com/video/BV1TEST00001?p=1");
  const snapshot = contextResponse();

  assert.equal(harness.adapter.requestTracks(), true);
  assert.equal(harness.adapter.requestTracks({ force: true }), true,
    "force requests queue without racing an in-flight context read");
  assert.equal(harness.requests.length, 1);
  harness.callbacks.at(-1)(snapshot);
  assert.equal(harness.requests.length, 2,
    "the queued force read starts after the original callback settles");
  harness.callbacks.at(-1)(snapshot);
  assert.equal(harness.reports.length, 2,
    "an unchanged fingerprint is replayed to restore cleared public state");

  assert.equal(harness.adapter.requestTracks(), false, "ordinary polling remains throttled");
  assert.equal(harness.adapter.requestTracks({ force: true }), true,
    "explicit reload bypasses the retry throttle");
  harness.callbacks.at(-1)(snapshot);
  assert.equal(harness.reports.length, 3, "a forced refresh publishes the same snapshot again");
  harness.adapter.dispose();
});

/**
 * 裸 adapter：只提供桥注入与请求闸门需要的浏览器面，不构造合成播放器 DOM。
 * injectScript 仍走构建期替身，注入次数与失败次数由 context 上的计数器观察。
 */
function createBareAdapter({
  runtime, pageWindow, pageDocument, injectFailures = 0, now = () => 1000
} = {}) {
  const windowRef = pageWindow ?? {
    location: new URL("https://www.bilibili.com/video/BV1TEST00001?p=1"),
    addEventListener() {}, removeEventListener() {}, postMessage() {}
  };
  windowRef.top = windowRef;
  const documentRef = pageDocument ?? {
    documentElement: createElement("html"), head: {}, querySelector: () => null,
    addEventListener() {}, removeEventListener() {}
  };
  const browserDate = class extends Date {
    static now() { return now(); }
  };
  const { modules, context } = adapterGraph.run({
    Date: browserDate,
    document: documentRef,
    window: windowRef,
    __injectScriptCalls: [],
    __injectScriptFailures: injectFailures
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow: windowRef, pageDocument: documentRef
  });
  const reports = [];
  adapter.observePageData((report) => reports.push(report));
  return { adapter, context, reports, pageWindow: windowRef, pageDocument: documentRef };
}

test("synchronous extension messaging failure releases the request gate and can retry", () => {
  // 0.8.1 bilibili-adapter.test.mjs:327
  let now = 1000;
  let calls = 0;
  const runtime = { runtime: { id: "extension-id", lastError: null,
    sendMessage() { calls++; throw new Error("context invalidated"); },
    onMessage: { addListener() {}, removeListener() {} } } };
  const { adapter, reports } = createBareAdapter({ runtime, now: () => now });

  assert.equal(adapter.requestTracks(), true);
  assert.equal(reports[0].tracksUnread, true);
  assert.deepEqual(JSON.parse(JSON.stringify(reports[0].readDiagnostic)), {
    stage: "background", reason: "request_failed"
  });
  assert.equal(adapter.requestTracks(), false, "the bounded retry interval still applies after a failure");
  assert.equal(calls, 1);

  now += 12001;
  assert.equal(adapter.requestTracks(), true, "a synchronous throw must not leave the request gate closed");
  assert.equal(calls, 2);
  adapter.dispose();
});

test("early page bridge injection appends once when document root appears before script load", async () => {
  // 0.8.1 bilibili-adapter.test.mjs:377
  let observerCallback;
  class FakeMutationObserver {
    constructor(callback) { observerCallback = callback; }
    observe() {}
    disconnect() {}
  }
  const pageWindow = {
    location: new URL("https://www.bilibili.com/video/BV1TEST00001?p=1"),
    addEventListener() {}, removeEventListener() {}, postMessage() {},
    MutationObserver: FakeMutationObserver
  };
  const pageDocument = {
    documentElement: null, head: null, querySelector: () => null,
    addEventListener() {}, removeEventListener() {}
  };
  const runtime = { runtime: { id: "extension-id", lastError: null,
    onMessage: { addListener() {}, removeListener() {} } } };
  const { adapter, context } = createBareAdapter({ runtime, pageWindow, pageDocument });

  const ready = adapter.injectBridge();
  assert.equal(context.__injectScriptCalls.length, 0, "nothing is appended before the document root exists");
  pageDocument.documentElement = createElement("html");
  observerCallback();
  observerCallback();
  assert.equal(context.__injectScriptCalls.length, 1,
    "an observer callback during script loading cannot append a duplicate bridge");
  assert.equal(await ready, true);
  adapter.dispose();
});

test("synchronous bridge URL failure clears the injection gate so a later attempt can recover", async () => {
  // 0.8.1 bilibili-adapter.test.mjs:422
  const pageWindow = {
    location: new URL("https://www.bilibili.com/video/BV1TEST00001?p=1"),
    addEventListener() {}, removeEventListener() {}, postMessage() {}
  };
  const pageDocument = {
    documentElement: createElement("html"), head: {}, querySelector: () => null,
    addEventListener() {}, removeEventListener() {}
  };
  const runtime = { runtime: { id: "extension-id", lastError: null,
    onMessage: { addListener() {}, removeListener() {} } } };
  const { adapter, context } = createBareAdapter({ runtime, pageWindow, pageDocument, injectFailures: 1 });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(context.__injectScriptCalls.length, 1, "the construction-time injection already failed");
  const retry = adapter.injectBridge();
  assert.equal(context.__injectScriptCalls.length, 2,
    "a synchronous injection failure must release the cached injection promise");
  assert.equal(await retry, true);
  adapter.dispose();
});

test("a native observation arriving before any verified identity still forces a re-read", () => {
  const harness = createHarness();
  // 首次读取失败（unread）时还没有任何核验身份；旧实现此后永远忽略观察通知，
  // 读轨只能等用户手动刷新或换片。
  harness.callbacks.at(-1)({ ok: false, errorCode: "api_unavailable",
    readDiagnostic: { stage: "player", reason: "bridge_unavailable" } });
  assert.equal(harness.adapter.mediaContext().mediaId, "");

  const requestsBefore = harness.requests.length;
  harness.emitObserved(99887766, 1);
  assert.equal(harness.requests.length, requestsBefore + 1,
    "an observed native player response is the strongest evidence that this context is readable");
  harness.emitObserved(99887766, 1);
  assert.equal(harness.requests.length, requestsBefore + 1, "a repeated observation id is ignored");
  harness.adapter.dispose();
});

test("after verification an observation for another P never triggers a re-read", () => {
  const harness = createHarness();
  harness.callbacks.at(-1)(contextResponse());
  assert.equal(harness.adapter.mediaContext().mediaId, "bilibili:BV1TEST00001:99887766");

  const requestsBefore = harness.requests.length;
  harness.emitObserved(11223344, 1);
  assert.equal(harness.requests.length, requestsBefore,
    "the player prefetches other parts; their responses are not this context's tracks");

  harness.emitObserved(99887766, 2);
  assert.equal(harness.requests.length, requestsBefore + 1, "the matching CID still refreshes");
  harness.adapter.dispose();
});

test("the adapter surfaces the bridge's native event binding state for real-site probes", async () => {
  const harness = createHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.nativeEventState())),
    { bound: false, unavailable: false }, "nothing is claimed before the bridge reports");

  harness.emitNativeEventState({ bound: false, unavailable: true });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.nativeEventState())),
    { bound: false, unavailable: true }, "a missing nano.EventType is reported, not silently swallowed");

  harness.emitNativeEventState({ bound: true, unavailable: false });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.nativeEventState())),
    { bound: true, unavailable: false });
  harness.adapter.dispose();
});
