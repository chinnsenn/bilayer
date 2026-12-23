import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { createDom } from "./helpers/domFixture.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { geometryEnvironment, geometryGraph } from "./helpers/playerGeometryHarness.mjs";
import { menuState } from "./helpers/playerMenuFixture";

const buttonGraph = await prepareModuleGraph({
  modules: { button: new URL("../../extension/src/content/playerSettingsButton.ts", import.meta.url) },
  stubs: [{ specifier: "../../../ui/src/player-menu/controller", code: "export function createPlayerQuickMenu() { return { refresh(){}, update(){}, close(){}, dispose(){} }; }" }],
});
const slotId = "bilayer-player-settings-slot";
const buttonId = "bilayer-player-settings-button";

function setupButton({ orphanCount = 0 } = {}) {
  const { document, window } = createDom({ href: "https://www.youtube.com/watch?v=abcdefghijk" });
  const root = document.createElement("div");
  document.body.append(root);
  let host = document.createElement("div");
  root.append(host);
  const cc = document.createElement("button");
  host.append(cc);
  const orphans = Array.from({ length: orphanCount }, () => {
    const slot = document.createElement("div"), icon = document.createElement("button");
    slot.id = slotId; icon.id = buttonId; slot.append(icon); root.append(slot);
    return slot;
  });
  const { button } = buttonGraph.run({ document, window }).modules;
  let observer;
  const options = {
    adapter: { siteId: "youtube", mediaContext: () => ({ active: true, isPlaybackPage: true, contextKey: "youtube:abcdefghijk" }),
      controls: { getMount: () => ({ host, before: cc }), getAnchor: () => cc,
        observe(fn) { observer = fn; fn(); return () => { observer = undefined; }; } } },
    pageDocument: document, pageWindow: window, iconUrl: "chrome-extension://test/icon.png", onAction: () => true,
    openSettings: async () => ({ ok: true }), getState: () => ({ settings: { enabled: true }, session: {} }),
  };
  return { root, document, cc, orphans, install: () => button.createPlayerSettingsButton(options), notify: () => observer?.(),
    move(kind) {
      if (kind === "reorder") host.insertBefore(cc, host.firstElementChild);
      if (kind === "nest") { const nested = document.createElement("div"); host.append(nested); nested.append(cc); host = nested; }
      if (kind === "replace") { const replaced = document.createElement("div"); root.append(replaced); replaced.append(cc); host.remove(); host = replaced; }
    } };
}

test("D037 33fc1061 preserves one adjacent glyph across host reorder, nesting and replacement", () => {
  for (const first of ["reorder", "nest", "replace"]) for (const second of ["reorder", "nest", "replace"]) {
    const fixture = setupButton();
    const api = fixture.install();
    const node = fixture.document.getElementById(buttonId);
    assert.ok(node);
    for (const event of [first, second, second]) {
      fixture.move(event);
      fixture.notify();
      assert.equal(fixture.document.getElementById(buttonId), node);
      assert.equal(node.parentElement.nextElementSibling, fixture.cc);
      assert.equal(fixture.document.querySelectorAll(`#${buttonId}`).length, 1);
    }
    api.focus();
    api.dispose();
    fixture.notify();
    assert.equal(fixture.document.getElementById(buttonId), null);
    assert.equal(fixture.document.activeElement, fixture.cc);
    assert.equal(fixture.cc.isConnected, true);
  }
});

test("D053 17811fbb d2590052 repeated glyph installs remove stale host nodes and runtime disposal detaches survivors", () => {
  for (const orphanCount of [0, 1, 2]) for (const reinstallCount of [1, 2, 3]) {
    const f = setupButton({ orphanCount });
    for (let install = 0; install < reinstallCount; install++) {
      const controller = f.install();
      const button = f.document.getElementById(buttonId);
      assert.ok(button);
      assert.equal(f.document.querySelectorAll(`#${buttonId}`).length, 1);
      assert.equal(f.install(), controller);
      assert.ok(f.orphans.every((slot) => !slot.isConnected));
      controller.dispose();
      assert.equal(button.isConnected, false);
    }
  }
});

const menuGraph = await geometryGraph(new URL("../../ui/src/player-menu/controller.ts", import.meta.url));

test("D053 17811fbb d2590052 geometry retry preserves opener focus and keyboard close restores it", async () => {
  vi.useFakeTimers();
  try {
    for (const readyAt of [1, 12, 30, 31, Infinity]) {
      const environment = geometryEnvironment();
      const nextFrame = [];
      let frame = 0;
      const geometry = environment.adapter.geometry;
      const read = geometry.getFrame;
      geometry.getFrame = () => frame >= readyAt ? read() : { playerBounds: null };
      const { document, window: win } = environment.globals;
      const outside = document.createElement("button");
      const keyListeners = new Set();
      const focus = (element) => { document.activeElement = element; };
      environment.button.focus = () => focus(environment.button);
      outside.focus = () => focus(outside);
      document.addEventListener = (event, listener, capture) => { if (event === "keydown" && !capture) keyListeners.add(listener); };
      document.removeEventListener = (event, listener, capture) => { if (event === "keydown" && !capture) keyListeners.delete(listener); };
      environment.button.focus();
      win.requestAnimationFrame = (fn) => { nextFrame.push(fn); return nextFrame.length; };
      win.cancelAnimationFrame = () => {};
      const { consumer } = menuGraph.run({ ...environment.globals, setTimeout, clearTimeout, setInterval, clearInterval }).modules;
      const controller = consumer.createPlayerQuickMenu({ adapter: environment.adapter, pageDocument: environment.globals.document,
        pageWindow: win, getButton: () => environment.button, getAnchor: () => environment.button,
        getState: menuState, onAction: () => true, onOpenSettings() {} });
      try {
        assert.equal(controller.open(), true);
        await vi.runAllTimersAsync();
        const portal = environment.mount.children[0];
        assert.notEqual(portal.style.visibility, "visible");
        let last;
        while (nextFrame.length && frame < 32) {
          last = nextFrame.shift();
          if (frame === 10 && readyAt === Infinity) outside.focus();
          last(++frame);
          await vi.runAllTimersAsync();
        }
        const visible = readyAt <= 30;
        assert.equal(frame, Math.min(readyAt, 30));
        assert.equal(controller.opened, visible);
        if (visible) {
          assert.equal(portal.style.visibility, "visible");
          const stage = environment.apps[0].root;
          const menuItem = stage.firstElementChild;
          menuItem.focus = () => focus(menuItem);
          menuItem.focus();
          assert.equal(keyListeners.size, 1);
          let handled = false;
          for (const onKeyDown of keyListeners) onKeyDown({ key: "Escape", target: menuItem, preventDefault() { handled = true; } });
          assert.equal(handled, true);
          assert.equal(document.activeElement, environment.button);
          assert.equal(controller.opened, false);
        } else {
          assert.equal(environment.button.attributes.get("aria-expanded"), "false");
          assert.equal(document.activeElement, readyAt === Infinity ? outside : environment.button);
        }
        assert.equal(keyListeners.size, 0);
        controller.dispose();
        last?.(999);
        await vi.runAllTimersAsync();
        assert.equal(controller.opened, false);
        assert.equal(environment.mount.children.includes(portal), false);
      } finally { controller.dispose(); }
    }
  } finally { vi.useRealTimers(); }
});

test("D046 7a6e0580 7b5fd43d e63d220c 6e2f549d 7b0ebb1d drawer inset constrains the edit toolbar and restores its original bounds", () => {
  for (const width of [40, 280, 440]) for (const role of ["primary", "secondary"]) {
    const { overlay, primary, secondary, edit, host } = createOverlay();
    try {
      overlay.applySettings(createDefaultSettings("en"));
      overlay.render({ primaryCues: ["Upper"], secondaryCues: ["Lower"] });
      for (const [index, line] of [primary, secondary].entries()) {
        line.rect = { left: 120, top: 300 + index * 100, width: 400, height: 50 };
        line.children[0].rect = { ...line.rect };
      }
      edit.done.rect = { left: 0, top: 0, width: 80, height: 24 };
      overlay.setEditMode({ role, labels: { done: "Done" } });
      const base = Number.parseFloat(edit.done.style.left);
      const baseline = [host.style["--primary-subtitle-center"], host.style["--secondary-subtitle-center"]];
      for (const actual of [width, width / 2, width, 0]) {
        overlay.setRightInset(actual);
        assert.equal(Number.parseFloat(edit.done.style.left), base - actual);
        assert.equal(host.dataset.drawerInset, actual ? "true" : undefined);
        assert.deepEqual([host.style["--primary-subtitle-center"], host.style["--secondary-subtitle-center"]], baseline);
      }
    } finally { overlay.unmount(); }
  }
});

test("D056 7b5fd43d 4d538b54 14942d1f overlay emits one final drag write and cancels interrupted gestures", () => {
  const labels = { positionReadout: "Position {{p1}}%", move: "Move" };
  for (const offsets of [[6], [6, 12, 18], [20, -10, 28]]) for (const finish of ["pointerup", "pointercancel"]) {
    const { overlay, primary, secondary, host } = createOverlay();
    overlay.applySettings(createDefaultSettings("en"));
    overlay.render({ primaryCues: ["First"], secondaryCues: ["Second"] });
    primary.rect = { left: 200, top: 300, width: 800, height: 60 };
    secondary.rect = { left: 200, top: 500, width: 800, height: 60 };
    primary.children[0].rect = { left: 300, top: 300, width: 400, height: 50 };
    secondary.children[0].rect = { left: 300, top: 500, width: 400, height: 50 };
    const intents = [];
    overlay.setEditIntentHandler((intent) => intents.push(intent));
    overlay.setEditMode({ role: "primary", labels });
    try {
      primary.dispatch("pointerdown", { target: primary.children[0], clientY: 325, pointerId: 7, pointerType: "touch", button: 0 });
      for (const offset of offsets) primary.dispatch("pointermove", { clientY: 325 + offset, pointerId: 7 });
      assert.equal(intents.some(({ type }) => type === "commit"), false);
      const preRelease = parseFloat(host.style["--primary-subtitle-center"]);
      assert.notEqual(preRelease, 67);
      primary.dispatch(finish, { clientY: 325 + offsets.at(-1), pointerId: 7 });
      primary.dispatch("pointerup", { clientY: 800, pointerId: 7 });
      const commits = intents.filter(({ type }) => type === "commit");
      assert.deepEqual(commits.map(({ edit }) => [edit.role, edit.field, edit.value]), finish === "pointerup" ? [["primary", "CenterY", preRelease]] : []);
      if (finish === "pointercancel") assert.equal(host.style["--primary-subtitle-center"], "67vh");
    } finally { overlay.unmount(); }
  }
});
