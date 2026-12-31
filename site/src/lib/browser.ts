// [INPUT]: 依赖浏览器 User-Agent 与触点数量。
// [OUTPUT]: 提供当前浏览器对应的下载入口，认不出或在手机上时为空。
// [POS]: 官网首屏与安装卡片的突出规则。只在本页判断，不发送也不保存。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export type StoreId = "chrome" | "edge" | "safari" | "firefox";

export function detectStore({ userAgent, maxTouchPoints }: Pick<Navigator, "userAgent" | "maxTouchPoints">): StoreId | null {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return null;
  const isMac = userAgent.includes("Macintosh");
  // iPadOS 默认自称 Mac，只能靠触点数区分。
  if (isMac && maxTouchPoints > 1) return null;
  if (/\bEdg\//.test(userAgent)) return "edge";
  if (/\bFirefox\//.test(userAgent)) return "firefox";
  // Brave、Opera、Vivaldi、Arc 等 Chromium 浏览器都能从 Chrome 商店安装。
  if (/\b(?:Chrome|Chromium)\//.test(userAgent)) return "chrome";
  if (isMac && /\bVersion\/[\d.]+ Safari\//.test(userAgent)) return "safari";
  return null;
}
