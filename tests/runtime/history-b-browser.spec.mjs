// [INPUT]: Vite 预览、扩展界面和浏览器测试数据。
// [OUTPUT]: 验证设置、引导、原生权限与播放器交互。
// [POS]: B 组真实浏览器回归入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createServer } from "vite";

const browserTest = test.extend({
  inPage: async ({ browser }, use) => {
    await use(async (width, run) => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      try { await run(page); } finally { await page.close(); }
    });
  },
});
const moduleUrl = (relative) => `/@fs${fileURLToPath(new URL(relative, import.meta.url))}`;

async function localHost(page, markup) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/history-b-host") return route.fulfill({ contentType: "text/html", body: markup });
    return route.continue();
  });
  await page.goto(`${base}/history-b-host`);
}

async function observeClosedRoots(page) {
  await page.addInitScript(() => {
    const attachShadow = Element.prototype.attachShadow;
    window.historyRoots = new WeakMap();
    Element.prototype.attachShadow = function (options) {
      const root = attachShadow.call(this, options);
      window.historyRoots.set(this, root);
      return root;
    };
  });
}

let server, cacheDir, base;
browserTest.beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "bilayer-history-b-"));
  server = await createServer({
    configFile: fileURLToPath(new URL("../../dev/ui-preview/vite.config.ts", import.meta.url)),
    cacheDir,
    logLevel: "silent",
    server: { port: 0, hmr: false },
  });
  await server.listen();
  base = server.resolvedUrls.local[0].replace(/\/$/, "");
});
browserTest.afterAll(async () => {
  try {
    server?.httpServer?.closeAllConnections();
    await server?.close();
  } finally {
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
  }
});

browserTest("D043 0fb34afc fe05adf7 adade451 2b503933 07f56752 59d5bd05 d344bedd 296f11b0 bdb10f6c real compact panels retain subtitle controls and recovery bounds", async ({ inPage }) => {
  for (const size of ["narrow", "short"]) await inPage(980, async (page) => {
    await page.addInitScript(() => {
      const attach = Element.prototype.attachShadow;
      window.historyShadowRoots = new WeakMap();
      Element.prototype.attachShadow = function (options) {
        const root = attach.call(this, options);
        window.historyShadowRoots.set(this, root);
        return root;
      };
    });
    for (const state of ["default", "unread"]) {
      await page.goto(`${base}/player-menu.html?size=${size}&state=${state}&language=en`);
      const portal = page.locator("[data-geometry]");
      await portal.waitFor({ state: "attached" });
      const result = await portal.evaluate((host) => {
        const panel = window.historyShadowRoots.get(host).querySelector(".stage [role=dialog]");
        const panelBounds = panel.getBoundingClientRect();
        const withinPanel = (node) => {
          if (!node || node.disabled) return false;
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.left >= panelBounds.left - 1 && rect.right <= panelBounds.right + 1
            && rect.top >= panelBounds.top - 1 && rect.bottom <= panelBounds.bottom + 1;
        };
        return {
          geometry: JSON.parse(host.dataset.geometry),
          first: withinPanel(panel.querySelector('[data-guide="first"] select')),
          second: withinPanel(panel.querySelector('[data-guide="second"] select')),
          retry: withinPanel(panel.querySelector('[data-fid="notice-action"]')),
          settings: withinPanel(panel.querySelector('[data-fid="settings"]')),
        };
      });
      assert.ok(result.settings);
      assert.ok(result.geometry.bottomGap >= 7);
      assert.ok(result.geometry.top >= 15);
      assert.deepEqual([result.first, result.second, result.retry], state === "unread" ? [false, false, true] : [true, true, false]);
    }
  });
});

browserTest("D043 0fb34afc fe05adf7 adade451 2b503933 07f56752 59d5bd05 d344bedd 296f11b0 bdb10f6c long tracks and a rejected action keep compact retry reachable", async ({ inPage }) => {
  await inPage(960, async (page) => {
    await page.goto(`${base}/surface-frame.html?surface=settings&language=en`);
    await page.getByRole("heading", { name: "Subtitles", exact: true }).waitFor({ state: "visible" });
    const root = fileURLToPath(new URL("../..", import.meta.url));
    for (const box of [[350, 275], [520, 350]]) {
      const outcome = await page.evaluate(async ({ src, box }) => {
        const { createPlayerQuickMenu } = await import(src + "ui/src/player-menu/controller.ts");
        const { createDefaultSettings } = await import(src + "extension/src/settingsDefaults.ts");
        const { createPlaybackSession } = await import(src + "extension/src/content/playbackSession.ts");
        const { resolveSubtitles } = await import(src + "extension/src/subtitleSourcePolicy.ts");
        const { playerPresentation } = await import(src + "extension/src/content/playerPresentation.ts");
        const host = document.createElement("div");
        const anchor = document.createElement("button");
        host.style.cssText = `position:fixed;top:0;left:0;width:${box[0]}px;height:${box[1]}px;z-index:99999`;
        anchor.style.cssText = "position:absolute;right:20px;bottom:12px;width:32px;height:28px";
        host.append(anchor); document.body.append(host);
        const attach = host.ownerDocument.defaultView.Element.prototype.attachShadow;
        let root;
        host.ownerDocument.defaultView.Element.prototype.attachShadow = function (options) {
          const result = attach.call(this, options);
          if (this.id === "bilayer-player-quick-menu-portal") root = result;
          return result;
        };
        const settings = createDefaultSettings("en");
        const session = createPlaybackSession({ mediaId: "youtube:abcdefgh", contextKey: "youtube:abcdefgh" }, settings);
        const labels = ["long-title-".repeat(40), "非常に長い字幕🎬".repeat(24)];
        const tracks = labels.map((label, i) => ({ key: `track${i}`, language: i === 0 ? "tlh" : "yue", label, type: "human", origin: "human", format: "text" }));
        session.nativeSelection = { ...session.nativeSelection, state: "selected", trackKey: "track0" };
        const actions = [];
        const api = createPlayerQuickMenu({
          adapter: { geometry: { coordinateSpace: "player", getMountTarget: () => host, getFrame: () => ({ playerBounds: host.getBoundingClientRect() }), observe: () => () => {} },
            controls: { observe: () => () => {} } },
          getButton: () => anchor, getAnchor: () => anchor,
          getState: () => playerPresentation(settings, session, tracks, resolveSubtitles(settings, session, tracks, true), {
            siteId: "youtube", availability: "available", configured: true, nativeMenuStatus: "unavailable", loadErrors: {},
          }),
          onAction(action) { actions.push(action); if (actions.length === 1) return false; return true; },
          onOpenSettings() {},
        });
        const waitFor = async (predicate) => {
          for (let frame = 0; frame < 40 && !predicate(); frame++) await new Promise(requestAnimationFrame);
          if (!predicate()) throw Error("Panel condition did not settle");
        };
        try {
          api.open();
          const portal = () => host.querySelector("#bilayer-player-quick-menu-portal");
          await waitFor(() => portal()?.style.visibility === "visible");
          const select = () => root.querySelector('.stage [data-guide="first"] select');
          const control = select();
          const names = Array.from(control.options, (option) => option.text);
          const contained = () => {
            const rect = select().getBoundingClientRect();
            const bounds = host.getBoundingClientRect();
            return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right;
          };
          const firstContained = contained();
          control.value = "track1";
          control.dispatchEvent(new Event("change", { bubbles: true }));
          const retry = () => root.querySelector('.stage [data-fid="notice-action"]');
          await waitFor(retry);
          const visibleRetry = retry().getBoundingClientRect();
          retry().click();
          await waitFor(() => actions.length === 2 && !retry());
          return { names, labels, actions, firstContained, secondContained: contained(), retryWidth: visibleRetry.width };
        } finally { api.dispose(); host.remove(); host.ownerDocument.defaultView.Element.prototype.attachShadow = attach; }
      }, { src: `/@fs${root}`, box });
      assert.ok(outcome.labels.every((label) => outcome.names.some((name) => name.includes(label))));
      assert.deepEqual(outcome.actions, [{ type: "firstSubtitle", trackKey: "track1" }, { type: "firstSubtitle", trackKey: "track1" }]);
      assert.ok(outcome.firstContained && outcome.secondContained && outcome.retryWidth > 0);
    }
  });
});

browserTest("D048 bdb10f6c 4669feb3 confirm cancel, failed retry and focus return across responsive themes", async ({ inPage }) => {
  for (const theme of ["dark", "light"]) for (const width of [390, 900]) await inPage(width, async (page) => {
    await page.goto(`${base}/?frame=1&language=en&theme=${theme}`);
    const examples = page.getByTestId("surface-examples").first();
    const trigger = examples.getByTestId("confirm-trigger");
    const attempts = examples.getByTestId("confirm-attempts");
    const dialog = page.getByRole("alertdialog");
    await trigger.click();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    assert.equal(await attempts.textContent(), "0");
    await expect.poll(() => trigger.evaluate((node) => document.activeElement === node)).toBe(true);
    await trigger.click();
    const confirm = dialog.getByRole("button", { name: "Clear records", exact: true });
    await confirm.click();
    await expect.poll(() => attempts.textContent()).toBe("1");
    assert.match(await dialog.getByRole("alert").textContent(), /Records were kept/);
    assert.equal(await dialog.isVisible(), true);
    await confirm.click();
    await expect.poll(() => attempts.textContent()).toBe("2");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await expect.poll(() => trigger.evaluate((node) => document.activeElement === node)).toBe(true);
  });
});

browserTest("D048 bdb10f6c 4669feb3 import, service deletion and cache clearing wait for confirmation and retry failed effects", async ({ inPage }) => {
  for (const kind of ["import", "service", "cache"]) await inPage(900, async (page) => {
    const tab = kind === "import" ? "about" : "ai";
    await page.goto(`${base}/surface-frame.html?surface=settings&language=en&tab=${tab}`);
    await page.getByRole("heading", { name: kind === "import" ? "About" : "AI translation", exact: true }).waitFor({ state: "visible" });
    const attempts = await page.evaluateHandle((kind) => {
      const events = [];
      const runtime = browser.runtime;
      const send = runtime.sendMessage.bind(runtime);
      runtime.sendMessage = async (message) => {
        if ((kind === "import" && message.type === "BILAYER_MUTATE_PROVIDER" && message.operation.kind === "importSettings") ||
            (kind === "service" && message.type === "BILAYER_MUTATE_PROVIDER" && message.operation.kind === "remove") ||
            (kind === "cache" && message.type === "BILAYER_CLEAR_TRANSLATION_CACHE")) {
          events.push(message);
          if (events.length === 1) return { ok: false, errorCode: kind === "import" ? "storage_unavailable" : "unavailable" };
        }
        return send(message);
      };
      return events;
    }, kind);
    const trigger = kind === "import" ? page.locator("button").filter({ hasText: /^Import settings$/ })
      : kind === "service" ? page.locator(".service-row").first().getByRole("button", { name: "Delete", exact: true })
      : page.getByRole("button", { name: "Clear all cache", exact: true });
    const storageSnapshot = () => page.evaluate(() => browser.storage.local.get(["providers", "aiProviderId", "primaryFontSize"]));
    const cacheSnapshot = () => page.evaluate(() => browser.runtime.sendMessage({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS" }));
    const initial = await storageSnapshot();
    const imported = kind === "import" ? { primaryFontSize: 37, aiProviderId: initial.providers.find(({ id }) => id !== initial.aiProviderId)?.id } : null;
    const originalCache = kind === "cache" ? await cacheSnapshot() : null;
    if (kind === "import") {
      assert.equal(typeof imported.aiProviderId, "string");
      assert.notEqual(imported.aiProviderId, initial.aiProviderId);
      assert.notEqual(imported.primaryFontSize, initial.primaryFontSize);
      await trigger.focus();
      await page.locator('input[type="file"]').setInputFiles({ name: "bilayer-settings.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ format: "bilayer-settings", schemaVersion: 1, exportedAt: "2026-01-01T00:00:00.000Z", settings: imported })) });
    } else await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    assert.deepEqual(await attempts.jsonValue(), []);
    assert.deepEqual(await storageSnapshot(), initial);
    const button = dialog.getByRole("button", { name: kind === "import" ? "Import settings" : kind === "service" ? "Delete" : "Clear all", exact: true });
    await button.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    if (kind === "import") {
      assert.equal(await dialog.getByRole("alert").textContent(), "Could not save imported settings. This import did not change any settings.");
      assert.deepEqual(await attempts.jsonValue(), [{ type: "BILAYER_MUTATE_PROVIDER", operation: { kind: "importSettings", settings: imported } }]);
    }
    assert.deepEqual(await storageSnapshot(), initial);
    if (kind === "cache") assert.deepEqual(await cacheSnapshot(), originalCache);
    const retry = dialog.getByRole("button", { name: kind === "cache" ? "Clear all" : "Retry", exact: true });
    await retry.click();
    await expect(dialog).toBeHidden();
    const commands = await attempts.jsonValue();
    assert.equal(commands.length, 2);
    assert.deepEqual(commands[0], commands[1]);
    const current = await storageSnapshot();
    if (kind === "service") {
      assert.deepEqual(current.providers.map(({ id }) => id), initial.providers.filter(({ id }) => id !== commands[0].operation.id).map(({ id }) => id));
    } else {
      assert.deepEqual(current.providers, initial.providers);
      assert.equal(current.aiProviderId, kind === "import" ? imported.aiProviderId : initial.aiProviderId);
      if (kind === "import") assert.equal(current.primaryFontSize, imported.primaryFontSize);
      if (kind === "cache") assert.equal((await cacheSnapshot()).subtitleCount, 0);
    }
  });
});

async function editAppearance(page) {
  await page.goto(`${base}/surface-frame.html?surface=settings&language=en&theme=light`);
  const appearance = page.getByTitle("Appearance", { exact: true });
  await appearance.waitFor({ state: "visible" });
  await page.evaluate(() => chrome.storage.local.set({ primaryCenterY: 35, secondaryCenterY: 75 }));
  await appearance.click();
  await page.locator('[role="slider"][data-role="primary"]').waitFor({ state: "visible" });
}

browserTest("D048 bdb10f6c 4669feb3 role reset awaits confirmation, rolls back failures and fences busy duplicate clicks", async ({ inPage }) => {
  for (const role of ["primary", "secondary"]) await inPage(900, async (page) => {
    await editAppearance(page);
    const start = role === "primary" ? 35 : 75;
    const expected = role === "primary" ? 67 : 79;
    const key = `${role}CenterY`;
    const line = page.locator(`[role="slider"][data-role="${role}"]`);
    await line.focus();
    const trigger = page.getByRole("button", { name: /Reset appearance ·/ });
    const writes = await page.evaluateHandle((centerKey) => {
      const events = [];
      const storage = chrome.storage.local;
      const set = storage.set.bind(storage);
      storage.set = (patch, callback) => {
        if (!Object.hasOwn(patch, centerKey)) return set(patch, callback);
        return new Promise((resolve, reject) => {
          events.push({ patch, complete: (ok) => {
            if (ok) resolve(set(patch, callback));
            else reject(new Error("injected failure"));
          } });
        });
      };
      return events;
    }, key);
    await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ state: "visible" });
    const count = () => writes.evaluate((items) => items.length);
    assert.equal(await count(), 0);
    const confirm = dialog.getByRole("button", { name: "Reset this line", exact: true });
    await confirm.click();
    await expect.poll(count).toBe(1);
    const busyConfirm = dialog.locator('button[aria-busy="true"]');
    await expect.poll(() => busyConfirm.count()).toBe(1);
    assert.equal(await busyConfirm.isDisabled(), true);
    await busyConfirm.dispatchEvent("click");
    await page.keyboard.press("Escape");
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await count(), 1);
    await writes.evaluate(([pending]) => pending.complete(false));
    await dialog.getByRole("alert").waitFor({ state: "visible" });
    await expect.poll(async () => Number(await line.getAttribute("aria-valuenow"))).toBe(start);
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.poll(count).toBe(2);
    await writes.evaluate((items) => items[1].complete(true));
    await dialog.waitFor({ state: "hidden" });
    await expect.poll(() => trigger.evaluate((node) => document.activeElement === node)).toBe(true);
    const centers = await writes.evaluate((items) => items.map(({ patch }) => ({ primary: patch.primaryCenterY, secondary: patch.secondaryCenterY })));
    assert.deepEqual(centers, Array.from({ length: 2 }, () => role === "primary" ? { primary: expected, secondary: undefined } : { primary: undefined, secondary: expected }));
    await expect.poll(async () => Number(await line.getAttribute("aria-valuenow"))).toBe(expected);
  });
});

browserTest("D051 16fe0ad4 bf4b0835 3bd06b8c f02150d6 custom service fields are operable while disclosure remains user-controlled", async ({ inPage }) => {
  for (const width of [390, 980]) await inPage(width, async (page) => {
    await page.goto(`${base}/surface-frame.html?surface=settings&language=en&theme=light`);
    await page.getByTitle("AI translation", { exact: true }).click();
    await page.getByRole("button", { name: /add (?:translation )?service/i }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Custom", exact: true }).click();
    const endpoint = dialog.locator("#service-endpoint"), model = dialog.locator("#service-model");
    await endpoint.waitFor({ state: "visible" });
    await model.waitFor({ state: "visible" });
    assert.notEqual(await model.getAttribute("aria-invalid"), "true");
    const disclosure = dialog.getByRole("button", { name: /Service details|Details/i }).first();
    assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
    await disclosure.click();
    await expect.poll(() => disclosure.getAttribute("aria-expanded")).toBe("true");
    await disclosure.click();
    for (const invalid of ["not a url", "https://provider.invalid/path?q=1"]) {
      await endpoint.fill(invalid);
      assert.equal(await disclosure.getAttribute("aria-expanded"), "false");
      assert.equal(await model.isVisible(), true);
      await dialog.getByRole("button", { name: /Next|Continue/i }).last().click();
      await expect.poll(() => endpoint.evaluate((node) => document.activeElement === node)).toBe(true);
      assert.equal(await endpoint.getAttribute("aria-invalid"), "true");
    }
  });
});

browserTest("D055 e5c89c7d 128022fa 19662448 narrow sliders retain nonzero pointer travel and precise visual fill", async ({ inPage }) => {
  for (const width of [320, 390, 920]) await inPage(width, async (page) => {
    await page.goto(`${base}/?frame=1&theme=${width < 400 ? "light" : "dark"}`);
    const controls = page.getByTestId("controls").first();
    const thumb = controls.getByRole("slider", { name: "Subtitle opacity" });
    const slider = controls.locator('[data-bl2-part="slider"]');
    await thumb.scrollIntoViewIfNeeded();
    for (const key of ["Home", "ArrowRight", "End", "ArrowLeft"]) {
      await thumb.press(key);
      const expected = { Home: 0, ArrowRight: 0.1, End: 1, ArrowLeft: 0.9 }[key];
      assert.equal(Number(await thumb.getAttribute("aria-valuenow")), expected);
      const geometry = await slider.evaluate((node) => {
        const track = node.querySelector(".bl2-slider-track").getBoundingClientRect();
        const range = node.querySelector(".bl2-slider-range").getBoundingClientRect();
        const knob = node.querySelector('[role="slider"]').getBoundingClientRect();
        return { left: track.left, width: track.width, end: range.right, center: knob.left + knob.width / 2 };
      });
      assert.ok(geometry.width > 20, JSON.stringify({ width, geometry }));
      assert.ok(Math.abs(geometry.left + geometry.width * expected - geometry.center) <= 1.5, JSON.stringify({ width, key, geometry }));
      assert.ok(Math.abs(geometry.end - geometry.center) <= 1.5, JSON.stringify({ width, key, geometry }));
    }
    const area = await slider.boundingBox();
    await page.mouse.click(area.x + area.width * 0.3, area.y + area.height / 2);
    assert.ok(Math.abs(Number(await thumb.getAttribute("aria-valuenow")) - 0.3) <= 0.1);
  });
});

browserTest("D056 7b5fd43d 4d538b54 14942d1f live context slider previews without persisting every pointer move", async ({ inPage }) => {
  for (const width of [390, 980]) await inPage(width, async (page) => {
    await page.goto(`${base}/surface-frame.html?surface=settings&language=en&theme=light`);
    await page.getByTitle("AI translation", { exact: true }).click();
    await page.getByRole("button", { name: /Context & waiting/i }).click();
    const thumb = page.getByRole("slider", { name: "Context subtitles" });
    await thumb.scrollIntoViewIfNeeded();
    const track = page.locator('[data-bl2-part="slider"]').filter({ has: thumb });
    const area = await track.boundingBox();
    assert.ok(area && area.width > 0);
    const writes = await page.evaluateHandle(() => {
      const events = [];
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.aiContextCount) events.push(changes.aiContextCount.newValue);
      });
      return events;
    });
    const x = (fraction) => area.x + area.width * fraction;
    const y = area.y + area.height / 2;
    for (const [initial, final, moves, expected] of [[0.5, 0.98, 3, 4], [0.98, 0.03, 9, 0], [0.03, 0.76, 6, 3]]) {
      const prior = await writes.jsonValue();
      await page.mouse.move(x(initial), y);
      await page.mouse.down();
      await page.mouse.move(x(final), y, { steps: moves });
      assert.equal(Number(await thumb.getAttribute("aria-valuenow")), expected);
      assert.deepEqual(await writes.jsonValue(), prior);
      await page.mouse.up();
      await expect.poll(() => writes.jsonValue()).toEqual([...prior, expected]);
    }
  });
});

browserTest("D056 7b5fd43d 4d538b54 14942d1f old settings acknowledgement cannot clear the newest position draft", async ({ inPage }) => {
  for (const [role, baseY] of [["primary", 35], ["secondary", 75]]) await inPage(900, async (page) => {
    await editAppearance(page);
    const line = page.locator(`[role="slider"][data-role="${role}"]`);
    const key = `${role}CenterY`;
    const writes = await page.evaluateHandle((centerKey) => {
      const entries = [];
      const storage = chrome.storage.local;
      const set = storage.set.bind(storage);
      storage.set = (patch, callback) => {
        if (!Object.hasOwn(patch, centerKey)) return set(patch, callback);
        return new Promise((resolve) => {
          entries.push({ value: patch[centerKey], complete: () => resolve(set(patch, callback)) });
        });
      };
      return entries;
    }, key);
    await line.press("ArrowDown");
    const values = () => writes.evaluate((items) => items.map(({ value }) => value));
    await expect.poll(values).toEqual([baseY + 1]);
    await line.press("Shift+ArrowDown");
    const position = async () => Number(await line.getAttribute("aria-valuenow"));
    assert.equal(await position(), baseY + 6);
    assert.deepEqual(await values(), [baseY + 1]);
    await writes.evaluate(([pending]) => pending.complete());
    await expect.poll(values).toEqual([baseY + 1, baseY + 6]);
    assert.equal(await position(), baseY + 6);
    await writes.evaluate((items) => items[1].complete());
    await expect.poll(position).toBe(baseY + 6);
  });
});

browserTest("D064 0aa8fe21 2d428189 granting the missing built-in site leaves TED opt-in", async ({ inPage }) => {
  for (const width of [390, 940]) await inPage(width, async (page) => {
    const url = `${base}/surface-frame.html?surface=onboarding&language=en&access=`;
    await page.goto(`${url}partial`);
    const proceed = page.getByRole("button", { name: "Continue", exact: true });
    const ted = page.getByText("TED", { exact: true }).locator("..").getByRole("button", { name: "Allow TED", exact: true });
    await proceed.click();
    const allow = page.getByRole("button", { name: "Allow Bilibili", exact: true });
    const authorize = page.getByRole("button", { name: "Allow all sites", exact: true });
    await allow.waitFor({ state: "visible" });
    assert.equal(await authorize.isVisible(), true);
    const requests = await page.evaluateHandle(() => {
      const attempts = [];
      const api = chrome.permissions;
      const request = api.request.bind(api);
      api.request = (query, callback) => new Promise((resolve) => {
        attempts.push({ origins: query.origins, complete: () => resolve(request(query, callback)) });
      });
      return attempts;
    });
    await allow.click();
    await expect.poll(() => requests.evaluate((items) => items.length)).toBe(1);
    await expect.poll(() => allow.isDisabled()).toBe(true);
    await requests.evaluate(([pending]) => pending.complete());
    await expect(allow).toBeHidden();
    await expect(authorize).toBeVisible();
    await expect(ted).toBeVisible();
    const grants = await requests.evaluate((items) => items.map(({ origins }) => origins));
    assert.equal(grants.length, 1);
    assert.ok(grants[0].every((origin) => /bilibili\.com/.test(origin)));
    await page.goto(`${url}granted`);
    await page.getByRole("heading", { name: "My language", exact: true }).waitFor({ state: "visible" });
    await proceed.click();
    await expect(ted).toBeVisible();
    await expect(page.getByText("Authorized", { exact: true })).toHaveCount(3);
    assert.equal(await authorize.isVisible(), true);
  });
});

browserTest("D070 480f3d18 welcome keeps the screen and language selection after a failed skip write", async ({ inPage }) => {
  for (const width of [390, 940]) await inPage(width, async (page) => {
    await page.goto(`${base}/surface-frame.html?surface=onboarding&language=en&access=granted`);
    const language = page.getByRole("combobox", { name: "My language", exact: true });
    await language.click();
    const [code, label] = width < 500 ? ["ja", "Japanese"] : ["es", "Spanish"];
    await page.getByRole("option", { name: label, exact: true }).click();
    const operations = await page.evaluateHandle(() => {
      const events = [];
      const storage = chrome.storage.local;
      const set = storage.set.bind(storage);
      chrome.tabs.getCurrent = (callback) => callback({ id: 9 });
      chrome.tabs.update = (_id, _change, callback) => callback({ id: 9 });
      storage.set = (patch, callback) => {
        if (patch.onboardingCompleted) {
          events.push(patch);
          if (events.length === 1) throw new Error("fixture write failure");
        }
        return set(patch, callback);
      };
      return events;
    });
    const proceed = page.getByRole("button", { name: "Continue", exact: true });
    await proceed.click();
    const skip = page.locator(".welcome-actions-primary");
    await skip.click();
    await page.getByRole("alert").waitFor({ state: "visible" });
    assert.ok(await skip.isEnabled());
    await page.locator(".welcome-back").click();
    assert.match(await language.textContent(), new RegExp(label));
    await proceed.click();
    await skip.click();
    const expected = { myLanguage: code, onboardingCompleted: true };
    await expect.poll(() => operations.jsonValue()).toEqual([expected, expected]);
    assert.deepEqual(await page.evaluate(() => new Promise((resolve) => chrome.storage.local.get(["myLanguage", "onboardingCompleted"], resolve))), expected);
  });
});

async function appearanceCopy(language) {
  return JSON.parse(await readFile(new URL(`../../extension/locales/${language}.json`, import.meta.url), "utf8"));
}

browserTest("D060 22325877 23b8a7db 61c7a987 48db22e6 82246e22 real preview retains frame ratio and role styles across position and locale changes", async ({ inPage }) => {
  for (const [width, language] of [[430, "zh_CN"], [1060, "en"]]) await inPage(width, async (page) => {
    const words = await appearanceCopy(language);
    await page.goto(`${base}/surface-frame.html?surface=settings&language=${language}&tab=appearance`);
    const stage = page.locator(".stage-frame");
    const lines = stage.locator(".line-hit");
    await expect(lines).toHaveCount(2);
    const sample = (role) => stage.locator(`[data-role="${role}"] .line-box > span`);
    await expect(sample("primary")).toHaveText(words.appearanceSampleFirst);
    await expect(sample("secondary")).toHaveText(words.appearanceSampleSecond);
    const frame = await stage.boundingBox();
    assert.ok(Math.abs(frame.width * 9 / 16 - frame.height) <= 1, JSON.stringify(frame));
    for (const direction of [false, true]) {
      await page.evaluate((reversed) => chrome.storage.local.set({
        firstSubtitleOnTop: !reversed, primaryCenterY: reversed ? 76 : 25, secondaryCenterY: reversed ? 25 : 76,
        primaryFontSize: 22, secondaryFontSize: 34, primaryTextColor: "#abcdef", secondaryTextColor: "#fedcba",
      }), direction);
      const primary = stage.locator('[data-role="primary"]'), secondary = stage.locator('[data-role="secondary"]');
      await expect(primary).toHaveAttribute("aria-valuenow", direction ? "76" : "25");
      await expect(secondary).toHaveAttribute("aria-valuenow", direction ? "25" : "76");
      const [one, two] = await lines.evaluateAll((nodes) => nodes.map((node) => {
        const { fontSize, color } = getComputedStyle(node.querySelector(".line-box"));
        return { fontSize, color, top: node.getBoundingClientRect().top };
      }));
      assert.deepEqual([one.fontSize, two.fontSize], ["22px", "34px"]);
      assert.deepEqual([one.color, two.color], ["rgb(171, 205, 239)", "rgb(254, 220, 186)"]);
      assert.equal(one.top > two.top, direction);
    }
  });
});

browserTest("D071 8444be63 d5f52b5c 8ed61459 9c4a24a5 c3d0822a 48db22e6 actual preview consumes localized caption, help and long samples", async ({ inPage }) => {
  for (const language of ["en", "zh_CN"]) await inPage(880, async (page) => {
    const words = await appearanceCopy(language);
    await page.goto(`${base}/surface-frame.html?surface=settings&language=${language}&tab=appearance`);
    await expect(page.locator(".preview-hint")).toContainText(words.appearancePreviewCaption);
    const guide = page.locator(".preview-help");
    await guide.locator("summary").click();
    for (const key of ["appearanceStageHint", "appearancePreviewUnits", "appearancePreviewScaleNote",
      "appearancePreviewUnitsLabel", "appearancePreviewControlsLabel", "appearancePreviewOfflineLabel"]) {
      assert.ok(words[key], key);
      await expect(guide).toContainText(words[key]);
    }
    await expect(page.getByLabel(words.appearanceStageAria, { exact: true })).toBeVisible();
    await expect(page.getByTitle(words.appearanceLongTextHint, { exact: true })).toBeVisible();
    await page.getByRole("switch", { name: words.appearanceLongText }).click();
    for (const [role, key] of [["primary", "appearanceSampleLongFirst"], ["secondary", "appearanceSampleLongSecond"]]) {
      await expect(page.locator(`.stage-frame [data-role="${role}"] .line-box > span`)).toHaveText(words[key]);
    }
    await page.goto(`${base}/surface-frame.html?surface=settings&language=${language}&tab=ai`);
    const style = page.locator("#ai-style-guide");
    await page.getByRole("heading", { name: words.groupAiTitle, exact: true }).waitFor({ state: "visible" });
    await page.evaluate(() => browser.storage.local.set({ aiStyleGuide: "" }));
    await page.locator(".ai-prompt button[aria-expanded]").first().click();
    await expect(style).toHaveValue(language === "zh_CN" ? /专业的影视字幕翻译员/ : /professional film and TV subtitle translator/);
    assert.equal(/\p{Script=Han}/u.test(await style.inputValue()), language === "zh_CN");
    await page.evaluate(() => browser.storage.local.set({ aiStyleGuide: "Preserve 🎬 names" }));
    await expect(style).toHaveValue("Preserve 🎬 names");
    await page.goto(`${base}/surface-frame.html?surface=settings&tab=data&language=${language}&playback=error`);
    const issue = page.locator(".problem-row").first();
    await issue.press("Enter");
    await expect(page.locator("#diagnostic-detail-title")).toBeFocused();
    const detail = page.locator('article[aria-labelledby="diagnostic-detail-title"]');
    await expect(detail).toContainText(words.groupAiTitle);
    await expect(detail).not.toContainText(/\bdiagnostics[A-Z]\w+/);
  });
});

browserTest("D071 8444be63 d5f52b5c 8ed61459 9c4a24a5 c3d0822a 48db22e6 service test renders all latency tiers in English and Chinese", async ({ inPage }) => {
  for (const language of ["en", "zh_CN"]) await inPage(900, async (page) => {
    const words = await appearanceCopy(language);
    await page.goto(`${base}/surface-frame.html?surface=settings&language=${language}&tab=ai`);
    await page.locator("[data-service-edit]").first().click();
    const button = page.getByRole("button", { name: words.providerTest, exact: true }).first();
    const result = page.locator(".service-test-result");
    await expect(button).toBeEnabled();
    const calls = await page.evaluateHandle(() => {
      const runtime = chrome.runtime;
      const send = runtime.sendMessage.bind(runtime);
      const fixture = { latencyMs: 0, seen: 0 };
      runtime.sendMessage = (message, callback) => {
        if (message.type !== "BILAYER_TEST_PROVIDER") return send(message, callback);
        fixture.seen++;
        const reply = { ok: true, latencyMs: fixture.latencyMs };
        if (callback) queueMicrotask(() => callback(reply));
        else return Promise.resolve(reply);
      };
      return fixture;
    });
    const cases = [
      [50, "success", /^First line < 0\.1s · Suitable/, /^首行 < 0\.1 秒 · 适合/],
      [12300, "warning", /^First line 12\.3s · Slow/, /^首行 12\.3 秒 · 偏慢/],
      [20300, "error", /^First line 20\.3s · Over the 20s/, /^首行 20\.3 秒 · 超过 20 秒/],
    ];
    for (const [latency, state, english, chinese] of cases) {
      await calls.evaluate((fixture, value) => { fixture.latencyMs = value; }, latency);
      await button.click();
      await expect(result).toHaveAttribute("data-state", state);
      await expect(result).toHaveText(language === "en" ? english : chinese);
      await expect(result).toHaveAttribute("role", state === "error" ? "alert" : "status");
    }
    assert.equal(await calls.evaluate((fixture) => fixture.seen), cases.length);
  });
});

browserTest("D046 7a6e0580 7b5fd43d e63d220c 6e2f549d 7b0ebb1d actual overlay boxes wrap and recover their stored centers", async ({ inPage }) => {
  for (const reversed of [false, true]) await inPage(900, async (page) => {
    await page.setViewportSize({ width: 540, height: 360 });
    await observeClosedRoots(page);
    await localHost(page, "<!doctype html><main></main>");
    await page.evaluate(async ({ overlayModule, defaultsModule, reversed }) => {
      const { createSubtitleOverlay } = await import(overlayModule);
      const { createDefaultSettings } = await import(defaultsModule);
      const overlay = createSubtitleOverlay();
      const settings = { ...createDefaultSettings("en"), primaryCenterY: reversed ? 56 : 44, secondaryCenterY: reversed ? 44 : 56,
        primaryMaxWidth: 36, secondaryMaxWidth: 36, primaryFontSize: 34, secondaryFontSize: 22 };
      overlay.applySettings(settings);
      overlay.mount();
      const host = document.getElementById("bilayer-host");
      const root = window.historyRoots.get(host);
      window.historyOverlay = {
        draw(mode) {
          const [primaryCues, secondaryCues] = {
            collide: [["First", "Another", "Third"], ["Second", "More", "Last"]],
            clip: [["Long subtitle box wraps across the real player viewport. ".repeat(4)], ["Second"]],
            single: [["First"], []],
            short: [["First"], ["Second"]],
          }[mode];
          overlay.render({ primaryCues, secondaryCues });
          overlay.refreshLayout();
        },
        read() {
          const rect = host.getBoundingClientRect();
          return {
            area: rect.height,
            gap: Number.parseFloat(getComputedStyle(host).getPropertyValue("--player-subtitle-line-gap")) || 4,
            centers: [settings.primaryCenterY, settings.secondaryCenterY],
            css: ["primary", "secondary"].map((role) => host.style.getPropertyValue(`--${role}-subtitle-center`)),
            rows: ["primary", "secondary"].map((role) => {
              const box = root.querySelector(`[data-role="${role}"]`);
              const rect = box.getBoundingClientRect();
              return { top: rect.top, bottom: rect.bottom, height: rect.height, scroll: box.scrollHeight, hidden: box.hidden };
            }),
          };
        },
      };
    }, { overlayModule: moduleUrl("../../extension/src/content/overlay.ts"), defaultsModule: moduleUrl("../../extension/src/settingsDefaults.ts"), reversed });
    const draw = (mode) => page.evaluate((value) => {
      window.historyOverlay.draw(value);
      return window.historyOverlay.read();
    }, mode);
    const collision = await draw("collide");
    const [upper, lower] = reversed ? collision.rows.toReversed() : collision.rows;
    assert.ok(upper.top >= 0 && lower.bottom <= collision.area + 1, JSON.stringify(collision));
    assert.ok(Math.abs(lower.top - upper.bottom - collision.gap) < 1, JSON.stringify(collision));
    assert.ok(collision.rows[0].height > collision.rows[1].height, JSON.stringify(collision));
    const clipped = await draw("clip");
    const [first, last] = clipped.rows.toSorted((a, b) => a.top - b.top);
    assert.ok(first.top >= 0 && last.bottom <= clipped.area + 1, JSON.stringify(clipped));
    assert.ok(Math.abs(last.top - first.bottom - clipped.gap) < 1, JSON.stringify(clipped));
    assert.ok(clipped.rows[0].scroll > clipped.rows[0].height, JSON.stringify(clipped));
    const single = await draw("single");
    assert.ok(single.rows[1].hidden);
    const center = ({ top, bottom }) => (top + bottom) / 2;
    assert.ok(Math.abs(center(single.rows[0]) - single.area * single.centers[0] / 100) < 1, JSON.stringify(single));
    await page.setViewportSize({ width: 880, height: 800 });
    const roomy = await draw("short");
    assert.deepEqual(roomy.css, collision.css);
    assert.deepEqual(roomy.centers, reversed ? [56, 44] : [44, 56]);
    for (const [index, row] of roomy.rows.entries()) {
      assert.ok(Math.abs(center(row) - roomy.area * roomy.centers[index] / 100) < 1, JSON.stringify(roomy));
      assert.ok(row.scroll <= row.height + 1, JSON.stringify(roomy));
    }
  });
});

browserTest("D053 17811fbb d2590052 real keyboard focus returns to the sole glyph after geometry recovery", async ({ inPage }) => {
  await inPage(900, async (page) => {
    await observeClosedRoots(page);
    await localHost(page, `<!doctype html><main style="position:relative;width:800px;height:580px">
      <div id="controls" style="position:absolute;bottom:0;height:40px"><button id="cc">CC</button></div>
      <button id="outside">Outside</button></main>`);
    await page.evaluate(async ({ buttonModule, defaultsModule, sessionModule }) => {
      window.browser = { runtime: { getURL: (path) => new URL(path, location.origin).href } };
      const { createPlayerSettingsButton } = await import(buttonModule);
      const { createDefaultSettings } = await import(defaultsModule);
      const { createPlaybackSession } = await import(sessionModule);
      const player = document.querySelector("main");
      const controls = document.querySelector("#controls");
      const cc = document.querySelector("#cc");
      let nextFrame = 0;
      const frames = new Map();
      window.requestAnimationFrame = (callback) => { frames.set(++nextFrame, callback); return nextFrame; };
      window.cancelAnimationFrame = (id) => { frames.delete(id); };
      const settings = createDefaultSettings("en");
      const identity = { mediaId: "bilibili:BV1TEST00001:42", contextKey: "bilibili:BV1TEST00001:p:1" };
      const session = createPlaybackSession(identity, settings);
      let ready = false;
      let button;
      window.historyMenu = {
        install() {
          button = createPlayerSettingsButton({
            adapter: {
              siteId: "bilibili", mediaContext: () => ({ ...identity, active: true, isPlaybackPage: true }),
              controls: { getMount: () => ({ host: controls, before: cc }), getAnchor: () => cc, observe: () => () => {} },
              geometry: { getMountTarget: () => player, coordinateSpace: "player", observe: () => () => {},
                getFrame: () => ready ? { playerBounds: player.getBoundingClientRect(), controlsBounds: controls.getBoundingClientRect() } : { playerBounds: null } },
            },
            iconUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
            getState: () => ({ settings, session, tracks: [], siteId: "bilibili", nativeSelection: session.nativeSelection,
              resolved: { first: { source: { kind: "none" }, status: "off" }, second: { source: { kind: "none" }, status: "off" }, secondChoice: settings.secondSubtitle },
              subtitleAvailability: "available", providerReadiness: { configured: true }, nativeMenuStatus: "unavailable" }),
            openSettings: async () => ({ ok: true }), onAction: () => true,
          });
        },
        ready(value) { ready = value; },
        tick() {
          const pending = [...frames.values()];
          frames.clear();
          for (const callback of pending) callback(performance.now());
        },
        focusInside() {
          const portal = document.querySelector("#bilayer-player-quick-menu-portal");
          const active = window.historyRoots.get(portal)?.activeElement;
          return Boolean(active?.closest(".stage") && document.activeElement === portal);
        },
        dispose() { button.dispose(); },
      };
      for (let count = 0; count < 2; count++) {
        const orphan = document.createElement("span");
        orphan.id = "bilayer-player-settings-slot";
        orphan.innerHTML = '<button id="bilayer-player-settings-button">Stale</button>';
        controls.append(orphan);
      }
      window.historyMenu.install();
    }, { buttonModule: moduleUrl("../../extension/src/content/playerSettingsButton.ts"),
      defaultsModule: moduleUrl("../../extension/src/settingsDefaults.ts"), sessionModule: moduleUrl("../../extension/src/content/playbackSession.ts") });
    const glyph = page.locator("#bilayer-player-settings-button");
    const portal = page.locator("#bilayer-player-quick-menu-portal");
    const tick = () => page.evaluate(() => window.historyMenu.tick());
    await expect(glyph).toHaveCount(1);
    await expect(page.locator("#bilayer-player-settings-slot + #cc")).toHaveCount(1);
    await glyph.press("Enter");
    await expect(glyph).toHaveAttribute("aria-expanded", "true");
    await expect(portal).toHaveCSS("visibility", "hidden");
    await expect(glyph).toBeFocused();
    for (let frame = 0; frame < 29; frame++) await tick();
    await expect(portal).toHaveCSS("visibility", "hidden");
    await page.evaluate(() => window.historyMenu.ready(true));
    await tick();
    await expect(portal).toHaveCSS("visibility", "visible");
    await expect.poll(() => page.evaluate(() => window.historyMenu.focusInside())).toBe(true);
    await page.keyboard.press("Escape");
    await expect(glyph).toBeFocused();
    await expect(glyph).toHaveAttribute("aria-expanded", "false");
    await page.evaluate(() => window.historyMenu.ready(false));
    for (const moveFocus of [false, true]) {
      await glyph.press("Enter");
      await expect(portal).toHaveCSS("visibility", "hidden");
      const focus = moveFocus ? page.locator("#outside") : glyph;
      if (moveFocus) await focus.focus();
      for (let frame = 0; frame < 29; frame++) await tick();
      await expect(portal).toHaveCSS("visibility", "hidden");
      await expect(glyph).toHaveAttribute("aria-expanded", "true");
      await expect(focus).toBeFocused();
      await tick();
      await expect(portal).toHaveCount(0);
      await expect(glyph).toHaveAttribute("aria-expanded", "false");
      await expect(focus).toBeFocused();
    }
    await page.evaluate(() => { window.historyMenu.dispose(); window.historyMenu.install(); });
    await expect(glyph).toHaveCount(1);
    await expect(page.locator("#bilayer-player-settings-slot")).toHaveCount(1);
  });
});

for (const [site, href, failure] of [
  ["bilibili", "https://www.bilibili.com/video/BV1TEST00001", "tracks"],
  ["bilibili", "https://www.bilibili.com/video/BV1TEST00001", "body"],
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "tracks"],
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "body"],
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "body-unreadable"],
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "body-no-cues"],
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "body-timeout"],
  ["netflix", "https://www.netflix.com/watch/42", "discovery"],
  ["netflix", "https://www.netflix.com/watch/42", "body"],
  ["netflix", "https://www.netflix.com/watch/42", "body-failed"],
  ["netflix", "https://www.netflix.com/watch/42", "body-timeout"],
  ["netflix", "https://www.netflix.com/watch/42", "body-empty"],
  ["netflix", "https://www.netflix.com/watch/42", "body-no-cues"],
  ["netflix", "https://www.netflix.com/watch/42", "body-resolve-http"],
  ["netflix", "https://www.netflix.com/watch/42", "body-resolve-failed"],
  ["netflix", "https://www.netflix.com/watch/42", "body-resolve-untrusted"],
]) {
  browserTest(`D054 dfb61112 ${site} ${failure} failure settles through the content entry`, async ({ inPage }, info) => {
    await inPage(900, async (page) => {
      const body = failure.startsWith("body");
      if (failure === "discovery" || failure === "body-timeout") await page.clock.install();
      const origin = new URL(href).origin;
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (route.request().isNavigationRequest()) {
          const nativeMenu = site === "bilibili" && failure === "body"
            ? '<div class="bpx-player-ctrl-subtitle-menu"><button class="bpx-player-ctrl-subtitle-language-item" data-lan="en">English</button></div>' : "";
          return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en"><main id="movie_player"><video width="640" height="360"></video>${nativeMenu}</main></html>` });
        }
        if (["/netflix-page-bridge.js", "/bilibili-page-bridge.js"].includes(url.pathname)) return route.fulfill({ contentType: "text/javascript", body: "" });
        const local = new URL(`${url.pathname}${url.search}`, base);
        assert.equal(local.origin, base);
        const response = await fetch(local, { redirect: "error" });
        return route.fulfill({ status: response.status, contentType: response.headers.get("content-type") ?? "text/plain", body: Buffer.from(await response.arrayBuffer()) });
      });
      await page.goto(href);
      await page.evaluate(async ({ contentModule, site, failure }) => {
        const listeners = new Set();
        const inertEvents = { addListener() {}, removeListener() {} };
        const requests = [];
        const staleReplies = [];
        let recovering = false;
        const nextYouTubeVideo = () => new URL(location.href).searchParams.get("v");
        const nextNetflixMovie = () => location.pathname.split("/").at(-1);
        const vtt = { ok: true, contentType: "text/vtt", status: 200,
          text: "WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nRecovered caption\n" };
        const runtime = {
          id: "history-test", getURL: (path) => new URL(path, location.origin).href,
          onMessage: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
          sendMessage(message, callback) {
            requests.push(message.type);
            let reply = { ok: true };
            if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") reply.granted = true;
            if (message.type === "BILAYER_READ_GUIDANCE") reply.guidance = { entrySeen: true, aiDemandSeen: true };
            if (message.type === "BILAYER_INSTALL_YOUTUBE_BRIDGE") reply.videoId = message.videoId;
            if (message.type === "BILAYER_GET_BILIBILI_CONTEXT") reply = failure === "tracks" ? { ok: false, contextKey: message.contextKey,
              readDiagnostic: { stage: "player", reason: "http_error", httpStatus: 503, upstream: "private upstream marker" } } : {
              ok: true, contextKey: message.contextKey, cid: 42, mediaId: "bilibili:BV1TEST00001:42",
              tracks: [{ key: "bilibili:42:en:1", label: "English", language: "en", type: "manual", format: "text", origin: "human" }],
            };
            if (message.type === "BILAYER_FETCH_BILIBILI_SUBTITLE") reply = { ok: false, error: "private upstream marker",
              readDiagnostic: { stage: "subtitle", reason: "http_error", httpStatus: 503 } };
            if (message.type === "BILAYER_FETCH_SUBTITLE") {
              if (recovering) reply = vtt;
              else if (failure === "body-empty") reply = { ...vtt, text: "" };
              else if (failure === "body-no-cues") reply = { ...vtt, status: 206, text: "WEBVTT\n\nNOTE private upstream marker\n" };
              else reply = { ok: false, status: 503, error: "private upstream marker" };
            }
            if (!callback) return Promise.resolve(reply);
            queueMicrotask(() => callback(reply));
          },
        };
        window.browser = { runtime, i18n: { getUILanguage: () => "en" }, storage: {
          local: { get(_keys, callback) {
            const values = { enabled: true, uiLanguage: "en", secondSubtitle: { kind: "off" } };
            if (callback) queueMicrotask(() => callback(values));
            else return Promise.resolve(values);
          } }, onChanged: inertEvents,
        } };
        const tracks = [{ languageCode: "en", vssId: ".en", name: "English" }];
        const json3 = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: "Recovered caption" }] }] });
        const netflixUrl = "https://assets.nflxvideo.net/en.vtt";
        const netflixTrack = { trackId: "en", bcp47: "en", displayName: "English", source: "player-api",
          ...(failure.startsWith("body-resolve-") ? {} : { url: netflixUrl }) };
        const post = (message) => window.postMessage({ source: "bilayer-bridge", ...message }, location.origin);
        function postYouTube(type, payload) {
          const reply = { type, payload };
          if (!recovering) staleReplies.push(reply);
          post(reply);
        }
        document.querySelector("[data-lan=en]")?.addEventListener("click", (event) => {
          event.currentTarget.classList.add("bpx-state-active");
          post({ type: "bilibili-native-subtitle-change", contextKey: "bilibili:BV1TEST00001:p:1", observationId: 1 });
        });
        window.addEventListener("message", ({ source, data }) => {
          if (source !== window || data?.source !== "bilayer-bridge") return;
          requests.push(data.type);
          if (data.type === "query-youtube-caption-tracks") postYouTube("youtube-caption-tracks", {
            requestId: data.requestId, videoId: nextYouTubeVideo(), captionTracks: !recovering && failure === "tracks"
              ? [{ languageCode: "", name: "private track label", baseUrl: "https://untrusted.invalid/track" }] : tracks,
            reportedTrackCount: 1,
          });
          if (data.type === "query-youtube-caption-selection") post({ type: "youtube-caption-selection", payload: {
            requestId: data.requestId, videoId: nextYouTubeVideo(), state: "selected", identity: { languageCode: "en", vssId: ".en", kind: "", translationLanguageCode: "", name: "English" },
          } });
          if (data.type === "read-youtube-caption-body") {
            const privateFields = { url: "https://untrusted.invalid/body", error: "private upstream marker" };
            const input = { requestId: data.requestId, videoId: data.videoId, identity: data.identity };
            if (recovering) postYouTube("youtube-caption-body", { ...input, status: "ok", text: json3, contentType: "application/json" });
            else if (failure === "body-unreadable") postYouTube("youtube-caption-body", {
              ...input, ...privateFields, status: "ok", text: "private caption D054", contentType: "text/plain",
            });
            else if (failure === "body-no-cues") postYouTube("youtube-caption-body", {
              ...input, ...privateFields, status: "ok", text: '{"events":[],"private":"private caption D054"}', contentType: "application/json",
            });
            else if (failure === "body-timeout") staleReplies.push({ type: "youtube-caption-body", payload: {
              ...input, ...privateFields, status: "body_unreadable", text: "private caption D054",
            } });
            else postYouTube("youtube-caption-body", { ...input, ...privateFields, status: "private upstream marker", text: "private caption D054" });
          }
          if (data.type === "query-player-tracks" && (failure !== "discovery" || recovering)) post({ type: "player-tracks", payload: {
            movieId: nextNetflixMovie(), playerApi: true, selectionKnown: true, activeTrack: netflixTrack, tracks: [netflixTrack],
          } });
          if (data.type === "resolve-track-url") {
            const reply = recovering ? { ok: true, url: netflixUrl }
              : failure === "body-resolve-http" ? { ok: false, status: 502, reason: "private upstream marker" }
              : failure === "body-resolve-failed" ? { ok: false, status: 999, reason: "private upstream marker" }
              : { ok: true, url: "https://untrusted.invalid/private-upstream-marker.vtt" };
            post({ type: "resolve-track-url-result", requestId: data.requestId, ...reply });
          }
          if (data.type === "load-subtitle" && failure !== "body-timeout") {
            post({ type: "load-subtitle-result", requestId: data.requestId, ok: false,
              status: failure === "body-failed" ? 999 : 503, error: "private upstream marker" });
          }
        });
        const { startContent } = await import(contentModule);
        const controller = startContent();
        function fromBackground(message) {
          let reply;
          for (const listener of listeners) listener(message,
            { id: runtime.id, url: runtime.getURL("background.js") }, (response) => { reply = response; });
          return reply;
        }
        window.historyRead = () => ({ state: fromBackground({ type: "BILAYER_GET_STATE", includeLivePreview: true }), requests });
        window.historyRecover = () => {
          recovering = true;
          return fromBackground({ type: "BILAYER_RELOAD" });
        };
        window.historyChangeEpisode = () => {
          recovering = true;
          const next = site === "youtube" ? "/watch?v=lmnopqrstuv" : "/watch/43";
          history.pushState(null, "", next);
        };
        window.historyReplayOldRead = async () => {
          for (const reply of staleReplies) post(reply);
          if (site === "netflix") post({ type: "player-tracks", payload: {
            movieId: "42", playerApi: true, selectionKnown: true, tracks: [],
          } });
          // A message from this source queued after the stale replies observes their completed dispatch.
          await new Promise((resolve) => {
            const done = (event) => {
              if (event.source !== window || event.data !== "history-b-read-drained") return;
              window.removeEventListener("message", done);
              resolve();
            };
            window.addEventListener("message", done);
            window.postMessage("history-b-read-drained", location.origin);
          });
        };
        window.addEventListener("pagehide", () => controller.dispose(), { once: true });
      }, { site, failure, contentModule: moduleUrl("../../extension/src/content/content.ts") });
      const read = () => page.evaluate(() => window.historyRead());
      if (failure === "discovery") {
        await expect.poll(async () => (await read()).requests.includes("query-player-tracks")).toBe(true);
        assert.equal((await read()).state.subtitleAvailability, "unknown");
        await page.clock.fastForward(20001);
      }
      if (failure === "body-timeout") {
        const pending = site === "youtube" ? "read-youtube-caption-body" : "load-subtitle";
        await expect.poll(async () => (await read()).requests.includes(pending)).toBe(true);
        assert.equal((await read()).state.loadStatus.primary.error, "");
        await page.clock.fastForward(site === "youtube" ? 9501 : 12001);
      }
      if (body) {
        if (site === "bilibili") {
          await expect.poll(async () => (await read()).state?.subtitleAvailability).toBe("available");
          await page.locator("[data-lan=en]").click();
          await expect.poll(async () => (await read()).state?.selectedTrackKeys.primary).toBe("bilibili:42:en:1");
        }
        await expect.poll(async () => (await read()).state?.loadStatus?.primary?.error).toBe("subtitle_unavailable");
        assert.equal((await read()).state.subtitleAvailability, "available");
      } else {
        await expect.poll(async () => (await read()).state?.subtitleAvailability).toBe("unread");
      }
      const { state, requests } = await read();
      assert.doesNotMatch(JSON.stringify(state), /private upstream marker|untrusted\.invalid|private caption D054|private track label/);
      const diagnostic = body ? state.loadStatus.primary.readDiagnostic : state.subtitleReadDiagnostic;
      if (site === "bilibili" && failure === "tracks") {
        assert.ok(requests.includes("BILAYER_GET_BILIBILI_CONTEXT"));
        assert.deepEqual(diagnostic, { stage: "player", reason: "http_error", httpStatus: 503 });
        assert.ok(!state.mediaId);
      } else if (site === "bilibili") {
        assert.ok(requests.includes("BILAYER_FETCH_BILIBILI_SUBTITLE"));
        assert.deepEqual(diagnostic, { stage: "subtitle", reason: "http_error", httpStatus: 503 });
      } else if (site === "netflix" && body) {
        const expected = {
          body: { reason: "http_error", httpStatus: 503 },
          "body-failed": { reason: "request_failed" },
          "body-timeout": { reason: "request_failed" },
          "body-empty": { reason: "response_unreadable", httpStatus: 200 },
          "body-no-cues": { reason: "no_cues", httpStatus: 206 },
          "body-resolve-http": { reason: "http_error", httpStatus: 502 },
          "body-resolve-failed": { reason: "request_failed" },
          "body-resolve-untrusted": { reason: "subtitle_url_untrusted" },
        }[failure];
        assert.deepEqual(diagnostic, { stage: "subtitle", ...expected });
        assert.equal(requests.includes("resolve-track-url"), failure.startsWith("body-resolve-"));
        assert.equal(requests.includes("BILAYER_FETCH_SUBTITLE"), !failure.startsWith("body-resolve-"));
        assert.equal(requests.includes("load-subtitle"), ["body", "body-failed", "body-timeout"].includes(failure));
        if (failure === "body-timeout") assert.ok(requests.includes("cancel-netflix-request"));
        assert.deepEqual(await page.evaluate(() => window.historyRecover()), { ok: true });
        await expect.poll(async () => (await read()).state.loadStatus?.primary).toEqual({ cueCount: 1, error: "" });
        assert.equal((await read()).state.subtitleAvailability, "available");
      } else {
        const reason = failure === "tracks" ? "tracks_unrecognized"
          : failure === "body-unreadable" ? "response_unreadable"
          : failure === "body-no-cues" ? "no_cues" : "request_failed";
        const request = site === "netflix" ? "query-player-tracks"
          : body ? "read-youtube-caption-body" : "query-youtube-caption-tracks";
        assert.ok(requests.includes(request));
        assert.deepEqual(diagnostic, { stage: body ? "subtitle" : "tracks", reason });
        await info.attach("read-outcome", { contentType: "application/json", body: JSON.stringify({ site, failure, diagnostic,
          availability: state.subtitleAvailability, loadStatus: state.loadStatus, requests }) });
        const changeEpisode = failure === "discovery" || (site === "youtube" && failure === "body-timeout");
        if (changeEpisode) {
          await page.evaluate(() => window.historyChangeEpisode());
          await page.clock.runFor(501);
          await expect.poll(async () => (await read()).state.mediaId).toBe(site === "youtube" ? "youtube:lmnopqrstuv" : "netflix:43");
        } else {
          assert.deepEqual(await page.evaluate(() => window.historyRecover()), { ok: true });
        }
        await expect.poll(async () => (await read()).state.loadStatus?.primary).toEqual({ cueCount: 1, error: "" });
        assert.equal((await read()).state.subtitleAvailability, "available");
        assert.equal(Object.hasOwn((await read()).state, "subtitleReadDiagnostic"), false);
        await page.evaluate(() => window.historyReplayOldRead());
        const resumed = (await read()).state;
        assert.equal(resumed.subtitleAvailability, "available");
        assert.equal(Object.hasOwn(resumed, "subtitleReadDiagnostic"), false);
        assert.deepEqual(resumed.loadStatus?.primary, { cueCount: 1, error: "" });
      }
    });
  });
}

browserTest("D068 086fc8a3 ff7ca292 a rendered demand prompt records once and a hidden preempted prompt releases", async ({ inPage }) => {
  await inPage(900, async (page) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await observeClosedRoots(page);
    await localHost(page, '<!doctype html><main style="position:relative;width:800px;height:600px"></main>');
    await page.evaluate(async (urls) => {
      const [guidanceModule, promptsModule, workerModule, settingsModule, sessions, policy, arbiterModule] = await Promise.all(urls.map((url) => import(url)));
      const store = { guidance: { aiPromptCount: 2, entrySeen: true } };
      const messages = [];
      const runtime = { runtime: { id: "history-test" }, storage: { local: {
        get(defaults, done) { done(structuredClone({ ...defaults, ...store })); },
        set(patch, done) { Object.assign(store, structuredClone(patch)); done(); },
      } } };
      const worker = workerModule.createGuidanceService({ runtime });
      const owner = { id: "history-test", tab: { id: 42 }, frameId: 0 };
      let loseReceiptReply = true;
      const { port, guidance } = guidanceModule.createContentGuidance(async (message) => {
        messages.push(message.type);
        const reply = await worker.handle(message, owner);
        if (message.type === "BILAYER_RECORD_AI_PROMPT_EXPOSURE" && loseReceiptReply) {
          loseReceiptReply = false;
          return new Promise(() => {});
        }
        return reply;
      });
      const host = document.querySelector("main");
      let geometryReady = false;
      const prompts = promptsModule.createPlayerPrompts({ adapter: { geometry: {
        coordinateSpace: "player", getMountTarget: () => host,
        getFrame: () => ({ playerBounds: geometryReady ? host.getBoundingClientRect() : null, controlsVisible: true }),
      } } });
      const settings = { ...settingsModule.createDefaultSettings("en"), myLanguage: "zh-Hans", secondSubtitle: { kind: "auto" } };
      const identity = { mediaId: "netflix:42", contextKey: "netflix:42" };
      const english = { key: "en", label: "English", language: "en", type: "native", format: "text", origin: "human" };
      const state = { settings, session: sessions.createPlaybackSession(identity, settings), tracks: [english],
        availability: "available", readiness: { configured: false }, disposal: { disposed: false } };
      state.session = sessions.reducePlaybackSession(state.session, { type: "promptShown", prompt: "entry" });
      state.session = sessions.reducePlaybackSession(state.session, { type: "selection", observedAt: Date.now(), event: {
        cause: "external", snapshot: { contextKey: identity.contextKey, revision: 0, state: "selected", trackKey: "en", siteLanguage: "en" },
      } });
      const arbiter = arbiterModule.createPromptArbiter({
        prompts, isActive: () => true, isDisposed: () => state.disposal.disposed, hasSession: () => Boolean(state.session),
        text: (key) => key, onTracksNoticeExpired: () => {},
      });
      const controls = () => arbiter.flush();
      const guides = guidanceModule.createPlaybackGuides({
        state, arbiter, port, guidance, siteId: "netflix", viewport: () => ({ width: innerWidth, height: innerHeight }),
        dispatch(event) { state.session = sessions.reducePlaybackSession(state.session, event); },
        openSettings() {}, openReason: async () => {},
        view: { controls, active: () => true, text: (key) => key,
          resolution: () => policy.resolveSubtitles(state.settings, state.session, state.tracks, false),
          dismissPrompt() { arbiter.dismiss(); }, coach: (steps) => prompts.coach(steps),
        },
      });
      guides.setPlayback(state.session);
      guides.evaluate();
      window.historyDemand = {
        state() {
          const element = document.getElementById("bilayer-playback-prompt");
          const anchor = window.historyRoots.get(element)?.querySelector(".bl2-prompt-anchor");
          const card = anchor?.firstElementChild;
          return { count: store.guidance.aiPromptCount, messages, key: arbiter.current()?.key, visible: Boolean(card?.checkVisibility()),
            cardTop: card?.getBoundingClientRect().top, anchorTop: anchor?.getBoundingClientRect().top,
            text: card?.textContent, shown: state.session.promptsShown.aiDemand };
        },
        preempt() { arbiter.present("aiCost", { key: "aiCost:42", title: "Cost", close() {} }); guides.evaluate(); },
        reopen() { arbiter.dismiss(); guides.evaluate(); },
        draw() { geometryReady = true; host.style.top = "650px"; prompts.refreshPosition(); },
        bringIntoView() { host.style.top = "0px"; prompts.refreshPosition(); },
        refresh() { controls(); prompts.refreshPosition(); guides.evaluate(); },
        suppress(value) { prompts.setSuppressed(value); },
      };
    }, [moduleUrl("../../extension/src/content/guidancePort.ts"), moduleUrl("../../extension/src/content/playerPrompts.ts"),
      moduleUrl("../../extension/src/background/guidance_service.ts"), moduleUrl("../../extension/src/settingsDefaults.ts"),
      moduleUrl("../../extension/src/content/playbackSession.ts"), moduleUrl("../../extension/src/subtitleSourcePolicy.ts"),
      moduleUrl("../../extension/src/content/promptArbiter.ts")]);
    const read = () => page.evaluate(() => window.historyDemand.state());
    const exposed = async () => (await read()).messages.filter((type) => type === "BILAYER_RECORD_AI_PROMPT_EXPOSURE").length;
    await expect.poll(async () => (await read()).key).toBe("aiDemand:netflix:42");
    assert.equal((await read()).visible, false);
    assert.equal((await read()).shown, false);
    assert.equal((await read()).count, 2);
    await page.evaluate(() => window.historyDemand.preempt());
    await expect.poll(async () => (await read()).messages.includes("BILAYER_RELEASE_AI_PROMPT")).toBe(true);
    assert.equal(await exposed(), 0);
    await page.evaluate(() => { window.historyDemand.suppress(true); window.historyDemand.reopen(); });
    await expect.poll(async () => (await read()).key).toBe("aiDemand:netflix:42");
    await page.evaluate(() => window.historyDemand.draw());
    assert.equal((await read()).count, 2);
    assert.equal((await read()).visible, false);
    await page.evaluate(() => window.historyDemand.suppress(false));
    await expect.poll(async () => (await read()).visible).toBe(true);
    const below = await read();
    assert.ok(below.anchorTop < 850 && below.cardTop > 850, "the anchor crosses the viewport while the card remains below it");
    assert.equal(await exposed(), 0);
    await page.evaluate(() => window.historyDemand.bringIntoView());
    await expect.poll(async () => (await read()).count).toBe(3);
    const visible = await read();
    assert.ok(visible.visible && visible.shown);
    assert.match(visible.text, /promptAiDemand/);
    await expect.poll(exposed).toBe(2);
    await page.evaluate(() => { window.historyDemand.suppress(true); window.historyDemand.suppress(false); window.historyDemand.refresh(); });
    assert.equal(await exposed(), 2, "a transport retry reuses one exposure receipt and redraw does not resend");
    assert.equal((await read()).count, 3);
  });
});

browserTest("D063 4dd43f65 31fb7ce9 d618fdc7 6b38b9a6 About renders localized browser minimums", async ({ inPage }) => {
  for (const language of ["en", "zh_CN"]) await inPage(880, async (page) => {
    await page.goto(`${base}/surface-frame.html?surface=settings&language=${language}&tab=about`);
    const compatibility = page.getByText(/Safari 18.*Chrome 111.*Firefox 140/);
    await expect(compatibility).toBeVisible();
    const text = await compatibility.innerText();
    assert.match(text, /macOS 13\.3\+/);
    assert.doesNotMatch(text, /{{|\$[123]|Safari 16\.4/);
    assert.equal(/\p{Script=Han}/u.test(text), language === "zh_CN");
  });
});

browserTest("D062 a0bd1547 3ad9bbac 19c3fea3 keyboard focus and disabled buttons have distinct computed states", async ({ inPage }) => {
  for (const theme of ["light", "dark"]) await inPage(760, async (page) => {
    const target = page.getByTestId("controls").first().locator('button[data-variant="primary"]').first();
    const style = () => target.evaluate((node) => {
      const css = getComputedStyle(node);
      const face = getComputedStyle(node.querySelector(".bl2-button-face"));
      return { opacity: Number(css.opacity), focus: node.matches(":focus-visible"), border: face.borderTopStyle, filter: face.filter };
    });
    await page.goto(`${base}/?frame=1&theme=${theme}`);
    const idle = await style();
    const slider = page.getByTestId("controls").first().getByRole("slider", { name: "Subtitle opacity" });
    const ring = () => slider.evaluate((node) => {
      const css = getComputedStyle(node);
      return { visible: node.matches(":focus-visible"), width: Number.parseFloat(css.outlineWidth), style: css.outlineStyle };
    });
    const before = await ring();
    await page.keyboard.press("Tab");
    await slider.focus();
    const focused = await ring();
    assert.equal(before.visible, false);
    assert.equal(focused.visible, true);
    assert.ok(before.style === "none" && focused.width >= 2 && focused.style === "solid", JSON.stringify({ theme, before, focused }));
    await page.goto(`${base}/?frame=1&theme=${theme}&state=disabled`);
    await expect(target).toBeDisabled();
    await target.evaluate((node) => node.focus());
    const disabled = await style();
    assert.equal(disabled.focus, false);
    assert.ok(disabled.opacity < idle.opacity);
    assert.ok(disabled.border !== idle.border || disabled.filter !== idle.filter);
  });
});

browserTest("D062 a0bd1547 3ad9bbac 19c3fea3 rendered text and control borders preserve contrast across composited surfaces", async ({ inPage }) => {
  for (const theme of ["light", "dark"]) await inPage(900, async (page) => {
    await page.addInitScript(() => {
      const attachShadow = Element.prototype.attachShadow;
      window.historyContrastRoots = [];
      Element.prototype.attachShadow = function (options) {
        const root = attachShadow.call(this, options);
        window.historyContrastRoots.push(root);
        return root;
      };
    });
    await page.goto(`${base}/?frame=1&theme=${theme}`);
    await expect(page.getByTestId("shadow-report")).toContainText('"closed":true');
    const controls = page.getByTestId("controls").first();
    await controls.locator('[data-variant="primary"] .bl2-button-face').first().waitFor({ state: "visible" });
    const checks = await controls.evaluate(() => {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const paint = (...layers) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const layer of layers) {
          if (!CSS.supports("color", layer)) throw Error(`Unsupported contrast input ${layer}`);
          ctx.fillStyle = layer;
          ctx.fillRect(0, 0, 1, 1);
        }
        return ctx.getImageData(0, 0, 1, 1).data;
      };
      const luminance = (rgb) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const channel = rgb[index] / 255;
        return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      }, 0);
      const ratio = (fg, bg) => {
        const a = luminance(fg), b = luminance(bg);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      };
      const measurements = [];
      const roots = [document, ...window.historyContrastRoots].flatMap((surface) => [...surface.querySelectorAll("[data-bl2-root]")]);
      const backdrops = ["black", "#545454", "#bababa", "white", "#c36f27", "#206ab1"];
      for (const root of roots) {
        if (root.closest('[aria-hidden="true"]')) continue;
        const origin = root.getRootNode().host?.dataset.mode ?? "document";
        const sample = document.createElement("span");
        root.append(sample);
        for (const [fg, bg, min] of [["fg", "surface", 4.5], ["muted", "surface", 4.5], ["control-border", "surface", 3]]) {
          sample.style.color = `var(--bl2-${fg})`;
          sample.style.backgroundColor = `var(--bl2-${bg})`;
          const style = getComputedStyle(sample);
          for (const video of backdrops) {
            const layers = [video, style.backgroundColor];
            measurements.push({ origin, role: fg, video, surface: root.dataset.bl2Surface, ratio: ratio(paint(...layers, style.color), paint(...layers)), min });
          }
        }
        sample.style.backgroundColor = "var(--bl2-surface)";
        const surfaceColor = getComputedStyle(sample).backgroundColor;
        sample.remove();
        const boundaries = [
          ["input", ".bl2-input-face", "::before"], ["textarea", '[data-bl2-part="textarea"]'],
          ["switch", '[data-state="unchecked"] > .bl2-switch-track'], ["checkbox", '[data-state="unchecked"] > .bl2-checkbox-box'],
          ["slider", ".bl2-slider-track"], ["select", ".bl2-select-face"], ["color", ".bl2-color-swatch"],
        ];
        for (const [kind, selector, pseudo] of boundaries) for (const node of root.querySelectorAll(selector)) {
          if (node.closest("[data-bl2-root]") !== root || node.closest(':disabled,[aria-disabled="true"],[data-disabled]') || !node.getClientRects().length) continue;
          const css = getComputedStyle(node, pseudo);
          if (Number.parseFloat(css.borderTopWidth) <= 0 || css.borderTopStyle === "none") {
            throw Error(`Missing painted boundary: ${origin}/${kind}`);
          }
          for (const video of backdrops) {
            const layers = [video, surfaceColor];
            const border = css.backgroundClip === "padding-box" ? [...layers, css.borderTopColor] : [...layers, css.backgroundColor, css.borderTopColor];
            measurements.push({ origin, role: `border:${kind}`, video, ratio: ratio(paint(...border), paint(...layers)), min: 3 });
          }
        }
        const buttons = root.querySelectorAll('[data-bl2-part="button"][data-variant] .bl2-button-face');
        for (const node of buttons) {
          const button = node.closest("[data-variant]");
          if (button.closest("[data-bl2-root]") !== root || button.matches(":disabled,[aria-disabled=true]")) continue;
          const face = getComputedStyle(node);
          const stops = face.backgroundImage.match(/(?:rgba?|color|oklch|lab|lch|hsl)\([^)]*\)|#[\da-f]{6}\b|\btransparent\b/gi) ?? [];
          if (face.backgroundImage.includes("gradient") && stops.length < 2) throw Error(`Unparsed gradient ${face.backgroundImage}`);
          for (const stop of stops.length ? stops : ["transparent"]) for (const video of backdrops) {
            const layers = [video, surfaceColor, face.backgroundColor, stop];
            const variant = button.dataset.variant;
            measurements.push({ origin, role: variant, stop, video, ratio: ratio(paint(...layers, face.color), paint(...layers)), min: variant === "icon" ? 3 : 4.5 });
          }
        }
      }
      return measurements;
    });
    assert.deepEqual([...new Set(checks.map(({ origin }) => origin))].sort(), ["closed", "document", "open"]);
    for (const role of ["primary", "secondary", "text", "danger", "icon", "border:input", "border:textarea", "border:switch",
      "border:checkbox", "border:slider", "border:select", "border:color"]) assert.ok(checks.some((check) => check.role === role), role);
    for (const check of checks) assert.ok(check.ratio >= check.min, JSON.stringify({ theme, ...check }));
  });
});
