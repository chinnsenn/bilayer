/**
 * [INPUT]: 依赖预览页面、Safari 安装页、语言注册表、语言包与伪本地化转换。
 * [OUTPUT]: 提供多语言布局、键盘操作与资源回退的 Playwright 用例。
 * [POS]: 安装引导、设置页、播放器菜单和提示场景的浏览器回归检查。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { pseudoText } from "../pseudoLocale";

const readBundle = (id: string): Readonly<Record<string, string>> =>
  JSON.parse(readFileSync(new URL(`../../../extension/locales/${id}.json`, import.meta.url), "utf8"));
const english = readBundle("en");

const LOCALES = [
  { id: "ja", lang: "ja", fontMatch: /Hiragino/i },
  { id: "zh_TW", lang: "zh-TW", fontMatch: /PingFang TC/i },
  { id: "ko", lang: "ko", fontMatch: /Apple SD Gothic Neo/i },
  { id: "es", lang: "es", fontMatch: null },
  { id: "pt_BR", lang: "pt-BR", fontMatch: null },
  { id: "fr", lang: "fr", fontMatch: null },
  { id: "de", lang: "de", fontMatch: null },
  { id: "pseudo", lang: "en", fontMatch: null },
] as const;

const THEMES = ["light", "dark"] as const;

test("Safari installation guide keeps its controls visible in the host window", async ({ page, request }, testInfo) => {
  // Reuse the host bundler with Vite's welcome styles, without requiring Xcode or a WXT build.
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const host = join(root, "scripts/safari-native");
  const assets = testInfo.outputPath("assets");
  mkdirSync(assets, { recursive: true });
  const theme = await request.get("/@fs/" + join(root, "ui/src/styles/app-soft.css") + "?direct");
  expect(theme.ok()).toBe(true);
  writeFileSync(testInfo.outputPath("onboarding.html"), '<link rel="stylesheet" href="/assets/welcome.css">');
  writeFileSync(join(assets, "welcome.css"), await theme.body());
  for (const font of ["plus-jakarta-sans-500", "plus-jakarta-sans-700", "geist-mono-500"]) {
    copyFileSync(join(root, "ui/src/assets/fonts", font + ".woff2"), join(assets, font + "-test.woff2"));
  }
  const style = testInfo.outputPath("Style.css");
  execFileSync(process.execPath, [join(host, "guideStyles.mjs"), testInfo.outputDir, style]);
  await page.route("**/Base.lproj/Main.html", route => route.fulfill({ path: join(host, "Main.html") }));
  await page.route("**/Script.js", route => route.fulfill({ path: join(host, "Script.js") }));
  await page.route("**/Style.css", route => route.fulfill({ path: style }));
  await page.route("**/Icon.png", route => route.fulfill({ path: join(root, "extension/icons/icon-128.png") }));
  await page.addInitScript(() => {
    Object.assign(window, { webkit: { messageHandlers: { controller: { postMessage() {} } } } });
  });
  await page.setViewportSize({ width: 608, height: 672 });
  await page.goto("/Base.lproj/Main.html");
  const scenarios = [
    { location: "image", signature: "development", status: "unknown" },
    { location: "installed", signature: "adhoc", status: "disabled" },
    { location: "installed", signature: "development", status: "disabled" },
    { location: "installed", signature: "development", status: "enabled" },
    { location: "installed", signature: "adhoc", status: "unknown", error: "SafariServices 1" },
  ];
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("body")).toHaveAttribute("data-bl2-theme", theme);
    for (const language of ["zh", "ja", "en"]) {
      await page.selectOption("#language", language);
      for (const scenario of scenarios) {
        const layout = await page.evaluate(async (scenario) => {
          const guide = window as unknown as { installState(info: typeof scenario & { build: string }): void };
          guide.installState({ ...scenario, build: "202612280000" });
          await document.fonts.ready;
          const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          return {
            gap: rect(".bl2-card").top - rect("h1").bottom,
            languageHeight: rect("#language").height,
            fits: document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight,
          };
        }, scenario);
        const label = [theme, language, scenario.location, scenario.signature, scenario.status].join(" / ");
        expect(layout, label).toEqual({ gap: 20, languageHeight: 36, fits: true });
        if (scenario.location === "image") {
          await expect(page.locator("footer")).toBeHidden();
        } else {
          await expect(page.locator("#open")).toBeInViewport({ ratio: 1 });
          await expect(page.locator("#refresh")).toBeInViewport({ ratio: 1 });
        }
      }
    }
  }
});

for (const theme of THEMES) {
  test(`language-first onboarding lists peer sites and requests TED and Vimeo separately / ${theme}`, async ({ page }) => {
    const ja = readBundle("ja");
    const zh = readBundle("zh_CN");
    await page.setViewportSize({ width: theme === "light" ? 960 : 360, height: 800 });
    await page.goto(`/surface-frame.html?surface=onboarding&language=ja&theme=${theme}&access=partial`);
    const subtitle = page.locator(".welcome-preview-line2");
    await expect(subtitle).toHaveAttribute("lang", "ja");
    const sample = await subtitle.innerText();
    await page.getByRole("combobox", { name: ja.uiLanguageAria, exact: true }).click();
    await page.getByRole("option", { name: "简体中文", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(zh.welcomeHeadline!);
    await expect(subtitle).toHaveText(sample);
    await expect(page.getByRole("combobox", { name: zh.uiLanguageAria, exact: true })).toContainText("简体中文");
    const continueButton = page.getByRole("button", { name: zh.commonContinue, exact: true });
    await continueButton.click();
    const sites = page.locator(".permission-list");
    await expect(sites).toHaveCount(1);
    await expect(sites.locator(".permission-row b")).toHaveText(["Netflix", "YouTube", "Bilibili", "TED", "Vimeo"]);
    const batch = zh.welcomeAllowSite!.replace("{{p1}}", "Netflix / YouTube / Bilibili");
    await page.getByRole("button", { name: batch, exact: true }).click();
    await expect(page.getByText(zh.subtitlesSiteAllowed!, { exact: true })).toHaveCount(3);
    const individuallyAuthorized = ["TED", "Vimeo"];
    for (const name of individuallyAuthorized) {
      const row = sites.locator(".permission-row").filter({ has: page.getByText(name, { exact: true }) });
      await row.getByRole("button", { name: zh.subtitlesSiteAllowEnable, exact: true }).click();
      await expect(row.getByText(zh.subtitlesSiteEnabled!, { exact: true })).toBeVisible();
    }
    await expect(page.getByText(zh.subtitlesSiteAllowed!, { exact: true })).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator(".welcome-back").click();
    await expect(subtitle).toHaveText(sample);
    await continueButton.click();
    await expect(sites.getByText(zh.subtitlesSiteEnabled!, { exact: true })).toHaveCount(individuallyAuthorized.length);
  });
}

interface Surface {
  name: string;
  viewport: { width: number; height: number };
  url: (lang: string, theme: string) => string;
  checkLangFont: boolean;
  /** 播放器界面画在 closed shadow root 里：给出组件选择器与一条必须以当前语言出现的文案。 */
  componentSelector?: string;
  expectedKey?: string;
}

const SURFACES: readonly Surface[] = [
  {
    name: "settings",
    viewport: { width: 1280, height: 900 },
    url: (lang: string, theme: string) => `/surface-frame.html?surface=settings&language=${lang}&theme=${theme}`,
    checkLangFont: true,
  },
  {
    name: "drawer",
    viewport: { width: 440, height: 800 },
    url: (lang: string, theme: string) => `/surface-frame.html?surface=drawer&drawer=1&language=${lang}&theme=${theme}`,
    checkLangFont: true,
  },
  {
    name: "onboarding",
    viewport: { width: 960, height: 760 },
    url: (lang: string, theme: string) => `/surface-frame.html?surface=onboarding&language=${lang}&theme=${theme}&access=partial`,
    checkLangFont: true,
  },
  {
    name: "popup",
    viewport: { width: 300, height: 520 },
    url: (lang: string, theme: string) => `/surface-frame.html?surface=popup&language=${lang}&theme=${theme}`,
    checkLangFont: true,
  },
  {
    name: "player-menu",
    viewport: { width: 1280, height: 800 },
    url: (lang: string, _theme: string) => `/player-menu.html?site=netflix&language=${lang}&state=ai&size=standard`,
    checkLangFont: false,
    componentSelector: ".bl2-video-panel",
    expectedKey: "playerMenuFirst",
  },
  // 每个提示场景各取一张：首次提示、连接 AI、费用确认、缺原生字幕、来源消失、面板引导。
  ...([
    ["entry", ".bl2-prompt", "promptEntry"],
    ["aiDemand", ".bl2-prompt", "promptNoThanks"],
    ["billingCloud", ".bl2-prompt", "playbackAiCostTitle"],
    ["nativeMissing", ".bl2-prompt", "playbackChooseSubtitleBody"],
    ["vanished", ".bl2-prompt", "playbackSourceVanishedTitle"],
    ["coach1", ".bl2-coach", "promptTourPanel"],
  ] as const).map(([state, componentSelector, expectedKey]) => ({
    name: `player-prompts-${state}`,
    viewport: { width: 1280, height: 800 },
    url: (lang: string, _theme: string) => `/prompts.html?state=${state}&site=netflix&language=${lang}`,
    checkLangFont: false,
    componentSelector,
    expectedKey,
  })),
];

// 条目名都是驼峰词，首段取自 en.json（prompt、playback、appearance……）；新增一类条目时自动覆盖。
const keyPrefixes = [...new Set(Object.keys(english).map((key) => /^[a-z]+/.exec(key)?.[0] ?? ""))].filter(Boolean);
const RAW_KEY_PATTERN = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${keyPrefixes.join("|")})(?:[A-Z][A-Za-z0-9]*)+(?:_[a-z0-9_]+)?(?![\\p{L}\\p{N}_])`, "u");

for (const locale of LOCALES) {
  for (const surface of SURFACES) {
    const themes = surface.checkLangFont ? THEMES : (["light"] as const);
    for (const theme of themes) {
      test(`i18n ${locale.id} / ${surface.name} / ${theme}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        // 提示与面板挂在 closed shadow root：只在创建时记下引用，生产代码仍保持 closed。
        await page.addInitScript(() => {
          const roots: ShadowRoot[] = [];
          const attachShadow = Element.prototype.attachShadow;
          Element.prototype.attachShadow = function (init) {
            const root = attachShadow.call(this, init);
            roots.push(root);
            return root;
          };
          Object.assign(window, { previewShadowRoots: roots });
        });
        await page.setViewportSize(surface.viewport);
        await page.goto(surface.url(locale.id, theme), { waitUntil: "domcontentloaded" });
        await page.waitForFunction((selector) => {
          if (!selector) return Boolean(document.querySelector("#app[data-v-app]")?.textContent?.trim());
          const roots = (window as unknown as { previewShadowRoots: ShadowRoot[] }).previewShadowRoots;
          return document.querySelector(selector) !== null ||
            roots.some((root) => root.host.isConnected && root.querySelector(selector));
        }, surface.componentSelector ?? null);
        await page.evaluate(async () => { await document.fonts.ready; });

        expect(errors, "uncaught page errors").toEqual([]);

        const report = await page.evaluate(({ patternSource, componentSelector }) => {
          const shadowRoots = (window as unknown as { previewShadowRoots: ShadowRoot[] }).previewShadowRoots
            .filter((shadow) => shadow.host.isConnected);
          const pieces: string[] = [];
          for (const container of [document.body, ...shadowRoots]) {
            const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              if (!node.parentElement?.closest("style, script, template")) pieces.push(node.textContent ?? "");
            }
            for (const element of container.querySelectorAll("[aria-label], [title], [placeholder]"))
              for (const name of ["aria-label", "title", "placeholder"]) pieces.push(element.getAttribute(name) ?? "");
          }
          const text = pieces.map((piece) => piece.trim()).filter(Boolean).join("\n");
          const root = document.querySelector("[data-bl2-root]") ?? document.documentElement;
          const components = componentSelector
            ? [document, ...shadowRoots].flatMap((container) => [...container.querySelectorAll(componentSelector)])
            : [];
          return {
            lang: document.documentElement.lang,
            dir: document.documentElement.dir || "ltr",
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            text,
            rawKeyMatch: new RegExp(patternSource, "u").exec(text)?.[0] ?? null,
            fontFamily: getComputedStyle(root).fontFamily,
            componentCount: components.length,
            componentOverflow: components
              .filter((component) => component.scrollWidth > component.clientWidth + 2)
              .map((component) => `${component.className}: ${component.scrollWidth}>${component.clientWidth}`),
          };
        }, { patternSource: RAW_KEY_PATTERN.source, componentSelector: surface.componentSelector ?? null });

        expect(report.text.length, "surface rendered non-empty text").toBeGreaterThan(0);
        expect(report.rawKeyMatch, "no raw i18n keys leaked").toBeNull();
        if (surface.componentSelector)
          expect(report.componentCount, `${surface.componentSelector} is on screen`).toBeGreaterThan(0);
        expect(report.componentOverflow, "component internal horizontal overflow").toEqual([]);
        if (surface.expectedKey) {
          const source = english[surface.expectedKey]!;
          const expected = locale.id === "pseudo" ? pseudoText(source) : readBundle(locale.id)[surface.expectedKey]!;
          expect(report.text, `${surface.expectedKey} in ${locale.id}`).toContain(expected);
        }
        expect(
          report.scrollWidth,
          `horizontal overflow: scrollWidth=${report.scrollWidth} > innerWidth=${report.innerWidth}`,
        ).toBeLessThanOrEqual(report.innerWidth + 2);

        if (surface.checkLangFont) {
          expect(report.lang).toBe(locale.lang);
          expect(report.dir).toBe("ltr");
          if (locale.fontMatch) {
            expect(report.fontFamily).toMatch(locale.fontMatch);
          }
        }
      });
    }
  }
}

const registry: readonly { id: string; bcp47: string; autonym: string; machineTranslated?: boolean }[] =
  JSON.parse(readFileSync(new URL("../../../extension/locales/index.json", import.meta.url), "utf8"));

test.describe("i18n interaction", () => {
  for (const locale of [...registry, { id: "pseudo", bcp47: "en", autonym: "English" }]) {
    const bundle = locale.id === "pseudo" ? english : readBundle(locale.id);
    const copy = (key: string) => locale.id === "pseudo" ? pseudoText(english[key]!) : bundle[key]!;

    test(`${locale.id} / narrow settings language picker and automatic fallback`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 700 });
      await page.goto(`/surface-frame.html?surface=settings&tab=about&language=${locale.id}&theme=dark`);
      const trigger = page.getByRole("combobox", { name: copy("uiLanguageAria"), exact: true });
      await expect(trigger).toContainText(locale.autonym);
      await expect(page.locator("html")).toHaveAttribute("lang", locale.bcp47);
      await trigger.scrollIntoViewIfNeeded();
      await trigger.press("Enter");
      const list = page.locator('[data-bl2-part="select-content"]');
      await expect(list).toBeVisible();
      const items = list.getByRole("option");
      await expect(items).toHaveText([
        copy("uiLanguageAuto"),
        ...registry.map((entry) => entry.machineTranslated
          ? `${entry.autonym} (${copy("uiLanguageMachineTranslated")})` : entry.autonym),
      ]);
      await expect.poll(() => list.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= window.innerWidth + 1;
      })).toBe(true);
      const clipped = await items.evaluateAll((options) => options.filter((el) =>
        el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2,
      ).map((el) => el.textContent));
      expect(clipped, "long language option text").toEqual([]);
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(trigger).toContainText(locale.autonym);

      // 模拟另一扩展页面恢复自动模式。预览宿主没有 getUILanguage，回落英文。
      if (locale.id === "pseudo") return;
      await page.evaluate(() => chrome.storage.local.set({ uiLanguage: "auto" }));
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await expect(page.getByRole("combobox", { name: english.uiLanguageAria!, exact: true }))
        .toContainText(english.uiLanguageAuto!);
      await page.evaluate((uiLanguage) => chrome.storage.local.set({ uiLanguage }), locale.id);
      await expect(page.locator("html")).toHaveAttribute("lang", locale.bcp47);
      await expect(trigger).toContainText(locale.autonym);
    });

    test(`${locale.id} / compact menu switches and timing remain operable`, async ({ page }) => {
      await page.goto(`/player-menu.html?shadow=open&state=ai&size=narrow&density=compact&language=${locale.id}`);
      const panel = page.locator('[data-instance="real"] .bl2-video-panel.is-compact');
      const toggle = panel.getByRole("switch", { name: copy("playerMenuTranslationOnly"), exact: true });
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(toggle).toBeChecked();
      await panel.getByRole("button", { name: copy("playerMenuDecrease"), exact: true }).click();
      await expect(panel.locator(".bl2-quick-timing output")).toHaveText("-0.1s");
      const collisions = await panel.locator(".bl2-quick-row").evaluateAll((rows) => rows.flatMap((row) => {
        const label = row.querySelector(".bl2-quick-label");
        const control = label?.nextElementSibling;
        if (!label || !control) return [];
        const text = label.getBoundingClientRect();
        const field = control.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        // 紧凑模式允许省略号，左侧至少保留四个全宽字符。
        return text.width < 52 || field.left < text.right - 1 || field.right > bounds.right + 1
          ? [label.textContent] : [];
      }));
      expect(collisions, "labels and controls fit on one row").toEqual([]);
      await panel.getByRole("button", { name: copy("playerMenuResetTiming"), exact: true }).click();
      await expect(panel.locator(".bl2-quick-timing output")).toHaveText("0.0s");
    });
  }

  test("missing settings bundle and partial player bundle fall back independently", async ({ page }) => {
    const german = readBundle("de");
    let missing = false;
    let partial = false;
    await page.route(/\/locales\/(content\/)?de\.json(?:\?.*)?$/, async (route) => {
      // Vite 也会请求 ?url 模块，只拦截运行时语言包读取。
      if (route.request().resourceType() !== "fetch") return route.continue();
      if (route.request().url().includes("/content/")) {
        partial = true;
        const { playerMenuFirst: omitted, ...rest } = readBundle("content/de");
        expect(omitted).toBe(german.playerMenuFirst);
        return route.fulfill({ json: rest });
      }
      missing = true;
      return route.fulfill({ status: 404, body: "" });
    });
    await page.goto("/surface-frame.html?surface=settings&tab=about&language=de");
    await expect(page.getByRole("combobox", { name: english.uiLanguageAria!, exact: true })).toContainText("Deutsch");
    expect(missing).toBe(true);
    await page.goto("/player-menu.html?shadow=open&state=ai&language=de");
    const panel = page.locator('[data-instance="real"] .bl2-video-panel');
    await expect(panel.locator('[data-guide="first"] .bl2-quick-label')).toHaveText(english.playerMenuFirst!);
    await expect(panel.locator('[data-fid="settings"]')).toHaveAccessibleName(german.playerMenuSettings!);
    expect(partial).toBe(true);
  });
});
