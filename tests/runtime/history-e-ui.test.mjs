/**
 * [INPUT]: Actual service transaction/selection components, language/transfer UI, playback and context menu entries.
 * [OUTPUT]: D145/D146/D147/D170/D171/D177 generated UI behavior properties.
 * [POS]: History E scoped SFC execution; soft presentation/extension IO ports are explicit fixtures.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { test } from "vitest";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { Vue, Host, compileComponent, mount, settle, deliver, pass, button, input, select, confirmation } from "./history-e-ui-host.mjs";
import * as transfer from "../../extension/src/settingsTransfer";
import * as aboutModel from "../../ui/src/settings/about/aboutModel";
import * as glossarySources from "../../ui/src/settings/ai/glossarySources";
import * as presets from "../../ui/src/settings/services/presets";
import * as serviceDiagnostics from "../../ui/src/settings/services/diagnostics";
import * as sourcePolicy from "../../extension/src/subtitleSourcePolicy";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { siteForUrl } from "../../extension/src/siteRegistry";
import { isPlaybackDiagnosticsState } from "../../extension/src/diagnosticsTypes";
import { isRegisteredLocale, localeBcp47 } from "../../extension/src/localeRegistry";
import { mapPlaybackStatus } from "../../extension/src/playbackStatusCopy";
import { mediaIdOf } from "../../ui/src/lib/pageState";
const plain = value => JSON.parse(JSON.stringify(value));
const alias = { name: "history-e-ui-alias", resolveId(source) { return source.startsWith("@/") ? fileURLToPath(new URL(`../../ui/src/${source.slice(2)}.ts`, import.meta.url)) : null; } };
const graph = await prepareModuleGraph({ modules: {
  dialog: new URL("../../ui/src/settings/services/serviceDialog.ts", import.meta.url),
  mutations: new URL("../../extension/src/background/provider_mutations.ts", import.meta.url),
  popup: new URL("../../ui/src/popup/model.ts", import.meta.url),
  playback: new URL("../../ui/src/settings/usage/currentPlayback.ts", import.meta.url),
  runtime: new URL("../../ui/src/lib/runtime.ts", import.meta.url),
  navigation: new URL("../../extension/src/background/settings_navigation.ts", import.meta.url),
  sender: new URL("../../extension/src/background/sender_context.ts", import.meta.url),
  ops: new URL("../../ui/src/settings/services/providerOps.ts", import.meta.url),
}, plugins: [alias] });
const t = (key, args = {}) => String(args.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(args[name] ?? ""));
const i18n = { useTranslation: () => ({ t, i18next: { language: "en" } }) };
const soft = { "i18next-vue": i18n,
  "@/components/soft/BlButton.vue": { default: button }, "@/components/soft/BlInput.vue": { default: input },
  "@/components/soft/BlField.vue": { default: pass }, "@/components/soft/BlNotice.vue": { default: pass },
  "@/components/soft/BlCard.vue": { default: pass }, "@/components/soft/BlConfirmDialog.vue": { default: confirmation },
  "@/components/soft/BlSettingRow.vue": { default: pass }, "@/components/soft/BlSelect.vue": { default: select },
  "@/components/soft/BlDialog.vue": { default: pass } };
const provider = () => ({ id: "saved", name: "original", model: "m", credential: "secret", endpoint: "", headers: [],
  apiKind: "chat_completions", streamMode: "auto", modelParameters: { temperature: null, top_p: null, max_tokens: null } });
function transactions(browser = "other") {
  const store = { providers: [provider()], aiProviderId: "saved" }, operations = [], calls = [];
  let mutations;
  const chrome = { runtime: { getURL: path => `chrome-extension://fixture/${path}`, sendMessage(message, callback) {
    calls.push(message.type);
    if (message.type === "BILAYER_MUTATE_PROVIDER") { operations.push(plain(message.operation)); mutations.handle(message, {}).then(callback); }
    else callback({ ok: true, latencyMs: 5 });
  } }, storage: { local: { get(_defaults, callback) { callback(plain(store)); }, set(update, callback) { Object.assign(store, plain(update)); callback(); } } } };
  const modules = graph.run({ chrome }).modules;
  mutations = modules.mutations.createProviderMutations({ runtime: chrome, isAllowedSender: () => true });
  return { store, operations, calls, dialog: modules.dialog.useServiceDialog(() => browser) };
}

test("D145 f17ea245 4669feb3 name-only editing preserves test eligibility; model-only commit retains concurrent fields", async () => {
  for (const name of ["", "Renamed", "名称😀"]) {
    const h = transactions(); h.dialog.open(h.store.providers[0]);
    const before = plain(h.dialog.draft.value);
    h.dialog.update("name", name);
    assert.equal(h.dialog.tested.value, true);
    assert.deepEqual(plain({ ...h.dialog.draft.value, name: before.name }), before);
    assert.equal(await h.dialog.save(), true);
    assert.equal(h.store.providers[0].name, name);
    assert.deepEqual(h.calls, ["BILAYER_MUTATE_PROVIDER"], "renaming cannot issue a network test");
    h.dialog.close();
  }
  for (const concurrent of [{ name: "concurrent" }, { credential: "rotated-secret" }, { streamMode: "never" }, { headers: [{ name: "x-key", value: "new" }] }]) {
    const h = transactions(); h.dialog.open(h.store.providers[0]);
    h.store.providers[0] = { ...h.store.providers[0], ...concurrent };
    h.dialog.update("model", "new-model");
    assert.equal(h.dialog.tested.value, false);
    // The test result is a transport fixture, not a replacement for the real save/mutation entry.
    await h.dialog.runTest();
    assert.equal(h.dialog.tested.value, true);
    assert.equal(await h.dialog.save(true), true);
    assert.deepEqual(h.operations[0].patch, { model: "new-model" });
    for (const [key, value] of Object.entries(concurrent)) assert.deepEqual(h.store.providers[0][key], value);
    h.dialog.close();
  }
});

test("D145 f17ea245 model search never becomes current selection and selected option uses exact model identity", async () => {
  const Component = compileComponent(new URL("../../ui/src/settings/services/ServiceModelField.vue", import.meta.url), {
    ...soft, "../FailureLog.vue": { default: pass }, "./diagnostics": serviceDiagnostics,
    "./presets": presets, "./providerOps": graph.run().modules.ops,
  });
  for (const model of ["a", "alpha", "beta"]) {
    const draft = Vue.shallowRef({ model, templateId: "custom" });
    const state = { draft, busy: Vue.ref(false), discovery: { models: Vue.ref(["a", "alpha", "beta"]), fetching: Vue.ref(false),
      completed: Vue.ref(true), partial: Vue.ref(false), failureKey: Vue.ref(""), failureTrace: Vue.ref(null) }, discover: async () => true };
    const updates = [];
    const view = mount(Component, { state, touched: false, discoveryEpoch: 0, validateForDiscover: () => true,
      "onUpdate:model": value => { updates.push(value); draft.value = { ...draft.value, model: value }; } });
    try {
      await deliver(view.all().find(n => "data-model-toggle" in n.props), "onClick");
      let options = view.all().filter(n => n.props.role === "option");
      assert.deepEqual(options.filter(n => n.props["aria-selected"]).map(n => n.children[0].text), [model]);
      const search = view.all().find(n => n.props.id === "service-model-search");
      search.value = "alp";
      await deliver(search, "onInput", { target: { value: "alp" } });
      assert.equal(draft.value.model, model);
      assert.deepEqual(updates, []);
      options = view.all().filter(n => n.props.role === "option");
      assert.equal(options.length, 1);
      assert.equal(options[0].props["aria-selected"], model === "alpha");
      await deliver(options[0], "onClick");
      assert.deepEqual(updates, ["alpha"]);
      assert.equal(draft.value.model, "alpha");
    } finally { view.dispose(); }
  }
});

test("D163 14d4007e 508932dd contract addition: invalid draft headers stay editable and block test and save", async () => {
  for (const browser of ["safari", "other"]) {
    for (const rows of [[{ name: "bad header", value: " abc " }], [{ name: "x-one", value: "😀" }],
      [{ name: "X-Dup", value: "first" }, { name: "x-dup", value: "second" }], [{ name: "User-Agent", value: "  Example/1  " }]]) {
      const h = transactions(browser);
      h.dialog.open(h.store.providers[0]);
      try {
        h.dialog.update("headers", rows);
        const blocked = rows[0].name !== "User-Agent" || browser === "safari";
        assert.deepEqual(plain(h.dialog.draft.value.headers), rows);
        await h.dialog.runTest();
        assert.equal(h.dialog.tested.value, !blocked);
        assert.deepEqual(plain(h.dialog.draft.value.headers), rows);
        if (blocked) {
          assert.equal(await h.dialog.save(), false);
          assert.deepEqual(h.calls, []);
          assert.deepEqual(h.store.providers[0].headers, []);
        } else assert.equal(h.calls.length, 1);
      } finally { h.dialog.close(); }
    }
  }
});

test("D171 9000bc4d replacement template commands choose the clicked template under all ordered pairs", async () => {
  const Picker = compileComponent(new URL("../../ui/src/settings/services/ServiceTemplatePicker.vue", import.meta.url), {
    ...soft, "./presets": presets,
  });
  const entries = presets.templateList(t);
  for (const [a, first] of entries.entries()) for (const [b, second] of entries.entries()) {
    const h = transactions();
    h.dialog.open();
    const view = mount(Picker, { onSelect: h.dialog.pickTemplate });
    try {
      const controls = view.all().filter(({ tag }) => tag === "button");
      assert.equal(controls.length, entries.length);
      for (const [index, entry] of [[a, first], [b, second]]) {
        await deliver(controls[index], "onClick");
        const draft = h.dialog.draft.value;
        assert.equal(draft.templateId, entry.id);
        assert.equal(draft.endpoint, entry.endpoint);
        assert.equal(draft.model, "");
        assert.equal(draft.name, entry.isCustom ? "" : entry.label);
        assert.deepEqual(h.operations, []);
      }
    } finally { view.dispose(); h.dialog.close(); }
  }
});

test("D146 165e5841 4669feb3 unsupported/master-off and verified subtitle states stay independent", () => {
  const { popup } = graph.run().modules;
  for (const enabled of [false, true]) for (const sites of [{ netflix: true }, { netflix: false }]) {
    const settings = { enabled, sites };
    const unsupported = popup.buildPopupModel("https://example.invalid", settings, true, null);
    assert.equal(unsupported.status, enabled ? "unsupported" : "disabled");
    assert.equal(unsupported.canToggleSite, false);
    for (const availability of ["unknown", "unread", "none"]) {
      const response = { url: "https://www.netflix.com/watch/42", siteId: "netflix", contextKey: "netflix:42", mediaId: "netflix:42", subtitleAvailability: availability };
      const actual = popup.buildPopupModel(response.url, settings, true, response);
      assert.equal(actual.status, !enabled || !sites.netflix ? "disabled" : availability === "unknown" ? "reading" : "unavailable");
    }
  }
});

test("D146 f02150d6 071e2f1d pending/failed/no-playback reads are distinct at the real CurrentPlayback component", async () => {
  const { playback } = graph.run().modules;
  for (const outcome of ["none", "failure", "ambiguous"]) {
    let resolve, reject;
    const tabs = new Promise((ok, no) => { resolve = ok; reject = no; });
    const runtime = { queryActiveTabs: () => tabs, getSettingsSource: async () => ({ ok: true, source: null }),
      getTabState: async id => ({ url: `https://www.netflix.com/watch/${id}`, siteId: "netflix", contextKey: `netflix:${id}`, mediaId: `netflix:${id}`,
        playbackDiagnostics: { source: "ai", cue: null, inFlight: 0, failure: null, retryAt: null } }),
      onDiagnosticsChanged: () => () => {}, onPlaybackDiagnosticsChanged: () => () => {},
      onProviderHealthChanged: () => () => {}, retryProvider: async () => null };
    const Component = compileComponent(new URL("../../ui/src/settings/usage/CurrentPlayback.vue", import.meta.url), {
      ...soft, "@/lib/runtime": runtime, "@/lib/pageState": { mediaIdOf },
      "../../../../extension/src/siteRegistry": { siteForUrl }, "../../../../extension/src/diagnosticsTypes": { isPlaybackDiagnosticsState },
      "../../../../extension/src/localeRegistry": { localeBcp47 },
      "../../../../extension/src/playbackStatusCopy": { mapPlaybackStatus }, "./currentPlayback": playback,
      "./translationLive": { liveTone: () => "coral" }, "./TranslationLiveStrip.vue": { default: pass }, "./TranslationLiveModal.vue": { default: pass },
    });
    const previous = { document: globalThis.document, window: globalThis.window };
    globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
    const view = mount(Component);
    try {
      await settle();
      const pending = view.text();
      assert.ok(view.all().some((node) => node.props["aria-busy"] === "true"));
      assert.ok(!pending.includes("No supported video detected"));
      if (outcome === "failure") reject(new Error("extension read failed"));
      else resolve(outcome === "none" ? [] : [{ id: 42, url: "https://www.netflix.com/watch/42" }, { id: 43, url: "https://www.netflix.com/watch/43" }]);
      await settle();
      const text = view.text();
      assert.ok(!view.all().some((node) => node.props["aria-busy"] === "true"));
      if (outcome === "failure") {
        assert.ok(view.all().some((node) => node.props.message === "Could not read the current playback status."));
        assert.ok(!text.includes("No supported video detected"));
      } else assert.ok(text.includes(outcome === "none" ? "No supported video detected" : "2 video tabs detected"), text);
    } finally { view.dispose(); Object.assign(globalThis, previous); }
  }
});

test("D159 05bf9e60 route-verified playback survives only the winning real tab handshake", async () => {
  const cases = [
    ["https://www.netflix.com/watch/42", "netflix", "netflix:42", "netflix:42"],
    ["https://www.youtube.com/watch?v=abcdefghijk", "youtube", "youtube:abcdefghijk", "youtube:abcdefghijk"],
    ["https://www.bilibili.com/video/BV1xy411c7mD/", "bilibili", "bilibili:BV1xy411c7mD:p:1", "bilibili:BV1xy411c7mD:876"],
  ];
  for (const [url, siteId, contextKey, mediaId] of cases) {
    const matched = { url, siteId, contextKey, mediaId,
      playbackDiagnostics: { source: "site", cue: null, inFlight: 0, failure: null, retryAt: null } };
    const tabId = 42;
    const wrongRoute = {
      netflix: "https://www.netflix.com/watch/41",
      youtube: "https://www.youtube.com/watch?v=01234567890",
      bilibili: "https://www.bilibili.com/video/BV1xy411c7mD/?p=2",
    }[siteId];
    const wrongRouteContextKey = siteForUrl(wrongRoute).contextKey;
    for (const [kind, response] of [["fulfilled", matched], ["rejected", null], ["callback-null-first", matched],
      ["self-consistent-old-route", { ...matched, url: wrongRoute, contextKey: wrongRouteContextKey,
        mediaId: siteId === "bilibili" ? "bilibili:BV1xy411c7mD:877" : wrongRouteContextKey }],
      ["wrong-site", { ...matched, siteId: "tver" }], ["wrong-context", { ...matched, contextKey: `${contextKey}-old` }],
      ["wrong-route", { ...matched, url: wrongRoute }], ["missing-id", { ...matched, mediaId: "" }],
      ["unverified-id", { ...matched, mediaId: siteId === "bilibili" ? "bilibili:BV1xy411c7mD" : `${siteId}:99` }]]) {
      const calls = [];
      const runtime = {
        runtime: { id: "fixture", getURL: (path) => `moz-extension://fixture/${path}` },
        tabs: { async get(id) { return { id, url }; }, sendMessage(id, payload, callback) {
          calls.push([id, payload.type]);
          if (kind === "rejected") return Promise.reject(new Error("receiver gone"));
          if (kind === "callback-null-first") callback(null);
          return Promise.resolve(response);
        } },
      };
      const browser = { runtime: { ...runtime.runtime, sendMessage: (message) => navigation.handleTabProxy(message, sender) } };
      const modules = graph.run({ browser, chrome: runtime }).modules;
      const navigation = modules.navigation.createSettingsNavigation({ runtime,
        senderContext: modules.sender.createSenderContext({ runtime }), diagnostics: {} });
      const sender = { id: "fixture", frameId: 0, url: runtime.runtime.getURL("settings.html") };
      const state = await modules.runtime.getTabState(tabId);
      assert.deepEqual(calls, [[tabId, "BILAYER_GET_STATE"]]);
      const view = modules.playback.resolveCurrentPlayback([{ tabId, url, state }]);
      assert.equal(view.kind, kind === "fulfilled" ? "playback" : "none", `${siteId}/${kind}`);
      if (kind === "fulfilled") assert.equal(view.state.mediaId, mediaId);
    }
  }
});

test("D147 82246e22 bdb10f6c loaded/imported language supersedes startup mirror without changing My language", async () => {
  for (const initial of ["auto", "en", "zh_CN"]) {
    const settings = Vue.ref({ ...createDefaultSettings("ja"), uiLanguage: initial });
    const calls = [];
    const Component = compileComponent(new URL("../../ui/src/settings/groups/AboutGroup.vue", import.meta.url), {
      ...soft, "../GroupHeader.vue": { default: pass }, "./SettingsTransferCard.vue": { default: pass },
      "../ai/GlossaryAttribution.vue": { default: pass }, "../ai/glossarySources": glossarySources,
      "../../../../extension/src/i18n": { isRegisteredLocale, translator: { setLanguage: code => { calls.push(code); return true; } } },
      "../context": { useSettingsContext: () => ({ store: { settings } }) },
      "../about/aboutModel": aboutModel, "../about/updateCheck": { checkForUpdate: async () => ({ status: "latest" }) },
    });
    const view = mount(Component);
    try {
      for (const next of ["auto", "zh_CN", "en", initial]) {
        const before = settings.value.myLanguage;
        settings.value = { ...settings.value, uiLanguage: next };
        await settle();
        assert.equal(view.all().find(n => n.tag === "select").props.value, next);
        assert.equal(settings.value.myLanguage, before);
      }
      assert.deepEqual(calls, [], "loading/importing settings is not a translator write");
    } finally { view.dispose(); }
  }
});

test("D147 bdb10f6c live import confirmation categories retranslate without revealing values", async () => {
  for (const fields of [{ uiLanguage: "zh_CN" }, { primaryFontSize: 34 }, { uiLanguage: "en", primaryFontSize: 35 }]) {
    const locale = Vue.ref("en");
    const store = { settings: Vue.ref(createDefaultSettings("ja")), providers: Vue.ref([]), apply: async () => true };
    const Component = compileComponent(new URL("../../ui/src/settings/groups/SettingsTransferCard.vue", import.meta.url), {
      ...soft,
      "@/components/soft/BlTag.vue": { default: Vue.defineComponent({ props: ["variant"], setup: (p, { slots }) => () => Vue.h("tag", { variant: p.variant }, slots.default?.() ?? []) }) },
      "i18next-vue": { useTranslation: () => ({ t: (key, args) => `${locale.value}:${t(key, args)}` }) },
      "../../../../extension/src/settingsTransfer": transfer,
      "../../../../extension/src/providerProtocol": { defaultEndpoint: (apiKind) => apiKind === "responses" ? "https://api.openai.com/v1/responses" : "https://api.openai.com/v1/chat/completions" },
      "../context": { useSettingsContext: () => ({ store }) },
      "../usage/exportAll": { downloadJson() {}, downloadBlob() {}, ExportError: class extends Error {} },
    });
    const view = mount(Component);
    try {
      const vm = view.root.children[0];
      // Drive the actual file-input handler instead of calling an unexported setup function.
      const fileInput = view.all().find(n => n.tag === "input");
      await deliver(fileInput, "onChange", { target: { files: [{ text: async () => JSON.stringify({ format: "bilayer-settings", schemaVersion: 1, settings: fields }) }] } });
      const before = view.all().find(n => n.tag === "confirmation").props.description;
      assert.ok(before.includes("en:"));
      locale.value = "zh_CN"; await settle();
      const after = view.all().find(n => n.tag === "confirmation").props.description;
      assert.ok(after.includes("zh_CN:"));
      assert.notEqual(after, before);
      assert.ok(!after.includes("primaryFontSize"));
      assert.ok(!after.includes("uiLanguage"));
      if (fields.primaryFontSize) assert.ok(!after.includes(String(fields.primaryFontSize)));
      assert.equal(store.settings.value.myLanguage, "ja");
    } finally { view.dispose(); }
  }
});

test("D170 bf4b0835 current ModelPricing reference never inherits private endpoint/referrer", async () => {
  for (const provider of [null, { ...presets.draftFromTemplate(presets.templateList()[0]), ...providerBase() },
    { ...providerBase(), templateId: "custom", endpoint: "https://private.invalid/token-bearing/v1/chat/completions" },
    { ...providerBase(), templateId: "ollama", endpoint: "http://localhost:11434/v1/chat/completions" }]) {
    const settings = Vue.ref(createDefaultSettings("en")), providers = Vue.ref(provider ? [provider] : []);
    if (provider) settings.value.aiProviderId = provider.id;
    const Component = compileComponent(new URL("../../ui/src/settings/groups/AiGroup.vue", import.meta.url), {
      ...soft, "../GroupHeader.vue": { default: pass }, "../ai/AiInputSection.vue": { default: pass }, "../ai/AiScheduleSection.vue": { default: pass },
      "../ai/AiStyleSection.vue": { default: pass }, "../ai/AiGlossarySection.vue": { default: pass },
      "../ai/AiGlossaryPage.vue": { default: pass },
      "../ai/styleGuide": { isFollowingDefault: () => true },
      "../cache/CacheSettings.vue": { default: pass }, "../cache/useCacheStats": { useCacheStats: () => ({}) },
      "../usage/DailyUsageSummary.vue": { default: pass }, "../services/ServiceSettings.vue": { default: pass },
      "../context": { useSettingsContext: () => ({ store: { settings, providers }, drawerAppearance: false, glossaryPage: Vue.ref(false) }) },
      "../services/presets": presets, "../services/providerOps": graph.run().modules.ops,
    });
    const view = mount(Component);
    try {
      const link = view.all().find(n => n.tag === "a");
      assert.equal(link.props.href, "https://modelpricing.ai/compare");
      assert.equal(link.props.referrerpolicy, "no-referrer");
      assert.ok(String(link.props.rel).split(" ").includes("noreferrer"));
      assert.ok(!view.text().includes("private.invalid"));
      assert.ok(!view.text().includes("secret"));
    } finally { view.dispose(); }
  }
});
function providerBase() { return provider(); }

test("D177 1f4bf702 measured menu stays within player bounds and reclamps on dynamic status height", async () => {
  const Component = compileComponent(new URL("../../ui/src/player-menu/SubtitleContextMenu.vue", import.meta.url), { "i18next-vue": i18n });
  for (const width of [320, 880]) for (const height of [270, 495]) for (const menuHeight of [120, 200])
    for (const pointer of [{ x: -20, y: 0 }, { x: width - 1, y: height - 1 }, { x: 20, y: height - menuHeight - 8 }, { x: 20, y: height - menuHeight - 7 }]) {
      let measuredHeight = menuHeight;
      class Measured extends Host { constructor(tag) { super(tag); if (tag === "div") { this.offsetWidth = 240; Object.defineProperty(this, "offsetHeight", { get: () => measuredHeight }); } } }
      const view = mount(Component, { entries: [{ id: "primary", text: "line", disabled: false }],
        position: { x: 99, y: 99 }, pointer, bounds: { width, height }, copy: async () => false,
        viewRequest: async () => "unavailable", adjustAppearance() {}, close() {} }, { Node: Measured });
      try {
        await settle();
        const menu = view.all().find(n => n.props.role === "menu");
        const check = () => {
          const x = Number.parseFloat(menu.props.style.left), y = Number.parseFloat(menu.props.style.top);
          assert.ok(x >= 8 && x + 240 <= width - 8);
          assert.ok(y >= 8 && y + measuredHeight <= height - 8);
          if (pointer.y + measuredHeight + 8 > height && pointer.y - measuredHeight >= 8) {
            assert.equal(y, Math.min(pointer.y - measuredHeight, height - measuredHeight - 8));
          }
        };
        check();
        measuredHeight += 20;
        await deliver(view.all().find(n => n.tag === "button"), "onClick");
        check();
      } finally { view.dispose(); }
    }
});
