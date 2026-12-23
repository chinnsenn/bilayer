import { layoutSubtitleBoxes, type SubtitleCenters } from "../subtitleGeometry";

type SubtitleRole = keyof SubtitleCenters;
const CENTER_ROLES: readonly SubtitleRole[] = ["primary", "secondary"];

// storage 边界：非法值使用该行默认中心，合法值保留一位小数。
export function readCenterY(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return fallback;
  return Math.round(value * 10) / 10;
}

export function writeCenterPositions(host: HTMLElement, centers: SubtitleCenters, unit: "%" | "vh"): void {
  for (const role of CENTER_ROLES) {
    const value = `${centers[role]}${unit}`;
    if (host.style.getPropertyValue?.(`--${role}-subtitle-center`) === value) continue;
    host.style.setProperty(`--${role}-subtitle-center`, value);
  }
}

export function applyCenterPositions(
  host: HTMLElement,
  centers: SubtitleCenters,
  containers: Record<SubtitleRole, HTMLElement>,
  lineGap: number,
): void {
  const areaHeight = Number(host.clientHeight);
  // 先解除上次限制，正文或区域改变后立即恢复完整自然高度。
  for (const role of CENTER_ROLES) {
    host.style.setProperty(`--${role}-subtitle-max-height`, "");
    host.style.setProperty(`--${role}-subtitle-overflow`, "");
  }
  const heights = {
    primary: containers.primary.hidden === true ? 0 : Number(containers.primary.offsetHeight),
    secondary: containers.secondary.hidden === true ? 0 : Number(containers.secondary.offsetHeight),
  };
  const boxes = layoutSubtitleBoxes(centers, heights, areaHeight, lineGap);
  for (const role of CENTER_ROLES) {
    const box = boxes.find((candidate) => candidate.role === role);
    if (!box) {
      host.style.setProperty(`--${role}-subtitle-top`, "");
      host.style.setProperty(`--${role}-subtitle-ty`, "");
      continue;
    }
    if (box.clipped) {
      host.style.setProperty(`--${role}-subtitle-max-height`, `${box.height}px`);
      host.style.setProperty(`--${role}-subtitle-overflow`, "clip");
    }
    const top = `${box.top}px`;
    if (host.style.getPropertyValue?.(`--${role}-subtitle-top`) === top) continue;
    host.style.setProperty(`--${role}-subtitle-top`, top);
    host.style.setProperty(`--${role}-subtitle-ty`, "0px");
  }
}
