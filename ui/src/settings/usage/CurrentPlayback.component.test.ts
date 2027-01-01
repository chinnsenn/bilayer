import { Host, createHostRenderer, compileSfc } from "../../../../tests/runtime/helpers/vueHost";
import * as Vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../extension/locales/en.json";
import { isPlaybackDiagnosticsState } from "../../../../extension/src/diagnosticsTypes";
import { localeBcp47 } from "../../../../extension/src/localeRegistry";
import { mapPlaybackStatus } from "../../../../extension/src/playbackStatusCopy";
import { siteForUrl } from "../../../../extension/src/siteRegistry";
import { mediaIdOf } from "@/lib/pageState";
import type { BackgroundResult, CacheActionName, PageState, PlaybackDiagnosticsState, SettingsSource, TabRef } from "@/lib/runtime";
import type { DiagnosticsChanged, LiveTranslationCuePreview } from "../../../../extension/src/diagnosticsTypes";
import * as currentPlayback from "./currentPlayback";


const renderer = createHostRenderer(Host);

function t(key: string, options: Record<string, unknown> = {}): string {
  const locale: Record<string, string> = messages;
  const category = options.count === 1 ? "one" : "other";
  const plural = typeof options.count === "number" ? locale[`${key}_${category}`] ?? options[`defaultValue_${category}`] : undefined;
  const copy = plural ?? locale[key] ?? options.defaultValue ?? key;
  return Object.entries(options).reduce((result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)), String(copy));
}
const genericStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("div", attrs, slots.default?.() ?? []); },
});
const buttonStub = Vue.defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) { return () => Vue.h("button", attrs, slots.default?.() ?? []); },
});
const noticeStub = Vue.defineComponent({
  props: ["state", "message"],
  setup(props, { slots }) {
    return () => Vue.h("div", { "data-state": props.state }, [String(props.message ?? ""), ...(slots.action?.() ?? [])]);
  },
});
const confirmStub = Vue.defineComponent({
  props: ["open", "description", "busy", "error"],
  emits: ["confirm", "update:open"],
  setup(props, { emit }) {
    return () => props.open ? Vue.h("div", { role: "alertdialog" }, [
      String(props.description), String(props.error ?? ""),
      Vue.h("button", { disabled: props.busy, onClick: () => emit("confirm") }, "Confirm action"),
      Vue.h("button", { disabled: props.busy, onClick: () => emit("update:open", false) }, "Cancel action"),
    ]) : null;
  },
});

const stripStub = Vue.defineComponent({
  props: { state: { type: Object, required: true }, cues: { type: Array as Vue.PropType<readonly LiveTranslationCuePreview[]>, required: true } },
  setup(props) { return () => Vue.h("div", props.cues.map((cue) => cue.sourceText)); },
});
const modalMounted = vi.fn();
const modalStub = Vue.defineComponent({
  props: ["open"],
  emits: ["update:open"],
  setup(props, { emit }) {
    modalMounted();
    return () => props.open ? Vue.h("div", { role: "dialog" }, [
      Vue.h("button", { onClick: () => emit("update:open", false) }, "Close live view"),
    ]) : null;
  },
});

interface PlaybackPorts {
  queryActiveTabs: () => Promise<TabRef[]>;
  getTabState: (id: number, includeLivePreview?: boolean) => Promise<PageState | null>;
  getSettingsSource: () => Promise<BackgroundResult & { source?: SettingsSource | null }>;
  activatePlaybackTab: (tabId: number) => Promise<BackgroundResult>;
  cacheAction: (tabId: number, action: CacheActionName, mediaId: string) => Promise<BackgroundResult | null>;
  clearCache: (mediaId: string) => Promise<BackgroundResult>;
  retryProvider: (providerId?: string) => Promise<unknown>;
}
let ports: PlaybackPorts;
let tick: () => void;
let pollDelay: number;
let diagnosticsChanged: (change: Pick<DiagnosticsChanged, "kind">) => void;
let playbackChanged: (tabId: number) => void;
let providerHealthChanged: () => void;
let visibilityChanged: () => void;
let doc: { hidden: boolean };
const stopDiagnostics = vi.fn();
const stopPlaybackDiagnostics = vi.fn();
const stopProviderHealth = vi.fn();
const clearTimeoutStub = vi.fn();
let Playback: Vue.Component | undefined;
function buildPlayback(): Vue.Component {
  const filename = new URL("./CurrentPlayback.vue", import.meta.url).pathname;
  const code = compileSfc(filename);
  const output = { exports: {} as { default: Vue.Component } };
  const load = (id: string): unknown => {
    if (id === "vue") return Vue;
    if (id === "i18next-vue") return { useTranslation: () => ({ t, i18next: { language: "en" } }) };
    if (id === "@/components/soft/BlCard.vue") return { __esModule: true, default: genericStub };
    if (id === "@/components/soft/BlButton.vue") return { __esModule: true, default: buttonStub };
    if (id === "@/components/soft/BlConfirmDialog.vue") return { __esModule: true, default: confirmStub };
    if (id === "@/components/soft/BlNotice.vue") return { __esModule: true, default: noticeStub };
    if (id === "@/lib/runtime") return {
      activatePlaybackTab: (tabId: number) => ports.activatePlaybackTab(tabId),
      cacheAction: (tabId: number, action: CacheActionName, mediaId: string) => ports.cacheAction(tabId, action, mediaId),
      clearCache: (mediaId: string) => ports.clearCache(mediaId),
      getSettingsSource: () => ports.getSettingsSource(),
      getTabState: (id: number, includeLivePreview?: boolean) => ports.getTabState(id, includeLivePreview),
      onDiagnosticsChanged: (handler: typeof diagnosticsChanged) => { diagnosticsChanged = handler; return stopDiagnostics; },
      onPlaybackDiagnosticsChanged: (handler: typeof playbackChanged) => { playbackChanged = handler; return stopPlaybackDiagnostics; },
      onProviderHealthChanged: (handler: typeof providerHealthChanged) => { providerHealthChanged = handler; return stopProviderHealth; },
      queryActiveTabs: () => ports.queryActiveTabs(),
      retryProvider: (providerId?: string) => ports.retryProvider(providerId),
    };
    if (id === "@/lib/pageState") return { mediaIdOf };
    if (id === "../../../../extension/src/siteRegistry") return { siteForUrl };
    if (id === "../../../../extension/src/diagnosticsTypes") return { isPlaybackDiagnosticsState };
    if (id === "../../../../extension/src/localeRegistry") return { localeBcp47 };
    if (id === "../../../../extension/src/playbackStatusCopy") return { mapPlaybackStatus };
    if (id === "./currentPlayback") return currentPlayback;
    if (id === "./translationLive") return { liveTone: () => "coral" };
    if (id === "./TranslationLiveStrip.vue") return { __esModule: true, default: stripStub };
    if (id === "./TranslationLiveModal.vue") return { __esModule: true, default: modalStub };
    throw new Error(`Unexpected SFC dependency: ${id}`);
  };
  new Function("require", "module", "exports", code)(load, output, output.exports);
  return output.exports.default;
}

function hostText(node: Host): string {
  return node.text + node.children.map(hostText).join("");
}
interface MountedPlayback {
  app: Vue.App<Host>;
  text: () => string;
  all: () => Host[];
  click: (name: string) => void;
}
function mountPlayback(props: Record<string, unknown> = {}): MountedPlayback {
  const root = new Host("root");
  Playback ??= buildPlayback();
  const Component = Playback;
  const app = renderer.createApp({ setup: () => () => Vue.h(Component, { ...props }) });
  app.mount(root);
  const all = () => root.children.flatMap(function walk(node: Host): Host[] { return [node, ...node.children.flatMap(walk)]; });
  const text = () => hostText(root);
  function click(name: string): void {
    const button = all().find((node) => node.tag === "button" && (node.props["aria-label"] ?? hostText(node)) === name);
    if (!button) throw new Error(`Missing button: ${name}`);
    (button.props.onClick as (event: { currentTarget: Host }) => void)({ currentTarget: button });
  }
  return { app, text, all, click };
}
async function flush(): Promise<void> {
  for (let index = 0; index < 12; index++) await Vue.nextTick();
}
function status(source: PlaybackDiagnosticsState["source"], fields: Partial<PlaybackDiagnosticsState> = {}): PlaybackDiagnosticsState {
  return { source, cue: null, inFlight: 0, failure: null, retryAt: null, ...fields };
}
function netflixState(id: number, playbackDiagnostics: PlaybackDiagnosticsState): PageState {
  return {
    siteId: "netflix", url: `https://www.netflix.com/watch/${id}`,
    contextKey: `netflix:${id}`, mediaId: `netflix:${id}`, playbackDiagnostics,
  };
}

const netflixTab = { id: 7, url: "https://www.netflix.com/watch/42", title: "Episode — Netflix" };

it("rejects a self-consistent old route after refreshing the current playback tab", async () => {
  const stale = Promise.withResolvers<PageState>();
  ports.getTabState = vi.fn()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValue(netflixState(42, status("site")));
  const onStatus = vi.fn();
  const view = mountPlayback({ onStatus });
  try {
    await flush();
    expect(view.all().some(node => node.props["aria-busy"] === "true")).toBe(true);
    stale.resolve(netflixState(99, status("site")));
    await flush();
    expect(onStatus).not.toHaveBeenCalled();
    tick();
    await flush();
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: "site" }), "netflix:42");
  } finally { view.app.unmount(); }
});
const liveCue: LiveTranslationCuePreview = { key: "live-one", timeMs: 10_000, sourceText: "Private live subtitle", translatedText: null, status: "translating" };
beforeEach(() => {
  ports = {
    queryActiveTabs: vi.fn(async () => [netflixTab]),
    getTabState: async () => netflixState(42, status("ai")),
    getSettingsSource: vi.fn(async () => ({ ok: true, source: { tabId: 7, siteId: "netflix", contextKey: "netflix:42" } })),
    activatePlaybackTab: vi.fn(async () => ({ ok: true })),
    cacheAction: vi.fn(async (_tabId: number, _action: CacheActionName, mediaId: string) => ({ ok: true, mediaId })),
    clearCache: vi.fn(async () => ({ ok: true })),
    retryProvider: vi.fn(async () => null),
  };
  vi.clearAllMocks();
  doc = { hidden: false };
  vi.stubGlobal("document", Object.assign(doc, {
    addEventListener: vi.fn((_kind: string, listener: () => void) => { visibilityChanged = listener; }),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("window", {
    setTimeout: (callback: () => void, delay: number) => { tick = callback; pollDelay = delay; return 1; },
    clearTimeout: clearTimeoutStub, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

function withinPlayback(run: (view: MountedPlayback) => Promise<void>, props?: Record<string, unknown>) {
  return async () => {
    const view = mountPlayback(props);
    try { await run(view); } finally { view.app.unmount(); }
  };
}

describe("CurrentPlayback scenarios", () => {
  it("keeps the first pending read distinct from the no-playback card", async () => {
    const tabs = Promise.withResolvers<TabRef[]>();
    ports.queryActiveTabs = () => tabs.promise;
    await withinPlayback(async (view) => {
      await flush();
      expect(view.text()).toContain(messages.diagnosticsLoading);
      expect(view.text()).not.toContain("No supported video detected");
      tabs.resolve([]);
      await flush();
      expect(view.text()).toContain("No supported video detected");
    })();
  });

  it("shows a minimal platform card with a ready cue and verified video name", async () => {
    ports.getTabState = async () => netflixState(42, status("site", {
      cue: { id: "1", status: "ready" }, newTranslatedCues: 0, cacheHits: 0,
    }));
    await withinPlayback(async (view) => {
      await flush();
      expect(view.text()).toContain(messages.playbackStatusSiteTitle);
      expect(view.text()).toContain("Netflix · Episode");
      expect(view.text()).toContain(messages.diagnosticsPlaybackCueReady);
      expect(view.text()).not.toMatch(/OpenAI|0 lines|New AI translations|Retranslate this video/);
    }, { providerName: "OpenAI", providerModel: "gpt-4o-mini" })();
  });

  it("reads the bound drawer's live cues and counters at the active cadence without mounting a modal", async () => {
    ports.getTabState = vi.fn(async () => ({ ...netflixState(42, status("ai", {
      cue: { id: "1", status: "ready" }, inFlight: 2, translatedAheadMs: 15_000,
      providerName: "OpenAI", newTranslatedCues: 0, cacheHits: 1,
    })), liveTranslationPreview: [liveCue] }));
    const onStatus = vi.fn();
    await withinPlayback(async (view) => {
      await flush();
      expect(ports.queryActiveTabs).not.toHaveBeenCalled();
      expect(ports.getSettingsSource).toHaveBeenCalledTimes(1);
      expect(view.text()).toContain("OpenAI · gpt-4o-mini");
      expect(pollDelay).toBe(450);
      expect(ports.getTabState).toHaveBeenCalledExactlyOnceWith(7, true);
      expect(view.text()).toContain(liveCue.sourceText);
      expect(view.text()).not.toContain("Expand live view");
      expect(modalMounted).not.toHaveBeenCalled();
      expect(view.text()).toContain("0 lines");
      expect(view.text()).toContain("1 line");
      expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ source: "ai", inFlight: 2 }), "netflix:42");
      tick();
      await flush();
      expect(onStatus).toHaveBeenCalledTimes(1);
      ports.getTabState = async () => netflixState(56, status("ai"));
      tick();
      await flush();
      expect(onStatus).toHaveBeenLastCalledWith(null, null);
      expect(view.text()).toContain("No supported video detected");
    }, { drawer: true, providerName: "OpenAI", providerModel: "gpt-4o-mini", onStatus })();
  });

  it("opts into the verified video, accelerates with the modal open, and stops reading while hidden or inactive", async () => {
    const props = Vue.reactive({ active: true, drawer: false, onStatus: vi.fn() });
    const read = vi.fn(async (_id: number, includeLivePreview?: boolean) => ({ ...netflixState(42, status("ai")),
      ...(includeLivePreview ? { liveTranslationPreview: [liveCue] } : {}),
    }));
    ports.getTabState = read;
    const mounted = mountPlayback(props);
    try {
      await flush();
      expect(read.mock.calls).toEqual([[7, false], [7, true]]);
      expect(mounted.text()).toContain(liveCue.sourceText);
      expect(props.onStatus).toHaveBeenCalledExactlyOnceWith(status("ai"), "netflix:42");
      expect(pollDelay).toBe(2000);
      mounted.click("Expand live view");
      await flush();
      expect(pollDelay).toBe(450);
      expect(mounted.all().some((node) => node.props.role === "dialog")).toBe(true);
      mounted.click("Close live view");
      await flush();
      expect(pollDelay).toBe(2000);

      doc.hidden = true;
      visibilityChanged();
      expect(clearTimeoutStub).toHaveBeenCalled();
      tick();
      diagnosticsChanged({ kind: "start" });
      expect(read).toHaveBeenCalledTimes(2);
      doc.hidden = false;
      visibilityChanged();
      await flush();
      expect(read).toHaveBeenCalledTimes(3);
      playbackChanged(99);
      await flush();
      expect(read).toHaveBeenCalledTimes(3);
      playbackChanged(7);
      await flush();
      expect(read).toHaveBeenCalledTimes(4);
      diagnosticsChanged({ kind: "finish" });
      await flush();
      expect(read).toHaveBeenCalledTimes(5);

      props.active = false;
      await flush();
      diagnosticsChanged({ kind: "finish" });
      tick();
      await flush();
      expect(read).toHaveBeenCalledTimes(5);
    } finally {
      mounted.app.unmount();
    }
    expect(stopDiagnostics).toHaveBeenCalledTimes(1);
    expect(stopPlaybackDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("drops a pending discovery when the tab goes hidden and requests preview only after resuming", async () => {
    const pending = Promise.withResolvers<PageState>();
    const read = vi.fn<(id: number, includeLivePreview?: boolean) => Promise<PageState | null>>()
      .mockReturnValueOnce(pending.promise).mockResolvedValue(netflixState(42, status("ai")));
    ports.getTabState = read;
    await withinPlayback(async (view) => {
      await flush();
      expect(read.mock.calls).toEqual([[7, false]]);
      doc.hidden = true;
      visibilityChanged();
      pending.resolve(netflixState(42, status("ai")));
      await flush();
      expect(read.mock.calls).toEqual([[7, false]]);
      expect(view.text()).toContain(messages.diagnosticsLoading);
      doc.hidden = false;
      visibilityChanged();
      await flush();
      expect(read.mock.calls).toEqual([[7, false], [7, false], [7, true]]);
      expect(view.text()).toContain("Expand live view");
    })();
  });

  it("closes the open modal when the surface becomes a bound drawer", async () => {
    const props = Vue.reactive({ drawer: false });
    const mounted = mountPlayback(props);
    try {
      await flush();
      mounted.click("Expand live view");
      await flush();
      expect(mounted.all().some((node) => node.props.role === "dialog")).toBe(true);
      props.drawer = true;
      await flush();
      expect(mounted.all().some((node) => node.props.role === "dialog")).toBe(false);
      expect(mounted.text()).not.toContain("Expand live view");
      expect(ports.getSettingsSource).toHaveBeenCalledOnce();
    } finally {
      mounted.app.unmount();
    }
  });

  it("shows failure recovery and forwards the reason action for the validated status", async () => {
    const failure = { classification: "user_action", reason: "auth", batchId: "test-batch" } as const;
    ports.getTabState = async () => netflixState(42, status("ai", { failure, inFlight: 1, cacheHits: 1 }));
    const onNavigate = vi.fn();
    const onOpenReason = vi.fn();
    const onStatus = vi.fn();
    await withinPlayback(async (view) => {
      await flush();
      expect(view.text()).toContain(messages.playbackTranslationAuth);
      expect(view.text()).toContain(messages.playbackStatusNeedsActionShortTitle);
      expect(view.text()).not.toMatch(/Retranslate this video|Translating 1 batch/);
      view.click("Open AI settings");
      view.click(messages.playbackViewReason);
      expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ failure }), "netflix:42");
      expect(onNavigate).toHaveBeenCalledWith("ai");
      expect(onOpenReason).toHaveBeenCalledWith();
    }, { onNavigate, onOpenReason, onStatus })();
  });

  it("keeps the warning treatment without a zero-second retry after the deadline", async () => {
    ports.getTabState = async () => netflixState(42, status("ai", {
      failure: { classification: "rate_limit", reason: "rate_limit", batchId: "private" },
      retryAt: Date.now() - 1000,
    }));
    await withinPlayback(async (view) => {
      await flush();
      const band = view.all().find((node) => node.props.class === "pb-band playback-status");
      expect(band?.props["data-tone"]).toBe("warning");
      expect(view.text()).toContain(messages.playbackStatusRateLimitDetail);
      expect(view.text()).not.toContain("in 0 seconds");
    })();
  });

  it("lists both identified videos and resolves just the selected video after activation", async () => {
    const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    ports.queryActiveTabs = async () => [netflixTab, { id: 9, url, title: "Music - YouTube" }];
    ports.getTabState = async (id) => id === 7 ? netflixState(42, status("site")) : {
      siteId: "youtube", url, contextKey: "youtube:dQw4w9WgXcQ", mediaId: "youtube:dQw4w9WgXcQ",
      playbackDiagnostics: status("cached"),
    };
    const onStatus = vi.fn();
    await withinPlayback(async (view) => {
      await flush();
      expect(view.text()).toContain("2 video tabs detected");
      expect(view.text()).toContain("Episode · Platform subtitles");
      expect(view.text()).toContain("Music · Cached translation");
      expect(onStatus).not.toHaveBeenCalled();
      view.click("Switch to YouTube · Music");
      await flush();
      expect(ports.activatePlaybackTab).toHaveBeenCalledWith(9);
      expect(view.text()).toContain(messages.playbackStatusCachedTitle);
      expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ source: "cached" }), "youtube:dQw4w9WgXcQ");
    }, { onStatus })();
  });

  it("manually retries a failed playback read", async () => {
    ports.getTabState = async () => null;
    await withinPlayback(async (view) => {
      await flush();
      expect(view.text()).toContain(messages.diagnosticsPlaybackUnavailable);
      ports.getTabState = async () => netflixState(42, status("site"));
      view.click(messages.diagnosticsPlaybackRefresh);
      await flush();
      expect(view.text()).toContain(messages.playbackStatusSiteTitle);
    })();
  });
});

describe("CurrentPlayback cache actions", () => {
  it("confirms potential charges and sends retranslation to the verified tab without clearing saved cache", withinPlayback(async (view) => {
    await flush();
    view.click("Retranslate this video");
    await flush();
    expect(view.text()).toContain("Your provider may charge");
    expect(ports.cacheAction).not.toHaveBeenCalled();
    view.click("Cancel action");
    await flush();
    expect(ports.cacheAction).not.toHaveBeenCalled();
    view.click("Retranslate this video");
    await flush();
    view.click("Confirm action");
    await flush();
    expect(ports.cacheAction).toHaveBeenCalledExactlyOnceWith(7, "retranslate", "netflix:42");
    expect(ports.clearCache).not.toHaveBeenCalled();
    expect(view.text()).toContain("Retranslation requested for this video");
  }));

  it("rejects a stale drawer target even when the new grant matches the new video", withinPlayback(async (view) => {
    await flush();
    view.click("Retranslate this video");
    await flush();
    ports.getTabState = async () => netflixState(56, status("ai"));
    ports.getSettingsSource = async () => ({ ok: true, source: { tabId: 7, siteId: "netflix", contextKey: "netflix:56" } });
    view.click("Confirm action");
    await flush();
    expect(ports.cacheAction).not.toHaveBeenCalled();
    expect(ports.clearCache).not.toHaveBeenCalled();
    expect(view.text()).toContain("Could not verify the current video");
  }, { drawer: true }));

  it("waits for scoped storage clearing and reports an unacknowledged playback reset as partial success", withinPlayback(async (view) => {
    const cleared = Promise.withResolvers<BackgroundResult>();
    ports.clearCache = vi.fn(() => cleared.promise);
    ports.cacheAction = vi.fn(async () => null);
    await flush();
    view.click("Clear this video’s cache");
    await flush();
    view.click("Confirm action");
    await flush();
    expect(ports.clearCache).toHaveBeenCalledExactlyOnceWith("netflix:42");
    expect(ports.cacheAction).not.toHaveBeenCalled();
    cleared.resolve({ ok: true });
    await flush();
    expect(ports.cacheAction).toHaveBeenCalledExactlyOnceWith(7, "clear-current", "netflix:42");
    expect(view.text()).toContain("saved cache was cleared, but its playback tab could not be refreshed");
  }));

  it("reports a successful clear only after the playback tab acknowledges the same video", withinPlayback(async (view) => {
    await flush();
    view.click("Clear this video’s cache");
    await flush();
    view.click("Confirm action");
    await flush();
    expect(ports.clearCache).toHaveBeenCalledExactlyOnceWith("netflix:42");
    expect(ports.cacheAction).toHaveBeenCalledExactlyOnceWith(7, "clear-current", "netflix:42");
    expect(view.text()).toContain("This video’s cache was cleared");
    expect(view.all().some((node) => node.props.role === "alertdialog")).toBe(false);
  }));

  it("keeps a failed storage clear in the confirmation and skips the playback reset", withinPlayback(async (view) => {
    ports.clearCache = vi.fn(async () => ({ ok: false, errorCode: "storage_unavailable" }));
    await flush();
    view.click("Clear this video’s cache");
    await flush();
    view.click("Confirm action");
    await flush();
    expect(ports.cacheAction).not.toHaveBeenCalled();
    expect(view.all().some((node) => node.props.role === "alertdialog")).toBe(true);
    expect(view.text()).toContain("Could not clear this video’s cache");
  }));
});

describe("CurrentPlayback provider health retry", () => {
  it("shows Retry on user_action failure and calls retryProvider, then refreshes on health broadcast", async () => {
    ports.getTabState = vi.fn(async () => netflixState(42, status("ai", {
      failure: { classification: "user_action", reason: "configuration", batchId: "b1" },
    })));
    await withinPlayback(async (view) => {
      await flush();
      view.click(messages.settingsRetry);
      await flush();
      expect(ports.retryProvider).toHaveBeenCalledTimes(1);
      ports.getTabState = vi.fn(async () => netflixState(42, status("ai")));
      providerHealthChanged();
      await flush();
      expect(view.text()).not.toContain(messages.playbackStatusNeedsActionShortTitle);
    })();
  });

  it("hides Retry when no provider is configured", async () => {
    ports.getTabState = async () => netflixState(42, status("ai", {
      failure: { classification: "user_action", reason: "provider_missing" },
    }));
    await withinPlayback(async (view) => {
      await flush();
      expect(view.all().some((node) => node.tag === "button" && hostText(node) === messages.settingsRetry)).toBe(false);
    })();
  });
});
