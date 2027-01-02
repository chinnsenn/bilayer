export interface PromptAction {
  label: string;
  /** 单行胶囊在窄播放器用的短名；省略时沿用 label。 */
  shortLabel?: string;
  run(): void | Promise<void>;
}

/** 胶囊色调：neutral 是普通通知，warning 是可自动恢复的失败，error 需要用户处理。 */
export type PromptTone = "neutral" | "warning" | "error";

/** coach 一步：几何已换算到播放器局部坐标，文案已本地化。 */
export interface PromptCoachStep {
  message: string;
  target: { x: number; y: number; width: number; height: number };
  tip: { x: number; y: number };
}

/** 面板 coach 的一步目标：closed ShadowRoot 内实测的视口矩形，由 content 换算到播放器坐标。 */
export interface PanelGuideStep {
  id: "second" | "ai" | "options";
  rect: { x: number; y: number; width: number; height: number };
}

export interface PromptView {
  /** 稳定身份：同一 key 不重复播报，换提示才重置展开态。 */
  key: string;
  title: string;
  /** 播放器窄于640px时用的短标题；不改变提示身份。 */
  shortTitle?: string;
  message?: string;
  shortMessage?: string;
  /** first-run 是带箭头的入口提示，pill 是单行状态胶囊，其余为常规卡片。 */
  variant?: "card" | "first-run" | "pill";
  tone?: PromptTone;
  /** first-run 的语言标签，例如「我的语言：英语」。 */
  chip?: string;
  /** 卡片内的外部说明链接（服务商价格）；只在新标签页打开。 */
  link?: { href: string; label: string };
  /** 动作失败时的具体文案；缺省用通用失败文案。 */
  errorLabel?: string;
  /** 失败提示的隐藏排障批次标识：只挂在 DOM data-batch 属性，永不进入可见文案。 */
  batchId?: string;
  primary?: PromptAction;
  secondary?: PromptAction;
  tertiary?: PromptAction;
  dismiss?: PromptAction;
  /** 需求卡离开预约期限后不可首次展示，提示层只在可见时确认曝光。 */
  exposure?: { expiresAt: number; observe(): void };
  close(): void;
}
