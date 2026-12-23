
export type SubtitleRole = "primary" | "secondary";

export type SampleMode = "regular" | "long" | "ruby";

export type FontFamilyKey = "system" | "sans" | "serif" | "rounded";

export const FONT_MAP: Record<FontFamilyKey, string> = {
  system: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  sans: "ui-sans-serif, system-ui, sans-serif",
  serif: "ui-serif, Georgia, serif",
  rounded: "'Plus Jakarta Sans', ui-rounded, sans-serif",
};

export interface SubtitleStyle {
  centerY: number;
  fontSize: number;
  fontFamily: FontFamilyKey;
  fontWeight: number;
  lineHeight: number;
  maxWidth: number;
  textColor: string;
  textOpacity: number;
  backgroundColor: string;
  backgroundOpacity: number;
  strokeColor: string;
  strokeWidth: number;
}

export interface RubySegment {
  text: string;
  ruby?: string;
}

export interface SubtitleSample {
  mode: SampleMode;
  label: string;
  description: string;
  primaryText: string;
  primaryRuby?: RubySegment[];
  secondaryText: string;
}

export const SUBTITLE_SAMPLES_MAP: Record<SampleMode, SubtitleSample> = {
  regular: {
    mode: "regular",
    label: "常规双语",
    description: "标准长度双行对话样本",
    primaryText: "We still have three days. We can't give up.",
    secondaryText: "我们还有三天时间，不能放弃。",
  },
  long: {
    mode: "long",
    label: "长句压力",
    description: "测试大字号与窄屏折行及遮挡避让",
    primaryText: "Even if the situation appears increasingly desperate and uncertain, we must persevere until the very end.",
    secondaryText: "即使当前局势看似愈发严峻与扑朔迷离，我们也必须坚守信念，坚持到最后一刻。",
  },
  ruby: {
    mode: "ruby",
    label: "日语注音 (Ruby)",
    description: "验证带有注音假名时的复杂字高与垂直间距",
    primaryText: "我々にはまだ三日ある。諦めるわけにはいかない。",
    primaryRuby: [
      { text: "我々", ruby: "われわれ" },
      { text: "にはまだ" },
      { text: "三日", ruby: "みっか" },
      { text: "ある。" },
      { text: "諦", ruby: "あきら" },
      { text: "めるわけにはいかない。" },
    ],
    secondaryText: "我们还有三天时间，绝不能轻易放弃。",
  },
};

export const SUBTITLE_SAMPLES: SubtitleSample[] = Object.values(SUBTITLE_SAMPLES_MAP);

export function computeScaledMetrics(fontSize: number, strokeWidth: number, scale: number) {
  return {
    fontSizePx: Number((fontSize * scale).toFixed(3)),
    strokeWidthPx: Number((strokeWidth * scale).toFixed(3)),
  };
}

export const DEFAULT_PRIMARY_STYLE: SubtitleStyle = {
  centerY: 67,
  fontSize: 24,
  fontFamily: "system",
  fontWeight: 600,
  lineHeight: 1.3,
  maxWidth: 90,
  textColor: "#ffffff",
  textOpacity: 100,
  backgroundColor: "#000000",
  backgroundOpacity: 60,
  strokeColor: "#000000",
  strokeWidth: 0,
};

export const DEFAULT_SECONDARY_STYLE: SubtitleStyle = {
  centerY: 82.1,
  fontSize: 28,
  fontFamily: "system",
  fontWeight: 700,
  lineHeight: 1.3,
  maxWidth: 90,
  textColor: "#ffc966",
  textOpacity: 100,
  backgroundColor: "#000000",
  backgroundOpacity: 60,
  strokeColor: "#000000",
  strokeWidth: 0,
};

export interface AiStylePreset {
  id: string;
  title: string;
  summary: string;
  detail: string;
  prompt: string;
}

export const AI_STYLE_PRESETS: AiStylePreset[] = [
  {
    id: "natural",
    title: "自然通顺（推荐）",
    summary: "适合影视剧与日常对话",
    detail: "语言地道流畅，符合目标语言口语表达习惯，避免生硬机翻感。",
    prompt: "You are a professional film and TV subtitle translator. Translate into natural, idiomatic dialogue while preserving tone.",
  },
  {
    id: "literal",
    title: "直译精准",
    summary: "适合纪录片、学术讲座与专业领域",
    detail: "严格忠实于原文词义与句式结构，保留术语严谨性，方便外语学习对照。",
    prompt: "You are a precision translator. Translate faithfully to original phrasing, preserving technical terminology.",
  },
  {
    id: "concise",
    title: "简明精炼",
    summary: "适合快节奏视频与大字号屏幕",
    detail: "压缩多余修饰与冗长句式，快速抓住核心语义，降低瞬时阅读负担。",
    prompt: "Translate into concise subtitles with minimum reading time, keeping essential meaning intact.",
  },
];

export interface AuditNote {
  title: string;
  solvedIds: string[];
  summary: string;
  tradeoffs: string[];
}

export const AUDIT_NOTES = {
  appearanceA: {
    title: "外观页重构方案 A：宽屏左右分栏 + 窄屏画板吸顶",
    solvedIds: ["UI-02", "UI-03", "结构性问题 2"],
    summary: "宽屏下画板固定在视口左侧，右侧独立滚动控件；窄屏下将画板与长表单置入同一连续包含块以实现吸顶停留，统一所有滑杆轨道与独立数值区。",
    tradeoffs: [
      "优势：宽屏视口下所见即所得体验清晰，调节颜色或位置时视觉焦点不需要在画板与页面底部之间来回跳跃。",
      "取舍：在窄移动视口下吸顶画板会占据屏幕上方部分高度，下方表单可用垂直高度缩窄，需要紧凑排版。",
    ],
  },
  appearanceB: {
    title: "外观页重构方案 B：顶部画板吸顶 + 控件标签页分步",
    solvedIds: ["UI-02", "UI-03", "结构性问题 2"],
    summary: "将画板与控件置入同一包含块以在滚动时吸顶停留，下方控件通过“文字 / 背景 / 位置”三个标签页分步组织，降低单屏表单长度。",
    tradeoffs: [
      "优势：自适应全尺寸屏幕，每个标签页只呈现单一维度的属性，表单高度较低；分类心智模型清晰。",
      "取舍：跨维度连续调参（如调完字号想改透明度）需要点击标签页切换，多了一步分类导航交互。",
    ],
  },
  dataPage: {
    title: "数据与诊断重构：缓存入口恒定置顶 + 诊断记录独立折叠",
    solvedIds: ["UI-05", "UI-09", "结构性问题 3"],
    summary: "将高频面向大众的缓存占用与清除入口固定在页面首部第一卡片；长篇技术诊断记录收进独立折叠区；术语全域统一为“视频”。",
    tradeoffs: [
      "优势：无论是否开启高级诊断，缓存统计与管理入口稳定首屏可见，绝不被动态增长的请求记录列表排挤到页面末尾。",
      "取舍：需要详细查看诊断请求报文的进阶排障场景需要多展开一次折叠面板，但换取了普通用户核心存储任务的稳定路径。",
    ],
  },
  aiPage: {
    title: "AI 翻译重构：观众向风格预设 + 协议提示词折叠 + 准确语言说明",
    solvedIds: ["UI-07", "UI-08", "结构性问题 3"],
    summary: "翻译风格提供通俗易懂的场景预设卡片；复杂协议级提示词收进高级折叠区；“我的语言”说明修正为同时决定自动补行与 AI 目标。",
    tradeoffs: [
      "优势：普通观众无需面对 items[].text 或 JSON 格式等生涩技术名词即可选定风格；消除“我的语言”仅属于 AI 的误导。",
      "取舍：需要自定义深层 Prompt 协议的极客用户需点击展开“高级：自定义提示词”，但这保护了普通用户不改坏关键协议约束。",
    ],
  },
};
