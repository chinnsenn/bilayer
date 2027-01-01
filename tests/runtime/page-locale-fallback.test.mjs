// [INPUT]: 页面测试环境与英文兜底资源。
// [OUTPUT]: 校验设置、弹窗和引导在语言包读取失败时的文案。
// [POS]: 扩展页面本地化回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openPage } from "./helpers/pageEntry.mjs";

vi.setConfig({ testTimeout: 15000 });

const english = JSON.parse(
  readFileSync(new URL("../../extension/locales/en.json", import.meta.url), "utf8"),
);

/** 入口渲染出的文本里不得出现这些键名（它们都由页面直接 t() 渲染）。 */
const RENDERED_KEYS = [
  "popupEnableSite",
  "popupStatusUnavailable",
  "playerMenuSettings",
];

test("a failed locale fetch still renders English popup text instead of raw keys", async () => {
  const page = await openPage("popup", { language: "zh-CN", localeFails: true });

  assert.deepEqual(page.requested, ["chrome-extension://self/locales/zh_CN.json"], "只请求当前语言包");
  const text = page.text();
  for (const key of RENDERED_KEYS) assert.ok(!text.includes(key), `不得显示键名 ${key}`);
  assert.ok(
    text.includes(english.popupEnableSite.replace("{{p1}}", "Netflix")),
    "本站开关显示英文文案",
  );
  assert.ok(text.includes(english.popupStatusUnavailable), "状态行显示英文文案");
});

test("a failed locale fetch still renders English welcome text instead of raw keys", async () => {
  const page = await openPage("onboarding", { language: "zh-CN", localeFails: true, userAgent: "Safari" });

  assert.deepEqual(page.requested, ["chrome-extension://self/locales/zh_CN.json"]);
  const text = page.text();
  assert.ok(!text.includes("welcomeHeadline"), "不得显示键名 welcomeHeadline");
  assert.ok(text.includes(english.uiLanguageLabel));
  assert.ok(text.includes(english.commonMyLanguage));
  assert.ok(!text.includes(english.welcomeAccessTitle));
  assert.ok(text.includes(english.welcomeHeadline), "欢迎页标题显示英文文案");
});

test("settings subtitle defaults omit the removed startup policy and retain current controls", async () => {
  const page = await openPage("settings", { language: "en", localeFails: true, stored: { guidance: { settingsSeen: true } } });
  const text = page.text();
  for (const label of [english.uiLanguageLabel, english.subtitlesMyLanguage, english.subtitlesSecondDefault,
    english.subtitlesOrder, english.subtitlesTranslationOnly, "Netflix", "YouTube", "Bilibili"]) {
    assert.ok(text.includes(label), `字幕设置缺少 ${label}`);
  }
  assert.ok(!text.includes("When Netflix subtitles are off"));
  assert.ok(!text.includes("Ask every time"));
  assert.ok(!text.includes("Select automatically"));
});
