import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { test, vi } from "vitest";
import { createSettingsNavigation } from "../../extension/src/background/settings_navigation.ts";
import { createSenderContext } from "../../extension/src/background/sender_context.ts";
import { installFullscreenHostManagement } from "../../extension/src/content/fullscreenMount.ts";
import { shouldShowGuidance } from "../../extension/src/onboardingPolicy.ts";
import { createContextTransport } from "../../extension/src/content/extensionTransport.ts";
import { DEFAULT_GUIDANCE, DEFAULT_SETTINGS } from "../../extension/src/settingsDefaults.ts";
import { initialGroup, SETTINGS_GUIDE_STEPS, tabUrl } from "../../ui/src/settings/shell.ts";
import { readVersion, readVersionLabel } from "../../ui/src/settings/about/aboutModel.ts";
import { checkForUpdate, LATEST_RELEASE_API, RELEASES_PAGE } from "../../ui/src/settings/about/updateCheck.ts";
import { createDom, DomElement } from "./helpers/domFixture.mjs";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { compileSfc, createHostRenderer, Host } from "./helpers/vueHost.ts";
import { waitForCondition } from "./helpers/test-wait.mjs";
import { createWorker } from "./helpers/translationWorkerHarness.mjs";

function navigationFixture(rows, promiseApi = false, readTab) {
  const probes = [];
  const updates = [];
  const tabReply = { siteName: "Fixture", liveTranslationPreview: [{ sourceText: "sensitive cue" }] };
  function reply(callback, value) {
    if (promiseApi) return Promise.resolve(value);
    callback(value);
  }
  const runtime = {
    runtime: { id: "fixture", getURL: (path) => `chrome-extension://fixture/${path}`, lastError: null },
    tabs: {
      query(_query, callback) { return reply(callback, rows); },
      get(id) { return readTab ? readTab(id) : Promise.resolve(rows.find((row) => row.id === id)); },
      async update(id, options) { updates.push([id, options]); return { id }; },
      sendMessage(id, message, callback) { probes.push([id, message]); return reply(callback, tabReply); },
    },
    windows: { async update(id, options) { updates.push([id, options]); return { id }; } },
  };
  const navigation = createSettingsNavigation({ runtime, senderContext: createSenderContext({ runtime }), diagnostics: {} });
  const settings = { id: "fixture", frameId: 0, url: "chrome-extension://fixture/settings.html" };
  return { proxy: (message, sender = settings) => navigation.handleTabProxy(message, sender), navigation, settings, probes, updates };
}

test("D120 c8c7aa8 routes determine title disclosure and activation independent of tab order", async () => {
  const definitions = [
    ["https://www.netflix.com/watch/42", true], ["https://www.youtube.com/watch?v=abcdefghijk", true],
    ["https://www.netflix.com/browse", false], ["https://www.youtube.com/", false],
    ["https://example.invalid/watch/42", false], [undefined, false],
  ];
  const rows = definitions.map(([url], index) => ({ id: 101 + index, url, windowId: 17, title: `Title ${index}` }));
  for (const [index, order] of [rows, rows.toReversed(), [...rows.slice(2), ...rows.slice(0, 2)]].entries()) {
    const { proxy, updates } = navigationFixture(order, index % 2 === 1);
    const listing = await proxy({ type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS" });
    assert.equal(listing.ok, true);
    assert.equal(listing.tabs.length, rows.length);
    for (const [position, row] of rows.entries()) {
      const available = definitions[position][1];
      assert.equal(listing.tabs.find(({ id }) => id === row.id).title, available ? row.title : undefined);
      const result = await proxy({ type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: row.id });
      assert.equal(result.ok, available);
      if (!available) assert.equal(result.errorCode, "not_found");
    }
    assert.deepEqual(updates, [[101, { active: true }], [17, { focused: true }], [102, { active: true }], [17, { focused: true }]]);
  }
});

test("D120 c8c7aa8 delayed live route verification never discloses a stale or forged tab title", async () => {
  const original = "https://www.netflix.com/watch/42";
  for (const [url, source, exposesTitle] of [[original, "netflix:42", true],
    ["https://www.netflix.com/watch/43", "netflix:43", false], ["https://www.netflix.com/browse", null, false],
    ["https://unrelated.invalid/watch/42", null, false]]) {
    const result = Promise.withResolvers();
    const queried = [];
    const { navigation, settings, updates } = navigationFixture([], true, (id) => { queried.push(id); return result.promise; });
    const nested = { ...settings, frameId: 2, tab: { id: 15, url: original, title: "Previous movie" } };
    const opening = navigation.getSource(nested);
    assert.deepEqual(queried, [15]);
    result.resolve({ id: 15, url, title: "Title returned by tabs.get" });
    const found = await opening;
    assert.equal(found.ok, true);
    assert.equal(found.source?.contextKey ?? null, source);
    assert.equal(found.source?.title, exposesTitle ? nested.tab.title : undefined);
    assert.deepEqual(await navigation.getSource({ ...nested, url: `${settings.url}.forged` }), { ok: false, errorCode: "configuration" });
    assert.deepEqual(queried, [15]);
    assert.deepEqual(updates, []);
  }
});

test("D120 c8c7aa8 concurrent settings opens persist only the latest verified playback source", async () => {
  const sourceKey = "__settings_source_hint__";
  const readSource = { type: "BILAYER_GET_SETTINGS_SOURCE" };
  const old = { id: 7101, url: "https://www.netflix.com/watch/42", title: "Old title" };
  const latest = { id: 7102, url: "https://www.youtube.com/watch?v=abcdefghijk", title: "New title" };
  const winner = { tabId: latest.id, siteId: "youtube", contextKey: "youtube:abcdefghijk" };
  const plain = (value) => structuredClone(value);
  for (const pauseAt of ["route", "storage"]) {
    const reached = Promise.withResolvers();
    const release = Promise.withResolvers();
    const writes = [];
    const persisted = {};
    const worker = createWorker(() => assert.fail("settings navigation must not fetch"), {}, true, {}, {
      set(patch, callback, store) {
        const commit = () => {
          Object.assign(persisted, plain(patch));
          Object.assign(store, patch);
          callback?.();
        };
        if (!Object.hasOwn(patch, sourceKey)) return commit();
        writes.push(plain(patch[sourceKey]));
        if (pauseAt === "storage" && patch[sourceKey]?.tabId === old.id) {
          reached.resolve();
          return release.promise.then(commit);
        }
        commit();
      },
    }, {
      omitStorageSession: true,
      getTab: async (id, urls) => {
        if (id === old.id && pauseAt === "route") {
          reached.resolve();
          await release.promise;
        }
        return { id, url: urls.get(id) };
      },
    });
    const first = worker.triggerAction(old);
    await reached.promise;
    const second = worker.triggerAction(latest);
    const reading = worker.asSettings(readSource);
    if (pauseAt === "route") {
      assert.equal((await second).ok, true);
      assert.deepEqual(plain(await reading), { ok: true, source: winner });
    }
    release.resolve();
    assert.deepEqual(plain(await first), { ok: false, errorCode: "context_changed" });
    assert.equal((await second).ok, true);
    assert.deepEqual(plain(await reading), { ok: true, source: winner });
    assert.deepEqual(persisted[sourceKey], winner);
    assert.deepEqual(writes.map(({ tabId }) => tabId), pauseAt === "route" ? [latest.id] : [old.id, latest.id]);
    assert.equal(worker.windowCalls.create.length, 1);
    assert.deepEqual(worker.tabCalls.update, []);

    const restarted = createWorker(() => assert.fail("stored settings source must not fetch"), persisted,
      true, persisted, {}, { omitStorageSession: true });
    restarted.setTabUrl(latest.id, latest.url);
    assert.deepEqual(plain(await restarted.asSettings(readSource)), { ok: true, source: winner });
    restarted.setTabUrl(latest.id, "https://www.youtube.com/");
    assert.deepEqual(plain(await restarted.asSettings(readSource)), { ok: true, source: null });
    assert.equal(persisted[sourceKey], null);
  }
});

test("D124 74f8a51 2d42818 explicit settings navigation survives locale parameters and repeated navigation", () => {
  for (const group of ["subtitles", "appearance", "ai", "data", "about"]) {
    for (const query of ["", "?lang=zh-CN&tab=about", "?drawer=1&lang=ja&tab=subtitles"]) {
      const initial = new URL(`chrome-extension://fixture/settings.html${query}#existing`);
      const next = new URL(tabUrl(initial.href, group));
      assert.equal(initialGroup(next.search), group);
      assert.equal(next.hash, initial.hash);
      for (const name of ["lang", "drawer"]) assert.equal(next.searchParams.get(name), initial.searchParams.get(name));
      assert.equal(tabUrl(next.href, group), next.href);
    }
  }
  assert.equal(initialGroup("?tab=unknown"), "subtitles");
  assert.equal(tabUrl("malformed", "ai"), null);
});

test("D125 4669feb 7b0ebb1 editing owns Escape and fullscreen transitions preserve the existing host and frame", () => {
  const { document } = createDom();
  vi.stubGlobal("document", document);
  const player = document.createElement("section");
  const full = document.createElement("main");
  const video = document.createElement("video");
  const host = document.createElement("div");
  const frame = document.createElement("iframe");
  document.body.append(player, full, video);
  player.append(host);
  host.append(frame);
  installFullscreenHostManagement(host, () => player, (target) => target.tagName !== "video");
  const overlayFixture = createOverlay();
  const exits = [];
  overlayFixture.overlay.setEditIntentHandler((intent) => exits.push(intent.type));
  const labels = { done: "Done", move: "Move", size: "Size", width: "Width", band: "Band" };
  for (const [target, editing, parent] of [[null, false, player], [full, true, full], [full, false, full],
    [video, true, player], [null, true, player], [full, true, full], [null, false, player]]) {
    document.fullscreenElement = target;
    for (const listener of document.listeners.get("fullscreenchange")) listener();
    assert.equal(host.parentElement, parent);
    assert.equal(host.firstElementChild, frame);
    overlayFixture.overlay.setEditMode(editing ? { role: "primary", labels } : null);
    const previous = exits.length;
    const prevented = [];
    let defaultPrevented = false;
    overlayFixture.window.dispatch("keydown", { key: "Escape", get defaultPrevented() { return defaultPrevented; },
      preventDefault() { defaultPrevented = true; prevented.push("default"); }, stopPropagation() { prevented.push("bubble"); } });
    assert.deepEqual(prevented, editing ? ["default", "bubble"] : []);
    assert.deepEqual(exits.slice(previous), editing ? ["exit"] : []);
  }
  overlayFixture.overlay.unmount();
});

test("D125 4669feb 7b0ebb1 withdrawing and restoring drawer occlusion updates the same edit controls", () => {
  const { overlay, edit, primary, window } = createOverlay();
  const size = { hud: [320, 34], readout: [120, 24] };
  for (const [name, [width, height]] of Object.entries(size)) edit[name].rect = { left: 0, top: 0, width, height };
  overlay.applySettings(DEFAULT_SETTINGS);
  overlay.render({ primaryCues: ["Cue"] });
  primary.rect = { left: 20, top: 130, width: 600, height: 40 };
  primary.children[0].rect = { left: 25, top: 130, width: 500, height: 32 };
  overlay.setEditMode({ role: "primary", labels: { done: "Done", move: "Move", size: "Size", width: "Width",
    rolePrimary: "Primary", escHint: "Escape", positionReadout: "Position {{p1}}" } });
  const positions = new Map();
  for (const [width, inset] of [[900, 0], [900, 440], [440, 440], [660, 200], [900, 0], [900, 440]]) {
    window.innerWidth = width;
    overlay.setRightInset(inset);
    overlay.refreshLayout();
    primary.dispatch("keydown", { key: "ArrowUp" });
    const rightBoundary = width - Math.min(inset, width - 240);
    const visible = Object.entries(size).filter(([name]) => !edit[name].hidden).map(([name, [w, h]]) => {
      const rawLeft = parseFloat(edit[name].style.left);
      const rawTop = parseFloat(edit[name].style.top);
      const maxWidth = parseFloat(edit[name].style.maxWidth);
      const effectiveW = Number.isFinite(maxWidth) ? Math.min(w, maxWidth) : w;
      const placement = name === "readout" ? edit[name].getAttribute?.("data-placement") ?? edit[name]["data-placement"] : null;
      const left = name === "readout" && (placement === "above" || placement === "below") ? rawLeft - effectiveW / 2 : rawLeft;
      const top = name === "readout" && placement === "above" ? rawTop - h : rawTop;
      assert.ok(left >= 0 && left + effectiveW <= rightBoundary, `${name}/${width}/${inset}`);
      assert.ok(top >= 0 && top + h <= window.innerHeight, `${name}/${width}/${inset}`);
      return { name, left, right: left + effectiveW, top, bottom: top + h };
    });
    assert.ok(visible.some(({ name }) => name === "hud") && visible.some(({ name }) => name === "readout"));
    for (const [index, a] of visible.entries()) for (const b of visible.slice(index + 1)) {
      assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    }
    const state = `${width}/${inset}`;
    if (positions.has(state)) assert.deepEqual(visible, positions.get(state));
    else positions.set(state, visible);
  }
  overlay.unmount();
});

const require = createRequire(import.meta.url);
const renderer = createHostRenderer(Host);

function loadComponent(path, imports = {}) {
  const code = compileSfc(fileURLToPath(new URL(`../../ui/src/${path}`, import.meta.url)));
  const module = { exports: {} };
  const load = (id) => Object.hasOwn(imports, id) ? imports[id] : require(id);
  new Function("require", "module", "exports", code)(load, module, module.exports);
  return module.exports.default;
}

function allHostNodes(root) {
  return root.children.flatMap((child) => [child, ...allHostNodes(child)]);
}

class GuideHost extends Host {
  focus() { globalThis.document.activeElement = this; }
  contains(node) { return node === this || allHostNodes(this).includes(node); }
  closest(selector) {
    const attr = selector.slice(1, -1);
    for (let node = this; node; node = node.parent) {
      if (Object.hasOwn(node.props, attr)) return node;
    }
    return null;
  }
  querySelector(selector) {
    return allHostNodes(this).find((node) => selector === "button" && node.tag === "button") ?? null;
  }
}

test("D109 4ea3565 f17ea24 4669feb context-menu Tab and arrows traverse only enabled actions in both directions", async () => {
  const menu = loadComponent("player-menu/SubtitleContextMenu.vue", {
    "i18next-vue": { useTranslation: () => ({ t: (key) => key }) },
  });
  for (const disabledMask of [0b0000, 0b0001, 0b1010, 0b1111]) {
    const { document } = createDom();
    vi.stubGlobal("document", document);
    const entries = ["primary", "secondary", "both", "request"].map((id, index) => ({
      id, text: `line ${id}`, disabled: Boolean(disabledMask & (1 << index)),
    }));
    let closed = 0;
    const root = new GuideHost("root");
    const app = createHostRenderer(GuideHost).createApp(menu, {
      entries, position: { x: 0, y: 0 }, copy: async () => true, viewRequest: async () => "opened",
      adjustAppearance() {}, close() { closed++; },
    });
    app.mount(root);
    try {
      await Vue.nextTick();
      const menuNode = allHostNodes(root).find(({ props }) => props.role === "menu");
      const buttons = allHostNodes(menuNode).filter(({ tag }) => tag === "button");
      const enabled = buttons.filter((_, index) => index === entries.length || !entries[index].disabled);
      assert.equal(Vue.toRaw(document.activeElement), enabled[0]);
      let active = 0;
      for (const [key, shift, delta] of [["Tab", true, -1], ["Tab", false, 1], ["ArrowDown", false, 1],
        ["ArrowDown", false, 1], ["ArrowUp", false, -1], ["Tab", true, -1], ["Escape", false, 0]]) {
        const effects = [];
        menuNode.props.onKeydown({ key, shiftKey: shift,
          preventDefault() { effects.push("prevent"); }, stopPropagation() { effects.push("stop"); } });
        active = (active + delta + enabled.length) % enabled.length;
        assert.deepEqual(effects, ["stop", "prevent"]);
        assert.equal(Vue.toRaw(document.activeElement), enabled[active]);
      }
      assert.equal(closed, 1);
    } finally {
      app.unmount();
    }
  }
});

test("D124 74f8a51 2d42818 actual guide targets existing controls and only closes after a successful save", async () => {
  for (const [completed, hasAnchor, outcomes] of [[false, false, []], [false, true, [false, true]],
    [true, true, [true]]]) {
    const { document, window } = createDom();
    const querySelector = document.querySelector;
    document.querySelector = (selector) => querySelector(selector.replace(/='([^']*)'/g, '="$1"'));
    vi.stubGlobal("document", document);
    vi.stubGlobal("HTMLElement", DomElement);
    vi.stubGlobal("addEventListener", window.addEventListener.bind(window));
    vi.stubGlobal("removeEventListener", window.removeEventListener.bind(window));
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("matchMedia", window.matchMedia);
    const anchors = ["my-language", "ai-link", "second-subtitle"];
    const visits = [];
    if (hasAnchor) for (const name of anchors) {
      const node = document.createElement("button");
      node.setAttribute("data-guide", name);
      node.scrollIntoView = () => visits.push(name);
      document.body.append(node);
    }
    const reads = [];
    const saves = [];
    const Guide = loadComponent("settings/SettingsGuide.vue", {
      "i18next-vue": { useTranslation: () => ({ t: (key) => key }) },
      "@/components/soft/BlButton.vue": loadComponent("components/soft/BlButton.vue"),
      "@/lib/storage": { loadSettings: async () => {
        reads.push(1);
        return { guidance: { ...DEFAULT_GUIDANCE, settingsSeen: false }, onboardingCompleted: completed };
      } },
      "../../../extension/src/onboardingPolicy": { shouldShowGuidance },
      "./settingsBridge": { markGuidanceSeen: async (mark) => outcomes[saves.push(mark) - 1] },
      "./shell": { SETTINGS_GUIDE_STEPS },
    });
    const root = new GuideHost("root");
    const app = createHostRenderer(GuideHost).createApp(Guide);
    app.mount(root);
    try {
      const nodes = () => allHostNodes(root);
      await waitForCondition(() => reads.length === 1 && (!hasAnchor || visits.length === 1), "guide read and first anchor");
      await Vue.nextTick();
      const nextButton = () => nodes().find((node) => node.tag === "button" && node.props["data-variant"] === "primary");
      if (!hasAnchor) {
        assert.equal(nextButton(), undefined);
        assert.deepEqual(visits, []);
        continue;
      }
      const expected = completed ? anchors.slice(1) : anchors;
      for (const [index, name] of expected.entries()) {
        assert.equal(visits.at(-1), name);
        nextButton().props.onClick({ type: "click" });
        await Vue.nextTick();
        if (index < expected.length - 1) await waitForCondition(() => visits.length === index + 2, "next anchor");
      }
      if (!outcomes[0]) {
        await waitForCondition(() => nodes().some((node) => node.props.role === "alert"), "failed save stays visible");
        assert.ok(nextButton());
        const retry = nodes().find((node) => node.tag === "button" && node.props["data-variant"] === "text");
        retry.props.onClick({ type: "click" });
      }
      await waitForCondition(() => !nextButton(), "guide closes after success");
      assert.deepEqual(saves, outcomes.map(() => "settingsSeen"));
      assert.deepEqual(visits, expected);
    } finally {
      app.unmount();
    }
  }
});

test("D126 4669feb 4b4ab5d c3ede5c button preserves asChild semantics and blocks busy or disabled activation", () => {
  const Button = loadComponent("components/soft/BlButton.vue");
  for (const asChild of [false, true]) for (const disabled of [false, true]) for (const busy of [false, true]) {
    const root = new Host("root");
    const activations = [];
    const app = renderer.createApp({ render: () => Vue.h(Button, {
      asChild, busy, disabled, onClick: (event) => activations.push(event.type),
    }, { default: () => asChild ? Vue.h("a", { href: "/settings" }, "Settings") : "Settings" }) });
    app.mount(root);
    try {
      const node = root.children.find(({ tag }) => tag !== "#text");
      const blocked = disabled || busy;
      assert.equal(node.tag, asChild ? "a" : "button");
      assert.equal(node.props.href, asChild ? "/settings" : undefined);
      assert.equal(node.props.type, asChild ? undefined : "button");
      assert.equal(node.props["aria-disabled"], blocked || undefined);
      assert.equal(node.props["aria-busy"], busy || undefined);
      const dispatch = (name, event) => {
        for (const listener of [node.props[name]].flat().filter(Boolean)) listener(event);
      };
      for (const key of ["Enter", " ", "Escape"]) {
        let stopped = false;
        const event = { key, preventDefault() {}, stopImmediatePropagation() { stopped = true; } };
        dispatch("onKeydownCapture", event);
        assert.equal(stopped, blocked && key !== "Escape");
      }
      let stopped = false;
      const click = { type: "click", preventDefault() {}, stopImmediatePropagation() { stopped = true; } };
      dispatch("onClickCapture", click);
      dispatch("onClick", click);
      assert.equal(stopped, blocked);
      assert.deepEqual(activations, blocked ? [] : ["click"]);
    } finally {
      app.unmount();
    }
  }
});

test("D130 6c4d046 7965cde contract addition: cue text requires literal opt-in from the exact settings route", async () => {
  const rows = [{ id: 101, url: "https://www.netflix.com/watch/42" }];
  for (const promiseApi of [false, true]) {
    const { proxy, settings, probes } = navigationFixture(rows, promiseApi);
    for (const value of [undefined, null, false, 1, "true", true]) {
      const result = await proxy({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 101, includeLivePreview: value });
      assert.equal(result.ok, true);
      assert.equal(Object.hasOwn(result.state, "liveTranslationPreview"), value === true);
      assert.equal(Object.hasOwn(probes.at(-1)[1], "includeLivePreview"), value === true);
    }
    const baseline = probes.length;
    for (const sender of [{ ...settings, url: `${settings.url}.other` }, { ...settings, id: "other" },
      { id: "fixture", frameId: 0, url: "https://www.netflix.com/watch/42" }]) {
      assert.equal((await proxy({ type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 101, includeLivePreview: true }, sender)).ok, false);
    }
    assert.equal(probes.length, baseline);
  }
});

test("D141 0dd278b 2f65b04 6495e3f d2dec56 e56cc89 consumer receives one completion under callback and Promise transports", async () => {
  for (const outcome of ["success", "invalidated"]) {
    for (const kind of ["callback", "promise", "callback-first", "promise-first"]) {
      const callbacks = [];
      const losses = [];
      const delayed = Promise.withResolvers();
      let laterCallback;
      const runtime = { id: "fixture", lastError: null,
        sendMessage(message, callback) {
          assert.deepEqual(message, { id: 42 });
          laterCallback = () => {
            if (outcome === "invalidated") runtime.lastError = { message: "Extension context invalidated." };
            callback("callback");
            runtime.lastError = null;
          };
          if (kind === "callback" || kind === "callback-first") laterCallback();
          if (kind !== "callback") return delayed.promise;
        },
      };
      const transport = createContextTransport({ runtime }, { disposed: () => false, lost: () => losses.push(1) });
      transport({ id: 42 }, (value, error) => callbacks.push([value, error?.message]));
      if (kind !== "callback") {
        if (outcome === "invalidated") delayed.reject(new Error("Extension context invalidated."));
        else delayed.resolve("promise");
        await delayed.promise.catch(() => {});
      }
      if (kind === "promise-first") laterCallback();
      const expected = outcome === "invalidated" ? [undefined, "Extension context invalidated."]
        : [kind.startsWith("promise") ? "promise" : "callback", undefined];
      assert.deepEqual(callbacks, [expected]);
      assert.equal(losses.length, outcome === "invalidated" ? 1 : 0);
    }
  }
});

test("D144 e1424b8 4669feb build labels, safe release URLs and explicit refresh obey separate contracts", async () => {
  const stable = "98.1.2";
  const releases = ["v98.1.2-rc.1", "v98.1.2+20990101.0000", "v98.1.3", "not-a-release"];
  const expected = ["latest", "latest", "available", "unavailable"];
  for (const manifest of [undefined, { version_name: "orphan" }, { version: stable }, { version: stable, version_name: `${stable}+fixture` }]) {
    vi.stubGlobal("chrome", { runtime: { getManifest: () => manifest } });
    assert.equal(readVersion(), manifest?.version ?? null);
    if (!manifest?.version) assert.equal(readVersionLabel(), null);
    else if (manifest.version_name) assert.equal(readVersionLabel(), `${stable} (${manifest.version_name})`);
  }
  for (const [i, tag] of releases.entries()) for (const url of [`${RELEASES_PAGE}/tag/${tag}`, "https://example.invalid/release"]) {
    const result = await checkForUpdate(stable, async (endpoint, options) => {
      assert.equal(endpoint, LATEST_RELEASE_API);
      assert.equal(options.credentials, "omit");
      return Response.json({ tag_name: tag, html_url: url });
    });
    assert.equal(result.status, expected[i]);
    if (result.status === "available") assert.equal(result.url, url.startsWith(RELEASES_PAGE) ? url : RELEASES_PAGE);
  }
  const older = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  let calls = 0;
  vi.stubGlobal("fetch", () => [older, refresh][calls++].promise);
  const first = checkForUpdate(stable);
  const duplicate = checkForUpdate(stable);
  const manual = checkForUpdate(stable, undefined, { force: true });
  refresh.resolve(Response.json({ tag_name: "v98.1.4" }));
  assert.equal((await manual).version, "98.1.4");
  older.resolve(Response.json({ tag_name: "v98.1.3" }));
  assert.equal((await first).version, "98.1.3");
  assert.equal((await duplicate).version, "98.1.3");
  assert.equal((await checkForUpdate(stable)).version, "98.1.4");
  assert.equal(calls, 2);
});
