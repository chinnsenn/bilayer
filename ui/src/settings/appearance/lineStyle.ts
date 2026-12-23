import type { Role } from "../../../../extension/src/settingsTypes";
import { colorWithOpacity, playerAppearance, SUBTITLE_FONT_FAMILIES } from "../../../../extension/src/subtitleGeometry";
import type { SubtitleFrame } from "../../../../extension/src/subtitleGeometry";
import type { SettingsState } from "../../lib/storage";
import { styleKey } from "./constants";
import { REFERENCE_FRAME, type BoxRect } from "./stageLayout";

export function lineStyle(settings: SettingsState, role: Role, frame: SubtitleFrame = REFERENCE_FRAME): Record<string, string> {
  const v = (suffix: Parameters<typeof styleKey>[1]) => settings[styleKey(role, suffix)];
  const metrics = playerAppearance(frame, settings);
  return {
    boxSizing: "content-box",
    width: "fit-content",
    maxWidth: "100%",
    marginInline: "auto",
    padding: `${metrics.paddingTop} ${metrics.paddingInline} ${metrics.paddingBottom}`,
    borderRadius: metrics.radius,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    fontSize: metrics[`${role}FontSize`],
    fontFamily: SUBTITLE_FONT_FAMILIES[String(v("FontFamily"))] ?? SUBTITLE_FONT_FAMILIES.system!,
    fontWeight: String(v("FontWeight")),
    lineHeight: String(v("LineHeight")),
    color: colorWithOpacity(v("TextColor"), v("TextOpacity")),
    background: colorWithOpacity(v("BackgroundColor"), v("BackgroundOpacity")),
    WebkitTextStroke: `${metrics[`${role}StrokeWidth`]} ${v("StrokeColor")}`,
    paintOrder: "stroke fill",
    textShadow: "0 2px 2px rgba(0, 0, 0, 0.72)",
  };
}

export function containerStyle(
  settings: SettingsState,
  role: Role,
  rect: BoxRect,
  frame: SubtitleFrame = REFERENCE_FRAME,
): Record<string, string> {
  const metrics = playerAppearance(frame, settings);
  return {
    position: "absolute",
    left: "50%",
    transform: "translateX(-50%)",
    width: "100%",
    display: "grid",
    gap: `${metrics.lineGap}px`,
    textAlign: "center",
    maxWidth: `${settings[styleKey(role, "MaxWidth")]}%`,
    top: `${rect.top}px`,
    maxHeight: rect.clipped ? `${rect.height}px` : "none",
    overflow: rect.clipped ? "clip" : "visible",
  };
}
