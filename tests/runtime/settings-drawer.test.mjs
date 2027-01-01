// [INPUT]: 设置抽屉宿主、视口几何和模拟 iframe 消息。
// [OUTPUT]: 验证窗口挂载、字幕避让、全屏迁移、授权与关闭。
// [POS]: 播放页设置入口的宿主回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const drawerGraph = await prepareModuleGraph({
  modules: { drawer: new URL("../../extension/src/content/settingsDrawer.ts", import.meta.url) }
});

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.attributes = {};
    this.className = "";
    this.id = "";
    this.src = "";
    this.title = "";
    this.isContentEditable = false;
    this.listeners = new Map();
    this.shadowInit = null;
    this.focused = null;
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument.documentElement;
  }
  contains(node) {
    return node === this || this.children.some((child) => child.contains(node));
  }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement?.removeChild(node);
      node.parentElement = this;
      this.children.push(node);
    }
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parentElement = null;
  }
  remove() {
    this.parentElement?.removeChild(this);
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  attachShadow(init) {
    this.shadowInit = init;
    this.shadow = new FakeElement("#shadow-root", this.ownerDocument);
    this.shadow.parentElement = null;
    return this.shadow;
  }
  focus(options) {
    this.focused = options ?? null;
    this.ownerDocument.activeElement = this;
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
  }
  dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({ type, target: this, ...event });
  }
}

function createHarness() {
  const document = { activeElement: null };
  const documentListeners = new Map();
  const documentListenerOptions = new Map();
  const windowListeners = new Map();
  document.createElement = (tagName) => {
    const element = new FakeElement(tagName, document);
    if (tagName === "iframe") {
      element.posted = [];
      element.contentWindow = { postMessage: (message, targetOrigin) => element.posted.push({ message, targetOrigin }) };
    }
    return element;
  };
  const documentElement = document.createElement("html");
  const body = document.createElement("body");
  documentElement.append(body);
  document.documentElement = documentElement;
  document.body = body;
  document.activeElement = body;
  document.addEventListener = (type, listener, options) => {
    if (!documentListeners.has(type)) documentListeners.set(type, []);
    documentListeners.get(type).push(listener);
    documentListenerOptions.set(listener, options);
  };
  document.removeEventListener = (type, listener) => {
    documentListeners.set(type, (documentListeners.get(type) ?? []).filter((item) => item !== listener));
  };
  const window = {
    innerWidth: 1440, innerHeight: 900,
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      windowListeners.set(type, (windowListeners.get(type) ?? []).filter((item) => item !== listener));
    }
  };
  let timerId = 0;
  let reducedMotion = false;
  const timers = new Map();
  window.setTimeout = (callback, delay) => {
    const id = ++timerId;
    timers.set(id, { callback, delay });
    return id;
  };
  window.clearTimeout = (id) => timers.delete(id);
  window.requestAnimationFrame = (callback) => window.setTimeout(callback, 16);
  window.cancelAnimationFrame = window.clearTimeout;
  window.matchMedia = () => ({ matches: reducedMotion });
  const mountTarget = document.createElement("div");
  documentElement.append(mountTarget);
  return { document, window, documentElement, mountTarget, documentListeners, documentListenerOptions, windowListeners, timers,
    setReducedMotion(value) { reducedMotion = value; },
    runTimers() { for (const { callback } of [...timers.values()]) callback(); timers.clear(); } };
}

function drawerHost(harness) {
  return harness.documentElement.children.filter((node) => node.id === "bilayer-settings-drawer").at(-1) ?? null;
}

function drawerFrame(host) {
  return host ? host.shadow.children[1].children[0] : null;
}

const SELECT = "BILAYER_SETTINGS_DRAWER_SELECT";
const CLOSE = "BILAYER_SETTINGS_DRAWER_CLOSE";
const READY = "BILAYER_SETTINGS_DRAWER_READY";
const APPEARANCE = "BILAYER_SETTINGS_DRAWER_APPEARANCE_STATE";
const ORIGIN = "safari-web-extension://bilayer-id";
const AUTHORIZED = `${ORIGIN}/settings.html?drawer=1&tab=ai#once-token`;

function fire(type, map, event) {
  for (const listener of [...(map.get(type) ?? [])]) listener(event);
}

function frameMessage(harness, frame, type, overrides = {}) {
  fire("message", harness.windowListeners, {
    data: { type }, origin: ORIGIN, source: frame.contentWindow, isTrusted: true, ...overrides,
  });
}

test("首次打开在窗口根内建 closed shadow 与右侧浮动 iframe，授权 URL 原样保留", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const closeEvents = [];
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: (tab) => `${AUTHORIZED.replace("tab=ai", `tab=${tab ?? "ai"}`)}`,
    pageWindow: harness.window,
    pageDocument: harness.document,
    onClose: () => closeEvents.push("close")
  });

  drawer.open("ai");

  const host = drawerHost(harness);
  assert.equal(host.parentElement, harness.documentElement);
  assert.equal(host.shadowInit.mode, "closed");
  assert.equal(host.style.position, "fixed");
  assert.equal(host.style.inset, "16px 16px 16px auto");
  assert.equal(host.style.width, "490px");
  assert.equal(host.style.pointerEvents, "none", "no backdrop blocks the player");

  const style = host.shadow.children[0];
  assert.match(style.textContent, /border-radius: 16px/);
  assert.match(style.textContent, /prefers-reduced-motion: reduce/);
  assert.match(style.textContent, /--drawer-slide: 24px/);
  assert.match(style.textContent, /@media \(max-width: 980px\) \{ \.sheet \{ --drawer-slide: 100%;/);
  assert.match(style.textContent, /bilayer-settings-drawer-out/);

  const frame = drawerFrame(host);
  assert.equal(frame.src, AUTHORIZED, "authorized query and one-time hash are not rebuilt");
  assert.equal(frame.attributes.allow, "clipboard-write", "diagnostic copy is delegated without sandbox");
  assert.equal(host.shadow.children[1].attributes.role, "dialog");
  assert.equal(frame.focused?.preventScroll, true, "opening focuses the panel");
  assert.equal(harness.document.body.style.position, undefined, "host body styles are untouched");
  assert.equal(drawer.isOpen, true);
  assert.deepEqual(closeEvents, []);
});

test("重复打开不重建 iframe，load 前后都只发 SELECT 并带新授权 URL", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  let token = 0;
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: (tab) => `safari-web-extension://bilayer-id/settings.html?drawer=1&tab=${tab ?? "ai"}#token-${++token}`,
    pageWindow: harness.window,
    pageDocument: harness.document
  });

  drawer.open("ai");
  const host = drawerHost(harness);
  const frame = drawerFrame(host);
  const source = frame.src;

  drawer.open("data");
  assert.equal(drawerHost(harness), host, "same host");
  assert.equal(drawerFrame(host), frame, "same iframe, drafts survive");
  assert.equal(frame.src, source, "no reload for a group switch");
  assert.deepEqual(frame.posted, [], "messages before load are queued");

  frame.dispatch("load");
  assert.equal(frame.posted.length, 1);
  assert.equal(frame.posted[0].message.type, SELECT);
  assert.equal(frame.posted[0].message.tab, "data");
  assert.equal(frame.posted[0].message.url,
    "safari-web-extension://bilayer-id/settings.html?drawer=1&tab=data#token-2");
  assert.equal(frame.posted[0].targetOrigin, "safari-web-extension://bilayer-id",
    "custom-scheme origin is derived without wildcard");

  drawer.open("appearance");
  assert.equal(frame.posted.length, 2);
  assert.equal(frame.posted[1].message.tab, "appearance");
  assert.equal(frame.posted[1].message.type, SELECT);

  // load 先送旧版设置页，新版异步挂载后 READY 补发最新一组。
  frameMessage(harness, frame, READY, { origin: "https://host.example" });
  frameMessage(harness, frame, READY, { source: {} });
  frameMessage(harness, frame, READY, { isTrusted: false });
  assert.equal(frame.posted.length, 2);
  frameMessage(harness, frame, READY);
  assert.equal(frame.posted.length, 3);
  assert.equal(frame.posted[2].message.url, `${ORIGIN}/settings.html?drawer=1&tab=appearance#token-3`);
  frameMessage(harness, frame, READY);
  assert.equal(frame.posted.length, 3, "duplicate READY does not replay navigation");
});

test("优先使用播放器旁空白，仅避让交叠区域，关闭释放监听和帧任务", () => {
  const harness = createHarness();
  const { window, document, windowListeners, timers } = harness;
  const { modules } = drawerGraph.run({ document, window });
  const player = { left: 80, top: 120, width: 900, height: 500 };
  const insets = [];
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED, pageWindow: window, pageDocument: document,
    getPlayerBounds: () => player, onInsetChange: (right) => insets.push(right)
  });
  drawer.open("ai");
  const host = drawerHost(harness);
  assert.equal(host.style.width, "428px");
  assert.deepEqual(insets, []);
  player.width = 1220;
  drawer.refreshLayout();
  assert.equal(host.style.width, "360px");
  assert.deepEqual(insets, [236]);
  player.top = 950;
  fire("scroll", windowListeners, {});
  fire("scroll", windowListeners, {});
  assert.equal(timers.size, 1);
  harness.runTimers();
  assert.deepEqual(insets, [236, 0]);
  player.top = 120;
  window.innerWidth = 390;
  window.innerHeight = 840;
  fire("resize", windowListeners, {});
  harness.runTimers();
  assert.equal(host.style.width, "390px");
  assert.equal(host.style.inset, "386px 0px 0px auto");
  assert.equal(host.attributes["data-layout"], "bottom");
  assert.deepEqual(insets, [236, 0]);
  window.innerWidth = 1300;
  drawer.refreshLayout();
  assert.equal(host.attributes["data-layout"], "floating");
  assert.equal(host.style.width, "432px");
  assert.deepEqual(insets, [236, 0, 448]);
  fire("scroll", windowListeners, {});
  drawer.dispose();
  assert.deepEqual(insets, [236, 0, 448, 0]);
  assert.equal(timers.size, 0);
  for (const type of ["scroll", "resize"]) assert.equal(windowListeners.get(type).length, 0);
});

function mountDrawer() {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const closeEvents = [];
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    pageWindow: harness.window,
    pageDocument: harness.document,
    onClose: () => closeEvents.push("close")
  });
  return { harness, closeEvents, drawer };
}

test("关闭消息只接受精确 source 与扩展 origin，归焦后调用 onClose 一次", () => {
  const { harness, closeEvents, drawer } = mountDrawer();
  const button = harness.document.createElement("button");
  harness.documentElement.append(button);
  harness.document.activeElement = button;

  drawer.open("ai");
  const frame = drawerFrame(drawerHost(harness));
  const message = (data, overrides = {}) => ({ source: frame.contentWindow, origin: "safari-web-extension://bilayer-id", data, ...overrides });

  fire("message", harness.windowListeners, message({ type: CLOSE }, { origin: "null" }));
  fire("message", harness.windowListeners, message({ type: CLOSE }, { source: {} }));
  fire("message", harness.windowListeners, message({ type: "BILAYER_SETTINGS_DRAWER_OTHER" }));
  assert.equal(drawer.isOpen, true, "untrusted or unknown messages are ignored");

  fire("message", harness.windowListeners, message({ type: CLOSE }));
  assert.equal(drawer.isOpen, false);
  const closingHost = drawerHost(harness);
  assert.equal(closingHost.attributes["data-state"], "closing");
  assert.equal(closingHost.parentElement, harness.documentElement, "host stays mounted until exit completes");
  closingHost.shadow.children[1].dispatch("animationend", { animationName: "bilayer-settings-drawer-out" });
  assert.equal(drawerHost(harness), null);
  assert.equal(harness.timers.size, 0, "animation completion cancels the fallback timer");
  assert.equal(harness.document.activeElement, button, "focus returns to the invoking element");
  assert.deepEqual(closeEvents, ["close"]);
});
test("keyboard CLOSE with an exact frame source and extension origin closes immediately", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const closeEvents = [];
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    pageWindow: harness.window,
    pageDocument: harness.document,
    onClose: () => closeEvents.push("close"),
  });
  drawer.open("ai");
  const host = drawerHost(harness);
  const frame = drawerFrame(host);
  fire("message", harness.windowListeners, {
    source: frame.contentWindow,
    origin: "safari-web-extension://bilayer-id",
    data: { type: CLOSE, inputMode: "keyboard" },
  });

  assert.equal(drawer.isOpen, false);
  assert.equal(host.parentElement, null);
  assert.equal(harness.timers.size, 0);
  assert.deepEqual(closeEvents, ["close"]);
  assert.equal((harness.windowListeners.get("message") ?? []).length, 0);
});

test("close button uses immediate keyboard timing and bounded inert pointer exit", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    closeLabel: () => "Close",
    pageWindow: harness.window,
    pageDocument: harness.document,
  });
  drawer.open("ai");
  const keyboardHost = drawerHost(harness);
  keyboardHost.shadow.children[1].children[1].dispatch("click", { detail: 0 });
  assert.equal(keyboardHost.parentElement, null);
  assert.equal(harness.timers.size, 0);

  drawer.open("ai");
  const pointerHost = drawerHost(harness);
  pointerHost.shadow.children[1].children[1].dispatch("click", { detail: 1 });
  assert.equal(pointerHost.attributes["data-state"], "closing");
  assert.equal(pointerHost.attributes["aria-hidden"], "true");
  assert.equal(pointerHost.attributes.inert, "");
  assert.equal(harness.timers.size, 1);
});

test("退出动画兜底、快速重开与重复 close 不会移除新 host", () => {
  const { harness, closeEvents, drawer } = mountDrawer();
  drawer.open("ai");
  const oldHost = drawerHost(harness);
  const oldSheet = oldHost.shadow.children[1];
  const oldFrame = drawerFrame(oldHost);
  drawer.close();
  drawer.close();
  assert.equal(oldHost.attributes["data-state"], "closing");
  assert.equal(harness.timers.size, 1, "only one fallback timer is active");

  drawer.open("data");
  const newHost = drawerHost(harness);
  assert.notEqual(newHost, oldHost);
  const newFrame = drawerFrame(newHost);
  drawer.open("appearance");
  oldFrame.dispatch("load");
  frameMessage(harness, oldFrame, READY);
  frameMessage(harness, oldFrame, CLOSE);
  assert.equal(newFrame.posted.length, 0, "old iframe cannot deliver or close the new drawer");
  frameMessage(harness, newFrame, READY);
  assert.equal(newFrame.posted[0].message.tab, "appearance");
  oldSheet.dispatch("animationend", { animationName: "bilayer-settings-drawer-in" });
  assert.equal(drawerHost(harness), newHost, "unrelated animation cannot remove the current host");
  harness.runTimers();
  assert.equal(oldHost.parentElement, null, "fallback removes the old host");
  assert.equal(drawerHost(harness), newHost, "old completion leaves reopened host intact");
  assert.deepEqual(closeEvents, ["close"]);
});

test("减少动态效果时同步关闭，dispose 会同步清理正在退场的 host", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    pageWindow: harness.window,
    pageDocument: harness.document
  });
  harness.setReducedMotion(true);
  drawer.open("ai");
  const reducedHost = drawerHost(harness);
  drawer.close();
  assert.equal(reducedHost.parentElement, null);
  assert.equal(harness.timers.size, 0, "reduced motion does not schedule a wait");

  harness.setReducedMotion(false);
  drawer.open("ai");
  const disposingHost = drawerHost(harness);
  drawer.close();
  assert.equal(disposingHost.attributes["data-state"], "closing");
  drawer.dispose();
  assert.equal(disposingHost.parentElement, null, "dispose synchronously removes an exiting host");
  assert.equal(harness.timers.size, 0, "dispose clears the exit fallback");
});

 test("Escape 排除可编辑目标与 defaultPrevented，捕获处理并阻止先退出全屏", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    pageWindow: harness.window,
    pageDocument: harness.document
  });
  drawer.open("ai");
  const listener = harness.documentListeners.get("keydown")[0];
  assert.equal(harness.documentListenerOptions.get(listener), true, "Escape listener runs in capture phase");

  const keydown = (target, extra = {}) => {
    const event = { key: "Escape", defaultPrevented: false, target, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }, ...extra };
    fire("keydown", harness.documentListeners, event);
    return event;
  };

  const input = harness.document.createElement("input");
  assert.equal(keydown(input).propagationStopped, false);
  assert.equal(keydown(harness.document.body, { defaultPrevented: true }).propagationStopped, false);
  assert.equal(drawer.isOpen, true);

  const handled = keydown(harness.document.body);
  assert.equal(handled.defaultPrevented, true);
  assert.equal(handled.propagationStopped, true);
  assert.equal(drawer.isOpen, false);
  assert.equal(drawerHost(harness), null, "Escape removes the host without delayed exit");
  assert.equal(harness.timers.size, 0, "keyboard Escape schedules no exit wait");
});
test("restore callback returns focus to the actual opener inside a closed ShadowRoot", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const closedHost = harness.document.createElement("video-player");
  harness.documentElement.append(closedHost);
  const closedRoot = closedHost.attachShadow({ mode: "closed" });
  const opener = harness.document.createElement("button");
  closedRoot.append(opener);
  harness.document.activeElement = closedHost;
  let restores = 0;
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: () => AUTHORIZED,
    pageWindow: harness.window,
    pageDocument: harness.document,
    restoreFocus(activeHost) {
      assert.equal(activeHost, closedHost, "the document exposes only the closed-root host");
      restores += 1;
      opener.focus({ preventScroll: true });
      return true;
    },
  });
  drawer.open("ai");
  drawer.close();
  assert.equal(harness.document.activeElement, opener);
  assert.equal(opener.focused?.preventScroll, true);
  assert.equal(restores, 1);
});

test("支持原子移动时全屏进出保留 iframe 文档与内部焦点，且无需重新握手", () => {
  const { harness, closeEvents, drawer } = mountDrawer();
  drawer.open("ai");
  const host = drawerHost(harness);
  const frame = drawerFrame(host);
  const frameWindow = frame.contentWindow;
  frameMessage(harness, frame, READY);
  host.shadow.activeElement = frame;
  const fullscreenRoot = harness.document.createElement("div");
  harness.documentElement.append(fullscreenRoot);
  fullscreenRoot.append(harness.mountTarget);
  for (const root of [fullscreenRoot, harness.documentElement]) {
    root.append = () => assert.fail("append would discard the live iframe document");
    root.moveBefore = (node, before) => {
      assert.equal(before, null);
      FakeElement.prototype.append.call(root, node);
    };
  }
  for (const target of [fullscreenRoot, fullscreenRoot, null]) {
    harness.document.fullscreenElement = target;
    fire("fullscreenchange", harness.documentListeners, {});
    assert.equal(host.parentElement, target ?? harness.documentElement);
    assert.equal(host.style.position, target ? "absolute" : "fixed");
    assert.equal(frame.contentWindow, frameWindow);
    assert.equal(host.shadow.activeElement, frame);
  }
  drawer.open("data");
  assert.equal(frame.posted.at(-1).message.tab, "data", "selection still reaches the same document");
  assert.deepEqual(closeEvents, []);
});

test("旧浏览器全屏重载最近的授权 URL，丢弃旧来源并补发设置消息", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  let token = 0;
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: (tab) => `${ORIGIN}/settings.html?drawer=1&tab=${tab}#token-${++token}`,
    pageWindow: harness.window,
    pageDocument: harness.document,
  });
  drawer.open("ai");
  const host = drawerHost(harness);
  const frame = drawerFrame(host);
  const oldWindow = frame.contentWindow;
  frameMessage(harness, frame, READY);
  drawer.open("appearance");
  drawer.setAppearanceState({ active: true, role: "secondary" });

  const fullscreenRoot = harness.document.createElement("div");
  harness.documentElement.append(fullscreenRoot);
  host.shadow.activeElement = frame;
  fullscreenRoot.append = (node) => {
    assert.equal(node.parentElement, null, "write the fallback src while the iframe is detached");
    assert.equal(frame.src, `${ORIGIN}/settings.html?drawer=1&tab=appearance#token-2`);
    frame.contentWindow = { ...oldWindow };
    frame.posted.length = 0;
    frame.focused = null;
    FakeElement.prototype.append.call(fullscreenRoot, node);
  };
  harness.document.webkitFullscreenElement = fullscreenRoot;
  fire("webkitfullscreenchange", harness.documentListeners, {});
  assert.equal(host.parentElement, fullscreenRoot);
  assert.equal(drawerFrame(host), frame);
  assert.equal(frame.focused?.preventScroll, true);
  drawer.open("data");
  frameMessage(harness, frame, READY, { source: oldWindow });
  frameMessage(harness, frame, CLOSE, { source: oldWindow });
  assert.equal(drawer.isOpen, true);
  assert.deepEqual(frame.posted, []);
  frameMessage(harness, frame, READY);
  assert.deepEqual(frame.posted.map(({ message }) => message.type), [SELECT, APPEARANCE]);
  assert.equal(frame.posted[0].message.url, `${ORIGIN}/settings.html?drawer=1&tab=data#token-3`);
  assert.equal(frame.posted[1].message.role, "secondary");
  frame.dispatch("load");
  assert.equal(frame.posted.length, 2, "load after READY does not replay messages");
});

test("dispose 终态：卸载界面、调用一次 onClose，此后 open / close 都是空操作", () => {
  const { harness, closeEvents, drawer } = mountDrawer();

  drawer.open("ai");
  drawer.dispose();
  assert.equal(drawer.isOpen, false);
  assert.equal(drawerHost(harness), null);
  assert.deepEqual(closeEvents, ["close"]);
  assert.equal((harness.documentListeners.get("keydown") ?? []).length, 0, "parent listeners released");
  assert.equal((harness.windowListeners.get("message") ?? []).length, 0);

  drawer.open("data");
  drawer.close();
  assert.equal(drawer.isOpen, false);
  assert.equal(drawerHost(harness), null);
  assert.deepEqual(closeEvents, ["close"], "terminal state never closes twice");
});

test("拒绝非扩展协议或空 URL，不创建 host", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });

  for (const url of ["https://example.com/settings.html", "", "not a url"]) {
    const drawer = modules.drawer.createSettingsDrawer({
      getUrl: () => url,
      pageWindow: harness.window,
      pageDocument: harness.document
    });
    drawer.open("ai");
    assert.equal(drawer.isOpen, false, url);
    assert.equal(drawerHost(harness), null, url);
  }

  const throwing = modules.drawer.createSettingsDrawer({
    getUrl: () => { throw new Error("not authorized"); },
    pageWindow: harness.window,
    pageDocument: harness.document
  });
  throwing.open("ai");
  assert.equal(throwing.isOpen, false);
});

test("抽屉外观入口只接受精确 source+origin，状态同步回 iframe", () => {
  const harness = createHarness();
  const { modules } = drawerGraph.run({ document: harness.document, window: harness.window });
  const actions = [];
  const drawer = modules.drawer.createSettingsDrawer({
    getUrl: (tab) => AUTHORIZED.replace("tab=ai", `tab=${tab ?? "appearance"}`),
    pageWindow: harness.window,
    pageDocument: harness.document,
    onAppearanceEdit: (action) => actions.push(action),
  });
  drawer.open("appearance");
  const host = drawerHost(harness);
  const frame = drawerFrame(host);
  frame.dispatch("load");

  const post = (data, overrides = {}) => fire("message", harness.windowListeners, {
    source: frame.contentWindow,
    origin: "safari-web-extension://bilayer-id",
    data,
    ...overrides,
  });
  post({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "enter", role: "secondary" });
  post({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "role", role: "primary" });
  post({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "role", role: "tertiary" });
  post({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "exit", role: "primary" },
    { source: {} });
  post({ type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_EDIT", action: "exit" },
    { origin: "https://attacker.example" });
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [
    { action: "enter", role: "secondary" },
    { action: "role", role: "primary" },
  ]);

  drawer.setAppearanceState({ active: true, role: "secondary" });
  const state = frame.posted.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), {
    message: { type: "BILAYER_SETTINGS_DRAWER_APPEARANCE_STATE", active: true, role: "secondary" },
    targetOrigin: "safari-web-extension://bilayer-id",
  });
});
