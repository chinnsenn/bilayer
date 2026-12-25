import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const copy = {
  en: JSON.parse(readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8")),
  zh_CN: JSON.parse(readFileSync(new URL("../../extension/locales/zh_CN.json", import.meta.url), "utf8"))
};

const graph = await prepareModuleGraph({
  modules: {
    adapter: new URL("../../extension/src/content/youtubeAdapter.ts", import.meta.url),
    nativeMenu: new URL("../../extension/src/content/youtubeNativeMenu.ts", import.meta.url),
  },
  stubs: [
    {
      specifier: "../i18n",
      code: `export const t = (key, options) => {
        const value = globalThis.__locale?.[key];
        return typeof value === "string" ? value : (options?.defaultValue ?? key);
      };
      export const translator = {
        nativeCopyT: () => {
          const native = globalThis.__nativeCopy;
          return native
            ? (key, options) => (typeof native[key] === "string" ? native[key] : (options?.defaultValue ?? key))
            : t;
        }
      };`
    }
  ]
});

class FakeStyle {
  priorities = new Map();
  key(property) { return property.replace(/-([a-z])/g, (_, char) => char.toUpperCase()); }
  getPropertyValue(property) { return this[this.key(property)] ?? ""; }
  getPropertyPriority(property) { return this.priorities.get(property) ?? ""; }
  setProperty(property, value, priority = "") {
    this[this.key(property)] = value;
    this.priorities.set(property, priority);
  }
  removeProperty(property) {
    delete this[this.key(property)];
    this.priorities.delete(property);
  }
}

const rowHeight = 40;
const bounds = (width, height, left = 0, top = 0) => ({ left, top, width, height, right: left + width, bottom: top + height });

class FakeNode {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentElement = null;
    this.attrs = {};
    this.className = "";
    this.id = "";
    this.style = new FakeStyle();
    this.hidden = false;
    this.scrollTop = 0;
    this.tabIndex = -1;
    this.title = "";
    this.type = "";
    this._text = "";
    this.listeners = new Map();
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value) {
    this._text = String(value ?? "");
    this.children = [];
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  insertBefore(child, before) {
    child.remove();
    const index = before ? this.children.indexOf(before) : -1;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    child.parentElement = this;
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    const list = this.parentElement.children;
    const index = list.indexOf(this);
    if (index >= 0) list.splice(index, 1);
    this.parentElement = null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
  }
  getAttribute(name) {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    return this.attrs[name] ?? null;
  }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  get isConnected() {
    let cur = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur === this.ownerDocument.documentElement;
  }
  contains(node) {
    return this === node || this.children.some((child) => child.contains(node));
  }
  matches(selector) {
    if (selector.includes(",")) return selector.split(",").some((part) => this.matches(part.trim()));
    const exclusion = selector.match(/^(.+):not\((.+)\)$/);
    if (exclusion) return this.matches(exclusion[1]) && !this.matches(exclusion[2]);
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr) return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2];
    return selector === "*" || this.tagName === selector.toUpperCase();
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap((c) => [c, ...c.querySelectorAll("*")]).filter((n) => n.matches(selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  focus() { this.ownerDocument.activeElement = this; }
  get scrollHeight() {
    return this.contentHeight ?? (this.hasAttribute("data-bilayer-youtube-items") ? this.children.length * rowHeight : this.clientHeight);
  }
  set scrollHeight(height) { this.contentHeight = height; }
  getBoundingClientRect() {
    if (this.rect) return this.rect;
    if (this.hasAttribute("data-bilayer-youtube-footer")) return bounds(280, rowHeight);
    return bounds(1280, 720);
  }
  addEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    const list = this.listeners.get(key) ?? [];
    list.push(fn);
    this.listeners.set(key, list);
  }
  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    this.listeners.set(key, (this.listeners.get(key) ?? []).filter((item) => item !== fn));
  }
  dispatchEvent(event) {
    const path = [];
    for (let cur = this; cur; cur = cur.parentElement) path.push(cur);
    let stopped = false;
    let immediateStopped = false;
    const ev = {
      ...event,
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; this.propagationStopped = true; },
      stopImmediatePropagation() { stopped = true; immediateStopped = true; this.propagationStopped = true; }
    };
    for (const node of [...path].reverse()) {
      for (const fn of [...(node.listeners.get(`${ev.type}:true`) ?? [])]) {
        fn(ev);
        if (immediateStopped) return !ev.defaultPrevented;
      }
      if (stopped) return !ev.defaultPrevented;
    }
    for (const node of path) {
      for (const fn of [...(node.listeners.get(`${ev.type}:false`) ?? [])]) {
        fn(ev);
        if (immediateStopped) return !ev.defaultPrevented;
      }
      if (stopped || ev.bubbles === false) break;
    }
    return !ev.defaultPrevented;
  }
  fire(type, extra = {}) {
    let captured;
    const originalDispatch = this.dispatchEvent.bind(this);
    const event = { type, bubbles: true, cancelable: true, ...extra };
    captured = event;
    originalDispatch(event);
    return captured;
  }
  click() { return this.dispatchEvent({ type: "click", bubbles: true, cancelable: true }); }
}

function makeHarness({ locale = "en", nativeCopy = null, withSettingsMenu = true, brokenMenu = false, playerWidth = 500, playerHeight = 720 } = {}) {
  const doc = { activeElement: null, fullscreenElement: null };
  const el = (tag, { cls = "", id = "", text = "", attrs = {} } = {}, children = []) => {
    const node = new FakeNode(tag, doc);
    if (cls) node.className = cls;
    if (id) node.id = id;
    if (text) node.textContent = text;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  };
  const root = el("html");
  const head = el("head");
  const body = el("body");
  root.append(head, body);
  doc.documentElement = root;
  doc.head = head;
  doc.body = body;
  doc.createElement = (tag) => new FakeNode(tag, doc);
  doc.querySelector = (selector) => (root.matches(selector) ? root : root.querySelector(selector));
  doc.querySelectorAll = (selector) => root.querySelectorAll(selector);

  const player = el("div", { id: "movie_player", cls: "html5-video-player" });
  player.rect = bounds(playerWidth, playerHeight);
  const video = el("video");
  player.append(video);
  body.append(player);

  let settingsMenu = null;
  if (withSettingsMenu) {
    settingsMenu = el("div", { cls: "ytp-popup ytp-settings-menu" });
    if (!brokenMenu) {
      const panel = el("div", { cls: "ytp-panel" }, [el("div", { cls: "ytp-panel-menu" })]);
      settingsMenu.append(panel);
    }
    player.append(settingsMenu);
  }

  const observers = [];
  class Observer {
    constructor(callback) { this.callback = callback; this.connected = false; observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; this.connected = true; }
    disconnect() { this.connected = false; }
  }
  const resizeObservers = [];
  class ResizeObserver {
    targets = new Set();
    constructor(callback) { this.callback = callback; resizeObservers.push(this); }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  }
  function resize(target, rect) {
    target.rect = rect;
    if (target === player && settingsMenu) settingsMenu.rect = bounds(251, 266, rect.right - 263);
    for (const observer of resizeObservers) {
      if (observer.targets.has(target)) observer.callback([{ target }]);
    }
  }
  const win = {
    innerWidth: 1280,
    location: { href: "https://www.youtube.com/watch?v=abcdefghijk", origin: "https://www.youtube.com" },
    MutationObserver: Observer,
    ResizeObserver,
    addEventListener() {},
    removeEventListener() {},
    postMessage() {},
    getComputedStyle: () => ({ position: "relative", transform: "none", filter: "none", perspective: "none", backdropFilter: "none", contain: "", willChange: "" }),
    KeyboardEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init); } }
  };

  const { modules } = graph.run({
    window: win, document: doc, location: win.location, MutationObserver: Observer,
    __locale: copy[locale], __nativeCopy: nativeCopy ? copy[nativeCopy] : null
  });
  const adapter = modules.adapter.createYouTubeAdapter({ pageWindow: win, pageDocument: doc, runtime: {} });

  function menuItem(labelText) {
    return el("div", { cls: "ytp-menuitem", attrs: { role: "menuitem" } }, [
      el("div", { cls: "ytp-menuitem-icon" }),
      el("div", { cls: "ytp-menuitem-label", text: labelText }),
      el("div", { cls: "ytp-menuitem-content" })
    ]);
  }
  function notifyObservers() {
    for (const obs of observers) if (obs.connected) obs.callback([{ target: player }]);
  }
  function showPanel({ title = null, headerText = null, optionsInHeader = null, items = [], panelWidth = 251 } = {}) {
    if (!settingsMenu) {
      settingsMenu = el("div", { cls: "ytp-popup ytp-settings-menu" });
      player.append(settingsMenu);
    }
    settingsMenu.rect = bounds(panelWidth, 266, player.rect.right - panelWidth - 12);
    for (const oldPanel of [...settingsMenu.children]) oldPanel.remove();
    const headerChildren = [];
    if (title !== null) headerChildren.push(el("span", { cls: "ytp-panel-title", text: title }));
    else if (headerText !== null) {
      const span = el("span", { text: headerText });
      headerChildren.push(span);
    }
    let headerOptionsBtn = null;
    if (optionsInHeader) {
      headerOptionsBtn = el("button", { cls: "ytp-panel-options", text: optionsInHeader });
      headerChildren.push(headerOptionsBtn);
    }
    const panelMenu = el("div", { cls: "ytp-panel-menu" }, items.map((item) => {
      if (typeof item === "string") return menuItem(item);
      const row = menuItem(item.label);
      row.setAttribute("role", item.role);
      return row;
    }));
    const header = headerChildren.length > 0 ? el("div", { cls: "ytp-panel-header" }, headerChildren) : null;
    if (header) header.rect = bounds(panelWidth, 48);
    panelMenu.scrollHeight = items.length * rowHeight;
    const panel = el("div", { cls: "ytp-panel" }, header ? [header, panelMenu] : [panelMenu]);
    panel.rect = bounds(panelWidth, 266);
    settingsMenu.append(panel);
    notifyObservers();
    return { panel, panelMenu, header, headerOptionsBtn };
  }
  return { adapter, doc, win, player, makeNativeMenu: modules.nativeMenu.createYouTubeNativeMenu, settingsMenu: () => settingsMenu, observers, resizeObservers, showPanel, notifyObservers, resize, el };
}

const baseModel = () => ({
  title: "Bilayer second subtitle",
  items: [
    { id: "off", label: "Off", selected: false, disabled: false, hint: "" },
    { id: "auto", label: "Auto · Chinese", selected: false, disabled: false, hint: "Auto hint" },
    { id: "native", label: "Native only · Chinese", selected: false, disabled: false, hint: "" },
    { id: "ai", label: "AI translation → Chinese", selected: true, disabled: false, hint: "" },
    { id: "track:youtube:.ja:manual", label: "Japanese", selected: false, disabled: false, hint: "" },
    { id: "track:missing", label: "Missing track", selected: false, disabled: true, hint: "Unavailable" },
    { id: "connectProvider", label: "Connect", selected: false, disabled: false, hint: "" },
    { id: "more", label: "More…", selected: false, disabled: false, hint: "" }
  ]
});

const splitAttr = "data-bilayer-yt-split";
const columnSelector = "[data-bilayer-youtube-column]";
const entrySelector = "[data-bilayer-youtube-entry]";
const listSelector = "[data-bilayer-youtube-items]";
const footerSelector = "[data-bilayer-youtube-footer]";
const panelProperties = ["width", "max-width", "height", "max-height", "overflow-y"];

function inlineDimensions(node) {
  return panelProperties.map(property => [node.style.getPropertyValue(property), node.style.getPropertyPriority(property)]);
}

function seedHostDimensions(menu, panel) {
  menu.style.setProperty("width", "251px", "important");
  menu.style.setProperty("height", "266px");
  menu.style.setProperty("overflow-y", "auto", "important");
  panel.style.setProperty("width", "251px");
  panel.style.setProperty("max-width", "350px", "important");
  panel.style.setProperty("max-height", "266px", "important");
  panel.style.setProperty("overflow-y", "scroll");
}

function keydown(node, key) {
  node.dispatchEvent({ type: "keydown", key, bubbles: true, cancelable: true });
}

function observeMenu(h, options = {}) {
  return h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {}, ...options });
}

function wideCaptions(h, items = ["Off", "English", "Auto-translate"]) {
  return h.showPanel({ title: "Subtitles/CC", optionsInHeader: "Options", items });
}

test("wide subtitle panel retains the native header and menu alongside a keyboard-operable second column", () => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel, panelMenu, header } = wideCaptions(h);
  const actions = [];
  const controller = observeMenu(h, { onAction: action => actions.push(action.value.kind) });
  const aside = panel.querySelector(columnSelector);
  assert.equal(panel.getAttribute(splitAttr), "true");
  assert.equal(aside.tagName, "ASIDE");
  assert.deepEqual(panel.children, [header, panelMenu, aside]);
  assert.equal(header.parentElement, panel);
  assert.equal(panelMenu.parentElement, panel);
  assert.equal(panelMenu.hidden, false);
  assert.equal(panelMenu.querySelector(entrySelector), null);
  assert.equal(panelMenu.children[0].getAttribute("data-bilayer-native-off"), "true");
  assert.equal(h.settingsMenu().style.width, "531px");
  assert.equal(panel.style.maxWidth, "531px");
  assert.equal(aside.querySelector("header").style.height, "48px");
  h.resize(header, bounds(251, 52));
  assert.equal(aside.querySelector("header").style.height, "52px");
  assert.equal(h.doc.activeElement, null, "wide injection leaves native focus alone");

  const row = id => aside.querySelector(`[data-bilayer-item="${id}"]`);
  const more = row("more");
  more.focus();
  keydown(more, "ArrowDown");
  assert.equal(h.doc.activeElement, row("off"));
  keydown(row("off"), "ArrowUp");
  assert.equal(h.doc.activeElement, more);
  keydown(row("track:youtube:.ja:manual"), "ArrowDown");
  assert.equal(h.doc.activeElement, row("connectProvider"));
  keydown(row("auto"), "Enter");
  keydown(row("native"), " ");
  assert.deepEqual(actions, ["auto", "native"]);
  assert.equal(panel.querySelector(columnSelector), aside);
  let escapes = 0;
  h.settingsMenu().addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    escapes++;
    h.settingsMenu().hidden = true;
    h.notifyObservers();
  });
  keydown(row("native"), "Escape");
  assert.equal(escapes, 1);
  assert.equal(panel.querySelector(columnSelector), null);
  controller.dispose();
});

test.each(["root", "auto-translate"])("split restores the shared host shell on an in-place switch to %s", view => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel, panelMenu, header } = wideCaptions(h);
  const menu = h.settingsMenu();
  seedHostDimensions(menu, panel);
  const menuBefore = inlineDimensions(menu);
  const panelBefore = inlineDimensions(panel);
  const controller = observeMenu(h);
  const aside = panel.querySelector(columnSelector);
  assert.ok(aside);
  assert.notDeepEqual(inlineDimensions(menu), menuBefore);
  const nativeOff = panelMenu.children[0];

  if (view === "root") {
    header.remove();
    nativeOff.querySelector(".ytp-menuitem-label").textContent = "Playback speed";
  } else {
    header.querySelector(".ytp-panel-title").textContent = "Auto-translate";
  }
  h.notifyObservers();
  assert.equal(panel.hasAttribute(splitAttr), false);
  assert.equal(aside.parentElement, null);
  assert.equal(panel.querySelector(entrySelector), null);
  assert.equal(nativeOff.hasAttribute("data-bilayer-native-off"), false);
  assert.deepEqual(inlineDimensions(menu), menuBefore);
  assert.deepEqual(inlineDimensions(panel), panelBefore);
  assert.equal(controller.status, "mounted");
  controller.dispose();
});

test("host dimensions for a replacement panel survive the shared shell cleanup", () => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel } = wideCaptions(h);
  const menu = h.settingsMenu();
  seedHostDimensions(menu, panel);
  const before = inlineDimensions(panel);
  const controller = observeMenu(h);
  menu.style.setProperty("width", "320px");
  menu.style.setProperty("height", "180px", "important");
  h.showPanel({ title: "自动翻译", items: ["English", "日本語"] });
  assert.deepEqual(inlineDimensions(menu), [["320px", ""], ["", ""], ["180px", "important"], ["", ""], ["auto", "important"]]);
  assert.deepEqual(inlineDimensions(panel), before);
  assert.equal(panel.hasAttribute(splitAttr), false);
  controller.dispose();
});

test.each([[3, 266, 168], [24, 403, 329]])("a %i-track panel keeps both lists independent within a %ipx player", (trackCount, playerHeight, expectedHeight) => {
  const h = makeHarness({ playerWidth: 900, playerHeight });
  const controls = h.el("div", { cls: "ytp-chrome-bottom" });
  controls.rect = bounds(900, 50);
  h.player.append(controls);
  const { panel, panelMenu } = wideCaptions(h, Array.from({ length: trackCount }, (_, index) => `Language ${index + 1}`));
  const model = baseModel();
  if (trackCount === 3) model.items = [...model.items.slice(0, 2), model.items.at(-1)];
  const controller = observeMenu(h, { render: () => model });
  const aside = panel.querySelector(columnSelector);
  const list = aside.querySelector(listSelector);
  const footer = aside.querySelector(footerSelector);
  assert.equal(footer.parentElement, aside);
  assert.equal(aside.children.at(-1), footer);
  assert.equal(footer.querySelector('[data-bilayer-item="more"]').textContent, "More…");
  assert.equal(list.querySelector('[data-bilayer-item="more"]'), null);
  for (const shell of [h.settingsMenu(), panel]) {
    assert.equal(shell.style.height, `${expectedHeight}px`);
    assert.equal(shell.style.maxHeight, `${expectedHeight}px`);
    assert.equal(shell.style.overflowY, "hidden");
  }
  h.resize(h.player, bounds(900, 180));
  assert.equal(panel.style.maxHeight, "106px");
  panelMenu.scrollTop = 17;
  list.scrollTop = 15;
  controller.update();
  assert.equal(panel.querySelector(columnSelector), aside);
  assert.equal(panelMenu.scrollTop, 17);
  assert.equal(list.scrollTop, 15);
  assert.equal(footer.scrollTop, 0);
  controller.dispose();
});

test("ResizeObserver uses both player space and native panel width, restoring narrow fallback and recovering the focused item", () => {
  const h = makeHarness({ playerWidth: 800 });
  const { panel, panelMenu } = wideCaptions(h);
  const menu = h.settingsMenu();
  seedHostDimensions(menu, panel);
  const menuBefore = inlineDimensions(menu);
  const panelBefore = inlineDimensions(panel);
  const controller = observeMenu(h);
  panel.querySelector('[data-bilayer-item="ai"]').focus();
  h.resize(h.player, bounds(550, 720));
  assert.equal(panel.hasAttribute(splitAttr), false);
  assert.equal(panel.querySelector(columnSelector), null);
  assert.deepEqual(inlineDimensions(menu), menuBefore);
  assert.deepEqual(inlineDimensions(panel), panelBefore);
  const entry = panelMenu.querySelector(entrySelector);
  assert.equal(h.doc.activeElement, entry);
  entry.click();
  panel.querySelector('[data-bilayer-item="native"]').focus();

  h.resize(panel, bounds(325, 266));
  h.resize(h.player, bounds(600, 720));
  assert.ok(panel.querySelector("[data-bilayer-youtube-submenu]"), "a wider native panel needs more than the minimum player width");
  h.resize(panel, bounds(251, 266));
  assert.equal(panel.querySelector("[data-bilayer-youtube-submenu]"), null);
  const recovered = panel.querySelector(columnSelector);
  assert.ok(recovered);
  assert.equal(h.doc.activeElement, recovered.querySelector('[data-bilayer-item="native"]'));
  assert.equal(panelMenu.hidden, false);
  assert.equal(panelMenu.querySelector(entrySelector), null);
  controller.dispose();
});

test("an overlapping settings drawer switches layout without changing the player dimensions", () => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel, panelMenu } = wideCaptions(h);
  const controller = observeMenu(h);
  assert.ok(panel.querySelector(columnSelector));
  const drawer = h.el("div", { id: "bilayer-settings-drawer" });
  drawer.rect = h.player.rect;
  h.player.append(drawer);
  h.notifyObservers();
  assert.equal(h.player.rect.width, 900);
  assert.equal(panel.querySelector(columnSelector), null);
  assert.ok(panelMenu.querySelector(entrySelector));

  drawer.setAttribute("data-state", "closing");
  h.notifyObservers();
  assert.equal(panelMenu.querySelector(entrySelector), null);
  assert.ok(panel.querySelector(columnSelector));
  const reopenedDrawer = h.el("div", { id: "bilayer-settings-drawer" });
  reopenedDrawer.rect = h.player.rect;
  h.player.append(reopenedDrawer);
  h.notifyObservers();
  assert.equal(panel.querySelector(columnSelector), null, "a reopening drawer takes precedence over the closing layer");
  h.resize(reopenedDrawer, bounds(900, 720, 900));
  assert.ok(panel.querySelector(columnSelector), "a drawer mounted beside the player does not reduce its width");
  controller.dispose();
});

test("wide Options and More forward once and dispose removes every split change", () => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel, panelMenu, headerOptionsBtn } = wideCaptions(h);
  const menu = h.settingsMenu();
  seedHostDimensions(menu, panel);
  const menuBefore = inlineDimensions(menu);
  const panelBefore = inlineDimensions(panel);
  let appearance = 0;
  let more = 0;
  let nativeOptions = 0;
  let escapes = 0;
  headerOptionsBtn.addEventListener("click", () => { nativeOptions++; });
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    escapes++;
    menu.hidden = true;
    h.notifyObservers();
  });
  const controller = observeMenu(h, { onOpenAppearance: () => { appearance++; }, onMore: () => { more++; } });
  headerOptionsBtn.click();
  assert.deepEqual([appearance, more, nativeOptions, escapes], [1, 0, 0, 1]);
  menu.hidden = false;
  h.notifyObservers();
  panel.querySelector('[data-bilayer-item="more"]').click();
  assert.deepEqual([appearance, more, nativeOptions, escapes], [1, 1, 0, 2]);
  menu.hidden = false;
  h.notifyObservers();
  assert.ok(panel.querySelector(columnSelector));
  controller.dispose();
  controller.dispose();

  assert.equal(panel.hasAttribute(splitAttr), false);
  assert.equal(panel.querySelector(columnSelector), null);
  assert.equal(panel.querySelector(entrySelector), null);
  assert.equal(panelMenu.children[0].hasAttribute("data-bilayer-native-off"), false);
  assert.equal(h.doc.querySelector("#bilayer-youtube-native-menu-style"), null);
  assert.deepEqual(inlineDimensions(menu), menuBefore);
  assert.deepEqual(inlineDimensions(panel), panelBefore);
  assert.ok(h.observers.every(observer => !observer.connected));
  assert.ok(h.resizeObservers.every(observer => observer.targets.size === 0));
  headerOptionsBtn.click();
  assert.deepEqual([appearance, more, nativeOptions, escapes], [1, 1, 1, 2]);
});

test.each([
  ["en", "Subtitles/CC", "Off", "Options", "Auto-translate", "Bilayer second subtitle"],
  ["en", "Captions (2)", "Off", "Options", "Auto-translate", "Bilayer second subtitle"],
  ["zh_CN", "字幕/CC", "关闭", "选项", "自动翻译", "Bilayer 第二字幕"],
  ["zh_CN", "字幕 (2)", "关闭", "选项", "自动翻译", "Bilayer 第二字幕"],
  ["en", "字幕（1）", "オフ", "オプション", "自動翻訳", "Bilayer second subtitle"],
  ["en", "자막 (1)", "사용 안 함", "옵션", "자동 번역", "Bilayer second subtitle"]
])("detects Subtitles panel in %s UI (%s), injects one entry and hides native Off", (locale, title, offLabel, optionsLabel, autoTranslate, expectedEntry) => {
  const h = makeHarness({ locale });
  const controller = h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
  assert.equal(controller.status, "mounted");

  // Unrelated root menu & Quality panel must remain untouched.
  const root = h.showPanel({ items: ["Playback speed", "Subtitles/CC", "Quality", "Sleep timer", "Voice boost"] });
  assert.equal(root.panelMenu.querySelector("[data-bilayer-youtube-entry]"), null);
  assert.equal(root.panelMenu.children.length, 5);
  const quality = h.showPanel({ title: "Quality", items: ["Auto", "1080p", "720p"] });
  assert.equal(quality.panelMenu.querySelector("[data-bilayer-youtube-entry]"), null);

  // Subtitles panel receives one Bilayer entry; unrelated track items stay intact.
  const subs = h.showPanel({ title, optionsInHeader: optionsLabel, items: [offLabel, "English", autoTranslate] });
  const entries = subs.panelMenu.querySelectorAll('[data-bilayer-youtube-entry="true"]');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].getAttribute("role"), "menuitem");
  assert.equal(entries[0].tabIndex, 0);
  assert.equal(entries[0].querySelector(".ytp-menuitem-label").textContent, expectedEntry);
  assert.match(entries[0].querySelector(".ytp-menuitem-content").textContent, /▸$/);
  const labels = subs.panelMenu.children.filter((n) => !n.hasAttribute("data-bilayer-youtube-entry"))
    .map((n) => n.querySelector(".ytp-menuitem-label").textContent);
  assert.deepEqual(labels, [offLabel, "English", autoTranslate]);
  assert.equal(subs.panelMenu.children[0].getAttribute("data-bilayer-native-off"), "true");
  h.adapter.dispose();
});
test("a newly inserted entry scrolls into view when the host subtitle panel clips it", () => {
  const h = makeHarness();
  const controller = h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
  const subtitles = h.showPanel({ title: "Subtitles/CC", items: ["Off", "English", "Auto-translate"] });
  subtitles.panelMenu.querySelector("[data-bilayer-youtube-entry]").remove();
  subtitles.panel.rect = { top: 442, bottom: 660 };
  subtitles.panel.clientHeight = 218;
  subtitles.panel.scrollHeight = 272;
  const createElement = h.doc.createElement;
  h.doc.createElement = (tag) => {
    const node = createElement(tag);
    node.rect = { top: 652, bottom: 707 };
    return node;
  };
  h.notifyObservers();
  assert.equal(subtitles.panel.scrollTop, 47);
  subtitles.panel.scrollTop = 10;
  h.notifyObservers();
  assert.equal(subtitles.panel.scrollTop, 10);
  controller.dispose();
});

test("native Options and a first Off radio distinguish a caption panel with an unfamiliar title from Quality", () => {
  const h = makeHarness();
  let appearanceOpens = 0;
  h.adapter.nativeMenu.observe({
    render: baseModel, onAction() {}, onUnsupported() {}, onMore() {},
    onOpenAppearance: () => { appearanceOpens += 1; }
  });
  const radio = (label) => ({ label, role: "menuitemradio" });
  const quality = h.showPanel({ title: "画質", optionsInHeader: "詳細", items: [radio("自動"), radio("1080p")] });
  assert.equal(quality.panelMenu.querySelector("[data-bilayer-youtube-entry]"), null);
  const captions = h.showPanel({ title: "クローズド キャプション", optionsInHeader: "表示設定", items: [radio("オフ"), radio("日本語")] });
  assert.ok(captions.panelMenu.querySelector("[data-bilayer-youtube-entry]"));
  captions.headerOptionsBtn.click();
  assert.equal(appearanceOpens, 1);
  h.adapter.dispose();
});

test("caption options and a native track name identify an unfamiliar locale, with fallback for an unrecognizable panel", () => {
  const h = makeHarness();
  const menu = h.makeNativeMenu({ pageWindow: h.win, pageDocument: h.doc, getPlayerRoot: () => h.player, getTrackLabels: () => ["Español"] });
  let unsupported = 0;
  const controller = menu.observe({ render: baseModel, onAction() {}, onMore() {}, onUnsupported() { unsupported++; } });
  const radio = label => ({ label, role: "menuitemradio" });
  const captions = h.showPanel({ title: "Subtítulos", optionsInHeader: "Opciones", items: [radio("Desactivados"), radio("Español")] });
  assert.ok(captions.panelMenu.querySelector("[data-bilayer-youtube-entry]"));
  assert.equal(unsupported, 0);
  const unfamiliar = h.showPanel({ title: "Napisy", optionsInHeader: "Opcje zaawansowane", items: [radio("Wyłączone"), radio("Polski")] });
  assert.equal(unfamiliar.panelMenu.querySelector("[data-bilayer-youtube-entry]"), null);
  assert.equal(controller.status, "unavailable");
  assert.equal(unsupported, 1);
  controller.update();
  assert.equal(unsupported, 1);
  controller.dispose();
  h.adapter.dispose();
});

test("submenu opens via click/Enter/Space, renders ColumnModel actions/roles, and Back/Escape restores focus", () => {
  const h = makeHarness({ locale: "en", nativeCopy: "zh_CN" });
  const actions = [];
  let moreCalls = 0;
  const controller = h.adapter.nativeMenu.observe({
    render: baseModel,
    onAction: (action) => actions.push(JSON.parse(JSON.stringify(action))),
    onUnsupported() {},
    onMore: () => { moreCalls += 1; }
  });
  const subs = h.showPanel({ title: "Subtitles/CC", items: ["Off", "English"] });
  const entry = subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]');
  assert.equal(entry.querySelector(".ytp-menuitem-label").textContent, copy.zh_CN.youtubeNativeMenuEntry);

  entry.click();
  const submenu = subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]');
  assert.ok(submenu, "submenu renders inside panel");
  assert.equal(subs.panelMenu.hidden, true, "host panel menu hidden while submenu is open");
  const back = submenu.querySelector('[data-bilayer-back="true"]');
  assert.equal(back.getAttribute("aria-label"), copy.zh_CN.netflixMenuBack);
  assert.equal(h.doc.activeElement, back, "opening submenu moves focus to Back");

  assert.equal(submenu.querySelector('[data-bilayer-summary="true"]'), null);

  const aiRow = submenu.querySelector('[data-bilayer-item="ai"]');
  assert.equal(aiRow.getAttribute("role"), "menuitemradio");
  assert.equal(aiRow.getAttribute("aria-checked"), "true");
  const trackRow = submenu.querySelector('[data-bilayer-item="track:youtube:.ja:manual"]');
  assert.equal(trackRow.getAttribute("role"), "menuitemradio");
  assert.equal(trackRow.getAttribute("aria-checked"), "false");
  const disabledRow = submenu.querySelector('[data-bilayer-item="track:missing"]');
  assert.equal(disabledRow.getAttribute("aria-disabled"), "true");
  assert.equal(disabledRow.tabIndex, -1);

  disabledRow.click();
  trackRow.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true, cancelable: true });
  submenu.querySelector('[data-bilayer-item="auto"]').dispatchEvent({ type: "keydown", key: " ", bubbles: true, cancelable: true });
  submenu.querySelector('[data-bilayer-item="connectProvider"]').click();
  assert.deepEqual(actions, [
    { type: "secondSubtitle", value: { kind: "track", trackKey: "youtube:.ja:manual" } },
    { type: "secondSubtitle", value: { kind: "auto" } },
    { type: "connectProvider" }
  ]);


  // Escape exits submenu and restores host Subtitles panel + focus to entry.
  submenu.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true, cancelable: true });
  assert.equal(subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]'), null);
  assert.equal(subs.panelMenu.hidden, false);
  assert.equal(h.doc.activeElement, entry);

  // Enter reopens submenu; Back click restores; Space reopens; More invokes onMore and closes submenu.
  entry.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true, cancelable: true });
  assert.ok(subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]'));
  subs.panel.querySelector('[data-bilayer-back="true"]').click();
  assert.equal(h.doc.activeElement, entry);
  entry.dispatchEvent({ type: "keydown", key: " ", bubbles: true, cancelable: true });
  const moreRow = subs.panel.querySelector('[data-bilayer-item="more"]');
  assert.equal(moreRow.getAttribute("role"), "menuitem");
  let moreEscapes = 0;
  h.settingsMenu().addEventListener("keydown", (event) => { if (event.key === "Escape") moreEscapes += 1; });
  moreRow.click();
  assert.equal(moreCalls, 1);
  assert.equal(moreEscapes, 1, "More closes its native menu exactly once before forwarding");
  assert.equal(subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]'), null);

  controller.dispose();
  h.adapter.dispose();
});


test.each(["back", "hidden panel", "dispose"])("submenu height is clamped and exact inline styles restore on %s", (ending) => {
  const h = makeHarness();
  const controller = h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
  const subs = h.showPanel({ title: "Subtitles/CC", items: ["Off", "English"] });
  const menu = h.settingsMenu();
  menu.style.height = "140px";
  menu.style.maxHeight = "150px";
  menu.style.overflowY = "hidden";
  subs.panel.style.height = "120px";
  subs.panel.style.maxHeight = "130px";
  subs.panel.style.overflowY = "clip";
  const saved = (node) => ({ height: node.style.height, maxHeight: node.style.maxHeight, overflowY: node.style.overflowY });
  const menuStyle = saved(menu);
  const panelStyle = saved(subs.panel);

  subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]').click();
  assert.equal(menu.style.height, "696px");
  assert.equal(menu.style.maxHeight, "696px");
  assert.equal(menu.style.overflowY, "auto");
  assert.equal(subs.panel.style.height, "696px");
  assert.equal(subs.panel.style.maxHeight, "696px");
  assert.equal(subs.panel.style.overflowY, "auto");
  assert.ok(Number.parseFloat(menu.style.maxHeight) <= h.player.getBoundingClientRect().height - 24);

  if (ending === "back") subs.panel.querySelector('[data-bilayer-back="true"]').click();
  else if (ending === "hidden panel") {
    menu.hidden = true;
    h.notifyObservers();
  } else controller.dispose();
  assert.deepEqual(saved(menu), menuStyle);
  assert.deepEqual(saved(subs.panel), panelStyle);
  controller.dispose();
  h.adapter.dispose();
});

test("injected submenu arrows wrap through enabled items and skip disabled rows", () => {
  const h = makeHarness();
  const model = { title: "Bilayer", items: [
    { id: "first", label: "First", selected: false, disabled: false, hint: "" },
    { id: "disabled", label: "Unavailable", selected: false, disabled: true, hint: "" },
    { id: "last", label: "Last", selected: false, disabled: false, hint: "" }
  ] };
  const controller = h.adapter.nativeMenu.observe({ render: () => model, onAction() {}, onUnsupported() {}, onMore() {} });
  const subs = h.showPanel({ title: "Subtitles/CC", items: ["Off", "English"] });
  subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]').click();
  const list = subs.panel.querySelector('[data-bilayer-youtube-items="true"]');
  const [first, disabled, last] = list.children;
  first.focus();
  first.dispatchEvent({ type: "keydown", key: "ArrowDown", bubbles: true, cancelable: true });
  assert.equal(h.doc.activeElement, last, "Down skips the disabled row");
  last.dispatchEvent({ type: "keydown", key: "ArrowDown", bubbles: true, cancelable: true });
  assert.equal(h.doc.activeElement, first, "Down wraps at the end");
  first.dispatchEvent({ type: "keydown", key: "ArrowUp", bubbles: true, cancelable: true });
  assert.equal(h.doc.activeElement, last, "Up wraps at the start");
  assert.equal(disabled.tabIndex, -1);
  h.adapter.dispose();
});
test("Options item intercepts to open Bilayer Appearance while active and restores native behavior when disabled/disposed", () => {
  const h = makeHarness({ locale: "en" });
  let appearanceOpens = 0;
  let nativeClicks = 0;
  const controller = h.adapter.nativeMenu.observe({
    render: baseModel,
    onAction() {},
    onUnsupported() {},
    onMore() {},
    onOpenAppearance: () => { appearanceOpens += 1; }
  });
  const subs = h.showPanel({ title: "Subtitles/CC", optionsInHeader: "Options", items: ["Off", "English"] });
  subs.headerOptionsBtn.addEventListener("click", () => { nativeClicks += 1; });
  let escapes = 0;
  h.settingsMenu().addEventListener("keydown", (event) => { if (event.key === "Escape") escapes += 1; });

  subs.headerOptionsBtn.click();
  assert.equal(escapes, 1, "the native-menu layer emits one Escape before forwarding Options");
  assert.equal(appearanceOpens, 1);
  assert.equal(nativeClicks, 0, "capture handler intercepts native Options while active");

  const hideStyle = "#bilayer-youtube-native-hide-style";
  h.adapter.setNativeSubtitlesHidden(true);
  assert.match(h.doc.querySelector(hideStyle)?.textContent ?? "", /\.ytp-caption-segment\{visibility:hidden/);
  h.adapter.setNativeSubtitlesHidden(false);
  assert.equal(h.doc.querySelector(hideStyle), null);
  controller.update();
  assert.equal(controller.status, "mounted", "caption gaps preserve the Bilayer menu");

  // Disable Bilayer: native Options resumes working without throwing.
  h.adapter.nativeMenu.setActive(false);
  controller.update();
  assert.equal(controller.status, "unavailable");
  assert.equal(subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]'), null);
  subs.headerOptionsBtn.click();
  assert.equal(appearanceOpens, 1);
  assert.equal(nativeClicks, 1);

  // Re-enable and dispose: native Options remains clean.
  h.adapter.nativeMenu.setActive(true);
  controller.update();
  assert.equal(controller.status, "mounted");
  controller.dispose();
  subs.headerOptionsBtn.click();
  assert.equal(nativeClicks, 2);
  h.settingsMenu().hidden = true;
  h.adapter.nativeMenu.close();
  assert.equal(escapes, 1, "closing an already hidden menu is a no-op");
  h.adapter.dispose();
});

test.each([
  ["Off", "English", "Options"],
  ["オフ", "日本語", "自動翻訳"],
  ["사용 안함", "한국어", "옵션"]
])("unchanged-model update preserves submenu DOM, scroll and focus for headerless panels (%s)", (...items) => {
  const h = makeHarness({ locale: "en" });
  const controller = h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
  const subs = h.showPanel({ items });
  const entry = subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]');
  assert.ok(entry);

  entry.click();
  const submenuBefore = subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]');
  const itemsBox = submenuBefore.querySelector('[data-bilayer-youtube-items="true"]');
  const aiRow = submenuBefore.querySelector('[data-bilayer-item="ai"]');
  itemsBox.scrollTop = 96;
  aiRow.focus();

  controller.update();
  const submenuAfter = subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]');
  assert.equal(submenuAfter, submenuBefore, "unchanged items must not rebuild submenu DOM");
  assert.equal(itemsBox.scrollTop, 96);
  assert.equal(h.doc.activeElement, aiRow);
  h.adapter.dispose();
});

test("absent settings menu stays non-intrusive, broken menu triggers onUnsupported once, and dispose cleans up idempotently", () => {
  const absent = makeHarness({ withSettingsMenu: false });
  let absentUnsupported = 0;
  const absentCtrl = absent.adapter.nativeMenu.observe({
    render: baseModel, onAction() {}, onUnsupported: () => { absentUnsupported += 1; }, onMore() {}
  });
  assert.equal(absentCtrl.status, "unavailable");
  assert.equal(absentUnsupported, 0, "absent settings menu before player init does not fire sticky failure");
  absent.adapter.dispose();

  const broken = makeHarness({ withSettingsMenu: true, brokenMenu: true });
  let brokenUnsupported = 0;
  const brokenCtrl = broken.adapter.nativeMenu.observe({
    render: baseModel, onAction() {}, onUnsupported: () => { brokenUnsupported += 1; }, onMore() {}
  });
  assert.equal(brokenCtrl.status, "unavailable");
  assert.equal(brokenUnsupported, 1);
  brokenCtrl.update();
  assert.equal(brokenUnsupported, 1, "onUnsupported fires once per broken settings menu");
  broken.adapter.dispose();

  const hidden = makeHarness({ locale: "en" });
  const hiddenCtrl = hidden.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
  const subs = hidden.showPanel({ title: "Subtitles/CC", items: ["Off", "English"] });
  subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]').click();
  hidden.settingsMenu().style.display = "none";
  hidden.notifyObservers();
  assert.equal(hiddenCtrl.status, "mounted", "hiding settings menu is not an injection failure");
  assert.equal(subs.panel.querySelector('[data-bilayer-youtube-submenu="true"]'), null, "closing menu exits submenu");

  // Idempotent dispose removes style, entry, markers, and disconnects observers.
  hidden.settingsMenu().style.display = "block";
  hidden.notifyObservers();
  assert.ok(hidden.doc.querySelector("#bilayer-youtube-native-menu-style"));
  hiddenCtrl.dispose();
  hiddenCtrl.dispose();
  assert.equal(hiddenCtrl.status, "unavailable");
  assert.equal(hidden.doc.querySelector("#bilayer-youtube-native-menu-style"), null);
  assert.equal(subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]'), null);
  assert.equal(subs.panelMenu.children[0].hasAttribute("data-bilayer-native-off"), false);
  assert.equal(hidden.observers.every((obs) => !obs.connected), true);
  hidden.adapter.dispose();
});

test("split layout does not double-count right column width when host clears panel width, and ignores zero content height", () => {
  const h = makeHarness({ playerWidth: 900 });
  const { panel, panelMenu, header } = wideCaptions(h);
  const controller = observeMenu(h);
  assert.equal(panel.getAttribute(splitAttr), "true");
  assert.equal(panel.style.width, "531px");

  // Simulate host clearing inline width while panel rect still reflects the widened 531px split box.
  panel.rect = bounds(531, 266);
  panel.style.removeProperty("width");
  h.notifyObservers();
  assert.equal(panel.style.width, "531px", "re-layout must measure left column rather than adding 280px again");

  // Simulate pre-layout zero measurements: do not collapse panel height to 0px.
  const prevHeight = panel.style.height;
  header.rect = bounds(251, 0);
  panelMenu.scrollHeight = 0;
  const aside = panel.querySelector(columnSelector);
  aside.querySelector(listSelector).scrollHeight = 0;
  const footer = aside.querySelector(footerSelector);
  if (footer) footer.rect = bounds(280, 0);
  controller.update();
  assert.equal(panel.style.height, prevHeight);
  controller.dispose();
  h.adapter.dispose();
});


test("recognizes live-verified YouTube caption menus for es, es-419, pt_BR, fr, and de without track-label fallback", () => {
  const cases = [
    { name: "es-ES", title: "Subtítulos", options: "Opciones", off: "Desactivados", auto: "Traducir automáticamente", root: "Velocidad de reproducción" },
    { name: "es-419", title: "Subtítulos", options: "Opciones", off: "Desactivados", auto: "Traducción automática", root: "Calidad" },
    { name: "pt-BR", title: "Legendas/CC", options: "Opções", off: "Desativado", auto: "Tradução automática", root: "Velocidade da reprodução" },
    { name: "fr-FR", title: "Sous-titres", options: "Options", off: "Désactivés", auto: "Traduire automatiquement", root: "Vitesse de lecture" },
    { name: "de-DE", title: "Untertitel", options: "Optionen", off: "Aus", auto: "Automatisch übersetzen", root: "Wiedergabegeschwindigkeit" },
  ];
  for (const item of cases) {
    const h = makeHarness({ locale: "en" });
    const controller = h.adapter.nativeMenu.observe({ render: baseModel, onAction() {}, onUnsupported() {}, onMore() {} });
    // Root menu must NOT be misclassified as captions menu.
    const rootPanel = h.showPanel({ title: "", items: [item.root, "Loop"] });
    assert.equal(rootPanel.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]'), null, `${item.name} root menu ignored`);
    // Captions menu with unmatched track label must still be detected by localized header/options/off/auto strings.
    const subs = h.showPanel({ title: item.title, options: item.options, items: [item.off, "XYZ-Track", item.auto] });
    assert.equal(controller.status, "mounted", `${item.name} captions menu mounted`);
    assert.ok(subs.panelMenu.querySelector('[data-bilayer-youtube-entry="true"]'), `${item.name} entry injected`);
    assert.equal(subs.panelMenu.children[0].getAttribute("data-bilayer-native-off"), "true", `${item.name} native off hidden`);
    controller.dispose();
    h.adapter.dispose();
  }
});
