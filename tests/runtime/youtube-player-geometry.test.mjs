import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const root = new URL("../../extension/src/", import.meta.url);
const adapterGraph = await prepareModuleGraph({
  modules: {
    registry: new URL("siteRegistry.ts", root),
    adapter: new URL("content/youtubeAdapter.ts", root)
  }
});

class FakeElement {
  constructor({ tagName = "div", id = "", rect = {}, style = {}, parent = null } = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.rect = { left: 0, top: 0, width: 1, height: 1, ...rect };
    this.computedStyle = style;
    this.parentElement = parent;
    this.isConnected = true;
    this.clientLeft = 0;
    this.clientTop = 0;
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.listeners = new Map();
    this.children = [];
    if (parent) parent.children.push(this);
  }

  getBoundingClientRect() { return { ...this.rect, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height }; }
  get classList() { return { contains: name => (this.className ?? "").split(" ").includes(name) }; }
  addEventListener(type, callback) {
    const handlers = this.listeners.get(type) ?? new Set();
    handlers.add(callback);
    this.listeners.set(type, handlers);
  }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  get nodeType() { return 1; }
  getAttribute() { return null; }
  hasAttribute() { return false; }
  contains(candidate) {
    for (let current = candidate; current; current = current.parentElement) if (current === this) return true;
    return false;
  }
  querySelector(selector) {
    if (selector === "video") return this.descendants().find((node) => node.tagName === "VIDEO") ?? null;
    if (!selector.startsWith(".")) return null;
    const className = selector.slice(1);
    return this.descendants().find((node) => (node.className ?? "").split(" ").includes(className)) ?? null;
  }
  closest(selector) {
    for (let current = this; current; current = current.parentElement) {
      if ((selector === "#movie_player" && current.id === "movie_player") ||
          (selector === ".html5-video-player" && current.classList.contains("html5-video-player"))) return current;
    }
    return null;
  }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
}

function createHarness() {
  const documentRoot = new FakeElement({ tagName: "html", rect: { left: 0, top: 0, width: 1280, height: 900 } });
  const body = new FakeElement({ tagName: "body", parent: documentRoot });
  const player = new FakeElement({
    id: "movie_player", style: { position: "relative" },
    rect: { left: 100, top: 80, width: 1000, height: 700 }, parent: body
  });
  player.className = "html5-video-player";
  const video = new FakeElement({
    tagName: "video", style: { objectFit: "contain", objectPosition: "50% 50%" },
    rect: { left: 240, top: 150, width: 800, height: 600 }, parent: player
  });
  video.videoWidth = 1920;
  video.videoHeight = 1080;

  const ytdPlayer = new FakeElement({ tagName: "ytd-player", parent: body });
  const chromeBottom = new FakeElement({ parent: player });
  chromeBottom.className = "ytp-chrome-bottom";
  chromeBottom.rect = { left: 100, top: 720, width: 1000, height: 60 };
  const progressBar = new FakeElement({ parent: chromeBottom });
  progressBar.className = "ytp-progress-bar-container";
  const rightControls = new FakeElement({ parent: ytdPlayer });
  rightControls.className = "ytp-right-controls";
  rightControls.rect = { left: 700, top: 744, width: 300, height: 36 };
  const settingsButton = new FakeElement({ tagName: "button", parent: rightControls });
  settingsButton.className = "ytp-settings-button";
  const subtitlesButton = new FakeElement({ tagName: "button", parent: rightControls });
  subtitlesButton.className = "ytp-subtitles-button";

  const documentListeners = new Map();
  const pageDocument = {
    documentElement: documentRoot,
    body,
    fullscreenElement: null,
    webkitFullscreenElement: null,
    querySelector(selector) {
      if (selector === "video") return video;
      if (selector === "#movie_player" || selector === ".html5-video-player") return player;
      if (selector === "ytd-player") return ytdPlayer;
      if (selector === ".ytp-chrome-bottom") return player.querySelector(selector);
      return null;
    },
    addEventListener(type, callback) { documentListeners.set(type, callback); },
    removeEventListener(type, callback) { if (documentListeners.get(type) === callback) documentListeners.delete(type); }
  };
  const pageListeners = new Map();
  const animationFrames = new Map();
  const resizeObservers = [];
  const mutationObservers = [];
  let frameId = 0;
  const pageWindow = {
    location: { href: "https://www.youtube.com/watch?v=arj7oStGLkU", origin: "https://www.youtube.com" },
    addEventListener(type, callback) { pageListeners.set(type, callback); },
    removeEventListener(type, callback) { if (pageListeners.get(type) === callback) pageListeners.delete(type); },
    getComputedStyle(element) { return element.computedStyle; },
    requestAnimationFrame(callback) { const id = ++frameId; animationFrames.set(id, callback); return id; },
    cancelAnimationFrame(id) { animationFrames.delete(id); },
    postMessage() {},
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); this.disconnected = false; resizeObservers.push(this); }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.disconnected = true; this.targets.clear(); }
      trigger() { if (!this.disconnected) this.callback([...this.targets].map((target) => ({ target })), this); }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); this.disconnected = false; mutationObservers.push(this); }
      observe(target) { this.disconnected = false; this.targets.add(target); }
      disconnect() { this.disconnected = true; this.targets.clear(); }
      trigger(records = []) { if (!this.disconnected) this.callback(records, this); }
    }
  };
  const { modules } = adapterGraph.run({ document: pageDocument });
  const adapter = modules.adapter.createYouTubeAdapter({
    pageWindow, pageDocument, registry: modules.registry, runtime: {}
  });
  return {
    adapter, player, video, pageDocument, pageWindow, resizeObservers, mutationObservers,
    ytdPlayer, rightControls, chromeBottom, settingsButton, subtitlesButton,
    flushFrames() {
      const pending = [...animationFrames.values()];
      animationFrames.clear();
      for (const callback of pending) callback(0);
    }
  };
}

test("YouTube geometry maps the video image into the positioned player and fullscreen roots", () => {
  const harness = createHarness();
  const { adapter, player, video, pageDocument } = harness;
  assert.equal(adapter.geometry.coordinateSpace, "player");
  assert.equal(adapter.geometry.getMountTarget(), player);
  assert.deepEqual(JSON.parse(JSON.stringify(adapter.geometry.getFrame().frame)), {
    left: 140, top: 145, width: 800, height: 450
  }, "contain letterboxing is excluded from the player-frame subtitle area");
  assert.deepEqual(JSON.parse(JSON.stringify(adapter.geometry.getFrame().playerBounds)), {
    left: 100, top: 80, width: 1000, height: 700
  });

  const fullscreenRoot = new FakeElement({
    id: "fullscreen-player", style: { position: "fixed" },
    rect: { left: 0, top: 0, width: 1920, height: 1080 }, parent: pageDocument.body
  });
  pageDocument.body.children = pageDocument.body.children.filter((child) => child !== player);
  fullscreenRoot.children.push(player);
  player.parentElement = fullscreenRoot;
  pageDocument.fullscreenElement = fullscreenRoot;
  assert.equal(adapter.geometry.getMountTarget(), fullscreenRoot, "supported fullscreen container becomes the mount root");
  assert.deepEqual(JSON.parse(JSON.stringify(adapter.geometry.getFrame().frame)), {
    left: 240, top: 225, width: 800, height: 450
  });
  pageDocument.fullscreenElement = null;
  pageDocument.webkitFullscreenElement = fullscreenRoot;
  assert.equal(adapter.geometry.getMountTarget(), fullscreenRoot, "webkit fullscreen uses the same player-root fence");
  pageDocument.webkitFullscreenElement = null;
  pageDocument.fullscreenElement = video;
  assert.equal(adapter.geometry.getMountTarget(), player, "video replacement elements are never used as overlay roots");
  adapter.dispose();
});
test("YouTube prompt controls bounds include the native progress bar region", () => {
  const harness = createHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(harness.adapter.geometry.getFrame().controlsBounds)), {
    left: 100, top: 720, width: 1000, height: 60
  });
  harness.adapter.dispose();
});


test("YouTube caption prompts see native controls autohide and their return", () => {
  const h = createHarness();
  const samples = [];
  const unbind = h.adapter.geometry.observe(snapshot => samples.push(snapshot.controlsVisible));
  h.flushFrames();
  assert.deepEqual(samples, [true]);
  const observer = h.mutationObservers.find(instance => instance.targets.has(h.player));
  h.player.className += " ytp-autohide";
  observer.trigger([{ target: h.player }]);
  h.flushFrames();
  assert.deepEqual(samples, [true, false]);
  h.player.className = "html5-video-player";
  observer.trigger([{ target: h.player }]);
  h.flushFrames();
  assert.deepEqual(samples, [true, false, true]);
  assert.ok(observer.targets.has(h.chromeBottom));
  h.chromeBottom.computedStyle.visibility = "hidden";
  observer.trigger([{ target: h.chromeBottom }]);
  h.flushFrames();
  assert.deepEqual(samples, [true, false, true, false]);
  unbind();
  h.adapter.dispose();
});

test("YouTube geometry observer recomputes theater frames and releases its observers", () => {
  const harness = createHarness();
  const samples = [];
  const cleanup = harness.adapter.geometry.observe((snapshot) => samples.push(snapshot));
  harness.flushFrames();
  assert.equal(samples.length, 1, "initial layout is synchronized after one frame");
  assert.deepEqual(JSON.parse(JSON.stringify(samples[0].frame)), { left: 140, top: 145, width: 800, height: 450 });
  assert.ok(harness.resizeObservers.some((observer) => observer.targets.has(harness.player)));

  harness.player.rect = { left: 40, top: 35, width: 1200, height: 750 };
  harness.video.rect = { left: 40, top: 35, width: 1200, height: 750 };
  harness.resizeObservers[0].trigger();
  harness.flushFrames();
  assert.equal(samples.length, 2, "player layout changes schedule a fresh frame");
  assert.deepEqual(JSON.parse(JSON.stringify(samples[1].frame)), {
    left: 0, top: 37.5, width: 1200, height: 675
  }, "the theater layout keeps subtitles inside the resized video image");
  cleanup();
  assert.ok(harness.resizeObservers.every((observer) => observer.disconnected));
  assert.ok(harness.mutationObservers.every((observer) => observer.disconnected));
  harness.adapter.dispose();
});

test("YouTube controls v2 occupies the CC position and rebuilds the anchor once per frame", () => {
  const harness = createHarness();
  const { adapter, rightControls, settingsButton, subtitlesButton } = harness;
  const mount = adapter.controls.getMount();
  assert.equal(mount.host, rightControls);
  assert.equal(mount.before, subtitlesButton, "the glyph occupies the original CC position");
  assert.equal(adapter.controls.getAnchor(), subtitlesButton);

  const calls = [];
  const dispose = adapter.controls.observe(() => calls.push("sync"));
  subtitlesButton.parentElement = null;
  rightControls.children = rightControls.children.filter((child) => child !== subtitlesButton);
  const observer = harness.mutationObservers.at(-1);
  observer.trigger([{}]);
  observer.trigger([{}]);
  harness.flushFrames();
  assert.equal(calls.length, 1, "a DOM burst collapses into one controls notification per frame");
  assert.equal(adapter.controls.getAnchor(), settingsButton,
    "a layout without CC falls back to the expected position near the gear");

  dispose();
  observer.trigger([{}]);
  harness.flushFrames();
  assert.equal(calls.length, 1, "a disposed controls observer no longer notifies");
  adapter.dispose();
});

test("nested CC groups retain their original button position in modern controls", () => {
  const h = createHarness();
  const group = new FakeElement({ parent: h.rightControls });
  h.rightControls.children = h.rightControls.children.filter((node) => node !== h.subtitlesButton);
  group.children.push(h.subtitlesButton);
  h.subtitlesButton.parentElement = group;
  h.player.className += " ytp-delhi-modern";
  assert.equal(h.adapter.controls.getMount().host, group);
  assert.equal(h.adapter.controls.getMount().before, h.subtitlesButton);
  h.adapter.dispose();
});

test("YouTube geometry and controls report unmounted playback without inventing bounds", () => {
  const harness = createHarness();
  harness.pageWindow.location = { href: "https://www.youtube.com/", origin: "https://www.youtube.com" };
  assert.equal(harness.adapter.geometry.getMountTarget(), null);
  assert.equal(harness.adapter.geometry.getFrame().frame, null);
  assert.equal(harness.adapter.geometry.getFrame().controlsVisible, false);
  assert.equal(harness.adapter.controls.getMount(), null);
  assert.equal(harness.adapter.controls.getAnchor(), null);
  harness.adapter.dispose();
});

// ---- c 键接管（Y-CC）：按钮入口由共享 playerSettingsButton 场景覆盖 ----

function makeToggleHarness() {
  const listeners = new Map();
  const playerRoot = new FakeElement({ id: "movie_player", style: { position: "relative" } });
  const cc = new FakeElement({ tagName: "button", parent: playerRoot });
  cc.className = "ytp-subtitles-button";
  const video = new FakeElement({ tagName: "video", parent: playerRoot });
  const pageDocument = {
    activeElement: null,
    querySelector(selector) {
      if (selector === "video") return video;
      if (selector === "#movie_player" || selector === "ytd-player") return playerRoot;
      return null;
    }
  };
  const pageWindow = {
    location: { href: "https://www.youtube.com/watch?v=abcdefghijk", origin: "https://www.youtube.com" },
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
    getComputedStyle: () => ({ position: "relative" })
  };
  const { modules } = adapterGraph.run({ document: pageDocument });
  const adapter = modules.adapter.createYouTubeAdapter({ pageWindow, pageDocument, runtime: {} });
  const toggles = [];
  const controller = adapter.subtitleToggle.bind({ onToggleVisibility: () => toggles.push("toggle") });
  const event = (overrides = {}) => ({
    key: "c", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false,
    isComposing: false, keyCode: 0, defaultPrevented: false, propagationStopped: false,
    target: playerRoot, path: [playerRoot],
    composedPath() { return this.path; },
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.propagationStopped = true; },
    ...overrides
  });
  function fire(type, overrides = {}) {
    const value = event(overrides);
    listeners.get(type)?.(value);
    return value;
  }
  return {
    adapter, controller, toggles, fire, cc, playerRoot, pageDocument, listeners,
    update: (state = {}) => controller.update({ active: true, visible: true, siteLanguage: "en", ...state })
  };
}

test.each([{ key: "c", shiftKey: false }, { key: "C", shiftKey: true }])("$key claims one complete key sequence without playing the video", (properties) => {
  const h = makeToggleHarness();
  h.update();
  assert.equal(h.fire("keydown", properties).defaultPrevented, true);
  assert.equal(h.fire("keydown", { ...properties, repeat: true }).defaultPrevented, true);
  assert.equal(h.fire("keypress", properties).defaultPrevented, true);
  assert.equal(h.fire("keyup", properties).defaultPrevented, true);
  assert.deepEqual(h.toggles, ["toggle"]);
  h.fire("keydown", properties);
  assert.deepEqual(h.toggles, ["toggle", "toggle"]);
  h.adapter.dispose();
});

for (const tagName of ["input", "textarea", "select"]) {
  test(`c excludes ${tagName} editors inside the player`, () => {
    const h = makeToggleHarness();
    h.update();
    const input = new FakeElement({ tagName, parent: h.playerRoot });
    assert.equal(h.fire("keydown", { target: input, path: [input, h.playerRoot] }).defaultPrevented, false);
    assert.deepEqual(h.toggles, []);
    h.adapter.dispose();
  });
}

for (const [name, properties] of [
  ["IME", { isComposing: true }],
  ["IME keycode", { keyCode: 229 }],
  ["Process", { key: "Process" }],
  ["Ctrl", { ctrlKey: true }],
  ["Alt", { altKey: true }],
  ["Meta", { metaKey: true }],
  ["another shortcut", { key: "k" }]
]) {
  test(`c leaves ${name} untouched`, () => {
    const h = makeToggleHarness();
    h.update();
    assert.equal(h.fire("keydown", properties).defaultPrevented, false);
    assert.deepEqual(h.toggles, []);
    h.adapter.dispose();
  });
}

test("c excludes contenteditable and role textbox controls", () => {
  const h = makeToggleHarness();
  h.update();
  for (const editable of [true, false]) {
    const node = new FakeElement({ parent: h.playerRoot });
    node.isContentEditable = editable;
    node.getAttribute = () => editable ? null : "textbox";
    assert.equal(h.fire("keydown", { target: node, path: [node, h.playerRoot] }).defaultPrevented, false);
  }
  assert.deepEqual(h.toggles, []);
  h.adapter.dispose();
});

test("c excludes Bilayer menu and configuration entry controls", () => {
  const h = makeToggleHarness();
  h.update();
  for (const attribute of [
    "data-bilayer-player-settings", "data-bilayer-player-settings-button", "data-bilayer-player-quick-menu-portal"
  ]) {
    const node = new FakeElement({ parent: h.playerRoot });
    node.hasAttribute = (name) => name === attribute;
    assert.equal(h.fire("keydown", { target: node, path: [node, h.playerRoot] }).defaultPrevented, false);
  }
  assert.deepEqual(h.toggles, []);
  h.adapter.dispose();
});

test("c only runs with a player event path or player focus", () => {
  const h = makeToggleHarness();
  h.update();
  const outside = new FakeElement();
  assert.equal(h.fire("keydown", { target: outside, path: [outside] }).defaultPrevented, false);
  h.pageDocument.activeElement = h.playerRoot;
  assert.equal(h.fire("keydown", { target: h.pageDocument, path: [] }).defaultPrevented, true);
  assert.deepEqual(h.toggles, ["toggle"]);
  h.adapter.dispose();
});

test("inactive and unbound c shortcuts preserve native behavior", () => {
  const h = makeToggleHarness();
  assert.equal(h.fire("keydown").defaultPrevented, false);
  h.update({ active: false });
  assert.equal(h.fire("keydown").defaultPrevented, false);
  h.update();
  h.controller.dispose();
  assert.equal(h.fire("keydown").defaultPrevented, false);
  assert.deepEqual(h.toggles, []);
  h.adapter.dispose();
});

test("CC click and Enter or Space never toggle Bilayer visibility", () => {
  const h = makeToggleHarness();
  h.update();
  for (const key of ["Enter", " "]) {
    assert.equal(h.fire("keydown", { key, target: h.cc, path: [h.cc, h.playerRoot] }).defaultPrevented, false);
  }
  assert.equal(h.fire("click", { target: h.cc, path: [h.cc, h.playerRoot] }).defaultPrevented, false);
  assert.deepEqual(h.toggles, []);
  h.adapter.dispose();
});

test("missing CC still lets c control the current playback", () => {
  const h = makeToggleHarness();
  h.playerRoot.children = h.playerRoot.children.filter((node) => node !== h.cc);
  h.update();
  h.fire("keydown");
  assert.deepEqual(h.toggles, ["toggle"]);
  h.adapter.dispose();
});

for (const type of ["keydown", "keypress", "keyup"]) {
  test(`claimed ${type} is consumed after deactivation without another toggle`, () => {
    const h = makeToggleHarness();
    h.update();
    h.fire("keydown");
    h.update({ active: false });
    assert.equal(h.fire(type, { repeat: type === "keydown" }).defaultPrevented, true);
    assert.deepEqual(h.toggles, ["toggle"]);
    h.fire("keyup");
    assert.equal(h.fire("keydown").defaultPrevented, false);
    h.adapter.dispose();
  });
}

test("dispose removes all shortcut listeners", () => {
  const h = makeToggleHarness();
  h.update();
  h.adapter.dispose();
  assert.equal(h.fire("keydown").defaultPrevented, false);
  assert.deepEqual(h.toggles, []);
  assert.equal(h.listeners.size, 0);
});
