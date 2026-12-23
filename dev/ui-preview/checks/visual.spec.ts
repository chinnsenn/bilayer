// 与设计原型的像素比对仍需人工验收。
import { test, expect } from "@playwright/test";
import type { Provider } from "../../../extension/src/settingsTypes";

for (const motion of ["no-preference", "reduce"] as const) {
  test(`visual page focus hover press disabled motion ${motion}`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/?frame=1");
    const controls = page.getByTestId("controls");
    const button = controls.locator('[data-bl2-part="button"][data-variant="primary"]').first();
    const face = button.locator(".bl2-button-face");
    await button.hover();
    const normal = await button.boundingBox();
    if (!normal) throw new Error("Button geometry required");
    await page.mouse.down();
    await expect(face).toHaveCSS("translate", motion === "reduce" ? "none" : "0px 1px");
    if (motion === "no-preference") await expect(face).toHaveCSS("box-shadow", /inset/);
    expect(await button.boundingBox()).toEqual(normal);
    await page.mouse.up();
    await expect(face).toHaveCSS("translate", "none");
    await page.keyboard.press("Tab");
    for (const selector of ['[data-bl2-part="button"]', '[data-bl2-part="input"]', '[data-bl2-part="textarea"]', '[role="switch"]', '[role="checkbox"]', '[role="combobox"]', '[role="radio"]', '[role="slider"]']) {
      const control = controls.locator(selector).first();
      await control.focus();
      if (selector === '[role="switch"]') {
        await expect(control).toHaveCSS("outline-style", "none");
        const track = control.locator(".bl2-switch-track");
        await expect(track).toHaveCSS("outline-width", "2px");
        await expect(track).toHaveCSS("outline-style", "solid");
      } else {
        await expect(control).toHaveCSS("outline-width", "2px");
        await expect(control).toHaveCSS("outline-style", "solid");
      }
    }
    const path = info.outputPath(`focus-${motion}.png`);
    await controls.screenshot({ path });
    await info.attach(`focus-${motion}`, { path, contentType: "image/png" });
    await expect(page.locator(".bl2-subtitle-shimmer")).toHaveCSS("animation-name", motion === "reduce" ? "none" : /bl2/);
    await page.goto("/?frame=1&state=disabled");
    const disabled = page.getByTestId("controls").locator('[data-bl2-part="button"][data-variant="primary"]').first();
    await disabled.hover();
    await page.mouse.down();
    await expect(disabled.locator(".bl2-button-face")).toHaveCSS("translate", "none");
    await page.mouse.up();
    await expect(page.getByTestId("controls").getByTestId("button-count")).toHaveText("0");
  });
}

test("reduced motion preserves readable dialogs and removes press scale and checkbox spring", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?frame=1&language=en");
  const controls = page.getByTestId("controls");
  for (const variant of ["text", "danger"]) {
    const action = controls.locator(`[data-variant="${variant}"]`).first();
    await action.hover();
    await page.mouse.down();
    await expect(action.locator(".bl2-button-face")).toHaveCSS("scale", /^(none|1(?: 1){0,2})$/);
    await page.mouse.up();
  }
  const checkbox = controls.getByRole("checkbox").first();
  const hasSpring = await checkbox.evaluate(async (button) => {
    (button as HTMLElement).click();
    await Promise.resolve();
    return button.getAnimations({ subtree: true }).some((animation) =>
      (animation.effect as KeyframeEffect | null)?.getKeyframes().some((frame) =>
        "scale" in frame || "translate" in frame || "transform" in frame));
  });
  expect(hasSpring).toBe(false);
  await expect(checkbox).toBeChecked();

  const trigger = page.getByTestId("surface-examples").first().getByTestId("dialog-trigger");
  await trigger.click();
  const spatialMotion = await page.getByRole("dialog").evaluate((dialog) =>
    dialog.getAnimations().some((animation) =>
      (animation.effect as KeyframeEffect | null)?.getKeyframes().some((frame) =>
        "scale" in frame || "translate" in frame || "transform" in frame)));
  expect(spatialMotion).toBe(false);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await expect(dialog).toHaveCSS("opacity", "1");
  await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`settings toast copy and actions align at 375, 390 and 1440 px in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [375, 390, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      const settings = `/surface-frame.html?surface=settings&language=en&theme=${theme}`;
      for (const kind of ["save", "guide"] as const) {
        await page.goto(kind === "guide" ? `${settings}&settings-guide=1` : settings);
        const trigger = kind === "save"
          ? page.getByRole("switch", { name: "Bilayer subtitles", exact: true })
          : page.locator(".guide-layer").getByRole("button", { name: "Skip", exact: true });
        await expect(trigger).toBeEnabled();
        // Fail the preview transport so the production component renders its retry action.
        await page.evaluate((kind) => {
          if (kind === "save") {
            chrome.storage.local.set = () => { throw new Error("Fixture storage unavailable"); };
          } else {
            chrome.runtime.sendMessage = new Proxy(chrome.runtime.sendMessage, {
              apply(target, receiver, args) {
                if (args[0]?.type === "BILAYER_MARK_GUIDANCE") throw new Error("Fixture guidance unavailable");
                return Reflect.apply(target, receiver, args);
              },
            });
          }
        }, kind);
        await trigger.click();
        const toast = page.locator(`.${kind}-toast`);
        const action = toast.getByRole("button", { name: "Retry", exact: true });
        await expect(action).toBeVisible();
        await page.evaluate(async () => { await document.fonts.ready; });
        const delta = await toast.evaluate((element) => {
          const text = element.querySelector(".settings-toast-message")!.getBoundingClientRect();
          const button = element.querySelector(".settings-toast-action")!.getBoundingClientRect();
          return Math.abs(text.y + text.height / 2 - button.y - button.height / 2);
        });
        expect(delta, `${theme} ${width}px ${kind} toast`).toBeLessThanOrEqual(1);
      }
    }
  });
}

test("settings ModelPricing comparison link uses its exact URL and no referrer", async ({ page }) => {
  await page.goto("/surface-frame.html?surface=settings&language=en&tab=ai");
  const link = page.locator(".billing-note a.billing-link");
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "https://modelpricing.ai/compare");
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
});

test("popup fills its native popover frame and diagnostics rows drop native button borders", async ({ page }) => {
  await page.goto("/surface-frame.html?surface=popup&language=zh_CN&theme=light");
  const popup = page.locator("main.popup");
  await expect(popup).toBeVisible();
  await expect(popup).toHaveCSS("margin-top", "0px");
  await expect(popup).toHaveCSS("border-top-width", "0px");
  await expect(popup).toHaveCSS("border-top-left-radius", "0px");

  await page.goto("/surface-frame.html?surface=settings&language=zh_CN&theme=dark&tab=data");
  const idleNotice = page.locator('.data-card .bl2-notice[data-state="idle"]');
  if (await idleNotice.count()) {
    await expect(idleNotice).toHaveCSS("border-top-width", "0px");
  }
  const problemRow = page.locator(".problem-row").first();
  await expect(problemRow).toBeVisible();
  await expect(problemRow).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(problemRow).toHaveCSS("border-top-left-radius", "9px");
  await problemRow.hover();
  await expect(problemRow).toHaveCSS("border-top-color", "rgba(186, 212, 240, 0.2)");
});

for (const [surface, width, height] of [["settings", 1440, 900], ["settings", 405, 950], ["drawer", 405, 950]] as const) {
  test(`settings tabs keep the shell stable in ${surface} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/surface-frame.html?surface=${surface}&drawer=${surface === "drawer" ? 1 : 0}&tab=subtitles&language=en&theme=dark`);
    const geometry = () => page.locator(".shell").evaluate((shell) => {
      const { x: navX, y: navY, width: navWidth } = shell.querySelector(".sidebar")!.getBoundingClientRect();
      const { x: columnX, y: columnY, width: columnWidth } = shell.querySelector(".column")!.getBoundingClientRect();
      const { backgroundColor, fontFamily } = getComputedStyle(shell);
      const { fontSize: headingSize } = getComputedStyle(shell.querySelector(".group-title")!);
      return { navX, navY, navWidth, columnX, columnY, columnWidth, backgroundColor, fontFamily, headingSize };
    });
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Subtitles", exact: true })).toBeVisible();
    const baseline = await geometry();
    for (const tab of ["Appearance", "AI translation", "Translation status", "About", "Subtitles"]) {
      await page.getByRole("navigation").getByRole("button", { name: tab, exact: true }).click();
      await expect(main.getByRole("heading", { name: tab, exact: true })).toBeVisible();
      await expect.poll(geometry, { message: tab }).toEqual(baseline);
    }
  });
}

test("translation status opens verified diagnostic detail in settings and drawer", async ({ page }) => {
  await page.setViewportSize({ width: 1020, height: 900 });
  await page.goto("/surface-frame.html?surface=settings&tab=data&language=zh_CN&theme=dark&playback=error");
  const shell = page.locator(".shell");
  await expect(shell.locator(".pb-card")).toBeVisible();
  const issue = page.locator(".problem-row").filter({ hasText: "API 密钥无效" });
  await issue.focus();
  await issue.press("Enter");
  await expect(page.locator("#diagnostic-detail-title")).toBeFocused();
  await expect(page.getByRole("button", { name: "展开报文" })).toHaveCount(0);
  await page.getByRole("button", { name: /返回翻译状态/u }).click();
  await expect(issue).toBeFocused();
  await page.getByRole("button", { name: /打开高级诊断/u }).click();
  await expect(page.getByRole("heading", { name: "高级诊断", exact: true })).toBeFocused();
  await expect(page.locator(".record-row")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "导出原始文件", exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 405, height: 850 });
  await page.goto("/surface-frame.html?surface=drawer&drawer=1&tab=data&language=zh_CN&theme=light&playback=error");
  await expect(shell.locator(".pb-card")).toBeVisible();
  await expect(page.locator(".record-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "导出报告", exact: true })).toHaveCount(0);
});

test("disabled primary buttons retain sculpted relief in both themes", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    await page.goto(`/?frame=1&theme=${theme}&state=disabled`);
    const controls = page.getByTestId("controls");
    const primary = controls.locator('[data-bl2-part="button"][data-variant="primary"]').first();
    const primaryFace = primary.locator(".bl2-button-face");
    await expect(primary).toBeDisabled();
    await expect(primary).toHaveAttribute("data-variant", "primary");
    await expect(primaryFace).toHaveCSS("background-image", /linear-gradient/);
    await expect(primaryFace).toHaveCSS("box-shadow", /inset/);
    const secondaryFace = controls.locator('[data-variant="secondary"]').first().locator(".bl2-button-face");
    const textFace = controls.locator('[data-variant="text"]').first().locator(".bl2-button-face");
    const iconFace = controls.locator('[data-variant="icon"]').first().locator(".bl2-button-face");
    await expect(secondaryFace).toHaveCSS("background-image", /linear-gradient/);
    await expect(secondaryFace).toHaveCSS("box-shadow", /inset/);
    await expect(textFace).toHaveCSS("background-image", "none");
    await expect(textFace).toHaveCSS("box-shadow", "none");
    await expect(iconFace).toHaveCSS("background-image", /linear-gradient/);
    await expect(iconFace).toHaveCSS("box-shadow", /inset/);
  }
});

for (const language of ["en", "zh_CN"]) for (const theme of ["light", "dark"]) {
  test(`visual dialog boundaries and enlarged surfaces ${language} ${theme}`, async ({ page }, info) => {
    for (const width of [320, 390, 519, 520, 680, 1280]) {
      await page.setViewportSize({ width, height: 480 });
      await page.goto(`/?frame=1&language=${language}&theme=${theme}&state=long`);
      const examples = page.getByTestId("surface-examples").first();
      await examples.getByTestId("dialog-trigger").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      if (!box) throw new Error("Dialog geometry required");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(480);
      const close = dialog.getByRole("button", { name: language === "en" ? "Close dialog" : "关闭对话框", exact: true });
      await close.click();
      await expect(dialog).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 680, height: 900 });
    await page.addStyleTag({ content: 'body { zoom: 2; } [data-testid="surface-examples"] { font-size: 20px; }' });
    const examples = page.getByTestId("surface-examples").first();
    await examples.getByTestId("dialog-trigger").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: language === "en" ? "Cancel" : "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(examples.getByTestId("dialog-trigger")).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const path = info.outputPath("enlarged-surfaces.png");
    await examples.screenshot({ path });
    await info.attach("enlarged-surfaces", { path, contentType: "image/png" });
  });
}

test("visual surface and video action targets never overlap at narrow widths", async ({ page }) => {
  for (const width of [320, 390, 680, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?frame=1&state=long");
    const groups = [page.getByTestId("surface-examples").first(), ...await page.locator("[data-scene]").all()];
    for (const group of groups) {
      const minimum = await group.getAttribute("data-scene") ? 24 : 44;
      const targets = await group.locator('button, input, select, textarea, a[href]').evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { label: node.getAttribute("aria-label") || node.textContent, x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
      }).filter((box) => box.width > 0 && box.height > 0));
      for (const target of targets) {
        expect(target.width, JSON.stringify(target)).toBeGreaterThanOrEqual(minimum - .01);
        expect(target.height, JSON.stringify(target)).toBeGreaterThanOrEqual(minimum - .01);
      }
      for (const [index, left] of targets.entries()) for (const right of targets.slice(index + 1)) {
        expect(Math.min(left.right, right.right) - Math.max(left.x, right.x) > 1 && Math.min(left.bottom, right.bottom) - Math.max(left.y, right.y) > 1, JSON.stringify([left, right])).toBe(false);
      }
    }
  }
});

test("service cards keep long identities readable at the 520px boundary", async ({ page }) => {
  const name = "Example Long Provider Name for Layout Wrapping";
  const endpoint = "https://fixture.invalid/very/long/custom/endpoint/path/that/should/wrap/without/overlapping/actions";
  await page.setViewportSize({ width: 519, height: 900 });
  await page.goto("/surface-frame.html?surface=settings&language=zh_CN&theme=light");
  await page.getByTitle("AI 翻译", { exact: true }).click();
  await page.evaluate(({ name, endpoint }) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    chrome.storage.local.get<{ providers: Provider[] }>(["providers"], ({ providers }) => {
      const longProvider: Provider = { ...providers[0], id: "fixture-long", templateId: "custom", name, endpoint };
      chrome.storage.local.set({ providers: [...providers, longProvider] }, resolve);
    });
    return promise;
  }, { name, endpoint });
  const card = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(card.locator(".service-endpoint")).toContainText(endpoint);
  await expect(card.locator(".service-endpoint")).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });

  for (const width of [519, 520, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    const identity = await card.locator(".service-identity").boundingBox();
    const actions = await card.locator(".service-actions").boundingBox();
    const bounds = await card.boundingBox();
    if (!identity || !actions || !bounds) throw new Error("Service card geometry required");
    if (width === 1100) {
      expect(actions.x).toBeGreaterThan(identity.x + identity.width);
      expect(actions.y).toBeLessThan(identity.y + identity.height);
    } else {
      expect(actions.y).toBeGreaterThan(identity.y + identity.height);
      expect(actions.x).toBeCloseTo(identity.x);
      expect(bounds.x + bounds.width - identity.x - identity.width).toBeCloseTo(identity.x - bounds.x);
    }
  }
});

test("first settings guide highlights its controls, returns focus, and respects entry routes", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 850 });
  await page.goto("/surface-frame.html?surface=settings&language=en&settings-guide=1");
  const coach = page.locator(".guide-layer .bl2-coach");
  const next = coach.getByRole("button", { name: "Next", exact: true });
  const finish = coach.getByRole("button", { name: "Finish", exact: true });
  await expect(next).toBeFocused();
  for (const target of ["my-language", "ai-link", "second-subtitle"]) {
    const row = page.locator(`[data-guide="${target}"]`);
    await expect(row).toBeVisible();
    await expect.poll(async () => {
      const bounds = await row.boundingBox();
      const ring = await page.locator(".guide-layer .bl2-coach-ring").boundingBox();
      return !!bounds && !!ring && bounds.width > 12 && Math.abs(ring.x + 4 - bounds.x) < 2
        && Math.abs(ring.y + 4 - bounds.y) < 2;
    }).toBe(true);
    if (target !== "second-subtitle") await page.keyboard.press("Enter");
  }
  await expect(finish).toBeFocused();
  await expect(coach.getByRole("button", { name: "Skip", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(coach).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "My language", exact: true })).toBeFocused();

  await page.goto("/surface-frame.html?surface=settings&language=en&tab=ai&settings-guide=1");
  await expect(page.getByRole("heading", { name: "AI translation", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/tab=ai/);
  await expect(coach).toHaveCount(0);

  await page.setViewportSize({ width: 405, height: 850 });
  await page.goto("/surface-frame.html?surface=drawer&drawer=1&language=en&settings-guide=1");
  await expect(page.getByRole("heading", { name: "Subtitles", exact: true })).toBeVisible();
  await expect(coach).toHaveCount(0);
});

test("context subtitles follow the pointer and save once per completed change", async ({ page }) => {
  await page.goto("/surface-frame.html?surface=settings&language=en&theme=light");
  const aiTab = page.getByTitle("AI translation", { exact: true });
  const schedule = page.getByRole("button", { name: /Context & waiting/i });
  await aiTab.click();
  await schedule.click();

  const slider = page.getByRole("slider", { name: "Context subtitles" });
  const track = page.locator('[data-bl2-part="slider"]');
  await slider.scrollIntoViewIfNeeded();
  await expect(slider).toHaveAttribute("aria-valuenow", "2");
  const box = await track.boundingBox();
  if (!box) throw new Error("Context slider geometry unavailable");
  const x = (fraction: number) => box.x + box.width * fraction;
  const y = box.y + box.height / 2;
  const writes = await page.evaluateHandle(() => {
    const counts: number[] = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      const count = changes.aiContextCount?.newValue;
      if (area === "local" && typeof count === "number") counts.push(count);
    });
    return counts;
  });

  await page.mouse.move(x(0.5), y);
  await page.mouse.down();
  await page.mouse.move(x(0.95), y, { steps: 5 });
  await expect(slider).toHaveAttribute("aria-valuenow", "4");
  await expect(track.locator("..").locator("output")).toHaveText("4");
  expect(await writes.jsonValue()).toEqual([]);
  await page.mouse.up();
  await expect.poll(() => writes.jsonValue()).toEqual([4]);

  await page.mouse.move(x(0.99), y);
  await page.mouse.down();
  await page.mouse.move(x(0.5), y);
  await expect(slider).toHaveAttribute("aria-valuenow", "2");
  await page.mouse.move(x(0.95), y);
  await page.mouse.up();
  expect(await writes.jsonValue()).toEqual([4]);
  await page.evaluate(() => chrome.storage.local.set({ aiContextCount: 3 }));
  await expect(slider).toHaveAttribute("aria-valuenow", "3");

  await page.mouse.click(x(0.05), y);
  await expect.poll(() => writes.jsonValue()).toEqual([4, 3, 0]);
  await slider.press("ArrowRight");
  await expect.poll(() => writes.jsonValue()).toEqual([4, 3, 0, 1]);

  await page.getByTitle("Subtitles", { exact: true }).click();
  await aiTab.click();
  await schedule.click();
  await expect(slider).toHaveAttribute("aria-valuenow", "1");
});

test("model search supports pointer text selection and returns focus on Escape", async ({ page }) => {
  await page.goto("/surface-frame.html?surface=settings&language=en&theme=light");
  await page.getByTitle("AI translation", { exact: true }).click();
  await page.getByRole("button", { name: /add (?:translation )?service/i }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Custom", exact: true }).click();
  const model = dialog.getByLabel("Model", { exact: true });
  await dialog.getByLabel("API key", { exact: true }).fill("fixture-key");
  await dialog.getByLabel("Endpoint", { exact: true }).fill("https://provider.example/v1");
  await model.fill("existing-model");
  await expect(dialog.getByRole("button", { name: "Browse models" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Get models" }).click();

  const search = dialog.getByRole("combobox", { name: "Filter models" });
  await search.fill("deepseek");
  await search.dblclick({ position: { x: 32, y: 18 } });
  expect(await search.evaluate((input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!)).toBe(8);
  await expect(model).toHaveValue("existing-model");
  await search.press("Escape");
  await expect(search).toBeHidden();
  await expect(model).toBeFocused();

  const browse = dialog.getByRole("button", { name: "Browse models" });
  await browse.click();
  await dialog.getByRole("option", { name: "deepseek-chat", exact: true }).click();
  await expect(model).toHaveValue("deepseek-chat");
});

for (const size of ["wide", "narrow"] as const) for (const tracks of ["short", "long"] as const) {
  test(`YouTube subtitles use the production ${size} layout with ${tracks} tracks`, async ({ page }) => {
    await page.setViewportSize({ width: size === "wide" ? 1200 : 560, height: 760 });
    await page.goto(`/native.html?site=youtube&language=en&phase=5&gear=1&size=${size}&tracks=${tracks}`);
    await page.getByRole("menuitem", { name: "Subtitles ›" }).click();
    const panel = page.locator(".ytp-settings-menu > .ytp-panel");
    const nativeList = panel.locator(":scope > .ytp-panel-menu");
    const track = nativeList.getByRole("menuitemradio", { name: "日本語", exact: true });
    const column = panel.locator(":scope > aside[data-bilayer-youtube-column]");
    await expect(nativeList.locator('[role="menuitemradio"]')).toHaveCount(tracks === "short" ? 2 : 11);
    await expect(track).toHaveAttribute("aria-checked", "true");
    if (size === "wide") {
      await expect(column).toBeVisible();
      await expect(panel).toHaveAttribute("data-bilayer-yt-split", "true");
      const boxes = await panel.evaluate((element) => {
        const native = element.querySelector(":scope > .ytp-panel-menu")!.getBoundingClientRect();
        const second = element.querySelector(":scope > aside[data-bilayer-youtube-column]")!.getBoundingClientRect();
        const host = element.closest(".ytp-settings-menu")!.getBoundingClientRect();
        return { nativeRight: native.right, secondLeft: second.left, secondRight: second.right, hostRight: host.right };
      });
      expect(boxes.nativeRight).toBeLessThanOrEqual(boxes.secondLeft + 1);
      expect(boxes.secondRight).toBeLessThanOrEqual(boxes.hostRight + 1);
      const off = column.getByRole("menuitemradio", { name: "Off", exact: true });
      await off.click();
      await expect(off).toHaveAttribute("aria-checked", "true");
      await expect(track).toBeVisible();
      await expect(track).toHaveAttribute("aria-checked", "true");
      await panel.locator(":scope > .ytp-panel-header").getByRole("button", { name: "Back", exact: true }).click();
      await expect(column).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Subtitles ›" })).toBeVisible();
    } else {
      const entry = nativeList.getByRole("menuitem", { name: /Bilayer second subtitle/ });
      await expect(entry).toBeVisible();
      await expect(column).toHaveCount(0);
      await entry.click();
      const submenu = panel.getByRole("menu", { name: "Bilayer second subtitle" });
      await expect(submenu).toBeVisible();
      await expect(nativeList).toBeHidden();
      await submenu.getByRole("button", { name: "Back", exact: true }).click();
      await expect(submenu).toHaveCount(0);
      await expect(track).toBeVisible();
    }
  });
}

// YouTube draws these backgrounds in some host variants. The synthetic host
// also exercises the variant that leaves the icon slots empty.
const hostIcons = `
  .ytp-panel-back-button {
    background-image: linear-gradient(45deg, transparent 45%, black 45% 55%, transparent 55%);
  }
  .ytp-menuitem[aria-checked="true"] > .ytp-menuitem-label {
    background-image: linear-gradient(135deg, transparent 45%, black 45% 55%, transparent 55%);
  }`;

for (const { name, extraCSS } of [
  { name: "narrow host with native icons", extraCSS: hostIcons },
  { name: "narrow host without native icons", extraCSS: "" },
]) {
  test(`YouTube submenu keeps one mark per control in a ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 560, height: 700 });
    await page.goto("/native.html?site=youtube&language=en&phase=5&gear=1&size=narrow&tracks=short");
    await page.addStyleTag({ content: `
      .ytp-panel-header { display: flex; align-items: center; white-space: nowrap; }
      .ytp-panel-header .ytp-panel-back-button { width: 32px; height: 32px; padding: 0; }
      .ytp-settings-menu { max-height: 220px; overflow-y: auto; }
      ${extraCSS}
    ` });
    await page.getByRole("menuitem", { name: "Subtitles ›" }).click();

    const entry = page.getByRole("menuitem", { name: /Bilayer second subtitle/ });
    await entry.click();
    const submenu = page.getByRole("menu", { name: "Bilayer second subtitle" });
    const back = submenu.getByRole("button", { name: "Back" });
    await expect(back).toBeFocused();
    const header = await back.evaluate((button) => {
      const title = button.nextElementSibling!;
      const range = document.createRange();
      range.selectNodeContents(button);
      const hasBackground = getComputedStyle(button).backgroundImage !== "none";
      const arrow = getComputedStyle(button, "::before");
      const hasIcon = arrow.content !== "none" && arrow.display !== "none";
      return {
        buttonEnd: Math.max(button.getBoundingClientRect().right, range.getBoundingClientRect().right),
        titleStart: title.getBoundingClientRect().left,
        arrows: Number(hasBackground) + Number(hasIcon),
      };
    });
    expect.soft(header.buttonEnd).toBeLessThanOrEqual(header.titleStart);
    expect.soft(header.arrows).toBe(1);

    const choice = submenu.getByRole("menuitemradio", { name: "Off" });
    await page.keyboard.press("Tab");
    await expect(choice).toBeFocused();
    await expect(choice).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Enter");
    await expect(choice).toHaveAttribute("aria-checked", "true");
    await expect(choice).toBeFocused();
    const marks = await choice.evaluate((row) => {
      const icon = row.querySelector(".ytp-menuitem-icon")!;
      const label = row.querySelector(".ytp-menuitem-label")!;
      const checkmark = getComputedStyle(icon, "::before");
      const hasIcon = checkmark.content !== "none" && checkmark.display !== "none";
      return Number(hasIcon) + Number(getComputedStyle(label).backgroundImage !== "none");
    });
    expect.soft(marks).toBe(1);
    await page.keyboard.press("Escape");
    await expect(submenu).toHaveCount(0);
    await expect(entry).toBeFocused();

    await page.keyboard.press("Enter");
    const more = submenu.getByRole("menuitem", { name: /More/ });
    const rows = await submenu.getByRole("menuitemradio").count();
    for (let index = 0; index <= rows; index++) await page.keyboard.press("Tab");
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(submenu).toHaveCount(0);
  });
}
