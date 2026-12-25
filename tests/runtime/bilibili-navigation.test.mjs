import { afterEach, test, vi } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createDom } from "./helpers/domFixture.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
const graph = await prepareModuleGraph({
  modules: { content: new URL("../../extension/src/content/content.ts", import.meta.url) },
  stubs: [
    {
      specifier: /^wxt\/utils\/inject-script$/,
      code: "export async function injectScript() {}"
    },
    {
      specifier: "../i18n",
      code: `export const t = (key) => key;
        export const isRegisteredLocale = (v) => v === "en" || v === "zh_CN";
        export const resolveNativeCopyLocale = (_host, ui) => ui === "zh_CN" ? "zh_CN" : "en";
        export const translator = {
          initialize: async () => {},
          setFallback() {},
          ensureBundle: async () => true,
          setNativeCopyLocale() {},
          nativeCopyT: () => t,
          instance: { on() {}, off() {}, t }
        };`
    },
    {
      specifier: "./playerSettingsButton",
      code: `export function createPlayerSettingsButton(options) {
        globalThis.menu = options;
        return { update() {}, refresh() {}, dispose() {}, openMenu() {}, enableGlyphFallback() {} };
      }`
    },
    {
      specifier: "./secondarySubtitleColumn",
      code: `export function createSecondarySubtitleColumn() {
        return { status: "unavailable", update() {}, dispose() {} };
      }`
    },
    {
      specifier: "./playerPrompts",
      code: "export function createPlayerPrompts() { return { update(value) { globalThis.prompt = value; }, coach() {}, dispose() {} }; }"
    },
    {
      specifier: "./subtitleContextMenu",
      code: `export function createSubtitleContextMenu() {
        return { opened: false, open() { return false; }, close() {}, dispose() {}, getHost() { return null; } };
      }`
    },
    {
      specifier: "./overlay",
      code: `export function createSubtitleOverlay() {
        return {
          applySettings() {}, mount() {}, refreshLayout() {}, getSubtitleRects: () => [],
          unmount() {},
          render: (frame) => globalThis.frames.push(frame ?? {}),
          getContextTarget: () => null, getContextTexts: () => ({ primary: "", secondary: "" }),
          showEditAffordance: () => false, hideEditAffordance() {}, isEditAffordanceTarget: () => false,
          setEditMode() {}, setEditRole() {}, clearEditDraft() {}, setEditIntentHandler() {},
          setContextMenuHandler() {}, setLineLabels() {}, restoreContextFocus() {}
        };
      }`
    }
  ]
});

const controllers = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
  vi.useRealTimers();
});

const videoId = "BV1TEST00001";
const contextKey = (part) => `bilibili:${videoId}:p:${part}`;
const cid = (part) => 99887765 + part;
const mediaId = (part) => `bilibili:${videoId}:${cid(part)}`;
const trackKey = (part, language) => `bilibili:${part}${language === "zh-CN" ? "01" : "02"}:${language}:0-0`;
const pageUrl = (part) =>
  `https://www.bilibili.com/video/${videoId}/?vd_source=synthetic&p=${part}&spm_id_from=333.788.player.switch`;
// 会话缓存来源 id 由 WebCrypto SHA-256 得出，比纯同步链多跨若干宏任务；固定轮次需排空多轮。
const flush = async () => {
  for (let round = 0; round < 6; round++) {
    for (let index = 0; index < 40; index++) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
};

// 来源注册结算前翻译调度不派发也不恢复缓存，而散列落地跨的轮数随事件循环负载变化。
// 断言前等待可观察事实，而不是假设固定 flush 轮次已经排空。
async function waitFor(check, message) {
  await waitForCondition(check, `等待超时：${message}`, 5000);
}

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    listenerCount() {
      return [...listeners.values()].reduce((count, entries) => count + entries.size, 0);
    },
    emit(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    }
  };
}

async function createPage({ playerTree = false, startupOff = false } = {}) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  const requests = [];
  const reads = [];
  const frames = [];
  const runtimeEvents = new Set();
  const mutationObservers = new Set();
  const window = {
    ...eventTarget(),
    location: new URL(pageUrl(1)),
    innerWidth: 1280,
    innerHeight: 720,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = []; }
      observe(target, options) { this.targets.push({ target, options }); mutationObservers.add(this); }
      disconnect() { this.targets = []; mutationObservers.delete(this); }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    postMessage() {}
  };
  window.top = window;
  // pushState 本身没有 popstate；原生 WBI 通知与既有 500ms route 观察才是生产唤醒路径。
  window.history = {
    pushState(_state, _unused, url) {
      window.location.href = new URL(url, window.location.href).href;
    }
  };
  const selected = {
    classList: { contains: (name) => name === "bpx-state-active" },
    getAttribute: (name) => name === "data-lan" ? "zh-CN" : null
  };
  const menu = {
    querySelector: () => null,
    querySelectorAll: () => [selected]
  };
  const video = {
    ...eventTarget(),
    currentTime: 1,
    playbackRate: 1,
    paused: true,
    parentElement: null,
    closest: () => null
  };
  const root = {
    append() {},
    getAttribute: () => "zh-CN"
  };
  let document = {
    ...eventTarget(),
    documentElement: root,
    head: root,
    body: root,
    hidden: false,
    querySelector(selector) {
      if (selector === "video") return video;
      if (selector === ".bpx-player-ctrl-subtitle-menu") return menu;
      return null;
    },
    createElement: () => ({ remove() {} })
  };
  let player;
  let makePlayer;
  if (playerTree) {
    document = createDom().document;
    document.documentElement.setAttribute("lang", "zh-CN");
    window.getComputedStyle = () => ({ position: "relative", objectFit: "contain", objectPosition: "50% 50%" });
    const element = (tag, className) => {
      const node = document.createElement(tag);
      node.className = className;
      node.rect = { left: 0, top: 0, width: 1280, height: 720 };
      return node;
    };
    makePlayer = () => {
      const root = element("div", "bpx-player-container");
      const wrap = element("div", "bpx-player-video-wrap");
      const video = Object.assign(element("video", ""), eventTarget(), {
        currentTime: 1, playbackRate: 1, paused: true, videoWidth: 1280, videoHeight: 720
      });
      const controls = element("div", "bpx-player-control-wrap");
      const right = element("div", "bpx-player-control-bottom-right");
      const settings = element("button", "bpx-player-ctrl-setting");
      const menu = element("div", "bpx-player-ctrl-subtitle-menu");
      const selected = element("div", `bpx-player-ctrl-subtitle-language-item${startupOff ? "" : " bpx-state-active"}`);
      selected.setAttribute("data-lan", "zh-CN");
      const off = element("div", `bpx-player-ctrl-subtitle-close-switch${startupOff ? " bpx-state-active" : ""}`);
      const english = element("div", "bpx-player-ctrl-subtitle-language-item");
      english.setAttribute("data-lan", "en");
      const writes = [];
      for (const item of [selected, english, off]) {
        item.click = () => item.dispatchEvent("click");
        item.addEventListener("click", () => {
          for (const other of [selected, english, off]) other.classList.remove("bpx-state-active");
          item.classList.add("bpx-state-active");
          writes.push(item.getAttribute("data-lan") ?? "off");
          window.emit("message", { source: window, origin: window.location.origin, data: {
            source: "bilayer-bridge", type: "bilibili-native-subtitle-change",
            contextKey: contextKey(1), observationId: writes.length,
          } });
        });
      }
      menu.append(selected, english, off);
      right.append(settings);
      controls.append(right, menu);
      wrap.append(video);
      root.append(wrap, controls);
      return { root, wrap, video, controls, right, settings, selected, english, off, writes };
    };
    player = makePlayer();
    document.body.append(player.root);
  }
  const deliverMutation = async (target) => {
    const record = { type: "childList", target };
    for (const observer of [...mutationObservers]) {
      if (observer.targets.some((entry) => entry.options.childList && (entry.target === target ||
          (entry.options.subtree && entry.target.contains?.(target))))) {
        observer.callback([record], observer);
      }
    }
    await flush();
  };
  const identity = { providerId: "p", model: "actual", modelParametersKey: '{"temperature":0.2}' };
  const settings = {
    myLanguage: "en",
    secondSubtitle: { kind: "ai" },
    aiWaitForFirstSubtitle: false,
    guidance: { aiCostAcknowledged: true }
  };
  const runtime = {
    runtime: {
      id: "extension-id",
      lastError: null,
      getURL: (path) => `chrome-extension://extension-id/${path}`,
      onMessage: {
        addListener: (listener) => runtimeEvents.add(listener),
        removeListener: (listener) => runtimeEvents.delete(listener)
      },
      sendMessage(message, callback) {
        assert.equal(this, runtime.runtime, "Safari 消息调用必须保留接收者");
        requests.push(message);
        switch (message.type) {
          case "BILAYER_TRANSLATION_BLOCK": {
            callback({ ok: true });
            const block = message.message;
            if (block.type !== "block.open") return;
            const emit = (type, fields) => {
              for (const listener of [...runtimeEvents]) listener({ type: "BILAYER_TRANSLATION_BLOCK_EVENT",
                message: { contextKey: block.contextKey, generation: block.generation, planRevision: block.planRevision, blockId: block.blockId, type, ...fields } }, { id: "extension-id" }, () => {});
            };
            for (const { id } of block.items) emit("block.accepted", { id, text: `Translated ${block.mediaId}.`, acceptedAt: Date.now() });
            emit("block.completed", { acceptedIds: block.expectedIds, missingIds: [], timing: {} });
            return;
          }
          case "BILAYER_GET_BILIBILI_CONTEXT":
            reads.push({ message, respond: callback });
            return;
          case "BILAYER_GET_CONTENT_SITE_ACCESS":
            callback({ ok: true, granted: true });
            return;
          case "BILAYER_FETCH_BILIBILI_SUBTITLE": {
            const part = message.contextKey.endsWith(":2") ? 2 : 1;
            callback({
              ok: true,
              text: JSON.stringify({ body: [{ from: 0, to: 3, content: `第${part}集。` }] }),
              contentType: "application/json",
              status: 200
            });
            return;
          }
          case "BILAYER_AI_READINESS":
            callback({ ok: true, configured: true, cacheIdentity: identity });
            return;
          case "BILAYER_READ_TRANSLATION_CUES":
            callback({ ok: true, rows: [] });
            return;
          case "BILAYER_READ_GUIDANCE":
            callback({ ok: true, guidance: settings.guidance });
            return;
          default:
            callback({ ok: true });
        }
      }
    },
    storage: {
      local: {
        get(_keys, callback) { callback(settings); }
      },
      onChanged: { addListener() {}, removeListener() {} }
    }
  };
  const result = graph.run({
    window,
    document,
    location: window.location,
    navigator: { language: "zh-CN" },
    browser: runtime,
    frames,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame
  });
  const controller = result.modules.content.startContent();
  controllers.push(controller);
  await flush();
  return {
    reads,
    requests,
    frames,
    window,
    prompt: () => result.context.prompt,
    get player() { return player; },
    async replacePlayer() {
      const parent = player.root.parentElement;
      player.root.remove();
      player = makePlayer();
      parent.append(player.root);
      await deliverMutation(parent);
      return player;
    },
    async replaceVideo() {
      const next = makePlayer().video;
      player.video.remove();
      player.wrap.append(next);
      player.video = next;
      await deliverMutation(player.wrap);
      return next;
    },
    action: (value) => result.context.menu.onAction(value),
    state() {
      let state;
      for (const listener of runtimeEvents) {
        listener({ type: "BILAYER_GET_STATE" }, { id: "extension-id" }, (value) => { state = value; });
      }
      return state;
    },
    observe(part, observationId) {
      window.emit("message", {
        source: window,
        origin: window.location.origin,
        data: {
          source: "bilayer-bridge",
          type: "bilibili-player-v2-observed",
          videoId,
          cid: cid(part),
          observationId
        }
      });
    },
    respond(read, part, languages = ["zh-CN", "en"]) {
      read.respond({
        ok: true,
        contextKey: contextKey(part),
        mediaId: mediaId(part),
        watchId: videoId,
        cid: cid(part),
        availability: "available",
        tracks: languages.map((language) => ({
          key: trackKey(part, language),
          label: language,
          language: language.replace(/^ai-/, ""),
          type: "native"
        }))
      });
    },
    async advance(ms) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    }
  };
}

test("Bilibili startup Off chooses the adapter recommendation ahead of the first text track", async () => {
  const page = await createPage({ playerTree: true, startupOff: true });
  page.respond(page.reads.at(-1), 1, ["zh-CN", "ai-en", "en"]);
  await flush();
  assert.equal(page.state().nativeSelection.state, "off");
  assert.equal(page.state().nativeSelection.recommendedTrackKey, trackKey(1, "en"));
  await page.advance(1000);
  assert.equal(page.state().nativeSelection.trackKey, trackKey(1, "en"));
  assert.deepEqual(page.player.writes, ["en"]);
  assert.equal(page.state().session.subtitlesVisible, true);
  assert.equal(page.prompt(), null);
});

test("Bilibili native Off restores the previous language, hides both rows and never loops on its own click", async () => {
  const page = await createPage({ playerTree: true });
  page.respond(page.reads.at(-1), 1);
  await waitFor(() => page.frames.at(-1)?.secondaryCues?.length > 0, "双行未就绪");
  page.player.english.click();
  await flush();
  assert.equal(page.state().nativeSelection.trackKey, trackKey(1, "en"));
  page.player.off.click();
  await page.advance(299);
  assert.equal(page.state().nativeSelection.state, "off");
  await page.advance(1);
  assert.equal(page.state().nativeSelection.trackKey, trackKey(1, "en"));
  assert.equal(page.state().session.subtitlesVisible, false);
  assert.equal(Object.keys(page.frames.at(-1)).length, 0);
  assert.equal(page.prompt(), null);
  assert.deepEqual(page.player.writes, ["en", "off", "en"]);
  await page.action({ type: "visibility", value: true });
  await waitFor(() => page.frames.at(-1)?.secondaryCues?.length > 0, "恢复显示未恢复双行");
  assert.equal(page.frames.at(-1).primaryCues[0].text, "第1集。");
  await page.advance(2000);
  assert.deepEqual(page.player.writes, ["en", "off", "en"]);
});

async function assertRestored(page, part) {
  await waitFor(
    () => page.frames.at(-1)?.secondaryCues?.some((cue) => cue.text === `Translated ${mediaId(part)}.`),
    `第${part}集译文未显示`,
  );
  const state = page.state();
  assert.equal(state.contextKey, contextKey(part), JSON.stringify({
    contextKey: state.contextKey,
    subtitleAvailability: state.subtitleAvailability,
    nativeSelection: state.nativeSelection,
    subtitleReadDiagnostic: state.subtitleReadDiagnostic
  }));
  assert.equal(state.mediaId, mediaId(part));
  assert.equal(state.subtitleAvailability, "available");
  assert.equal(state.nativeSelection.state, "selected");
  assert.equal(state.nativeSelection.trackKey, trackKey(part, "zh-CN"));
  assert.equal(state.selectedTrackKeys.primary, trackKey(part, "zh-CN"));
  const frame = page.frames.at(-1);
  assert.ok(frame.primaryCues?.some((cue) => cue.text === `第${part}集。`));
  assert.ok(frame.secondaryCues?.some((cue) => cue.text === `Translated ${mediaId(part)}.`));
  assert.equal(await page.action({ type: "secondSubtitle", value: { kind: "ai" } }), true);
}

test("Bilibili player root replacement rebinds subtitle events and releases the old video", async () => {
  const page = await createPage({ playerTree: true });
  page.respond(page.reads.at(-1), 1);
  await assertRestored(page, 1);
  const old = page.player;
  assert.ok(old.video.listenerCount() > 0);
  const replacement = await page.replacePlayer();
  replacement.video.currentTime = 5;
  replacement.video.emit("timeupdate");
  assert.equal(page.frames.at(-1).primaryCues.length, 0,
    "整棵播放器替换后，新 video 的 timeupdate 必须驱动字幕时间线");
  assert.equal(old.video.listenerCount(), 0, "旧 video 的播放与全屏监听必须全部释放");
  const count = page.frames.length;
  old.video.emit("timeupdate");
  assert.equal(page.frames.length, count, "旧 video 事件不得继续绘制字幕");
  const previousVideo = replacement.video;
  const next = await page.replaceVideo();
  next.emit("timeupdate");
  assert.equal(page.frames.at(-1).primaryCues[0].text, "第1集。",
    "同一播放器根内替换 video 仍驱动字幕");
  assert.equal(previousVideo.listenerCount(), 0);
});

test("Bilibili SPA restores both subtitles when WBI wakes p2 and p1 before the route tick", async () => {
  const page = await createPage();
  page.respond(page.reads.at(-1), 1);
  await flush();
  await assertRestored(page, 1);

  page.window.history.pushState(null, "", pageUrl(2));
  page.observe(2, 1);
  page.respond(page.reads.at(-1), 2);
  await flush();
  await page.advance(500);
  // 旧实现此时 contextKey="" / unknown；推进超过所有现有重查上限也没有再发请求。
  const before = page.reads.length;
  await page.advance(30000);
  assert.equal(page.reads.length, before, "完整轨道已到达，不应依赖重查或轮询恢复");
  await assertRestored(page, 2);

  page.window.history.pushState(null, "", pageUrl(1));
  page.observe(1, 2);
  page.respond(page.reads.at(-1), 1);
  await flush();
  await page.advance(500);
  await assertRestored(page, 1);
});

test("Bilibili route discovery restores both parts and fences old reads across p1 to p2 to p1", async () => {
  const page = await createPage();
  page.respond(page.reads.at(-1), 1);
  await flush();
  await assertRestored(page, 1);

  page.observe(1, 1);
  const oldFirst = page.reads.at(-1);
  // 原生播放器先换 CID，URL 后改写：此时 p2 的通知因 p1 已核验而被忽略。
  page.observe(2, 2);
  page.window.history.pushState(null, "", pageUrl(2));
  await page.advance(500);
  assert.equal(page.state().contextKey, "", "尚未核验新 CID 时等待身份，不借用旧会话");
  page.respond(page.reads.at(-1), 2);
  await flush();
  await assertRestored(page, 2);

  page.observe(2, 3);
  const oldSecond = page.reads.at(-1);
  page.window.history.pushState(null, "", pageUrl(1));
  await page.advance(500);
  const freshFirst = page.reads.at(-1);
  page.respond(oldFirst, 1);
  await flush();
  assert.equal(page.state().contextKey, "", "ABA 返回同 route 也不能接受旧世代读取");
  page.respond(freshFirst, 1);
  await flush();
  await assertRestored(page, 1);

  page.respond(oldSecond, 2);
  await flush();
  await page.advance(30000);
  await assertRestored(page, 1);
});

test.each([0, 12000])("Bilibili restores the same part after leaving playback for %ims", async (awayMs) => {
  const page = await createPage();
  page.respond(page.reads.at(-1), 1);
  await flush();
  await assertRestored(page, 1);
  const previousRead = page.reads.at(-1);

  page.window.history.pushState(null, "", "https://www.bilibili.com/");
  await page.advance(500);
  assert.equal(page.state().mediaId, "");
  assert.equal(page.state().tracks.length, 0);
  await page.advance(awayMs);

  page.window.history.pushState(null, "", pageUrl(1));
  await page.advance(500);
  const freshRead = page.reads.at(-1);
  assert.notEqual(freshRead, previousRead, "同分 P 返回必须越过旧会话的 12 秒节流");
  assert.equal(page.state().mediaId, "", "返回后须重新核验 CID，不能复用离场前身份");
  page.respond(freshRead, 1);
  await flush();
  assert.equal(page.state().subtitleAvailability, "available", "同指纹清单必须重新发布");
  await assertRestored(page, 1);
});

test("Bilibili rejects a late read after leaving playback and returning to the same part", async () => {
  const page = await createPage();
  page.respond(page.reads.at(-1), 1);
  await flush();
  await assertRestored(page, 1);
  page.observe(1, 1);
  const oldRead = page.reads.at(-1);

  page.window.history.pushState(null, "", "https://www.bilibili.com/");
  await page.advance(500);
  page.window.history.pushState(null, "", pageUrl(1));
  await page.advance(500);
  const freshRead = page.reads.at(-1);
  page.respond(oldRead, 1);
  await flush();
  assert.equal(page.state().mediaId, "", "同分 P 的旧读取不能重新核验新会话身份");
  assert.equal(page.state().tracks.length, 0);
  assert.notEqual(freshRead, oldRead);

  page.respond(freshRead, 1);
  await flush();
  await assertRestored(page, 1);
  page.respond(oldRead, 1);
  await flush();
  await assertRestored(page, 1);
});

test("Bilibili invalidates a pending initial CID verification when leaving playback", async () => {
  const page = await createPage();
  const oldRead = page.reads.at(-1);
  assert.equal(page.state().mediaId, "");
  page.window.history.pushState(null, "", "https://www.bilibili.com/");
  await page.advance(500);
  page.window.history.pushState(null, "", pageUrl(1));
  await page.advance(500);
  const freshRead = page.reads.at(-1);

  page.respond(oldRead, 1);
  await flush();
  assert.equal(page.state().mediaId, "", "未建立会话也必须作废离场前的 CID 核验");
  assert.equal(page.state().tracks.length, 0);
  assert.notEqual(freshRead, oldRead);
  page.respond(freshRead, 1);
  await flush();
  await assertRestored(page, 1);
});
