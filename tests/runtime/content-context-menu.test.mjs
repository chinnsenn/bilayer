import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, page } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const contextEvent = (clientX = 320, clientY = 260) => {
  const calls = { prevent: 0, stop: 0 };
  return {
    event: {
      clientX,
      clientY,
      preventDefault() { calls.prevent++; },
      stopPropagation() { calls.stop++; },
    },
    calls,
  };
};

function hitPrimary(p, text = "Hello.", secondary = "你好。") {
  p.result.context.overlayContextTarget = () => ({ role: "primary", text });
  p.result.context.overlayContextTexts = { primary: text, secondary };
}

for (const siteId of ["youtube", "netflix", "bilibili"]) test(`${siteId}: glossary add freezes the first subtitle and pauses a playing video`, async () => {
  const p = await page({ aiGlossaryEnabled: true, aiWaitForFirstSubtitle: false }, { siteId });
  if (siteId === "bilibili") { p.announceBilibili("99887766"); await p.advance(0); }
  hitPrimary(p, "Mira speaks.", "米拉说话。");
  p.events["doc:contextmenu"](contextEvent().event);
  const snapshot = p.result.context.contextMenuOpen.glossary;
  assert.equal(snapshot.sourceText, "Mira speaks.");
  p.result.context.overlayContextTexts = { primary: "Another cue", secondary: "另一句" };
  assert.equal(await p.result.context.contextMenuOptions.addGlossary(snapshot), true);
  assert.equal(p.video.paused, true);
});

for (const netflixKind of ["series", "standalone"]) test(`glossary drawer preserves the verified ${netflixKind} binding granularity`, async () => {
  const p = await page({ aiGlossaryEnabled: true, aiWaitForFirstSubtitle: false }, { siteId: "netflix" });
  const adapter = p.result.context.adapter;
  const original = adapter.mediaContext;
  adapter.mediaContext = (...args) => ({ ...original(...args), netflixId: netflixKind === "series" ? "80192098" : "42", netflixKind });
  await p.advance(500);
  assert.equal(await p.menuAction({ type: "openGlossary", intent: "view" }), true);
  const request = p.sends.filter(message => message.type === "BILAYER_OPEN_GLOSSARY").at(-1);
  assert.equal(request.target.mediaId, "netflix:42");
  assert.equal(request.target.netflixId, netflixKind === "series" ? "80192098" : "42");
  assert.equal(request.target.netflixKind, netflixKind);
});

test("glossary add is absent when disabled and rejects a stale media snapshot", async () => {
  const off = await page({ aiGlossaryEnabled: false }, { siteId: "youtube" });
  hitPrimary(off); off.events["doc:contextmenu"](contextEvent().event);
  assert.equal(off.result.context.contextMenuOpen.glossary, undefined);
  const p = await page({ aiGlossaryEnabled: true, aiWaitForFirstSubtitle: false }, { siteId: "youtube" });
  hitPrimary(p); p.events["doc:contextmenu"](contextEvent().event);
  const previous = p.result.context.contextMenuOpen.glossary;
  p.go("https://www.youtube.com/watch?v=zzzzzzzz"); await p.advance(500);
  assert.equal(await p.result.context.contextMenuOptions.addGlossary(previous), false);
});

test("right-clicking a subtitle prevents the native menu and opens Bilayer with both raw rows", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  const { event, calls } = contextEvent();
  p.events["doc:contextmenu"](event);
  assert.equal(calls.prevent, 1);
  assert.equal(calls.stop, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(p.result.context.contextMenuOpen)), {
    clientX: 320,
    clientY: 260,
    role: "primary",
    primary: "Hello.",
    secondary: "你好。",
    request: null,
  });
});

test("Adjust appearance closes the menu and enters direct edit for the clicked subtitle line", async () => {
  const p = await page({}, { siteId: "youtube" });
  p.result.context.overlayContextTarget = () => ({ role: "secondary", text: "你好。" });
  p.result.context.overlayContextTexts = { primary: "Hello.", secondary: "你好。" };
  p.events["doc:contextmenu"](contextEvent().event);
  assert.equal(p.result.context.contextMenuOpen.role, "secondary");

  p.result.context.contextMenuOptions.onAppearanceEdit(p.result.context.contextMenuOpen.role);
  assert.equal(p.stats.contextMenuCloses, 1);
  assert.equal(p.result.context.overlayEditMode.role, "secondary");
});

test("right-clicking anywhere else leaves the site menu untouched", async () => {
  const p = await page({}, { siteId: "youtube" });
  p.result.context.overlayContextTarget = () => null;
  const { event, calls } = contextEvent();
  p.events["doc:contextmenu"](event);
  assert.equal(calls.prevent, 0);
  assert.equal(calls.stop, 0);
  assert.equal(p.result.context.contextMenuOpen, undefined);
});

test("appearance edit mode reports no hit, so no Bilayer menu opens", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  p.result.context.overlayContextTarget = () => null;
  const { event, calls } = contextEvent();
  p.events["doc:contextmenu"](event);
  assert.equal(calls.prevent, 0);
  assert.equal(p.result.context.contextMenuOpen, undefined);
});

test("the request action sends the frozen non-secret association, not the current playback line", async () => {
  const calls = [];
  const p = await page({}, {
    siteId: "youtube",
    cueDiagnosticsHandler(message, callback) {
      calls.push(message);
      callback({ ok: true });
    },
  });
  p.result.context.overlayContextTarget = () => ({
    role: "primary",
    text: "同一句",
    request: { task: "translation", batchId: "block-a", cueId: "3", related: { task: "annotation", batchId: "ann-1", cueId: "a2" } },
  });
  p.result.context.overlayContextTexts = { primary: "同一句", secondary: "同一句" };
  p.events["doc:contextmenu"](contextEvent().event);
  assert.deepEqual(JSON.parse(JSON.stringify(p.result.context.contextMenuOpen.request)), {
    mediaId: p.result.context.contextMenuOpen.request.mediaId,
    contextKey: p.result.context.contextMenuOpen.request.contextKey,
    task: "translation",
    batchId: "block-a",
    cueId: "3",
    related: { task: "annotation", batchId: "ann-1", cueId: "a2" },
  });
  // 播放继续、换行或时间变化后点击仍用打开菜单时冻结的关联。
  p.video.currentTime = 99;
  p.result.context.overlayContextTarget = () => ({ role: "primary", text: "另一句", request: null });
  assert.equal(await p.result.context.contextMenuOptions.viewRequest(p.result.context.contextMenuOpen.request), "opened");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "BILAYER_OPEN_CUE_DIAGNOSTICS");
  assert.equal(calls[0].batchId, "block-a");
  assert.equal(calls[0].cueId, "3");
  assert.equal("request" in calls[0], false);
  assert.equal("response" in calls[0], false);
});

test("the menu copy port delegates to clipboard success and textarea fallback failure", async () => {
  const p = await page({}, { siteId: "youtube" });
  const context = p.result.context;
  const copy = context.contextMenuOptions.copy;
  let written = "";
  context.navigator.clipboard = {
    writeText(text) {
      written = text;
      return Promise.resolve();
    },
  };
  assert.equal(await copy("Hello."), true);
  assert.equal(written, "Hello.");

  context.navigator.clipboard = { writeText: () => Promise.reject(new Error("denied")) };
  context.document.createElement = () => ({
    value: "",
    style: {},
    setAttribute() {},
    focus() {},
    select() {},
    setSelectionRange() {},
    remove() {},
  });
  context.document.body = { appendChild() {}, removeChild() {} };
  context.document.execCommand = () => false;
  assert.equal(await copy("Hello."), false);
});

test("Escape and an outside pointer close the open menu", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  p.events["doc:contextmenu"](contextEvent().event);
  assert.equal(p.result.context.contextMenuOpen?.primary, "Hello.");

  p.events["doc:keydown"]({ key: "Escape", isComposing: false, preventDefault() {} });
  assert.equal(p.stats.contextMenuCloses, 1);

  p.events["doc:contextmenu"](contextEvent().event);
  p.events["doc:pointerdown"]({ target: {}, composedPath: () => [] });
  assert.equal(p.stats.contextMenuCloses, 2);
});

test("video play and route changes close the open menu", async () => {
  const p = await page({}, { siteId: "youtube" });
  hitPrimary(p);
  p.events["doc:contextmenu"](contextEvent().event);
  p.video.emit("play");
  assert.equal(p.stats.contextMenuCloses, 1);

  p.events["doc:contextmenu"](contextEvent().event);
  p.go("https://www.youtube.com/watch?v=zzzzzzzz");
  await p.advance(500);
  assert.equal(p.stats.contextMenuCloses, 2);
});

test("the keyboard menu intent uses the same frozen request path as the pointer", async () => {
  const p = await page({}, { siteId: "youtube" });
  p.result.context.overlayContextTexts = { primary: "Hello.", secondary: "你好。" };
  p.result.context.contextMenuHandler({
    role: "secondary",
    request: { task: "translation", batchId: "block-k", cueId: "9" },
    clientX: 120,
    clientY: 240,
  });
  const opened = JSON.parse(JSON.stringify(p.result.context.contextMenuOpen));
  assert.equal(opened.clientX, 120);
  assert.equal(opened.clientY, 240);
  assert.equal(opened.primary, "Hello.");
  assert.equal(opened.secondary, "你好。");
  assert.equal(opened.request.batchId, "block-k");
  assert.equal(opened.request.cueId, "9");
});

test("focus returns to the subtitle row only when the menu actually held it", async () => {
  const p = await page({}, { siteId: "youtube" });
  const options = p.result.context.contextMenuOptions;
  options.onClosed(true);
  assert.equal(p.stats.overlayContextFocusRestores, 1);
  options.onClosed(false);
  assert.equal(p.stats.overlayContextFocusRestores, 1, "外点关闭不抢焦点");
});
