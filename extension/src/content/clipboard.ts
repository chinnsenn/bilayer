type ClipboardWriter = { writeText?: (text: string) => Promise<void> };

function copyWithTextarea(text: string): boolean {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute?.("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  area.style.top = "0";
  area.style.opacity = "0";
  const parent = document.body ?? document.documentElement;
  if (!parent || typeof parent.appendChild !== "function") return false;
  parent.appendChild(area);
  try {
    area.focus?.();
    area.select?.();
    area.setSelectionRange?.(0, text.length);
    if (typeof document.execCommand !== "function") return false;
    return document.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    parent.removeChild?.(area);
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { clipboard?: ClipboardWriter }).clipboard;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // 权限或安全上下文拒绝：继续尝试同步回退。
    }
  }
  return copyWithTextarea(text);
}
