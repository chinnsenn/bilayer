import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { createTranslator, resolveLocale } from "../../extension/src/i18n";
import { matchBrowserLocale, resolveNativeCopyLocale } from "../../extension/src/localeRegistry";
import { createMessageRouter } from "../../extension/src/background/message_router";
import { parseAndValidateSettingsImport } from "../../extension/src/settingsTransfer";
import { defaultTranslationPrompt } from "../../extension/src/settingsDefaults";
import { checkLocales, checkLocaleUsage, checkNoChineseFallbacks, computeSourceRecord, extractUsedKeys, updateSourceHashes } from "../../scripts/check-locales.mjs";
import { auditContentLocaleKeys } from "../../scripts/check.mjs";
import { extractContentKeys } from "../../scripts/generate-locales.mjs";

const bundles = Object.fromEntries(["en", "zh_CN", "ja", "zh_TW", "ko", "es", "pt_BR", "fr", "de"].map((code) => [code,
  JSON.parse(readFileSync(new URL(`../../extension/locales/${code}.json`, import.meta.url), "utf8")),
]));
afterEach(() => vi.unstubAllGlobals());

function setup({ preference = "auto", browserLanguage = "en-US", cache, storageFails = false, promiseStorage = false, fetcher } = {}) {
  const requests = [], writes = [], reloads = [], listeners = new Set();
  const mirror = new Map(cache === undefined ? [] : [["bilayer.uiLanguage", cache]]);
  const runtime = {
    runtime: { getURL: (path) => `extension://bilayer/${path}` },
    i18n: { getUILanguage: () => browserLanguage },
    storage: {
      local: {
        get(defaults, callback) {
          if (storageFails) throw Error("unavailable");
          const value = { ...defaults, uiLanguage: preference };
          if (promiseStorage) return Promise.resolve(value);
          callback(value);
        },
        set(value, callback) { writes.push(value); callback?.(); return Promise.resolve(); },
      },
      onChanged: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
    },
  };
  vi.stubGlobal("fetch", async (url) => {
    requests.push(url);
    if (fetcher) return fetcher(url);
    const code = /locales\/(\w+)\.json$/.exec(url)?.[1];
    return { ok: true, json: async () => bundles[code] };
  });
  vi.stubGlobal("localStorage", { getItem: (key) => mirror.get(key) ?? null, setItem: (key, value) => mirror.set(key, value) });
  vi.stubGlobal("location", { reload: () => reloads.push(true) });
  const translator = createTranslator();
  return { translator, runtime, requests, writes, reloads, mirror, listeners,
    initialize: (page = false) => translator.initialize(runtime, { page }),
    change: async (value, area = "local") => {
      for (const listener of listeners) listener({ uiLanguage: { newValue: value } }, area);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const LANGUAGE_CASES = [
  ["zh", "zh_CN"], ["zh-CN", "zh_CN"], ["zh_TW", "zh_TW"], ["zh-Hant-HK", "zh_TW"], ["ZH-hans", "zh_CN"],
  ["en-US", "en"], ["ja-JP", "ja"], ["ko-KR", "ko"], ["es-ES", "es"], ["pt-PT", "pt_BR"], ["fr-FR", "fr"],
  ["de-DE", "de"], ["it-IT", "en"], ["", "en"], ["zho", "en"],
];
for (const [code, expected] of LANGUAGE_CASES) {
  test(`auto maps browser language ${JSON.stringify(code)} to ${expected}`, () => assert.equal(resolveLocale("auto", code), expected));
}
for (const preference of ["en", "zh_CN"]) {
  test(`explicit ${preference} overrides the browser language and loads one local resource`, async () => {
    const page = setup({ preference, browserLanguage: preference === "en" ? "zh-TW" : "en-US" });
    await page.initialize();
    assert.equal(page.translator.instance.language, preference);
    assert.deepEqual(page.requests, [`extension://bilayer/locales/${preference}.json`]);
  });
}
for (const value of [undefined, null, "invalid", 42, {}, "en-US"]) {
  test(`invalid preference ${JSON.stringify(value)} uses auto`, async () => {
    const page = setup({ preference: value, browserLanguage: "zh-HK" });
    await page.initialize();
    assert.equal(page.translator.preference, "auto");
    assert.equal(page.translator.instance.language, "zh_TW");
  });
}

test("defaultValue belongs to each caller and a missing key never downloads another language", async () => {
  const page = setup(); await page.initialize();
  assert.equal(page.translator.t("missing", { defaultValue: "调用方默认文案" }), "调用方默认文案");
  assert.equal(page.translator.t("missing", { defaultValue: "" }), "");
  assert.equal(page.translator.t("missing"), "missing");
  assert.equal(page.requests.length, 1);
});
test("three named parameters interpolate without expanding parameter values again", async () => {
  const page = setup(); await page.initialize();
  assert.equal(page.translator.t("diagnosticsExportScopeSearch", { p1: "{{p2}}", p2: "quota", p3: "<中文>" }),
    "This export: {{p2}}, search \"quota\", <中文> records");
});
test("omitted parameters retain original dollar placeholders", async () => {
  const page = setup(); await page.initialize();
  assert.equal(page.translator.t("diagnosticsExportScopeSearch", { p1: "normal" }),
    "This export: normal, search \"$2\", $3 records");
});
test("dynamic language keys use the same selected resource", async () => {
  const page = setup({ preference: "zh_CN" }); await page.initialize();
  assert.equal(page.translator.t(`lang${"Ja"}`), bundles.zh_CN.langJa);
  assert.equal(page.requests.length, 1);
});
// 扩展被重装后旧页面读不到包内文案：content 注入 bundle 内英文原文后，界面必须显示英文而不是键名。
for (const failure of ["network", "http", "json", "shape"]) {
  test(`bundle ${failure} failure renders the injected English text instead of the key`, async () => {
    const page = setup({ preference: "zh_CN", fetcher: () => {
      if (failure === "network") throw Error("offline");
      return { ok: failure !== "http", json: async () => { if (failure === "json") throw Error("invalid"); return []; } };
    } });
    page.translator.setFallback(bundles.en);
    await page.initialize();
    const text = page.translator.t("groupAppearanceTitle", { defaultValue: "caller fallback" });
    assert.equal(text, bundles.en.groupAppearanceTitle);
    assert.notEqual(text, "groupAppearanceTitle", "键名永不进入界面");
    assert.deepEqual(page.requests, ["extension://bilayer/locales/zh_CN.json"]);
  });
}
test("a failed locale fetch still renders the English notice text used by the player panel", async () => {
  const page = setup({ preference: "zh_CN", fetcher: () => { throw Error("Extension context invalidated."); } });
  page.translator.setFallback(bundles.en);
  await page.initialize();
  assert.equal(page.translator.t("playerMenuNoticeReading"), bundles.en.playerMenuNoticeReading);
  assert.equal(page.translator.t("playerMenuFirst"), bundles.en.playerMenuFirst);
});
test("without an injected fallback a failed fetch still never invents another language", async () => {
  const page = setup({ preference: "zh_CN", fetcher: () => { throw Error("offline"); } });
  await page.initialize();
  assert.equal(page.translator.t("groupAppearanceTitle", { defaultValue: "caller fallback" }), "caller fallback");
  assert.deepEqual(page.requests, ["extension://bilayer/locales/zh_CN.json"]);
});
test("switching to a new language fetches it once and switching back reuses its resource", async () => {
  const page = setup(); await page.initialize();
  await page.change("zh_CN");
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.zh_CN.groupAppearanceTitle);
  await page.change("en");
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.en.groupAppearanceTitle);
  assert.deepEqual(page.requests, ["extension://bilayer/locales/en.json", "extension://bilayer/locales/zh_CN.json"]);
});
test("late old language cannot replace the latest choice", async () => {
  let resolveEnglish;
  const page = setup({ fetcher: (url) => url.endsWith("en.json")
    ? new Promise((resolve) => { resolveEnglish = resolve; })
    : { ok: true, json: async () => bundles.zh_CN } });
  const initial = page.initialize();
  await Promise.resolve();
  const latest = page.translator.changeLanguage("zh_CN"); await latest;
  resolveEnglish({ ok: true, json: async () => bundles.en }); await initial;
  assert.equal(page.translator.instance.language, "zh_CN");
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.zh_CN.groupAppearanceTitle);
});
test("an in-flight startup preference read cannot override a storage change", async () => {
  const page = setup(); let finish;
  page.runtime.storage.local.get = (_defaults, callback) => { finish = callback; };
  const initial = page.initialize();
  await page.change("zh_CN");
  finish({ uiLanguage: "en" }); await initial;
  assert.equal(page.translator.preference, "zh_CN");
  assert.equal(page.translator.instance.language, "zh_CN");
});
test("page storage truth corrects the startup mirror before the first bundle load", async () => {
  const page = setup({ preference: "zh_CN", cache: "en", promiseStorage: true }); await page.initialize(true);
  assert.equal(page.mirror.get("bilayer.uiLanguage"), "zh_CN");
  assert.deepEqual(page.requests, ["extension://bilayer/locales/zh_CN.json"]);
  assert.deepEqual(page.reloads, []);
});
test("page startup uses its existing mirror when storage is unavailable", async () => {
  const page = setup({ cache: "zh_CN", storageFails: true }); await page.initialize(true);
  assert.equal(page.translator.instance.language, "zh_CN");
});
test("content and background never read the page mirror", async () => {
  const page = setup({ cache: "zh_CN", storageFails: true }); await page.initialize();
  assert.equal(page.translator.instance.language, "en");
  assert.equal(page.mirror.get("bilayer.uiLanguage"), "zh_CN");
});
test("valid page selection saves only uiLanguage, never my language or playback overrides, mirrors it, and reloads once", async () => {
  const page = setup(); await page.initialize(true);
  assert.equal(page.translator.setLanguage("zh_CN"), true); await Promise.resolve();
  assert.deepEqual(page.writes, [{ uiLanguage: "zh_CN" }]);
  assert.deepEqual(Object.keys(page.writes[0]), ["uiLanguage"]);
  assert.equal(page.mirror.get("bilayer.uiLanguage"), "zh_CN");
  assert.deepEqual(page.reloads, [true]);
});
test("invalid page selection does not change the preference, storage or reload state", async () => {
  const page = setup(); await page.initialize(true);
  assert.equal(page.translator.setLanguage("it"), false);
  assert.equal(page.translator.preference, "auto");
  assert.deepEqual(page.writes, []); assert.deepEqual(page.reloads, []);
});
test("a second selection in the same session cannot reload the page twice", async () => {
  // 0.8.1 i18n.test.mjs:411 的迁移面：旧的“镜像先渲染 + 权威值纠正后重载一次”随页面启动
  // 改为先等权威语言再挂载而消失；这里仍锁住同一 fence——每会话最多重载一次。
  const page = setup(); await page.initialize(true);
  assert.equal(page.translator.setLanguage("zh_CN"), true); await Promise.resolve();
  assert.deepEqual(page.reloads, [true]);
  assert.equal(page.translator.setLanguage("en"), true);
  await Promise.resolve();
  assert.deepEqual(page.writes, [{ uiLanguage: "zh_CN" }, { uiLanguage: "en" }]);
  assert.deepEqual(page.reloads, [true], "the reload fence holds even if a second write lands first");
});
test("local uiLanguage deletion restores auto and unrelated storage areas are ignored", async () => {
  const page = setup({ preference: "zh_CN" }); await page.initialize();
  await page.change("en", "sync"); assert.equal(page.translator.instance.language, "zh_CN");
  await page.change(undefined); assert.equal(page.translator.instance.language, "en");
});
test("initialization is single flight and dispose prevents late language publication", async () => {
  const page = setup(); const first = page.initialize();
  assert.equal(page.initialize(), first); await first;
  assert.equal(page.listeners.size, 1); page.translator.dispose();
  assert.equal(page.listeners.size, 0);
  await page.change("zh_CN"); assert.equal(page.translator.instance.language, "en");
});
test("documentElement.lang carries a BCP-47 tag while the bundle code stays the underscore code", async () => {
  // 0.8.1 i18n.test.mjs:346
  const documentElement = { lang: "" };
  vi.stubGlobal("document", { documentElement });

  const auto = setup({ preference: "auto", browserLanguage: "zh-Hans-CN" });
  await auto.initialize(true);
  assert.equal(auto.translator.instance.language, "zh_CN");
  assert.equal(documentElement.lang, "zh-CN", "the document language must be a valid BCP-47 tag");

  const chinese = setup({ preference: "zh_CN", browserLanguage: "en-US" });
  await chinese.initialize(true);
  assert.equal(chinese.translator.instance.language, "zh_CN");
  assert.equal(documentElement.lang, "zh-CN");
  assert.equal(chinese.translator.t("groupAppearanceTitle"), bundles.zh_CN.groupAppearanceTitle);

  const english = setup({ preference: "en", browserLanguage: "de-DE" });
  await english.initialize(true);
  assert.equal(english.translator.instance.language, "en");
  assert.equal(documentElement.lang, "en");
});

test("only page entry points touch documentElement.lang", async () => {
  // 0.8.1 i18n.test.mjs:346 的对照面：content/background 没有文档，不得写 lang
  const documentElement = { lang: "ja" };
  vi.stubGlobal("document", { documentElement });
  const background = setup({ preference: "zh_CN" });
  await background.initialize();
  assert.equal(background.translator.instance.language, "zh_CN");
  assert.equal(documentElement.lang, "ja", "a non-page entry never rewrites the host document language");
});

test("locale checker rejects missing keys and changed parameter sets", () => {
  const manifest = { extName: "Bilayer", extDescription: "Desc", extActionTitle: "Bilayer" };
  assert.throws(() => checkLocales({ en: { ...manifest, value: "{{p1}}" }, zh_CN: { ...manifest } }), /keys differ/);
  assert.throws(() => checkLocales({ en: { ...manifest, value: "{{p1}}" }, zh_CN: { ...manifest, value: "{{p2}}" } }), /parameter set/);
});

test("locale usage check fails when a key used in source is deleted", async () => {
  const extractedKeys = await extractUsedKeys();
  assert.ok(extractedKeys.includes("diagnosticsSearchAction"));
  assert.ok(extractedKeys.includes("diagnosticsInvalidJsonFallback"));
  assert.ok(extractedKeys.includes("playerMenuTrackAsr"));
  assert.ok(extractedKeys.includes("translationLiveInFlight_one"));
  assert.ok(extractedKeys.includes("translationLiveInFlight_other"));
  const stripped = { ...bundles, en: { ...bundles.en } };
  delete stripped.en.diagnosticsSearchAction;
  await assert.rejects(() => checkLocaleUsage({ bundles: stripped, extractedKeys }), /en\.diagnosticsSearchAction/);
}, 20_000); // 扫描全部源码，单跑约 3 秒，机器繁忙时会超过默认的 5 秒

test("Chinese defaultValue fallback checker passes on repo and rejects synthetic CJK fallback", () => {
  checkNoChineseFallbacks();
  const root = mkdtempSync(join(tmpdir(), "bilayer-cjk-fallback-"));
  try {
    mkdirSync(join(root, "ui/src"), { recursive: true });
    writeFileSync(join(root, "ui/src/sample.ts"), 'export const label = t("foo", { defaultValue: "中文兜底" });\n');
    assert.throws(() => checkNoChineseFallbacks(root), /ui\/src\/sample\.ts:1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("English and Chinese plurals resolve consistently for 0, 1, and 2", async () => {
  const page = setup({ preference: "en" });
  await page.initialize();
  assert.equal(page.translator.t("glossaryEntryCount", { count: 0, p1: "0" }), "0 terms");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 1, p1: "1" }), "1 term");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 2, p1: "2" }), "2 terms");
  assert.equal(page.translator.t("diagnosticsOccurrences", { count: 1, p1: "1" }), "1 time");
  assert.equal(page.translator.t("diagnosticsOccurrences", { count: 2, p1: "2" }), "2 times");
  assert.equal(page.translator.t("diagnosticsCompletedCount", { count: 1, p1: "1" }), "Completed (1 line)");
  assert.equal(page.translator.t("diagnosticsCompletedCount", { count: 2, p1: "2" }), "Completed (2 lines)");
  assert.equal(page.translator.t("aiContextSummary", { count: 1, p1: "1" }), "1 context subtitle on each side");
  assert.equal(page.translator.t("aiContextSummary", { count: 2, p1: "2" }), "2 context subtitles on each side");
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 1, p1: "1" }), "1 work");
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 2, p1: "2" }), "2 works");
  await page.change("zh_CN");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 1, p1: "1" }), "1 条");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 2, p1: "2" }), "2 条");
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 1, p1: "1" }), "1 部作品");
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 2, p1: "2" }), "2 部作品");
  await page.change("ja");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 1, p1: "1" }), bundles.ja.glossaryEntryCount_other.replace("{{p1}}", "1"));
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 2, p1: "2" }), bundles.ja.aiGlossaryWorkCount_other.replace("{{p1}}", "2"));
  await page.change("zh_TW");
  assert.equal(page.translator.t("glossaryEntryCount", { count: 1, p1: "1" }), bundles.zh_TW.glossaryEntryCount_other.replace("{{p1}}", "1"));
  assert.equal(page.translator.t("aiGlossaryWorkCount", { count: 2, p1: "2" }), bundles.zh_TW.aiGlossaryWorkCount_other.replace("{{p1}}", "2"));
});

test("locale registry matches synthetic zh_TW, pt_BR, and general primary subtags without code edits", () => {
  const entries = [
    { id: "en", bcp47: "en", autonym: "English", dir: "ltr", strict: true },
    { id: "zh_CN", bcp47: "zh-CN", autonym: "简体中文", dir: "ltr", strict: true },
    { id: "zh_TW", bcp47: "zh-TW", autonym: "繁體中文", dir: "ltr", strict: false },
    { id: "pt_BR", bcp47: "pt-BR", autonym: "Português (Brasil)", dir: "ltr", strict: false },
    { id: "ja", bcp47: "ja", autonym: "日本語", dir: "ltr", strict: false },
  ];
  assert.equal(matchBrowserLocale("zh-TW", entries), "zh_TW");
  assert.equal(matchBrowserLocale("zh-Hant", entries), "zh_TW");
  assert.equal(matchBrowserLocale("zh-HK", entries), "zh_TW");
  assert.equal(matchBrowserLocale("zh-MO", entries), "zh_TW");
  assert.equal(matchBrowserLocale("zh-Hans-SG", entries), "zh_CN");
  assert.equal(matchBrowserLocale("pt", entries), "pt_BR");
  assert.equal(matchBrowserLocale("pt-PT", entries), "pt_BR");
  assert.equal(matchBrowserLocale("ja-JP", entries), "ja");
  assert.equal(matchBrowserLocale("fr-FR", entries), "en");
  // 未注册的宿主语言应回落到扩展 UI 语言，而非直接落回 en。
  assert.equal(resolveNativeCopyLocale("fr-FR", "ja", entries), "ja");
  assert.equal(resolveNativeCopyLocale("ja-JP", "zh_CN", entries), "ja");
  assert.equal(resolveNativeCopyLocale("de-DE", "unknown", entries), "en");
});

test("per-key fallback returns English for missing keys without extra fetches", async () => {
  const partialZh = { ...bundles.zh_CN };
  delete partialZh.groupAppearanceTitle;
  const page = setup({
    preference: "zh_CN",
    fetcher: () => ({ ok: true, json: async () => partialZh }),
  });
  page.translator.setFallback(bundles.en);
  await page.initialize();
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.en.groupAppearanceTitle);
  assert.equal(page.translator.t("groupAboutTitle"), bundles.zh_CN.groupAboutTitle);
  assert.deepEqual(page.requests, ["extension://bilayer/locales/zh_CN.json"]);
});

test("failed bundle loads are evicted from cache and retried on next language change", async () => {
  let attempts = 0;
  const page = setup({ preference: "zh_CN" });
  page.translator.setFallback(bundles.en);
  await page.translator.initialize(page.runtime, {
    retryOnFailure: true,
    resources: async () => {
      attempts += 1;
      if (attempts === 1) throw Error("transient failure");
      return bundles.zh_CN;
    },
  });
  assert.equal(attempts, 1);
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.en.groupAppearanceTitle);
  await page.translator.changeLanguage("zh_CN");
  assert.equal(attempts, 2);
  assert.equal(page.translator.t("groupAppearanceTitle"), bundles.zh_CN.groupAppearanceTitle);
});

test("documentElement.dir reflects locale direction on page entries", async () => {
  const documentElement = { lang: "", dir: "" };
  vi.stubGlobal("document", { documentElement });
  const page = setup({ preference: "zh_CN" });
  await page.initialize(true);
  assert.equal(documentElement.lang, "zh-CN");
  assert.equal(documentElement.dir, "ltr");
});

test("BILAYER_GET_CONTENT_LOCALE serves bundles in normal and incognito contexts", async () => {
  const calls = [];
  const noop = async () => ({ ok: true });
  const router = createMessageRouter({
    getContentLocale: async (message, sender) => {
      calls.push({ message, sender });
      return { ok: true, bundle: { extName: "Bilayer" } };
    },
    installYouTubeBridge: noop, siteAccess: noop,
    provider: { testProviderConnection: noop, listProviderModels: noop, aiReadinessSnapshot: noop },
    providerMutations: { handle: noop }, tmdbCredential: noop,
    openSettings: noop, openSettingsDrawer: noop, openCueDiagnostics: noop,
    authorizeSettingsDrawer: noop, revokeSettingsDrawer: noop, getSettingsSource: noop,
    settingsTabProxy: noop, prepareAnnotation: noop, dispatchAnnotation: noop,
    cancelAnnotation: () => ({ ok: true }), translationBlock: () => ({ ok: true }),
    glossary: noop, diagnostics: { handleDiagnosticsMessage: noop },
    dailyUsage: noop, guidance: { handle: noop },
    cache: { handleTranslationCacheMessage: noop }, appearance: { apply: noop },
    getBilibiliContext: noop, fetchBilibiliSubtitle: noop, fetchSubtitle: noop,
    isSettingsSender: () => false, isPotentialContentSender: () => false,
    isOwnUiSender: () => false, isReadinessSender: () => false,
    verifiedPlaybackMediaId: async () => "",
  }, true);

  const response = await new Promise((resolve) => {
    const keepOpen = router(
      { type: "BILAYER_GET_CONTENT_LOCALE", locale: "zh_CN" },
      { id: "ext-id", tab: { incognito: true } },
      resolve,
    );
    assert.equal(keepOpen, true);
  });
  assert.deepEqual(response, { ok: true, bundle: { extName: "Bilayer" } });
  assert.equal(calls.length, 1);

  const blocked = await new Promise((resolve) => {
    router({ type: "BILAYER_GET_SITE_ACCESS" }, { id: "ext-id", tab: { incognito: true } }, resolve);
  });
  assert.deepEqual(blocked, { ok: false, errorCode: "private_window" });
});

test("settings import coerces unknown uiLanguage strings to auto while rejecting non-strings", () => {
  const unknown = parseAndValidateSettingsImport(JSON.stringify({
    format: "bilayer-settings",
    schemaVersion: 1,
    settings: { uiLanguage: "fr_UNKNOWN" },
  }));
  assert.equal(unknown.ok, true);
  assert.equal(unknown.settings.uiLanguage, "auto");

  const nonString = parseAndValidateSettingsImport(JSON.stringify({
    format: "bilayer-settings",
    schemaVersion: 1,
    settings: { uiLanguage: 123 },
  }));
  assert.equal(nonString.ok, false);
  assert.equal(nonString.errorCode, "invalid_value");
});

test("defaultTranslationPrompt returns Chinese only for zh* and English for all other languages", () => {
  assert.ok(defaultTranslationPrompt("zh_CN").includes("专业"));
  assert.ok(defaultTranslationPrompt("zh-TW").includes("专业"));
  assert.ok(defaultTranslationPrompt("zh").includes("专业"));
  assert.ok(defaultTranslationPrompt("en").includes("professional"));
  assert.ok(defaultTranslationPrompt("ja").includes("professional"));
  assert.ok(defaultTranslationPrompt("ko").includes("professional"));
  assert.ok(defaultTranslationPrompt("es").includes("professional"));
  assert.ok(defaultTranslationPrompt().includes("professional"));
});

test("CLDR plural checker, stale hash tracker, and two-tier strict gate enforce invariants", () => {
  const manifest = { extName: "Bilayer", extDescription: "Desc", extActionTitle: "Bilayer" };
  const en = { ...manifest, item_one: "{{p1}} item", item_other: "{{p1}} items", hello: "Hello" };
  const zhValid = { ...manifest, item_other: "{{p1}} 项", hello: "你好" };
  const zhWithExtraOne = { ...zhValid, item_one: "{{p1}} 项" };
  const entries = [
    { id: "en", bcp47: "en", autonym: "English", dir: "ltr", strict: true },
    { id: "zh_CN", bcp47: "zh-CN", autonym: "简体中文", dir: "ltr", strict: true },
  ];
  assert.doesNotThrow(() => checkLocales({ en, zh_CN: zhValid }, { entries, sourceHashes: null }));
  assert.throws(() => checkLocales({ en, zh_CN: zhWithExtraOne }, { entries, sourceHashes: null }), /unexpected: item_one/);

  const ruEntries = [
    { id: "en", bcp47: "en", autonym: "English", dir: "ltr", strict: true },
    { id: "ru", bcp47: "ru", autonym: "Русский", dir: "ltr", strict: false },
  ];
  const ruPartial = { ...manifest, item_one: "{{p1}} шт.", item_other: "{{p1}} шт." };
  // 默认（打包态）严格阻断非 strict 缺口。
  assert.throws(() => checkLocales({ en, ru: ruPartial }, { entries: ruEntries, sourceHashes: null }), /missing/);
  // CI 显式放行时记录缺口而不失败。
  const allowed = checkLocales({ en, ru: ruPartial }, { entries: ruEntries, sourceHashes: null, allowNonStrictGaps: true });
  assert.ok(allowed.gaps.ru.missing.includes("item_few"));
  assert.ok(allowed.gaps.ru.missing.includes("item_many"));
  assert.ok(allowed.gaps.ru.missing.includes("hello"));

  // manifest 三键即使在 allowNonStrictGaps 下也必须存在。
  const ruMissingManifest = { extName: "Bilayer", extDescription: "Desc" };
  assert.throws(() => checkLocales({ en, ru: ruMissingManifest }, { entries: ruEntries, sourceHashes: null, allowNonStrictGaps: true }), /manifest key/);

  // 英文源文案变化导致 hash 不一致时报 stale。
  const { hashes } = updateSourceHashes({ en, zh_CN: zhValid }, {}, { entries });
  assert.doesNotThrow(() => checkLocales({ en, zh_CN: zhValid }, { entries, sourceHashes: hashes }));
  const enChanged = { ...en, hello: "Hello there" };
  assert.throws(() => checkLocales({ en: enChanged, zh_CN: zhValid }, { entries, sourceHashes: hashes }), /stale 1 \(hello\)/);
  // 译文改了却没登记，下次英文变化时会被误判为已跟上，因此同样拦下。
  assert.throws(() => checkLocales({ en, zh_CN: { ...zhValid, hello: "您好" } }, { entries, sourceHashes: hashes }), /unrecorded 1 \(hello\)/);
});

test("syncing source hashes clears stale only for translations that changed or were explicitly accepted", () => {
  const entries = [
    { id: "en", bcp47: "en", strict: true },
    { id: "zh_CN", bcp47: "zh-CN", strict: true },
    { id: "es", bcp47: "es", strict: false },
  ];
  const before = {
    en: { hello: "Hello", bye: "Bye", item_one: "{{p1}} item", item_other: "{{p1}} items" },
    zh_CN: { hello: "你好", bye: "再见", item_other: "{{p1}} 项" },
    es: { hello: "Hola", bye: "Adiós", item_one: "{{p1}} elemento", item_many: "{{p1}} elementos", item_other: "{{p1}} elementos" },
  };
  const { hashes: recorded, stale } = updateSourceHashes(before, {}, { entries });
  assert.deepEqual(stale, {});
  assert.equal(recorded.es.hello, computeSourceRecord(before.en, before.es, "hello"));

  const after = {
    en: { ...before.en, hello: "Hello there", item_other: "{{p1}} entries" },
    zh_CN: { ...before.zh_CN, hello: "你好呀" },
    es: { ...before.es, item_other: "{{p1}} entradas" },
  };
  const synced = updateSourceHashes(after, recorded, { entries });
  // 中文改过 hello、西语改过复数组里的一种形式：各自跟上；没动过的译文保留旧记录，继续报待更新。
  assert.deepEqual(synced.stale, { zh_CN: ["item_other"], es: ["hello"] });
  assert.equal(synced.hashes.es.hello, recorded.es.hello);
  assert.equal(synced.hashes.es.item_many, computeSourceRecord(after.en, after.es, "item_many"));
  assert.deepEqual(updateSourceHashes(after, synced.hashes, { entries }).stale, synced.stale, "重复执行不会悄悄清掉标记");

  assert.deepEqual(updateSourceHashes(after, synced.hashes, { entries, accepted: ["es:hello"] }).stale, { zh_CN: ["item_other"] });
  assert.deepEqual(updateSourceHashes(after, synced.hashes, { entries, accepted: ["hello", "zh_CN:item"] }).stale, {});
  assert.throws(() => updateSourceHashes(after, recorded, { entries, accepted: ["it:hello"] }), /unknown locale/);
  assert.throws(() => updateSourceHashes(after, recorded, { entries, accepted: ["es:helo"] }), /unknown key/);

  // 只记英文哈希的旧格式无法判断译文是否改过，按没改处理。
  const legacy = { zh_CN: { hello: recorded.zh_CN.hello.split(":")[0] }, es: {} };
  assert.deepEqual(updateSourceHashes(after, legacy, { entries }).stale, { zh_CN: ["hello"] });
});

test("the content subset covers every way the player reads copy", async () => {
  const keys = new Set(await extractContentKeys());
  for (const key of [
    "playerMenuFirst", // t()
    "promptEntry", "playbackAiCostTitle", "privateWindowTitle", "playbackSourceVanishedTitle", // view.text()
    "appearanceEditDone", // text()
    "promptTourPanel", "aiCostLocal", "bilibiliUnreadBridgeUnavailable", "glossarySourceUserEdited", // 经对象表或变量传入
  ]) assert.ok(keys.has(key), key);
}, 20_000);

test("build audit rejects a content script that uses copy missing from the content subset", () => {
  const en = { promptEntry: "Entry", glossaryEntryCount_one: "1 term", glossaryEntryCount_other: "{{p1}} terms", settingsTitle: "Settings", aiContextCount: "Lines" };
  const audit = (script, content) => auditContentLocaleKeys(script, en, content, { browser: "chrome" });
  const script = `(()=>{const table={settingsTitle:1};view.text("promptEntry");t(\`glossaryEntryCount\`,{count:2});read("aiContextCount");return table.settingsTitle})()`;
  assert.doesNotThrow(() => audit(script, { promptEntry: "Entry", glossaryEntryCount_other: "{{p1}} terms" }));
  assert.throws(() => audit(script, {}), /2 locale keys missing from locales\/content: glossaryEntryCount, promptEntry/);
  assert.throws(() => audit(script, { promptEntry: "Entry" }), /missing from locales\/content: glossaryEntryCount$/);
});
