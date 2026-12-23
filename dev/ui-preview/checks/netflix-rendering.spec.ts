import { expect, test } from "@playwright/test";
import type { RenderingFixture } from "./netflixRenderingFixture";

declare global {
  interface Window { renderingFixture: RenderingFixture }
}

test.beforeEach(async ({ page }) => {
  await page.goto("/native.html?site=netflix&native=0");
  await page.evaluate(async (url) => {
    // Playwright 的 Node 静态 import 无法把运行时装置带进独立浏览器 realm；只在这里跨加载边界。
    const { createRenderingFixture } = await import(url);
    window.renderingFixture = await createRenderingFixture();
  }, "/checks/netflixRenderingFixture.ts");
});

test("Netflix retained closed native panel does not conceal custom-rendered subtitles", async ({ page }) => {
  const read = () => page.evaluate(() => window.renderingFixture.snapshot());
  await expect.poll(async () => (await read()).hostVisibility).toBe("visible");
  await page.evaluate(() => window.renderingFixture.menu(true));
  await expect.poll(async () => (await read()).hostVisibility).toBe("hidden");
  await page.evaluate(() => window.renderingFixture.menu(false));
  await expect.poll(async () => (await read()).hostVisibility).toBe("visible");
  await expect(page.locator(".player-timedtext")).not.toBeVisible();
});

test("Netflix two native timelines use one closed overlay and positional appearance without AI", async ({ page }) => {
  const first = await page.evaluate(() => window.renderingFixture.snapshot());
  expect(first.closed).toBe(true);
  expect(first.downloads.slice().sort()).toEqual(["ja", "zh-Hant"]);
  expect(first.firstTrack).toBe("netflix:ja");
  expect(first.secondSource).toBe("track");
  expect(first.native).toEqual({ visibility: "hidden", opacity: "0" });
  expect(first.rows.map(({ text }) => text)).toEqual(["原文の一行", "繁體中文原文"]);
  expect(first.rows.map(({ fontSize }) => fontSize)).toEqual(["40px", "30px"]);
  expect(first.rows.map(({ color }) => color)).toEqual(["rgb(255, 255, 255)", "rgb(233, 199, 122)"]);
  for (const [index, center] of [40, 70].entries()) expect(Math.abs(first.rows[index]!.centerY - center)).toBeLessThan(1);
  expect(first.rows.map(({ visibility }) => visibility)).toEqual(["visible", "visible"]);
  await page.evaluate(() => window.renderingFixture.swap());
  const swapped = await page.evaluate(() => window.renderingFixture.snapshot());
  expect(swapped.rows.map(({ text }) => text)).toEqual(["繁體中文原文", "原文の一行"]);
  expect(swapped.rows.map(({ fontSize }) => fontSize)).toEqual(["40px", "30px"]);
  expect(swapped.firstTrack).toBe("netflix:ja");
  expect(swapped.downloads).toEqual(first.downloads);
});

test("Netflix disabling takeover, revocation and disposal restore original native drawing", async ({ page }) => {
  const native = page.locator(".player-timedtext");
  for (const gate of ["enabled", "siteEnabled", "permissionGranted"] as const) {
    await page.evaluate((name) => window.renderingFixture.gate(name, false), gate);
    await expect(native).toBeVisible();
    await expect(native).toHaveCSS("opacity", "0.7");
    await page.evaluate((name) => window.renderingFixture.gate(name, true), gate);
    await expect(native).not.toBeVisible();
  }
  await page.evaluate(() => window.renderingFixture.dispose());
  await expect(page.locator("#bilayer-host")).toHaveCount(0);
  await expect(native).toBeVisible();
  await expect(native).toHaveCSS("opacity", "0.7");
});
