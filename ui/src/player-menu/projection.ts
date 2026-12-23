export interface ProjectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FrameProjection {
  left: number;
  top: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  x(viewport: number): number;
  y(viewport: number): number;
}

export interface ProjectionInput {
  /** 播放器绘制边界，始终为视口坐标。 */
  bounds: ProjectionRect;
  /** 挂载根的 getBoundingClientRect()。 */
  playerRect: ProjectionRect;
  offsetWidth: number;
  offsetHeight: number;
  coordinateSpace: "viewport" | "player";
}

/** player 坐标系扣掉挂载根原点与 CSS 缩放；viewport 坐标系原点即视口。 */
export function projectPlayerFrame({
  bounds,
  playerRect,
  offsetWidth,
  offsetHeight,
  coordinateSpace,
}: ProjectionInput): FrameProjection {
  const playerSpace = coordinateSpace === "player";
  const scaleX = playerSpace && playerRect.width && offsetWidth ? playerRect.width / offsetWidth : 1;
  const scaleY = playerSpace && playerRect.height && offsetHeight ? playerRect.height / offsetHeight : 1;
  const originX = playerSpace ? playerRect.left : 0;
  const originY = playerSpace ? playerRect.top : 0;
  return {
    left: (bounds.left - originX) / scaleX,
    top: (bounds.top - originY) / scaleY,
    width: bounds.width / scaleX,
    height: bounds.height / scaleY,
    scaleX,
    scaleY,
    x: (viewport: number) => (viewport - bounds.left) / scaleX,
    y: (viewport: number) => (viewport - bounds.top) / scaleY,
  };
}
