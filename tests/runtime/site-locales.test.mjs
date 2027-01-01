// [INPUT]: 官网各语言文案、扩展语言注册表与语言包。
// [OUTPUT]: 校验官网语言与扩展一致、文案无缺项，以及首次访问与旧选择的语言判断。
// [POS]: 运行时测试中的官网多语言回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { LOCALE_ENTRIES } from "../../extension/src/localeRegistry.ts";
import { COPY } from "../../site/src/content/copy.ts";
import { LOCALE_OPTIONS, resolveSiteLocale } from "../../site/src/lib/locale.ts";

const OPTIONAL_EMPTY = new Set(["theater.jaCasualPrefix", "theater.jaFormalPrefix"]);

function assertSameShape(actual, expected, path) {
  if (typeof expected === "string") {
    assert.equal(typeof actual, "string", path);
    if (!OPTIONAL_EMPTY.has(path.split(":")[1])) assert.ok(actual.trim(), `${path} is empty`);
    return;
  }
  if (typeof expected !== "object") {
    assert.equal(typeof actual, typeof expected, path);
    return;
  }
  assert.deepEqual(Object.keys(actual), Object.keys(expected), path);
  for (const key of Object.keys(expected)) {
    assertSameShape(actual[key], expected[key], path.endsWith(":") ? `${path}${key}` : `${path}.${key}`);
  }
}

test("the site offers every language the extension has, in the same order", () => {
  assert.deepEqual(Object.keys(COPY), LOCALE_ENTRIES.map((entry) => entry.id));
  assert.deepEqual(LOCALE_OPTIONS.map((option) => option.id), LOCALE_ENTRIES.map((entry) => entry.id));
});

test("no site language has missing or empty copy", () => {
  for (const [locale, copy] of Object.entries(COPY)) assertSameShape(copy, COPY.en, `${locale}:`);
});

test("every language shares the build commands and the machine translation notice", () => {
  for (const [locale, copy] of Object.entries(COPY)) {
    assert.equal(copy.install.chrome.command, COPY.en.install.chrome.command, locale);
    assert.equal(copy.install.firefox.command, COPY.en.install.firefox.command, locale);
    const bundle = JSON.parse(readFileSync(new URL(`../../extension/locales/${locale}.json`, import.meta.url), "utf8"));
    assert.equal(copy.nav.machineTranslated, bundle.uiLanguageMachineTranslated, locale);
  }
});

test("a first visit follows the browser languages in order", () => {
  assert.equal(resolveSiteLocale(null, ["zh-TW", "zh", "en"]), "zh_TW");
  assert.equal(resolveSiteLocale(null, ["zh-Hant-HK"]), "zh_TW");
  assert.equal(resolveSiteLocale(null, ["zh-CN"]), "zh_CN");
  assert.equal(resolveSiteLocale(null, ["pt-PT"]), "pt_BR");
  assert.equal(resolveSiteLocale(null, ["es-MX"]), "es");
  assert.equal(resolveSiteLocale(null, ["nl-NL", "de-AT", "en"]), "de");
  assert.equal(resolveSiteLocale(null, ["nl-NL"]), "en");
  assert.equal(resolveSiteLocale(null, []), "en");
});

test("a saved choice wins, including the ids the three-language site stored", () => {
  assert.equal(resolveSiteLocale("en", ["de-DE"]), "en");
  assert.equal(resolveSiteLocale("ja", ["en-US"]), "ja");
  assert.equal(resolveSiteLocale("fr", ["ja"]), "fr");
  assert.equal(resolveSiteLocale("zh", ["en-US"]), "zh_CN");
  assert.equal(resolveSiteLocale("zh", ["en-US", "zh-TW"]), "zh_TW");
  assert.equal(resolveSiteLocale("toString", ["ko-KR"]), "ko");
});
