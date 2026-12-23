// [INPUT]: 当前视频、播放事件与首句等待的暂停恢复权。
// [OUTPUT]: 提供外观与术语表编辑共用的暂停租约。
// [POS]: content/ 的编辑播放边界；换片和卸载只释放，不恢复旧视频。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export interface EditVideo {
  readonly paused: boolean;
  pause(): void;
  play(): Promise<void> | void;
}
export interface EditMedia {
  getVideo(): EditVideo | null;
  observe(video: EditVideo, listener: (event: "play" | "pause") => void): () => void;
}
export interface PlayerEditPause {
  enter(owner: "appearance" | "glossary"): void;
  exit(owner: "appearance" | "glossary", resume?: boolean): void;
  active(): boolean;
  invalidate(): void;
  dispose(): void;
}
export function createPlayerEditPause({ media, adoptWaitPause, onUserPlay }: {
  media?: EditMedia;
  adoptWaitPause?(): boolean;
  onUserPlay?(): void;
}): PlayerEditPause {
  const owners = new Set<"appearance" | "glossary">();
  let video: EditVideo | null = null;
  let cleanup: (() => void) | null = null;
  let owned = false;
  let userActed = false;
  let ownPauses = 0;
  let disposed = false;

  function release(resume: boolean): void {
    cleanup?.();
    cleanup = null;
    const target = video;
    const shouldResume = resume && owned && !userActed && target !== null
      && target === media?.getVideo() && target.paused;
    video = null;
    owned = false;
    userActed = false;
    ownPauses = 0;
    if (shouldResume) void Promise.resolve(target.play()).catch(() => {});
  }
  function onEvent(event: "play" | "pause"): void {
    if (event === "pause" && ownPauses > 0) { ownPauses--; return; }
    userActed = true;
    if (event === "play") onUserPlay?.();
  }
  return {
    enter(owner) {
      if (disposed || owners.has(owner)) return;
      const first = owners.size === 0;
      owners.add(owner);
      if (!first) return;
      video = media?.getVideo() ?? null;
      owned = false;
      userActed = false;
      ownPauses = 0;
      if (!video || !media) return;
      cleanup = media.observe(video, onEvent);
      if (!video.paused) {
        owned = true;
        ownPauses++;
        video.pause();
      } else owned = adoptWaitPause?.() === true;
    },
    exit(owner, resume = true) {
      if (!owners.delete(owner)) return;
      if (!resume) owned = false;
      if (owners.size === 0) release(resume);
    },
    active: () => owners.size > 0,
    invalidate() { owners.clear(); release(false); },
    dispose() { disposed = true; owners.clear(); release(false); },
  };
}
