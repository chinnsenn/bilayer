import vue from "@vitejs/plugin-vue";
import { DomElement, DomText, createDom } from "./domFixture.mjs";
import { prepareModuleGraph } from "./esm-test-loader.mjs";

const entries = {
  popup: new URL("../../../entrypoints/popup/main.ts", import.meta.url),
  onboarding: new URL("../../../entrypoints/onboarding/main.ts", import.meta.url),
  settings: new URL("../../../entrypoints/settings/main.ts", import.meta.url),
};

const graphs = new Map();

function graphFor(entry) {
  if (!graphs.has(entry)) {
    graphs.set(entry, prepareModuleGraph({ modules: { page: entries[entry] }, plugins: [] }));
  }
  return graphs.get(entry);
}

export async function openPage(
  entry,
  { language = "zh-CN", localeFails = false, userAgent = "Chrome", stored = {} } = {},
) {
  const graph = await graphFor(entry);
  const href = `chrome-extension://self/${entry}.html`;
  const dom = createDom({ href });
  const { document, window } = dom;
  const app = document.createElement("div");
  app.id = "app";
  document.body.appendChild(app);

  const requested = [];
  const runtime = {
    id: "self",
    getURL: (path) => `chrome-extension://self/${path}`,
    getManifest: () => ({}),
    lastError: null,
    sendMessage(_message, callback) {
      callback?.({ ok: true });
    },
    onMessage: { addListener() {}, removeListener() {} },
  };
  const storage = {
    local: {
      get(_keys, callback) {
        callback(stored);
      },
      set(_items, callback) {
        callback?.();
      },
    },
    onChanged: { addListener() {}, removeListener() {} },
  };
  const api = {
    runtime,
    i18n: { getUILanguage: () => language },
    storage,
    tabs: {
      query(_options, callback) {
        callback([{ id: 1, url: "https://www.netflix.com/watch/42" }]);
      },
      sendMessage(_id, _message, callback) {
        callback(null);
      },
    },
    permissions: {
      contains(_options, callback) {
        callback(true);
      },
      request(_options, callback) {
        callback?.(true);
      },
    },
  };

  const context = {
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    DOMException,
    structuredClone,
    Response,
    Request,
    Headers,
    Blob,
    performance,
    atob,
    btoa,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    crypto: globalThis.crypto,
    document,
    window,
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    navigator: { language, userAgent },
    location: { href, reload() {} },
    Node: DomElement,
    Element: DomElement,
    HTMLElement: DomElement,
    SVGElement: DomElement,
    Text: DomText,
    Comment: DomText,
    DocumentFragment: DomElement,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    Event: class {
      constructor(type, init) {
        this.type = type;
        this.bubbles = init?.bubbles ?? false;
      }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    FontFace: class {
      load() {
        return Promise.resolve(this);
      }
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async (url) => {
      requested.push(String(url));
      if (localeFails) throw new Error("Extension context invalidated.");
      throw new Error(`unexpected_fetch:${url}`);
    },
    chrome: api,
  };
  context.globalThis = context;

  const { modules } = graph.run(context);
  void modules.page;
  await settle();

  return {
    dom,
    document,
    requested,
    api,
    text: () => document.body.textContent,
  };
}

async function settle(rounds = 16) {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  }
}
