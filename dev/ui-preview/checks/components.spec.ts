// 审计和截图使用文件附件，避免把完整证据嵌入汇总 JSON。
import { test, expect, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";

async function attachJSON(info: TestInfo, name: string, value: object) {
  const path = info.outputPath(`${name}.json`);
  await writeFile(path, JSON.stringify(value));
  await info.attach(name, { path, contentType: "application/json" });
}

for (const language of ["en", "zh_CN"]) for (const theme of ["light", "dark"]) {
  test(`tokens locale ${language} ${theme}`, async ({ page }, info) => {
    for (const width of [320, 390, 680, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/?frame=1&language=${language}&theme=${theme}&state=long`);
      await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
      const root = page.locator("[data-bl2-root]").first();
      await expect(root).toHaveAttribute("lang", language.replace("_", "-"));
      await expect(root).toHaveCSS("background-color", theme === "light" ? "rgb(232, 238, 243)" : "rgb(10, 14, 20)");
      await expect(page.getByTestId("page-title")).toHaveCSS("font-size", "32px");
      await expect(page.locator('[data-bl2-type="body"]').first()).toHaveCSS("font-size", "14px");
      const tracking = await page.locator('[data-bl2-type="meta"]').first().evaluate((node) => getComputedStyle(node).letterSpacing);
      expect(tracking).toBe(language === "en" ? "0.88px" : "normal");
      await expect(page.locator('[data-bl2-type="headline-lg"][lang="ja"]')).toHaveCSS("letter-spacing", "normal");
      await expect(page.getByTestId("page-surface")).toHaveCSS("border-radius", "12px");
      await expect(page.locator('[data-density="target"]')).toHaveCSS("min-height", "44px");
      await expect(page.locator('[data-density="select"]')).toHaveCSS("min-height", "36px");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.getByTestId("page-video")).toHaveAttribute("data-bl2-theme", "dark");
      const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      await attachJSON(info, `axe-${width}`, report);
      expect(report.violations).toEqual([]);
      if (width === 390) {
        const path = info.outputPath("s2-gallery.png");
        await page.screenshot({ path, fullPage: true });
        await info.attach("s2-gallery", { path, contentType: "image/png" });
      }
    }
  });
}

test("theme explicit priority and live auto OS changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/?frame=1&theme=auto");
  const root = page.locator("[data-bl2-root]").first();
  await expect(root).toHaveAttribute("data-bl2-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-bl2-theme", "dark");
  await page.goto("/?frame=1&theme=light");
  await expect(root).toHaveAttribute("data-bl2-theme", "light");
  await expect(page.getByTestId("page-video")).toHaveAttribute("data-bl2-theme", "dark");
  await page.goto("/?theme=dark");
  await page.getByRole("combobox", { name: "Theme", exact: true }).selectOption("light");
  await expect(root).toHaveAttribute("data-bl2-theme", "light");
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
});

test("locale live change keeps font registration and real iframe widths", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-bl2-root]").first()).toHaveAttribute("lang", "en");
  for (const width of [320, 390, 680, 1280]) {
    await page.getByRole("combobox", { name: "Viewport", exact: true }).selectOption(String(width));
    await expect(page.frameLocator("iframe").getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
    expect(await page.locator("iframe").evaluate((node) => node instanceof HTMLIFrameElement ? node.contentWindow?.innerWidth : null)).toBe(width);
  }
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh_CN");
  await expect(page.locator("[data-bl2-root]").first()).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByRole("combobox", { name: "界面语言", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter((face) => face.family.includes("Bl2 Geist Mono") && face.status === "loaded").length)).toBe(2);
  await expect.poll(() => page.evaluate(() => Array.from(document.fonts).filter((face) => face.family.includes("Bl2 Plus Jakarta Sans") && face.status === "loaded").length)).toBe(2);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
});

test("shadow-isolation themes, probes, portals and host pollution", async ({ page }) => {
  await page.goto("/?frame=1&theme=light&language=zh_CN");
  await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByTestId("shadow-report")).toContainText('"portalInRoot":true');
  const before = await page.getByTestId("shadow-report").textContent();
  await page.addStyleTag({ content: 'html { color-scheme:light; --bl2-fg:red; --bl2-surface:pink; --bl2-font-sans:monospace; } [data-mode] { --bl2-ref-cream:red; --bl2-ref-font-sans:serif; --bl2-ref-body-size:32px; } button { background:red!important; color:lime!important; font:32px serif!important; }' });
  await page.evaluate(() => {
    const sample = document.createElement("button"); sample.id = "host-control"; sample.textContent = "Host"; document.querySelector('[data-mode="closed"]')?.before(sample);
  });
  await expect(page.locator("#host-control")).toHaveCSS("font-size", "32px");
  await page.locator('[data-mode="open"] [data-instance="real"]').getByRole("button", { name: "增加", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("shadow-count")).toHaveText("1");
  const after = JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]") as { real: object; probe: object; probeInert: boolean; probeHidden: string; uniqueIds: boolean; closed: boolean; mode: string }[];
  const original = JSON.parse(before || "[]") as { real: object }[];
  for (const [index, entry] of after.entries()) {
    expect(entry.real).toEqual(original[index]!.real);
    expect(entry.real).toEqual(entry.probe);
    expect(entry.probeInert).toBe(true); expect(entry.probeHidden).toBe("true");
    expect(entry.closed).toBe(entry.mode === "closed");
    expect(entry.uniqueIds).toBe(true);
  }
  // 真键盘从宿主进入 closed 根；probe 不占 Tab 停靠点。
  await page.locator("#host-control").focus();
  await page.keyboard.press("Tab");
  await page.evaluate(() => {
    document.body.dataset.hostKeys = "0";
    window.addEventListener("keydown", () => { document.body.dataset.hostKeys = String(Number(document.body.dataset.hostKeys) + 1); });
  });
  await page.keyboard.press("Space");
  await expect(page.getByTestId("shadow-count")).toHaveText("2");
  await expect(page.locator('[data-mode="closed"]')).toHaveAttribute("data-active", "true");
  await expect(page.locator("#host-control")).toHaveCSS("background-color", "rgb(255, 0, 0)");
  expect(await page.locator("body").getAttribute("data-host-keys")).toBe("0");
});

test("fonts local sources, actual faces and no WAN dependency", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => { if (request.resourceType() === "font") requests.push(request.url()); });
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.goto("/?frame=1");
  await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
  await expect(page.getByTestId("font-status")).toHaveAttribute("data-loaded", "4");
  const fonts = await page.evaluate(() => Array.from(document.fonts).map((face) => ({ family: face.family.replaceAll('"', ''), weight: face.weight, status: face.status })));
  expect(fonts).toEqual(expect.arrayContaining([
    { family: "Bl2 Geist Mono", weight: "400", status: "loaded" }, { family: "Bl2 Geist Mono", weight: "500", status: "loaded" },
    { family: "Bl2 Plus Jakarta Sans", weight: "500", status: "loaded" }, { family: "Bl2 Plus Jakarta Sans", weight: "700", status: "loaded" },
  ]));
  expect(await page.evaluate(() => document.fonts.check('400 12px "Bl2 Geist Mono"', "endpoint/model") && document.fonts.check('500 11px "Bl2 Geist Mono"', "01 SUBTITLES") && document.fonts.check('500 14px "Bl2 Plus Jakarta Sans"', "Understand foreign-language video") && document.fonts.check('700 32px "Bl2 Plus Jakarta Sans"', "Development preview"))).toBe(true);
  expect(requests).toHaveLength(4);
  for (const url of requests) { expect(new URL(url).origin).toBe("http://127.0.0.1:5174"); expect(url).toMatch(/(?:geist-mono-(?:400|500)|plus-jakarta-sans-(?:500|700)).*woff2/); }
  await expect(page.getByTestId("page-title")).toHaveCSS("font-family", /Bl2 Plus Jakarta Sans/);
  await expect(page.getByTestId("page-title")).toHaveCSS("font-weight", "700");
  await expect(page.locator('[data-bl2-type="body"]').first()).toHaveCSS("font-weight", "500");
});

test("fonts explicit fallback and failed local font are distinct", async ({ page }) => {
  await page.goto("/?frame=1&fonts=fallback");
  await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "fallback");
  expect(await page.evaluate(() => Array.from(document.fonts).length)).toBe(0);
  await page.route("**/*", (route) => route.request().resourceType() === "font" ? route.abort() : route.continue());
  await page.goto("/?frame=1&fonts=local");
  await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "failed");
});

test("theme shadow disabled sample and release-boundary independent document", async ({ page }) => {
  await page.goto("/?frame=1&state=disabled");
  await expect(page.locator('[data-mode="open"] [data-instance="real"]').getByRole("button", { name: "Increment", exact: true })).toBeDisabled();
  await page.goto("/");
  await expect(page.locator("[data-bilayer-ui-preview-only]")).toBeVisible();
});

test("tokens semantic contrast on paper, night and bright video", async ({ page }, info) => {
  for (const theme of ["light", "dark"]) {
    await page.goto(`/?frame=1&theme=${theme}`);
    await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
    const measurements = await page.evaluate(() => {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas required to resolve CSS colors");
      function rgba(value: string) {
        context!.clearRect(0, 0, 1, 1); context!.fillStyle = value; context!.fillRect(0, 0, 1, 1);
        const bytes = context!.getImageData(0, 0, 1, 1).data;
        return [bytes[0]! / 255, bytes[1]! / 255, bytes[2]! / 255, bytes[3]! / 255] as const;
      }
      function blend(color: readonly [number, number, number, number], background: readonly [number, number, number]) {
        return [color[0] * color[3] + background[0] * (1 - color[3]), color[1] * color[3] + background[1] * (1 - color[3]), color[2] * color[3] + background[2] * (1 - color[3])] as const;
      }
      const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      const luminance = (rgb: readonly [number, number, number]) => linear(rgb[0]) * .2126 + linear(rgb[1]) * .7152 + linear(rgb[2]) * .0722;
      return Array.from(document.querySelectorAll<HTMLElement>("[data-bl2-root]")).flatMap((root) => {
        const pairs = [["fg", "surface"], ["muted", "surface"], ["action-fg", "surface"], ["control-border", "surface"], ["action-on", "action"], ["status-success-fg", "status-success-soft"], ["status-warning-fg", "status-warning-soft"], ["status-error-fg", "status-error-soft"]] as const;
        return pairs.flatMap(([foreground, background]) => [0, .5, 1].map((backdrop) => {
          const sample = document.createElement("span"); sample.style.color = `var(--bl2-${foreground})`; sample.style.background = `var(--bl2-${background})`; root.append(sample);
          const css = getComputedStyle(sample);
          const bg = blend(rgba(css.backgroundColor), [backdrop, backdrop, backdrop]); const fg = blend(rgba(css.color), bg);
          const a = luminance(fg), b = luminance(bg); sample.remove();
          return { surface: root.dataset.bl2Surface, theme: root.dataset.bl2Theme, foreground, backdrop, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
        }));
      });
    });
    await attachJSON(info, `contrast-${theme}`, measurements);
    for (const result of measurements) expect(result.contrast, JSON.stringify(result)).toBeGreaterThanOrEqual(result.foreground === "control-border" ? 3 : 4.5);
  }
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`switch preserves its thumb and checked state with motion ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto("/?frame=1&language=en");
    const toggle = page.getByTestId("controls").getByRole("switch", { name: "Enable subtitles" });
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const thumb = toggle.locator(".bl2-switch-thumb");
    const originalToggle = await toggle.elementHandle();
    const originalThumb = await thumb.elementHandle();
    if (!originalToggle || !originalThumb) throw new Error("Switch and thumb must be mounted");
    for (const checked of [true, false]) {
      // Flush Vue and seek the browser's real transition in the same task as the click.
      const frame = await toggle.evaluate(async (button) => {
        const knob = button.querySelector<HTMLElement>(".bl2-switch-thumb")!;
        const before = knob.getBoundingClientRect().left;
        (button as HTMLElement).click();
        await Promise.resolve();
        const current = button.querySelector<HTMLElement>(".bl2-switch-thumb")!;
        current.getBoundingClientRect();
        const slide = current.getAnimations().find((animation) =>
          (animation.effect as KeyframeEffect | null)?.getKeyframes().some((frame) =>
            "translate" in frame || "transform" in frame));
        if (!slide) return { before, midpoint: null, after: current.getBoundingClientRect().left };
        slide.pause();
        slide.currentTime = Number(slide.effect!.getComputedTiming().activeDuration) / 2;
        const midpoint = current.getBoundingClientRect().left;
        slide.finish();
        return { before, midpoint, after: current.getBoundingClientRect().left };
      });
      await expect(toggle).toHaveAttribute("aria-checked", String(checked));
      await expect(toggle).toBeVisible();
      expect(await toggle.evaluate((node, initial) => node === initial, originalToggle)).toBe(true);
      expect(await thumb.evaluate((node, initial) => node === initial, originalThumb)).toBe(true);
      expect((frame.after - frame.before) * (checked ? 1 : -1)).toBeGreaterThan(1);
      if (reducedMotion === "reduce") {
        expect(frame.midpoint).toBeNull();
      } else {
        expect(frame.midpoint).not.toBeNull();
        expect(frame.midpoint!).toBeGreaterThan(Math.min(frame.before, frame.after));
        expect(frame.midpoint!).toBeLessThan(Math.max(frame.before, frame.after));
      }
    }
    await originalThumb.dispose();
    await originalToggle.dispose();
  });
}

test("controls fields editing, busy guard and password selection", async ({ page }) => {
  await page.goto("/?frame=1");
  const controls = page.getByTestId("controls");
  await controls.getByRole("button", { name: "Apply", exact: true }).first().click();
  await expect(controls.getByTestId("button-count")).toHaveText("1");
  const endpoint = controls.getByRole("textbox", { name: "Endpoint", exact: true });
  await endpoint.fill("https://example.invalid/changed");
  await expect(endpoint).toHaveValue("https://example.invalid/changed");
  await expect(controls.getByRole("textbox", { name: "Read-only model" })).toHaveAttribute("readonly", "");
  const secret = controls.getByLabel("API key", { exact: true });
  await secret.focus();
  await secret.evaluate((node) => { if (node instanceof HTMLInputElement) node.setSelectionRange(2, 8); });
  await controls.getByRole("button", { name: "Show key" }).click();
  await expect(secret).toHaveAttribute("type", "text");
  await expect(secret).toBeFocused();
  expect(await secret.evaluate((node) => node instanceof HTMLInputElement ? [node.selectionStart, node.selectionEnd] : [])).toEqual([2, 8]);
  await controls.getByRole("button", { name: "Hide key" }).click();
  await expect(secret).toHaveAttribute("type", "password");
  await controls.getByRole("button", { name: "Save", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(controls.getByRole("button", { name: "Saving…" })).toHaveAttribute("aria-busy", "true");
});

test("fields error association and disabled controls", async ({ page }) => {
  await page.goto("/?frame=1&state=error");
  const endpoint = page.getByTestId("controls").getByRole("textbox", { name: "Endpoint", exact: true });
  await expect(endpoint).toHaveAttribute("aria-invalid", "true");
  await expect(endpoint).toHaveAccessibleDescription(/Enter the provider endpoint.*Enter a valid endpoint/);
  await page.goto("/?frame=1&state=disabled");
  await expect(page.getByTestId("controls").getByRole("textbox", { name: "Endpoint", exact: true })).toBeDisabled();
  await expect(page.getByTestId("controls").getByRole("button", { name: "Apply", exact: true }).first()).toBeDisabled();
  await expect(page.getByTestId("controls").getByTestId("button-count")).toHaveText("0");
});

test("selection keyboard, disabled options and independent edit actions", async ({ page }) => {
  test.setTimeout(15000);
  await page.goto("/?frame=1");
  const controls = page.getByTestId("controls");
  const toggle = controls.getByRole("switch", { name: "Enable subtitles" });
  await toggle.focus(); await page.keyboard.press("Space"); await expect(toggle).toBeChecked();
  const remember = controls.getByRole("checkbox", { name: "Remember this choice" });
  await remember.click(); await expect(remember).toBeChecked();
  const segments = controls.getByRole("radiogroup", { name: "Second subtitle default" });
  await segments.getByRole("radio", { name: "Auto", exact: true }).focus();
  await page.keyboard.press("ArrowRight", { delay: 50 });
  await expect(segments.getByRole("radio", { name: "Off", exact: true })).toBeChecked();
  await page.keyboard.press("Space");
  await expect(segments.getByRole("radio", { checked: true })).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(controls.getByRole("radiogroup", { name: "Current service" }).getByRole("radio", { name: "OpenAI", exact: true })).toBeFocused();
  const group = controls.getByRole("radiogroup", { name: "Current service" });
  await controls.getByRole("button", { name: "Edit DeepSeek" }).click();
  await expect(group.getByRole("radio", { name: "OpenAI", exact: true })).toBeChecked();
  await group.getByRole("radio", { name: "DeepSeek", exact: true }).click();
  await expect(group.getByRole("radio", { name: "DeepSeek", exact: true })).toBeChecked();
  await expect(group.getByRole("radio", { name: "Ollama", exact: true })).toBeDisabled();
  await expect(controls.getByTestId("selection-values")).toHaveText("true|true||off|deepseek|1");
  await page.goto("/?frame=1&state=disabled");
  await expect(controls.getByRole("switch")).toBeDisabled();
  await expect(controls.getByRole("checkbox")).toBeDisabled();
  await expect(controls.getByRole("combobox")).toBeDisabled();
  await expect(controls.getByTestId("selection-values")).toHaveText("false|false||auto|openai|0");
});

test("selection select-portal typeahead, selection, escape and focus restore", async ({ page }) => {
  test.setTimeout(15000);
  await page.goto("/?frame=1&theme=dark");
  const select = page.getByTestId("controls").getByRole("combobox", { name: "My language" });
  await expect(select).toContainText("Choose a language");
  await select.focus(); await page.keyboard.press("Space");
  const list = page.getByRole("listbox");
  await expect(list).toBeVisible();
  await expect(page.getByTestId("controls").locator('.control-actions')).toHaveAttribute("inert", "");
  expect(await list.evaluate((node) => !!node.closest('[data-bl2-root] [data-bl2-portal]'))).toBe(true);
  await expect(list.getByRole("option", { name: "Unavailable" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("c"); await page.keyboard.press("Enter");
  await expect(select).toContainText("Chinese (Simplified)");
  await expect(select).toBeFocused();
  await page.keyboard.press("Enter"); await expect(list).toBeVisible();
  await page.keyboard.press("Escape"); await expect(list).toBeHidden(); await expect(select).toBeFocused();
  await expect(page.getByTestId("controls").locator('.control-actions')).not.toHaveAttribute("inert", "");
});

test("select-portal open shadow and real closed keyboard", async ({ page }) => {
  test.setTimeout(15000);
  await page.goto("/?frame=1");
  const open = page.locator('[data-mode="open"] [data-instance="real"]');
  const select = open.getByRole("combobox", { name: "My language" });
  await select.focus(); await page.keyboard.press("Space");
  await expect(open.getByRole("listbox")).toBeVisible();
  await expect(open.locator('[data-reka-select-viewport]')).toHaveCSS("overflow-y", "visible");
  await expect(open.getByRole("option", { name: "English", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown", { delay: 50 });
  await expect(open.getByRole("option", { name: "Chinese (Simplified)", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(select).toContainText("Chinese (Simplified)");
  await page.evaluate(() => {
    const sentinel = document.createElement("button"); sentinel.id = "closed-start"; sentinel.textContent = "Start";
    document.querySelector('[data-mode="closed"]')?.before(sentinel);
  });
  await page.locator("#closed-start").focus();
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Space");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.selectInRoot).toBe(true);
  await page.keyboard.press("End", { delay: 50 }); await page.keyboard.press("Enter");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.selected).toContain("Chinese (Simplified)");
  await page.keyboard.press("Enter");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.selectInRoot).toBe(true);
  await page.keyboard.press("Home"); await page.keyboard.press("ArrowUp");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.activeText).toContain("English");
  await page.keyboard.press("End"); await page.keyboard.press("End"); await page.keyboard.press("ArrowDown");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.activeText).toContain("Chinese (Simplified)");
  await page.keyboard.press("Escape");
  await expect.poll(async () => JSON.parse((await page.getByTestId("shadow-report").textContent()) || "[]")[0]?.activeRole).toBe("combobox");
});

test("slider decimal keyboard boundaries, dragging and reduced-motion placement", async ({ page }) => {
  await page.goto("/?frame=1");
  const controls = page.getByTestId("controls");
  const slider = controls.getByRole("slider", { name: "Subtitle opacity" });
  await expect(slider).toHaveAttribute("aria-valuetext", "50%");
  await slider.focus(); await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "1");
  await page.keyboard.press("ArrowRight"); await expect(slider).toHaveAttribute("aria-valuenow", "1");
  await page.keyboard.press("Home"); await page.keyboard.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("ArrowRight"); await expect(slider).toHaveAttribute("aria-valuenow", "0.1");
  await expect(slider).toHaveAttribute("aria-valuetext", "10%");
  const track = controls.locator('[data-bl2-part="slider"]');
  const box = await track.boundingBox();
  if (!box) throw new Error("Slider geometry unavailable");
  await page.mouse.move(box.x + box.width * .1, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .8, box.y + box.height / 2, { steps: 8 }); await page.mouse.up();
  expect(Number(await slider.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(.7);
  await slider.focus(); await page.keyboard.press("Home");
  const thumb = await slider.boundingBox();
  if (!thumb) throw new Error("Slider thumb geometry unavailable");
  // PA-04：thumb 自身 16px 视觉尺寸，thumbAlignment=overflow 让中心点落在轨道两端。
  const startCenter = thumb.x + thumb.width / 2;
  expect(startCenter).toBeGreaterThanOrEqual(box.x - 1);
  expect(startCenter).toBeLessThanOrEqual(box.x + 1);
  await page.keyboard.press("End");
  const end = await slider.boundingBox();
  if (!end) throw new Error("Slider thumb end geometry unavailable");
  const endCenter = end.x + end.width / 2;
  expect(endCenter).toBeGreaterThanOrEqual(box.x + box.width - 1);
  expect(endCenter).toBeLessThanOrEqual(box.x + box.width + 1);
  await page.goto("/?frame=1&state=disabled");
  await expect(slider).toHaveAttribute("aria-disabled", "true");
  await expect(slider).not.toHaveAttribute("tabindex", "0");
});

test("stepper decimal limits and native color commit boundary", async ({ page }) => {
  await page.goto("/?frame=1");
  const controls = page.getByTestId("controls");
  const group = controls.getByRole("group", { name: "Timing offset" });
  const plus = group.getByRole("button", { name: "Timing offset: Increase" });
  const minus = group.getByRole("button", { name: "Timing offset: Decrease" });
  await plus.click(); await expect(group.locator("output")).toHaveText("0.1 s");
  await plus.click(); await expect(group.locator("output")).toHaveText("0.2 s"); await expect(plus).toBeDisabled();
  for (let index = 0; index < 4; index++) await minus.click();
  await expect(group.locator("output")).toHaveText("-0.2 s"); await expect(minus).toBeDisabled();
  const color = controls.getByLabel("Subtitle color", { exact: true });
  await color.evaluate((node) => { if (node instanceof HTMLInputElement) { node.value = "#112233"; node.dispatchEvent(new Event("input", { bubbles: true })); } });
  await expect(controls.getByTestId("numeric-values")).toHaveText("0.5|-0.2|#e9c77a|0");
  await color.evaluate((node) => node.dispatchEvent(new Event("change", { bubbles: true })));
  await expect(controls.getByTestId("numeric-values")).toHaveText("0.5|-0.2|#112233|1");
  await page.goto("/?frame=1&state=disabled");
  await expect(plus).toBeDisabled(); await expect(minus).toBeDisabled(); await expect(color).toBeDisabled();
});

test("controls asChild keeps link semantics and blocks disabled activation", async ({ page }) => {
  await page.goto("/?frame=1");
  const controls = page.getByTestId("controls");
  const link = controls.getByRole("link", { name: "Open details", exact: true });
  await link.focus(); await page.keyboard.press("Enter");
  await expect(controls.getByTestId("button-count")).toHaveText("1");
  await page.goto("/?frame=1&state=disabled");
  await expect(link).toHaveAttribute("aria-disabled", "true");
  await link.evaluate((node) => { if (node instanceof HTMLElement) node.click(); });
  await expect(controls.getByTestId("button-count")).toHaveText("0");
});

for (const language of ["en", "zh_CN"]) for (const theme of ["light", "dark"]) {
  test(`controls fields accessibility geometry ${language} ${theme}`, async ({ page }, info) => {
    test.setTimeout(180000);
    const audits = [];
    const cases = [320, 390, 680, 1280].flatMap((width) => ["default", "long", "disabled", "error"].map((state) => ({ width, state })));
    for (const scenario of cases) {
      await page.setViewportSize({ width: scenario.width, height: 900 });
      await page.goto(`/?frame=1&language=${language}&theme=${theme}&state=${scenario.state}`);
      await expect(page.getByTestId("font-status")).toHaveAttribute("data-status", "loaded");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const [surface, minimum] of [["controls", 44], ["video-controls", 24]] as const) {
        const controls = page.getByTestId(surface);
        const targets = await controls.locator('button, a[href], input:not([type="hidden"]), textarea, [role="slider"]').evaluateAll((nodes) => nodes.map((node) => {
          const box = node.getBoundingClientRect();
          // PA-04：滑杆 thumb 以 ::before 扩展 44px 命中区，测量有效命中盒而不是视觉盒。
          const hit = node.matches('[data-bl2-part="slider-thumb"]') ? getComputedStyle(node, "::before") : null;
          return { name: node.getAttribute("aria-label") || node.getAttribute("data-bl2-part") || node.tagName, x: box.x, y: box.y, width: box.width, height: box.height, hitWidth: Math.max(box.width, hit ? parseFloat(hit.width) || 0 : 0), hitHeight: Math.max(box.height, hit ? parseFloat(hit.height) || 0 : 0) };
        }).filter((box) => box.width && box.height));
        for (const target of targets) {
          expect(target.hitWidth, JSON.stringify(target)).toBeGreaterThanOrEqual(minimum - .01);
          expect(target.hitHeight, JSON.stringify(target)).toBeGreaterThanOrEqual(minimum - .01);
        }
        for (const [index, a] of targets.entries()) for (const b of targets.slice(index + 1)) {
          const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          expect(overlapX > 1 && overlapY > 1, `overlap: ${JSON.stringify([a, b])}`).toBe(false);
        }
        if (scenario.state === "error") {
          for (const invalid of await controls.locator('[aria-invalid="true"]').all()) {
            const ids = (await invalid.getAttribute("aria-describedby"))?.split(" ") || [];
            expect(ids.length).toBeGreaterThan(0);
            for (const id of ids) await expect(page.locator(`[id="${id}"]`)).toBeVisible();
          }
        }
      }
      const audit = await new AxeBuilder({ page }).include('[data-testid="controls"]').include('[data-testid="video-controls"]').include('[data-mode="open"]').withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      audits.push({ scenario, violations: audit.violations, incomplete: audit.incomplete });
      await attachJSON(info, `axe-s3-${scenario.width}-${scenario.state}`, audit);
      expect(audit.violations).toEqual([]);
      expect(audit.incomplete.filter((rule) => rule.id !== "color-contrast").map((rule) => rule.id)).toEqual([]);
      if (scenario.state === "default" || scenario.state === "error") {
        const select = page.getByTestId("controls").getByRole("combobox");
        await select.focus(); await page.keyboard.press("Enter");
        await expect(page.getByRole("listbox")).toBeVisible();
        const opened = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        audits.push({ scenario: { ...scenario, state: `${scenario.state}-open` }, violations: opened.violations, incomplete: opened.incomplete });
        expect(opened.violations).toEqual([]);
        expect(opened.incomplete.filter((rule) => rule.id !== "color-contrast").map((rule) => rule.id)).toEqual([]);
        await page.keyboard.press("Escape");
      }
    }
    await attachJSON(info, "s3-audit-summary", audits);
    const path = info.outputPath("s3-controls.png");
    await page.getByTestId("controls").screenshot({ path });
    await info.attach("s3-controls", { path, contentType: "image/png" });
  });
}

test("controls 200 percent zoom and larger text stays reachable", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 900 });
  await page.goto("/?frame=1&state=long");
  await page.addStyleTag({ content: 'body { zoom: 2; } [data-testid="controls"] :is(button, a, input, textarea, label, p) { font-size: 20px; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const controls = page.getByTestId("controls");
  await controls.getByRole("button", { name: "Timing offset: Increase" }).click();
  await expect(controls.getByTestId("numeric-values")).toHaveText("0.5|0.1|#e9c77a|0");
});

for (const language of ["en", "zh_CN"]) for (const theme of ["light", "dark"]) {
  test(`dialog tooltip disclosure tabs notice confirm ${language} ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 480 });
    await page.goto(`/?frame=1&language=${language}&theme=${theme}`);
    const examples = page.getByTestId("surface-examples").first();
    const trigger = examples.getByTestId("dialog-trigger");
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName(language === "en" ? "Connect a service" : "连接服务");
    await expect(dialog).toHaveAccessibleDescription(language === "en" ? "Development fixture: no provider requests are sent." : "开发样本：不会发送服务商请求。");
    expect(await dialog.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    for (let index = 0; index < 8; index++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    }
    const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    await attachJSON(info, "s4-dialog-axe", report);
    expect(report.violations).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    const disclosure = examples.getByRole("button", { name: language === "en" ? "Advanced details" : "高级详情", exact: true });
    await expect(examples.getByTestId("disclosed-action")).toBeHidden();
    await disclosure.click();
    await expect(examples.getByTestId("disclosed-action")).toBeVisible();
    await disclosure.click();
    await page.keyboard.press("Tab");
    const tabs = examples.getByRole("tab");
    await expect(tabs.first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(examples.getByTestId("json-panel")).toBeVisible();
    await page.keyboard.press("Home");
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await expect(tabs.nth(2)).toBeDisabled();
    await examples.getByTestId("tooltip-trigger").focus();
    await expect(page.getByRole("tooltip")).toBeVisible();
    expect(await page.getByRole("tooltip").locator("button, a, input, [tabindex]").count()).toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    await examples.getByTestId("confirm-trigger").click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toBeVisible();
    const cancel = confirmation.getByRole("button", { name: language === "en" ? "Cancel" : "取消", exact: true });
    await expect(cancel).toBeFocused();
    const confirm = confirmation.getByRole("button", {
      name: language === "en" ? "Clear records" : "清除记录", exact: true,
    });
    await confirm.click();
    await expect(examples.getByTestId("confirm-attempts")).toHaveText("1");
    await expect(confirmation.getByRole("alert")).toContainText(language === "en"
      ? "Synthetic failure. Records were kept; try again."
      : "模拟失败，记录已保留，可以重试。");
    await confirm.click();
    await expect(examples.getByTestId("confirm-attempts")).toHaveText("2");
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(examples.getByTestId("confirm-trigger")).toBeFocused();
    await examples.getByRole("button", { name: language === "en" ? "Run synthetic check" : "运行模拟检查", exact: true }).click();
    await expect(examples.locator('[data-bl2-part="notice"] [role="status"]')).toContainText(language === "en" ? "Synthetic configuration checked." : "合成配置检查完成。");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const path = info.outputPath("s4-surfaces.png");
    await page.screenshot({ path, fullPage: true });
    await info.attach("s4-surfaces", { path, contentType: "image/png" });
  });
}

test("dialog disclosure confirm disabled and narrow surfaces", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/?frame=1&state=disabled");
  const examples = page.getByTestId("surface-examples").first();
  await expect(examples.getByTestId("dialog-trigger")).toBeDisabled();
  await expect(examples.getByRole("button", { name: "Advanced details", exact: true })).toBeDisabled();
  await expect(examples.getByRole("button", { name: "Clear synthetic records", exact: true })).toBeDisabled();
  await expect(examples.getByTestId("confirm-attempts")).toHaveText("0");
  await expect(examples.getByTestId("disclosed-action")).toBeHidden();
  for (const width of [320, 390, 680, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/?frame=1&state=long&language=zh_CN&theme=dark");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const video = page.getByTestId("page-video").getByTestId("surface-examples");
    expect(await video.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(true);
  }
});

test("tooltip same-root open and closed shadow keyboard", async ({ page }) => {
  await page.goto("/?frame=1");
  await expect(page.getByTestId("shadow-report")).toContainText('"portalInRoot":true');
  await page.evaluate(() => {
    const anchor = document.createElement("button"); anchor.id = "tooltip-anchor"; anchor.textContent = "Anchor";
    document.querySelector('[data-mode="closed"]')?.before(anchor);
  });
  await page.locator("#tooltip-anchor").focus();
  for (let index = 0; index < 4; index++) await page.keyboard.press("Tab");
  await expect.poll(async () => {
    const entries = JSON.parse(await page.getByTestId("shadow-report").textContent() || "[]") as { mode: string; tooltipInRoot: boolean }[];
    return entries.find((entry) => entry.mode === "closed")?.tooltipInRoot;
  }).toBe(true);
  await page.keyboard.press("Escape");
  await expect.poll(async () => {
    const entries = JSON.parse(await page.getByTestId("shadow-report").textContent() || "[]") as { mode: string; tooltipInRoot: boolean }[];
    return entries.find((entry) => entry.mode === "closed")?.tooltipInRoot;
  }).toBe(false);
  await page.locator('[data-mode="open"] [data-instance="real"] [data-shadow-tooltip]').focus();
  await expect(page.locator('[data-mode="open"] [data-instance="real"] [data-bl2-portal] [role="tooltip"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-mode="open"] [role="tooltip"]')).toBeHidden();
});

test('video C3-C6 H1 actions and polite messages never steal focus', async ({ page }) => {
  await page.goto('/?frame=1');
  const scene = (name: string) => page.locator(`[data-scene="${name}"]`);
  await expect(page.getByTestId('controls').getByRole('slider', { name: 'Subtitle opacity' })).toBeVisible();
  for (const [id, label, value] of [['C3','Connect','C3:connect'], ['C4','Use AI translation','C4:ai'], ['C5','Retry','C5:retry'], ['C6','Select','C6:expand'], ['H1','Change','H1:change']]) {
    await scene(id).getByRole('button', { name: label, exact: true }).click();
    await expect(page.getByTestId('video-event')).toHaveText(value);
  }
  await expect(scene('C5').getByRole('status')).not.toContainText('Retry');
  await expect(scene('C4').getByRole('status')).not.toContainText('Use AI translation');
  await scene('H1').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(scene('H1').locator('.bl2-prompt')).toHaveCount(0);
  await page.getByTestId('video-reset-prompts').focus();
  await page.keyboard.press('Enter');
  await expect(scene('H1').locator('.bl2-prompt')).toBeVisible();
  await expect(page.getByTestId('video-reset-prompts')).toBeFocused();
  const anchor = page.getByTestId('video-background');
  await anchor.focus();
  await anchor.selectOption('bright');
  await expect(anchor).toBeFocused();
  await expect(scene('C3').getByRole('status')).toBeVisible();
});

test('video 480 639 640 short bright dark long English geometry and density', async ({ page }) => {
  for (const width of [480, 639, 640]) {
    await page.setViewportSize({ width, height: 360 });
    await page.goto('/?frame=1&state=long');
    for (const background of ['bright', 'dark']) {
      await page.getByTestId('video-background').selectOption(background);
      await page.getByTestId('video-short').check();
      const panel = page.locator('[data-scene="V5"] .bl2-video-panel');
      await expect(panel).toHaveCSS('width', '240px');
      await expect(panel).toHaveCSS('overflow-y', 'visible');
      expect(await panel.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
      await expect(panel.getByRole('button', { name: 'Main subtitles Japanese', exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Second subtitles AI translation → Chinese', exact: true }).click();
      await expect(panel.getByRole('radio', { name: 'Off', exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(panel.getByRole('button', { name: 'Increase timing offset', exact: true })).toBeVisible();
      const rectangles = await page.locator('[data-scene="C3"] button').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }));
      for (const rect of rectangles) { expect(rect.width).toBeGreaterThanOrEqual(24); expect(rect.height).toBeGreaterThanOrEqual(24); }
      for (let left = 0; left < rectangles.length; left++) for (let right = left + 1; right < rectangles.length; right++) {
        const a = rectangles[left]; const b = rectangles[right];
        expect(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.locator('[data-scene="C3"] .bl2-prompt-message')).toContainText('Additional translated content');
      await expect(page.locator('[data-scene="C5"] .bl2-pill-message')).toContainText('Additional translated content');
    }
    await page.getByTestId('video-short').uncheck();
    await expect(page.locator('[data-scene="V5"] .bl2-video-panel')).toHaveCSS('width', width < 640 ? '240px' : '320px');
  }
});

test('video AI needs-service operates while unavailable explains and skips keyboard', async ({ page }) => {
  await page.goto('/?frame=1');
  const ai = page.locator('[data-scene="AI"]');
  const connect = ai.locator('[data-availability="needs-service"]');
  const unavailable = ai.locator('[data-availability="unavailable"]');
  await expect(connect).toContainText('Needs a service');
  await expect(connect).toContainText('Connect');
  await expect(connect).toBeEnabled();
  await connect.focus(); await page.keyboard.press('Enter');
  await expect(page.getByTestId('video-event')).toHaveText('AI:connect');
  await expect(unavailable).toBeDisabled();
  await expect(unavailable).toContainText('Main subtitles are not text; translation is unavailable.');
  expect(await unavailable.getAttribute('aria-describedby')).toBeNull();
  await page.keyboard.press('Tab'); await expect(unavailable).not.toBeFocused();
});

test('video K1-K5 scrim cutouts next skip and V5 radio inset submenu', async ({ page }) => {
  await page.goto('/?frame=1');
  for (let index = 1; index <= 5; index++) {
    const scene = page.locator(`[data-scene="K${index}"]`);
    // BlCoachMark 挖孔按目标外扩 4px：160 + 8。
    await expect(scene.locator('mask rect').last()).toHaveAttribute('width', '168');
    await expect(scene.locator('.bl2-coach-ring')).toHaveCSS('border-top-width', '2px');
    await scene.getByRole('button', { name: index === 3 || index === 5 ? 'Done' : 'Next', exact: true }).click();
    await expect(page.getByTestId('video-event')).toHaveText(`K${index}:next`);
    await expect(scene.locator('.bl2-coach')).toHaveCount(0);
  }
  const panel = page.locator('[data-scene="V5"]');
  await expect(panel.locator('.bl2-video-inset')).toBeVisible();
  await panel.getByRole('radio', { name: 'AI translation → Chinese', exact: true }).focus();
  await page.keyboard.down('ArrowUp');
  await expect(panel.getByRole('radio', { name: 'Auto · Chinese', exact: true })).toBeChecked();
  await page.keyboard.up('ArrowUp');
  await expect(panel.locator('.bl2-video-inset')).toBeHidden();
  await panel.getByRole('button', { name: 'More More', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(panel.getByRole('radio', { name: 'Off', exact: true })).toBeVisible();
});

test('video reduced-motion removes shimmer and closed-shadow keyboard excludes measurement probe', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?frame=1');
  await expect(page.locator('.bl2-subtitle-shimmer')).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.bl2-subtitle-shimmer')).toHaveCSS('background-image', 'none');
  await expect(page.getByTestId('shadow-report')).toContainText('"probeInert":true');
  await expect(page.getByTestId('shadow-report')).toContainText('"probeHidden":"true"');
  await page.evaluate(() => { const anchor = document.createElement('button'); anchor.id = 'video-shadow-anchor'; anchor.textContent = 'Video anchor'; document.querySelector('[data-mode="closed"]')?.before(anchor); });
  await page.locator('#video-shadow-anchor').focus();
  for (let index = 0; index < 5; index++) await page.keyboard.press('Tab');
  await expect(page.getByTestId('shadow-report')).toContainText('Recover shadow video');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shadow-count')).toHaveText('1');
  const snapshot = await page.locator('[data-mode="open"] [data-instance="real"]').ariaSnapshot();
  expect(snapshot).toContain('Shadow video notice');
  const probeSnapshot = await page.locator('[data-mode="open"] [data-instance="probe"]').ariaSnapshot();
  expect(probeSnapshot).toBe('');
});

test('video normal hover focus press disabled error and coach skip states', async ({ page }) => {
  await page.goto('/?frame=1');
  const row = page.locator('[data-scene="AI"] [data-availability="needs-service"]');
  const normal = await row.evaluate(node => getComputedStyle(node).backgroundColor);
  await row.hover();
  await expect.poll(() => row.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(normal);
  await row.focus();
  await expect(row).toHaveCSS('outline-width', '2px');
  await expect(row).toHaveCSS('outline-style', 'solid');
  const box = await row.boundingBox();
  if (!box) throw new Error('Video action must have geometry');
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  expect(await row.evaluate(node => getComputedStyle(node).transform)).toBe('none');
  await page.mouse.up();
  await expect(page.locator('[data-scene="C5"] .bl2-pill')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('[data-scene="C5"] .bl2-pill-message')).toContainText('quota exceeded');
  await page.getByTestId('video-disabled').check();
  await expect(row).toBeDisabled();
  await expect(page.locator('[data-scene="C3"]').getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
  await expect(page.locator('[data-scene="C5"]').getByRole('button', { name: 'Retry' })).toBeDisabled();
  await expect(page.locator('[data-scene="K1"]').getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await page.getByTestId('video-disabled').uncheck();
  await page.locator('[data-scene="K1"]').getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.getByTestId('video-event')).toHaveText('K1:skip');
  await expect(page.locator('[data-scene="K1"] .bl2-coach')).toHaveCount(0);
});
