import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as rt from "./runtime";

type Reply = unknown;
let sent: Array<{ target: "background" | "tab"; tabId?: number; message: Record<string, unknown> }>;
let reply: Reply;
let lastError: { message: string } | undefined;
let messageListeners: Array<(...args: unknown[]) => void>;

beforeEach(() => {
  sent = [];
  reply = { ok: true };
  lastError = undefined;
  messageListeners = [];
  const chrome = {
    runtime: {
      id: "ext-id",
      get lastError() { return lastError; },
      sendMessage(message: Record<string, unknown>, cb: (r: Reply) => void) {
        sent.push({ target: "background", message });
        cb(reply);
      },
      onMessage: {
        addListener: (l: (...args: unknown[]) => void) => messageListeners.push(l),
        removeListener: (l: (...args: unknown[]) => void) => messageListeners.splice(messageListeners.indexOf(l), 1),
      },
    },
  };
  (globalThis as Record<string, unknown>).chrome = chrome;
  delete (globalThis as Record<string, unknown>).browser;
});
afterEach(() => { delete (globalThis as Record<string, unknown>).chrome; });


describe("失败收敛", () => {
  it("后台 lastError -> {ok:false, errorCode:'unavailable'}，不 reject", async () => {
    lastError = { message: "boom" };
    await expect(rt.testProvider({ kind: "saved", providerId: "x" })).resolves.toMatchObject({
      ok: false, errorCode: "unavailable", error: "boom",
    });
  });

  it("tab 代理请求全部经 runtime.sendMessage 发送且不依赖 chrome.tabs", async () => {
    reply = { ok: true, state: { siteId: "youtube" } };
    await expect(rt.getTabState(9)).resolves.toEqual({ siteId: "youtube" });
    reply = { ok: true, result: { ok: true } };
    await expect(rt.reloadTab(9)).resolves.toEqual({ ok: true });
    await expect(rt.cacheAction(9, "retranslate", "youtube:abc")).resolves.toEqual({ ok: true });
    reply = { ok: true, tabs: [{ id: 9, url: "https://www.youtube.com/watch?v=abc", title: "Sample title" }] };
    await expect(rt.queryActiveTabs()).resolves.toEqual([{ id: 9, url: "https://www.youtube.com/watch?v=abc", title: "Sample title" }]);
    reply = { ok: true };
    await expect(rt.activatePlaybackTab(9)).resolves.toEqual({ ok: true });
    await expect(rt.openOnboardingPage()).resolves.toEqual({ ok: true });
    expect(sent).toEqual([
      { target: "background", message: { type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 9 } },
      { target: "background", message: { type: "BILAYER_SETTINGS_RELOAD_TAB", tabId: 9 } },
      { target: "background", message: { type: "BILAYER_SETTINGS_CACHE_ACTION", tabId: 9, action: "retranslate", mediaId: "youtube:abc" } },
      { target: "background", message: { type: "BILAYER_SETTINGS_QUERY_ACTIVE_TABS" } },
      { target: "background", message: { type: "BILAYER_SETTINGS_ACTIVATE_PLAYBACK_TAB", tabId: 9 } },
      { target: "background", message: { type: "BILAYER_OPEN_ONBOARDING" } },
    ]);
  });

  it("只有显式请求带实时句流标志", async () => {
    const state = { liveTranslationPreview: [{ key: "cue-1", timeMs: 0, sourceText: "Live", translatedText: null, status: "translating" }] };
    reply = { ok: true, state };
    await expect(rt.getTabState(9, true)).resolves.toEqual(state);
    expect(sent).toEqual([{ target: "background", message: { type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: 9, includeLivePreview: true } }]);
  });

  it("完整设置按分类交给后台打开，失败不冒充成功", async () => {
    await expect(rt.openSettingsPage("data")).resolves.toEqual({ ok: true });
    expect(sent).toEqual([{ target: "background", message: { type: "BILAYER_OPEN_SETTINGS", tab: "data" } }]);
    reply = { ok: false, errorCode: "unavailable" };
    await expect(rt.openSettingsPage("ai")).resolves.toEqual({ ok: false, errorCode: "unavailable" });
    lastError = { message: "window unavailable" };
    await expect(rt.openSettingsPage("appearance")).resolves.toMatchObject({ ok: false, errorCode: "unavailable" });
  });

  it("代理后台 lastError -> getTabState/reloadTab/cacheAction 返回 null，queryActiveTabs 返回 []", async () => {
    lastError = { message: "no receiver" };
    await expect(rt.getTabState(1)).resolves.toBeNull();
    await expect(rt.reloadTab(1)).resolves.toBeNull();
    await expect(rt.cacheAction(1, "clear-all")).resolves.toBeNull();
    await expect(rt.queryActiveTabs()).resolves.toEqual([]);
  });

  it("当前播放可区分空列表、浏览器查询不完整与代理拒绝", async () => {
    reply = { ok: true, tabs: [] };
    await expect(rt.queryActiveTabs({ throwOnFailure: true })).resolves.toEqual([]);

    const tab = { id: 7, url: "https://www.netflix.com/watch/42" };
    reply = { ok: true, tabs: [tab], incomplete: true };
    await expect(rt.queryActiveTabs({ throwOnFailure: true })).rejects.toThrow("Could not query playback tabs");
    await expect(rt.queryActiveTabs()).resolves.toEqual([tab]);

    reply = { ok: false, errorCode: "unavailable" };
    await expect(rt.queryActiveTabs({ throwOnFailure: true })).rejects.toThrow("Could not query playback tabs");
    await expect(rt.queryActiveTabs()).resolves.toEqual([]);
  });

  it("无 chrome 时仍不抛错", async () => {
    delete (globalThis as Record<string, unknown>).chrome;
    await expect(rt.getSettingsSource()).resolves.toMatchObject({ ok: false });
    await expect(rt.getTabState(1)).resolves.toBeNull();
    await expect(rt.queryActiveTabs()).resolves.toEqual([]);
    await expect(rt.openOnboardingPage()).resolves.toMatchObject({ ok: false });
    await expect(rt.openSettingsPage("subtitles")).resolves.toMatchObject({ ok: false });
  });
});

describe("glossary drawer navigation", () => {
  const target = { mediaId: "", contextKey: "", sourceLanguage: "es", targetLanguage: "ko",
    workId: "wikidata:Q123", entityId: "Q17", intent: "edit" as const };

  it("keeps diagnostic references unchanged while reading an authorized glossary selection", async () => {
    const glossary = { ...target, mediaId: "youtube:abcdefghijk", contextKey: "youtube:abcdefghijk", token: "glossary-token" };
    const request = { token: "diagnostic-token", primary: { id: 12, generation: 0, task: "translation" } };
    reply = { ok: true, request, glossary };
    await expect(rt.authorizeSettingsDrawer()).resolves.toEqual(reply);
    expect(sent).toEqual([{ target: "background", message: { type: "BILAYER_AUTHORIZE_SETTINGS_DRAWER" } }]);
  });

  it("delivers an authorized local selection without URL navigation and releases its listener", async () => {
    const glossary = { ...target, token: "glossary-token" };
    const selected = vi.fn();
    const off = rt.onGlossaryDrawer(selected);
    try {
      reply = { ok: true, glossary };
      await expect(rt.openGlossaryDrawer(target)).resolves.toEqual(reply);
      expect(selected).toHaveBeenCalledExactlyOnceWith(glossary);
      expect(sent).toEqual([{ target: "background", message: { type: "BILAYER_OPEN_GLOSSARY", target } }]);
      off();
      await rt.openGlossaryDrawer(target);
      expect(selected).toHaveBeenCalledOnce();
    } finally { off(); }
  });

  it("ignores a late response after a newer local glossary navigation", async () => {
    const pending: Array<(value: Reply) => void> = [];
    globalThis.chrome.runtime.sendMessage = ((_message: unknown, callback: (value: Reply) => void) => { pending.push(callback); }) as typeof chrome.runtime.sendMessage;
    const selected = vi.fn();
    const off = rt.onGlossaryDrawer(selected);
    try {
      const older = rt.openGlossaryDrawer(target);
      const latestTarget = { ...target, entityId: "Q18" };
      const newer = rt.openGlossaryDrawer(latestTarget);
      const latest = { ...latestTarget, token: "latest" };
      pending[1]!({ ok: true, glossary: latest });
      await newer;
      pending[0]!({ ok: true, glossary: { ...target, token: "older" } });
      await expect(older).resolves.toEqual({ ok: false, errorCode: "context_changed" });
      expect(selected).toHaveBeenCalledExactlyOnceWith(latest);
    } finally { off(); }
  });

  it("does not apply a selection from a rejected or missing response", async () => {
    const selected = vi.fn();
    const off = rt.onGlossaryDrawer(selected);
    try {
      reply = { ok: false, errorCode: "context_changed", glossary: { ...target, token: "wrong" } };
      await expect(rt.openGlossaryDrawer(target)).resolves.toMatchObject({ ok: false, errorCode: "context_changed" });
      lastError = { message: "unavailable" };
      await expect(rt.openGlossaryDrawer(target)).resolves.toMatchObject({ ok: false });
      expect(selected).not.toHaveBeenCalled();
    } finally { off(); }
  });
});

describe("onSelectSettingsTab", () => {
  it("合法分组回 {ok:true, tab}", () => {
    rt.onSelectSettingsTab((tab) => tab === "ai");
    const respond: Reply[] = [];
    messageListeners[0]({ type: "BILAYER_SELECT_SETTINGS_TAB", tab: "ai" }, { id: "ext-id" }, (r: Reply) => respond.push(r));
    expect(respond).toEqual([{ ok: true, tab: "ai" }]);
  });

  it("未知分组回 configuration", () => {
    rt.onSelectSettingsTab(() => false);
    const respond: Reply[] = [];
    messageListeners[0]({ type: "BILAYER_SELECT_SETTINGS_TAB", tab: "nope" }, { id: "ext-id" }, (r: Reply) => respond.push(r));
    expect(respond).toEqual([{ ok: false, errorCode: "configuration" }]);
  });

  it("忽略其他消息类型与非自有 sender，取消订阅后移除监听", () => {
    const off = rt.onSelectSettingsTab(() => true);
    const respond: Reply[] = [];
    messageListeners[0]({ type: "OTHER", tab: "ai" }, { id: "ext-id" }, (r: Reply) => respond.push(r));
    messageListeners[0]({ type: "BILAYER_SELECT_SETTINGS_TAB", tab: "ai" }, { id: "evil" }, (r: Reply) => respond.push(r));
    expect(respond).toEqual([]);
    off();
    expect(messageListeners).toHaveLength(0);
  });
});

describe("onDiagnosticsChanged", () => {
  it("只处理自有合法通知，损坏版本/编号与陌生 sender 不触发，取消后释放", () => {
    let handled = 0;
    const off = rt.onDiagnosticsChanged(() => { handled++; });
    const event = { type: "BILAYER_DIAGNOSTICS_CHANGED", generation: 1, version: 3, kind: "finish", changedIds: [1] };
    messageListeners[0]?.(event, { id: "alien" });
    messageListeners[0]?.({ ...event, version: -1 }, { id: "ext-id" });
    messageListeners[0]?.({ ...event, changedIds: ["1"] }, { id: "ext-id" });
    messageListeners[0]?.({ ...event, kind: "other" }, { id: "ext-id" });
    expect(handled).toBe(0);
    messageListeners[0]?.(event, { id: "ext-id" }); expect(handled).toBe(1);
    off(); expect(messageListeners).toHaveLength(0);
  });

  it("实时刷新只采用当前扩展顶层播放页的浏览器标签身份", () => {
    const notify = vi.fn();
    const off = rt.onPlaybackDiagnosticsChanged(notify);
    const event = { type: "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED", tabId: 99 };
    for (const sender of [{ id: "alien", frameId: 0, tab: { id: 7 } }, { id: "ext-id", frameId: 1, tab: { id: 7 } }, { id: "ext-id", frameId: 0 }]) {
      messageListeners[0](event, sender);
    }
    messageListeners[0](event, { id: "ext-id", frameId: 0, tab: { id: 7 } });
    expect(notify).toHaveBeenCalledExactlyOnceWith(7);
    off();
    expect(messageListeners).toHaveLength(0);
  });

  it("无 runtime 时订阅与取消安全", () => {
    delete (globalThis as Record<string, unknown>).chrome;
    const off = rt.onDiagnosticsChanged(() => { throw new Error("unexpected event"); });
    off(); expect(messageListeners).toHaveLength(0);
  });
});
