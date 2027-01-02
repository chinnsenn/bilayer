import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { createIndexedDBHarness, IDBKeyRange } from "./indexeddb-harness.mjs";
import { prepareModuleGraph } from "./esm-test-loader.mjs";
import { normalizeModelParameters, modelParametersKey } from "../../../extension/src/providerHeaders";

const parameterKey = (provider) => modelParametersKey(normalizeModelParameters(provider?.modelParameters).requestParameters);

// 真实后台模块图：service_worker 自己 import 全部后台服务与共享模块，
// 测试只需提供浏览器环境替身（runtime/fetch/indexedDB/crypto），不再拼接 classic importScripts 顺序。
const backgroundGraph = await prepareModuleGraph({
  modules: { worker: new URL("../../../extension/src/background/service_worker.ts", import.meta.url) },
});

const sender = { id: "extension-id", tab: { url: "https://www.netflix.com/watch/42" } };

// 设置页不再是 action popup，而是独立窗口/标签页里的文档：它与标签页文档一样带 sender.tab。
const settingsSender = { id: "extension-id", url: "extension://settings.html", tab: { id: 3, url: "extension://settings.html" } };

// 同 URL 但无 tab 的 sender（旧 action popup 文档形状）也必须继续放行。
const settingsSenderNoTab = { id: "extension-id", url: "extension://settings.html" };

// 真实包内单语言文案；默认 harness 离线响应，指定 localeFetcher 时由场景控制失败与缺键。
const LOCALE_IDS = JSON.parse(readFileSync(new URL("../../../extension/locales/index.json", import.meta.url), "utf8")).map((entry) => entry.id);
const LOCALE_BUNDLES = new Map(
  LOCALE_IDS.map((locale) => [
    `extension://locales/${locale}.json`,
    JSON.parse(readFileSync(new URL(`../../../extension/locales/${locale}.json`, import.meta.url), "utf8")),
  ]),
);

const noticeText = (locale, key) => LOCALE_BUNDLES.get(`extension://locales/${locale}.json`)[key];

// 包内文案 fetch 桩：记录每次请求的 URL；可按 URL 给出报文（对象＝原样序列化，字符串＝原样返回），
// texts 里没有的 URL 返回 404，reject 则模拟网络拒绝。
function localeFetcher({ reject = false, texts = LOCALE_BUNDLES } = {}) {
  const fetcher = async (url) => {
    fetcher.calls.push(url);
    if (reject) throw new Error("bundle fetch rejected");
    const body = texts.get(url);
    if (body === undefined) return new Response("", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  };
  fetcher.calls = [];
  fetcher.localeRequest = true;
  return fetcher;
}

/** 已删除路由的占位消息：用来断言后台对它保持静默。 */
const message = { type: "BILAYER_REMOVED_MESSAGE" };

const bilibiliFixture = (name) => JSON.parse(readFileSync(new URL(`../../../cases/bilibili/${name}`, import.meta.url), "utf8"));

const BILIBILI_VIDEO_ID = "BV1TEST00001";

const BILIBILI_CONTEXT_P1 = `bilibili:${BILIBILI_VIDEO_ID}:p:1`;

const BILIBILI_CONTEXT_P2 = `bilibili:${BILIBILI_VIDEO_ID}:p:2`;

const BILIBILI_MEDIA_P1 = `bilibili:${BILIBILI_VIDEO_ID}:99887766`;

const BILIBILI_MEDIA_P2 = `bilibili:${BILIBILI_VIDEO_ID}:99887767`;

const bilibiliPageUrl = (page) => `https://www.bilibili.com/video/${BILIBILI_VIDEO_ID}?p=${page}`;

function createBilibiliFetcher({ subtitle = "subtitle-empty.json", body = "subtitle-body.json" } = {}) {
  const calls = [];
  const pageCalls = [];
  const fetcher = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    if (url.hostname === "api.bilibili.com") {
      if (url.pathname === "/x/player/pagelist") return Response.json(bilibiliFixture("pagelist.json"));
    }
    if (url.hostname === "aisubtitle.hdslb.com") return Response.json(bilibiliFixture(body));
    return new Response("not found", { status: 404 });
  };
  fetcher.readBilibiliPage = (message, pageUrl) => {
    pageCalls.push({ message, pageUrl });
    let url;
    try {
      url = new URL(pageUrl);
    } catch {
      return null;
    }
    const match = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10}|av[1-9][0-9]{0,15})/);
    const page = Number(url.searchParams.get("p") || 1);
    const videoId = match?.[1] ?? "";
    const contextKey = videoId ? `bilibili:${videoId}:p:${page}` : "";
    if (contextKey !== message.contextKey)
      return { ok: false, reason: "page_changed", status: null, requestId: message.requestId, contextKey };
    const player = bilibiliFixture("player.json").data;
    const trackSnapshot = bilibiliFixture(subtitle).data;
    const sourceTracks = Array.isArray(trackSnapshot.subtitle?.subtitles) ? trackSnapshot.subtitle.subtitles : null;
    const payload = {
      ok: true,
      requestId: message.requestId,
      contextKey,
      status: 200,
      apiCode: 0,
      player: {
        bvid: player.bvid,
        aid: player.aid,
        cid: Number(message.cid),
        needLogin: trackSnapshot.need_login_subtitle,
        subtitles: sourceTracks,
        reportedTrackCount: sourceTracks?.length ?? null,
        trackListComplete: sourceTracks !== null && sourceTracks.length <= 128,
      },
    };
    return payload;
  };
  return { fetcher, calls, pageCalls };
}

const bilibiliSender = (page) => ({ id: "extension-id", tab: { id: 7401, url: bilibiliPageUrl(page) } });

const testProvider = { id: "test-provider", name: "Test Provider", endpoint: "", model: "test-model", credential: "private-key" };

function providerResponse(content, status = 200) {
  return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createWorker(
  fetcher,
  stored = {},
  permissionGranted = true,
  store = { ...stored },
  storageControl = {},
  platform = {},
  idbHarness = createIndexedDBHarness(),
) {
  let listener;
  let actionListener;
  let startupListener;
  let installedListener;
  const localeRequests = [];
  const broadcasts = [];
  const defaultProviders = [{ id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" }];
  const readStorage = (defaults, callback, overrides = {}) =>
    callback({
      ...defaults,
      providers: defaultProviders,
      aiProviderId: "openai",
      ...store,
      ...overrides,
    });
  // 设置窗口桩：记录每次 windows/tabs 调用。platform.createFails 让 windows.create 拒绝，
  // platform.omitWindowsCreate 干脆不提供该方法（模拟没有 windows API 的引擎），用于断言 tabs.create 回落；
  // platform.tabUpdateFails 让 tabs.update 拒绝，用于断言激活既有设置标签失败时的回落路径。
  const settingsUrl = "extension://settings.html";
  const windowCalls = { getAll: [], get: [], create: [], update: [] };
  const tabCalls = { create: [], sendMessage: [], update: [] };
  const liveTabUrls = new Map();
  const storageChangeListeners = [];
  const blockClients = new Set();
  const permissionListeners = { added: [], removed: [] };
  const permissionQueries = [];
  // 浏览器窗口属于浏览器而非后台进程：platform.openWindows 可跨 worker 复用，模拟后台被回收后重启仍看得到原窗口。
  const openWindows = platform.openWindows ?? [];
  const windows = {
    getAll(query) {
      windowCalls.getAll.push(query);
      // hideTabUrls：模拟 Chrome 未授予 tabs 权限时窗口里的 tab.url 一律为 null（扩展自己的页面也一样）。
      return Promise.resolve(
        openWindows.map((win) => ({
          id: win.id,
          tabs: win.tabs.map((tab) => ({ id: tab.id, url: platform.hideTabUrls ? null : tab.url })),
        })),
      );
    },
    get(windowId, options) {
      windowCalls.get.push(windowId);
      if (platform.windowGone) return Promise.reject(new Error("no such window"));
      const found = openWindows.find((win) => win.id === windowId);
      return Promise.resolve({
        id: windowId,
        ...(options?.populate && found
          ? {
              tabs: found.tabs.map((tab) => ({
                id: tab.id,
                url: platform.hideTabUrls ? null : tab.url,
              })),
            }
          : {}),
      });
    },
    update(windowId, updateInfo) {
      windowCalls.update.push({ windowId, updateInfo });
      return Promise.resolve({ id: windowId });
    },
  };
  if (!platform.omitWindowsCreate) {
    windows.create = (options) => {
      windowCalls.create.push(options);
      if (platform.createFails) return Promise.reject(new Error("windows.create rejected"));
      // 建出来的窗口在后续 getAll 里带着设置页标签页出现，第二次点击才可能命中「只聚焦」。
      const created = { id: 900 + windowCalls.create.length, tabs: [{ id: 10, url: options.url }] };
      openWindows.push(created);
      return Promise.resolve(created);
    };
  }
  const tabs = {
    get(tabId) {
      if (typeof platform.getTab === "function") return Promise.resolve(platform.getTab(tabId, liveTabUrls));
      return Promise.resolve({ id: tabId, url: liveTabUrls.get(tabId) ?? platform.tabUrl ?? "" });
    },
    query(query) {
      const listed = [...liveTabUrls].map(([id, url]) => ({
        id,
        url: platform.hiddenTabIds?.includes(id) ? undefined : url,
        ...(typeof platform.tabTitle === "string" ? { title: platform.tabTitle } : {}),
        ...(typeof platform.tabWindowId === "number" ? { windowId: platform.tabWindowId } : {}),
      }));
      return Promise.resolve(listed.filter((tab) => !query.url ||
        query.url.some((match) => tab.url?.startsWith(match.slice(0, -1)))));
    },
    create(options) {
      tabCalls.create.push(options);
      if (platform.tabsCreateFails) return Promise.reject(new Error("tabs.create rejected"));
      return Promise.resolve({ id: 20, url: options.url });
    },
    update(tabId, updateProperties) {
      tabCalls.update.push({ tabId, updateProperties });
      if (platform.tabUpdateFails) return Promise.reject(new Error("tabs.update rejected"));
      const found = openWindows.flatMap((win) => win.tabs).find((tab) => tab.id === tabId);
      return Promise.resolve({ id: tabId, url: found?.url });
    },
    sendMessage(tabId, request, optionsOrCallback) {
      const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : undefined;
      tabCalls.sendMessage.push({
        tabId,
        request,
        ...(optionsOrCallback && !callback ? { options: optionsOrCallback } : {}),
      });
      if (request.type === "BILAYER_TRANSLATION_BLOCK_EVENT") {
        for (const client of blockClients) {
          if (client.tabId !== tabId || client.blockId !== request.message.blockId || client.disconnected) continue;
          client.messages.push(request.message);
          if (request.message.type !== "block.accepted" && request.message.type !== "block.activity") { client.disconnected = true; blockClients.delete(client); }
        }
        return Promise.resolve();
      }
      const response =
        typeof platform.onTabMessage === "function"
          ? platform.onTabMessage(tabId, request)
          : request?.type === "BILAYER_SELECT_SETTINGS_TAB" && platform.settingsTabRespond
            ? { ok: true, tab: request.tab }
            : typeof fetcher.readBilibiliPage === "function"
              ? fetcher.readBilibiliPage(request, liveTabUrls.get(tabId) ?? "")
              : null;
      if (typeof callback === "function") callback(response);
      return Promise.resolve(response);
    },
  };
  // storage.session（会话级）：设置窗口 id 优先记在这里，会话结束即失效。platform.session 可跨 worker 复用它；
  // platform.omitStorageSession 整块移除，用来验证回退到 storage.local + onStartup 清理的那条路径。
  const sessionStore = platform.session ?? {};
  const session = {
    get(defaults, callback) {
      callback({ ...defaults, ...sessionStore });
    },
    set(data, callback) {
      Object.assign(sessionStore, data);
      if (typeof callback === "function") callback();
    },
  };
  const runtime = {
    action: {
      onClicked: {
        addListener(callback) {
          actionListener = callback;
        },
      },
    },
    windows,
    tabs,
    storage: {
      onChanged: {
        addListener(callback) {
          storageChangeListeners.push(callback);
        },
      },
      local: {
        get(defaults, callback) {
          const fallback = (overrides) => readStorage(defaults, callback, overrides);
          if (storageControl.get) return storageControl.get(defaults, callback, store, fallback);
          fallback();
        },
        set(data, callback) {
          if (storageControl.set) return storageControl.set(data, callback, store);
          Object.assign(store, data);
          if (typeof callback === "function") callback();
        },
        remove(keys, callback) {
          const fallback = () => {
            for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
            if (typeof callback === "function") callback();
          };
          if (storageControl.remove) return storageControl.remove(keys, callback, store, fallback);
          fallback();
        },
      },
      ...(platform.omitStorageSession ? {} : { session }),
    },
    permissions: {
      contains(query, callback) {
        permissionQueries.push(query);
        if (platform.permissionContains) return platform.permissionContains(query, callback);
        if (callback) callback(permissionGranted);
        else return Promise.resolve(permissionGranted);
      },
      onAdded: { addListener: (callback) => permissionListeners.added.push(callback) },
      onRemoved: { addListener: (callback) => permissionListeners.removed.push(callback) },
    },
    i18n: { getUILanguage: () => platform.browserLanguage ?? "en-US" },
    runtime: {
      id: "extension-id",
      getURL(path) {
        return `extension://${path}`;
      },
      getManifest: () => ({ content_scripts: [], ...platform.manifest }),
      sendMessage(change, callback) {
        broadcasts.push({ change: structuredClone(change), rows: idbHarness.snapshot("bilayer-background").diagnosticSummaries });
        if (platform.broadcastThrows) throw new Error("no receiver");
        callback?.();
      },
      onInstalled: {
        addListener(callback) {
          installedListener = callback;
        },
      },
      onStartup: {
        addListener(callback) {
          startupListener = callback;
        },
      },
      onMessage: {
        addListener(callback) {
          listener = callback;
        },
      },
    },
  };
  const context = {
    browser: runtime,
    fetch: (input, options) => {
      const value = String(input);
      if (value.startsWith("extension://locales/")) {
        localeRequests.push(value);
        if (fetcher.localeRequest) return fetcher(input, options);
        return Promise.resolve(Response.json(LOCALE_BUNDLES.get(value)));
      }
      const prefix = "extension://src/background/japanese_lexicon/";
      if (value.startsWith(prefix)) {
        const relative = value.slice("extension://".length);
        return Promise.resolve(new Response(readFileSync(new URL(`../../../extension/${relative}`, import.meta.url)), { status: 200 }));
      }
      return fetcher(input, options);
    },
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    AbortController,
    structuredClone,
    // platform.Date 让用例注入可控时钟（例如服务测试延迟）；缺省保持真实时钟。
    Date: platform.Date ?? Date,
    setTimeout: platform.setTimeout ?? setTimeout,
    clearTimeout: platform.clearTimeout ?? clearTimeout,
    IDBKeyRange,
    indexedDB: idbHarness.indexedDB,
    crypto: {
      randomUUID: () => randomUUID(),
      subtle: {
        digest: async (_algorithm, bytes) => {
          const { createHash } = await import("node:crypto");
          return new Uint8Array(createHash("sha256").update(bytes).digest());
        },
      },
    },
  };
  const { modules } = backgroundGraph.run(context);
  modules.worker.installBackground();
  assert.equal(typeof listener, "function");
  // 工具栏改由 action.default_popup 打开四项 popup，后台不再注册 onClicked。
  assert.equal(actionListener, undefined);
  assert.equal(typeof startupListener, "function");
  assert.equal(typeof installedListener, "function");
  const run = (request = message, from = sender) => {
    if (Number.isSafeInteger(from?.tab?.id) && typeof from.tab.url === "string") liveTabUrls.set(from.tab.id, from.tab.url);
    // 未注册的路由不会回包：按返回 false 直接结算，测试才能断言静默。
    return new Promise((resolve) => {
      if (listener(request, from, resolve) === false) resolve(undefined);
    });
  };
  /** 合成 content 顶层发送方与单块消息会话；所有命令都经过真实 message_router。 */
  const blockSender = { id: "extension-id", frameId: 0, tab: { id: 7402, url: "https://www.netflix.com/watch/42" } };
  const connectBlock = (from = blockSender) => {
    if (Number.isSafeInteger(from?.tab?.id) && typeof from.tab.url === "string") liveTabUrls.set(from.tab.id, from.tab.url);
    const messages = [];
    const port = {
      tabId: from.tab?.id, blockId: "", messages, disconnected: false,
      send(value) {
        this.blockId = value.blockId;
        listener({ type: "BILAYER_TRANSLATION_BLOCK", message: value }, { frameId: 0, ...from }, response => {
          this.response = response;
          if (!response.ok) { this.disconnected = true; blockClients.delete(this); }
        });
        return this.response;
      },
      disconnect() {
        if (this.disconnected) return;
        this.disconnected = true;
        blockClients.delete(this);
        this.send({ type: "block.abandon", blockId: this.blockId });
      },
    };
    blockClients.add(port);
    // 默认块身份取自当前存储的服务快照，避免用例自己拼错身份 fence。
    const defaultIdentity = () => {
      const providerId = store.aiProviderId ?? "openai";
      const provider = (store.providers ?? defaultProviders).find((entry) => entry.id === providerId);
      return { providerId, model: String(provider?.model), modelParametersKey: parameterKey(provider) };
    };
    port.open = (overrides = {}) => port.send({
      type: "block.open", contextKey: "netflix:42", generation: 2, planRevision: 1, blockId: "block-1",
      identity: defaultIdentity(), mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64),
      sourceLanguage: "en", targetLanguage: "zh-Hans",
      items: [{ id: "0", text: "Hello" }], expectedIds: ["0"], contextBefore: [],
      ...overrides,
    });
    port.accepted = () => messages.filter((value) => value?.type === "block.accepted");
    return port;
  };
  // 断言“后台是否真的去解析了提示句”：未配置时才取 noticeProviderMissing。
  run.idbHarness = idbHarness;
  run.connectBlock = connectBlock;
  run.blockSender = blockSender;
  run.events = () => messages;
  run.broadcasts = broadcasts;
  run.dispatch = (request, from, respond) => listener(request, from, respond);
  run.asSettings = (request) => run(request, settingsSender);
  run.settingsUrl = settingsUrl;
  run.windows = windows;
  run.windowCalls = windowCalls;
  run.tabCalls = tabCalls;
  run.openWindows = openWindows;
  run.localeRequests = localeRequests;
  run.setTabUrl = (tabId, url) => liveTabUrls.set(tabId, url);
  run.permissionQueries = permissionQueries;
  run.changePermission = async (granted) => {
    permissionGranted = granted;
    for (const callback of permissionListeners[granted ? "added" : "removed"]) callback({ origins: [] });
    await new Promise((resolve) => setImmediate(resolve));
  };
  run.fireStorageChanged = (key, value, areaName = "local") => {
    const oldValue = store[key];
    store[key] = value;
    for (const callback of storageChangeListeners) callback({ [key]: { oldValue, newValue: value } }, areaName);
  };
  run.idbSnapshot = () => idbHarness.snapshot("bilayer-background");
  // 模拟“打开设置”的两种真实来源：无 tab 的自有页面，或带 tab 的播放页 content。
  run.triggerAction = (tab) => {
    if (Number.isSafeInteger(tab?.id) && typeof tab.url === "string") liveTabUrls.set(tab.id, tab.url);
    const from = tab ? { id: "extension-id", tab } : settingsSender;
    return run({ type: "BILAYER_OPEN_SETTINGS" }, from);
  };
  // 模拟浏览器启动：后台据此作废上个会话记住的窗口 id。
  run.triggerStartup = () => startupListener?.();
  run.triggerInstalled = (details) => installedListener?.(details);
  return run;
}

// ---------------------------------------------------------------------------
// AI 就绪度查询（BILAYER_AI_READINESS）：配置判定、本地化文案与授权边界
// ---------------------------------------------------------------------------

const readinessRequest = { type: "BILAYER_AI_READINESS" };

// ---------------------------------------------------------------------------
// AI 就绪度文案跟随扩展界面语言（storage.local.uiLanguage）：包解析、缓存与降级链
// ---------------------------------------------------------------------------

const unconfiguredProvider = {
  providers: [
    { id: "custom", name: "Custom", endpoint: "https://provider.example/v1/chat/completions", model: "m", credential: "" },
  ],
  aiProviderId: "custom",
};

// ---------------------------------------------------------------------------
// 设置窗口：工具栏点击与 BILAYER_OPEN_SETTINGS 共用同一实现，授权只看扩展自有页面 URL
// ---------------------------------------------------------------------------

// VM 里造的窗口参数/返回对象与本文件不同 realm，deepStrictEqual 会因原型不同报“结构相同但非同一引用”。
const plain = (value) => JSON.parse(JSON.stringify(value));

// 连通性测试的固定回包：探测要求 4 条探测句满足高覆盖率（≥3/4）且无粘连。
const PROBE_LINES = [
  "[[c1]] 你好。",
  "[[c2]] 保持镇定。",
  "[[c3]] 我们应该离开了。",
  "[[c4]] 没人注意到。",
];
const connectionProbeFetcher = async () => blockStream(PROBE_LINES);

function annotationSender(id = 4250) {
  const url = "https://www.netflix.com/watch/42";
  return { id: "extension-id", url, frameId: 0, tab: { id, url } };
}

function annotationPrepare({
  items = [{ id: "line", bodyVersion: "body-v1", body: "生物" }],
  contextBefore = [],
  contextAfter = [],
  contextCount = 2,
} = {}) {
  return { type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey: "netflix:42", items, contextBefore, contextAfter, contextCount };
}

function annotationResponse(requestBody, chooseReading = (row) => row.spans[0]?.candidates[0]?.reading) {
  const input = JSON.parse(requestBody.messages[1].content);
  return JSON.stringify({
    items: input.items.map((row) => {
      const wanted = chooseReading(row);
      const selections = [];
      for (const candidateSpan of row.spans) {
        const candidate = candidateSpan.candidates.find((entry) => entry.reading === wanted);
        if (candidate) {
          selections.push({ occurrenceId: candidateSpan.occurrenceId, candidateId: candidate.id });
          break;
        }
      }
      return { id: row.id, bodyVersion: row.bodyVersion, selections };
    }),
  });
}

const exportRequest = (clientId, extra = {}) => ({
  type: "BILAYER_EXPORT_RAW_DIAGNOSTICS",
  clientId,
  filter: "all",
  search: "",
  ...extra,
});
/** 流式块响应：逐行文本增量，最后一次 [DONE]。 */
const blockStream = (lines) => new Response(
  [...lines.map((line) => `data: ${JSON.stringify({ choices: [{ delta: { content: `${line}\n` } }] })}\n\n`), "data: [DONE]\n\n"].join(""),
  { headers: { "Content-Type": "text/event-stream" } },
);
export {
  blockStream,
  parameterKey,
  sender,
  settingsSender,
  settingsSenderNoTab,
  noticeText,
  localeFetcher,
  message,
  BILIBILI_CONTEXT_P1,
  BILIBILI_CONTEXT_P2,
  BILIBILI_MEDIA_P1,
  BILIBILI_MEDIA_P2,
  bilibiliPageUrl,
  createBilibiliFetcher,
  bilibiliSender,
  testProvider,
  providerResponse,
  createWorker,
  readinessRequest,
  unconfiguredProvider,
  plain,
  connectionProbeFetcher,
  annotationSender,
  annotationPrepare,
  annotationResponse,
  exportRequest,
};
