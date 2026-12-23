
import {
  colorWithOpacity, playerAppearance, SUBTITLE_FONT_FAMILIES, SUBTITLE_LINE_GAP,
} from "../subtitleGeometry";
import type { PlayerAppearance } from "../subtitleGeometry";
import { pickMountTarget } from "./fullscreenMount";
import type { CueRequestRef, GeometryFrame, RuntimeSettings } from "./types";
import type { SubtitleOverlayOptions, SubtitleRole } from "./overlay";

export interface ClientRect { left: number; top: number; width: number; height: number }

/** 字幕行节点携带渲染键（text + 已校验 spans），用于逐帧判断是否需要重建。 */
export interface SubtitleLine extends HTMLDivElement {
  __rawText?: string;
  /** 当前 cue 的原始正文；右键复制只读这里，绝不读 DOM（ruby rt 会混入读音）。 */
  __cueText?: string;
  /** 当前 cue 的非秘密请求关联；右键菜单冻结它，不看点击时的播放状态。 */
  __cueRequest?: CueRequestRef;
}

/** 字幕 host 携带全屏管理安装标记，与 fullscreenMount 的约定一致。 */
export interface OverlayHost extends HTMLDivElement {
  __fullscreenInstalled?: boolean;
}

export function buildOverlayTemplate(): string {
  return `
    <style>
      :host {
        all: initial;
      }

      /* 每行独立按 CenterY（定位区域顶部到盒中心的百分比）定位；stack 只作为定位参照层，不参与流布局。 */
      .subtitle-stack {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        pointer-events: none;
      }

      :host([data-coordinate-space="player"]) .subtitle-stack {
        position: absolute;
        inset: 0;
      }

      /* 设置抽屉展开时把字幕渲染舞台右侧内缩，确保双行字幕不被抽屉半裁。 */
      :host([data-drawer-inset="true"]) .subtitle-stack {
        right: var(--bilayer-drawer-inset, 0px);
      }

      /* player host 的盒子已缩至实际图像；行继续使用该画面的局部坐标。 */

      .subtitle {
        position: fixed;
        left: 50%;
        width: 100%;
        display: grid;
        gap: ${SUBTITLE_LINE_GAP}px;
        pointer-events: none;
        text-align: center;
      }

      :host([data-coordinate-space="player"]) .subtitle {
        position: absolute;
        gap: var(--player-subtitle-line-gap, ${SUBTITLE_LINE_GAP}px);
      }

      :host([data-drawer-inset="true"]) .subtitle {
        position: absolute;
      }

      .subtitle[hidden] {
        display: none;
      }

      .subtitle[data-role="primary"] {
        max-width: var(--primary-subtitle-max-width, 86vw);
        max-height: var(--primary-subtitle-max-height, none);
        overflow: var(--primary-subtitle-overflow, visible);
      }

      .subtitle[data-role="secondary"] {
        max-width: var(--secondary-subtitle-max-width, 86vw);
        max-height: var(--secondary-subtitle-max-height, none);
        overflow: var(--secondary-subtitle-overflow, visible);
      }

      :host([data-drawer-inset="true"]) .subtitle[data-role="primary"] {
        max-width: min(var(--primary-subtitle-max-width, 86vw), calc(100% - 24px));
      }

      :host([data-drawer-inset="true"]) .subtitle[data-role="secondary"] {
        max-width: min(var(--secondary-subtitle-max-width, 86vw), calc(100% - 24px));
      }

      /* 中心定位：行以 top 对齐盒中心；JS 量到盒高后写入 --*-subtitle-top（px，已截断）与 ty=0，未量到时退回百分比 + 自身高度一半 */
      .subtitle[data-role="primary"] {
        top: var(--primary-subtitle-top, var(--primary-subtitle-center, 67%));
        transform: translate(-50%, var(--primary-subtitle-ty, -50%));
      }

      .subtitle[data-role="secondary"] {
        top: var(--secondary-subtitle-top, var(--secondary-subtitle-center, 79%));
        transform: translate(-50%, var(--secondary-subtitle-ty, -50%));
      }

      .line {
        width: fit-content;
        max-width: 100%;
        margin-inline: auto;
        padding: 3px 10px 5px;
        overflow-wrap: anywhere;
        border-radius: 4px;
        white-space: pre-wrap;
      }

      :host([data-coordinate-space="player"]) .line {
        padding: var(--player-line-padding-top, 3px) var(--player-line-padding-inline, 10px)
          var(--player-line-padding-bottom, 5px);
        border-radius: var(--player-line-radius, 4px);
      }

      .subtitle[data-role="primary"] .line {
        background: var(--primary-subtitle-background, rgba(0, 0, 0, 0.64));
        color: var(--primary-subtitle-color, #fff);
        font-family: var(--primary-subtitle-font-family, -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif);
        font-size: var(--primary-subtitle-size, 26px);
        font-weight: var(--primary-subtitle-weight, 700);
        line-height: var(--primary-subtitle-line-height, 1.28);
        -webkit-text-stroke: var(--primary-subtitle-stroke-width, 1px) var(--primary-subtitle-stroke-color, #000);
        paint-order: stroke fill;
        text-shadow: 0 2px 2px rgba(0, 0, 0, 0.72);
      }

      :host([data-coordinate-space="player"]) .subtitle[data-role="primary"] .line {
        font-size: var(--player-primary-subtitle-size, var(--primary-subtitle-size, 26px));
        -webkit-text-stroke-width: var(--player-primary-stroke-width, var(--primary-subtitle-stroke-width, 1px));
      }

      .subtitle[data-role="secondary"] .line {
        background: var(--secondary-subtitle-background, rgba(0, 0, 0, 0.64));
        color: var(--secondary-subtitle-color, #fff);
        font-family: var(--secondary-subtitle-font-family, -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif);
        font-size: var(--secondary-subtitle-size, 28px);
        font-weight: var(--secondary-subtitle-weight, 700);
        line-height: var(--secondary-subtitle-line-height, 1.28);
        -webkit-text-stroke: var(--secondary-subtitle-stroke-width, 1px) var(--secondary-subtitle-stroke-color, #000);
        paint-order: stroke fill;
        text-shadow: 0 2px 2px rgba(0, 0, 0, 0.72);
      }

      :host([data-coordinate-space="player"]) .subtitle[data-role="secondary"] .line {
        font-size: var(--player-secondary-subtitle-size, var(--secondary-subtitle-size, 28px));
        -webkit-text-stroke-width: var(--player-secondary-stroke-width, var(--secondary-subtitle-stroke-width, 1px));
      }

      .line ruby {
        ruby-align: center;
        ruby-position: over;
      }

      .line rt {
        font-size: 0.52em;
        font-weight: 600;
        line-height: 1;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
        -webkit-text-stroke: 0;
        user-select: none;
      }

      /* 等待译文只有一条细珊瑚微光：与字幕同宽居中、2px 高，不使用三点或转圈。 */
      .subtitle .line.subtitle-placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        width: auto;
        min-height: 1em;
        padding: 0;
        border-radius: 0;
        background: none;
        -webkit-text-stroke: 0;
      }

      .line.subtitle-placeholder .subtitle-loading {
        position: relative;
        width: 120px;
        max-width: 60%;
        height: 2px;
        border-radius: 2px;
        overflow: clip;
      }

      .line.subtitle-placeholder .subtitle-loading::before {
        content: "";
        display: block;
        height: 100%;
        background: linear-gradient(90deg, transparent, var(--subtitle-loading-color, #f38160), transparent);
        animation: bilayer-subtitle-shimmer 1.4s linear infinite;
      }

      @keyframes bilayer-subtitle-shimmer {
        from { transform: translateX(-100%); }
        to { transform: translateX(100%); }
      }

      @media (prefers-reduced-motion: reduce) {
        .line.subtitle-placeholder .subtitle-loading::before {
          animation: none;
          opacity: 0.85;
          transform: none;
        }
      }

      /* 键盘焦点：真实字幕行是 roving 停靠点；焦点环不改变盒子与排版。 */
      .line:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
      }

      /* 原地调整：只在调整模式给行文字与手柄指针事件，其余覆盖层继续穿透。 */
      :host([data-editing="true"]) .subtitle .line {
        pointer-events: auto;
        touch-action: none;
        cursor: grab;
      }

      :host([data-editing="true"]) .subtitle .line:active {
        cursor: grabbing;
      }

      .edit-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }

      :host([data-coordinate-space="player"]) .edit-layer {
        position: absolute;
      }

      /* 最大宽度带：左右两屏幕像素竖线 + 淡虚线连接；盒子短于上限时也看得见边界。 */
      .edit-band {
        position: absolute;
        box-sizing: border-box;
        border-left: 2px solid #f4935c;
        border-right: 2px solid #f4935c;
        border-top: 1px dashed rgb(244 147 92 / 50%);
        border-bottom: 1px dashed rgb(244 147 92 / 50%);
        pointer-events: none;
      }

      .edit-grip {
        position: absolute;
        box-sizing: border-box;
        width: 22px;
        height: 22px;
        border: 2px solid #f4935c;
        border-radius: 7px;
        background: rgb(15 21 31 / 88%);
        pointer-events: auto;
        touch-action: none;
      }

      .edit-grip[data-grip="size-top"] {
        cursor: nesw-resize;
        z-index: 2;
      }

      .edit-grip[data-grip="size-bottom"] {
        cursor: nwse-resize;
        z-index: 2;
      }

      .edit-grip[data-grip^="width"] {
        width: 12px;
        height: 34px;
        border-radius: 999px;
        cursor: ew-resize;
        z-index: 1;
      }

      /* 命中区至少 24×24：视觉盒不变，伪元素只把可点击 / 可拖动面积向外补足。 */
      .edit-grip::before {
        content: "";
        position: absolute;
        inset: -3px;
        background: transparent;
      }

      .edit-grip[data-grip^="width"]::before {
        inset: 0 -8px;
      }

      .edit-grip:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
      }

      .edit-readout {
        position: absolute;
        transform: translate(-50%, -100%);
        padding: 2px 8px;
        max-width: calc(100% - 16px);
        overflow: hidden;
        text-overflow: ellipsis;
        border: 1px solid rgb(244 147 92 / 55%);
        border-radius: 999px;
        background: rgb(15 21 31 / 94%);
        color: #eef3f8;
        font: 600 12px/18px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
        white-space: nowrap;
        pointer-events: none;
      }

      .edit-readout[data-placement="below"] {
        transform: translate(-50%, 0);
      }

      .edit-readout[data-placement="bar"],
      .edit-readout[data-placement="below-bar"] {
        transform: none;
      }

      .edit-meta {
        position: absolute;
        padding: 3px 10px;
        border: 1px solid rgb(186 212 240 / 24%);
        border-radius: 999px;
        background: rgb(15 21 31 / 92%);
        color: #d6e2ef;
        font: 600 12px/18px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
        white-space: nowrap;
        pointer-events: none;
      }

      .edit-meta[hidden] {
        display: none;
      }

      .edit-done {
        position: absolute;
        border: 0;
        border-radius: 999px;
        padding: 4px 12px;
        background: #f4935c;
        color: #0e1724;
        font: 700 12px/16px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
        pointer-events: auto;
        touch-action: none;
        cursor: pointer;
      }

      .edit-done:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
      }

      /* 悬停入口：整层继续穿透，只有按钮接收事件；位置由 JS 写入行盒右上角外侧的屏幕像素。 */
      .affordance-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }

      :host([data-coordinate-space="player"]) .affordance-layer {
        position: absolute;
      }

      .edit-affordance {
        position: absolute;
        box-sizing: border-box;
        width: 30px;
        height: 30px;
        padding: 0;
        display: grid;
        place-items: center;
        border: 1px solid rgb(186 212 240 / 22%);
        border-radius: 8px;
        background: rgb(15 21 31 / 92%);
        color: #eef3f8;
        pointer-events: auto;
        touch-action: none;
        cursor: pointer;
        transition: background-color 150ms ease, border-color 150ms ease;
      }

      .edit-affordance[hidden] {
        display: none;
      }

      .edit-affordance:hover {
        background: rgb(24 34 47 / 96%);
        border-color: rgb(186 212 240 / 36%);
      }

      .edit-affordance:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
      }

      .edit-affordance svg {
        width: 14px;
        height: 14px;
        display: block;
        pointer-events: none;
      }
    </style>
    <div class="subtitle-stack">
      <div class="subtitle" data-role="primary" aria-live="off" hidden></div>
      <div class="subtitle" data-role="secondary" aria-live="off" hidden></div>
      <div class="edit-layer" hidden>
        <div class="edit-band" aria-hidden="true" hidden></div>
        <div class="edit-readout" role="status" aria-live="polite" hidden></div>
        <div class="edit-meta" aria-hidden="true" hidden></div>
        <button type="button" class="edit-done" hidden></button>
        <div class="edit-grip" data-grip="size-top" hidden></div>
        <div class="edit-grip" data-grip="size-bottom" hidden></div>
        <div class="edit-grip" data-grip="width-left" hidden></div>
        <div class="edit-grip" data-grip="width-right" hidden></div>
      </div>
      <div class="affordance-layer">
        <button type="button" class="edit-affordance" hidden aria-label="">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M11.4 2.6l2 2L5.2 12.8 2.6 13.4 3.2 10.8z" />
            <path d="M10.2 3.8l2 2" />
          </svg>
        </button>
      </div>
    </div>
  `;
}

/** shadow root 内的固定节点：模板常量与查询同在此模块，缺失即模板损坏，按不变量处理。 */
export function requireElement(element: Element | null): HTMLElement {
  if (!element) throw new Error("overlay_template_node_missing");
  return element as HTMLElement;
}

export function readFontFamily(name: unknown): string {
  return (typeof name === "string" ? SUBTITLE_FONT_FAMILIES[name] : undefined) ?? SUBTITLE_FONT_FAMILIES.system;
}

export function readClientRect(element: Element | null | undefined): ClientRect | null {
  if (!element || typeof element.getBoundingClientRect !== "function") return null;
  const rect = element.getBoundingClientRect();
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

export function isLineElement(node: Element): boolean {
  const withClassList = node as Element & { classList?: { contains?(token: string): boolean } };
  if (withClassList.classList && typeof withClassList.classList.contains === "function") {
    return withClassList.classList.contains("line");
  }
  const withClassName = node as Element & { className?: unknown };
  return typeof withClassName.className === "string" && withClassName.className.split(/\s+/).includes("line");
}

/** 文字盒（一个角色可能有多行 cue）的并集；量不到时退回容器盒。 */
export function unionLineRects(container: HTMLElement): ClientRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let index = 0; index < container.children.length; index++) {
    const child = container.children[index];
    if (!child || !isLineElement(child)) continue;
    const rect = readClientRect(child);
    if (!rect) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.left + rect.width);
    bottom = Math.max(bottom, rect.top + rect.height);
  }
  return Number.isFinite(left) ? { left, top, width: right - left, height: bottom - top } : null;
}

export function setElementBox(element: HTMLElement, left: number, top: number, width: number, height: number): void {
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
}

export function applyRoleSettings(
  host: HTMLElement,
  role: SubtitleRole,
  settings: RuntimeSettings,
  widthUnit: "%" | "vw"
): void {
  const key = (suffix: string): string => `${role}${suffix}`;
  const textColor = colorWithOpacity(settings[key("TextColor")], settings[key("TextOpacity")]);
  const backgroundColor = colorWithOpacity(
    settings[key("BackgroundColor")],
    settings[key("BackgroundOpacity")]
  );
  const fontFamily = readFontFamily(settings[key("FontFamily")]);

  host.style.setProperty(`--${role}-subtitle-size`, `${String(settings[key("FontSize")])}px`);
  host.style.setProperty(`--${role}-subtitle-max-width`, `${String(settings[key("MaxWidth")])}${widthUnit}`);
  host.style.setProperty(`--${role}-subtitle-color`, textColor);
  host.style.setProperty(`--${role}-subtitle-background`, backgroundColor);
  host.style.setProperty(`--${role}-subtitle-font-family`, fontFamily);
  host.style.setProperty(`--${role}-subtitle-weight`, String(settings[key("FontWeight")]));
  host.style.setProperty(`--${role}-subtitle-line-height`, String(settings[key("LineHeight")]));
  host.style.setProperty(`--${role}-subtitle-stroke-width`, `${String(settings[key("StrokeWidth")])}px`);
  host.style.setProperty(`--${role}-subtitle-stroke-color`, String(settings[key("StrokeColor")]));
}

export function ensureMounted(
  host: HTMLElement,
  getMountTarget: SubtitleOverlayOptions["getMountTarget"],
  getMountFrame: SubtitleOverlayOptions["getMountFrame"],
  playerBound: boolean
): GeometryFrame | null {
  let target: Element | null = null;
  if (typeof getMountTarget === "function") {
    try { target = getMountTarget() ?? null; } catch { target = null; }
  } else {
    target = pickMountTarget();
  }
  let frame: GeometryFrame | null = null;
  if (target && getMountFrame) {
    try { frame = getMountFrame(target) ?? null; } catch { frame = null; }
  }
  const hasFrame = frame !== null && [frame.left, frame.top, frame.width, frame.height].every(Number.isFinite) &&
    frame.width > 0 && frame.height > 0;
  if (!target || (getMountFrame && !hasFrame)) {
    if (playerBound) host.style.visibility = "hidden";
    host.parentNode?.removeChild(host);
    return null;
  }
  if (playerBound && frame !== null) {
    host.style.left = `${frame.left}px`;
    host.style.top = `${frame.top}px`;
    host.style.width = `${frame.width}px`;
    host.style.height = `${frame.height}px`;
    host.style.visibility = "visible";
  }
  if (host.parentNode !== target) target.append(host);
  return hasFrame ? frame : null;
}

export function applyPlayerAppearanceScale(
  host: HTMLElement,
  frame: GeometryFrame,
  appearance: PlayerAppearance
): number {
  const metrics = playerAppearance(frame, appearance);
  host.style.setProperty("--player-primary-subtitle-size", metrics.primaryFontSize);
  host.style.setProperty("--player-secondary-subtitle-size", metrics.secondaryFontSize);
  host.style.setProperty("--player-primary-stroke-width", metrics.primaryStrokeWidth);
  host.style.setProperty("--player-secondary-stroke-width", metrics.secondaryStrokeWidth);
  host.style.setProperty("--player-subtitle-line-gap", `${metrics.lineGap}px`);
  host.style.setProperty("--player-line-padding-top", metrics.paddingTop);
  host.style.setProperty("--player-line-padding-inline", metrics.paddingInline);
  host.style.setProperty("--player-line-padding-bottom", metrics.paddingBottom);
  host.style.setProperty("--player-line-radius", metrics.radius);
  return metrics.lineGap;
}
