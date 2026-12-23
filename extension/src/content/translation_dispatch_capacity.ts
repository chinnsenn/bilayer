import { createDeferred } from "./deferred";
export interface Lease { release(): void }
export interface DispatchCapacity {
  acquire(kind: "translation" | "annotation", isCurrent: () => boolean): Promise<Lease | null>;
  setTranslationDemand(demand: boolean): void;
  dispose(): void;
}
interface Waiter { isCurrent(): boolean; resolve(lease: Lease | null): void }

export function createTranslationDispatchCapacity(limit = 1): DispatchCapacity {
  const translation: Waiter[] = [], annotation: Waiter[] = [];
  const slots = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  let inUse = 0, demand = false, disposed = false;
  function drain(): void {
    // 过期任务即使尚不能派发也应结算；无需为它等待容量。
    for (const queue of [translation, annotation]) {
      for (let i = 0; i < queue.length;) {
        if (!queue[i]!.isCurrent()) queue.splice(i, 1)[0]!.resolve(null);
        else i++;
      }
    }
    while (!disposed && inUse < slots) {
      const waiter = translation.shift() ?? (!demand ? annotation.shift() : undefined);
      if (!waiter) return;
      inUse++;
      let released = false;
      waiter.resolve({ release() {
        if (released) return;
        released = true; inUse--; drain();
      } });
    }
  }
  return {
    acquire(kind, isCurrent) {
      if (disposed || !isCurrent()) return Promise.resolve(null);
      const { promise, resolve } = createDeferred<Lease | null>();
      (kind === "translation" ? translation : annotation).push({ isCurrent, resolve });
      drain();
      return promise;
    },
    setTranslationDemand(next) {
      if (disposed || (demand === next && translation.length === 0 && annotation.length === 0)) return;
      demand = next;
      drain();
    },
    dispose() {
      disposed = true;
      for (const queue of [translation, annotation]) for (const waiter of queue.splice(0)) waiter.resolve(null);
    },
  };
}
