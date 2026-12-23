import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator, resolveNativeCopyLocale } from "../../extension/src/i18n";
import { buildSecondaryColumnModel } from "../../extension/src/content/secondarySubtitleColumn";

const copy = {
  en: JSON.parse(readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8")),
  zh_CN: JSON.parse(readFileSync(new URL("../../extension/locales/zh_CN.json", import.meta.url), "utf8"))
};
const track = (key, language) => ({ key, label: `L-${key}`, language, type: "subtitle", format: "text", origin: "human" });
function makeState() {
  return {
    settings: { myLanguage: "ja", secondSubtitle: { kind: "auto" } },
    session: { secondOverride: null, targetLanguageOverride: null },
    tracks: [track("en", "en"), track("fr", "fr")],
    resolved: {
      first: { source: { kind: "track", key: "en", language: "en" }, status: "ready", reason: null },
      second: { source: { kind: "ai", language: "ja" }, status: "ready", reason: null },
      secondChoice: { kind: "auto" },
      aiSourceTrackKey: "en",
      aiSourceFallsBackToFirst: false
    },
    providerReadiness: { configured: true },
    subtitleAvailability: "available",
    nativeSelection: {},
    nativeMenuStatus: "mounted",
    readiness: null,
    siteId: "netflix"
  };
}

// 与 content.ts 同一顺序：先把扩展 UI 偏好解析为 locale，再按宿主文档语言裁定注入文案语言。
async function nativeCopy(hostLanguage, uiPreference) {
  const loaded = [];
  const translator = createTranslator();
  await translator.initialize(
    { i18n: { getUILanguage: () => "en-US" } },
    { preference: uiPreference, resources: (locale) => { loaded.push(locale); return copy[locale]; } }
  );
  const ui = translator.instance.language === "zh_CN" ? "zh_CN" : "en";
  const locale = resolveNativeCopyLocale(hostLanguage, ui);
  if (locale !== ui) await translator.ensureBundle(locale);
  translator.setNativeCopyLocale(locale === ui ? null : locale);
  return { t: translator.nativeCopyT(), ui, locale, loaded };
}

const MATRIX = [
  ["en", "zh_CN", "en"],
  ["en-US", "zh_CN", "en"],
  ["zh", "en", "zh_CN"],
  ["zh-CN", "en", "zh_CN"],
  ["zh-Hant", "en", "zh_CN"],
  ["zh_TW", "en", "zh_CN"],
  ["ja", "zh_CN", "zh_CN"],
  ["ja", "en", "en"],
  ["fr-FR", "en", "en"],
  ["", "zh_CN", "zh_CN"],
  ["", "en", "en"],
  ["ja", "", "en"],
  ["", "", "en"],
  [null, "zh_CN", "zh_CN"],
  [undefined, "en", "en"]
];
for (const [host, ui, expected] of MATRIX) {
  test(`host ${JSON.stringify(host)} with UI ${JSON.stringify(ui)} resolves ${expected}`, () => {
    assert.equal(resolveNativeCopyLocale(host, ui), expected);
  });
}

test("host en with extension zh renders the native column and menu copy in English", async () => {
  const { t, loaded } = await nativeCopy("en", "zh_CN");
  assert.equal(t("playerColumnTitle"), copy.en.playerColumnTitle);
  assert.equal(t("netflixMenuBack"), copy.en.netflixMenuBack);
  const model = buildSecondaryColumnModel(makeState(), t);
  assert.equal(model.title, copy.en.playerColumnTitle);
  assert.equal(model.items.find((item) => item.id === "off").label, copy.en.playerColumnOff);
  assert.equal(model.items.find((item) => item.id === "more").label, copy.en.playerColumnMore);
  assert.deepEqual(loaded, ["zh_CN", "en"], "仅额外加载宿主语言这一套 bundle");
});

test("host ja falls back to the extension language for injected copy", async () => {
  const { t, locale } = await nativeCopy("ja", "zh_CN");
  assert.equal(locale, "zh_CN");
  assert.equal(t("playerColumnTitle"), copy.zh_CN.playerColumnTitle);
  const model = buildSecondaryColumnModel(makeState(), t);
  assert.equal(model.title, copy.zh_CN.playerColumnTitle);
  assert.equal(model.items.find((item) => item.id === "off").label, copy.zh_CN.playerColumnOff);
});

test("host en with extension en injects English without loading an extra bundle", async () => {
  const { t, loaded } = await nativeCopy("en", "en");
  assert.equal(t("playerColumnTitle"), copy.en.playerColumnTitle);
  assert.equal(t("netflixMenuBack"), copy.en.netflixMenuBack);
  assert.deepEqual(loaded, ["en"]);
});

test("host zh with extension en injects Chinese while the UI stays English", async () => {
  const { t, ui, loaded } = await nativeCopy("zh-CN", "en");
  assert.equal(ui, "en");
  assert.equal(t("playerColumnTitle"), copy.zh_CN.playerColumnTitle);
  assert.equal(t("netflixMenuBack"), copy.zh_CN.netflixMenuBack);
  assert.deepEqual(loaded, ["en", "zh_CN"]);
});
