import { expect, test } from "@playwright/test";

const columnSelector = "[data-bilayer-native-column]";

test("Netflix second subtitle handles real pointer hover and selection", async ({ page }) => {
  await page.goto("/native.html?site=netflix&language=zh_CN");
  const column = page.locator(columnSelector);
  await expect(column).toBeVisible();
  const choice = column.getByRole("button", { name: "繁体中文", exact: true });
  await choice.scrollIntoViewIfNeeded();
  const normalColor = await choice.evaluate((node) => getComputedStyle(node).color);
  const box = await choice.boundingBox();
  if (!box) throw new Error("Netflix second subtitle row has no visible bounds");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(choice).toHaveCSS("cursor", "pointer");
  await expect(choice).not.toHaveCSS("color", normalColor);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(column.getByRole("button", { name: "繁体中文", exact: true })).toHaveAttribute("aria-current", "true");

  await page.mouse.move(0, 0);
  const english = column.getByRole("button", { name: "英语", exact: true });
  const unfocusedColor = await english.evaluate((node) => getComputedStyle(node).color);
  // Tab 遍历真实焦点序列；不使用脚本 focus() 绕过键盘可达性。
  for (let index = 0; index < 30; index++) {
    await page.keyboard.press("Tab");
    if (await english.evaluate((node) => node === document.activeElement)) break;
  }
  await expect(english).toBeFocused();
  await expect(english).not.toHaveCSS("color", unfocusedColor);
  await page.keyboard.press("Enter");
  await expect(column.getByRole("button", { name: "英语", exact: true })).toHaveAttribute("aria-current", "true");
  await page.screenshot({ path: test.info().outputPath("netflix-pointer-selected.png") });
});

test("Netflix narrow second subtitle entry remains pointer reachable", async ({ page }) => {
  await page.goto("/native.html?site=netflix&language=zh_CN&size=narrow");
  await expect(page.locator("[data-bilayer-entry]")).toBeVisible();
  await page.locator("[data-bilayer-entry]").click({ timeout: 3000 });
  await expect(page.locator("[data-bilayer-back]")).toBeVisible();
  await page.locator("[data-bilayer-back]").click({ timeout: 3000 });
  await expect(page.locator("[data-bilayer-entry]")).toBeVisible();
});

test("Netflix mouse selection survives production geometry notifications between down and up", async ({ page }) => {
  await page.goto("/native.html?site=netflix&language=zh_CN");
  const column = page.locator(columnSelector);
  const player = page.locator(".watch-video");
  const first = page.locator('li[data-uia="subtitle-item-selected-ja"]');
  await expect(column).toBeVisible();
  await expect(first).toHaveText("日本語");
  await expect(player).toHaveAttribute("data-first-track", "ja-human");
  await column.locator('[data-bilayer-item="track:zh-hant"]').scrollIntoViewIfNeeded();
  const box = await page.evaluate(() => {
    const row = Array.from(document.querySelectorAll("[data-bilayer-item]"))
      .find((node) => node.getAttribute("data-bilayer-item") === "track:zh-hant");
    if (!row) throw new Error("Netflix native second track is not mounted");
    const { x, y, width, height } = row.getBoundingClientRect();
    return { x, y, width, height };
  });
  if (box.width <= 0 || box.height <= 0) throw new Error("Netflix native second track has no visible bounds");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // 100ms 的真实按压让生产 observer / 几何更新跨过多个绘制帧，而不是同帧瞬时 click。
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect.poll(async () => JSON.parse(await player.getAttribute("data-session-second") ?? "null")).toEqual({
    kind: "track", trackKey: "zh-hant"
  });
  await expect(column.getByRole("button", { name: "繁体中文", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(player).toHaveAttribute("data-second-track", "zh-hant");
  await expect(player).toHaveAttribute("data-second-source", "track");
  await expect(player).toHaveAttribute("data-first-track", "ja-human");
  await expect(first).toHaveText("日本語");
  await expect(page.locator(".nf-panel-body > .nf-column")).toHaveCount(3);
});

for (const { rows, narrow } of [
  { rows: 1, narrow: false }, { rows: 2, narrow: false },
  { rows: 4, narrow: false }, { rows: 1, narrow: true },
]) {
  test(`Netflix menu stays within the player with ${rows} native rows${narrow ? " in its submenu" : ""}`, async ({ page }) => {
    await page.goto(`/native.html?site=netflix&language=en${narrow ? "&size=narrow" : ""}`);
    await page.addStyleTag({ content: `
      .watch-video.watch-video { height: 320px; }
      .harness .nf-column:not([data-bilayer-native-column]) { min-height: 0; }
      .nf-column:not([data-bilayer-native-column]) .nf-item:nth-child(n+${rows + 1}) { display: none; }
      .harness [data-bilayer-native-column] .nf-item { min-height: 72px; }
    ` });
    const player = page.locator(".watch-video");
    const column = page.locator(columnSelector);
    if (narrow) await player.locator("[data-bilayer-entry]").click();
    const last = column.getByRole("button", { name: "More…", exact: true });
    const list = column.locator("ul");
    await expect.poll(() => list.evaluate((node) => {
      const overlay = node.closest(".nf-panel")!.getBoundingClientRect();
      const frame = node.closest(".watch-video")!.getBoundingClientRect();
      return overlay.top >= frame.top && overlay.bottom <= frame.bottom
        && node.clientHeight > 0 && node.scrollHeight > node.clientHeight;
    })).toBe(true);
    await list.hover();
    await page.mouse.wheel(0, 1600);
    await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect(last).toBeInViewport({ ratio: 1 });
    if (narrow) {
      for (let index = 0; index < 30; index++) {
        await page.keyboard.press("Tab");
        if (await last.evaluate((node) => node === document.activeElement)) break;
      }
      await expect(last).toBeFocused();
      await page.keyboard.press("Enter");
    } else {
      await last.click();
    }
    await expect(column).not.toBeVisible();
  });
}

test("Netflix host repositioning leaves the menu height stable", async ({ page }) => {
  await page.goto("/native.html?site=netflix&language=en");
  await page.addStyleTag({ content: `
    .harness [data-bilayer-native-column] .nf-item { min-height: 72px; }
  ` });
  const panel = page.locator(".nf-panel");
  const list = panel.locator(`${columnSelector} ul`);
  await expect.poll(() => list.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
  const before = await panel.boundingBox();
  if (!before) throw new Error("Netflix menu has no visible bounds");

  // Netflix can move its popover when it measures the injected list. The control bar stays put.
  const moved = await panel.evaluate(async (node) => {
    node.style.bottom = "auto";
    node.style.top = "90px";
    for (let frame = 0; frame < 4; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    const { y, height } = node.getBoundingClientRect();
    return { y, height };
  });
  expect(moved.y).not.toBe(before.y);
  expect(moved.height).toBe(before.height);
});

test("Netflix restores its native columns when a retained narrow menu reopens", async ({ page }) => {
  await page.goto("/native.html?site=netflix&language=en&size=narrow");
  const panel = page.locator(".nf-panel");
  const entry = panel.locator("[data-bilayer-entry]");
  const back = panel.locator("[data-bilayer-back]");
  const subtitles = panel.getByRole("heading", { name: "Subtitles", exact: true });
  await entry.click();
  await expect(back).toBeFocused();
  await expect(subtitles).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  // Netflix can retain a closed panel instead of replacing its DOM when it reopens.
  await panel.evaluate(async (node) => {
    for (let frame = 0; frame < 2; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    node.style.removeProperty("display");
  });
  await expect(subtitles).toBeVisible({ timeout: 2000 });
  await expect(panel.getByRole("heading", { name: "Audio", exact: true })).toBeVisible();
  await expect(entry).toBeVisible();
  await expect(back).toBeHidden();
});
