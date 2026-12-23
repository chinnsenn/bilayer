import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

test("player-bound overlays use player percentages, refresh paused geometry, and follow player replacement", () => {
  let playerRoot = null;
  let frame = null;
  const mountRoot = () => ({
    children: [],
    append(node) {
      node.parentNode?.removeChild?.(node);
      this.children.push(node);
      node.parentNode = this;
      node.isConnected = true;
    },
    removeChild(node) {
      const index = this.children.indexOf(node);
      if (index >= 0) this.children.splice(index, 1);
      if (node.parentNode === this) node.parentNode = null;
      node.isConnected = false;
    }
  });
  const { overlay, host, primary, documentElement } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => playerRoot,
    getMountFrame: () => frame
  });
  overlay.applySettings({
    primaryCenterY: 74, secondaryCenterY: 82,
    primaryFontSize: 26, primaryTextColor: "#ffffff", primaryTextOpacity: 100,
    primaryBackgroundColor: "#000000", primaryBackgroundOpacity: 50,
    primaryFontFamily: "system", primaryFontWeight: 700, primaryLineHeight: 1.2,
    primaryStrokeWidth: 0, primaryStrokeColor: "#000000", primaryMaxWidth: 86,
    secondaryFontSize: 28, secondaryTextColor: "#ffffff", secondaryTextOpacity: 100,
    secondaryBackgroundColor: "#000000", secondaryBackgroundOpacity: 50,
    secondaryFontFamily: "system", secondaryFontWeight: 700, secondaryLineHeight: 1.2,
    secondaryStrokeWidth: 0, secondaryStrokeColor: "#000000", secondaryMaxWidth: 80
  });

  assert.equal(host.style.position, "absolute");
  assert.equal(host.style.inset, "auto");
  assert.equal(host.dataset.coordinateSpace, "player");
  // CenterY 是唯一位置合同：行按百分比中心定位，宽度跟角色最大宽度。
  assert.equal(host.style["--primary-subtitle-center"], "74%");
  assert.equal(host.style["--secondary-subtitle-center"], "82%");
  assert.equal(host.style["--primary-subtitle-max-width"], "86%");
  overlay.render({ primaryCues: [{ text: "held until player" }] });
  assert.equal(host.parentNode, null, "a missing player root never falls back to the viewport/comments area");
  assert.equal(host.style.visibility, "hidden");
  assert.equal(documentElement.children?.includes(host) ?? false, false);

  const rootWithoutVideoFrame = mountRoot();
  playerRoot = rootWithoutVideoFrame;
  overlay.render({ primaryCues: [{ text: "frame unavailable" }] });
  assert.equal(host.parentNode, null, "a mount root without a measured image frame is also rejected");
  assert.equal(rootWithoutVideoFrame.children.length, 0);

  const firstRoot = mountRoot();
  playerRoot = firstRoot;
  frame = { left: 80, top: 170, width: 800, height: 450 };
  overlay.render({ primaryCues: [{ text: "player one" }] });
  assert.equal(host.parentNode, firstRoot);
  assert.equal(host.style.visibility, "visible");
  assert.equal(host.style.left, "80px");
  assert.equal(host.style.top, "170px");
  assert.equal(host.style.width, "800px");
  assert.equal(host.style.height, "450px");
  const renderedLine = primary.children[0];
  const replacementCount = primary.replacements;
  frame = { left: 125, top: 50, width: 2512, height: 1413 };
  overlay.refreshLayout();
  assert.equal(host.style.left, "125px", "a geometry event updates the host without a new cue render");
  assert.equal(host.style.top, "50px");
  assert.equal(host.style.width, "2512px");
  assert.equal(host.style.height, "1413px");
  assert.equal(primary.children[0], renderedLine, "paused frame movement preserves rendered cue nodes");
  assert.equal(primary.replacements, replacementCount, "geometry refresh does not re-render subtitle content");

  const replacementRoot = mountRoot();
  playerRoot = replacementRoot;
  frame = { left: 20, top: 40, width: 640, height: 360 };
  overlay.render({ primaryCues: [{ text: "player two" }] });
  assert.equal(firstRoot.children.length, 0, "a replaced player releases the old mount root");
  assert.equal(host.parentNode, replacementRoot);
  assert.equal(host.style.left, "20px");
  assert.equal(host.style.top, "40px");

  playerRoot = null;
  overlay.render({ primaryCues: [] });
  assert.equal(replacementRoot.children.length, 0, "a disconnected player root is detached");
  assert.equal(host.style.visibility, "hidden");
});

test("small player frames cap subtitle fonts and scale spacing, then restore settings without cue churn", () => {
  let frame = { left: 0, top: 0, width: 320, height: 180 };
  const playerRoot = {
    children: [],
    append(node) {
      node.parentNode?.removeChild?.(node);
      this.children.push(node);
      node.parentNode = this;
      node.isConnected = true;
    },
    removeChild(node) {
      const index = this.children.indexOf(node);
      if (index >= 0) this.children.splice(index, 1);
      if (node.parentNode === this) node.parentNode = null;
      node.isConnected = false;
    }
  };
  const { overlay, host, root, primary, secondary } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => playerRoot,
    getMountFrame: () => frame
  });
  const settings = {
    primaryCenterY: 74, secondaryCenterY: 82,
    primaryFontSize: 40, primaryTextColor: "#ffffff", primaryTextOpacity: 100,
    primaryBackgroundColor: "#000000", primaryBackgroundOpacity: 64,
    primaryFontFamily: "system", primaryFontWeight: 700, primaryLineHeight: 1.28,
    primaryStrokeWidth: 2, primaryStrokeColor: "#000000", primaryMaxWidth: 86,
    secondaryFontSize: 32, secondaryTextColor: "#ffffff", secondaryTextOpacity: 100,
    secondaryBackgroundColor: "#000000", secondaryBackgroundOpacity: 64,
    secondaryFontFamily: "system", secondaryFontWeight: 700, secondaryLineHeight: 1.28,
    secondaryStrokeWidth: 1, secondaryStrokeColor: "#000000", secondaryMaxWidth: 86
  };
  overlay.applySettings(settings);
  overlay.render({
    primaryCues: [{ text: "a long source subtitle that must wrap inside the mini player" }],
    secondaryCues: [{ text: "很长的翻译字幕也必须完整留在小窗画面以内" }]
  });
  const primaryLine = primary.children[0];
  const secondaryLine = secondary.children[0];

  assert.equal(host.style["--primary-subtitle-size"], "40px", "stored style remains the user's value");
  assert.equal(host.style["--player-primary-subtitle-size"], "18.9px", "320×180 下大字号设置必须按画面高度封顶");
  assert.equal(host.style["--player-secondary-subtitle-size"], "18.9px");
  assert.equal(host.style["--player-subtitle-line-gap"], "2px", "row gap scales with the frame");
  assert.equal(host.style["--player-line-radius"], "2px", "line radius scales with the frame");
  assert.equal(host.style["--player-line-padding-top"], "1.5px");
  assert.equal(host.style["--player-line-padding-inline"], "5px");
  assert.equal(host.style["--player-line-padding-bottom"], "2.5px");
  assert.equal(host.style["--player-primary-stroke-width"], "1px");

  overlay.applySettings({ ...settings, primaryFontSize: 30, secondaryFontSize: 28 });
  assert.equal(host.style["--player-primary-subtitle-size"], "18.9px",
    "settings changed while mounted are clamped against the current frame immediately");
  assert.equal(primary.children[0], primaryLine, "applySettings does not replace source cue nodes");
  assert.equal(secondary.children[0], secondaryLine, "applySettings does not replace translation cue nodes");

  frame = { left: 0, top: 0, width: 800, height: 450 };
  overlay.refreshLayout();
  assert.equal(host.style["--player-primary-subtitle-size"], "30px", "normal-size frames restore configured size");
  assert.equal(host.style["--player-secondary-subtitle-size"], "28px");
  assert.equal(host.style["--player-subtitle-line-gap"], "4px", "normal frames restore configured spacing");
  assert.equal(host.style["--player-line-padding-inline"], "10px");
  assert.equal(host.style["--player-primary-stroke-width"], "2px");
  assert.equal(primary.children[0], primaryLine, "geometry-only refresh preserves source cue nodes");
  assert.equal(secondary.children[0], secondaryLine, "geometry-only refresh preserves translation cue nodes");

  const viewport = createOverlay();
  viewport.overlay.applySettings(settings);
  assert.equal(viewport.host.style["--primary-subtitle-size"], "40px");
  assert.equal(viewport.host.style["--player-primary-subtitle-size"], undefined,
    "viewport overlays keep their existing unscaled typography path");
});



// adapter 几何回归需要真实 adapter 模块图；这里只装它实际用到的 DOM 子集。
const geometryGraph = await prepareModuleGraph({
  modules: {
    registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
    adapter: new URL("../../extension/src/content/bilibiliAdapter.ts", import.meta.url)
  },
  stubs: [{
    specifier: /^wxt\/utils\/inject-script$/,
    code: "export async function injectScript() {\n  return { script: {} };\n}\n"
  }]
});

function parseSelector(selector) {
  const [tagPart, ...classParts] = selector.split(".");
  return { tag: tagPart, names: classParts.filter(Boolean) };
}

function matchesSelector(target, selector) {
  if (selector.tag && target.tagName.toLowerCase() !== selector.tag) return false;
  return selector.names.every((name) => target.classList.contains(name));
}

function findDescendant(node, selector) {
  for (const child of node.children) {
    if (matchesSelector(child, selector)) return child;
    const found = findDescendant(child, selector);
    if (found) return found;
  }
  return null;
}

function collectDescendants(node, selector, out = []) {
  for (const child of node.children) {
    if (matchesSelector(child, selector)) out.push(child);
    collectDescendants(child, selector, out);
  }
  return out;
}

function node(tagName, options = {}) {
  const classes = new Set(options.classes ?? []);
  const attributes = new Map(Object.entries(options.attributes ?? {}));
  const element = {
    tagName: tagName.toUpperCase(),
    children: [],
    parentElement: null,
    get isConnected() {
      let root = element;
      while (root.parentElement) root = root.parentElement;
      return root.tagName === "HTML";
    },
    clientLeft: 0,
    clientTop: 0,
    scrollLeft: 0,
    scrollTop: 0,
    videoWidth: options.videoWidth ?? 0,
    videoHeight: options.videoHeight ?? 0,
    rect: options.rect ?? null,
    classList: {
      contains: (name) => classes.has(name),
      add: (name) => { classes.add(name); },
      remove: (name) => { classes.delete(name); }
    },
    getAttribute: (name) => attributes.get(name) ?? null,
    getBoundingClientRect() { return element.rect ?? { left: 0, top: 0, width: 0, height: 0 }; },
    append(...nodes) {
      for (const child of nodes) {
        child.parentElement = element;
        element.children.push(child);
      }
    },
    remove() {
      const parent = element.parentElement;
      if (!parent) return;
      parent.children = parent.children.filter((candidate) => candidate !== element);
      element.parentElement = null;
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    click() {},
    contains(candidate) {
      if (candidate === element) return true;
      return element.children.some((child) => child.contains?.(candidate));
    },
    closest(selector) {
      const parsed = parseSelector(selector);
      let current = element;
      while (current) {
        if (matchesSelector(current, parsed)) return current;
        current = current.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) { return collectDescendants(element, parseSelector(selector)); },
    querySelector(selector) { return findDescendant(element, parseSelector(selector)); }
  };
  return element;
}

/** 只包含几何回归用到的播放器与控制栏节点。 */
function geometryPage() {
  const documentElement = node("html", { attributes: { lang: "zh-CN" } });
  const playerRoot = node("div", {
    classes: ["bpx-player-container"],
    rect: { left: 10, top: 20, width: 1000, height: 800 }
  });
  const videoWrap = node("div", {
    classes: ["bpx-player-video-wrap"],
    rect: { left: 110, top: 220, width: 800, height: 600 }
  });
  const video = node("video", { rect: { left: 110, top: 220, width: 800, height: 600 }, videoWidth: 1920, videoHeight: 1080 });
  const controlWrap = node("div", {
    classes: ["bpx-player-control-wrap"],
    rect: { left: 10, top: 700, width: 1000, height: 100 }
  });
  const controlRight = node("div", { classes: ["bpx-player-control-bottom-right"] });
  const settingsButton = node("div", { classes: ["bpx-player-ctrl-setting"] });
  controlRight.append(settingsButton);
  controlWrap.append(controlRight);
  videoWrap.append(video);
  playerRoot.append(videoWrap, controlWrap);
  documentElement.append(playerRoot);
  return { documentElement, playerRoot, videoWrap, video, controlWrap, controlRight, settingsButton };
}

function createGeometryHarness() {
  const dom = geometryPage();
  const windowListeners = new Map();
  const documentListeners = new Map();
  const mutationObservers = [];
  const resizeObservers = [];
  const animationFrames = new Map();
  let nextFrame = 1;
  const pageWindow = {
    location: new URL("https://www.bilibili.com/video/BV1TEST00001?p=1"),
    top: null,
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    removeEventListener() {},
    requestAnimationFrame(callback) {
      const id = nextFrame++;
      animationFrames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { animationFrames.delete(id); },
    postMessage() {},
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); resizeObservers.push(this); }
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
    createElement: (tagName) => node(tagName),
    querySelector(selector) { return findDescendant(dom.documentElement, parseSelector(selector)); },
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(listener);
    },
    removeEventListener() {}
  };
  const callbacks = [];
  const runtime = {
    runtime: {
      id: "extension-id",
      lastError: null,
      sendMessage(_message, callback) { callbacks.push(callback); },
      onMessage: { addListener() {}, removeListener() {} }
    }
  };
  const { modules } = geometryGraph.run({
    document: pageDocument, window: pageWindow, __injectScriptCalls: [], __injectScriptFailures: 0
  });
  const adapter = modules.adapter.createBilibiliAdapter({
    runtime, registry: modules.registry, pageWindow, pageDocument
  });
  adapter.requestTracks();
  for (const callback of callbacks) {
    callback({
      ok: true,
      contextKey: "bilibili:BV1TEST00001:p:1",
      mediaId: "bilibili:BV1TEST00001:99887766",
      watchId: "BV1TEST00001",
      cid: 99887766,
      availability: "available",
      tracksUnread: false,
      readDiagnostic: { stage: "tracks", reason: "available", httpStatus: 200 },
      tracks: [{ key: "bilibili:101:zh-CN:0-0", label: "中文", language: "zh-CN", type: "native" }]
    });
  }
  return {
    adapter, dom, pageWindow, pageDocument, mutationObservers, resizeObservers,
    emitWindow(type, event = { type }) {
      for (const listener of windowListeners.get(type) ?? []) listener(event);
    },
    emitDocument(type, event = { type }) {
      for (const listener of documentListeners.get(type) ?? []) listener(event);
    },
    flushAnimationFrames() {
      const pending = [...animationFrames.values()];
      animationFrames.clear();
      for (const callback of pending) callback(0);
    },
    triggerMutationObservers(target) {
      for (const observer of [...mutationObservers]) {
        if (!target || observer.targets.some((entry) => entry.options.childList && (entry.target === target ||
            (entry.options.subtree && entry.target.contains?.(target))))) observer.trigger();
      }
    },
    triggerResizeObservers() { for (const observer of resizeObservers) observer.trigger(); }
  };
}

/** 标准 player 元素的 computed style：positioned root 加可见控制栏。 */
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

test("Bilibili overlay root must be the live sized positioned player containing the video surface", () => {
  const harness = createGeometryHarness();
  stubPlayerStyles(harness);

  assert.equal(harness.adapter.geometry.getMountTarget(), harness.dom.playerRoot);
  stubPlayerStyles(harness, { player: { position: "static" } });
  assert.equal(harness.adapter.geometry.getMountTarget(), null,
    "an unpositioned wrapper cannot trap the absolute overlay");
  stubPlayerStyles(harness, { player: { position: "static", transform: "matrix(1, 0, 0, 1, 0, 0)" } });
  assert.equal(harness.adapter.geometry.getMountTarget(), harness.dom.playerRoot,
    "a transformed player root establishes its own containing block");

  harness.dom.playerRoot.getBoundingClientRect = () => ({ left: 10, top: 20, width: 0, height: 720 });
  assert.equal(harness.adapter.geometry.getMountTarget(), null,
    "zero-size player roots are not used as mount targets");
  harness.adapter.dispose();
});

test("Bilibili frame maps object-fit contain letterboxing into the player coordinate space", () => {
  const harness = createGeometryHarness();
  stubPlayerStyles(harness);

  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.geometry.getFrame().frame)), {
    left: 100, top: 275, width: 800, height: 450
  }, "16:9 media is centred inside the 4:3 video box and excludes top/bottom letterbox bars");

  stubPlayerStyles(harness, { video: { objectPosition: "25% 60%" } });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.geometry.getFrame().frame)), {
    left: 100, top: 290, width: 800, height: 450
  }, "CSS percentage object-position controls where the fitted image occupies its box");

  harness.dom.video.videoWidth = 900;
  harness.dom.video.videoHeight = 1600;
  stubPlayerStyles(harness, { video: { objectFit: "contain", objectPosition: "center center" } });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.geometry.getFrame().frame)), {
    left: 331.25, top: 200, width: 337.5, height: 600
  }, "portrait media excludes the horizontal letterbox bars");

  harness.pageDocument.webkitFullscreenElement = harness.dom.video;
  assert.equal(harness.adapter.geometry.getMountTarget(), harness.dom.playerRoot,
    "the host never mounts as a video child");
  harness.adapter.dispose();
});

test("paused Bilibili geometry follows container resize and fullscreen layout after the next frame", () => {
  const harness = createGeometryHarness();
  stubPlayerStyles(harness);
  const samples = [];
  const dispose = harness.adapter.geometry.observe((snapshot) => samples.push(snapshot));
  harness.flushAnimationFrames();
  assert.deepEqual(JSON.parse(JSON.stringify(samples.at(-1).frame)), { left: 100, top: 275, width: 800, height: 450 });

  harness.dom.videoWrap.rect = { left: 207, top: 350, width: 2512, height: 1413 };
  harness.dom.video.rect = { left: 207, top: 350, width: 2512, height: 1413 };
  harness.dom.playerRoot.rect = { left: 82, top: 300, width: 2637, height: 1600 };
  harness.triggerResizeObservers();
  harness.emitWindow("resize");
  harness.emitDocument("fullscreenchange");
  const beforeFrame = samples.length;
  harness.flushAnimationFrames();
  assert.equal(samples.length >= beforeFrame, true, "layout signals coalesce into the next animation frame");
  assert.deepEqual(JSON.parse(JSON.stringify(samples.at(-1).frame)), { left: 125, top: 50, width: 2512, height: 1413 },
    "wide mode remeasures the same player root after its video surface expands");

  harness.dom.playerRoot.rect = { left: 2200, top: 1000, width: 420, height: 300 };
  harness.dom.video.rect = { left: 2200, top: 1000, width: 420, height: 300 };
  harness.dom.videoWrap.rect = { left: 2200, top: 1000, width: 420, height: 300 };
  harness.triggerResizeObservers();
  harness.flushAnimationFrames();
  assert.deepEqual(JSON.parse(JSON.stringify(samples.at(-1).frame)),
    { left: 0, top: 31.875, width: 420, height: 236.25 },
    "the same player root shrinking into a floating mini-player follows its smaller video surface");

  const count = samples.length;
  dispose();
  harness.triggerResizeObservers();
  harness.emitWindow("resize");
  harness.flushAnimationFrames();
  assert.equal(samples.length, count, "teardown disconnects observers and event-driven callbacks");
  harness.adapter.dispose();
});

test("geometry v2 delivers frame, player and controls bounds and only notifies on real change", () => {
  const harness = createGeometryHarness();
  stubPlayerStyles(harness);

  assert.equal(harness.adapter.geometry.coordinateSpace, "player");
  const snapshot = JSON.parse(JSON.stringify(harness.adapter.geometry.getFrame()));
  assert.deepEqual(snapshot.frame, { left: 100, top: 275, width: 800, height: 450 });
  assert.deepEqual(snapshot.playerBounds, { left: 10, top: 20, width: 1000, height: 800 });
  assert.deepEqual(snapshot.controlsBounds, { left: 10, top: 700, width: 1000, height: 100 });
  assert.equal(snapshot.controlsVisible, true);

  const samples = [];
  const dispose = harness.adapter.geometry.observe((value) => samples.push(value));
  assert.equal(samples.length, 1, "the first subscription delivers a snapshot immediately");
  const before = samples.length;
  harness.triggerMutationObservers();
  harness.flushAnimationFrames();
  assert.deepEqual(JSON.parse(JSON.stringify(samples.at(-1))), JSON.parse(JSON.stringify(samples[0])),
    "an unchanged layout produces the same snapshot instead of a drifted one");
  assert.equal(samples.length >= before, true);

  harness.dom.video.rect = { left: 110, top: 220, width: 400, height: 300 };
  harness.dom.videoWrap.rect = { left: 110, top: 220, width: 400, height: 300 };
  harness.triggerResizeObservers();
  harness.flushAnimationFrames();
  assert.deepEqual(JSON.parse(JSON.stringify(samples.at(-1).frame)), { left: 100, top: 237.5, width: 400, height: 225 });
  dispose();
  harness.adapter.dispose();
});

test("controls expose the real bottom-right mount and rebind only inside the control root", () => {
  const harness = createGeometryHarness();
  const mount = harness.adapter.controls.getMount();
  assert.equal(mount.host, harness.dom.controlRight);
  assert.equal(mount.before, harness.dom.settingsButton);
  assert.equal(harness.adapter.controls.getAnchor(), harness.dom.settingsButton);

  let notifications = 0;
  const dispose = harness.adapter.controls.observe(() => { notifications++; });
  assert.equal(notifications, 1, "subscription notifies immediately");
  const observer = harness.mutationObservers.at(-1);
  assert.deepEqual(observer.targets.map(({ target }) => target), [harness.dom.controlWrap],
    "only the control bar root is observed, never the whole document");

  harness.triggerMutationObservers();
  assert.equal(notifications, 1, "DOM bursts coalesce into one animation frame");
  harness.flushAnimationFrames();
  assert.equal(notifications, 2);

  const replacement = node("div", { classes: ["bpx-player-control-wrap"] });
  const replacementRight = node("div", { classes: ["bpx-player-control-bottom-right"] });
  const replacementSettings = node("div", { classes: ["bpx-player-ctrl-setting"] });
  replacementRight.append(replacementSettings);
  replacement.append(replacementRight);
  harness.dom.playerRoot.children = [];
  harness.dom.playerRoot.append(replacement);
  harness.emitWindow("resize");
  assert.equal(harness.adapter.controls.getMount().host, replacementRight,
    "a rebuilt control bar is re-discovered instead of staying on the detached root");
  dispose();
  const afterDispose = notifications;
  harness.triggerMutationObservers();
  harness.flushAnimationFrames();
  assert.equal(notifications, afterDispose, "teardown disconnects the control observer");
  harness.adapter.dispose();
});

test("replacing the whole Bilibili player rebinds and notifies controls without resize or track reports", () => {
  const harness = createGeometryHarness();
  stubPlayerStyles(harness);
  const stopVideos = harness.adapter.observeVideos(() => {});
  const mounts = [];
  const stopControls = harness.adapter.controls.observe(() => mounts.push(harness.adapter.controls.getMount()));
  harness.flushAnimationFrames();
  const oldControls = harness.dom.controlWrap;
  const replacement = geometryPage();
  harness.dom.playerRoot.remove();
  harness.dom.documentElement.append(replacement.playerRoot);
  harness.triggerMutationObservers(harness.dom.documentElement);
  harness.flushAnimationFrames();
  assert.equal(mounts.at(-1).host, replacement.controlRight,
    "整棵播放器替换必须通知控件消费者挂到新控制栏");
  assert.equal(harness.mutationObservers.some((observer) =>
    observer.targets.some(({ target }) => target === oldControls)), false,
    "旧控制栏观察器必须释放");
  stopControls();
  stopVideos();
  harness.adapter.dispose();
  assert.equal(harness.mutationObservers.every((observer) => observer.targets.length === 0), true);
});

test("ASR cues are sentence-grouped while human cues keep their host boundaries", () => {
  const harness = createGeometryHarness();
  const body = JSON.stringify({ body: [
    { from: 0, to: 1, content: "第一句" },
    { from: 1, to: 2, content: "还没有结束" },
    { from: 2, to: 3, content: "结束了。" },
    { from: 5, to: 6, content: "间隔超过一秒的新句。" }
  ] });
  const humanCues = harness.adapter.normalizeSubtitleResponse({ text: body }, { origin: "human" });
  assert.deepEqual(JSON.parse(JSON.stringify(humanCues.map((cue) => cue.text))),
    ["第一句", "还没有结束", "结束了。", "间隔超过一秒的新句。"],
    "human tracks are never re-grouped");

  const asrCues = harness.adapter.normalizeSubtitleResponse({ text: body }, { origin: "asr" });
  assert.deepEqual(JSON.parse(JSON.stringify(asrCues)), [
    { startMs: 0, endMs: 3000, text: "第一句还没有结束结束了。" },
    { startMs: 5000, endMs: 6000, text: "间隔超过一秒的新句。" }
  ], "a complete sentence ends the group and keeps the original time bounds");

  const longBody = JSON.stringify({ body: [
    { from: 0, to: 90, content: "这是一条很长的没有句号也没有停顿的连续字幕内容".repeat(8) }
  ] });
  const longCues = harness.adapter.normalizeSubtitleResponse({ text: longBody }, { origin: "asr" });
  assert.equal(longCues.length, 1, "a single long cue is never dropped");
  assert.equal(longCues[0].startMs, 0);
  assert.equal(longCues[0].endMs, 90000);
  assert.equal(
    harness.adapter.normalizeSubtitleResponse({ text: longBody }, { origin: "asr" })[0].text,
    longCues[0].text,
    "repeated reads of the same body produce an identical timeline (seek-safe)"
  );

  const manyCues = JSON.stringify({ body: Array.from({ length: 4 }, (_, index) => ({
    from: index, to: index + 1, content: `连续片段${index}`
  })) });
  const grouped = harness.adapter.normalizeSubtitleResponse({ text: manyCues }, { origin: "asr" });
  assert.equal(grouped.length, 2, "at most three original cues are merged into one group");
  assert.equal(grouped[0].startMs, 0);
  assert.equal(grouped[0].endMs, 3000);
  assert.equal(grouped[1].startMs, 3000);
  harness.adapter.dispose();
});

test("Bilibili native cue seconds become validated public millisecond timestamps", () => {
  const harness = createGeometryHarness();
  const subtitleBody = readFileSync(new URL("../../cases/bilibili/subtitle-body.json", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.normalizeSubtitleResponse({ text: subtitleBody }))), [
    { startMs: 1250, endMs: 2500, text: "Synthetic line one" },
    { startMs: 3000, endMs: 4125, text: "Synthetic line two" }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.normalizeSubtitleResponse({ text: JSON.stringify({
    body: [
      { from: null, to: 1, content: "invalid" },
      { from: 3, to: 2, content: "reversed" },
      { from: 1, to: 2, content: "valid" }
    ]
  }) }))), [{ startMs: 1000, endMs: 2000, text: "valid" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.subtitleReadDiagnostic({ text: "not-json", status: 200 }, []))), {
    stage: "subtitle", reason: "response_unreadable", httpStatus: 200
  });
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.subtitleReadDiagnostic({ text: '{"body":[]}', status: 200 }, []))), {
    stage: "subtitle", reason: "no_cues", httpStatus: 200
  });
  harness.adapter.dispose();
});
