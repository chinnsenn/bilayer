interface BoxRect { top: number; height: number; }

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round1 = (v: number): number => Math.round(v * 10) / 10;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// 盒子 -> 中心百分比：保留一位小数并截断到 [0,100]
function centerFromRect(rect: BoxRect | null | undefined, containerHeight: number): number | null {
  if (!rect || !isNum(rect.top) || !isNum(rect.height) || !isNum(containerHeight) || containerHeight <= 0) return null;
  return clamp(round1(((rect.top + rect.height / 2) / containerHeight) * 100), 0, 100);
}

// 中心百分比 -> 盒子；top 被夹在 [0, H-盒高]，保证盒子不越出容器
function rectFromCenter(centerY: number, containerHeight: number, boxHeight: number): BoxRect | null {
  if (!isNum(centerY) || !isNum(containerHeight) || containerHeight <= 0 || !isNum(boxHeight) || boxHeight < 0) return null;
  const raw = (clamp(centerY, 0, 100) / 100) * containerHeight - boxHeight / 2;
  return { top: clamp(raw, 0, Math.max(0, containerHeight - boxHeight)), height: boxHeight };
}

export {
  centerFromRect,
  rectFromCenter
};
