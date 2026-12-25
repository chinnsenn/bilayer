import { expect, test } from "@playwright/test";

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

const SURFACES = [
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
    componentSelector: "[data-bilayer-panel], .bl2-quick-menu, [role='dialog']",
  },
  {
    name: "player-prompts",
    viewport: { width: 1280, height: 800 },
    url: (lang: string, _theme: string) => `/prompts.html?state=aiDemand&site=netflix&language=${lang}`,
    checkLangFont: false,
    componentSelector: "[data-bilayer-prompt], .bl2-prompt, [role='dialog']",
  },
] as const;

const RAW_KEY_PATTERN = /\b(?:playerMenu|diagnostics|settingsTransfer|aiGlossary|group[A-Z])[A-Za-z0-9_]{3,}\b/;

for (const locale of LOCALES) {
  for (const surface of SURFACES) {
    const themes = surface.checkLangFont ? THEMES : (["light"] as const);
    for (const theme of themes) {
      test(`i18n ${locale.id} / ${surface.name} / ${theme}`, async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.setViewportSize(surface.viewport);
        await page.goto(surface.url(locale.id, theme), { waitUntil: "networkidle" });
        await page.waitForTimeout(250);

        expect(errors, "uncaught page errors").toEqual([]);

        const report = await page.evaluate(({ patternSource, componentSelector }) => {
          const text = document.body.innerText ?? "";
          const rawKeyMatch = new RegExp(patternSource).exec(text)?.[0] ?? null;
          const root = document.querySelector("[data-bl2-root]") ?? document.documentElement;
          const fontFamily = getComputedStyle(root).fontFamily;
          const panel = componentSelector ? document.querySelector(componentSelector) : null;
          const panelOverflow = panel
            ? panel.scrollWidth > panel.clientWidth + 2
              ? `${panel.scrollWidth}>${panel.clientWidth}`
              : null
            : null;
          return {
            lang: document.documentElement.lang,
            dir: document.documentElement.dir || "ltr",
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            textLength: text.trim().length,
            rawKeyMatch,
            fontFamily,
            panelOverflow,
          };
        }, {
          patternSource: RAW_KEY_PATTERN.source,
          componentSelector: "componentSelector" in surface ? surface.componentSelector : null,
        });

        expect(report.textLength, "surface rendered non-empty text").toBeGreaterThan(0);
        expect(report.rawKeyMatch, "no raw i18n keys leaked").toBeNull();
        expect(report.panelOverflow, "component internal horizontal overflow").toBeNull();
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
