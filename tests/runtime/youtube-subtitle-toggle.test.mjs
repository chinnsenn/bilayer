import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({
  modules: { toggle: new URL("../../extension/src/content/youtubeSubtitleToggle.ts", import.meta.url) }
});

function element(tagName, { attrs = {}, contentEditable = false } = {}) {
  const node = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    isContentEditable: contentEditable,
    contains() {
      return false;
    },
    getAttribute: (name) => attrs[name] ?? null,
    hasAttribute: (name) => Object.hasOwn(attrs, name)
  };
  return node;
}

function keyEvent(key, path, overrides = {}) {
  return {
    key,
    keyCode: undefined,
    repeat: false,
    isComposing: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      this.immediateStopped = true;
    },
    composedPath: () => path,
    ...overrides
  };
}

function createHarness() {
  const listeners = new Map();
  const pageDocument = { activeElement: null };
  const pageWindow = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    }
  };
  const player = element("div");
  const input = element("input");
  const contentEditable = element("div", { contentEditable: true });
  const textbox = element("div", { attrs: { role: "textbox" } });
  const settingsPanel = element("div", { attrs: { "data-bilayer-player-settings": "" } });
  const contextMenuHost = element("div", { attrs: { id: "bilayer-subtitle-context-menu" } });
  const body = element("body");
  const root = {
    contains: (candidate) =>
      [player, input, contentEditable, textbox, settingsPanel].includes(candidate)
  };
  const { modules } = graph.run({ window: pageWindow, document: pageDocument });
  let toggles = 0;
  const controller = modules.toggle.createYouTubeSubtitleToggle({
    pageWindow,
    pageDocument,
    getPlayerRoot: () => root
  });
  const bound = controller.bind({ onToggleVisibility: () => toggles++ });
  bound.update({ active: true, visible: true, siteLanguage: "en" });
  const fire = (type, event) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  return {
    controller,
    bound,
    player,
    input,
    contentEditable,
    textbox,
    settingsPanel,
    contextMenuHost,
    body,
    pageDocument,
    fire,
    count: () => toggles
  };
}

test("c and Shift+C toggle this playback once per complete gesture", () => {
  const h = createHarness();
  const down = keyEvent("c", [h.player]);
  h.fire("keydown", down);
  assert.equal(h.count(), 1);
  assert.equal(down.defaultPrevented, true, "接管期间 c 不进入宿主快捷键");
  assert.equal(down.immediateStopped, true);
  h.fire("keyup", keyEvent("c", [h.player]));
  h.fire("keydown", keyEvent("C", [h.player]));
  assert.equal(h.count(), 2, "Shift+C 的 key 为大写 C，仍按 c 处理");
  h.controller.dispose();
});

test("Shift+C releases cleanly when Shift is released before C, and blur clears a held claim", () => {
  const h = createHarness();
  h.fire("keydown", keyEvent("Shift", [h.player], { code: "ShiftLeft", shiftKey: true }));
  h.fire("keydown", keyEvent("C", [h.player], { code: "KeyC", shiftKey: true }));
  assert.equal(h.count(), 1);

  h.fire("keyup", keyEvent("Shift", [h.player], { code: "ShiftLeft" }));
  const cRelease = keyEvent("c", [h.player], { code: "KeyC" });
  h.fire("keyup", cRelease);
  assert.equal(cRelease.defaultPrevented, true, "keyup still matches the claimed physical C after Shift is released");
  assert.equal(cRelease.immediateStopped, true);

  h.fire("keydown", keyEvent("c", [h.player]));
  assert.equal(h.count(), 2, "the next C is a new gesture");
  h.fire("keyup", keyEvent("c", [h.player]));
  h.fire("keydown", keyEvent("C", [h.player]));
  assert.equal(h.count(), 3);
  h.fire("blur", {});
  h.fire("keydown", keyEvent("c", [h.player]));
  assert.equal(h.count(), 4, "blur releases the claim when no keyup arrives");
  h.controller.dispose();
});

test("a held key toggles once and its repeat events are consumed", () => {
  const h = createHarness();
  h.fire("keydown", keyEvent("c", [h.player]));
  for (let n = 0; n < 5; n++) {
    const repeat = keyEvent("c", [h.player], { repeat: true });
    h.fire("keydown", repeat);
    assert.equal(repeat.immediateStopped, true, "长按的重复事件仍交给页面，但不再切换");
  }
  assert.equal(h.count(), 1);
  h.fire("keydown", keyEvent("c", [h.player], { repeat: true }));
  assert.equal(h.count(), 1, "独立的 repeat 事件同样排除");
  h.controller.dispose();
});

test("YouTube C is consumed inside the closed subtitle menu host without toggling", () => {
  const h = createHarness();
  const down = keyEvent("c", [h.contextMenuHost]);
  h.fire("keydown", down);
  assert.equal(h.count(), 0);
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.immediateStopped, true);

  const press = keyEvent("c", [h.contextMenuHost]);
  h.fire("keypress", press);
  const up = keyEvent("c", [h.contextMenuHost]);
  h.fire("keyup", up);
  assert.equal(press.immediateStopped, true);
  assert.equal(up.immediateStopped, true);

  h.fire("keydown", keyEvent("c", [h.player]));
  assert.equal(h.count(), 1, "菜单手势释放后，独立 C 仍能正常接管");
  h.controller.dispose();
});

test.each([
  ["editable input", (h) => h.input],
  ["contenteditable", (h) => h.contentEditable],
  ["textbox role", (h) => h.textbox],
  ["Bilayer settings panel", (h) => h.settingsPanel]
])("%s keeps the shortcut out of editing surfaces", (_name, target) => {
  const h = createHarness();
  const event = keyEvent("c", [target(h)]);
  h.fire("keydown", event);
  assert.equal(h.count(), 0);
  assert.equal(event.defaultPrevented, false);
  h.controller.dispose();
});


test.each([
  ["isComposing", { isComposing: true }],
  ["Process", { key: "Process" }]
])("IME composition (%s) is excluded", (_name, overrides) => {
  const h = createHarness();
  const event = keyEvent("c", [h.player], overrides);
  h.fire("keydown", event);
  assert.equal(h.count(), 0);
  h.controller.dispose();
});


test("focus outside the player is excluded even when the event path passes the document", () => {
  const h = createHarness();
  h.pageDocument.activeElement = h.body;
  const event = keyEvent("c", [h.body]);
  h.fire("keydown", event);
  assert.equal(h.count(), 0);
  h.controller.dispose();
});


test("inactive takeover and disposal release the capture listeners", () => {
  const h = createHarness();
  h.bound.update({ active: false, visible: true, siteLanguage: "en" });
  h.fire("keydown", keyEvent("c", [h.player]));
  assert.equal(h.count(), 0);
  h.bound.update({ active: true, visible: true, siteLanguage: "en" });
  h.controller.dispose();
  h.fire("keydown", keyEvent("c", [h.player]));
  assert.equal(h.count(), 0, "dispose 后不再拦截页面快捷键");
});
