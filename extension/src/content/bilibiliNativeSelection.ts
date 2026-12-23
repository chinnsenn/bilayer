
import { rawLanguageFromKey } from "./bilibiliTracks";
import { createDeferred } from "./deferred";
import type { NativeSelection, NativeSelectionResult } from "./siteAdapter";
import type { NativeSelectionEvent, NativeSelectionSnapshot, Track } from "../runtimeTypes";

const ACTIVE_CLASS = "bpx-state-active";
const CONTROL_WRAP = ".bpx-player-control-wrap";
const SUBTITLE_BUTTON = ".bpx-player-ctrl-subtitle";
const SUBTITLE_MENU = ".bpx-player-ctrl-subtitle-menu";
const LANGUAGE_ITEM = ".bpx-player-ctrl-subtitle-language-item";
const CLOSE_SWITCH = ".bpx-player-ctrl-subtitle-close-switch";
/** 双语开关打开后宿主渲染主/副两组；第一字幕只能取主组，副组属阶段五范围。 */
const MAJOR_GROUP = ".bili-subtitle-x-subtitle-panel-major-group";
const MINOR_GROUP_CLASS = "bili-subtitle-x-subtitle-panel-minor-group";
/** 点击后等待宿主把 active 类移到目标项的上限；超时按 confirmation_failed 失败。 */
const CONFIRM_WAIT_MS = 500;

export interface BilibiliNativeSelectionOptions {
  pageWindow?: Window & typeof globalThis;
  pageDocument?: Document;
  /** 当前 route 的 contextKey；换片后旧 DOM 选择不可复用。 */
  getContextKey(): string;
  /** 最近一次权威轨道清单（公开 Track，键内保留原始 lan）。 */
  getTracks(): readonly Track[];
  getSiteLanguage(): string;
  /** R8 推荐轨：由 adapter 从当前公开轨道清单计算并随快照交付。 */
  getRecommendedTrackKey(): string;
  /** 打开字幕悬停面板所需的事件构造器；宿主不提供 MouseEvent 时返回 null。 */
  createHoverEvent?(): Event | null;
}

export interface BilibiliNativeSelection extends NativeSelection {
  /** 页面桥报告原生 Player_Subtitle_Change 时由 adapter 调用；按操作目标归属后发布。 */
  notifyNativeChange(observationId: number): void;
  /** 控制栏重建后由 adapter 调用，把 DOM 观察器重绑到当前控制栏根。 */
  rebindDom(): void;
  /** 新上下文的轨道报告到达：允许把当前 DOM 读作本上下文的事实。 */
  confirmContext(): void;
  /** 换片/重建：快照回到 unknown，旧 DOM 不再被当成本上下文的选择。 */
  resetForContext(): void;
  dispose(): void;
}

function createBilibiliNativeSelection({
  pageWindow = window,
  pageDocument = document,
  getContextKey,
  getTracks,
  getSiteLanguage,
  getRecommendedTrackKey,
  createHoverEvent = () => {
    const MouseEventClass = pageWindow.MouseEvent ?? globalThis.MouseEvent;
    return typeof MouseEventClass === "function" ? new MouseEventClass("mouseenter") : null;
  }
}: BilibiliNativeSelectionOptions): BilibiliNativeSelection {
  const listeners = new Set<(event: NativeSelectionEvent) => void>();
  const mutationWaiters = new Set<() => void>();
  let revision = 0;
  let lastKnown: { state: "unknown" | "off" | "selected"; trackKey: string } = { state: "unknown", trackKey: "" };
  let lastObservation = 0;
  let observedRoot: Element | null = null;
  let observer: MutationObserver | null = null;
  /** 扩展自己刚写入的目标；只有匹配它的原生变化才算 extension，其余一律 external。 */
  let pendingOwnWrite: { trackKey: string; language: string } | null = null;
  /** 进行中的写回：外部更晚的选择使其 superseded。 */
  let inFlight: {
    language: string;
    issued: boolean;
    superseded: boolean;
    /** 点击前的选择基线：只有观察到偏离它的另一个选择才算用户介入。 */
    baselineState: "unknown" | "off" | "selected";
    baselineKey: string;
    wake(): void;
  } | null = null;
  /** 上下文世代：reset 后旧 DOM 不得冒充新上下文。 */
  let contextGeneration = 0;
  let verifiedGeneration = 0;

  function menuRoot(): Element | null {
    return pageDocument.querySelector?.(SUBTITLE_MENU) ?? null;
  }

  /** 第一字幕的读取范围：有主组容器就读主组，否则读整菜单但排除副组子树。 */
  function selectionScope(): Element | null {
    const menu = menuRoot();
    if (!menu) return null;
    return menu.querySelector?.(MAJOR_GROUP) ?? menu;
  }

  function insideMinorGroup(node: Element | null): boolean {
    const menu = menuRoot();
    let current: Element | null = node;
    while (current && current !== menu) {
      if (current.classList?.contains?.(MINOR_GROUP_CLASS) === true) return true;
      current = current.parentElement;
    }
    return false;
  }

  function languageItems(): Element[] {
    const scope = selectionScope();
    if (!scope?.querySelectorAll) return [];
    return Array.from(scope.querySelectorAll(LANGUAGE_ITEM)).filter((item) => !insideMinorGroup(item));
  }

  function activeLanguage(): string {
    return languageItems()
      .find((item) => item.classList?.contains?.(ACTIVE_CLASS) === true)
      ?.getAttribute?.("data-lan") ?? "";
  }

  function closeSwitchActive(): boolean {
    const scope = selectionScope();
    const item = scope?.querySelector?.(CLOSE_SWITCH) ?? null;
    return item?.classList?.contains?.(ACTIVE_CLASS) === true && !insideMinorGroup(item);
  }

  /** DOM 只给语言，不给轨道 id；同语言多轨按宿主清单顺序取第一条。 */
  function trackKeyForLanguage(language: string): string {
    if (!language) return "";
    return getTracks().find((track) => rawLanguageFromKey(track.key) === language)?.key ?? "";
  }

  function snapshot(state: "unknown" | "off" | "selected", trackKey: string): NativeSelectionSnapshot {
    return {
      contextKey: getContextKey(),
      revision,
      state,
      trackKey: state === "selected" ? trackKey : null,
      audioLanguage: null,
      recommendedTrackKey: getRecommendedTrackKey() || null,
      siteLanguage: getSiteLanguage()
    } as NativeSelectionSnapshot;
  }

  /**
   * 菜单不存在、选择不可识别、或所处世代尚未确认时一律 unknown：
   * 只有明确的关闭开关或主组 active 项才算 Off / Selected。
   */
  function readSnapshot(): NativeSelectionSnapshot {
    if (verifiedGeneration !== contextGeneration) return snapshot("unknown", "");
    if (!menuRoot()) return snapshot("unknown", "");
    if (closeSwitchActive()) return snapshot("off", "");
    const trackKey = trackKeyForLanguage(activeLanguage());
    return trackKey ? snapshot("selected", trackKey) : snapshot("unknown", "");
  }

  async function read(): Promise<NativeSelectionSnapshot> {
    return readSnapshot();
  }

  /** 把当前 DOM 事实折叠成一次事件；重复状态不发事件，revision 只在真实变化时递增。 */
  function publishCurrent(cause: NativeSelectionEvent["cause"]): void {
    if (listeners.size === 0) return;
    const next = readSnapshot();
    const nextKey = next.trackKey ?? "";
    if (lastKnown.state === next.state && lastKnown.trackKey === nextKey) return;
    lastKnown = { state: next.state, trackKey: nextKey };
    revision += 1;
    const published = { ...next, revision } as NativeSelectionSnapshot;
    for (const listener of listeners) listener({ snapshot: published, cause });
  }

  /** 控制栏子树很小：只观察它的 childList 与 class/data-lan 属性，不接触页面其余 DOM。 */
  function rebindDom(): void {
    const root = controlRoot();
    if (root === observedRoot) return;
    observer?.disconnect();
    observer = null;
    observedRoot = root;
    const MutationObserverClass = pageWindow.MutationObserver ?? globalThis.MutationObserver;
    if (!root || typeof MutationObserverClass !== "function") return;
    // DOM 变化本身就是选择变化证据：先唤醒等待者，再按目标归属发布。
    // 原生事件到达时走 notifyNativeChange；两条通路共用同一归属判定，不会双发。
    observer = new MutationObserverClass(() => {
      notifyMutationWaiters();
      verifiedGeneration = contextGeneration;
      publishFromDom();
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-lan"] });
  }

  function controlRoot(): Element | null {
    return pageDocument.querySelector?.(CONTROL_WRAP) ?? null;
  }

  function notifyMutationWaiters(): void {
    for (const wake of mutationWaiters) wake();
    mutationWaiters.clear();
  }

  /** 等一次宿主 DOM 变化或用时上限；不使用周期性选轨查询。 */
  function waitForMutation(timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    const { promise, resolve } = createDeferred<boolean>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      mutationWaiters.delete(wake);
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      resolve(value);
    };
    const wake = (): void => finish(true);
    const onAbort = (): void => finish(false);
    mutationWaiters.add(wake);
    signal?.addEventListener?.("abort", onAbort, { once: true });
    timer = setTimeout(() => finish(false), timeoutMs);
    return promise;
  }

  async function select(trackKey: string, { signal }: { signal: AbortSignal }): Promise<NativeSelectionResult> {
    if (signal?.aborted) return { ok: false, reason: "aborted" };
    const contextKey = getContextKey();
    const track = getTracks().find((candidate) => candidate.key === trackKey);
    if (!track) return { ok: false, reason: "track_unavailable" };
    if (track.format !== "text") return { ok: false, reason: "not_text" };
    const language = rawLanguageFromKey(track.key);
    if (!language) return { ok: false, reason: "track_unavailable" };
    if (verifiedGeneration !== contextGeneration) return { ok: false, reason: "unavailable" };

    rebindDom();
    if (languageItems().length === 0) {
      const hover = createHoverEvent();
      if (hover) pageDocument.querySelector?.(SUBTITLE_BUTTON)?.dispatchEvent?.(hover);
      await waitForMutation(CONFIRM_WAIT_MS, signal);
    }
    if (signal?.aborted) return { ok: false, reason: "aborted" };
    if (getContextKey() !== contextKey) return { ok: false, reason: "context_changed" };

    const item = languageItems().find((candidate) => candidate.getAttribute?.("data-lan") === language);
    if (!item) return { ok: false, reason: "track_unavailable" };

    // 归属只认「本次点击的目标」：先记账再点击，原生事件按目标身份判定是否属于扩展。
    const { promise: supersededSignal, resolve: markSuperseded } = createDeferred<boolean>();
    const before = readSnapshot();
    const operation = {
      language,
      issued: false,
      superseded: false,
      baselineState: before.state,
      baselineKey: before.trackKey ?? "",
      wake: () => markSuperseded(true)
    };
    pendingOwnWrite = { trackKey, language };
    inFlight = operation;
    operation.issued = true;
    (item as HTMLElement).click?.();
    // 宿主点击是同步的：立刻按目标归属发布一次，不依赖 MutationObserver 的调度时机。
    publishFromDom();

    let confirmed = activeLanguage() === language;
    while (!confirmed && !operation.superseded && !signal?.aborted) {
      const raced = await Promise.race([
        waitForMutation(CONFIRM_WAIT_MS, signal).then(() => "settled"),
        supersededSignal.then(() => "superseded")
      ]);
      if (raced === "superseded") break;
      confirmed = activeLanguage() === language;
      if (!confirmed && raced === "settled") break;
    }

    if (inFlight === operation) inFlight = null;
    if (signal?.aborted) {
      pendingOwnWrite = null;
      return { ok: false, reason: "aborted" };
    }
    if (getContextKey() !== contextKey) {
      pendingOwnWrite = null;
      return { ok: false, reason: "context_changed" };
    }
    if (operation.superseded) {
      pendingOwnWrite = null;
      return { ok: false, reason: "superseded" };
    }
    if (!confirmed) {
      pendingOwnWrite = null;
      return { ok: false, reason: "confirmation_failed" };
    }
    return { ok: true };
  }

  /**
   * 原生变化不带轨道：先按「是否命中本次写回目标」判归属，再决定这一条事实是否属于扩展。
   * 命中 → extension 并消费该记账；未命中 → external，且让进行中的写回以 superseded 结束。
   */
  function notifyNativeChange(observationId: number): void {
    if (!Number.isSafeInteger(observationId) || observationId <= lastObservation) return;
    lastObservation = observationId;
    verifiedGeneration = contextGeneration;
    publishFromDom();
  }

  /** 归属判定：命中本次写回目标才算 extension；其他任何选择都按 external 处理并中止写回。 */
  function publishFromDom(): void {
    // 写回前的准备动作（打开悬停面板）也会改 DOM：此时尚未点出目标，不发布也不改归属。
    if (inFlight && !inFlight.issued) return;
    const next = readSnapshot();
    const nextKey = next.trackKey ?? "";
    const own = pendingOwnWrite;
    const isOwn = own !== null && next.state === "selected" && next.trackKey === own.trackKey;
    if (isOwn) pendingOwnWrite = null;
    // 只有观察到偏离点击前基线的另一个选择，才算「用户更晚介入」；
    // 点击没生效、或同一状态重复出现，都不构成介入。
    const userMoved = inFlight !== null &&
      (next.state !== inFlight.baselineState || nextKey !== inFlight.baselineKey);
    if (!isOwn && userMoved && inFlight) {
      inFlight.superseded = true;
      inFlight.wake();
    }
    publishCurrent(isOwn ? "extension" : "external");
  }

  function observe(listener: (event: NativeSelectionEvent) => void): () => void {
    listeners.add(listener);
    rebindDom();
    // 初订阅交付基线：这不是用户手选，必须标 extension，否则 R8 会误判成「已手动选过」。
    // 同一快照同时成为已知基线，避免紧接着的第一次真实变化被重复发布。
    const initial = readSnapshot();
    lastKnown = { state: initial.state, trackKey: initial.trackKey ?? "" };
    listener({ snapshot: initial, cause: "extension" });
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      observer?.disconnect();
      observer = null;
      observedRoot = null;
      notifyMutationWaiters();
    };
  }

  return {
    read,
    select,
    observe,
    notifyNativeChange,
    rebindDom,
    confirmContext(): void {
      verifiedGeneration = contextGeneration;
    },
    resetForContext(): void {
      contextGeneration += 1;
      lastKnown = { state: "unknown", trackKey: "" };
      lastObservation = 0;
      pendingOwnWrite = null;
      if (inFlight) {
        inFlight.superseded = true;
        inFlight.wake();
        inFlight = null;
      }
      // 换片后 revision 继续单调：旧 context 的迟到事件不可能被误认成新 context 的当前状态。
      revision += 1;
      notifyMutationWaiters();
    },
    dispose(): void {
      listeners.clear();
      observer?.disconnect();
      observer = null;
      observedRoot = null;
      notifyMutationWaiters();
    }
  };
}

export { createBilibiliNativeSelection };
