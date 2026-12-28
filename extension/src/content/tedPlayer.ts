// [INPUT]: 依赖 AdapterControlsBehavior、TED 正片控制栏、字幕菜单和播放器语言偏好。
// [OUTPUT]: 导出 TED_CONTROLS_BEHAVIOR、tedControlBar、tedControlAnchor、tedSubtitlePreference 与 observeTedSubtitleMenu。
// [POS]: TED 的宿主界面边界。从多行控制栏定位字幕槽，声明替换策略并读取站点选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { AdapterControlsBehavior } from "./siteAdapter";

// TED 的 CC 与齿轮共用 id。优先识别字幕按钮，双容器时兼容本地化标签。
const CAPTIONS_CONTROL = ":is(.vjs-subs-caps-button, media-captions-button, " +
  "#settings-control:has(button[aria-label='Subtitles' i]), " +
  "#settings-control:has(~ #settings-control):not(:has(button[aria-label='Settings' i])))";

export const TED_CONTROLS_BEHAVIOR: AdapterControlsBehavior = Object.freeze({
  keepButtonWithNativeMenu: true,
  pinBeforeAnchor: true,
  omitSlotMargin: true,
  hideNativeStyle: `[data-bilayer-player-settings] + ${CAPTIONS_CONTROL}{display:none!important}`,
});

function captionSlot(bar: Element | null) {
  return bar?.querySelector(`:scope > ${CAPTIONS_CONTROL}`) ?? null;
}

export function tedControlBar(root: Element | null): Element | null {
  if (!root) return null;
  // 窄屏的播放、音量、字幕三行共用同一 ID。
  const bars = root.querySelectorAll("#controls-container #media-control-bar");
  if (bars.length === 1) return bars[0]!;
  if (bars.length) return Array.from(bars).find(captionSlot) ?? null;
  return root.querySelector(".vjs-control-bar, media-controls, [role='toolbar']");
}

export function tedControlAnchor(bar: Element | null): Element | null {
  return captionSlot(bar)
    ?? bar?.querySelector(":scope > .vjs-fullscreen-control, :scope > media-fullscreen-button") ?? null;
}

export function tedSubtitlePreference(win: Window): string | null {
  try {
    const value = JSON.parse(win.localStorage.getItem("subtitle_preference") ?? "null");
    return value?.isEnabled === true && typeof value.language === "string" ? value.language.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function observeTedSubtitleMenu(
  doc: Document,
  getAnchor: () => Element | null,
  onChoice: (trackLabel: string | null) => void,
) {
  function click(event: MouseEvent) {
    const radio = (event.target as Element | null)?.closest?.("button[role='radio']");
    const panel = radio?.closest("[data-player-panel][role='dialog']");
    const opener = getAnchor()?.querySelector("button[aria-haspopup='dialog'][aria-expanded='true']");
    const label = opener?.getAttribute("aria-label");
    if (!radio || !panel || !label || panel.getAttribute("aria-label") !== label) return;

    // 菜单挂在播放器之外。关闭项没有语言对，语言项的第二个名称对应 HLS 轨标签。
    const names = radio.querySelectorAll("span");
    if (!names.length && radio === panel.querySelector("button[role='radio']")) {
      onChoice(null);
      return;
    }
    const name = names[1]?.textContent?.trim();
    if (name) onChoice(name);
  }

  doc.addEventListener("click", click, true);
  return () => doc.removeEventListener("click", click, true);
}
