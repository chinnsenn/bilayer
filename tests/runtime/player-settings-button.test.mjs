// [INPUT]: 依赖播放器设置按钮、TED 控制栏策略与快捷菜单桩。
// [OUTPUT]: 覆盖站点接管、焦点往返、键盘开合与图标测量。
// [POS]: 控制栏插槽生命周期的离线回归用例。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const root = new URL("../../extension/src/", import.meta.url);
// 菜单面板属于 ui 测试域：这里只复现 createPlayerQuickMenu 的合同（开合、aria-expanded、调用记录）。
const buttonGraph = await prepareModuleGraph({
  modules: { button: new URL("content/playerSettingsButton.ts", root), ted: new URL("content/tedPlayer.ts", root) },
  stubs: [{
    specifier: "../../../ui/src/player-menu/controller",
    code: "export function createPlayerQuickMenu(options) { return globalThis.__createPlayerQuickMenu(options); }\n"
  }]
});

class FakeElement {
  constructor(tagName, document) {
    this.tagName = tagName;
    this.ownerDocument = document;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this.parentElement = null;
    this.id = "";
    this.type = "";
    this.title = "";
    this.rect = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 };
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument.documentElement;
  }
  append(...children) { for (const child of children) this.insertBefore(child, null); }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    if (child.parentElement) child.parentElement.removeChild(child);
    const index = before ? this.children.indexOf(before) : -1;
    if (before && index < 0) throw new Error("insertBefore target is not a child");
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    child.parentElement = this;
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
    return child;
  }
  remove() { this.parentElement?.removeChild(this); }
  contains(node) { return node === this || this.descendants().includes(node); }
  focus(options) { this.focusOptions = options; this.ownerDocument.activeElement = this; }
  getBoundingClientRect() { return { ...this.rect, x: this.rect.left, y: this.rect.top }; }
  get nextElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  querySelector(selector) {
    const wanted = selector.split(",").map((value) => value.trim());
    return this.descendants().find((node) => wanted.some((item) => node.matchesSelector(item))) ?? null;
  }
  matchesSelector(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    return this.selectors?.includes(selector) ?? false;
  }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== callback));
  }
  dispatch(type, { key = "", matchesFocusVisible = true, target = this } = {}) {
    const event = { type, key, target, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; } };
    if (type === "focus") this.matches = (selector) => selector === ":focus-visible" && matchesFocusVisible;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }
}

class FakeDocument {
  constructor() {
    this.listeners = new Map();
    this.documentElement = new FakeElement("html", this);
    this.activeElement = null;
  }
  createElement(tagName) { return new FakeElement(tagName, this); }
  querySelector(selector) {
    const roots = [this.documentElement, ...this.documentElement.descendants()];
    const wanted = selector.split(",").map((value) => value.trim());
    return roots.find((node) => wanted.some((item) => node.matchesSelector(item))) ?? null;
  }
  querySelectorAll(selector) {
    const roots = [this.documentElement, ...this.documentElement.descendants()];
    const wanted = selector.split(",").map((value) => value.trim());
    return roots.filter((node) => wanted.some((item) => node.matchesSelector(item)));
  }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== callback));
  }
}

function makeButtonHarness({ siteId = "youtube", nativeMenu = null, menuStatus, subtitleAvailability = "available", orphans = null } = {}) {
  const pageDocument = new FakeDocument();
  const pageWindow = { location: { href: "https://www.youtube.com/watch?v=abcdefghijk" }, innerWidth: 1000, innerHeight: 700,
    listeners: new Map(), getComputedStyle: (element) => ({ color: element.computedColor ?? "" }),
    addEventListener(type, callback) { this.listeners.set(type, callback); },
    removeEventListener(type, callback) { if (this.listeners.get(type) === callback) this.listeners.delete(type); } };
  // 详细设置请求由 content 注入：这里只记录调用并回放用例给的结果，传输层由 content 测试覆盖。
  const messages = [];
  const responses = [];
  const openSettings = (tab) => {
    messages.push(tab ? { type: "BILAYER_OPEN_SETTINGS", tab } : { type: "BILAYER_OPEN_SETTINGS" });
    const next = responses.shift() ?? { ok: true, reused: true };
    if (next.error) return Promise.reject(new Error(next.error));
    return Promise.resolve(next.response ?? { ok: true, reused: false });
  };
  const playerRoot = new FakeElement("div", pageDocument);
  pageDocument.documentElement.append(playerRoot);
  const video = new FakeElement("video", pageDocument);
  playerRoot.append(video);
  let targetHost = new FakeElement("div", pageDocument);
  playerRoot.append(targetHost);
  // 重装扩展后旧 content script 可能留下同 ID 节点：模拟它们在页面里已经存在。
  const orphanSlot = new FakeElement("span", pageDocument);
  orphanSlot.id = "bilayer-player-settings-slot";
  const orphanButton = new FakeElement("button", pageDocument);
  orphanButton.id = "bilayer-player-settings-button";
  orphanSlot.append(orphanButton);
  if (orphans) playerRoot.append(orphanSlot);
  let actionResult = true;
  const actions = [];
  const menuCalls = [];
  const menuFocusRequests = [];
  let menuOptions = null;
  const state = { settings: { enabled: true }, tracks: [], session: {}, subtitleAvailability,
    providerReadiness: { configured: true } };
  const onAction = (action) => { actions.push(action); return actionResult; };
  const nativeAnchor = new FakeElement("button", pageDocument);
  nativeAnchor.id = "native-anchor";
  nativeAnchor.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  targetHost.append(nativeAnchor);

  let active = true;
  const controlListeners = [];
  let takeover = true;
  let controlDisposers = 0;
  const controls = {
    getMount: () => (active ? { host: targetHost, before: targetHost.children.find((node) => node.id === "native-spacer")
      ?? targetHost.children.find((node) => node.id === "native-anchor") ?? null } : null),
    getAnchor: () => (nativeAnchor.isConnected ? nativeAnchor : null),
    observe(listener) {
      controlListeners.push(listener);
      listener();
      return () => {
        controlDisposers += 1;
        const index = controlListeners.indexOf(listener);
        if (index >= 0) controlListeners.splice(index, 1);
      };
    }
  };
  const adapter = {
    siteId,
    mediaContext: () => ({ active, isPlaybackPage: true, contextKey: active ? "youtube:abcdefghijk" : "" }),
    findVideo: () => video,
    geometry: { coordinateSpace: "player", getMountTarget: () => playerRoot, getFrame: () => ({}), observe: () => () => {} },
    controls,
    ...(nativeMenu ? { nativeMenu } : {})
  };
  let status = menuStatus ?? "unavailable";
  // 桩菜单：只复现合同的开合与 aria-expanded 语义，记录调用，真实面板另行验证
  const createPlayerQuickMenu = (options) => {
    menuOptions = options;
    let opened = false;
    const menu = {
      open(focus) {
        menuFocusRequests.push(focus);
        if (opened) return focus === "second";
        opened = true;
        options.getButton?.()?.setAttribute("aria-expanded", "true");
        menuCalls.push("open");
        return true;
      },
      close() { if (!opened) return false; opened = false; options.getButton?.()?.setAttribute("aria-expanded", "false"); menuCalls.push("close"); return true; },
      toggle() { if (opened) menu.close(); else menu.open(); },
      refresh() { menuCalls.push("refresh"); },
      update() { menuCalls.push("update"); },
      dispose() { menuCalls.push("dispose"); },
      get opened() { return opened; }
    };
    return Object.freeze(menu);
  };
  const { modules } = buttonGraph.run({
    window: { location: pageWindow.location, addEventListener() {}, removeEventListener() {} },
    document: pageDocument, __createPlayerQuickMenu: createPlayerQuickMenu
  });
  if (siteId === "ted") adapter.controlsBehavior = modules.ted.TED_CONTROLS_BEHAVIOR;
  const created = modules.button.createPlayerSettingsButton({ adapter, openSettings, pageWindow, pageDocument,
    iconUrl: "chrome-extension://self/icons/icon-128.png",
    getState: () => state, onAction,
    isTakeoverActive: () => takeover && state.settings.enabled,
    ...(nativeMenu ? { getNativeMenuStatus: () => status } : {}) });
  const first = created;
  const second = modules.button.createPlayerSettingsButton({ adapter, openSettings, pageWindow, pageDocument,
    iconUrl: "chrome-extension://self/icons/icon-128.png",
    getState: () => state, onAction });
  const currentButton = () => [targetHost, ...pageDocument.documentElement.descendants()]
    .flatMap((node) => node.children ?? []).find((node) => node.id === "bilayer-player-settings-button") ??
    pageDocument.querySelector("#bilayer-player-settings-button");
  // 闭包内共享：controls.observe 的监听器只在 adapter 真正通知时触发
  const notifyControls = () => { for (const listener of controlListeners) listener(); };
  return {
    adapter, pageDocument, pageWindow, openSettings, messages, responses, first, second, currentButton,
    orphanSlot, orphanButton,
    actions, state, targetHost, nativeAnchor, menuCalls, controlListeners,
    menuFocusRequests,
    controlDisposers: () => controlDisposers,
    menuOptions: () => menuOptions,
    setMenuStatus(value) { status = value; },
    setActionResult(value) { actionResult = value; },
    setActive(value) { active = value; notifyControls(); },
    setTakeover(value) { takeover = value; created.update(); },
    notifyControls,
    replaceHost() {
      targetHost.remove();
      targetHost = new FakeElement("div", pageDocument);
      playerRoot.append(targetHost);
      nativeAnchor.remove();
      targetHost.append(nativeAnchor);
      notifyControls();
    },
    addMeasuredAnchor({ width, height, icon, color }) {
      nativeAnchor.rect = { left: 0, top: 0, right: width, bottom: height, width, height };
      nativeAnchor.computedColor = color;
      if (icon !== undefined) {
        const svg = nativeAnchor.children.find((node) => node.tagName === "svg") ?? new FakeElement("svg", pageDocument);
        svg.selectors = ["svg"];
        svg.rect = { left: 0, top: 0, right: icon, bottom: icon, width: icon, height: icon };
        if (!svg.parentElement) nativeAnchor.append(svg);
      }
      notifyControls();
      return nativeAnchor;
    }
  };
}

test("the button renders the official image, toggles the menu and forwards the menu options", () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  assert.equal(harness.first, harness.second, "one controller per document");
  assert.equal(button.tagName, "button");
  assert.equal(button.type, "button");
  assert.equal(button.title, "Bilayer quick settings");
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  assert.equal(button.attributes["aria-pressed"], undefined);
  const glyph = button.children[0];
  assert.equal(glyph.tagName, "img");
  assert.equal(glyph.src, "chrome-extension://self/icons/icon-128.png");
  assert.equal(glyph.alt, "");
  assert.equal(glyph.draggable, false);
  assert.equal(glyph.attributes["aria-hidden"], "true");
  assert.equal(glyph.style.objectFit, "contain");

  const options = harness.menuOptions();
  assert.equal(options.getButton(), button, "the glyph is the focus-return target");
  assert.equal(options.getAnchor(), button, "with a glyph mounted the glyph is the geometry anchor");
  assert.equal(options.adapter, harness.adapter, "the menu reads only adapter geometry/controls");
  assert.equal(options.getState(), harness.state);

  const click = button.dispatch("click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(click.propagationStopped, true);
  assert.equal(button.attributes["aria-expanded"], "true");
  assert.equal(harness.messages.length, 0, "opening the menu does not request the full settings page");
  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "false");

  const keydown = button.dispatch("keydown", { key: "Enter" });
  assert.equal(keydown.propagationStopped, true);
  assert.equal(keydown.defaultPrevented, false, "native button keyboard activation remains intact");
  button.dispatch("focus");
  assert.match(button.style.outline, /solid/);
  harness.first.dispose();
});

test("YouTube phase-four entry hides the native CC without a pressed state", () => {
  const h = makeButtonHarness();
  const button = h.currentButton();
  const slot = button.parentElement;
  assert.equal(button.attributes["aria-pressed"], undefined, "入口不是显示开关");
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  const style = slot.children.find((node) => node.tagName === "style");
  assert.match(style.textContent, /\.ytp-subtitles-button\{display:none!important\}/);
  assert.equal(slot.nextElementSibling, h.nativeAnchor, "入口占 CC 原位");
  h.first.dispose();
});

test("TED takes keyboard focus from the nested CC, opens the panel and returns focus on release", () => {
  const h = makeButtonHarness({ siteId: "ted" });
  h.setTakeover(false);
  h.nativeAnchor.tagName = "div";
  const cc = h.pageDocument.createElement("button");
  cc.selectors = ["button"];
  h.nativeAnchor.append(cc);
  h.addMeasuredAnchor({ width: 0, height: 0, icon: 0 });
  const settings = h.pageDocument.createElement("button");
  settings.rect = { width: 42, height: 40 };
  const svg = h.pageDocument.createElement("svg");
  svg.selectors = ["svg"];
  svg.rect = { width: 22, height: 22 };
  settings.append(svg);
  h.targetHost.append(settings);
  cc.focus();
  h.setTakeover(true);
  const button = h.currentButton();
  assert.equal(h.pageDocument.activeElement, button);
  assert.equal(button.parentElement.nextElementSibling, h.nativeAnchor);
  assert.equal(button.style.width, "42px");
  assert.equal(button.children[0].style.width, "22px");
  assert.equal(button.attributes["aria-haspopup"], "dialog");
  for (const key of ["Enter", " "]) {
    const event = button.dispatch("keydown", { key });
    assert.equal(event.propagationStopped, true);
    assert.equal(event.defaultPrevented, false);
    button.dispatch("click");
    assert.equal(button.attributes["aria-expanded"], "true");
    button.dispatch("click");
  }
  assert.deepEqual(h.actions, []);
  h.state.session.subtitlesVisible = false;
  h.first.update();
  assert.equal(h.currentButton(), button, "keep the panel available to turn captions back on");
  h.setTakeover(false);
  assert.equal(h.pageDocument.activeElement, cc);
  assert.equal(h.currentButton(), null);
  assert.equal(settings.isConnected, true);
  h.first.dispose();
});

test("YouTube takeover removes its entry and restores native focus when disabled", () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  button.focus();
  harness.state.settings.enabled = false;
  harness.first.update();
  assert.equal(button.isConnected, false);
  assert.equal(harness.pageDocument.activeElement, harness.nativeAnchor);
  harness.state.settings.enabled = true;
  harness.first.update();
  assert.equal(harness.currentButton(), button);
  assert.equal(button.isConnected, true);
  harness.first.dispose();
});

test("YouTube permission gates remove the entry without changing the host", () => {
  const h = makeButtonHarness();
  const native = h.nativeAnchor;
  native.setAttribute("aria-label", "Native subtitles");
  native.setAttribute("aria-pressed", "false");
  native.setAttribute("tabindex", "0");
  h.setTakeover(false);
  assert.equal(h.currentButton(), null);
  h.setTakeover(true);
  assert.ok(h.currentButton());
  assert.equal(native.attributes["aria-label"], "Native subtitles");
  assert.equal(native.attributes["aria-pressed"], "false");
  assert.equal(native.attributes.tabindex, "0");
  h.first.dispose();
});

test("YouTube Enter and Space keep native activation and their click only opens the panel", () => {
  const h = makeButtonHarness();
  const button = h.currentButton();
  for (const key of ["Enter", " "]) {
    const event = button.dispatch("keydown", { key });
    assert.equal(event.propagationStopped, true);
    assert.equal(event.defaultPrevented, false);
    button.dispatch("click");
    assert.equal(button.attributes["aria-expanded"], "true");
    assert.equal(button.attributes["aria-pressed"], undefined);
    assert.deepEqual(h.actions, []);
    button.dispatch("click");
  }
  h.first.dispose();
});

test("YouTube opens the quick menu even when the native menu column is mounted", () => {
  const nativeMenu = { observe: () => ({ status: "mounted", update() {}, dispose() {} }), close() {} };
  const h = makeButtonHarness({ siteId: "youtube", nativeMenu, menuStatus: "mounted" });
  h.state.session.subtitlesVisible = true;
  h.first.update();
  const button = h.currentButton();
  assert.ok(button, "CC-slot button stays mounted with YouTube native menu");
  assert.equal(button.title, "Bilayer quick settings");
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  assert.equal(button.attributes["aria-pressed"], undefined);
  assert.equal(button.attributes["aria-haspopup"], "dialog");
  assert.equal(button.attributes["aria-expanded"], "false");
  assert.equal(button.style.boxShadow, "none");
  assert.equal(button.children[0].style.opacity, "1");
  assert.equal(h.menuOptions().getButton(), button, "quick menu button owns dialog aria-expanded");
  assert.equal(h.menuOptions().getAnchor(), button);

  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "true");
  assert.deepEqual(h.actions, []);
  assert.equal(h.menuCalls.includes("open"), true);
  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "false");

  for (const key of ["Enter", " "]) {
    const event = button.dispatch("keydown", { key });
    assert.equal(event.propagationStopped, true);
    assert.equal(event.defaultPrevented, false);
    button.dispatch("click");
    assert.equal(button.attributes["aria-expanded"], "true");
    assert.deepEqual(h.actions, []);
    button.dispatch("click");
  }
  h.first.dispose();
});

test("YouTube keeps quick-menu behavior after sticky fallback or unavailable native menu", () => {
  const nativeMenu = { observe: () => ({ status: "mounted", update() {}, dispose() {} }), close() {} };
  const h = makeButtonHarness({ siteId: "youtube", nativeMenu, menuStatus: "mounted" });
  const button = h.currentButton();
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  assert.equal(button.attributes["aria-pressed"], undefined);
  assert.equal(button.attributes["aria-haspopup"], "dialog");

  h.setMenuStatus("unavailable");
  h.first.update();
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  assert.equal(button.attributes["aria-pressed"], undefined);
  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "true");
  assert.deepEqual(h.actions, []);
  button.dispatch("click");

  h.first.enableGlyphFallback();
  h.setMenuStatus("mounted");
  h.first.update();
  assert.equal(button.attributes["aria-label"], "Bilayer quick settings");
  assert.equal(button.attributes["aria-pressed"], undefined);
  h.first.dispose();
});

test("measureNeighbor uses SVG painted ink size for padded icons and falls back cleanly without getBBox", () => {
  const h = makeButtonHarness();
  const button = h.currentButton();
  const anchor = h.addMeasuredAnchor({ width: 48, height: 40, icon: 40, color: "rgb(240, 240, 240)" });
  const svg = anchor.children.find((node) => node.tagName === "svg");
  svg.attributes.viewBox = "0 0 36 36";
  svg.getAttribute = (name) => svg.attributes[name] ?? null;
  svg.getBBox = () => ({ x: 8, y: 8, width: 20, height: 20 });
  h.notifyControls();
  assert.equal(button.style.width, "48px");
  assert.equal(button.children[0].style.width, "22px");
  assert.equal(button.children[0].style.height, "22px");

  delete svg.getBBox;
  h.notifyControls();
  assert.equal(button.style.width, "48px");
  assert.equal(button.children[0].style.width, "23px");
  assert.equal(button.children[0].style.height, "23px");
  h.first.dispose();
});

 test("focus exposes the exact player trigger handle for drawer restoration", () => {
  const harness = makeButtonHarness();
  const trigger = harness.currentButton();
  const pageHost = trigger.parentElement.parentElement;
  harness.pageDocument.activeElement = pageHost;
  assert.equal(harness.first.focus(), true);
  assert.equal(harness.pageDocument.activeElement, trigger);
  assert.deepEqual({ ...trigger.focusOptions }, { preventScroll: true });
  harness.first.dispose();
  assert.equal(harness.first.focus(), false, "disposed or unmounted trigger cannot be focused");
});

test("openMenu opens the menu anchored to the button and is a safe no-op once disposed", () => {
  const harness = makeButtonHarness();
  assert.equal(harness.first.openMenu(), true);
  assert.equal(harness.currentButton().attributes["aria-expanded"], "true");
  assert.equal(harness.first.openMenu(), false, "already open");
  assert.equal(harness.first.openMenu("second"), true, "second picker accepts an already-open menu");
  assert.deepEqual(harness.menuFocusRequests, [undefined, undefined, "second"]);
  harness.first.dispose();
  assert.equal(harness.first.openMenu(), false);
  assert.equal(harness.first.openMenu("second"), false);
});

test("onOpenSettings requests any settings group, drops unknown tabs and keeps the retry state on failure", async () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  const { onOpenSettings } = harness.menuOptions();

  for (const tab of ["subtitles", "appearance", "ai", "data", "about"]) await onOpenSettings(tab);
  assert.deepEqual(harness.messages.map((message) => JSON.parse(JSON.stringify(message))), [
    { type: "BILAYER_OPEN_SETTINGS", tab: "subtitles" },
    { type: "BILAYER_OPEN_SETTINGS", tab: "appearance" },
    { type: "BILAYER_OPEN_SETTINGS", tab: "ai" },
    { type: "BILAYER_OPEN_SETTINGS", tab: "data" },
    { type: "BILAYER_OPEN_SETTINGS", tab: "about" }
  ]);
  harness.messages.length = 0;
  await onOpenSettings();
  await onOpenSettings("../evil");
  await onOpenSettings("__proto__");
  assert.deepEqual(harness.messages.map((message) => JSON.parse(JSON.stringify(message))), [
    { type: "BILAYER_OPEN_SETTINGS" }, { type: "BILAYER_OPEN_SETTINGS" }, { type: "BILAYER_OPEN_SETTINGS" }
  ], "only well-formed group ids are forwarded");
  harness.messages.length = 0;

  harness.responses.push({ error: "window unavailable" });
  await assert.rejects(onOpenSettings("ai"), /settings_unavailable/);
  assert.equal(button.dataset.state, "error");
  assert.equal(button.attributes["aria-busy"], undefined);
  assert.equal(harness.messages.length, 1);

  button.dispatch("click");
  assert.equal(harness.messages.length, 1, "the button itself never retries full settings");
  await onOpenSettings("ai");
  assert.equal(button.dataset.state, "ready");
  assert.equal(button.style.boxShadow, "none", "a successful retry clears the visible error state");
  assert.equal(harness.messages.length, 2);
  harness.first.dispose();
});

test("controls.observe drives local remounts and dispose releases the observer", () => {
  const harness = makeButtonHarness();
  const oldButton = harness.currentButton();
  assert.equal(harness.controlListeners.length, 1, "one local controls observer, no document-wide MutationObserver");
  harness.replaceHost();
  assert.equal(oldButton, harness.currentButton(), "the same button moves into the replacement toolbar");
  assert.equal(harness.pageDocument.documentElement.descendants()
    .filter((node) => node.id === "bilayer-player-settings-button").length, 1);

  harness.setActive(false);
  assert.equal(harness.currentButton(), null);
  harness.setActive(true);
  assert.ok(harness.currentButton());

  harness.first.dispose();
  assert.equal(harness.currentButton(), null);
  assert.equal(harness.controlDisposers(), 1);
  assert.equal(harness.controlListeners.length, 0);
});

test("controls lifecycle drives the menu: refresh, close on route/removal, dispose", () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "true");
  harness.menuCalls.length = 0;
  harness.notifyControls();
  assert.ok(harness.menuCalls.includes("refresh"), "each button refresh lets the menu re-check its boundary");
  harness.first.update();
  assert.ok(harness.menuCalls.includes("update"), "state changes reach the open menu");

  harness.setActive(false);
  assert.equal(harness.currentButton(), null);
  assert.equal(button.attributes["aria-expanded"], "false", "removing the control closes the menu");
  assert.ok(harness.menuCalls.includes("close"));

  harness.setActive(true);
  harness.first.dispose();
  assert.ok(harness.menuCalls.includes("dispose"), "dispose releases the menu instance");
});

test("the glyph and button adopt the neighbor native control size and color, with a fallback when nothing is measurable", () => {
  const fallback = makeButtonHarness();
  const fallbackButton = fallback.currentButton();
  assert.equal(fallbackButton.style.width, "40px");
  assert.equal(fallbackButton.children[0].style.width, "24px");
  assert.equal(fallbackButton.children[0].style.height, "24px");
  assert.equal(fallbackButton.style.color, "#fff");
  fallback.first.dispose();

  const harness = makeButtonHarness();
  const button = harness.currentButton();
  harness.addMeasuredAnchor({ width: 54, height: 48, icon: 30, color: "rgb(240, 240, 240)" });
  assert.equal(button.style.width, "54px");
  assert.equal(button.children[0].style.width, "30px");
  assert.equal(button.children[0].style.height, "30px");
  assert.equal(button.style.color, "rgb(240, 240, 240)");
  assert.equal(button.style.opacity, ".85", "rest opacity is slightly dimmed");
  button.dispatch("pointerenter");
  assert.equal(button.style.opacity, "1");
  button.dispatch("pointerleave");
  assert.equal(button.style.opacity, ".85");
  button.dispatch("focus");
  assert.equal(button.style.opacity, "1");
  button.dispatch("blur");
  assert.equal(button.style.opacity, ".85");

  // 超出范围的尺寸被夹紧；无图标时回退到默认 glyph
  const anchor = harness.addMeasuredAnchor({ width: 120, height: 80, color: "rgb(240, 240, 240)" });
  anchor.children[0].rect = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
  harness.notifyControls();
  assert.equal(button.style.width, "64px");
  assert.equal(button.children[0].style.width, "16px");
  harness.first.dispose();
});

test("an L2 site hides the glyph only while the native column is mounted and restores it when unavailable", () => {
  const nativeMenu = { observe: () => ({ status: "mounted", update() {}, dispose() {} }), close() {} };
  const harness = makeButtonHarness({ siteId: "netflix", nativeMenu, menuStatus: "mounted" });
  assert.equal(harness.currentButton(), null, "a mounted native column carries the entry");
  assert.ok(harness.menuOptions(), "the menu exists independently of the glyph");

  harness.setMenuStatus("unavailable");
  harness.first.update();
  assert.ok(harness.currentButton(), "an unavailable column restores the glyph entry");
  const options = harness.menuOptions();
  assert.equal(options.getButton(), harness.currentButton());
  assert.equal(options.getAnchor(), harness.currentButton(), "the glyph wins over the native anchor once mounted");

  harness.setMenuStatus("mounted");
  harness.first.update();
  assert.equal(harness.currentButton(), null, "re-mounting the native column hides the glyph again");

  // 显式兜底是粘性的：即使列后来报告 mounted 也继续挂 glyph，直到 dispose
  harness.setMenuStatus("unavailable");
  harness.first.update();
  harness.first.enableGlyphFallback();
  const sticky = harness.currentButton();
  harness.setMenuStatus("mounted");
  harness.first.update();
  assert.equal(harness.currentButton(), sticky);
  harness.first.dispose();
  harness.first.enableGlyphFallback();
  assert.equal(harness.currentButton(), null, "no-op after dispose");
});

test("Bilibili keeps its existing glyph when Bilayer is disabled", () => {
  const harness = makeButtonHarness({ siteId: "bilibili" });
  const button = harness.currentButton();
  assert.ok(button, "glyph mounted from the start");
  harness.first.enableGlyphFallback();
  assert.equal(harness.currentButton(), button);
  assert.equal(harness.menuOptions().getAnchor(), button);
  harness.state.settings.enabled = false;
  harness.first.update();
  assert.equal(harness.currentButton(), button);
  harness.first.dispose();
});

test("when the mount point is a native spacer the glyph lands before it and metrics come from the following control", () => {
  const harness = makeButtonHarness();
  const row = harness.currentButton().parentElement.parentElement;
  const spacer = new FakeElement("div", harness.pageDocument);
  spacer.id = "native-spacer";
  spacer.rect = { left: 0, top: 0, right: 12, bottom: 48, width: 12, height: 48 };
  row.insertBefore(spacer, harness.nativeAnchor);
  harness.addMeasuredAnchor({ width: 54, height: 48, icon: 30, color: "rgb(240, 240, 240)" });
  const button = harness.currentButton();
  const order = row.children.map((node) => node.id);
  assert.deepEqual(order.slice(order.indexOf("bilayer-player-settings-slot")), ["bilayer-player-settings-slot", "native-spacer", "native-anchor"]);
  assert.equal(button.style.width, "54px", "size is measured from the control after the spacer, not the empty spacer");
  assert.equal(button.children[0].style.width, "30px");
  harness.first.dispose();
});

test("YouTube restores adjacency when the host reorders CC within the same toolbar", () => {
  const h = makeButtonHarness();
  const button = h.currentButton();
  const slot = button.parentElement;
  h.targetHost.append(slot);
  h.notifyControls();
  assert.equal(slot.nextElementSibling, h.nativeAnchor);
  assert.equal(h.currentButton(), button);
  h.first.dispose();
});

test("YouTube keeps the quick menu open on same-host sibling reorder and closes on host replacement", () => {
  const h = makeButtonHarness();
  const button = h.currentButton();
  const slot = button.parentElement;
  button.dispatch("click");
  assert.equal(button.attributes["aria-expanded"], "true");
  h.menuCalls.length = 0;

  h.targetHost.append(slot);
  h.notifyControls();
  assert.equal(slot.nextElementSibling, h.nativeAnchor);
  assert.equal(button.attributes["aria-expanded"], "true", "same-host reorder must not close the open quick menu");
  assert.equal(h.menuCalls.includes("close"), false);

  h.replaceHost();
  assert.equal(button.attributes["aria-expanded"], "false", "host replacement closes the quick menu");
  assert.equal(h.menuCalls.includes("close"), true);
  h.first.dispose();
});

test("a stale slot and button left by a previous content script are removed before mounting", () => {
  const h = makeButtonHarness({ orphans: true });
  assert.equal(h.orphanSlot.isConnected, false, "the orphan slot is detached from the player root");
  assert.equal(h.orphanButton.isConnected, false, "the orphan button is detached with it");
  const glyphs = h.pageDocument.querySelectorAll("#bilayer-player-settings-button");
  assert.equal(glyphs.length, 1, "exactly one glyph survives on the page");
  assert.notEqual(glyphs[0], h.orphanButton);
  assert.equal(h.currentButton(), glyphs[0]);
  h.first.dispose();
});

test.each([16, 24, 32, 48])("the official image matches a %spx native icon without stretching", (size) => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  harness.addMeasuredAnchor({ width: size + 16, height: size + 16, icon: size, color: "rgb(240, 240, 240)" });
  const image = button.children[0];
  assert.equal(button.style.width, `${size + 16}px`);
  assert.equal(image.style.width, `${size}px`);
  assert.equal(image.style.height, `${size}px`);
  assert.equal(image.style.objectFit, "contain");
  assert.equal(image.src, "chrome-extension://self/icons/icon-128.png");
  harness.first.dispose();
});

test("YouTube frosted-pill SVG ignores full-canvas transparent background shapes when measuring icon size", () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  harness.addMeasuredAnchor({ width: 44, height: 40, icon: 40, color: "rgb(255, 255, 255)" });
  const svg = harness.nativeAnchor.children.find((node) => node.tagName === "svg");
  svg.viewBox = { baseVal: { width: 36, height: 36 } };
  svg.getBBox = () => ({ x: 0, y: 0, width: 36, height: 36 });
  const bgRect = {
    getAttribute: (name) => (name === "fill" ? "none" : null),
    closest: () => null,
    getBBox: () => ({ x: 0, y: 0, width: 36, height: 36 }),
  };
  const glyphPath = {
    getAttribute: (name) => (name === "fill" ? "#fff" : null),
    closest: () => null,
    getBBox: () => ({ x: 8, y: 8, width: 20, height: 20 }),
  };
  svg.querySelectorAll = () => [bgRect, glyphPath];
  harness.notifyControls();
  const image = button.children[0];
  assert.equal(image.style.width, "22px");
  assert.equal(image.style.height, "22px");
  harness.first.dispose();
});

test("full-button SVG whose getBBox still spans the entire button is scaled down to native icon size", () => {
  const harness = makeButtonHarness();
  const button = harness.currentButton();
  harness.addMeasuredAnchor({ width: 44, height: 40, icon: 40, color: "rgb(255, 255, 255)" });
  const svg = harness.nativeAnchor.children.find((node) => node.tagName === "svg");
  svg.viewBox = { baseVal: { width: 36, height: 36 } };
  svg.getBBox = () => ({ x: 0, y: 0, width: 36, height: 36 });
  harness.notifyControls();
  const image = button.children[0];
  assert.equal(image.style.width, "23px");
  assert.equal(image.style.height, "23px");
  harness.first.dispose();
});
