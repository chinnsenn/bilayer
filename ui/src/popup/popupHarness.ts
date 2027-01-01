// [INPUT]: 真实工具栏、站点注册表、后台设置导航、Vue 测试渲染器与 WebExtension 桩。
// [OUTPUT]: 提供含独立窗口、权限与延迟回包控制的 mountPopup。
// [POS]: 工具栏组件测试共用的隔离浏览器环境。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { siteForUrl } from "../../../extension/src/siteRegistry";
import zhLocale from "../../../extension/locales/zh_CN.json";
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
  registrationFails?: boolean;
}

interface DrawerNavigationFixture {
  openDrawer(message: unknown, sender: unknown): Promise<unknown>;
  authorizeDrawer(sender: unknown): Promise<unknown>;
}

export async function mountPopup(
  enabled: boolean,
  siteEnabled = true,
  state: unknown = null,
  options: MountOptions = {},
) {
  const stored = { enabled, sites: { youtube: siteEnabled, netflix: true, bilibili: true } };
  const writes: unknown[] = [];
  const messages: unknown[] = [];
  const probes: unknown[] = [];
  const checkedPermissions: unknown[] = [];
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
        if ((message as { type?: string }).type === "BILAYER_SYNC_SITE_ACCESS") {
          callback({ ok: true, sites: [{ siteId: siteForUrl(tabUrl)?.siteId, granted: allowed,
            registration: options.registrationFails ? "unavailable" : "dynamic" }] });
          return;
        }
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
        probes.push([_id, structuredClone(_message)]);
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
        checkedPermissions.push(structuredClone(_options));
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
      hasOptionalAccess: async (id: string) => id === siteForUrl(tabUrl)?.siteId && allowed,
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
    await new Promise<void>(resolve => setTimeout(resolve, 0));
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
    probes,
    checkedPermissions,
    delivered,
    navigationResults,
    standalone,
    setTabUrl: (value: string) => { tabUrl = value; },
    setPageState: (value: unknown) => { state = value; },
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
