import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { createTranslator, resolveLocale } from "../../extension/src/i18n";
import { checkLocales, checkLocaleUsage, checkNoChineseFallbacks, extractUsedKeys } from "../../scripts/check-locales.mjs";

const bundles = Object.fromEntries(["en", "zh_CN"].map((code) => [code,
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
  ["zh", "zh_CN"], ["zh-CN", "zh_CN"], ["zh_TW", "zh_CN"], ["zh-Hant-HK", "zh_CN"], ["ZH-hans", "zh_CN"],
  ["en-US", "en"], ["ja-JP", "en"], ["de-DE", "en"], ["", "en"], ["zho", "en"],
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
    assert.equal(page.translator.instance.language, "zh_CN");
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
  assert.equal(page.translator.setLanguage("fr"), false);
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
  assert.throws(() => checkLocales({ en: { value: "{{p1}}" }, zh_CN: {} }), /keys differ/);
  assert.throws(() => checkLocales({ en: { value: "{{p1}}" }, zh_CN: { value: "{{p2}}" } }), /parameter set/);
});

test("locale usage check fails when a key used in source is deleted", async () => {
  const extractedKeys = await extractUsedKeys();
  assert.ok(extractedKeys.includes("diagnosticsSearchAction"));
  assert.ok(extractedKeys.includes("diagnosticsInvalidJsonFallback"));
  assert.ok(extractedKeys.includes("playerMenuTrackAsr"));
  assert.ok(extractedKeys.includes("translationLiveInFlight_one"));
  assert.ok(extractedKeys.includes("translationLiveInFlight_other"));
  const stripped = { en: { ...bundles.en }, zh_CN: { ...bundles.zh_CN } };
  delete stripped.en.diagnosticsSearchAction;
  await assert.rejects(() => checkLocaleUsage({ bundles: stripped, extractedKeys }), /en\.diagnosticsSearchAction/);
});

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
});
