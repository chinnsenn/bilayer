// closed Shadow DOM 的读屏表现仍需用 VoiceOver 实测。
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

test("dark primary, coral and danger channels remain distinct and legible", async ({ page }) => {
  await page.goto("/?frame=1&theme=dark");
  const controls = page.getByTestId("controls");
  await expect(controls.locator('[data-variant="primary"] .bl2-button-face').first()).toBeVisible();
  const colors = await controls.evaluate((section) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas required to resolve CSS colors");
    const paint = (...layers: string[]) => {
      context.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const face = (variant: string) => getComputedStyle(section.querySelector(`[data-variant="${variant}"] .bl2-button-face`)!);
    const canvasColor = getComputedStyle(section.closest("[data-bl2-root]")!).backgroundColor;
    const primary = face("primary");
    const coral = face("text");
    const danger = face("danger");
    const stops = primary.backgroundImage.match(/(?:rgba?|color)\([^)]*\)|#[\da-f]{6}\b/gi) ?? [];
    const luminance = (rgb: number[]) => rgb.reduce((sum, byte, index) => {
      const value = byte / 255;
      return sum + (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index]!;
    }, 0);
    const contrast = (fg: number[], bg: number[]) => {
      const a = luminance(fg), b = luminance(bg);
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    };
    const primaryLayers = [canvasColor, primary.backgroundColor];
    const coralLayers = [canvasColor, coral.backgroundColor];
    const dangerLayers = [canvasColor, danger.backgroundColor];
    const coralText = paint(...coralLayers, coral.color);
    const dangerText = paint(...dangerLayers, danger.color);
    // Coral and rose are red-dominant; hue uses green minus blue on that sector.
    const redHue = (rgb: number[]) => 60 * (rgb[1]! - rgb[2]!) / (Math.max(...rgb) - Math.min(...rgb));
    return {
      primary: stops.map((stop) => {
        const bg = paint(...primaryLayers, stop);
        return { contrast: contrast(paint(...primaryLayers, stop, primary.color), bg), lightest: Math.max(...bg), darkest: Math.min(...bg) };
      }),
      coralContrast: contrast(coralText, paint(...coralLayers)),
      dangerContrast: contrast(dangerText, paint(...dangerLayers)),
      coralHue: redHue(coralText),
      dangerHue: redHue(dangerText),
      coralAndDangerRedDominant: [coralText, dangerText].every(([red, green, blue]) => red! > green! && red! > blue!),
    };
  });
  expect(colors.primary.length).toBeGreaterThanOrEqual(2);
  for (const stop of colors.primary) {
    expect(stop.darkest).toBeGreaterThan(190);
    expect(stop.lightest - stop.darkest).toBeLessThan(40);
    expect(stop.contrast).toBeGreaterThanOrEqual(4.5);
  }
  expect(colors.coralAndDangerRedDominant).toBe(true);
  expect(colors.coralHue).toBeGreaterThan(0);
  expect(colors.dangerHue).toBeLessThan(0);
  expect(colors.coralHue - colors.dangerHue).toBeGreaterThanOrEqual(20);
  expect(colors.coralContrast).toBeGreaterThanOrEqual(4.5);
  expect(colors.dangerContrast).toBeGreaterThanOrEqual(4.5);
});

interface AuditResult { name: string; violations: string[]; incomplete: string[] }

async function audit(page: Page, info: TestInfo, name: string): Promise<AuditResult> {
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  const path = info.outputPath(`${name}.json`);
  await writeFile(path, JSON.stringify(report));
  await info.attach(name, { path, contentType: "application/json" });
  // 色彩 incomplete 保留节点与原因供人工核对；不把 axe 的未判定当通过。
  return { name, violations: report.violations.map((rule) => rule.id), incomplete: report.incomplete.filter((rule) => rule.id !== "color-contrast").map((rule) => rule.id) };
}

for (const language of ["en", "zh_CN"]) for (const theme of ["light", "dark"]) {
  test(`accessibility surfaces video tooltip states ${language} ${theme}`, async ({ page }, info) => {
    test.setTimeout(300000);
    const reports: AuditResult[] = [];
    for (const width of [320, 390, 680, 1280]) for (const state of ["default", "disabled", "error", "long"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/?frame=1&language=${language}&theme=${theme}&state=${state}`);
      await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
      if (state === "disabled") await page.getByTestId("video-disabled").check();
      reports.push(await audit(page, info, `axe-gallery-${width}-${state}`));
      if (state === "disabled") {
        const examples = page.getByTestId("surface-examples").first();
        await expect(examples.getByTestId("tooltip-trigger")).toBeDisabled();
        await expect(examples.getByText(language === "en" ? "Keys stay on this device." : "密钥只保存在本机。", { exact: true })).toBeVisible();
        continue;
      }
      const trigger = page.getByTestId("surface-examples").first().getByTestId("tooltip-trigger");
      await page.mouse.move(0, 0);
      await trigger.hover();
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toBeVisible();
      await expect(trigger).toHaveAccessibleDescription(language === "en" ? /Keys stay/ : /密钥/);
      expect(await tooltip.evaluate((node) => node.closest("[data-bl2-portal]") !== null)).toBe(true);
      if (state === "default") {
        const content = page.locator('[data-bl2-part="tooltip"]').first();
        await content.hover();
        await expect(content).toBeVisible();
      }
      reports.push(await audit(page, info, `axe-tooltip-${width}-${state}`));
      await page.keyboard.press("Escape");
      await expect(tooltip).toBeHidden();
    }
    expect(reports.filter((report) => report.violations.length || report.incomplete.length)).toEqual([]);
  });
}

test("accessibility dialog initial reverse focus loop and localized close", async ({ page }) => {
  for (const language of ["en", "zh_CN"]) {
    await page.goto(`/?frame=1&language=${language}`);
    const trigger = page.getByTestId("surface-examples").first().getByTestId("dialog-trigger");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    for (let index = 0; index < 10; index++) {
      await page.keyboard.press("Shift+Tab");
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    }
    await dialog.getByRole("button", { name: language === "en" ? "Close dialog" : "关闭对话框", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});

test("accessibility notice updates once per transition and actions stay outside live text", async ({ page }) => {
  await page.goto("/?frame=1");
  const examples = page.getByTestId("surface-examples").first();
  const live = examples.locator('[data-bl2-part="notice"] [role="status"]');
  await live.evaluate((node) => {
    const messages: string[] = [];
    new MutationObserver(() => { messages.push(node.textContent || ""); node.setAttribute("data-updates", JSON.stringify(messages)); }).observe(node, { childList: true, characterData: true, subtree: true });
  });
  const run = examples.getByRole("button", { name: "Run synthetic check", exact: true });
  await run.click();
  const anchor = examples.getByRole("button", { name: "Advanced details", exact: true });
  await anchor.focus();
  await expect(live).toHaveText("Synthetic configuration checked.");
  const updates = JSON.parse(await live.getAttribute("data-updates") || "[]") as string[];
  expect(updates.filter((message) => message === "Synthetic configuration checked.")).toHaveLength(1);
  expect(updates.filter((message) => message.includes("Run synthetic check"))).toEqual([]);
  await expect(anchor).toBeFocused();
  await examples.getByRole("button", { name: "Advanced details", exact: true }).click();
  expect(JSON.parse(await live.getAttribute("data-updates") || "[]")).toEqual(updates);
});

test("accessibility tabs end navigation and disabled keyboard exclusion", async ({ page }) => {
  await page.goto("/?frame=1");
  const examples = page.getByTestId("surface-examples").first();
  const tabs = examples.getByRole("tab");
  await tabs.first().focus();
  await page.keyboard.press("End");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(examples.getByTestId("json-panel")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(2)).toBeDisabled();
  await page.keyboard.press("Tab");
  await expect(examples.getByRole("tabpanel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(examples.getByTestId("tooltip-trigger")).toBeFocused();
});
