import { readFileSync } from "node:fs";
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
    url: (lang: string, theme: string) => `/surface-frame.html?surface=onboarding&language=${lang}&theme=${theme}&onboarding=two-step`,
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
        await page.goto(surface.url(locale.id, theme), { waitUntil: "networkidle" });
        await page.waitForTimeout(250);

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
