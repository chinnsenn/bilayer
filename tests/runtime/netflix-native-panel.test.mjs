import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
const copy = {
  en: JSON.parse(readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8")),
  zh_CN: JSON.parse(readFileSync(new URL("../../extension/locales/zh_CN.json", import.meta.url), "utf8"))
};
const graph = await prepareModuleGraph({
  modules: { adapter: new URL("../../extension/src/content/netflixAdapter.ts", import.meta.url) },
  stubs: [
    { specifier: /^wxt\/utils\/inject-script$/, code: "export async function injectScript() {}" },
    {
      specifier: "../i18n",
      code: `export const t = (key, options) => { const value = globalThis.__locale?.[key]; if (typeof value === "string") return value; return options?.defaultValue ?? key; };
        export const translator = { nativeCopyT: () => {
          const native = globalThis.__nativeCopy;
          return native
            ? (key, options) => { const value = native[key]; if (typeof value === "string") return value; return options?.defaultValue ?? key; }
            : t;
        } };`
    }
  ]
});
const secondaryColumnGraph = await prepareModuleGraph({
  modules: { column: new URL("../../extension/src/content/secondarySubtitleColumn.ts", import.meta.url) },
  stubs: [
    { specifier: "../i18n", code: "export const translator = { nativeCopyT: () => () => (key) => key };" },
    { specifier: "../../../ui/src/settings/ai/languages", code: "export const languageLabelKey = () => '';" },
    { specifier: "../../../ui/src/player-menu/model", code: "export const languageLabel = () => ''; export const trackLabel = () => '';" },
  ],
});

class Node {
  constructor(tag, doc) {
    this.tagName = tag;
    this.ownerDocument = doc;
    this.children = [];
    this.parentElement = null;
    this.attrs = {};
    this.className = "";
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollWidth = 200;
    this.textContent = "";
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  prepend(node) {
    node.remove();
    node.parentElement = this;
    this.children.unshift(node);
  }
  remove() {
    if (this.parentElement) {
      const siblings = this.parentElement.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentElement = null;
    }
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === "style") {
      this.style = Object.fromEntries(v.split(";").filter(Boolean).map((declaration) => {
        const [property, value] = declaration.split(":");
        return [property.trim().replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value.trim()];
      }));
    }
  }
  getAttribute(k) {
    if (k === "style") return Object.entries(this.style).map(([key, value]) => `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}: ${value}`).join(";") || null;
    return this.attrs[k] ?? null;
  }
  hasAttribute(k) {
    return k in this.attrs;
  }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k === "style") this.style = {};
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node.tagName === "html";
  }
  get previousElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  contains(node) {
    return this === node || this.children.some((child) => child.contains(node));
  }
  closest(selector) {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  matches(selector) {
    if (selector.includes(",")) return selector.split(",").some((part) => this.matches(part.trim()));
    if (selector.startsWith(".")) return this.className.split(" ").includes(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const attr = selector.match(/^(\w+)?\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr)
      return (
        (!attr[1] || this.tagName === attr[1]) &&
        (attr[3] === undefined ? this.hasAttribute(attr[2]) : this.getAttribute(attr[2]) === attr[3])
      );
    return selector === "*" || this.tagName === selector;
  }
  querySelectorAll(selector) {
    if (selector === "div > div") return this.querySelectorAll("div").filter((node) => node.parentElement.tagName === "div");
    return this.children.flatMap((child) => [child, ...child.querySelectorAll("*")]).filter((node) => node.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  cloneNode(deep) {
    const node = new Node(this.tagName, this.ownerDocument);
    node.className = this.className;
    node.attrs = { ...this.attrs };
    if (deep) for (const child of this.children) node.append(child.cloneNode(true));
    return node;
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  addEventListener(type, callback) {
    (this.listeners[type] ??= []).push(callback);
  }
  dispatchEvent(event) {
    for (const callback of this.listeners[event.type] ?? []) callback(event);
    return true;
  }
  fire(type, key) {
    const event = {
      type,
      key,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      }
    };
    this.dispatchEvent(event);
    return event;
  }
  click() {
    this.fire("click");
  }
  getBoundingClientRect() {
    let collapsed = false;
    for (let node = this; node; node = node.parentElement) collapsed ||= node.style.flex === "1 1 0px";
    const basis = /^0 0 ([\d.]+)px$/.exec(this.style.flex ?? "");
    const width = this.hidden || this.style.display === "none" || collapsed ? 0 : basis ? Number(basis[1]) : 200;
    return this.rect ?? { left: 20, top: 50, width, height: 300, right: 20 + width, bottom: 350 };
  }
}
function harness({ width = 1200, panelBottom = 450, panelHeight = 400, broken = false, nested = false, locale = "en", nativeCopy = null, offTrack = { isNoneTrack: true, displayName: "Desactivado" } } = {}) {
  const doc = { activeElement: null, fullscreenElement: null };
  const node = (tag, attrs = {}, children = []) => {
    const n = new Node(tag, doc);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...children);
    return n;
  };
  const root = node("html");
  doc.documentElement = root;
  doc.createElement = (tag) => node(tag);
  doc.querySelector = (selector) => (root.matches(selector) ? root : root.querySelector(selector));
  doc.querySelectorAll = (selector) => root.querySelectorAll(selector);
  const player = node("div");
  player.className = "watch-video";
  player.rect = { left: 0, top: 0, width, height: 800, right: width, bottom: 800 };
  const toggle = node("button", { "data-uia": "control-audio-subtitle" });
  const spacer = node("div");
  const wrapper = node("div", {}, [toggle]);
  const row = node("div", {}, [spacer, wrapper]);
  const controls = node("div", { "data-uia": "controls-standard" }, [row]);
  controls.rect = { left: 0, top: panelBottom + 16, width, height: 40, right: width, bottom: panelBottom + 56 };
  player.append(controls);
  root.append(player);
  const observers = [];
  const frames = new Map();
  let frameId = 0;
  const listeners = new Map();
  class Observer {
    constructor(callback) {
      this.callback = callback;
      this.connected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.connected = true;
    }
    disconnect() {
      this.connected = false;
    }
  }
  const win = {
    Element: Node,
    location: { href: "https://www.netflix.com/watch/42", origin: "https://www.netflix.com" },
    addEventListener(type, callback) {
      (listeners.get(type) ?? listeners.set(type, new Set()).get(type)).add(callback);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
    postMessage() {},
    requestAnimationFrame(callback) {
      frames.set(++frameId, callback);
      return frameId;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    // 宿主显式 display 可覆盖 UA [hidden]；只写 hidden 的实现不能靠此替身蒙混过关。
    getComputedStyle: (node) => ({ visibility: "visible", display: node.style.display || "block", opacity: "1", font: "16px sans-serif" }),
    KeyboardEvent: class {
      constructor(type, init) {
        this.type = type;
        Object.assign(this, init);
      }
    }
  };
  const { modules } = graph.run({ window: win, document: doc, location: win.location, MutationObserver: Observer, __locale: copy[locale], __nativeCopy: nativeCopy ? copy[nativeCopy] : null });
  const adapter = modules.adapter.createNetflixAdapter({ pageWindow: win, pageDocument: doc });
  function flush() {
    for (const observer of observers) if (observer.connected) observer.callback([{ target: player, addedNodes: [], removedNodes: [] }]);
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  }
  function item(label, selected) {
    const icon = node("svg", { "data-uia": "native-check", "data-icon-id": "private" });
    const labelNode = node("div");
    labelNode.textContent = label;
    labelNode.className = selected ? "label-selected" : "label";
    const li = node("li", { "data-uia": `subtitle-item-${selected ? "selected-" : ""}${label}` }, [
      node("div", {}, [...(selected ? [icon] : []), labelNode])
    ]);
    li.className = selected ? "selected" : "plain";
    return li;
  }
  function open({ notify = true } = {}) {
    const panel = node("div", { "data-uia": "selector-audio-subtitle" });
    panel.rect = { left: 10, top: panelBottom - panelHeight, width: 600, height: panelHeight, right: 610, bottom: panelBottom };
    const heading = node("h3");
    heading.className = "heading";
    const list = node("ul", {}, [item(offTrack.displayName, true), item("日本語", false)]);
    list.className = "list";
    const column = node("div", {}, [heading, list]);
    column.className = "native-column";
    const audioHeading = node("h3");
    audioHeading.className = "heading";
    audioHeading.textContent = "音訊";
    const audioItem = item("韓語 [原始]", true);
    audioItem.setAttribute("data-uia", "audio-item-selected-韓語 [原始]");
    const audio = node("div", {}, [audioHeading, node("ul", {}, [audioItem])]);
    audio.className = "native-column";
    const columns = nested ? node("div") : panel;
    columns.className = "native-columns";
    columns.append(audio, ...(broken ? [] : [column]));
    if (nested) panel.append(columns);
    player.append(panel);
    if (notify) flush();
    return panel;
  }
  function report() {
    for (const callback of listeners.get("message") ?? [])
      callback({
        source: win,
        origin: win.location.origin,
        data: {
          source: "bilayer-bridge",
          payload: {
            playerApi: true,
            movieId: "42",
            selectionKnown: true,
            activeTrack: offTrack,
            tracks: [
              offTrack,
              { trackId: "ja", bcp47: "ja", displayName: "日本語", source: "player-api" }
            ]
          }
        }
      });
  }
  return { adapter, doc, win, root, player, toggle, row, spacer, wrapper, observers, frames, open, flush, report };
}
const model = {
  title: "Bilayer 第二字幕",
  items: [
    { id: "off", label: "关闭", selected: false, disabled: false, hint: "" },
    { id: "auto", label: "自动", selected: false, disabled: false, hint: "" },
    { id: "native", label: "仅原生字幕", selected: false, disabled: false, hint: "" },
    { id: "ai", label: "AI 翻译", selected: true, disabled: false, hint: "" },
    { id: "track:ja-key", label: "日语", selected: false, disabled: false, hint: "" },
    { id: "more", label: "更多…", selected: false, disabled: false, hint: "" }
  ]
};
const column = (panel) => panel.querySelector("[data-bilayer-native-column]");
const setup = (h, overrides = {}) =>
  h.adapter.nativeMenu.observe({ render: () => model, onAction() {}, onUnsupported() {}, onMore() {}, ...overrides });
test.each(["isForcedNarrative", "isForced"])("native menu recognizes %s 關閉 as Off and restores its marker on disposal", (flag) => {
  const h = harness({ offTrack: {
    trackId: "T:2:0;1;ko;1;1;0;0;", bcp47: "ko", displayName: "關閉",
    trackType: "PRIMARY", rawTrackType: "SUBTITLES", isNoneTrack: false,
    [flag]: true, isImageBased: false, source: "player-api"
  } });
  try {
    h.report();
    setup(h);
    const panel = h.open();
    const off = panel.querySelector('li[data-uia="subtitle-item-selected-關閉"]');
    assert.equal(off.hasAttribute("data-bilayer-native-off"), true);
    assert.equal(panel.querySelector('li[data-uia="subtitle-item-日本語"]').hasAttribute("data-bilayer-native-off"), false);
    h.adapter.dispose();
    assert.equal(off.hasAttribute("data-bilayer-native-off"), false);
  } finally {
    h.adapter.dispose();
  }
});
test("mount status reflects actual native injection and falls back after structural failure", () => {
  const h = harness();
  const controller = setup(h);
  assert.equal(controller.status, "unavailable");
  const panel = h.open();
  assert.equal(controller.status, "mounted");
  assert.equal(column(panel).className, "native-column");
  const icon = column(panel).querySelector("svg");
  assert.equal(icon.hasAttribute("data-uia"), false);
  assert.equal(icon.hasAttribute("data-icon-id"), false);
  h.adapter.dispose();
  const broken = harness({ broken: true });
  let failures = 0;
  const fallback = setup(broken, { onUnsupported: () => failures++ });
  broken.open();
  broken.flush();
  assert.equal(fallback.status, "unavailable");
  assert.equal(failures, 1);
  broken.adapter.dispose();
});
test("a closed native panel keeps the injected column mounted until it is visible again", () => {
  const h = harness();
  let failures = 0;
  const controller = setup(h, { onUnsupported: () => failures++ });
  const panel = h.open();
  assert.equal(controller.status, "mounted");
  panel.rect = { left: 10, top: 50, width: 600, height: 0, right: 610, bottom: 50 };
  h.flush();
  assert.equal(controller.status, "mounted", "关闭面板不是注入失败");
  assert.equal(failures, 0);
  assert.ok(column(panel), "列保留在宿主中，重新打开时不再重建");
  panel.rect = { left: 10, top: 50, width: 600, height: 400, right: 610, bottom: 450 };
  h.flush();
  assert.equal(controller.status, "mounted");
  assert.equal(panel.querySelector("[data-bilayer-entry]").hidden, true);
  h.adapter.dispose();
});
test.each([80, 112, 400])("a bottom-anchored %ipx Netflix menu can grow upward to fit the Bilayer column", (panelHeight) => {
  const h = harness({ panelHeight });
  setup(h);
  const panel = h.open();
  assert.equal(panel.style.maxHeight, "442px");
  assert.equal(column(panel).style.maxHeight, "442px");
  h.adapter.dispose();
});
test("a narrow menu with limited upward space keeps the final option in the scrollable list", () => {
  const h = harness({ width: 390, panelBottom: 80, panelHeight: 64 });
  setup(h);
  const panel = h.open();
  const entry = panel.querySelector("[data-bilayer-entry]");
  assert.equal(entry.hidden, false);
  entry.click();
  const ours = column(panel);
  const list = ours.querySelector("ul");
  assert.equal(ours.hidden, false);
  assert.equal(ours.style.maxHeight, "72px");
  assert.equal(list.style.overflowY, "auto");
  assert.ok(list.querySelector('[data-bilayer-item="more"]'));
  h.adapter.dispose();
});

test("wide layout keeps three columns; narrow layout enters and returns without replacing native columns", () => {
  for (const width of [1200, 390]) {
    const h = harness({ width });
    setup(h);
    const panel = h.open();
    const native = panel.children[1];
    const entry = panel.querySelector("[data-bilayer-entry]");
    assert.equal(entry.hidden, width === 1200);
    assert.equal(column(panel).querySelector("[data-bilayer-summary]"), null);
    assert.equal(column(panel).querySelector("h3").textContent, model.title);
    assert.ok(column(panel).querySelector('[data-bilayer-item="ai"]'));
    if (width === 390) {
      assert.equal(column(panel).hidden, true);
      entry.click();
      assert.equal(native.hidden, true);
      assert.equal(column(panel).hidden, false);
      column(panel).querySelector("[data-bilayer-back]").click();
      assert.equal(native.hidden, false);
      assert.equal(column(panel).hidden, true);
      assert.equal(panel.children[1], native);
    }
    h.adapter.dispose();
  }
});
test("the narrow submenu shows Back / 返回 as its own row above the list", () => {
  for (const [locale, label] of [["en", "Back"], ["zh_CN", "返回"]]) {
    const h = harness({ width: 390, locale });
    setup(h);
    const panel = h.open();
    panel.querySelector("[data-bilayer-entry]").click();
    const back = column(panel).querySelector("[data-bilayer-back]");
    assert.equal(back.textContent, `← ${label}`, "返回行必须显示界面语言的可见文字");
    assert.equal(back.getAttribute("aria-label"), label, "可访问名不重复读出箭头");
    assert.equal(back.hidden, false);
    const children = column(panel).children;
    assert.equal(children.indexOf(back), 0, "返回行在标题与列表上方");
    assert.ok(children.indexOf(back) < children.indexOf(column(panel).querySelector("ul")), "返回行在列表上方");
    h.adapter.dispose();
  }
});
test("the submenu Back row follows the native copy language, not the interface language", () => {
  const h = harness({ width: 390, locale: "zh_CN", nativeCopy: "en" });
  setup(h);
  const panel = h.open();
  panel.querySelector("[data-bilayer-entry]").click();
  const back = column(panel).querySelector("[data-bilayer-back]");
  assert.equal(back.textContent, "← Back", "宿主语言 en 时注入宿主 UI 的返回行为英文");
  assert.equal(back.getAttribute("aria-label"), "Back");
  h.adapter.dispose();
});
test("nested Chrome panel inserts beside audio and subtitles without collapsing native columns", () => {
  const h = harness({ nested: true });
  const panel = h.open({ notify: false });
  const container = panel.children[0];
  const native = [...container.children];
  const widths = native.map((node) => node.getBoundingClientRect().width);
  const choices = [];
  native.forEach((node, index) => node.querySelector("li").addEventListener("click", () => choices.push(index)));
  setup(h);
  assert.ok(column(panel).parentElement === container, "Bilayer must share the audio/subtitle columns container");
  assert.deepEqual(native.map((node) => node.getBoundingClientRect().width), widths);
  assert.equal(panel.querySelector("[data-bilayer-entry]").hidden, true);
  assert.equal(h.win.getComputedStyle(panel.querySelector("[data-bilayer-entry]")).display, "none");
  native.forEach((node) => node.querySelector("li").click());
  assert.deepEqual(choices, [0, 1]);
  h.adapter.dispose();
  assert.deepEqual(container.children, native);
  assert.deepEqual(native.map((node) => node.getAttribute("style")), [null, null]);
});
test("the same Netflix panel keeps Off hidden across caption gaps and restores the host item on disable", () => {
  const h = harness();
  try {
    const controller = setup(h);
    h.report();
    const panel = h.open();
    const off = panel.querySelector('li[data-uia="subtitle-item-selected-Desactivado"]');
    const bilayerColumn = column(panel);
    const offRule = /\[data-bilayer-native-off\]\s*\{\s*display:\s*none\s*!important/;
    const menuStyle = panel.querySelectorAll("style").find((style) => offRule.test(style.textContent));
    assert.ok(menuStyle);
    assert.equal(h.adapter.geometry.getFrame().frame, null, "open panel suppresses the coverage frame");
    for (const cueActive of [true, false, true, false]) {
      h.adapter.setNativeSubtitlesHidden(cueActive);
      h.flush();
      const rendererStyle = h.doc.querySelector("#bilayer-native-hide-style");
      assert.equal(Boolean(rendererStyle), cueActive);
      assert.equal(offRule.test(rendererStyle?.textContent ?? ""), false);
      assert.equal(panel.querySelector("[data-bilayer-native-off]"), off);
      assert.equal(column(panel), bilayerColumn);
      assert.equal(menuStyle.isConnected, true);
    }
    panel.hidden = true;
    h.flush();
    assert.ok(h.adapter.geometry.getFrame().frame, "a retained closed panel releases the coverage frame");
    h.adapter.nativeMenu.setActive(false);
    controller.update();
    assert.equal(off.isConnected, true);
    assert.equal(off.hasAttribute("data-bilayer-native-off"), false);
    assert.equal(menuStyle.isConnected, false);
    assert.equal(column(panel), null);
    h.adapter.nativeMenu.setActive(true);
    controller.update();
    assert.equal(panel.querySelector("[data-bilayer-native-off]"), off);
  } finally {
    h.adapter.dispose();
  }
});
test("updates retain native scroll and focused choice; actions use the shared whitelist", () => {
  const h = harness();
  let value = model;
  const actions = [];
  const controller = setup(h, { render: () => value, onAction: (action) => actions.push(action) });
  const panel = h.open();
  const nativeList = panel.children[1].querySelector("ul");
  nativeList.scrollTop = 73;
  let items = column(panel).querySelectorAll("li");
  items.find((item) => item.getAttribute("data-bilayer-item") === "ai").focus();
  value = { ...model, title: "Updated" };
  controller.update();
  assert.equal(nativeList.scrollTop, 73);
  assert.equal(h.doc.activeElement.getAttribute("data-bilayer-item"), "ai");
  items = column(panel).querySelectorAll("li");
  items.find((item) => item.getAttribute("data-bilayer-item") === "off").click();
  const key = items.find((item) => item.getAttribute("data-bilayer-item") === "auto").fire("keydown", " ");
  items.find((item) => item.getAttribute("data-bilayer-item") === "ai").click();
  assert.equal(key.prevented, true);
  assert.equal(key.stopped, true);
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [
    { type: "secondSubtitle", value: { kind: "off" } },
    { type: "secondSubtitle", value: { kind: "auto" } },
    { type: "secondSubtitle", value: { kind: "ai" } }
  ]);
  h.adapter.dispose();
});

test("an unchanged-model refresh preserves a pressed track and its action", () => {
  const h = harness();
  const actions = [];
  const controller = setup(h, { onAction: (action) => actions.push(action) });
  const panel = h.open();
  const pressed = column(panel).querySelectorAll("li").find((item) => item.getAttribute("data-bilayer-item") === "track:ja-key");
  pressed.fire("pointerdown");
  controller.update();
  const after = column(panel).querySelectorAll("li").find((item) => item.getAttribute("data-bilayer-item") === "track:ja-key");
  assert.equal(after, pressed);
  pressed.fire("pointerup");
  pressed.click();
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [{ type: "secondSubtitle", value: { kind: "track", trackKey: "ja-key" } }]);
  h.adapter.dispose();
});


test("native track action carries the canonical track key", () => {
  const h = harness();
  const actions = [];
  h.report();
  setup(h, {
    render: () => ({ title: model.title, items: [{ id: "track:ja-key", label: "日本語", selected: false, disabled: false, hint: "" }] }),
    onAction: (action) => actions.push(action),
  });
  const panel = h.open();
  column(panel).querySelector("li").click();
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [{
    type: "secondSubtitle", value: { kind: "track", trackKey: "ja-key" },
  }]);
  h.adapter.dispose();
});

test("secondary column delegates native close to its menu layer", async () => {
  const { modules } = secondaryColumnGraph.run();
  let closeCalls = 0;
  let options;
  let quickOpens = 0;
  let appearanceOpens = 0;
  const nativeMenu = {
    close() { closeCalls += 1; },
    observe(value) { options = value; return { status: "mounted", update() {}, dispose() {} }; }
  };
  const controller = modules.column.createSecondarySubtitleColumn({
    adapter: { nativeMenu },
    getState: () => ({}),
    onAction: () => true,
    openQuickMenu: () => { quickOpens += 1; },
    openAppearance: () => { appearanceOpens += 1; },
    onUnsupported() {}
  });

  options.onMore();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(closeCalls, 0, "More's native menu activation already owns Escape");
  assert.equal(quickOpens, 1);
  options.onOpenAppearance();
  assert.equal(closeCalls, 0, "Options' native interception already owns Escape");
  assert.equal(appearanceOpens, 1);
  controller.dispose();
});
test("More closes native panel before opening the compact menu on the next frame at the native anchor", () => {
  const h = harness();
  let opens = 0;
  setup(h, { onMore: () => opens++ });
  const panel = h.open();
  let escapes = 0;
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") escapes += 1;
  });
  const more = column(panel).querySelectorAll("li").find((item) => item.getAttribute("data-bilayer-item") === "more");
  assert.ok(more, "More 动作必须存在");
  more.click();
  assert.equal(escapes, 1, "More closes the native panel once before forwarding");
  assert.equal(opens, 0);
  h.adapter.nativeMenu.close();
  assert.equal(escapes, 1, "a repeated close is idempotent while the same panel remains open");
  h.flush();
  assert.equal(opens, 1);
  panel.hidden = true;
  h.adapter.nativeMenu.close();
  assert.equal(escapes, 1, "closing an already hidden panel dispatches no Escape");
  assert.equal(h.adapter.controls.getAnchor(), h.toggle);
  h.adapter.dispose();
});
test("scoped observers, video identity and controls survive root replacement and dispose is idempotent", () => {
  const h = harness();
  const videos = [];
  const stop = h.adapter.observeVideos((video) => videos.push(video));
  setup(h);
  const panel = h.open();
  h.flush();
  assert.equal(videos.length, 1);
  assert.equal(h.adapter.controls.getMount().before, h.spacer);
  assert.ok(h.observers.filter((o) => o.connected).every((o) => o.target !== h.root || !o.options.subtree));
  h.wrapper.remove();
  h.flush();
  assert.equal(h.adapter.controls.getMount(), null);
  const replacement = h.player.cloneNode(true);
  replacement.rect = h.player.rect;
  h.player.remove();
  h.root.append(replacement);
  h.flush();
  assert.equal(h.adapter.geometry.getFrame().playerBounds.width, 1200);
  assert.ok(h.observers.some((o) => o.connected && o.target === replacement));
  assert.ok(h.observers.filter((o) => o.target === h.player).every((o) => !o.connected));
  h.adapter.dispose();
  h.adapter.dispose();
  stop();
  assert.equal(column(panel), null);
  assert.ok(h.observers.every((o) => !o.connected));
  assert.equal(h.frames.size, 0);
});
test("narrow hidden column keeps its measured width across repeated observer refreshes", () => {
  const h = harness({ width: 550 });
  setup(h);
  const panel = h.open();
  panel.rect = { left: 10, top: 50, width: 500, height: 400, right: 510, bottom: 450 };
  const ours = column(panel);
  const entry = panel.querySelector("[data-bilayer-entry]");
  assert.equal(ours.hidden, true);
  ours.scrollWidth = 0;
  for (let i = 0; i < 3; i++) {
    h.flush();
    assert.equal(entry.hidden, false);
    assert.equal(ours.hidden, true);
  }
  h.adapter.dispose();
});
test("structural recovery remounts the native menu and removes the fallback condition", () => {
  const h = harness();
  const controller = setup(h);
  const panel = h.open();
  const original = panel.children[1];
  original.remove();
  h.flush();
  assert.equal(controller.status, "unavailable");
  assert.equal(column(panel), null);
  panel.append(original);
  h.flush();
  assert.equal(controller.status, "mounted");
  assert.ok(column(panel));
  h.adapter.dispose();
});
test("native structure probes reject missing selected, plain or check samples without duplicating fallback notices", () => {
  const changes = [
    (panel) => panel.children[1].querySelectorAll("li")[0].remove(),
    (panel) => panel.children[1].querySelectorAll("li")[1].remove(),
    (panel) => panel.children[1].querySelector("svg").remove()
  ];
  for (const change of changes) {
    const h = harness();
    const panel = h.open();
    change(panel);
    let failures = 0;
    const controller = setup(h, { onUnsupported: () => failures++ });
    assert.equal(controller.status, "unavailable");
    assert.equal(column(panel), null);
    h.flush();
    assert.equal(failures, 1);
    panel.remove();
    h.flush();
    h.player.append(panel);
    h.flush();
    assert.equal(failures, 2, "a new panel appearance may notify again");
    h.adapter.dispose();
  }
});
test("an externally removed Bilayer column remounts once and controller disposal prevents reattachment", () => {
  const h = harness();
  const controller = setup(h);
  const panel = h.open();
  column(panel).remove();
  h.flush();
  assert.equal(panel.querySelectorAll("[data-bilayer-native-column]").length, 1);
  controller.dispose();
  controller.update();
  h.flush();
  assert.equal(column(panel), null);
  h.adapter.dispose();
});
 test("Enter, Space, keyup and arrow keys isolate handled menu navigation", () => {
  const h = harness();
  const actions = [];
  setup(h, { onAction: (action) => actions.push(action) });
  const items = column(h.open()).querySelectorAll("li");
  const enter = items[0].fire("keydown", "Enter");
  const space = items[1].fire("keydown", " ");
  const keyup = items[1].fire("keyup", " ");
  const arrow = items[1].fire("keydown", "ArrowDown");
  items[2].fire("keydown", "Enter");
  assert.equal(enter.prevented, true);
  assert.equal(space.stopped, true);
  assert.equal(keyup.stopped, true);
  assert.equal(arrow.prevented, true);
  assert.equal(arrow.stopped, true);
  assert.equal(h.doc.activeElement, items[2]);
  assert.deepEqual(actions.map((action) => action.value.kind).join(","), "off,auto,native");
  h.adapter.dispose();
});

test("Netflix arrow navigation wraps and skips disabled injected rows", () => {
  const h = harness();
  const actions = [];
  const controller = setup(h, {
    render: () => ({ title: "Bilayer", items: [
      { id: "first", label: "First", selected: false, disabled: false, hint: "" },
      { id: "disabled", label: "Unavailable", selected: false, disabled: true, hint: "" },
      { id: "last", label: "Last", selected: false, disabled: false, hint: "" }
    ] }),
    onAction: (action) => actions.push(action)
  });
  const rows = column(h.open()).querySelectorAll("li");
  rows[0].focus();
  const down = rows[0].fire("keydown", "ArrowDown");
  assert.equal(down.prevented, true);
  assert.equal(down.stopped, true);
  assert.equal(h.doc.activeElement, rows[2], "Down skips the disabled row");
  rows[2].fire("keydown", "ArrowDown");
  assert.equal(h.doc.activeElement, rows[0], "Down wraps to the first enabled row");
  rows[0].fire("keydown", "ArrowUp");
  assert.equal(h.doc.activeElement, rows[2], "Up wraps to the last enabled row");
  assert.equal(actions.length, 0);
  controller.dispose();
  h.adapter.dispose();
});
test("controls preserve spacer placement, speed fallback and the connected audio anchor", () => {
  const h = harness();
  const stop = h.adapter.controls.observe(() => {});
  assert.equal(h.adapter.controls.getMount().before, h.spacer);
  const neighbor = new Node("button", h.doc);
  h.spacer.append(neighbor);
  assert.equal(h.adapter.controls.getMount().before, h.wrapper);
  h.spacer.remove();
  assert.equal(h.adapter.controls.getMount().before, h.wrapper);
  h.toggle.setAttribute("data-uia", "control-speed");
  assert.equal(h.adapter.controls.getMount().before, h.wrapper);
  assert.equal(h.adapter.controls.getAnchor(), null);
  h.toggle.setAttribute("data-uia", "control-other");
  assert.equal(h.adapter.controls.getMount(), null);
  h.toggle.setAttribute("data-uia", "control-audio-subtitle");
  assert.equal(h.adapter.controls.getAnchor(), h.toggle);
  h.wrapper.remove();
  assert.equal(h.adapter.controls.getAnchor(), null);
  h.adapter.nativeMenu.close();
  stop();
  h.adapter.dispose();
});
test("an already open panel mounts on subscription and closing it only dispatches Escape to that panel", () => {
  const h = harness();
  h.adapter.nativeMenu.close();
  const panel = h.open();
  let escapes = 0;
  let toggleClicks = 0;
  panel.addEventListener("keydown", (event) => {
    assert.equal(event.key, "Escape");
    assert.equal(event.bubbles, true);
    escapes++;
  });
  h.toggle.addEventListener("click", () => toggleClicks++);
  setup(h);
  assert.ok(column(panel));
  h.adapter.nativeMenu.close();
  assert.equal(escapes, 1);
  assert.equal(toggleClicks, 0);
  h.adapter.dispose();
  assert.equal(column(panel), null);
});
