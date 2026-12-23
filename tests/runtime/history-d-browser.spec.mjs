import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect as browserExpect } from "@playwright/test";
import { createServer } from "vite";
import { projectRoot } from "./helpers/packageFixture.mjs";

const nativeMenu = "/native.html?language=en";
const shortNetflixMenu = ".watch-video { height: 320px !important; } [data-bilayer-native-column] .nf-item { min-height: 72px; }";
const frames = (locator) => locator.evaluate(async () => {
  for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
});
const repositionNetflix = async (panel, top) => {
  await panel.evaluate((node, top) => {
    node.style.bottom = top === null ? "" : "auto";
    node.style.top = top === null ? "" : `${top}px`;
  }, top);
  await frames(panel);
};

test.describe("Chromium layout properties", () => {
  let server;
  let base;
  let cacheDir;
  test.beforeAll(async () => {
    cacheDir = mkdtempSync(join(tmpdir(), "bilayer-history-d-vite-"));
    server = await createServer({ configFile: join(projectRoot, "dev/ui-preview/vite.config.ts"),
      logLevel: "silent", cacheDir, server: { host: "127.0.0.1", port: 0 } });
    await server.listen();
    base = server.resolvedUrls.local[0];
  });
  test.afterAll(async () => {
    await server?.close();
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  });

  async function open(page, pathname, viewport) {
    await page.setViewportSize(viewport);
    await page.goto(new URL(pathname, base).href);
  }

  test("D109 4ea3565 f17ea24 4669feb compact playback menu owns keyboard focus and isolates player shortcuts", async ({ page }) => {
    // Retain a read-only reference to the real closed root without changing its mode or focus behavior.
    await page.addInitScript(() => {
      const attachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) {
        const shadow = attachShadow.call(this, options);
        if (this.hasAttribute("data-bilayer-player-quick-menu-portal")) window.historyMenuShadow = shadow;
        return shadow;
      };
    });
    await open(page, `${nativeMenu}&site=bilibili&native=0&size=narrow`, { width: 1200, height: 760 });
    const trigger = page.locator("[data-bilayer-player-settings-button]");
    const portal = page.locator("[data-bilayer-player-quick-menu-portal]");
    const menuFocus = () => page.evaluate(() => {
      const shadow = window.historyMenuShadow;
      if (!shadow) return { index: -1, count: 0 };
      const values = [...shadow.querySelectorAll('.stage :is(button, select, input, textarea, a[href])')]
        .filter((node) => node.tabIndex >= 0 && !node.matches(":disabled") && node.getBoundingClientRect().width > 0);
      return { index: values.indexOf(shadow.activeElement), count: values.length };
    });
    await page.evaluate(() => {
      window.playerKeys = [];
      const player = document.querySelector(".bpx-player-container");
      player.tabIndex = 0;
      player.addEventListener("keydown", (event) => window.playerKeys.push(event.key));
    });
    await page.locator(".bpx-player-container").focus();
    await trigger.click();
    await browserExpect(portal).toHaveCSS("visibility", "visible");
    await browserExpect(trigger).toBeFocused();
    assert.equal((await menuFocus()).index, -1);
    await trigger.click();
    await browserExpect(portal).toHaveCount(0);
    await browserExpect(trigger).toBeFocused();

    await page.keyboard.press("Enter");
    await browserExpect.poll(async () => (await menuFocus()).index).toBe(0);
    const { count } = await menuFocus();
    assert.ok(count >= 2);
    await page.keyboard.press("Shift+Tab");
    await browserExpect.poll(async () => (await menuFocus()).index).toBe(count - 1);
    await page.keyboard.press("Tab");
    await browserExpect.poll(async () => (await menuFocus()).index).toBe(0);
    await page.keyboard.press("Escape");
    await browserExpect(portal).toHaveCount(0);
    await browserExpect(trigger).toBeFocused();
    assert.deepEqual(await page.evaluate(() => window.playerKeys), []);
  });

  test("D109 compact pointer-open Escape never bubbles to the player", async ({ page }) => {
    await open(page, `${nativeMenu}&site=bilibili&native=0`, { width: 1200, height: 760 });
    const trigger = page.locator("[data-bilayer-player-settings-button]");
    const portal = page.locator("[data-bilayer-player-quick-menu-portal]");
    await trigger.evaluate((control) => {
      window.playerEscapes = [];
      control.closest(".bpx-player-container").addEventListener("keydown", (event) => {
        if (event.key === "Escape") window.playerEscapes.push({ defaultPrevented: event.defaultPrevented });
      });
    });
    await trigger.click();
    await browserExpect(portal).toHaveCSS("visibility", "visible");
    await browserExpect(trigger).toBeFocused();
    await page.keyboard.press("Escape");
    await browserExpect(portal).toHaveCount(0);
    await browserExpect(trigger).toBeFocused();
    assert.deepEqual(await page.evaluate(() => window.playerEscapes), []);
  });

  test("D119 00fe0ac 6b38b9a 986dd79 e91b38f f17ea24 f1c4818 YouTube keeps a pressed native menu row across actual layout refresh", async ({ page }) => {
    await open(page, `${nativeMenu}&site=youtube&phase=5&gear=1&size=narrow&tracks=long`, { width: 1200, height: 760 });
    await page.addStyleTag({ content: `
      .ytp-panel { max-height: 220px; overflow-y: auto; }
      [data-bilayer-youtube-submenu] [data-bilayer-youtube-items] { max-height: 90px; overflow-y: auto; }
    ` });
    await page.getByRole("menuitem", { name: "Subtitles ›" }).click();
    const player = page.locator("#movie_player");
    const panel = page.locator(".ytp-settings-menu > .ytp-panel");
    const entry = panel.locator("[data-bilayer-youtube-entry]");
    await browserExpect(entry).toHaveCount(1);
    await browserExpect.poll(() => entry.evaluate((row) => {
      const viewport = row.closest(".ytp-panel").getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return box.top >= viewport.top && box.bottom <= viewport.bottom + 1;
    })).toBe(true);
    const originalWidth = await panel.evaluate((node) => node.style.width);
    await entry.focus();
    await page.keyboard.press("Enter");
    const submenu = panel.getByRole("menu", { name: "Bilayer second subtitle" });
    await browserExpect(submenu.getByRole("button", { name: "Back" })).toBeFocused();
    const choice = submenu.locator('[data-bilayer-item="track:pt-human"]');
    await choice.scrollIntoViewIfNeeded();
    await choice.hover();
    const pressed = await choice.elementHandle();
    const scrollOffsets = (row) => {
      const scroll = [];
      for (let node = row.parentElement; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight) scroll.push(node.scrollTop);
        if (node.matches(".ytp-panel")) break;
      }
      return scroll;
    };
    const beforeRefresh = await choice.evaluate(scrollOffsets);
    assert.ok(beforeRefresh.some((offset) => offset > 0));
    await page.mouse.down();
    await player.evaluate((node) => { node.style.height = "532px"; });
    await frames(player);
    assert.equal(await choice.evaluate((row, before) => row === before, pressed), true);
    assert.deepEqual(await choice.evaluate(scrollOffsets), beforeRefresh);
    await browserExpect(choice).toBeFocused();
    await page.mouse.up();
    await browserExpect(choice).toHaveAttribute("aria-checked", "true");
    await browserExpect(choice.locator(".ytp-menuitem-icon")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await browserExpect(entry).toBeFocused();
    const column = panel.locator("[data-bilayer-youtube-column]");
    for (const width of [1060, 360, 1060, 360]) {
      await player.evaluate((node, width) => { node.style.width = `${width}px`; }, width);
      if (width === 360) {
        await browserExpect(entry).toHaveCount(1);
        await browserExpect(column).toHaveCount(0);
        assert.equal(await panel.evaluate((node) => node.style.width), originalWidth);
      } else {
        await browserExpect(column).toBeVisible();
        await browserExpect(entry).toHaveCount(0);
      }
    }
  });

  test("D122 a049bdaf defb3a97 Netflix host repositioning preserves dimensions and a real wheel reaches the final item", async ({ page }) => {
    await open(page, `${nativeMenu}&site=netflix`, { width: 1200, height: 760 });
    await page.addStyleTag({ content: shortNetflixMenu });
    const player = page.locator(".watch-video");
    const panel = page.locator(".nf-panel");
    const column = panel.locator("[data-bilayer-native-column]");
    const list = column.locator("ul");
    const entry = panel.locator("[data-bilayer-entry]");
    const subtitles = panel.getByRole("heading", { name: "Subtitles", exact: true });
    await browserExpect.poll(() => list.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
    const maxHeight = await panel.evaluate((node) => node.style.maxHeight);
    const position = (node) => ({ y: node.getBoundingClientRect().top, height: node.getBoundingClientRect().height });
    const before = await panel.evaluate(position);
    const originalScroll = await player.evaluate((node) => node.scrollTop);
    const columnSizes = () => panel.locator(".nf-panel-body > .nf-column:not([data-bilayer-native-column])")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
    const originalWidths = await columnSizes();
    const originalNativeColumns = await panel.locator(".nf-panel-body > .nf-column:not([data-bilayer-native-column])").elementHandles();
    assert.equal(originalNativeColumns.length, 2);
    for (const top of [20, 90, 40, 100]) {
      await repositionNetflix(panel, top);
      const moved = await panel.evaluate(position);
      assert.notEqual(moved.y, before.y);
      assert.equal(moved.height, before.height);
      assert.equal(await panel.evaluate((node) => node.style.maxHeight), maxHeight);
    }
    for (const width of [365, 1100]) {
      await player.evaluate((node, width) => { node.style.width = `${width}px`; }, width);
      if (width === 365) {
        await entry.click();
        await browserExpect(subtitles).toBeHidden();
        await panel.locator("[data-bilayer-back]").click();
        await browserExpect(entry).toBeFocused();
        await browserExpect(subtitles).toBeVisible();
      } else {
        await browserExpect(entry).toBeHidden();
        await browserExpect(subtitles).toBeVisible();
      }
    }
    await repositionNetflix(panel, null);
    for (const column of originalNativeColumns) assert.equal(await column.evaluate((node) => node.isConnected && !node.hidden), true);
    assert.deepEqual(await columnSizes(), originalWidths);
    // Focusing a control inside the short host can scroll the player itself. Its control bar is the height input.
    const controlsOffset = () => player.evaluate((node) =>
      node.querySelector(".nf-controls").getBoundingClientRect().top - node.getBoundingClientRect().top);
    await browserExpect.poll(async () => Number.parseFloat(await panel.evaluate((node) => node.style.maxHeight)))
      .toBe(await controlsOffset() - 24);
    await player.evaluate((node, scroll) => { node.scrollTop = scroll; }, originalScroll);
    await browserExpect.poll(() => panel.evaluate((node) => node.style.maxHeight)).toBe(maxHeight);
    await browserExpect.poll(async () => (await panel.evaluate(position)).height).toBe(before.height);
    await list.hover();
    await page.mouse.wheel(0, 1500);
    const last = column.getByRole("button", { name: "More…", exact: true });
    await browserExpect.poll(() => last.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);
    await last.click();
    await browserExpect(column).toBeHidden();
  });

  test("D121 821998e long service identities wrap without clipping controls or mutating text", async ({ page }) => {
    await open(page, "/surface-frame.html?surface=settings&language=en&tab=ai", { width: 519, height: 900 });
    const providers = [
      { name: `Provider ${"UnbrokenIdentity".repeat(12)}`, model: "model-" + "0123456789".repeat(18) },
      { name: `Provider ${"非常に長い名前".repeat(18)}`, model: "model-" + "測定😀".repeat(50) },
    ].map((data, i) => ({ ...data, id: `history-${i}`, templateId: "custom",
      endpoint: `https://fixture.invalid/${String(i).repeat(96)}` }));
    await browserExpect(page.getByRole("heading", { name: "AI translation", exact: true })).toBeVisible();
    await page.evaluate((added) => new Promise((resolve) => chrome.storage.local.get(["providers"], ({ providers }) => {
      chrome.storage.local.set({ providers: [...providers, ...added.map((provider) => ({ ...providers[0], ...provider }))] }, resolve);
    })), providers);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [520, 389, 519, 350, 520]) {
      await page.setViewportSize({ width, height: 900 });
      for (const { name, model, id } of providers) {
        const row = page.locator(".service-row").filter({ has: page.getByRole("heading", { name, exact: true }) });
        await browserExpect(row).toBeVisible();
        await browserExpect(row.locator(".service-endpoint")).toContainText(model);
        for (const action of ["model", "edit"]) await browserExpect(row.locator(`[data-service-${action}="${id}"]`)).toBeVisible();
        const layout = await row.evaluate((node) => {
          const rect = (element) => element.getBoundingClientRect().toJSON();
          const identity = node.querySelector(".service-identity");
          const actions = node.querySelector(".service-actions");
          const endpoint = node.querySelector(".service-endpoint");
          const lines = document.createRange();
          lines.selectNodeContents(endpoint);
          const lineCount = new Set(Array.from(lines.getClientRects(), ({ top }) => top)).size;
          return { card: rect(node), identity: rect(identity), actions: rect(actions), lineCount,
            buttons: Array.from(actions.querySelectorAll("button"), rect),
            overflow: Math.max(node.scrollWidth - node.clientWidth, endpoint.scrollWidth - endpoint.clientWidth) };
        });
        assert.ok(layout.lineCount > 1, `${id}/${width} failed to wrap`);
        assert.ok(layout.overflow <= 1, `${id}/${width} overflows ${layout.overflow}px`);
        assert.ok(layout.actions.top >= layout.identity.bottom, `${id}/${width} overlaps service identity`);
        for (const button of layout.buttons) {
          assert.ok(button.left >= layout.card.left && button.right <= layout.card.right && button.width > 0, `${id}/${width}`);
        }
      }
    }
  });

  test("D124 74f8a51 2d42818 first-use guide respects direct routes and restores actual keyboard focus", async ({ page }) => {
    await open(page, "/surface-frame.html?surface=settings&language=en&settings-guide=1", { width: 1000, height: 780 });
    const coach = page.locator(".guide-layer .bl2-coach");
    await browserExpect(coach.getByRole("button", { name: "Next", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await browserExpect(coach).toHaveCount(0);
    await browserExpect(page.getByRole("combobox", { name: "My language", exact: true })).toBeFocused();
    for (const route of ["surface=settings&tab=subtitles", "surface=settings&tab=ai", "surface=drawer&drawer=1", "surface=settings&tab=unknown"]) {
      await page.goto(new URL(`/surface-frame.html?${route}&language=en&settings-guide=1`, base).href);
      await browserExpect(page.getByRole("heading", { name: route.includes("tab=ai") ? "AI translation" : "Subtitles", exact: true })).toBeVisible();
      await browserExpect(coach).toHaveCount(0);
      assert.ok(page.url().includes(route));
    }
  });

  test("D126 4669feb 4b4ab5d c3ede5c shared controls preserve selection and focus through Escape and keyboard boundaries", async ({ page }) => {
    await open(page, "/?frame=1&language=en&theme=dark", { width: 520, height: 760 });
    const select = page.getByTestId("controls").getByRole("combobox", { name: "My language" });
    const options = page.getByRole("listbox");
    const examples = page.getByTestId("surface-examples").first();
    const tabs = examples.getByRole("tab");
    const tooltipTrigger = examples.getByTestId("tooltip-trigger");
    await page.evaluate(() => {
      window.escapedToPage = 0;
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !event.defaultPrevented) window.escapedToPage++;
      });
    });
    for (const [character, expected] of [["c", "Chinese (Simplified)"], ["e", "English"]]) {
      await select.focus();
      await page.keyboard.press("Space");
      await browserExpect(options).toBeVisible();
      await page.keyboard.press(character);
      await page.keyboard.press("Enter");
      await browserExpect(select).toContainText(expected);
      await page.keyboard.press("Enter");
      await browserExpect(options).toBeVisible();
      await page.keyboard.press("Escape");
      await browserExpect(options).toBeHidden();
      await browserExpect(select).toBeFocused();
      await browserExpect(select).toContainText(expected);
    }
    for (const width of [520, 360, 640]) {
      await page.setViewportSize({ width, height: 760 });
      await tabs.first().focus();
      for (const [key, index] of [["End", 1], ["ArrowRight", 0], ["ArrowLeft", 1], ["Home", 0]]) {
        await page.keyboard.press(key);
        await browserExpect(tabs.nth(index)).toBeFocused();
        await browserExpect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
      }
      await browserExpect(tabs.nth(2)).toBeDisabled();
      await tooltipTrigger.focus();
      await browserExpect(page.getByRole("tooltip")).toBeVisible();
      await page.keyboard.press("Escape");
      await browserExpect(page.getByRole("tooltip")).toBeHidden();
      await browserExpect(tooltipTrigger).toBeFocused();
    }
    assert.equal(await page.evaluate(() => window.escapedToPage), 0);

    const segment = page.getByTestId("controls").locator('[data-bl2-part="segmented"]');
    for (const [scale, option] of [[1.4, 0], [0.8, 1], [1.1, 0], [1, 1]]) {
      await segment.evaluate((element, scale) => { element.style.zoom = String(scale); }, scale);
      const radios = segment.getByRole("radio");
      await radios.nth(option).click();
      await browserExpect(radios.nth(option)).toBeChecked();
      await browserExpect.poll(() => segment.evaluate((node) => {
        const face = node.querySelector('[data-state="checked"] .bl2-segment-face').getBoundingClientRect();
        const thumb = node.querySelector(".bl2-segment-thumb").getBoundingClientRect();
        return Math.max(Math.abs(face.left - thumb.left), Math.abs(face.top - thumb.top),
          Math.abs(face.width - thumb.width), Math.abs(face.height - thumb.height));
      })).toBeLessThan(2);
    }
  });

  test("D126 4669feb 4b4ab5d c3ede5c mounted segmented indicator remeasures changed copy and zoom without reselecting", async ({ page }) => {
    const fixture = join(projectRoot, "tests/runtime/history-d-controls-fixture.mjs");
    await page.route("**/history-d-controls.html", (route) => route.fulfill({ contentType: "text/html", body: `
      <!doctype html><html lang="en"><body><div id="history-d-controls"></div>
      <script type="module" src="/@fs${fixture}"></script></body></html>` }));
    await open(page, "/history-d-controls.html", { width: 640, height: 600 });
    const segment = page.locator('[data-bl2-part="segmented"]');
    const first = segment.getByRole("radio").first();
    let previousWidth;
    for (const [action, label] of [[null, "Auto"], ["Change selected label", "Automatic translation for this language"],
      ["Change control zoom", "Automatic translation for this language"], ["Change selected label", "Auto"],
      ["Change control zoom", "Auto"]]) {
      if (action) await page.getByRole("button", { name: action }).click();
      await browserExpect(first).toHaveAccessibleName(label);
      await browserExpect(first).toBeChecked();
      await browserExpect.poll(() => segment.evaluate((node) => {
        const face = node.querySelector('[data-state="checked"] .bl2-segment-face').getBoundingClientRect();
        const thumb = node.querySelector(".bl2-segment-thumb").getBoundingClientRect();
        return Math.max(Math.abs(face.left - thumb.left), Math.abs(face.top - thumb.top),
          Math.abs(face.width - thumb.width), Math.abs(face.height - thumb.height));
      })).toBeLessThan(2);
      const width = (await first.locator(".bl2-segment-face").boundingBox()).width;
      if (previousWidth !== undefined) assert.ok(Math.abs(width - previousWidth) > 5, action);
      previousWidth = width;
    }
  });

  test("D126 4669feb 4b4ab5d c3ede5c button links keep semantics and disabled or busy input cannot activate", async ({ page }) => {
    const controls = () => page.getByTestId("controls").first();
    await open(page, "/?frame=1&language=en", { width: 640, height: 1000 });
    const link = controls().getByRole("link", { name: "Open details" });
    await browserExpect(link).toHaveAttribute("href", "#soft-controls");
    await link.press("Enter");
    await browserExpect(controls().getByTestId("button-count")).toHaveText("1");
    const save = controls().getByRole("button", { name: "Save" });
    await save.click();
    const busy = controls().getByRole("button", { name: "Saving…" });
    await browserExpect(busy).toHaveAttribute("aria-busy", "true");
    await browserExpect(busy).toBeDisabled();
    await page.keyboard.press("Enter");
    await browserExpect(busy).toBeVisible();

    await open(page, "/?frame=1&language=en&state=disabled", { width: 640, height: 1000 });
    const disabled = controls().getByText("Open details", { exact: true });
    await browserExpect(disabled).toHaveAttribute("aria-disabled", "true");
    await disabled.click({ force: true });
    await disabled.press("Enter");
    await browserExpect(controls().getByTestId("button-count")).toHaveText("0");
    assert.equal(new URL(page.url()).hash, "");
  });

  test("D128 80c3aa7 f02150d cache actions distinguish storage failure, missing playback ack and success", async ({ page }) => {
    await open(page, "/surface-frame.html?surface=translation-live&language=en&width=720&motion=reduce&state=streaming",
      { width: 920, height: 700 });
    await page.evaluate(() => {
      const runtime = browser.runtime;
      const send = runtime.sendMessage.bind(runtime);
      const probe = { storageOk: true, ack: "same", calls: [] };
      window.cacheProbe = probe;
      runtime.sendMessage = (message, ...args) => {
        if (message.type === "BILAYER_CLEAR_TRANSLATION_CACHE") {
          probe.calls.push({ mediaId: message.mediaId, action: "storage-clear" });
          return Promise.resolve({ ok: probe.storageOk });
        }
        if (message.type === "BILAYER_SETTINGS_CACHE_ACTION") {
          probe.calls.push({ mediaId: message.mediaId, tabId: message.tabId, action: message.action });
          return Promise.resolve({ ok: true, result: { ok: probe.ack !== "missing", mediaId: probe.ack === "crossed" ? "netflix:999" : message.mediaId } });
        }
        return send(message, ...args);
      };
    });
    const clear = "Clear this video’s cache";
    const retranslate = "Retranslate this video";
    const scenarios = [
      [clear, false, "same", ["storage-clear"], "Could not clear this video’s cache. Try again."],
      [clear, true, "missing", ["storage-clear", "clear-current"], "This video’s saved cache was cleared, but its playback tab could not be refreshed."],
      [clear, true, "same", ["storage-clear", "clear-current"], "This video’s cache was cleared."],
      [retranslate, true, "crossed", ["retranslate"], "Could not start retranslation. Try again."],
      [retranslate, true, "same", ["retranslate"], "Retranslation requested for this video."],
    ];
    let selectedMedia;
    let retry = false;
    const dialog = page.getByRole("alertdialog");
    for (const [label, storageOk, ack, expected, notice] of scenarios) {
      await page.evaluate(([storageOk, ack]) => Object.assign(window.cacheProbe, { storageOk, ack, calls: [] }), [storageOk, ack]);
      if (!retry) await page.getByRole("button", { name: label, exact: true }).click();
      await browserExpect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: label, exact: true }).click();
      await browserExpect(page.getByText(notice, { exact: true })).toBeVisible();
      retry = !storageOk || ack === "crossed";
      if (retry) await browserExpect(dialog).toBeVisible();
      else await browserExpect(dialog).toBeHidden();
      const operations = await page.evaluate(() => window.cacheProbe.calls);
      assert.deepEqual(operations.map(({ action }) => action), expected);
      selectedMedia ??= operations[0].mediaId;
      assert.match(selectedMedia, /^youtube:/);
      assert.ok(operations.every(({ mediaId }) => mediaId === selectedMedia));
      assert.ok(operations.filter(({ action }) => action !== "storage-clear").every(({ tabId }) => tabId === 102));
    }
  });

  test("D131 7965cde contract addition: bottom controls stay clickable while the cue region scrolls", async ({ page }) => {
    await open(page, "/surface-frame.html?surface=translation-live&language=en&width=720&motion=reduce&state=streaming",
      { width: 510, height: 308 });
    const expand = page.getByRole("button", { name: "Expand live view" });
    const dialog = page.getByRole("dialog");
    for (const viewport of [{ width: 510, height: 308 }, { width: 475, height: 295 }, { width: 390, height: 420 }]) {
      await page.setViewportSize(viewport);
      await expand.click();
      const requests = dialog.getByRole("region", { name: "Requests in progress" });
      const stream = dialog.getByRole("region", { name: "Live subtitle stream" });
      const pause = dialog.getByRole("button", { name: "Pause view", exact: true });
      await browserExpect(pause).toBeInViewport({ ratio: 0.99 });
      const footer = await pause.boundingBox();
      const panel = await requests.boundingBox();
      await stream.focus();
      await page.keyboard.press("End");
      await browserExpect.poll(() => stream.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      assert.deepEqual(await pause.boundingBox(), footer);
      assert.deepEqual(await requests.boundingBox(), panel);
      assert.equal(await dialog.evaluate((node) => node.scrollTop), 0);
      await pause.click();
      const resume = dialog.getByRole("button", { name: "Resume live view", exact: true });
      await browserExpect(resume).toBeInViewport({ ratio: 0.99 });
      await resume.click();
      await page.keyboard.press("Escape");
      await browserExpect(dialog).toHaveCount(0);
    }
  });

  test("D141 0dd278b 2f65b04 6495e3f d2dec56 e56cc89 native CSS track geometry preserves fractional slider input after resize", async ({ page }) => {
    await open(page, "/surface-frame.html?surface=settings&language=en&tab=appearance", { width: 1000, height: 870 });
    await page.getByRole("button", { name: /Exact adjustment/ }).click();
    const chooser = page.locator('[data-bl2-part="slider"]').filter({ has: page.getByRole("slider", { name: /Maximum width/ }) });
    const slider = chooser.getByRole("slider");
    const min = Number(await slider.getAttribute("aria-valuemin"));
    const max = Number(await slider.getAttribute("aria-valuemax"));
    assert.ok(max > min);
    for (const width of [1000, 420, 355, 1000]) {
      await page.setViewportSize({ width, height: 870 });
      await chooser.scrollIntoViewIfNeeded();
      const geometry = await chooser.evaluate((node) => {
        const track = node.getBoundingClientRect();
        const wrapper = node.closest('[data-bl2-part="slider-wrap"]').getBoundingClientRect();
        const container = node.closest(".control-cluster").getBoundingClientRect();
        return { width: track.width, wrapper: wrapper.width, container: container.width, right: track.right };
      });
      assert.ok(geometry.width > 70 && geometry.width <= geometry.wrapper + 1 && geometry.wrapper <= geometry.container + 1);
      assert.ok(geometry.right <= width);
      for (const fraction of [0.25, 0.75, 0.5]) {
        await chooser.click({ position: { x: geometry.width * fraction, y: 5 } });
        const value = Number(await slider.getAttribute("aria-valuenow"));
        assert.ok(Math.abs(value - (min + (max - min) * fraction)) <= 2, `${width}px / ${fraction} -> ${value}`);
      }
    }
  });

  test("D131 7965cde contract addition: hidden playback stops polling and fences a late discovery reply", async ({ page }) => {
    await page.clock.install();
    await open(page, "/surface-frame.html?surface=translation-live&language=en&width=720&motion=reduce&state=streaming",
      { width: 650, height: 540 });
    await browserExpect(page.getByRole("button", { name: "Expand live view" })).toBeVisible();
    await page.evaluate(() => {
      const runtime = browser.runtime;
      const send = runtime.sendMessage.bind(runtime);
      const counts = { discovery: 0, state: 0 };
      let hidden = false;
      let release;
      let control = true;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      runtime.sendMessage = (message, ...args) => {
        if (message.type === "BILAYER_SETTINGS_GET_TAB_STATE") counts.state++;
        if (message.type === "BILAYER_SETTINGS_QUERY_ACTIVE_TABS") {
          counts.discovery++;
          if (control) {
            control = false;
            return new Promise((resolve) => { release = () => resolve(send(message, ...args)); });
          }
        }
        return send(message, ...args);
      };
      window.playbackProbe = { counts, release: () => release(), setHidden(value) {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      } };
      window.dispatchEvent(new Event("focus"));
    });
    const calls = () => page.evaluate(() => window.playbackProbe.counts);
    await browserExpect.poll(calls).toEqual({ discovery: 1, state: 0 });
    await page.evaluate(() => { window.playbackProbe.setHidden(true); window.playbackProbe.release(); });
    await page.clock.runFor(6000);
    assert.deepEqual(await calls(), { discovery: 1, state: 0 });
    await page.evaluate(() => window.playbackProbe.setHidden(false));
    await browserExpect.poll(async () => (await calls()).state).toBeGreaterThan(0);
    await page.evaluate(() => window.playbackProbe.setHidden(true));
    const resumed = await calls();
    await page.clock.runFor(6000);
    assert.deepEqual(await calls(), resumed);
  });

  test("D131 7965cde contract addition: advanced history and navigation stop a mounted playback poll", async ({ page }) => {
    await page.clock.install();
    await open(page, "/surface-frame.html?surface=settings&tab=data&language=en&playback=ai", { width: 1000, height: 850 });
    const playback = page.getByRole("heading", { name: "Current playback" });
    await browserExpect(page.getByRole("button", { name: "Expand live view" })).toBeVisible();
    await page.evaluate(() => {
      const runtime = browser.runtime;
      const send = runtime.sendMessage.bind(runtime);
      window.discoveryReads = 0;
      runtime.sendMessage = (message, ...args) => {
        if (message.type === "BILAYER_SETTINGS_QUERY_ACTIVE_TABS") window.discoveryReads++;
        return send(message, ...args);
      };
    });
    const reads = () => page.evaluate(() => window.discoveryReads);
    await page.clock.runFor(2500);
    assert.ok(await reads() > 0);
    await page.locator("[data-history-toggle]").click();
    await browserExpect(playback).toBeHidden();
    const afterHistory = await reads();
    await page.clock.runFor(6000);
    assert.equal(await reads(), afterHistory);
    await page.getByRole("navigation").getByRole("button", { name: "About", exact: true }).click();
    await browserExpect(page.getByRole("heading", { name: "About", exact: true })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(6000);
    assert.equal(await reads(), afterHistory);
  });
});
