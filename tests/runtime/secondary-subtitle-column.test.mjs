// [INPUT]: 依赖第二字幕列模型、运行时模块加载器和多语言文案。
// [OUTPUT]: 验证列选项、来源标签和动作转发。
// [POS]: 原生字幕菜单第二列的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const columnModule = (await loadModuleGraph({
  modules: { column: new URL("../../extension/src/content/secondarySubtitleColumn.ts", import.meta.url) }
})).modules.column;

const copy = {
  en: JSON.parse(readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8")),
  zh_CN: JSON.parse(readFileSync(new URL("../../extension/locales/zh_CN.json", import.meta.url), "utf8"))
};
const tFor = (locale) => (key, options) => {
  const value = copy[locale][key] ?? options?.defaultValue ?? key;
  return String(value).replace(/\{\{\s*p1\s*\}\}/g, String(options?.p1 ?? ""));
};
const t = tFor("en");
const track = (key, language, extra = {}) => ({ key, label: `L-${key}`, language, type: "subtitle", format: "text", origin: "human", ...extra });

function makeState(overrides = {}) {
  return {
    settings: { myLanguage: "ja", secondSubtitle: { kind: "auto" }, ...overrides.settings },
    session: { secondOverride: null, targetLanguageOverride: null, ...overrides.session },
    tracks: overrides.tracks ?? [track("en", "en"), track("fr", "fr")],
    resolved: {
      first: { source: { kind: "track", key: "en", language: "en" }, status: "ready", reason: null },
      second: { source: { kind: "ai", language: "ja" }, status: "ready", reason: null },
      secondChoice: { kind: "auto" },
      aiSourceTrackKey: "en", aiSourceFallsBackToFirst: false, ...overrides.resolved
    },
    providerReadiness: { configured: true, ...overrides.providerReadiness },
    subtitleAvailability: "available",
    nativeSelection: {}, nativeMenuStatus: "mounted", readiness: null, siteId: "netflix",
    ...overrides.top
  };
}

// vm 内创建的数组/对象带另一个 realm 的原型，断言前统一转成本 realm 的纯数据
const plain = (value) => JSON.parse(JSON.stringify(value));
const ids = (model) => plain(model.items.map((item) => item.id));
const find = (model, id) => model.items.find((item) => item.id === id);

test("model lists four modes, text tracks, and More in that order", () => {
  const model = columnModule.buildSecondaryColumnModel(makeState(), t);
  assert.deepEqual(ids(model), ["off", "auto", "native", "ai", "track:en", "track:fr", "more"]);
  assert.equal(model.title, "Bilayer second subtitle");
  assert.equal(find(model, "ai").label, "AI translation → Japanese");
  assert.equal(find(model, "auto").hint, "Follow Bilayer’s source choice for this video’s second subtitle.");
});

test.each([
  ["en", "Japanese", "Chinese (Simplified)"],
  ["zh_CN", "日语", "简体中文"]
])("track labels use the interface language (%s), not the host label", (locale, japanese, chinese) => {
  const model = columnModule.buildSecondaryColumnModel(
    makeState({ tracks: [track("ja", "ja"), track("zh", "zh-Hans")], settings: { myLanguage: "en" } }),
    tFor(locale)
  );
  assert.equal(find(model, "track:ja").label, japanese);
  assert.equal(find(model, "track:zh").label, chinese);
});

test("same-language tracks retain the origin distinction", () => {
  const model = columnModule.buildSecondaryColumnModel(
    makeState({ tracks: [track("ja1", "ja"), track("ja2", "ja", { origin: "asr" })] }), tFor("en")
  );
  assert.equal(find(model, "track:ja1").label, "Japanese · human");
  assert.equal(find(model, "track:ja2").label, "Japanese · ASR");
});

test("platform translations distinguish manual and ASR sources in the same target language", () => {
  const model = columnModule.buildSecondaryColumnModel(makeState({ tracks: [
    track("en", "en"), track("asr", "en", { origin: "asr" }),
    track("t1", "ja", { origin: "site-translation", baseTrackKey: "en" }),
    track("t2", "ja", { origin: "site-translation", baseTrackKey: "asr" }),
  ] }), t);
  assert.equal(find(model, "track:t1").label, "English · human → Japanese");
  assert.equal(find(model, "track:t2").label, "English · ASR → Japanese");
});

test("image-only tracks are not selectable entries", () => {
  const model = columnModule.buildSecondaryColumnModel(makeState({ tracks: [track("en", "en"), track("img", "ja", { format: "image" })] }), t);
  assert.equal(ids(model).includes("track:img"), false);
});

test("mode highlights follow requested choice even when the resolved source differs", () => {
  const selectedIds = (state) => plain(columnModule.buildSecondaryColumnModel(state, t).items.filter((item) => item.selected).map((item) => item.id));
  const selectedTrack = { source: { kind: "track", key: "fr", language: "fr" }, status: "ready", reason: null };
  const withChoice = (choice) => { const state = makeState(); state.resolved.secondChoice = choice; return state; };
  const withResolution = (choice, second) => { const state = withChoice(choice); state.resolved.second = second; return state; };
  assert.deepEqual(selectedIds(makeState()), ["auto"]);
  assert.deepEqual(selectedIds(withResolution({ kind: "auto" }, selectedTrack)), ["auto"]);
  assert.deepEqual(selectedIds(withResolution({ kind: "auto" }, { source: { kind: "ai", language: "ja" }, status: "waiting", reason: null })), ["auto"]);
  assert.deepEqual(selectedIds(withChoice({ kind: "off" })), ["off"]);
  assert.deepEqual(selectedIds(withChoice({ kind: "ai" })), ["ai"]);
  assert.deepEqual(selectedIds(withResolution({ kind: "native" }, { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" })), ["native"]);
  assert.deepEqual(selectedIds(withResolution({ kind: "track", trackKey: "fr" }, selectedTrack)), ["track:fr"]);
});
test("Native-only label uses My language despite Auto effective state", () => {
  const state = makeState({ settings: { myLanguage: "fr" }, resolved: {
    secondChoice: { kind: "native" },
    second: { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" },
  } });
  assert.equal(find(columnModule.buildSecondaryColumnModel(state, t), "native").label, "Native only · French");
});

test("a missing pinned track keeps one selected disabled row", () => {
  const model = columnModule.buildSecondaryColumnModel(makeState({ resolved: {
    secondChoice: { kind: "track", trackKey: "vanished" },
    second: { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" },
  } }), t);
  const pinned = find(model, "track:vanished");
  assert.equal(pinned.selected, true);
  assert.equal(pinned.disabled, true);
  assert.equal(pinned.label, "The selected subtitle track is no longer available.");
  assert.equal(pinned.hint, "");
});

test("the AI label follows the playback target language override", () => {
  const ai = (state) => find(columnModule.buildSecondaryColumnModel(state, t), "ai");
  assert.equal(ai(makeState()).label, "AI translation → Japanese");
  assert.equal(ai(makeState({ session: { targetLanguageOverride: "en" } })).label, "AI translation → English");
});

test("AI remains the same choice without a service and exposes connection separately", () => {
  const model = columnModule.buildSecondaryColumnModel(makeState({
    resolved: { secondChoice: { kind: "ai" }, second: { source: { kind: "ai", language: "ja" }, status: "unavailable", reason: "providerMissing" } },
    providerReadiness: { configured: false },
  }), t);
  const ai = find(model, "ai");
  const connect = find(model, "connectProvider");
  assert.equal(ai.selected, true);
  assert.equal(ai.disabled, false);
  assert.equal(ai.hint, "Connect a translation service to use AI.");
  assert.equal(connect.selected, false);
  assert.equal(connect.disabled, false);
});

function harness(stateOverrides = {}, { initialStatus = "mounted", onAction } = {}) {
  const state = makeState(stateOverrides);
  const actions = [];
  const calls = { closed: 0, opened: 0, disposed: 0, updated: 0, unsupported: 0 };
  let options;
  let status = initialStatus;
  const adapter = {
    nativeMenu: {
      observe(next) {
        options = next;
        return { get status() { return status; }, update() { calls.updated += 1; }, dispose() { calls.disposed += 1; } };
      },
      close() { calls.closed += 1; }
    }
  };
  const column = columnModule.createSecondarySubtitleColumn({
    adapter, getState: () => state,
    onAction: onAction ?? ((action) => { actions.push(action); return true; }),
    openQuickMenu: () => { calls.opened += 1; },
    onUnsupported: () => { calls.unsupported += 1; }
  });
  return { state, actions, calls, column, adapter, options: () => options, setStatus(value) { status = value; } };
}

test("no nativeMenu on the adapter makes the module a no-op with an unavailable status", () => {
  const { createSecondarySubtitleColumn } = columnModule;
  const column = createSecondarySubtitleColumn({ adapter: { capabilities: "L1" }, getState: () => makeState(),
    onAction: () => true, openQuickMenu() {}, onUnsupported() {} });
  assert.equal(column.status, "unavailable");
  assert.doesNotThrow(() => { column.update(); column.dispose(); });
});

test("the rendered model reads the latest resolved choice on every render", () => {
  const h = harness();
  assert.equal(ids(h.options().render()).includes("auto"), true);
  h.state.resolved.secondChoice = { kind: "off" };
  assert.deepEqual(plain(h.options().render().items.filter((item) => item.selected).map((item) => item.id)), ["off"]);
});

test("an adapter action reaches onAction unchanged", async () => {
  const h = harness();
  const action = { type: "secondSubtitle", value: { kind: "track", trackKey: "fr" } };
  h.options().onAction(action);
  await Promise.resolve();
  assert.deepEqual(plain(h.actions), [plain(action)]);
});

test("a failing action is not swallowed by the column", () => {
  const throwing = harness({}, { onAction: () => { throw new Error("boom"); } });
  assert.throws(() => throwing.options().onAction({ type: "swap" }), /boom/,
    "a synchronous failure stays visible to the adapter's click path");
});

test("More delegates native panel close to nativeMenu and opens the quick menu on a later tick", async () => {
  const h = harness();
  h.options().onMore();
  await Promise.resolve();
  assert.equal(h.calls.closed, 0, "nativeMenu owns closing before forwarding onMore");
  assert.equal(h.calls.opened, 0, "deferred past the current click");

  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.calls.opened, 1);
  h.column.dispose();
  h.options().onMore();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.calls.opened, 1, "no menu after dispose");
});

test("status mirrors the adapter controller and dispose is idempotent", () => {
  const h = harness();
  assert.equal(h.column.status, "mounted");
  h.setStatus("unavailable");
  assert.equal(h.column.status, "unavailable");
  h.column.update();
  assert.equal(h.calls.updated, 1);
  h.column.dispose();
  h.column.dispose();
  assert.equal(h.calls.disposed, 1);
  assert.equal(h.column.status, "unavailable");
});

test("an initially unavailable native menu notifies the caller for the glyph fallback", () => {
  const h = harness({}, { initialStatus: "unavailable" });
  assert.equal(h.calls.unsupported, 1);
  h.options().onUnsupported();
  assert.equal(h.calls.unsupported, 2, "later adapter notifications still reach the caller");
  h.column.dispose();
  h.options().onUnsupported();
  assert.equal(h.calls.unsupported, 2, "no notification after dispose");
});
