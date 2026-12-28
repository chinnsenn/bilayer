// [INPUT]: 依赖 TED 正片控制栏、字幕单选菜单和播放器语言偏好。
// [OUTPUT]: 导出 tedControlBar、tedControlAnchor、tedSubtitlePreference 与 observeTedSubtitleMenu。
// [POS]: TED 的宿主界面边界。只读站点选择，显隐和选轨由适配器协调。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export function tedControlBar(root: Element | null): Element | null {
  return root?.querySelector("#controls-container #media-control-bar")
    ?? root?.querySelector(".vjs-control-bar, media-controls, [role='toolbar']") ?? null;
}

export function tedControlAnchor(bar: Element | null): Element | null {
  // TED 给字幕和设置两个相邻容器使用相同的 id。按控制栏顺序取第一个。
  return bar?.querySelector(":scope > #settings-control, :scope > .vjs-subs-caps-button, :scope > media-captions-button")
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
