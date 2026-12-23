import { test, expect } from "vitest";
import zhLocale from "../../../extension/locales/zh_CN.json";
import { siteForUrl } from "../../../extension/src/siteRegistry";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";
import type { RolldownOutput } from "rolldown";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import type { Component, createRenderer, nextTick } from "vue";
import type { i18n } from "i18next";
import type I18NextVue from "i18next-vue";
import type { StorageChanges } from "../lib/storage";

const appPath = fileURLToPath(new URL("./App.vue", import.meta.url));
const navigationPath = fileURLToPath(new URL("../../../extension/src/background/settings_navigation.ts", import.meta.url));
const senderContextPath = fileURLToPath(new URL("../../../extension/src/background/sender_context.ts", import.meta.url));
const result = await build({
  configFile: false,
  logLevel: "silent",
  publicDir: false,
  plugins: [vue(), {
    name: "popup-test-entry",
    resolveId(id) { return id === "virtual:popup-test" ? "\0popup-test" : null; },
    load(id) {
      if (id !== "\0popup-test") return null;
      return `
        import App from ${JSON.stringify(appPath)};
        import { createRenderer, nextTick } from "vue";
        import i18next from "i18next";
        import I18NextVue from "i18next-vue";
        import { createSettingsNavigation } from ${JSON.stringify(navigationPath)};
        import { createSenderContext } from ${JSON.stringify(senderContextPath)};
        globalThis.popupExports = { App, createRenderer, nextTick, i18next, I18NextVue, createSettingsNavigation, createSenderContext };
      `;
    }
  }],
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    target: "esnext",
    rollupOptions: { input: "virtual:popup-test", output: { format: "iife", name: "PopupTest" } }
  }
});
const bundles = (Array.isArray(result) ? result : [result]) as RolldownOutput[];
const code = bundles.flatMap((bundle) => bundle.output)
  .filter((chunk) => chunk.type === "chunk").map((chunk) => chunk.code).join("\n");

class HostNode {
  parentNode: HostNode | null = null;
  children: HostNode[] = [];
  props: Record<string, unknown> = {};
  ownerDocument = { defaultView: undefined };
  nodeType = 1;
  text = "";
  constructor(public tagName: string) {}
  closest() { return null; }
  getAttribute(name: string) { return this.props[name] ?? null; }
  hasAttribute(name: string) { return name in this.props; }
  get parentElement() { return this.parentNode; }
}

interface MountOptions {
  promiseOnly?: boolean;
  authorize?: boolean;
  language?: "en" | "zh";
  readFails?: boolean;
  writeFails?: boolean;
  request?: "grant" | "deny" | "hold";
  settingsOpen?: boolean;
  tabUrl?: string;
  backgroundTab?: { id: number; url: string };
  holdDrawerAck?: boolean;
  holdFirstState?: boolean;
  refreshedState?: unknown;
}

interface DrawerNavigationFixture {
  openDrawer(message: unknown, sender: unknown): Promise<unknown>;
  authorizeDrawer(sender: unknown): Promise<unknown>;
}

async function mountPopup(
  enabled: boolean,
  siteEnabled = true,
  state: unknown = null,
  options: MountOptions = {},
) {
  const stored = { enabled, sites: { youtube: siteEnabled, netflix: true, bilibili: true } };
  const writes: unknown[] = [];
  const messages: unknown[] = [];
  let allowed = options.authorize ?? true;
  let readFails = options.readFails ?? false;
  let writeFails = options.writeFails ?? false;
  let requestMode = options.request ?? "grant";
  let pendingRequest: ((allowed: boolean) => void) | null = null;
  let lastError: unknown = null;
  let closed = false;
  let tabUrl = options.tabUrl ?? "https://www.youtube.com/watch?v=arj7oStGLkU";
  let navigate: ((message: unknown) => Promise<unknown>) | undefined;
  let pendingDrawerAck: ((value: unknown) => void) | undefined;
  let pendingFirstState: ((value: unknown) => void) | undefined;
  let stateRequests = 0;
  const storageChangeListeners: Array<(changes: StorageChanges | undefined, areaName?: string) => void> = [];
  const delivered: Array<{ tabId: number; message: { type: string; url?: string } }> = [];
  const navigationResults: unknown[] = [];
  const standalone: unknown[] = [];
  const fail = (callback: () => void) => {
    lastError = { message: "injected failure" };
    try {
      callback();
    } finally {
      lastError = null;
    }
  };
  const chrome = {
    runtime: {
      get lastError() {
        return lastError;
      },
      sendMessage(message: unknown, callback: (value: unknown) => void) {
        messages.push(structuredClone(message));
        if (navigate) {
          void navigate(message).then((result) => {
            navigationResults.push(result);
            callback(result);
          });
          return;
        }
        callback({ ok: options.settingsOpen !== false });
      },
    },
    tabs: {
      query(_options: unknown, callback: (tabs: unknown[]) => void) {
        callback([{ id: 1, url: tabUrl }]);
      },
      sendMessage(_id: number, _message: unknown, callback: (value: unknown) => void) {
        stateRequests += 1;
        if (options.holdFirstState && stateRequests === 1) {
          pendingFirstState = callback;
          return;
        }
        callback(stateRequests > 1 && options.refreshedState !== undefined ? options.refreshedState : state);
      },
    },
    permissions: {
      contains(_options: unknown, callback: (value: boolean) => void) {
        callback(allowed);
      },
      request(_options: unknown, callback: (value: boolean) => void) {
        if (requestMode === "hold") {
          pendingRequest = callback;
          return;
        }
        const granted = requestMode === "grant";
        if (granted) allowed = true;
        callback(granted);
      },
    },
    storage: {
      local: {
        get(_keys: unknown, callback: (value: unknown) => void) {
          if (readFails) fail(() => callback({}));
          else callback(structuredClone(stored));
        },
        set(patch: Partial<typeof stored>, callback: () => void) {
          if (writeFails) {
            fail(callback);
            return;
          }
          writes.push(structuredClone(patch));
          Object.assign(stored, patch);
          callback();
        },
      },
      onChanged: {
        addListener(listener: (changes: StorageChanges | undefined, areaName?: string) => void) {
          storageChangeListeners.push(listener);
        },
        removeListener(listener: (changes: StorageChanges | undefined, areaName?: string) => void) {
          const index = storageChangeListeners.indexOf(listener);
          if (index >= 0) storageChangeListeners.splice(index, 1);
        },
      },
    },
  };
  const document = {
    createElement: (tag: string) => new HostNode(tag),
    head: { appendChild() {} },
    querySelector: () => null,
  };
  function promiseApi<Args extends unknown[], Result>(
    method: (...args: [...Args, (value: Result) => void]) => void,
    argCount: Args["length"],
  ) {
    return (...args: Args) => new Promise<Result>((resolve, reject) => {
      if (args.length !== argCount) throw new TypeError("Unexpected callback for Firefox browser API");
      method(...args, value => {
        if (lastError) reject(lastError);
        else resolve(value);
      });
    });
  }
  const scope = {
    ...(options.promiseOnly ? { browser: {
      runtime: { sendMessage: promiseApi(chrome.runtime.sendMessage, 1) },
      tabs: {
        query: promiseApi(chrome.tabs.query, 1),
        sendMessage: promiseApi(chrome.tabs.sendMessage, 2),
      },
      permissions: {
        contains: promiseApi(chrome.permissions.contains, 1),
        request: promiseApi(chrome.permissions.request, 1),
      },
      storage: {
        local: {
          get: promiseApi(chrome.storage.local.get, 1),
          set: promiseApi((patch: Partial<typeof stored>, done: (value: undefined) => void) => {
            chrome.storage.local.set(patch, () => done(undefined));
          }, 1),
        },
        onChanged: chrome.storage.onChanged,
      },
    } } : { chrome }),
    document,
    window: { close() { closed = true; } },
    Element: HostNode,
    HTMLElement: HostNode,
    SVGElement: HostNode,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    popupExports: undefined,
  };
  runInNewContext(code, scope);
  const api = scope.popupExports as unknown as {
    App: Component;
    createRenderer: typeof createRenderer;
    nextTick: typeof nextTick;
    i18next: i18n;
    I18NextVue: typeof I18NextVue;
    createSenderContext(options: unknown): unknown;
    createSettingsNavigation(options: unknown): DrawerNavigationFixture;
  };
  let navigation: DrawerNavigationFixture | undefined;
  if (options.backgroundTab) {
    const grants: Record<string, unknown> = {};
    const backgroundRuntime = {
      runtime: { id: "popup-test", getURL: (page: string) => `safari-web-extension://popup-test/${page}` },
      storage: { session: {
        get(key: string, callback: (value: unknown) => void) { callback({ [key]: grants[key] }); },
        set(values: Record<string, unknown>, callback?: () => void) { Object.assign(grants, values); callback?.(); },
        remove(key: string, callback: () => void) { delete grants[key]; callback(); },
      } },
      tabs: {
        query(_options: unknown, callback: (tabs: unknown[]) => void) { callback([options.backgroundTab]); },
        async get(id: number) {
          if (id === 1) return { id, url: tabUrl };
          if (id === options.backgroundTab?.id) return options.backgroundTab;
          throw new Error("tab unavailable");
        },
        sendMessage(tabId: number, message: { type: string; url?: string }, _options: unknown, callback: (value: unknown) => void) {
          delivered.push({ tabId, message });
          if (tabId !== 1) { callback({ ok: false }); return; }
          if (options.holdDrawerAck) pendingDrawerAck = callback;
          else callback({ ok: options.settingsOpen !== false });
        },
        async create(value: unknown) { standalone.push(value); return { id: 3 }; },
      },
    };
    navigation = api.createSettingsNavigation({
      runtime: backgroundRuntime,
      senderContext: api.createSenderContext({ runtime: backgroundRuntime, bilibiliService: {} }),
      diagnostics: {},
    });
    const ownPopupSender = { id: "popup-test", url: backgroundRuntime.runtime.getURL("popup.html") };
    navigate = (message) => navigation!.openDrawer(message, ownPopupSender);
  }
  await api.i18next.init({
    lng: options.language ?? "en",
    resources:
      options.language === "zh"
        ? { zh: { translation: zhLocale } }
        : { en: { translation: {} } },
  });
  const renderer = api.createRenderer<HostNode, HostNode>({
    createElement: (tag) => new HostNode(tag),
    createText: (text) => Object.assign(new HostNode("#text"), { text, nodeType: 3 }),
    createComment: (text) => Object.assign(new HostNode("#comment"), { text, nodeType: 8 }),
    setText(node, text) { node.text = text; },
    setElementText(node, text) { node.text = text; },
    parentNode: (node) => node.parentNode,
    nextSibling: (node) => node.parentNode?.children[node.parentNode.children.indexOf(node) + 1] ?? null,
    patchProp(node, key, _old, value) { node.props[key] = value; },
    setScopeId() {},
    insert(node, parent, anchor = null) {
      if (node.parentNode) node.parentNode.children.splice(node.parentNode.children.indexOf(node), 1);
      const index = anchor ? parent.children.indexOf(anchor) : parent.children.length;
      parent.children.splice(index, 0, node);
      node.parentNode = parent;
    },
    remove(node) {
      node.parentNode?.children.splice(node.parentNode.children.indexOf(node), 1);
      node.parentNode = null;
    }
  });
  const root = new HostNode("root");
  const app = renderer.createApp(api.App);
  app.use(api.I18NextVue, { i18next: api.i18next });
  app.mount(root);
  async function flush() {
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
    await api.nextTick();
  }
  function descendants(node: HostNode): HostNode[] {
    return [node, ...node.children.flatMap(descendants)];
  }
  function switches() { return descendants(root).filter((node) => node.props.role === "switch"); }
  function click(node: HostNode) {
    const event = { preventDefault() {}, stopPropagation() {} };
    const handlers = [node.props.onClick].flat() as Array<(event: unknown) => void>;
    for (const handler of handlers) handler(event);
  }
  await flush();
  function textOf(node: HostNode): string {
    return descendants(node).filter((item) => item.nodeType !== 8).map((item) => item.text).join("");
  }
  function statusRow(): HostNode {
    const row = descendants(root).find(
      (node) => node.props.class === "popup-row popup-status",
    );
    if (!row) throw new Error("popup 状态行缺失");
    return row;
  }
  function statusText(): string {
    const text = descendants(statusRow()).find(
      (node) => String(node.props.class ?? "").split(/\s+/).includes("popup-status-text"),
    );
    if (!text) throw new Error("popup 状态文案缺失");
    return textOf(text);
  }
  function indicator(): { tone: unknown; status: unknown; symbol: string } {
    const node = descendants(statusRow()).find(
      (item) => item.props.class === "popup-indicator",
    );
    if (!node) throw new Error("popup 状态指示器缺失");
    return {
      tone: node.props["data-tone"],
      status: node.props["data-status"],
      symbol: textOf(node),
    };
  }
  function rows(): HostNode[] {
    const popup = descendants(root).find((node) => node.props.class === "popup");
    if (!popup) throw new Error("popup 主体缺失");
    return popup.children.filter((node) => node.nodeType !== 8);
  }
  function buttons(): HostNode[] {
    return descendants(root).filter((node) => node.tagName === "button");
  }
  function focusOrder(): string[] {
    return descendants(root)
      .filter((node) => node.props.role === "switch"
        || String(node.props.class ?? "").includes("settings-link")
        || String(node.props.class ?? "").includes("popup-status-link"))
      .map((node) => String(node.props.class ?? "").includes("settings-link")
        ? "settings"
        : String(node.props.class ?? "").includes("popup-status-link") ? "translationStatus" : String(node.props["aria-label"]));
  }
  return {
    stored,
    writes,
    messages,
    delivered,
    navigationResults,
    standalone,
    setTabUrl: (value: string) => { tabUrl = value; },
    refresh: () => storageChangeListeners.forEach((listener) => listener({ enabled: { newValue: stored.enabled } }, "local")),
    completeFirstState() { pendingFirstState?.(state); pendingFirstState = undefined; },
    completeDrawerAck(ok: boolean) { pendingDrawerAck?.({ ok }); pendingDrawerAck = undefined; },
    authorizeDrawer: (url: string) => navigation!.authorizeDrawer({
      id: "popup-test", frameId: 2, url, tab: { id: 1, url: tabUrl },
    }),
    switches,
    buttons,
    rows,
    focusOrder,
    click,
    statusText,
    indicator,
    flush,
    isClosed: () => closed,
    setReadFails: (value: boolean) => { readFails = value; },
    setWriteFails: (value: boolean) => { writeFails = value; },
    setRequestMode: (mode: "grant" | "deny" | "hold") => { requestMode = mode; },
    completeRequest(granted: boolean) {
      if (granted) allowed = true;
      pendingRequest?.(granted);
      pendingRequest = null;
    },
    dispose: () => app.unmount(),
  };
}

const youtubeState = (second: unknown, playbackDiagnostics?: unknown) => ({
  url: "https://www.youtube.com/watch?v=arj7oStGLkU",
  siteId: "youtube",
  contextKey: siteForUrl("https://www.youtube.com/watch?v=arj7oStGLkU")!.contextKey,
  mediaId: "youtube:arj7oStGLkU",
  subtitleAvailability: "available",
  resolved: { first: { status: "ready" }, second },
  ...(playbackDiagnostics ? { playbackDiagnostics } : {}),
});

test.each([
  [{ status: "ready" }, "ready", "success", "popupStatusReady"],
  [{ status: "waiting" }, "ready", "pending", "popupStatusWaitingAi"],
  [{ status: "off" }, "firstOnly", "neutral", "popupStatusFirstOnly"],
  [{ status: "unavailable" }, "secondUnavailable", "neutral", "popupStatusSecondUnavailable"],
] as const)("第二字幕 %o 时状态报 %s、指示器 %s、文案取 %s", async (second, status, tone, key) => {
  const popup = await mountPopup(true, true, youtubeState(second));
  try {
    expect(popup.indicator()).toEqual({ tone, status, symbol: expect.any(String) });
    expect(popup.statusText()).toBe(key);
  } finally {
    popup.dispose();
  }
});

test("pending playback and stale replies cannot replace the latest popup status", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    holdFirstState: true,
    refreshedState: youtubeState({ status: "unavailable" }),
  });
  try {
    expect(popup.statusText()).toBe("commonLoading");
    popup.refresh();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusSecondUnavailable");
    popup.completeFirstState();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusSecondUnavailable");
  } finally {
    popup.dispose();
  }
});

test("the popup rereads a changed watch route before displaying its held reply", async () => {
  const nextUrl = "https://www.youtube.com/watch?v=abcdefghijk";
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    holdFirstState: true,
    refreshedState: { ...youtubeState({ status: "off" }), url: nextUrl,
      contextKey: "youtube:abcdefghijk", mediaId: "youtube:abcdefghijk" },
  });
  try {
    expect(popup.statusText()).toBe("commonLoading");
    expect(popup.switches().map(node => node.props["aria-checked"])).toEqual([true, true]);
    popup.setTabUrl(nextUrl);
    popup.completeFirstState();
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusFirstOnly");
  } finally { popup.dispose(); }
});

test("unsupported page keeps its status row, omits the site switch, and reflects master-off", async () => {
  const popup = await mountPopup(true, true, null, { tabUrl: "https://example.com/" });
  try {
    expect(popup.switches()).toHaveLength(1);
    expect(popup.rows()).toHaveLength(4);
    expect(popup.statusText()).toBe("popupStatusUnsupported");
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusDisabled");
  } finally {
    popup.dispose();
  }
});

test("popup uses the shared playback title and opens the Translation status group", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }, {
    source: "site", cue: { id: "4", status: "ready" }, inFlight: 0, failure: null, retryAt: null,
  }));
  try {
    expect(popup.statusText()).toBe("playbackStatusSiteTitle");
    const statusLink = popup.buttons().find((node) => String(node.props.class ?? "").includes("popup-status-link"));
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "translationStatus", "settings"]);
    expect(statusLink).toBeDefined();
    popup.click(statusLink!);
    await popup.flush();
    expect(popup.messages).toContainEqual(expect.objectContaining({ type: "BILAYER_OPEN_SETTINGS_DRAWER", tab: "data" }));
    expect(popup.isClosed()).toBe(true);
  } finally { popup.dispose(); }
});

test.each([true, false])("总关保留本站值 %s，点击不写存储，重开后可写", async (siteEnabled) => {
  const popup = await mountPopup(false, siteEnabled);
  try {
    const [globalSwitch, siteSwitch] = popup.switches();
    expect(siteSwitch.props.disabled).toBe(true);
    expect(siteSwitch.props["aria-checked"]).toBe(siteEnabled);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([]);
    expect(popup.stored.sites.youtube).toBe(siteEnabled);
    popup.click(globalSwitch);
    await popup.flush();
    expect(siteSwitch.props.disabled).toBe(false);
    expect(siteSwitch.props["aria-checked"]).toBe(siteEnabled);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([
      { enabled: true },
      { sites: { youtube: !siteEnabled, netflix: true, bilibili: true } }
    ]);
    expect(siteSwitch.props["aria-checked"]).toBe(!siteEnabled);
  } finally {
    popup.dispose();
  }
});

const actionButton = (popup: Awaited<ReturnType<typeof mountPopup>>) =>
  popup.buttons().filter((node) => node.props["data-bl2-part"] === "button");
const settingsRow = (popup: Awaited<ReturnType<typeof mountPopup>>) =>
  popup.buttons().find((node) => String(node.props.class ?? "").includes("settings-link"))!;

test("任一状态都只有四行：就绪、未授权、读取失败、操作失败", async () => {
  const ready = await mountPopup(true, true, youtubeState({ status: "ready" }));
  const unauthorized = await mountPopup(true, true, null, { authorize: false });
  const readFailure = await mountPopup(true, true, null, { readFails: true });
  const actionFailure = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    writeFails: true,
  });
  try {
    for (const popup of [ready, unauthorized, readFailure, actionFailure]) {
      expect(popup.rows()).toHaveLength(4);
    }
    actionFailure.click(actionFailure.switches()[0]);
    await actionFailure.flush();
    expect(actionFailure.rows()).toHaveLength(4);
    expect(actionFailure.statusText()).toBe("popupSaveFailed");
  } finally {
    for (const popup of [ready, unauthorized, readFailure, actionFailure]) popup.dispose();
  }
});

test("保存失败保留旧值，错误与重试留在第三行并可重试成功", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    writeFails: true,
  });
  try {
    const [globalSwitch] = popup.switches();
    popup.click(globalSwitch);
    await popup.flush();
    expect(popup.stored.enabled).toBe(true);
    expect(globalSwitch.props["aria-checked"]).toBe(true);
    expect(popup.statusText()).toBe("popupSaveFailed");
    expect(popup.indicator()).toEqual({ tone: "error", status: "error", symbol: "×" });
    popup.setWriteFails(false);
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.writes).toEqual([{ enabled: false }]);
    expect(popup.stored.enabled).toBe(false);
    expect(popup.statusText()).toBe("popupStatusDisabled");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("设置读取失败用行内 Reread，重读成功后回到已知状态", async () => {
  const popup = await mountPopup(true, true, null, { readFails: true });
  try {
    expect(popup.statusText()).toBe("popupReadFailed");
    expect(popup.indicator()).toEqual({ tone: "error", status: "error", symbol: "×" });
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "settings"]);
    popup.setReadFails(false);
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusUnavailable");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("授权忙时禁用动作，拒绝后错误留行内并可重试成功", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    authorize: false,
    request: "hold",
  });
  try {
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupAuthBusy");
    expect(actionButton(popup)[0].props["aria-busy"]).toBe(true);
    expect(actionButton(popup)[0].props.disabled).toBe(true);
    popup.completeRequest(false);
    await popup.flush();
    expect(popup.statusText()).toBe("popupAllowFailed");
    expect(popup.rows()).toHaveLength(4);
    popup.setRequestMode("grant");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusReady");
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("Firefox Promise API completes the popup permission, storage and settings actions", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    promiseOnly: true,
    authorize: false,
  });
  try {
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
    popup.click(actionButton(popup)[0]);
    await popup.flush();
    expect(popup.statusText()).toBe("popupStatusReady");
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.writes).toEqual([{ enabled: false }]);
    expect(popup.statusText()).toBe("popupStatusDisabled");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
  } finally {
    popup.dispose();
  }
});

test("总关时不出现授权动作：先报停用", async () => {
  const popup = await mountPopup(false, true, null, { authorize: false });
  try {
    expect(popup.statusText()).toBe("popupStatusDisabled");
    expect(popup.indicator()).toEqual({ tone: "neutral", status: "disabled", symbol: "—" });
    expect(actionButton(popup)).toHaveLength(0);
  } finally {
    popup.dispose();
  }
});

test("打开设置失败也只用第三行的错误与重试", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    settingsOpen: false,
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.rows()).toHaveLength(4);
    expect(actionButton(popup)).toHaveLength(1);
    expect(popup.isClosed()).toBe(false);
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 打开自己显示的视频，后台窗口不同也不误投递；仅 content ack 后关闭", async () => {
  const popup = await mountPopup(true, true, {
    url: "https://www.netflix.com/watch/80000001",
    siteId: "netflix", mediaId: "netflix:80000001", contextKey: "netflix:80000001",
    subtitleAvailability: "available",
    resolved: { first: { status: "ready" }, second: { status: "ready" } },
  }, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
    holdDrawerAck: true,
  });
  try {
    expect(popup.indicator().status).toBe("ready");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.delivered.map(({ tabId }) => tabId)).toEqual([1]);
    expect(popup.standalone).toEqual([]);
    expect(popup.isClosed()).toBe(false);
    popup.completeDrawerAck(true);
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    const url = popup.delivered[0]!.message.url!;
    expect(await popup.authorizeDrawer(url)).toMatchObject({ ok: true });
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 显示的上下文已经换片时拒绝旧目标，不打开另一 tab 或独立窗口", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
  });
  try {
    popup.setTabUrl("https://www.netflix.com/watch/80000003");
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.navigationResults).toEqual([{ ok: false, errorCode: "context_changed" }]);
    expect(popup.delivered).toEqual([]);
    expect(popup.standalone).toEqual([]);
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.isClosed()).toBe(false);
  } finally {
    popup.dispose();
  }
});

test("Netflix popup 定向 content 拒绝时保留真实失败，行内重试仍指向同片并等待 ack", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/watch/80000001",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
    holdDrawerAck: true,
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    popup.completeDrawerAck(false);
    await popup.flush();
    expect(popup.navigationResults).toEqual([{ ok: false, errorCode: "unavailable" }]);
    expect(popup.statusText()).toBe("popupSettingsFailed");
    expect(popup.isClosed()).toBe(false);
    popup.click(actionButton(popup)[0]!);
    await popup.flush();
    expect(popup.delivered.map(({ tabId }) => tabId)).toEqual([1, 1]);
    expect(popup.isClosed()).toBe(false);
    popup.completeDrawerAck(true);
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    expect(popup.standalone).toEqual([]);
  } finally {
    popup.dispose();
  }
});

test("非播放页 popup 保留独立设置语义，不借后台另一播放 tab 展开抽屉", async () => {
  const popup = await mountPopup(true, true, null, {
    tabUrl: "https://www.netflix.com/browse",
    backgroundTab: { id: 2, url: "https://www.netflix.com/watch/80000002" },
  });
  try {
    popup.click(settingsRow(popup));
    await popup.flush();
    expect(popup.isClosed()).toBe(true);
    expect(popup.delivered).toEqual([]);
    expect(popup.standalone).toEqual([{ url: "safari-web-extension://popup-test/settings.html?tab=subtitles" }]);
  } finally {
    popup.dispose();
  }
});

test("中文界面的保存失败正文为中文", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }), {
    language: "zh",
    writeFails: true,
  });
  try {
    popup.click(popup.switches()[0]);
    await popup.flush();
    expect(popup.statusText()).toBe(zhLocale.popupSaveFailed);
    expect(popup.statusText()).toContain("更改未保存");
  } finally {
    popup.dispose();
  }
});

test("Tab 顺序为全局 → 本站 → 设置", async () => {
  const popup = await mountPopup(true, true, youtubeState({ status: "ready" }));
  try {
    expect(popup.focusOrder()).toEqual(["subtitlesEnabled", "popupEnableSite", "settings"]);
  } finally {
    popup.dispose();
  }
});

test("未授权时本站开关仍可写意愿，授权与意愿分离", async () => {
  const popup = await mountPopup(true, true, null, { authorize: false });
  try {
    const siteSwitch = popup.switches()[1];
    expect(siteSwitch.props.disabled).toBe(false);
    popup.click(siteSwitch);
    await popup.flush();
    expect(popup.writes).toEqual([
      { sites: { youtube: false, netflix: true, bilibili: true } },
    ]);
    expect(popup.statusText()).toBe("popupStatusUnauthorized");
  } finally {
    popup.dispose();
  }
});

test("停用区分总关与本站关文案，中文界面同为中文", async () => {
  const globalOff = await mountPopup(false, true);
  const siteOff = await mountPopup(true, false);
  const siteOffZh = await mountPopup(true, false, null, { language: "zh" });
  try {
    expect(globalOff.statusText()).toBe("popupStatusDisabled");
    expect(siteOff.statusText()).toBe("popupStatusSiteOff");
    expect(siteOffZh.statusText()).toBe(zhLocale.popupStatusSiteOff);
    expect(siteOffZh.statusText()).toContain("已在此站点关闭");
  } finally {
    for (const popup of [globalOff, siteOff, siteOffZh]) popup.dispose();
  }
});
