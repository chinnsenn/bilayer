import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

afterEach(disposeAll);

// 后台只把 locales/content 子集交给播放页；用完整语言包当替身会掩盖子集漏条目。
const bundles = Object.fromEntries(
  ["en", "zh_CN"].map((code) => [
    code,
    JSON.parse(readFileSync(new URL(`../../extension/locales/content/${code}.json`, import.meta.url), "utf8")),
  ]),
);

/** 卸载后页面不得再有任何往返：路由推进与轨道报告都不再产生消息或绘制帧。 */
async function assertSilent(p) {
  const sends = p.sends.length;
  const frames = p.frames.length;
  p.report([english]);
  p.go("https://www.netflix.com/watch/99");
  await p.advance(2000);
  await flush();
  assert.equal(p.sends.length, sends, "卸载后不再发出后台消息");
  assert.equal(p.frames.length, frames, "卸载后不再绘制字幕帧");
}

test("a vanished runtime id unloads every Bilayer surface and stops sending messages", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english]);
  await p.advance(500);
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "Hello.", "卸载前字幕未就绪");
  assert.equal(p.hidden.at(-1), true);
  const sends = p.sends.length;

  // 扩展被重装：旧 content 的 runtime.id 消失；下一次既有 storage 订阅触发的消息往返即判定失效。
  delete p.runtime.runtime.id;
  p.parameters('{"temperature":0.3}');
  await flush();

  assert.equal(p.stats.unmounts, 1, "覆盖层整层卸载");
  assert.equal(p.stats.buttonDisposals, 1, "glyph 与快捷面板释放");
  assert.equal(p.stats.promptDisposals, 1, "提示宿主释放");
  assert.equal(p.stats.columnDisposals, 1, "原生列释放");
  assert.equal(p.video.__handlers, null, "播放监听解除");
  assert.equal(p.hidden.at(-1), false, "原生字幕恢复显示");
  assert.equal(p.state(), undefined, "不再响应页面状态请求");
  assert.equal(p.sends.length, sends, "失效自检不额外发消息");
  await assertSilent(p);
});

test("a sendMessage that throws an invalidated context unloads the page exactly once", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  await p.advance(500);
  await flush();
  p.runtime.runtime.sendMessage = () => {
    throw new Error("Extension context invalidated.");
  };

  p.parameters('{"temperature":0.4}');
  await flush();
  p.parameters('{"temperature":0.5}');
  await flush();

  assert.equal(p.stats.unmounts, 1, "重复上报不重复卸载");
  assert.equal(p.video.__handlers, null);
  assert.equal(p.state(), undefined);
  await assertSilent(p);
});

// 保留真实 i18n：模拟 Chrome 拒绝宿主 frame 读取扩展资源，验证真实 content 仍选中所选语言的内容子集。
const realI18nGraph = await prepareModuleGraph({
  modules: {
    content: new URL("../../extension/src/content/content.ts", import.meta.url),
    i18n: new URL("../../extension/src/i18n.ts", import.meta.url),
  },
  stubs: [
    ...[
      ["netflix", "Netflix"],
      ["youtube", "YouTube"],
      ["bilibili", "Bilibili"],
    ].map(([site, name]) => ({
      specifier: `./${site}Adapter`,
      code: `export function create${name}Adapter(){return globalThis.adapter}`,
    })),
    {
      specifier: "./playerSettingsButton",
      code: `export function createPlayerSettingsButton() {
        return { update() {}, refresh() {}, dispose() {}, openMenu() {}, enableGlyphFallback() {} };
      }`,
    },
    {
      specifier: "./secondarySubtitleColumn",
      code: "export function createSecondarySubtitleColumn(){return {status:'unavailable',update(){},dispose(){}}}",
    },
    {
      specifier: "./playerPrompts",
      code: "export function createPlayerPrompts(){return {update(){},coach(){},dispose(){}}}",
    },
    {
      specifier: "./subtitleContextMenu",
      code: `export function createSubtitleContextMenu(){return {opened:false,open(){return false},close(){},dispose(){},getHost(){return null}}}`,
    },
    {
      specifier: "./overlay",
      code: `export function createSubtitleOverlay() {
        return {
          applySettings() {}, mount() {}, refreshLayout() {}, unmount() {},
          getSubtitleRects: () => [], render() {},
          getContextTarget: () => null, getContextTexts: () => ({ primary: "", secondary: "" }),
          showEditAffordance: () => false, hideEditAffordance() {}, isEditAffordanceTarget: () => false,
          setEditMode() {}, setEditRole() {}, clearEditDraft() {}, setEditIntentHandler() {},
          setContextMenuHandler() {}, setLineLabels() {}, restoreContextFocus() {}
        };
      }`,
    },
    {
      specifier: "./subtitleStore",
      code: "export function createSubtitleStore(){return {load:()=>Promise.resolve([]),clear(){}}}",
    },
  ],
});

function emptyAdapter() {
  return {
    siteId: "netflix",
    capabilities: "L1",
    injectBridge: async () => true,
    mediaContext: () => ({ isPlaybackPage: false, mediaId: "", contextKey: "" }),
    requestTracks() {},
    findVideo: () => null,
    observePageData: () => () => {},
    observeVideos: () => () => {},
    bindPlayback: () => () => {},
    setNativeSubtitlesHidden() {},
    clearPlayerContext() {},
    dispose() {},
    geometry: {
      coordinateSpace: "viewport",
      getMountTarget: () => null,
      getFrame: () => ({ frame: null }),
      observe: () => () => {},
    },
    controls: { getMount: () => null, getAnchor: () => null, observe: () => () => {} },
    nativeSelection: {
      read: async () => ({ contextKey: "", revision: 0, state: "off", trackKey: null }),
      observe: () => () => {},
      select: async () => ({ ok: false }),
    },
  };
}

for (const site of ["netflix", "youtube", "bilibili"]) {
  for (const locale of ["en", "zh_CN"]) {
    test(`${site} content loads ${locale} and switches language when frame resource fetch is denied`, async () => {
      const requests = [];
      const listeners = new Set();
      const adapter = emptyAdapter();
      adapter.siteId = site;
      const { modules } = realI18nGraph.run({
        adapter,
        chrome: {
          runtime: {
            id: "self",
            getURL: (path) => `chrome-extension://self/${path}`,
            lastError: null,
            sendMessage: (message, callback) => {
              if (message?.type === "BILAYER_GET_CONTENT_LOCALE") {
                callback({ ok: true, bundle: bundles[message.locale] });
                return;
              }
              callback({ ok: true, granted: false });
            },
            onMessage: { addListener() {}, removeListener() {} },
          },
          i18n: { getUILanguage: () => "en-US" },
          storage: {
            local: { get: (_keys, callback) => callback({ uiLanguage: locale }), set: (_items, callback) => callback?.() },
            onChanged: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
          },
        },
        navigator: { language: "en-US" },
        location: { href: `https://www.${site}.com/` },
        fetch: async (url) => {
          requests.push(url);
          throw new Error("Unsafe attempt to load URL: Domains, protocols and ports must match.");
        },
        window: { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} },
        document: { hidden: false, documentElement: { lang: "" }, addEventListener() {}, removeEventListener() {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: () => 1,
        cancelAnimationFrame() {},
      });
      const translator = modules.i18n.translator;
      const published = [];
      translator.instance.on("languageChanged", (language) => published.push(language));
      const controller = modules.content.startContent();
      try {
        await waitFor(() => published.includes(locale), "语言选择未落地");
        for (const key of ["playerMenuNoticeReading", "playerMenuFirst", "promptEntry", "playbackAiCostTitle", "privateWindowTitle"]) {
          assert.ok(bundles[locale][key], key);
          assert.equal(translator.t(key), bundles[locale][key], "面板显示所选语言的完整文案");
          assert.notEqual(translator.t(key), key, "键名永不进入界面");
        }
        assert.deepEqual(requests, [], "content locale loading must not fetch extension resources from a site frame");

        const next = locale === "en" ? "zh_CN" : "en";
        for (const listener of listeners) listener({ uiLanguage: { newValue: next } }, "local");
        await waitFor(() => translator.instance.language === next, "存储变更未切换语言");
        assert.equal(translator.t("playerMenuFirst"), bundles[next].playerMenuFirst);
        assert.deepEqual(requests, [], "language changes must also avoid frame resource fetches");
      } finally {
        controller.dispose();
      }
    });
  }
}
