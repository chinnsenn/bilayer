// [INPUT]: 依赖 appearanceEdit、types、contracts/playerMenu 与 player-menu/contextMenuModel 的纯类型。
// [OUTPUT]: 导出字幕覆盖层共享角色、视图、编辑意图与控制器接口类型。
// [POS]: content/overlay 的叶子类型合同，打破 overlay.ts 与 5 个子模块之间的循环依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { AppearanceEditValue } from "../appearanceEdit";
import type { CueRequestRef, GeometryFrame, RuntimeSettings } from "./types";
import type { SubtitleRect } from "../../../ui/src/contracts/playerMenu";
import type { ContextHit } from "../../../ui/src/player-menu/contextMenuModel";

/**
 * 字幕角色：样式变量、CenterY 与占位动画都按这两行分别计算。
 * aiSource 只是设置里的来源三联前缀（换轨/菜单用），overlay 不渲染该行，故不进入本类型。
 */
export type SubtitleRole = "primary" | "secondary";

/** 一行字幕的输入：纯文本或带 ruby 注音候选的 cue（annotations 来自外部解析，按 unknown 收窄）。 */
export type SubtitleCueInput = string | { text?: string; annotations?: unknown; request?: CueRequestRef };

/** 一帧渲染输入；缺省字段与旧调用 render() 等价。 */
export interface SubtitleView {
  primaryCues?: SubtitleCueInput[];
  secondaryCues?: SubtitleCueInput[];
  pending?: Partial<Record<SubtitleRole, boolean>>;
  /** 本片同一时刻只会显示一行：第二字幕已关闭或没有字幕轨，或只看译文。某一刻恰好没有正文不算。 */
  singleLine?: boolean;
}

/** overlay → content：键盘在焦点行请求既有右键菜单；坐标取该行盒中心。 */
export interface SubtitleContextIntent {
  role: SubtitleRole;
  request?: CueRequestRef;
  clientX: number;
  clientY: number;
}

/**
 * 调整模式的本地化可访问名与读数模板；文案由 content 注入，overlay 不持有翻译。
 * 读数模板用 {{p1}} 占位，由 overlay 在拖动时替换成当前值。
 */
export interface SubtitleEditLabels {
  done: string;
  move: string;
  size: string;
  width: string;
  band: string;
  positionReadout: string;
  sizeReadout: string;
  widthReadout: string;
  rolePrimary?: string;
  roleSecondary?: string;
  more?: string;
  escHint?: string;
}

/** content 进入调整模式时给 overlay 的唯一输入。 */
export interface SubtitleEditMode {
  role: SubtitleRole;
  labels: SubtitleEditLabels;
}

/** content 注入的字幕行菜单触发器可访问名；只描述行的用途，不含字幕正文。 */
export interface SubtitleLineLabels {
  primary: string;
  secondary: string;
}

/** overlay → content：选择行、拖动草稿、松手提交、取消与完成胶囊，以及悬停按钮请求进入调整。 */
export type SubtitleEditIntent =
  | { type: "enter"; role: SubtitleRole }
  | { type: "select"; role: SubtitleRole }
  | { type: "preview"; edit: AppearanceEditValue }
  | { type: "commit"; edit: AppearanceEditValue }
  | { type: "openSettings" }
  | { type: "cancel" }
  | { type: "exit" };

export interface SubtitleOverlayOptions {
  installFullscreenManagement?: (host: HTMLElement) => void;
  getMountTarget?: () => Element | null;
  getMountFrame?: (target: Element) => GeometryFrame | null;
  coordinateSpace?: "viewport" | "player";
  onSubtitleLayout?: () => void;
  /** 挂载中的真实正文显隐发生变化时通知播放视图。 */
  onCueVisibilityChange?: (visible: boolean) => void;
}

export interface SubtitleOverlay {
  applySettings(settings: RuntimeSettings): void;
  render(view?: SubtitleView): void;
  refreshLayout(): void;
  /** 设置右侧遮挡内缩（如右侧设置抽屉宽度），保证字幕与编辑舞台落在未遮挡区。 */
  setRightInset?(px: number): void;
  getSubtitleRects(): SubtitleRect[];
  /** 右键命中：只返回正在显示且正文非空的行；调整模式与行外一律 null。text 为 cue 原始正文。 */
  getContextTarget(clientX: number, clientY: number): ContextHit | null;
  /** 当前两行正文（多个 cue 按显示顺序换行连接）；ruby 读音不在其中。 */
  getContextTexts(): { primary: string; secondary: string };
  /**
   * 悬停入口：在有可见文本的行右上角外显示外观按钮；调整模式、空行或无几何时返回 false 并保持隐藏。
   * 重复调用只更新位置与文案，不重建 DOM。
   */
  showEditAffordance(role: SubtitleRole, label?: string): boolean;
  hideEditAffordance(): void;
  /** 指针位于当前显示字幕行与外观按钮之间的过渡走廊内时返回 true，避免移向按钮途中提前隐藏。 */
  isEditAffordanceCorridor?(clientX: number, clientY: number): boolean;
  /** 指针移到外观按钮上时，closed shadow 会把事件目标重定向到 host；content 用它判定「仍在按钮上」。 */
  isEditAffordanceTarget(target: EventTarget | null): boolean;
  mount(): void;
  /** 进入 / 退出原地调整；null 立即关闭两行的指针事件与全部手柄。 */
  setEditMode(mode: SubtitleEditMode | null): void;
  /** 选中行切换：只改手柄与宽度带归属，不写草稿。 */
  setEditRole(role: SubtitleRole): void;
  /** 丢弃本地草稿并回到最近一次 applySettings 的持久值（写入失败回滚）。 */
  clearEditDraft(): void;
  setEditIntentHandler(handler: ((intent: SubtitleEditIntent) => void) | null): void;
  /** 键盘在焦点字幕行打开既有右键菜单；handler 为 null 时忽略。 */
  setContextMenuHandler(handler: ((intent: SubtitleContextIntent) => void) | null): void;
  /** 焦点行的菜单触发器可访问名（按界面语言注入）；非焦点行不保留任何菜单语义。 */
  setLineLabels(labels: SubtitleLineLabels): void;
  /** 菜单关闭后把焦点还给当时的字幕行；行已消失时回到当前可见首行。 */
  restoreContextFocus(): void;
  /** 终态卸载：取消占位计时、清空两行与提示条，并把字幕 host 从页面移除。 */
  unmount(): void;
}
