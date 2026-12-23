import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createServer } from "vite";

const project = fileURLToPath(new URL("../../", import.meta.url));
let server, cache, base;
test.beforeAll(async () => {
  cache = await mkdtemp(join(tmpdir(), "bilayer-history-e-vite-"));
  server = await createServer({ configFile: join(project, "dev/ui-preview/vite.config.ts"), cacheDir: cache,
    logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false } });
  await server.listen();
  base = server.resolvedUrls.local[0];
});
test.afterAll(async () => {
  try { await server?.close(); }
  finally { if (cache) await rm(cache, { recursive: true, force: true }); }
});

test("D165 9f2c6ba5 cbf89a96 motion preference changes movement but keeps action, checked state and dialog focus", async ({ page }) => {
  for (const reducedMotion of ["reduce", "no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion });
    await page.goto(new URL("/?frame=1&language=en", base).href);
    const controls = page.getByTestId("controls");
    const button = controls.locator('[data-bl2-part="button"][data-variant="primary"]').first();
    const checkbox = controls.getByRole("checkbox").first();
    const count = controls.getByTestId("button-count");
    await expect(count).toHaveText("0");
    await button.hover();
    const box = await button.boundingBox();
    await page.mouse.down();
    await expect(button.locator(".bl2-button-face")).toHaveCSS("translate", reducedMotion === "reduce" ? "none" : "0px 1px");
    assert.deepEqual(await button.boundingBox(), box);
    await page.mouse.up();
    await expect(count).toHaveText("1");
    await checkbox.click();
    await expect(checkbox).toBeChecked();
    await checkbox.press("Space");
    await expect(checkbox).not.toBeChecked();
    await expect(page.locator(".bl2-subtitle-shimmer")).toHaveCSS("animation-name", reducedMotion === "reduce" ? "none" : /bl2/);
    const trigger = page.getByTestId("surface-examples").first().getByTestId("dialog-trigger");
    for (let pass = 0; pass < 2; pass++) {
      await trigger.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading")).toBeVisible();
      await expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
      if (reducedMotion === "reduce") {
        assert.equal(await dialog.evaluate((node) => node.getAnimations().some((animation) =>
          animation.effect.getKeyframes().some((frame) => "scale" in frame || "translate" in frame || "transform" in frame))), false);
        await expect(dialog).toHaveCSS("opacity", "1");
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    }
  }
});

test("D165 9f2c6ba5 cbf89a96 switching motion preference in place preserves selection, dialog focus and pending clicks", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(new URL("/?frame=1&language=en", base).href);
  const controls = page.getByTestId("controls");
  const button = controls.locator('[data-bl2-part="button"][data-variant="primary"]').first();
  const checkbox = controls.getByRole("checkbox").first();
  const count = controls.getByTestId("button-count");
  const shimmer = page.locator(".bl2-subtitle-shimmer");
  const trigger = page.getByTestId("surface-examples").first().getByTestId("dialog-trigger");
  await checkbox.check();
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeVisible();
  await expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  const focus = await page.evaluateHandle(() => document.activeElement);
  for (const reducedMotion of ["reduce", "no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion });
    await expect(shimmer).toHaveCSS("animation-name", reducedMotion === "reduce" ? "none" : /bl2/);
    await expect(dialog.getByRole("heading")).toBeVisible();
    assert.equal(await focus.evaluate((node) => node === document.activeElement), true);
    await expect(count).toHaveText("0");
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(checkbox).toBeChecked();
  for (const [index, start] of ["no-preference", "reduce"].entries()) {
    const end = start === "reduce" ? "no-preference" : "reduce";
    await page.emulateMedia({ reducedMotion: start });
    await button.hover();
    const box = await button.boundingBox();
    await page.mouse.down();
    await expect(button.locator(".bl2-button-face")).toHaveCSS("translate", start === "reduce" ? "none" : "0px 1px");
    await page.emulateMedia({ reducedMotion: end });
    await expect(button.locator(".bl2-button-face")).toHaveCSS("translate", end === "reduce" ? "none" : "0px 1px");
    assert.deepEqual(await button.boundingBox(), box);
    await expect(count).toHaveText(String(index));
    await page.mouse.up();
    await expect(count).toHaveText(String(index + 1));
  }
});

test("D167 07f56752 296f11b0 compact option labels stay intact, native selection stays reachable and duplicate labels keep their keys", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(new URL("/surface-frame.html?surface=settings&language=en", base).href);
  await expect(page.getByRole("heading", { name: "Subtitles", exact: true })).toBeVisible();
  for (const [width, height] of [[345, 275], [380, 365], [650, 410]]) {
    const result = await page.evaluate(async ({ source, width, height }) => {
      const { createPlayerQuickMenu } = await import(`${source}ui/src/player-menu/controller.ts`);
      const { createDefaultSettings } = await import(`${source}extension/src/settingsDefaults.ts`);
      const { createPlaybackSession } = await import(`${source}extension/src/content/playbackSession.ts`);
      const { resolveSubtitles } = await import(`${source}extension/src/subtitleSourcePolicy.ts`);
      const { playerPresentation } = await import(`${source}extension/src/content/playerPresentation.ts`);
      const host = document.createElement("div"), anchor = document.createElement("button");
      host.style.cssText = `position:fixed;top:45px;left:36px;width:${width}px;height:${height}px;z-index:99999`;
      anchor.style.cssText = "position:absolute;right:20px;bottom:12px;width:32px;height:28px";
      host.append(anchor); document.body.append(host);
      const attach = Element.prototype.attachShadow;
      let root;
      Element.prototype.attachShadow = function (options) {
        const shadow = attach.call(this, options);
        if (this.id === "bilayer-player-quick-menu-portal") root = shadow;
        return shadow;
      };
      const settings = createDefaultSettings("en");
      const session = createPlaybackSession({ mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk" }, settings);
      const label = "共用の字幕名🎬long".repeat(50);
      const tracks = ["track-a", "track-b", "track-c"].map((key, i) => ({ key, language: i === 2 ? "en" : "tlh",
        label: i === 2 ? "English" : label, type: i === 1 ? "asr" : "human", origin: i === 1 ? "asr" : "human", format: "text" }));
      session.nativeSelection = { ...session.nativeSelection, state: "selected", trackKey: "track-b" };
      const actions = [];
      const api = createPlayerQuickMenu({
        adapter: { geometry: { coordinateSpace: "player", getMountTarget: () => host,
          getFrame: () => ({ playerBounds: host.getBoundingClientRect() }), observe: () => () => {} },
          controls: { observe: () => () => {} } },
        getButton: () => anchor, getAnchor: () => anchor,
        getState: () => playerPresentation(settings, session, tracks, resolveSubtitles(settings, session, tracks, true), {
          siteId: "youtube", availability: "available", configured: true, nativeMenuStatus: "unavailable", loadErrors: {},
        }),
        onAction(action) { actions.push(action.trackKey); session.nativeSelection.trackKey = action.trackKey; return true; },
        onOpenSettings() {},
      });
      const frame = () => new Promise(requestAnimationFrame);
      const select = () => root?.querySelector('.stage [data-guide="first"] select');
      try {
        api.open();
        const portal = host.querySelector("#bilayer-player-quick-menu-portal");
        for (let i = 0; i < 60 && (!select() || portal?.style.visibility !== "visible"); i++) await frame();
        if (portal?.style.visibility !== "visible") throw new Error("Player menu never became visible");
        const initial = select().value;
        const names = Object.fromEntries(Array.from(select().options, (option) => [option.value, option.text]));
        const geometry = [];
        for (const key of ["track-a", "track-c", "track-b"]) {
          const control = select();
          const rect = control.getBoundingClientRect(), area = host.getBoundingClientRect();
          const pointerTarget = root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          geometry.push({ width: rect.width, left: rect.left - area.left, right: area.right - rect.right,
            height: rect.height, enabled: !control.disabled, pointer: pointerTarget === control });
          control.value = key;
          control.dispatchEvent(new Event("change", { bubbles: true }));
          await frame();
        }
        return { names, label, initial, current: select().value, actions, geometry };
      } finally { api.dispose(); host.remove(); Element.prototype.attachShadow = attach; }
    }, { source: `/@fs${project}`, width, height });
    assert.equal(result.initial, "track-b");
    assert.equal(result.current, "track-b");
    assert.ok(result.names["track-a"].includes(result.label) && result.names["track-b"].includes(result.label));
    assert.notEqual(result.names["track-a"], result.names["track-b"], "human and ASR options have distinguishable accessible text");
    assert.deepEqual(result.actions, ["track-a", "track-c", "track-b"]);
    for (const rect of result.geometry) {
      assert.ok(rect.enabled && rect.pointer && rect.width >= 28 && rect.height > 0 && rect.left >= -1 && rect.right >= -1,
        `${width}×${height} ${JSON.stringify(rect)}`);
    }
  }
});
