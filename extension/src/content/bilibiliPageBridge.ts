
import { injectScript } from "wxt/utils/inject-script";
import { asObject, sanitizePagePlayerResult } from "./bilibiliTracks";
import { createDeferred } from "./deferred";
import type { PagePlayerResult } from "./bilibiliTracks";
import type { MediaContext } from "../runtimeTypes";
import type { RuntimeMessageListener, RuntimeMessageSender, TimerHandle } from "./types";

const BRIDGE_SOURCE = "bilayer-bridge";
const PAGE_PLAYER_REQUEST_TIMEOUT_MS = 8500;

/** content 只用到 runtime 的 id、回调式 sendMessage 与 onMessage 装卸。 */
export interface BilibiliRuntime {
  runtime?: {
    id?: string;
    lastError?: { message?: string } | null;
    sendMessage?(message: unknown, callback?: (response?: unknown) => void): void;
    onMessage?: {
      addListener?(listener: RuntimeMessageListener): void;
      removeListener?(listener: RuntimeMessageListener): void;
    };
  };
}

/** 在途页面读取：finish 同时摘除登记并清定时器。 */
interface PendingPageRead {
  contextKey: string;
  cid: number;
  generation: number;
  finish(result: PagePlayerResult): void;
}

/** 页面侧最近一次读取失败：只用于把后台的通用 request_failed 细化到受限白名单原因。 */
export interface LastPageFailure {
  contextKey: string;
  cid: number;
  reason: "bridge_unavailable" | "native_unobserved" | "page_changed";
}

/** 原生变化事件的可观测状态：S4 实站取证需要区分「绑定成功」与「页面未暴露 player/nano」。 */
export interface BilibiliNativeEventState {
  bound: boolean;
  unavailable: boolean;
}

export interface BilibiliPageBridgeOptions {
  runtime?: BilibiliRuntime;
  pageWindow: Window & typeof globalThis;
  pageDocument: Document;
  isDisabled(): boolean;
  routeContext(url?: string): MediaContext | null;
  getVerifiedContext(): { contextKey: string; cid: number } | null;
  onPlayerObserved(): void;
  onNativeSubtitleChange(observationId: number): void;
}

export interface BilibiliPageBridge {
  injectBridge(): Promise<boolean>;
  start(): void;
  clearContext(options: { routeTransition: boolean; preserveContextKey: string }): void;
  getLastPageFailure(): LastPageFailure | null;
  nativeEventState(): BilibiliNativeEventState;
  dispose(): void;
}

export function createBilibiliPageBridge({
  runtime,
  pageWindow,
  pageDocument,
  isDisabled,
  routeContext,
  getVerifiedContext,
  onPlayerObserved,
  onNativeSubtitleChange
}: BilibiliPageBridgeOptions): BilibiliPageBridge {
  const pendingPageReads = new Map<string, PendingPageRead>();
  let bridgeInjection: Promise<boolean> | null = null;
  let pageRequestGeneration = 0;
  let lastObservedNotification = 0;
  let lastPageFailure: LastPageFailure | null = null;
  let nativeEventState: BilibiliNativeEventState = { bound: false, unavailable: false };

  function isTopFrame(): boolean {
    try { return pageWindow.top == null || pageWindow.top === pageWindow; }
    catch { return false; }
  }

  /**
   * 固定 WAR 路径注入：modifyScript 同步 async=false，构造期即发起。
   * 首条原生 WBI 请求越早被观察，读轨越不依赖播放器重发或用户操作。
   */
  function injectBridge(): Promise<boolean> {
    if (isDisabled() || !isTopFrame() || !["www.bilibili.com", "bilibili.com"].includes(pageWindow.location.hostname)) {
      return Promise.resolve(false);
    }
    if (bridgeInjection) return bridgeInjection;
    const injection = new Promise<boolean>((resolve) => {
      let settled = false;
      // 观察器回调在 disconnect 之后仍会跑完已入队的批次：注入在途时再次 append 会插两个桥。
      let appending = false;
      let readyObserver: MutationObserver | null = null;
      let timeout: TimerHandle | null = null;
      const finish = (ready: boolean): void => {
        if (settled) return;
        settled = true;
        readyObserver?.disconnect();
        pageDocument.removeEventListener?.("readystatechange", append);
        if (timeout !== null) clearTimeout(timeout);
        if (!ready) {
          Promise.resolve().then(() => {
            if (bridgeInjection === injection) bridgeInjection = null;
          });
        }
        resolve(ready);
      };
      const append = (): void => {
        if (settled || appending) return;
        if (isDisabled()) { finish(false); return; }
        if (!(pageDocument.documentElement || pageDocument.head)) return;
        appending = true;
        readyObserver?.disconnect();
        readyObserver = null;
        pageDocument.removeEventListener?.("readystatechange", append);
        void injectScript("/bilibili-page-bridge.js", {
          modifyScript: (script) => { script.async = false; }
        }).then(() => finish(true), () => finish(false));
      };
      append();
      if (!settled && !(pageDocument.documentElement || pageDocument.head)) {
        const MutationObserverClass = pageWindow.MutationObserver ?? globalThis.MutationObserver;
        if (typeof MutationObserverClass === "function") {
          readyObserver = new MutationObserverClass(append);
          readyObserver.observe(pageDocument, { childList: true, subtree: true });
        } else pageDocument.addEventListener?.("readystatechange", append);
        timeout = setTimeout(() => finish(false), 3000);
      }
    });
    bridgeInjection = injection;
    return injection;
  }

  /** 页面侧原因有限且只用于细化诊断；"page_changed" 不记录，避免覆盖真实换片证据。 */
  function recordPageFailure(contextKey: string, cid: number, reason: string): void {
    const normalized: LastPageFailure["reason"] = reason === "bridge_unavailable"
      ? "bridge_unavailable"
      : reason === "page_changed" ? "page_changed" : "native_unobserved";
    lastPageFailure = { contextKey, cid, reason: normalized };
  }

  function requestPlayerFromPage(
    { requestId, contextKey, cid, generation }:
      { requestId: string; contextKey: string; cid: number; generation: number }
  ): Promise<PagePlayerResult> {
    const { promise, resolve } = createDeferred<PagePlayerResult>();
    const timer = setTimeout(() => finish({ ok: false, reason: "native_unobserved", status: null }),
      PAGE_PLAYER_REQUEST_TIMEOUT_MS);
    function finish(result: PagePlayerResult): void {
      const pending = pendingPageReads.get(requestId);
      if (!pending) return;
      pendingPageReads.delete(requestId);
      clearTimeout(timer);
      resolve(result);
    }
    pendingPageReads.set(requestId, { contextKey, cid, generation, finish });
    pageWindow.postMessage({
      source: BRIDGE_SOURCE,
      type: "read-bilibili-player-v2",
      requestId,
      contextKey,
      cid
    }, pageWindow.location.origin);
    return promise;
  }

  /** 后台请求本 tab 转读页面桥；只接受精确 runtime 身份、当前 route 与正整数 CID。 */
  function receiveBackgroundPlayerRequest(
    message: unknown,
    sender: RuntimeMessageSender,
    sendResponse: (response?: unknown) => void
  ): boolean {
    const request = asObject(message);
    if (request?.type !== "BILAYER_READ_BILIBILI_PLAYER_V2") return false;
    if (sender?.id !== runtime?.runtime?.id) return false;
    const route = routeContext();
    const cid = Number(request.cid);
    const requestId = typeof request.requestId === "string" ? request.requestId : "";
    if (!isTopFrame() || !route || route.contextKey !== request.contextKey ||
        !/^[\w-]{8,96}$/.test(requestId) || !Number.isSafeInteger(cid) || cid < 1) {
      sendResponse({ ok: false, reason: "page_changed", status: null,
        requestId, contextKey: route?.contextKey ?? "" });
      return true;
    }

    const generation = pageRequestGeneration;
    void injectBridge().then((ready): PagePlayerResult | Promise<PagePlayerResult> => ready
      ? requestPlayerFromPage({ requestId, contextKey: route.contextKey, cid, generation })
      : { ok: false, reason: "bridge_unavailable", status: null })
      .then((result) => {
        if (result.ok === false) recordPageFailure(route.contextKey, cid, result.reason);
        const current = routeContext();
        const response: PagePlayerResult = generation === pageRequestGeneration && current?.contextKey === route.contextKey
          ? result : { ok: false, reason: "page_changed", status: null };
        sendResponse({ ...response, requestId, contextKey: route.contextKey });
      })
      .catch(() => sendResponse({ ok: false, reason: "request_failed", status: null,
        requestId, contextKey: route.contextKey }));
    return true;
  }

  function receivePagePlayer(event: MessageEvent): void {
    const data = asObject(event.data);
    if (isDisabled() || event.source !== pageWindow || event.origin !== pageWindow.location.origin ||
        data?.source !== BRIDGE_SOURCE) return;
    const route = routeContext();
    if (data.type === "bilibili-player-v2-observed") {
      const cid = Number(data.cid);
      const observationId = Number(data.observationId);
      if (!route || data.videoId !== route.watchId || !Number.isSafeInteger(cid) || cid < 1 ||
          !Number.isSafeInteger(observationId) || observationId <= lastObservedNotification) return;
      // 已有核验身份且 CID 不同：这是播放器为别的 P 预取的响应，不是本上下文的事实。
      const verified = getVerifiedContext();
      if (verified?.contextKey === route.contextKey && verified.cid !== cid) return;
      lastObservedNotification = observationId;
      // 通知可能在旧分P发出、地址改写后才投递；只按视频唤醒，CID 由后台当前 pagelist 复核。
      // 尚无本片核验身份时也越过 12 秒节流，避免丢掉恢复读取的唯一通知。
      onPlayerObserved();
      return;
    }
    if (data.type === "bilibili-native-subtitle-event-state") {
      nativeEventState = { bound: data.bound === true, unavailable: data.unavailable === true };
      return;
    }
    // 原生副字幕/主字幕变化：事件不含轨道，选择层回读 DOM 后自行判定 extension/external。
    if (data.type === "bilibili-native-subtitle-change") {
      const observationId = Number(data.observationId);
      if (!route || data.contextKey !== route.contextKey || !Number.isSafeInteger(observationId)) return;
      onNativeSubtitleChange(observationId);
      return;
    }
    if (data.type !== "bilibili-player-v2-result") return;
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    const pending = pendingPageReads.get(requestId);
    if (!pending) return;
    if (pending.generation !== pageRequestGeneration || pending.contextKey !== data.contextKey ||
        routeContext()?.contextKey !== pending.contextKey) {
      pending.finish({ ok: false, reason: "page_changed", status: null });
      return;
    }
    pending.finish(sanitizePagePlayerResult(data));
  }

  function clearContext({ routeTransition, preserveContextKey }: { routeTransition: boolean; preserveContextKey: string }): void {
    pageRequestGeneration++;
    for (const pending of pendingPageReads.values()) pending.finish({ ok: false, reason: "page_changed", status: null });
    pendingPageReads.clear();
    lastObservedNotification = 0;
    lastPageFailure = null;
    // 保留语言映射直到新报告整体替换，避免旧 DOM 的真实选择被误读成 unknown。
    try {
      pageWindow.postMessage({
        source: BRIDGE_SOURCE,
        type: "clear-bilibili-player-observations",
        routeTransition,
        preserveContextKey: routeTransition ? preserveContextKey : ""
      }, pageWindow.location.origin);
    } catch { /* 窗口已卸载或不可投递 */ }
  }

  function start(): void {
    pageWindow.addEventListener?.("message", receivePagePlayer);
    runtime?.runtime?.onMessage?.addListener?.(receiveBackgroundPlayerRequest);
    // 构造即注入：document_start 的 content 构造早于播放器首个原生 WBI 请求，
    // 越早安装被动观察器，读轨越不依赖播放器重发（Safari BV1Gf4y1y7wc 怀疑点之一）。
    void injectBridge();
  }

  function dispose(): void {
    pageWindow.removeEventListener?.("message", receivePagePlayer);
    runtime?.runtime?.onMessage?.removeListener?.(receiveBackgroundPlayerRequest);
  }

  return {
    injectBridge,
    start,
    clearContext,
    getLastPageFailure: () => lastPageFailure,
    nativeEventState: () => nativeEventState,
    dispose
  };
}
