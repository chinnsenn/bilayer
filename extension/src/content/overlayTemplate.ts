
import {
  colorWithOpacity, playerAppearance, SUBTITLE_FONT_FAMILIES, SUBTITLE_LINE_GAP,
} from "../subtitleGeometry";
import type { PlayerAppearance } from "../subtitleGeometry";
import { pickMountTarget } from "./fullscreenMount";
import type { CueRequestRef, GeometryFrame, RuntimeSettings } from "./types";
import type { SubtitleOverlayOptions, SubtitleRole } from "./overlayTypes";
import { OVERLAY_CSS } from "./overlayStyles";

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
${OVERLAY_CSS}
    </style>
    <div class="subtitle-stack">
      <div class="subtitle" data-role="primary" aria-live="off" hidden></div>
      <div class="subtitle" data-role="secondary" aria-live="off" hidden></div>
      <div class="edit-layer" hidden>
        <div class="edit-band" aria-hidden="true" hidden></div>
        <div class="edit-readout" role="status" aria-live="polite" hidden></div>
        <div class="edit-meta" aria-hidden="true" hidden></div>
        <div class="edit-hud" role="toolbar" hidden>
          <div class="edit-hud-seg">
            <button type="button" class="edit-hud-role" data-hud="role-primary" aria-pressed="false"></button>
            <button type="button" class="edit-hud-role" data-hud="role-secondary" aria-pressed="false"></button>
          </div>
          <span class="edit-hud-sep" aria-hidden="true"></span>
          <div class="edit-hud-stepper" data-hud="size-stepper">
            <button type="button" class="edit-hud-btn" data-hud="size-dec" aria-label="−">A−</button>
            <span class="edit-hud-value" data-hud="size-value"></span>
            <button type="button" class="edit-hud-btn" data-hud="size-inc" aria-label="+">A+</button>
          </div>
          <span class="edit-hud-chip" data-hud="width-value"></span>
          <button type="button" class="edit-hud-icon" data-hud="more" hidden aria-label="">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
              <circle cx="5.5" cy="4.5" r="1.5" fill="currentColor" stroke="none" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
              <circle cx="10.5" cy="8" r="1.5" fill="currentColor" stroke="none" />
              <line x1="2.5" y1="11.5" x2="13.5" y2="11.5" />
              <circle cx="7" cy="11.5" r="1.5" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <button type="button" class="edit-done" hidden></button>
        </div>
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
