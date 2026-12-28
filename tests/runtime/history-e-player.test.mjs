/**
 * [INPUT]: Real overlay, shortcut, drawer and prompt controllers plus repository geometry/DOM fixtures.
 * [OUTPUT]: D148/D149/D160/D164/D174/D176 deterministic lifecycle and geometry properties.
 * [POS]: History E player entry tests; no stylesheet matching or synthetic implementation oracle.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { DEFAULT_SETTINGS } from "../../extension/src/settingsDefaults";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { geometryEnvironment, geometryGraph } from "./helpers/playerGeometryHarness.mjs";
const graph = await prepareModuleGraph({ modules: {
  toggle: new URL("../../extension/src/content/youtubeSubtitleToggle.ts", import.meta.url),
  drawer: new URL("../../extension/src/content/settingsDrawer.ts", import.meta.url),
} });
const promptsGraph = await geometryGraph(new URL("../../extension/src/content/playerPrompts.ts", import.meta.url));
const labels = { done: "done", move: "sample", size: "size", width: "width", band: "band",
  positionReadout: "position {{p1}}%", sizeReadout: "size {{p1}}px", widthReadout: "width {{p1}}%" };
function words(alphabet, length) {
  if (!length) return [[]];
  return words(alphabet, length - 1).flatMap(prefix => alphabet.map(x => [...prefix, x]));
}
function key(key, path, patch = {}) {
  return { key, code: "KeyC", repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false,
    defaultPrevented: false, stopped: false, composedPath: () => path,
    preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...patch };
}
function node(tagName, attrs = {}) {
  return { nodeType: 1, tagName: tagName.toUpperCase(), isContentEditable: false,
    contains: () => false, getAttribute: name => attrs[name] ?? null, hasAttribute: name => name in attrs };
}

test("D149 f17ea245 4669feb3 exhaustive physical-key event words toggle once per claimed gesture", () => {
  for (const sequence of words(["down", "repeat", "press", "up", "blur"], 4)) {
    const listeners = new Map(), player = node("div");
    const pageWindow = { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) };
    const pageDocument = { activeElement: player };
    const { toggle } = graph.run({ window: pageWindow, document: pageDocument }).modules;
    let actual = 0, expected = 0, held = false;
    const controller = toggle.createYouTubeSubtitleToggle({ pageWindow, pageDocument, getPlayerRoot: () => ({ contains: target => target === player }) });
    controller.bind({ onToggleVisibility: () => actual++ }).update({ active: true, visible: true, siteLanguage: "en" });
    for (const command of sequence) {
      const event = key("c", [player], { repeat: command === "repeat" });
      const wasHeld = held;
      if (command === "down" && !held) { held = true; expected++; }
      if (command === "up" || command === "blur") held = false;
      const type = ({ down: "keydown", repeat: "keydown", press: "keypress", up: "keyup", blur: "blur" })[command];
      listeners.get(type)?.(event);
      assert.equal(actual, expected, JSON.stringify(sequence));
      if ((!wasHeld && command === "down") || (wasHeld && ["repeat", "press", "up"].includes(command))) {
        assert.equal(event.defaultPrevented, true, `${sequence}: ${command}`);
        assert.equal(event.stopped, true);
      }
    }
    controller.dispose();
    listeners.get("keydown")?.(key("c", [player]));
    assert.equal(actual, expected, "disposed shortcuts cannot consume another gesture");
  }
  for (const target of [node("input"), node("textarea"), node("div", { role: "textbox" }), node("div", { "data-bilayer-player-settings": "" }), node("div")]) {
    const listeners = new Map();
    const pageWindow = { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) };
    const pageDocument = { activeElement: target };
    const { toggle } = graph.run({ window: pageWindow, document: pageDocument }).modules;
    let toggles = 0;
    const controller = toggle.createYouTubeSubtitleToggle({ pageWindow, pageDocument, getPlayerRoot: () => ({ contains: el => el === target && target.tagName !== "DIV" || el.getAttribute?.("role") === "textbox" }) });
    controller.bind({ onToggleVisibility: () => toggles++ }).update({ active: true, visible: true });
    const event = key("c", [target]);
    listeners.get("keydown")?.(event);
    assert.equal(toggles, 0);
    assert.equal(event.defaultPrevented, false);
    controller.dispose();
  }
  for (const claimedByMenu of [false, true]) {
    const listeners = new Map(), player = node("div"), menu = node("div", { id: "bilayer-subtitle-context-menu" });
    const pageWindow = { addEventListener: (type, listener) => listeners.set(type, listener), removeEventListener: (type) => listeners.delete(type) };
    const pageDocument = { activeElement: player };
    const { toggle } = graph.run({ window: pageWindow, document: pageDocument }).modules;
    let toggles = 0;
    const bound = toggle.createYouTubeSubtitleToggle({ pageWindow, pageDocument, getPlayerRoot: () => player })
      .bind({ onToggleVisibility: () => toggles++ });
    bound.update({ active: true, visible: true });
    const first = key("c", claimedByMenu ? [menu, player] : [player]);
    listeners.get("keydown")(first);
    assert.equal(first.defaultPrevented, true);
    assert.equal(toggles, Number(!claimedByMenu));
    bound.update({ active: false, visible: true });
    const released = key("c", [player]);
    listeners.get("keyup")(released);
    assert.equal(released.defaultPrevented, true);
    const native = key("c", [player]);
    listeners.get("keydown")(native);
    assert.equal(native.defaultPrevented, false);
    assert.equal(toggles, Number(!claimedByMenu));
    bound.dispose();
  }
});

test("D149 4669feb3 Shift-first release keeps the C gesture claimed through lowercase keyup", () => {
  for (const shiftCode of ["ShiftLeft", "ShiftRight"]) for (const cCode of ["KeyC", ""]) {
    const player = node("div"), outside = node("button"), native = [];
    const pageWindow = new EventTarget(), pageDocument = { activeElement: player };
    const { toggle } = graph.run({ window: pageWindow, document: pageDocument }).modules;
    let toggles = 0;
    const controller = toggle.createYouTubeSubtitleToggle({ pageWindow, pageDocument, getPlayerRoot: () => player });
    const bound = controller.bind({ onToggleVisibility: () => toggles++ });
    bound.update({ active: true, visible: true });
    for (const type of ["keydown", "keypress", "keyup"]) pageWindow.addEventListener(type, event => native.push([type, event.key]));
    const fire = (type, name, code, shiftKey, repeat = false, target = player) => {
      const event = Object.assign(new Event(type, { cancelable: true }), { key: name, code, shiftKey, repeat,
        composedPath: () => [target] });
      pageWindow.dispatchEvent(event);
      return event.defaultPrevented;
    };
    try {
      assert.equal(fire("keydown", "Shift", shiftCode, true), false);
      assert.equal(fire("keydown", "C", cCode, true), true);
      assert.equal(fire("keypress", "C", cCode, true), true);
      assert.equal(fire("keyup", "Shift", shiftCode, false), false);
      assert.equal(fire("keydown", "c", cCode, false, true), true);
      pageDocument.activeElement = outside;
      bound.update({ active: false, visible: false });
      assert.equal(fire("keyup", "c", cCode, false, false, outside), true);
      assert.equal(toggles, 1);
      assert.equal(fire("keydown", "c", cCode, false), false);
      assert.equal(fire("keyup", "c", cCode, false), false);
      bound.update({ active: true, visible: false });
      assert.equal(fire("keydown", "c", cCode, false, false, outside), false);
      assert.equal(fire("keydown", "c", cCode, false), true);
      pageWindow.dispatchEvent(new Event("blur"));
      assert.equal(fire("keydown", "c", cCode, false), true);
      assert.equal(toggles, 3);
      assert.deepEqual(native, [["keydown", "Shift"], ["keyup", "Shift"], ["keydown", "c"], ["keyup", "c"], ["keydown", "c"]]);
    } finally { controller.dispose(); }
  }
});

test("D148 4669feb3 empty edit samples cannot survive role changes or revive after exit", () => {
  for (const role of ["primary", "secondary"]) for (const hasOther of [false, true]) {
    const h = createOverlay();
    const other = role === "primary" ? "secondary" : "primary";
    h.overlay.applySettings(DEFAULT_SETTINGS);
    h.overlay.render({ [`${role}Cues`]: [], [`${other}Cues`]: hasOther ? ["real"] : [] });
    const selected = h[role];
    h.overlay.setEditMode({ role, labels });
    assert.equal(selected.children[0].textContent, "sample");
    assert.equal(selected.hidden, false);
    h.overlay.setEditMode(null);
    assert.equal(selected.hidden, true);
    assert.equal(selected.children.length, 0);
    h.overlay.render({ [`${role}Cues`]: [], [`${other}Cues`]: hasOther ? ["real"] : [] });
    assert.equal(selected.hidden, true);
    if (hasOther) assert.equal(h[other].children[0].textContent, "real");
    h.overlay.unmount();
  }
});

test("D148 4669feb3 degenerate frame gestures do not capture or commit; large hitboxes stay disjoint", () => {
  for (const frame of [{ width: 0, height: 720 }, { width: 1280, height: 0 }, { width: 0, height: 0 }]) {
    const h = createOverlay({ coordinateSpace: "player", getMountTarget: () => ({ append() {} }),
      getMountFrame: () => ({ left: 0, top: 0, ...frame }) });
    const intents = [];
    h.overlay.applySettings(DEFAULT_SETTINGS);
    h.overlay.render({ primaryCues: ["real"] });
    h.primary.rect = { left: 0, top: 100, width: 100, height: 40 };
    h.primary.children[0].rect = h.primary.rect;
    h.overlay.setEditIntentHandler(intent => intents.push(intent));
    h.overlay.setEditMode({ role: "primary", labels });
    h.primary.dispatch("pointerdown", { target: h.primary.children[0], clientY: 110, pointerId: 7, pointerType: "touch", button: 0 });
    h.primary.dispatch("pointermove", { clientY: 150, pointerId: 7 });
    h.primary.dispatch("pointerup", { clientY: 150, pointerId: 7 });
    assert.equal(h.primary.captured.size, 0);
    assert.equal(intents.some(i => i.type === "commit" || i.type === "preview"), false);
    assert.ok(!Object.values(h.host.style).some(v => String(v).includes("NaN")));
    h.overlay.unmount();
  }
  for (const width of [1279, 1280, 1281, 2560, 3840]) {
    const mount = { append() {} };
    const h = createOverlay({ coordinateSpace: "player", getMountTarget: () => mount,
      getMountFrame: () => ({ left: 0, top: 0, width, height: 720 }) });
    const commits = [];
    h.overlay.setEditIntentHandler((intent) => { if (intent.type === "commit") commits.push(intent.edit); });
    h.overlay.applySettings({ ...DEFAULT_SETTINGS, primaryMaxWidth: 70 });
    h.overlay.render({ primaryCues: ["full width"] });
    h.primary.rect = { left: 0, top: 300, width, height: 60 };
    h.primary.children[0].rect = { left: 0, top: 300, width, height: 50 };
    h.overlay.setEditMode({ role: "primary", labels });
    assert.equal(Number.parseFloat(h.edit.band.style.width), width);
    assert.ok(Number.parseFloat(h.edit.grips["size-top"].style.left) + 25 <= Number.parseFloat(h.edit.grips["width-right"].style.left) - 8);
    for (const [index, [edge, sign]] of [["right", 1], ["left", -1]].entries()) {
      const handle = h.edit.grips[`width-${edge}`];
      const down = { clientX: width / 2, clientY: 325, pointerId: 11, pointerType: "touch", button: 0 };
      handle.dispatch("pointerdown", down);
      handle.dispatch("pointermove", { ...down, clientX: down.clientX + width * 0.05 * sign });
      handle.dispatch("pointerup", down);
      assert.equal(commits.at(-1).field, "MaxWidth");
      assert.equal(commits.at(-1).value, 70 + (index + 1) * 10, `${width}/${edge}`);
      assert.equal(handle.captured.size, 0);
    }
    assert.equal(commits.length, 2);
    h.overlay.unmount();
  }
});

test("D160 2aaf48ca bb12d7f6 repeated Ruby text keeps occurrence refs across reorder and annotation replacement", () => {
  const { overlay, primary } = createOverlay();
  const line = (reading, batchId) => ({ text: "生物", annotations: [{ start: 0, end: 2, surface: "生物", reading }],
    request: { task: "annotation", batchId, cueId: batchId } });
  const a = line("せいぶつ", "first"), b = line("なまもの", "second");
  primary.rect = { left: 100, top: 300, width: 500, height: 120 };
  for (const rows of [[a, b], [b, a], [{ ...b, request: a.request }, { ...a, request: b.request }], [a, b]]) {
    overlay.render({ primaryCues: rows });
    for (const [index, expected] of rows.entries()) {
      const top = 300 + index * 60;
      const node = primary.children[index];
      node.rect = { left: 200, top, width: 300, height: 40 };
      assert.equal(node.textContent, `生物${expected.annotations[0].reading}`);
      const hit = overlay.getContextTarget(250, top + 20);
      assert.equal(hit.text, "生物");
      assert.deepEqual(structuredClone(hit.request), expected.request);
    }
  }
  overlay.unmount();
});

test("D174 7b5fd43d c3d0822a e8a7ab62 frame growth restores configured font without cue DOM churn", () => {
  for (const configured of [12, 26, 70, 80]) {
    let frame = { left: 0, top: 0, width: 1280, height: 720 };
    const target = { append(node) { node.parentNode = this; }, removeChild(node) { node.parentNode = null; } };
    const h = createOverlay({ coordinateSpace: "player", getMountTarget: () => target, getMountFrame: () => frame });
    h.overlay.mount();
    h.overlay.applySettings({ ...DEFAULT_SETTINGS, primaryFontSize: configured });
    h.overlay.render({ primaryCues: ["stable cue"] });
    const cue = h.primary.children[0];
    const original = h.host.style["--player-primary-subtitle-size"];
    const gap = Number.parseFloat(h.host.style["--player-subtitle-line-gap"]);
    assert.equal(Number.parseFloat(original), configured);
    for (const size of [[120, 90], [360, 270], [639, 359], [640, 360], [641, 361], [1280, 720]]) {
      frame = { left: 0, top: 0, width: size[0], height: size[1] };
      h.overlay.refreshLayout();
      h.overlay.render({ primaryCues: ["stable cue"] });
      const actual = Number.parseFloat(h.host.style["--player-primary-subtitle-size"]);
      assert.ok(actual >= 12 && actual <= configured, `${configured}: ${size}: ${actual}`);
      if (size[0] >= 640 && size[1] >= 360) assert.equal(actual, configured);
      else assert.equal(actual, Math.min(configured, Math.max(12, Math.round(size[1] * 1.05) / 10)), `${configured}:${size}`);
      assert.equal(h.primary.children[0], cue);
      const scale = Math.max(0.42, Math.min(size[0] / 640, size[1] / 360, 1));
      assert.equal(Number.parseFloat(h.host.style["--player-subtitle-line-gap"]), Math.round(gap * scale * 10) / 10);
      h.primary.rect = { left: 0, top: 20, width: size[0], height: 60 };
      cue.rect = { left: 0, top: 20, width: size[0], height: 50 };
      h.overlay.setEditMode({ role: "primary", labels });
      h.edit.grips["size-top"].dispatch("keydown", { key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
      const desired = Math.max(18, configured - 1);
      const reported = scale >= 1 ? desired : Math.min(desired, Math.max(12, Math.round(size[1] * 1.05) / 10));
      assert.equal(h.edit.readout.textContent, `size ${reported}px`, `${configured}:${size}`);
      h.overlay.setEditMode(null);
      h.overlay.applySettings({ ...DEFAULT_SETTINGS, primaryFontSize: configured });
    }
    assert.equal(h.host.style["--player-primary-subtitle-size"], original);
    h.overlay.unmount();
  }
});

class DrawerElement {
  constructor(tag, document) { Object.assign(this, { tagName: tag.toUpperCase(), ownerDocument: document, children: [], parentElement: null, style: {}, attrs: {}, listeners: new Map() }); }
  get isConnected() { return !!this.parentElement || this === this.ownerDocument.documentElement; }
  append(...nodes) { for (const n of nodes) { n.remove(); n.parentElement = this; this.children.push(n); } }
  remove() { if (this.parentElement) { const a = this.parentElement.children; a.splice(a.indexOf(this), 1); this.parentElement = null; } }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  attachShadow() { return this.shadow = new DrawerElement("shadow", this.ownerDocument); }
  addEventListener(k, fn) { const a = this.listeners.get(k) ?? []; a.push(fn); this.listeners.set(k, a); }
  removeEventListener(k, fn) { this.listeners.set(k, (this.listeners.get(k) ?? []).filter(x => x !== fn)); }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
  fire(k, e = {}) { for (const fn of [...(this.listeners.get(k) ?? [])]) fn({ target: this, ...e }); }
}
function drawerHarness(reduced = false) {
  const docListeners = new Map(), timers = new Map();
  const document = { activeElement: null, createElement: tag => {
    const el = new DrawerElement(tag, document);
    if (tag === "iframe") el.contentWindow = { postMessage() {} };
    return el;
  }, addEventListener: (k, fn) => docListeners.set(k, fn), removeEventListener: k => docListeners.delete(k) };
  document.documentElement = document.createElement("html");
  document.body = document.createElement("body");
  document.documentElement.append(document.body);
  const target = document.documentElement;
  let id = 0;
  const window = { addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 800,
    matchMedia: () => ({ matches: reduced }), setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: id => timers.delete(id) };
  const { drawer } = graph.run({ document, window }).modules;
  const controller = drawer.createSettingsDrawer({ pageWindow: window, pageDocument: document,
    getUrl: () => "moz-extension://fixture/settings.html?drawer=1#token" });
  return { controller, target, document, docListeners, timers };
}

test("D164 47aa1cf3 3c3d1e3b 4669feb3 stale animation/fallback cleanup cannot remove reopened drawer", () => {
  for (const endings of words(["animation", "fallback"], 3)) {
    const h = drawerHarness();
    for (const end of endings) {
      h.controller.open("ai");
      const old = h.target.children.at(-1), oldFrame = old.shadow.children[1].children[0];
      h.controller.open("appearance");
      assert.equal(old.shadow.children[1].children[0], oldFrame, "changing sections reuses the iframe");
      h.controller.close();
      assert.equal(h.controller.isOpen, false);
      assert.equal(old.attrs["data-state"], "closing");
      assert.equal(old.attrs.inert, "");
      const fallback = [...h.timers.values()].at(-1);
      h.controller.open("ai");
      const current = h.target.children.at(-1);
      if (end === "animation") old.shadow.children[1].fire("animationend", { animationName: "bilayer-settings-drawer-out" });
      else fallback();
      assert.equal(h.controller.isOpen, true);
      assert.equal(current.parentElement, h.target);
      assert.equal(old.parentElement, null);
      fallback();
      assert.equal(current.parentElement, h.target, "duplicated stale completion is idempotent");
    }
    h.controller.dispose();
    assert.deepEqual(h.target.children, [h.document.body]);
    h.controller.open();
    assert.deepEqual(h.target.children, [h.document.body]);
  }
});

test("D164 47aa1cf3 3c3d1e3b 4669feb3 fullscreen reparenting preserves the open iframe and keyboard focus returns to the invoker", () => {
  for (const vendor of ["fullscreen", "webkitFullscreen"]) {
    const h = drawerHarness();
    const full = h.document.createElement("main"), invoker = h.document.createElement("button");
    h.document.body.append(full);
    h.document.body.append(invoker);
    invoker.focus();
    h.controller.open("ai");
    const entry = h.target.children.at(-1);
    const frame = entry.shadow.children[1].children[0];
    const event = vendor === "fullscreen" ? "fullscreenchange" : "webkitfullscreenchange";
    for (const node of [full, null, full, full, null]) {
      h.document[`${vendor}Element`] = node;
      h.docListeners.get(event)();
      assert.equal(entry.parentElement, node ?? h.target);
      assert.equal(entry.shadow.children[1].children[0], frame);
      assert.equal(h.controller.isOpen, true);
    }
    frame.focus();
    h.docListeners.get("keydown")({ key: "Escape", target: frame, defaultPrevented: false, preventDefault() {}, stopPropagation() {} });
    assert.equal(h.controller.isOpen, false);
    assert.equal(h.document.activeElement, invoker);
    assert.equal(entry.parentElement, null);
    assert.equal(h.timers.size, 0);
    h.controller.dispose();
  }
});

test("D164 4669feb3 reduced motion and keyboard release drawer synchronously", () => {
  for (const reduced of [false, true]) for (const keyboard of [false, true]) {
    const h = drawerHarness(reduced);
    h.controller.open();
    const host = h.target.children.at(-1);
    if (keyboard) h.docListeners.get("keydown")({ key: "Escape", target: h.document.body, defaultPrevented: false, preventDefault() {}, stopPropagation() {} });
    else h.controller.close();
    assert.equal(h.controller.isOpen, false);
    assert.equal(host.parentElement === null, reduced || keyboard);
    assert.equal(h.timers.size, reduced || keyboard ? 0 : 1);
    h.controller.dispose();
    assert.deepEqual(h.target.children, [h.document.body]);
  }
});

test("D176 1f4bf702 suppression/update/coach event orders preserve independent guidance and latest prompt", () => {
  for (const sequence of words(["suppress", "resume", "prompt", "coach", "uncoach"], 3)) {
    const h = geometryEnvironment();
    const controller = promptsGraph.run(h.globals).modules.consumer.createPlayerPrompts({ adapter: h.adapter });
    let suppressed = false, current = null, coach = false;
    for (const [index, command] of sequence.entries()) {
      if (command === "suppress" || command === "resume") { suppressed = command === "suppress"; controller.setSuppressed(suppressed); }
      if (command === "prompt") { current = { key: `prompt-${index}`, title: "current", message: "current", close() {} }; controller.update(current); }
      if (command === "coach" || command === "uncoach") {
        coach = command === "coach";
        controller.coach(coach ? [{ message: "coach", target: { x: 100, y: 400, width: 30, height: 20 }, tip: { x: 110, y: 390 } }] : []);
      }
      if (!h.apps.length) continue;
      const props = h.apps[0].props();
      assert.equal(props.prompt?.key ?? null, suppressed ? null : current?.key ?? null, JSON.stringify(sequence));
      assert.equal(props.coach.length, coach ? 1 : 0);
      assert.equal(h.mount.children[0]?.hidden ?? true, !coach && (!current || suppressed));
    }
    controller.dispose();
  }
});
