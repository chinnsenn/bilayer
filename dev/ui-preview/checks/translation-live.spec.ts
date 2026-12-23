import { expect, test } from "@playwright/test";

const route = "/translation-live.html?language=en";
const frameName = 'iframe[title="Translation live card"]';

for (const viewport of [{ width: 1160, height: 850 }, { width: 375, height: 640 }]) {
  test(`live dialog keeps its bounds as requests and cues change at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(`${route}&state=streaming&motion=reduce`);
    const frame = page.frameLocator(frameName);
    await frame.getByRole("button", { name: "Expand live view" }).click();
    const dialog = frame.getByRole("dialog");
    await expect(dialog.getByRole("progressbar")).toHaveCount(2);
    const bounds = () => dialog.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom };
    });
    const initial = await bounds();
    await page.getByRole("button", { name: "Next cue" }).click();
    await expect(dialog.locator(".lyric-card.is-hero .lyric-zh")).toHaveText("街对面亮起了一盏灯。");
    expect(await bounds()).toEqual(initial);

    const state = page.getByLabel("State", { exact: true });
    for (const [scene, content] of [
      ["waiting", '.req-card-shell[data-stage="waiting_first"]'],
      ["repairing", '.req-card-shell[data-stage="repairing"]'],
      ["cached", '.lyric-card.is-hero[data-tone="emerald"]'],
      ["idle", '.stream-empty'],
    ]) {
      await state.selectOption(scene);
      await expect(dialog.locator(content)).toBeVisible();
      expect(await bounds(), scene).toEqual(initial);
    }
  });
}

for (const viewport of [
  { width: 1160, height: 650 }, { width: 375, height: 640 },
  { width: 375, height: 850 }, { width: 500, height: 295 },
]) {
  test(`only translated subtitles scroll at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const short = viewport.height < 400;
    await page.goto(short ? "/surface-frame.html?surface=translation-live&language=en&width=720&theme=dark&motion=reduce&state=streaming" : `${route}&theme=dark&motion=reduce`);
    const surface = short ? page : page.frameLocator(frameName);
    await surface.getByRole("button", { name: "Expand live view" }).click();
    const dialog = surface.getByRole("dialog");
    const subtitles = dialog.getByRole("region", { name: "Live subtitle stream" });
    const requests = dialog.getByRole("region", { name: "Requests in progress" });
    const buffer = requests.locator(".buffer-vault-card");
    const pause = dialog.getByRole("button", { name: "Pause view", exact: true });
    if (!short) {
      await page.getByRole("button", { name: "Next cue" }).click();
      await page.getByRole("button", { name: "Simulate cache reuse" }).click();
    }
    await expect(subtitles.locator(".lyric-zh")).toHaveCount(short ? 2 : 4);
    await expect(subtitles.locator(".lyric-card").last()).toHaveCSS("filter", "none");
    await expect(surface.locator(".translation-live-overlay")).toHaveCSS("backdrop-filter", "none");
    await expect(requests.getByRole("progressbar")).toHaveCount(2);
    await expect(buffer).toBeInViewport({ ratio: 0.99 });
    const fixedBoxes = await Promise.all([requests.boundingBox(), buffer.boundingBox(), pause.boundingBox()]);
    await requests.getByRole("progressbar").last().hover();
    await page.mouse.wheel(0, 300);
    await subtitles.focus();
    await page.keyboard.press("End");
    await expect.poll(() => subtitles.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(subtitles.locator(".lyric-zh").last()).toBeInViewport();
    await expect.poll(() => Promise.all([requests.boundingBox(), buffer.boundingBox(), pause.boundingBox()])).toEqual(fixedBoxes);
    for (const area of [requests, dialog.locator(".bl2-dialog-body"), dialog]) {
      expect(await area.evaluate((element) => element.scrollTop)).toBe(0);
    }
  });
}

test("live dialog keeps footer controls reachable in a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 295 });
  await page.goto("/surface-frame.html?surface=translation-live&language=en&width=720&motion=reduce&state=streaming");
  await page.getByRole("button", { name: "Expand live view" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("height", "255px");
  await dialog.getByRole("button", { name: "Pause view", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Resume live view", exact: true })).toBeInViewport();
});

test("translation live reuses cue and request nodes through stream updates and freezes only the modal", async ({ page }) => {
  await page.setViewportSize({ width: 1160, height: 850 });
  await page.goto(route);
  const frame = page.frameLocator(frameName);
  const expand = frame.getByRole("button", { name: "Expand live view" });
  await expand.click();
  const dialog = frame.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("width", "980px");
  const activeRequests = dialog.locator('.req-card-shell[data-stage="streaming"]');
  await expect(activeRequests).toHaveCount(2);
  const request = activeRequests.first();
  const elapsed = request.locator(".req-elapsed");
  const initialElapsed = await elapsed.textContent();
  expect(initialElapsed).toMatch(/\d+\.\d+s/);
  await expect(elapsed).not.toHaveText(initialElapsed ?? "");
  const focus = dialog.locator(".lyric-card.is-hero");
  const strip = frame.locator(".card-live-cue-shell");
  await expect(focus.locator(".liquid-wait")).toBeVisible();
  const heroNode = await focus.elementHandle();
  const requestNode = await request.elementHandle();
  const stripNode = await strip.locator(".card-live-cue").elementHandle();

  await page.getByRole("button", { name: "Next cue" }).click();
  await expect(focus.locator(".lyric-zh")).toHaveText("街对面亮起了一盏灯。");
  await expect(request.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
  expect(await focus.evaluate((node, previous) => node === previous, heroNode)).toBe(true);
  expect(await request.evaluate((node, previous) => node === previous, requestNode)).toBe(true);
  expect(await strip.locator(".card-live-cue").evaluate((node, previous) => node === previous, stripNode)).toBe(true);
  await expect(strip).toHaveAttribute("data-tone", "coral");

  await dialog.getByRole("button", { name: /pause/i }).click();
  const pausedElapsed = await elapsed.textContent();
  await page.getByRole("button", { name: "Simulate cache reuse" }).click();
  await expect(strip.locator(".card-cue-zh")).toHaveText("有那么一会儿，谁也没有说话。");
  await expect(focus.locator(".lyric-zh")).toHaveText("街对面亮起了一盏灯。");
  await expect(elapsed).toHaveText(pausedElapsed ?? "");
  await dialog.getByRole("button", { name: /resume/i }).click();
  await expect(elapsed).not.toHaveText(pausedElapsed ?? "");
  await expect(focus.locator(".lyric-zh")).toHaveText("有那么一会儿，谁也没有说话。");
  expect(await dialog.locator(".lyric-card.depth-1").evaluate((node, previous) => node === previous, heroNode)).toBe(true);

  await page.getByRole("button", { name: "Simulate repair" }).click();
  await expect(dialog.locator('.req-card-shell[data-stage="repairing"]')).toHaveCount(1);
  await expect(strip).toHaveAttribute("data-tone", "amber");
  await dialog.getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(expand).toBeFocused();
});

test("translation live exposes all five scenes and responsive theme, width and motion controls", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 850 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${route}&state=waiting`);
  const frame = page.frameLocator(frameName);
  const expand = frame.getByRole("button", { name: "Expand live view" });
  await expand.click();
  const dialog = frame.getByRole("dialog");
  await expect(dialog.locator('.req-card-shell[data-stage="waiting_first"]')).toHaveCount(1);
  await expect(dialog).toHaveCSS("width", "728px");
  const state = page.getByLabel("State", { exact: true });
  await state.selectOption("repairing");
  await expect(dialog.locator('.req-card-shell[data-stage="repairing"]')).toHaveCount(1);
  await state.selectOption("cached");
  await expect(dialog.locator(".req-card.is-empty")).toBeVisible();
  await expect(dialog.locator(".lyric-card.is-hero .lyric-zh")).toHaveText("街对面亮起了一盏灯。");
  await state.selectOption("idle");
  await expect(dialog.locator(".stream-empty")).toBeVisible();
  await state.selectOption("streaming");
  await expect(dialog.locator('.req-card-shell[data-stage="streaming"]')).toHaveCount(2);

  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await expect(frame.locator("[data-bl2-root]")).toHaveAttribute("data-bl2-theme", "dark");
  await page.getByLabel("Motion", { exact: true }).selectOption("reduce");
  const shell = frame.locator(".card-live-cue-shell");
  await expect(shell).toHaveCSS("animation-name", "none");
  await expect(shell.locator(".liquid-wait")).toBeVisible();
  await expand.click();
  await expect(dialog).toBeVisible();
  await page.getByLabel("Width", { exact: true }).selectOption("405");
  await expect(frame.locator(".pb-live-zone")).toBeVisible();
  await expect(expand).toHaveCount(0);
  await expect(frame.locator(".translation-live-modal")).toHaveCount(0);
  const drawer = frame.locator("main.live-frame-drawer");
  expect(await drawer.evaluate((node) => [node.clientWidth, node.scrollWidth])).toEqual([405, 405]);
  await page.getByLabel("Width", { exact: true }).selectOption("720");
  await expand.click();
  await expect(dialog).toBeVisible();
});
