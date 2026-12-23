
import type { SubtitleOverlay } from "./overlay";
import type { PlaybackState } from "./playbackState";
import type { PlaybackView } from "./playbackView";
import type { SiteAdapter } from "./siteAdapter";

export interface ContentPlaybackLoopOptions {
  state: Pick<PlaybackState, "video" | "frame" | "unbindPlayback" | "disposal">;
  adapter: Pick<SiteAdapter, "bindPlayback">;
  overlay: Pick<SubtitleOverlay, "mount">;
  view: Pick<PlaybackView, "active" | "controls" | "render">;
  onVideoChanged(): void;
  onObserveCurrent(seek?: boolean): void;
  onVideoPlay(): void;
  onVideoPause(): void;
  onPlaybackInteraction(): void;
  onVideoBound(): void;
}

export interface ContentPlaybackLoop {
  bindVideo(next: HTMLVideoElement | null): void;
  renderOnce(): void;
  dispose(): void;
}

export function createContentPlaybackLoop({
  state,
  adapter,
  overlay,
  view,
  onVideoChanged,
  onObserveCurrent,
  onVideoPlay,
  onVideoPause,
  onPlaybackInteraction,
  onVideoBound,
}: ContentPlaybackLoopOptions): ContentPlaybackLoop {
  // 播放中才按帧驱动重绘；暂停时帧回调直接返回，所有输出输入走各自的显式 view.render 一次。
  let videoPlaying = false;

  function stopRenderFrames(): void {
    if (state.frame) cancelAnimationFrame(state.frame);
    state.frame = 0;
  }

  function renderTick(): void {
    state.frame = 0;
    if (state.disposal.disposed || !videoPlaying) return;
    view.render();
    state.frame = requestAnimationFrame(renderTick);
  }

  function startRenderFrames(): void {
    if (state.frame || state.disposal.disposed) return;
    state.frame = requestAnimationFrame(renderTick);
  }

  function bindVideo(next: HTMLVideoElement | null): void {
    if (state.video === next) return;
    // 换片 / 撤下视频：结束调整并释放旧视频的暂停所有权，绝不恢复已离开的播放器。
    onVideoChanged();
    state.unbindPlayback?.();
    state.video = next;
    stopRenderFrames();
    videoPlaying = next ? next.paused !== true : false;
    if (next) {
      state.unbindPlayback = adapter.bindPlayback(next, {
        timeupdate: () => {
          if (view.active()) onObserveCurrent();
          view.render();
        },
        seeked: () => {
          if (view.active()) onObserveCurrent(true);
          view.render();
        },
        play: () => {
          onPlaybackInteraction();
          onVideoPlay();
          onObserveCurrent();
          videoPlaying = true;
          view.render();
          startRenderFrames();
        },
        pause: () => {
          videoPlaying = false;
          stopRenderFrames();
          onVideoPause();
          // 暂停是输入变化：补一帧当前播放头后不再排帧，用户暂停也保留最终画面。
          view.render();
        },
        fullscreenchange: () => {
          onPlaybackInteraction();
          overlay.mount();
          view.controls();
        },
      });
      onVideoBound();
      if (videoPlaying) startRenderFrames();
    }
    overlay.mount();
    view.controls();
    view.render();
  }

  function renderOnce(): void {
    if (!state.disposal.disposed) view.render();
  }

  function dispose(): void {
    videoPlaying = false;
    stopRenderFrames();
    state.unbindPlayback?.();
  }

  return {
    bindVideo,
    renderOnce,
    dispose,
  };
}
