import { AI_FIRST_CUE_WAIT_MS } from "../aiTiming";
export interface FirstCueVideo { readonly paused: boolean; pause(): void; play(): Promise<void> }
export interface FirstCueClock {
  setTimeout(callback: () => void, milliseconds: number): number;
  clearTimeout(handle: number): void;
}
interface Wait { video: FirstCueVideo; cueId: string; timer?: number }
export function createFirstCueWait({ clock }: { clock: FirstCueClock }) {
  let context: string | null = null, generation = -1, enabled = false, used = false, blocked = false, disposed = false;
  let wait: Wait | null = null;
  // pause 事件是异步的；等待结束后仍保留消费权，避免将内部事件当作用户操作。
  const ownPauses = new WeakMap<FirstCueVideo, number>();
  function end(resume: boolean): void {
    const old = wait; wait = null;
    if (!old) return;
    if (old.timer !== undefined) clock.clearTimeout(old.timer);
    if (resume && old.video.paused) void old.video.play().catch(() => { /* 宿主拒绝播放时保留暂停事实。 */ });
  }
  return {
    setContext(contextKey: string, nextGeneration: number, nextEnabled: boolean) {
      if (disposed) return;
      if (context !== contextKey || generation !== nextGeneration) {
        end(false); context = contextKey; generation = nextGeneration; used = false; blocked = false;
      } else if (!nextEnabled) end(true);
      enabled = nextEnabled;
    },
    observe({ video, playheadSeconds, firstCue, accepted }: {
      video: FirstCueVideo; playheadSeconds: number;
      firstCue: { id: string; start: number; end: number } | null; accepted: boolean;
    }) {
      if (disposed) return;
      if (wait && wait.video !== video) end(false);
      if (!enabled || used || blocked || !firstCue || accepted || video.paused
        || playheadSeconds < firstCue.start || playheadSeconds >= firstCue.end) return;
      used = true;
      const owner: Wait = { video, cueId: firstCue.id };
      wait = owner;
      ownPauses.set(video, (ownPauses.get(video) ?? 0) + 1);
      video.pause();
      owner.timer = clock.setTimeout(() => { if (wait === owner) end(true); }, AI_FIRST_CUE_WAIT_MS);
    },
    /** 等待是否仍在进行：播放器 play 事件据此区分自己恢复与用户播放。 */
    isWaiting() { return wait !== null; },
    onAccepted(cueId: string) { if (!disposed && wait?.cueId === cueId) end(true); },
    /** 用户自己按下播放：等待立即作废，之后的接受事件不得再动播放器。 */
    onVideoPlay(video: FirstCueVideo) { if (!disposed && wait?.video === video) end(false); },
    onVideoPause(video: FirstCueVideo) {
      if (disposed) return;
      const count = ownPauses.get(video) ?? 0;
      if (count) { if (count === 1) ownPauses.delete(video); else ownPauses.set(video, count - 1); return; }
      if (wait?.video === video) end(false);
    },
    onSeek() { if (!disposed) { used = true; end(false); } },
    onBlockFailed(classification: "transient" | "user_action" | "rate_limit") {
      if (disposed || classification === "transient") return;
      blocked = true; end(true);
    },
    dispose() { disposed = true; end(false); },
  };
}
