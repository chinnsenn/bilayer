// [INPUT]: 依赖 ui/src/player-menu/promptView 的 PromptView 类型与 ./types 的 TimerHandle。
// [OUTPUT]: 导出 createPromptArbiter、PromptArbiter、PromptSlot 与 PromptSink。
// [POS]: content/ 单一提示槽位仲裁器，收口优先级、去重、延迟补弹、隐身兜底与轨提示计时。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PromptView } from "../../../ui/src/player-menu/promptView";
import type { TimerHandle } from "./types";

const PRIVATE_WINDOW_KEY = "private-window";
const SUBTITLE_TRACKS_NOTICE_DURATION_MS = 5000;
const PROVIDER_STATUS_PREFIX = "status:provider:";

export type PromptSlot =
  | "entry"
  | "aiDemand"
  | "aiCost"
  | "localCachePrompt"
  | "secondMissing"
  | "appearance"
  | "vanished"
  | "failure"
  | "status";

export interface PromptSink {
  update(view: PromptView | null): void;
}

export interface DerivedStatusPrompt {
  slot: "vanished" | "status";
  prompt: PromptView;
}

export interface DerivedPromptSyncInput {
  controlling: boolean;
  mediaId: string;
  failureKey: string | null;
  buildFailure(): PromptView;
  buildStatus(): DerivedStatusPrompt | null;
  resetProviderDismissal: boolean;
}

export interface PromptArbiterDeps {
  prompts: PromptSink;
  isActive(): boolean;
  isDisposed(): boolean;
  hasSession(): boolean;
  text(key: string, values?: Record<string, unknown>): string;
  onTracksNoticeExpired(mediaId: string): void;
  privateWindow?: boolean;
}

export interface PromptArbiter {
  current(): PromptView | null;
  currentSlot(): PromptSlot | null;
  hasBlocking(): boolean;
  isShowing(slot: PromptSlot, key?: string): boolean;
  isShowingPrompt(prompt: PromptView): boolean;
  present(slot: PromptSlot, prompt: PromptView, options?: { flush?: boolean }): void;
  flush(): void;
  dismiss(slot?: PromptSlot): void;
  dismissStatus(key: string): void;
  clearFailureDedup(): void;
  tracksNotice(mediaId: string, kind: "none" | "unread", noticeText: string): string | null;
  syncMedia(mediaId: string): void;
  findSecondMissing(key: string): PromptView | null;
  queueSecondMissing(prompt: PromptView): void;
  updateSecondMissing(previous: PromptView, refreshed: PromptView): void;
  takePendingSecondMissing(): PromptView | null;
  clearPendingSecondMissing(): void;
  syncDerived(input: DerivedPromptSyncInput): void;
  enablePrivateWindowNotice(): void;
  resetMedia(): void;
  dispose(): void;
}

function isBlockingSlot(slot: PromptSlot): boolean {
  return slot !== "failure" && slot !== "status";
}

function isDerivedSlot(slot: PromptSlot | null): boolean {
  return slot === null || slot === "failure" || slot === "status" || slot === "vanished";
}

export function createPromptArbiter({
  prompts,
  isActive,
  isDisposed,
  hasSession,
  text,
  onTracksNoticeExpired,
  privateWindow = false,
}: PromptArbiterDeps): PromptArbiter {
  let activeSlot: PromptSlot | null = null;
  let activePrompt: PromptView | null = null;
  let presentedKey = "";
  let pendingSecondMissing: PromptView | null = null;
  let presentedError = "";
  let dismissedStatusMediaId = "";
  const dismissedStatusKeys = new Set<string>();
  const noticedTracks = new Set<string>();
  let tracksNoticeState: { key: string; mediaId: string; visible: boolean; timer: TimerHandle } | null = null;
  let privateWindowReady = false;
  let privateWindowDismissed = false;

  function privateWindowFallback(): PromptView | null {
    if (!privateWindow || !privateWindowReady || privateWindowDismissed || !hasSession()) return null;
    return {
      key: PRIVATE_WINDOW_KEY,
      title: text("privateWindowTitle"),
      message: text("privateWindowBody"),
      tone: "warning",
      close: dismissPrivateWindow,
    };
  }

  function visiblePrompt(): PromptView | null {
    const fallback = privateWindowFallback();
    return isActive() ? activePrompt ?? fallback : fallback;
  }

  function flush(): void {
    prompts.update(visiblePrompt());
  }

  function dismissPrivateWindow(): void {
    privateWindowDismissed = true;
    flush();
  }

  function clearTracksNoticeTimer(): void {
    if (!tracksNoticeState) return;
    clearTimeout(tracksNoticeState.timer);
    tracksNoticeState = null;
  }

  function pushDerived(slot: PromptSlot | null, view: PromptView | null): void {
    const key = view?.key ?? "";
    if (key === presentedKey) return;
    presentedKey = key;
    activeSlot = view ? slot : null;
    activePrompt = view;
    flush();
  }

  function dismiss(slot?: PromptSlot): void {
    if (slot !== undefined && activeSlot !== slot) return;
    presentedKey = "";
    activeSlot = null;
    activePrompt = null;
    flush();
  }

  return {
    current: () => activePrompt,
    currentSlot: () => activeSlot,
    hasBlocking: () => activeSlot !== null && isBlockingSlot(activeSlot),
    isShowing(slot, key) {
      return activeSlot === slot && (key === undefined || activePrompt?.key === key);
    },
    isShowingPrompt: (prompt) => activePrompt === prompt,
    present(slot, prompt, options) {
      activeSlot = slot;
      activePrompt = prompt;
      presentedKey = prompt.key;
      if (options?.flush !== false) flush();
    },
    flush,
    dismiss,
    dismissStatus(key) {
      dismissedStatusKeys.add(key);
      dismiss();
    },
    clearFailureDedup() {
      presentedError = "";
    },
    tracksNotice(mediaId, kind, noticeText) {
      // readiness 尚未返回文案时不消耗曝光；同媒体的两种提示分别去重，重复 render 不重新计时。
      if (!noticeText) return null;
      const key = `${kind}:${mediaId}`;
      if (!noticedTracks.has(key)) {
        noticedTracks.add(key);
        clearTracksNoticeTimer();
        const notice = {
          key,
          mediaId,
          visible: true,
          timer: setTimeout(() => {
            if (isDisposed() || tracksNoticeState !== notice) return;
            notice.visible = false;
            onTracksNoticeExpired(mediaId);
          }, SUBTITLE_TRACKS_NOTICE_DURATION_MS),
        };
        tracksNoticeState = notice;
      }
      return tracksNoticeState?.key === key && tracksNoticeState.visible ? noticeText : null;
    },
    syncMedia(mediaId) {
      if (tracksNoticeState && tracksNoticeState.mediaId !== mediaId) {
        clearTracksNoticeTimer();
      }
    },
    findSecondMissing(key) {
      if (activeSlot === "secondMissing" && activePrompt?.key === key) return activePrompt;
      if (pendingSecondMissing?.key === key) return pendingSecondMissing;
      return null;
    },
    queueSecondMissing(prompt) {
      pendingSecondMissing = prompt;
    },
    updateSecondMissing(previous, refreshed) {
      if (activePrompt === previous) {
        activePrompt = refreshed;
        presentedKey = refreshed.key;
      } else if (pendingSecondMissing === previous) {
        pendingSecondMissing = refreshed;
      }
    },
    takePendingSecondMissing() {
      const prompt = pendingSecondMissing;
      pendingSecondMissing = null;
      return prompt;
    },
    clearPendingSecondMissing() {
      pendingSecondMissing = null;
    },
    syncDerived(input) {
      if (!input.controlling) {
        if (isDerivedSlot(activeSlot)) pushDerived(null, null);
        return;
      }
      if (input.mediaId !== dismissedStatusMediaId) {
        dismissedStatusMediaId = input.mediaId;
        dismissedStatusKeys.clear();
      }
      // 一次性卡片在场时不消耗状态曝光：卡片关闭后的第一帧仍能看到状态。
      if (!isDerivedSlot(activeSlot)) return;
      if (!input.failureKey) {
        presentedError = "";
      } else if (presentedError === input.failureKey) {
        pushDerived(activePrompt ? "failure" : null, activePrompt);
        return;
      } else {
        presentedError = input.failureKey;
        pushDerived("failure", input.buildFailure());
        return;
      }
      const status = input.buildStatus();
      if (!status && input.resetProviderDismissal) {
        dismissedStatusKeys.delete(`${PROVIDER_STATUS_PREFIX}${input.mediaId}`);
      }
      if (status && !dismissedStatusKeys.has(status.prompt.key)) {
        pushDerived(status.slot, status.prompt);
      } else {
        pushDerived(null, null);
      }
    },
    enablePrivateWindowNotice() {
      if (!privateWindow || privateWindowReady) return;
      privateWindowReady = true;
      flush();
    },
    resetMedia() {
      presentedError = "";
      pendingSecondMissing = null;
      clearTracksNoticeTimer();
      dismiss();
    },
    dispose() {
      clearTracksNoticeTimer();
      activeSlot = null;
      activePrompt = null;
      pendingSecondMissing = null;
      presentedKey = "";
      presentedError = "";
    },
  };
}
