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

test("Safari installation guide keeps every tutorial screen visible without scrolling", async ({ page, request }, testInfo) => {
  // 2 种窗口、2 种主题、全部界面语言和 5 种安装状态逐一走完，通常要 50 多秒，默认的 60 秒余量太小。
  test.setTimeout(180000);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const host = testInfo.project.metadata.safariGuideHost ?? join(root, "scripts/safari-native");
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
  await page.goto("/Base.lproj/Main.html");

  const assertFits = async (label: string) => {
    const layout = await page.evaluate(async () => {
      await document.fonts.ready;
      const content = document.querySelector<HTMLElement>("#guideContent");
      const inViewport = (el: Element | null) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= -1 && rect.left >= -1
          && rect.bottom <= innerHeight + 1 && rect.right <= innerWidth + 1;
      };
      const buttons = [...document.querySelectorAll("footer button")].filter((el) => {
        const htmlEl = el as HTMLElement;
        return !htmlEl.hidden && htmlEl.offsetParent !== null;
      });
      return {
        horizontal: document.documentElement.scrollWidth <= innerWidth,
        vertical: document.documentElement.scrollHeight <= innerHeight,
        content: !content || content.scrollHeight <= content.clientHeight + 1,
        atTop: scrollY === 0,
        footerVisible: inViewport(document.querySelector("footer")),
        buttonsVisible: buttons.every(inViewport),
      };
    });
    expect(layout, label).toEqual({
      horizontal: true,
      vertical: true,
      content: true,
      atTop: true,
      footerVisible: true,
      buttonsVisible: true,
    });
  };
  const scenarios = [
    { location: "image", signature: "development", status: "unknown" },
    { location: "installed", signature: "adhoc", status: "enabled", safariRunning: "true" },
    { location: "installed", signature: "development", status: "disabled" },
    { location: "installed", signature: "certificate", status: "enabled" },
    { location: "installed", signature: "adhoc", status: "unknown", error: "SafariServices 1" },
  ];
  const safariLocales = registry.map((entry) => entry.id);
  const step3Labels: Record<string, string> = {
    en: "Step 3 of 3",
    zh_CN: "第 3 步，共 3 步",
    ja: "ステップ 3 / 3",
    zh_TW: "第 3 步，共 3 步",
    ko: "3단계 중 3단계",
    es: "Paso 3 de 3",
    pt_BR: "Passo 3 de 3",
    fr: "Étape 3 sur 3",
    de: "Schritt 3 von 3",
  };
  for (const viewport of [{ width: 608, height: 760 }, { width: 560, height: 640 }]) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator("body")).toHaveAttribute("data-bl2-theme", theme);
      for (const language of safariLocales) {
        await page.selectOption("#language", language);
        for (const scenario of scenarios) {
          await page.evaluate((scenario) => {
            const guide = window as unknown as { installState(info: Record<string, string | undefined>): void };
            guide.installState({ location: "image", signature: "adhoc", status: "unknown" });
            guide.installState({ ...scenario, build: "202612280000", systemLanguage: "ja-JP", extensionPath: "/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex/Contents/Resources" });
          }, scenario);
          const label = [viewport.width, viewport.height, theme, language, scenario.location, scenario.signature, scenario.status].join(" / ");
          await assertFits(label + " / install");
          if (scenario.location !== "installed") {
            await expect(page.locator("#safariRunning")).toBeHidden();
            await expect(page.locator("#next")).toBeDisabled();
            continue;
          }
          if (scenario.safariRunning === "true") {
            await expect(page.locator("#safariRunning")).toBeVisible();
            await expect(page.locator("#quitSafari")).toBeInViewport({ ratio: 1 });
          } else {
            await expect(page.locator("#safariRunning")).toBeHidden();
          }
          await page.locator("#next").click();
          await expect(page.locator("#safariRunning")).toBeHidden();
          const count = scenario.signature === "adhoc" ? 4 : 1;
          for (let action = 0; action < count; action++) {
            await assertFits(label + " / action " + action);
            await expect(page.locator("#steps li")).toHaveCount(1);
            await expect(page.locator("#visual")).toBeVisible();
            if (scenario.signature === "adhoc" && action === 2) {
              await expect(page.locator("#copyOpen")).toBeInViewport({ ratio: 1 });
              await expect(page.locator("#copy")).toBeHidden();
              await expect(page.locator("#open")).toBeHidden();
              await expect(page.locator("#next")).toBeVisible();
              await expect(page.locator("#next")).toBeEnabled();
              await page.locator("#help").click();
              await assertFits(label + " / help");
              await expect(page.locator("#copy")).toBeInViewport({ ratio: 1 });
              await expect(page.locator("#next")).toBeHidden();
              await page.locator("#back").click();
              await assertFits(label + " / help return");
            }
            if (action === count - 1) {
              await expect(page.locator("#confirmation")).toBeInViewport({ ratio: 1 });
              await expect(page.locator("#next")).toBeDisabled();
              await page.locator("#enabledConfirm").check();
            }
            if (viewport.width === 560 && theme === "dark" && language === "zh_CN" && scenario.status === "enabled" && action === 0) {
              await page.screenshot({ path: testInfo.outputPath("safari-single-action.png") });
            }
            await page.locator("#next").click();
          }
          await expect(page.locator("#progress")).toHaveText(step3Labels[language]!);
          await expect(page.locator("#next")).toBeVisible();
          await expect(page.locator("#next")).toBeEnabled();
          await assertFits(label + " / website access");
          await page.locator("#back").click();
          await assertFits(label + " / last-action return");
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
    const batchButton = page.getByRole("button", { name: zh.welcomeAllowAllSites!, exact: true });
    await batchButton.click();
    await expect(page.getByText(zh.subtitlesSiteAllowed!, { exact: true })).toHaveCount(5);
    await expect(batchButton).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator(".welcome-back").click();
    await expect(subtitle).toHaveText(sample);
    await continueButton.click();
    await expect(sites.getByText(zh.subtitlesSiteAllowed!, { exact: true })).toHaveCount(5);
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
