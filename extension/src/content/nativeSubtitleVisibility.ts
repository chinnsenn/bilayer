
import type { NativeSubtitleVisibilityInput } from "./types";

/** 显示字幕时，已挂载的覆盖层正文才替代宿主。用户主动隐藏时，两层字幕一起收起。 */
function nativeSubtitleShouldHide({
  active,
  nativeOff,
  subtitlesVisible,
  hasActiveCue,
  ownsRendering = false,
}: NativeSubtitleVisibilityInput): boolean {
  return active && !nativeOff && (!subtitlesVisible || hasActiveCue || ownsRendering);
}

export { nativeSubtitleShouldHide };
