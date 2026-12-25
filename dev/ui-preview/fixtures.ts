import type { ThemePreference } from "@/components/soft/theme";
export const words = {
  en: {
    title: "Development preview", language: "Language", theme: "Theme", viewport: "Viewport", state: "State", fonts: "Fonts",
    palette: "Palette", typography: "Typography", geometry: "Rules, shadows and dimensions", page: "Extension page", video: "Video surface",
    sample: "Understand foreign-language video with a second subtitle line.", long: "Understand foreign-language video with a second subtitle line, with additional translated content that wraps across narrow screens.",
    meta: "01 · Subtitles", shadow: "Shadow environment sample", action: "Increment", count: "Count", portal: "Same-root portal", error: "Development error example", success: "Development success example", warning: "Development warning example",
    local: "Local Plus Jakarta Sans + Geist Mono", fallback: "Font unavailable scenario", loaded: "Loaded", failed: "Font loading failed", loading: "Loading fonts",
    subtitle: "We still have three days. We can't give up.",
  },
  zh_CN: {
    title: "开发预览", language: "界面语言", theme: "主题", viewport: "视口宽度", state: "状态", fonts: "字体",
    palette: "色板", typography: "排版", geometry: "边线、阴影与尺寸", page: "扩展页面", video: "视频表面",
    sample: "看懂外语视频，从第二行字幕开始。", long: "看懂外语视频，从第二行字幕开始。较长的界面说明会在窄屏中自然换行，不裁掉文字或操作。",
    meta: "01 字幕", shadow: "影子树环境样本", action: "增加", count: "计数", portal: "同根弹层", error: "开发错误示例", success: "开发成功示例", warning: "开发警告示例",
    local: "本地 Plus Jakarta Sans + Geist Mono", fallback: "字体不可用场景", loaded: "已加载", failed: "字体加载失败", loading: "正在加载字体",
    subtitle: "我们还有三天时间，不能放弃。",
  },
};
export type Language = keyof typeof words;
export const query = new URLSearchParams(location.search);
const rawLang = query.get("language") ?? "";
export const language: string = rawLang === "pseudo" || rawLang === "zh_CN" ? rawLang : (rawLang || "en");
export const theme: ThemePreference = query.get("theme") === "light" ? "light" : query.get("theme") === "dark" ? "dark" : "auto";
export const width = [320, 390, 680, 1280].includes(Number(query.get("width"))) ? Number(query.get("width")) : 1280;
export const state = query.get("state") === "long" ? "long" : query.get("state") === "error" ? "error" : query.get("state") === "disabled" ? "disabled" : "default";
export const palette = ["ink", "on-primary", "ink-soft", "brass", "brass-container", "coral", "coral-strong", "coral-on-dark", "paper", "canvas", "deep-paper", "rule", "shadow-paper", "night", "night-surface", "night-raised", "cream", "cream-muted", "night-rule", "overlay", "overlay-inset", "overlay-control", "scrim", "subtitle-text", "subtitle-lower", "subtitle-stroke", "success", "warning", "error"];
export const typeSamples = ["display", "headline-lg", "headline-md", "title", "body", "body-sm", "label", "label-sm", "meta", "mono", "subtitle-lower", "subtitle-upper"] as const;
export const typeClasses = {
  display: "text-bl2-display", "headline-lg": "text-bl2-headline-lg", "headline-md": "text-bl2-headline-md", title: "text-bl2-title", body: "text-bl2-body", "body-sm": "text-bl2-body-sm", label: "text-bl2-label", "label-sm": "text-bl2-label-sm", meta: "text-bl2-meta bl2-meta", mono: "text-bl2-mono font-bl2-mono", "subtitle-lower": "text-bl2-subtitle-lower", "subtitle-upper": "text-bl2-subtitle-upper",
};
export const controlWords = {
  en: {
    title: "Input controls", action: "Apply", add: "Add service", save: "Save", saving: "Saving…", endpoint: "Endpoint", hint: "Enter the provider endpoint.", invalid: "Enter a valid endpoint before saving.", secret: "API key", private: "Synthetic preview key; never sent anywhere.", show: "Show key", hide: "Hide key", readonly: "Read-only model", prompt: "Translation style", longLabel: "Additional translated content that wraps without hiding actions",
    enabled: "Enable subtitles", remember: "Remember this choice", language: "My language", choose: "Choose a language", english: "English", chinese: "Chinese (Simplified)", unavailable: "Unavailable", auto: "Auto", off: "Off", defaultMode: "Second subtitle default", service: "Current service", template: "Service template", edit: "Edit",
    opacity: "Subtitle opacity", timing: "Timing offset", decrease: "Decrease", increase: "Increase", seconds: "s", color: "Subtitle color",
    details: "Open details",
  },
  zh_CN: {
    title: "基础输入控件", action: "应用", add: "添加服务", save: "保存", saving: "正在保存…", endpoint: "端点", hint: "填写服务商端点。", invalid: "保存前请填写有效端点。", secret: "API 密钥", private: "合成预览密钥，不会发送。", show: "显示密钥", hide: "隐藏密钥", readonly: "只读模型", prompt: "翻译风格", longLabel: "较长的本地化内容会自然换行并完整显示操作",
    enabled: "启用字幕", remember: "记住选择", language: "我的语言", choose: "选择语言", english: "英语", chinese: "中文（简体）", unavailable: "不可用", auto: "自动", off: "关闭", defaultMode: "第二字幕默认行为", service: "当前服务", template: "服务模板", edit: "编辑",
    opacity: "字幕透明度", timing: "时间轴偏移", decrease: "减少", increase: "增加", seconds: "秒", color: "字幕颜色",
    details: "打开详情",
  },
};
export const surfaceWords = {
  en: { title: "Content and surfaces", open: "Open service dialog", dialog: "Connect a service", description: "Development fixture: no provider requests are sent.", close: "Close dialog", details: "Advanced details", hidden: "Endpoint details", raw: "Original", json: "JSON", unavailable: "Unavailable", hint: "About service keys", tooltip: "Keys stay on this device.", row: "Current service", rowHint: "Choose the service used for AI translation.", clear: "Clear synthetic records", confirm: "Clear records", cancel: "Cancel", error: "Synthetic failure. Records were kept; try again.", run: "Run synthetic check", running: "Checking synthetic configuration…", success: "Synthetic configuration checked.", idle: "No synthetic check has run.", warning: "This is a development warning.", empty: "No synthetic records.", long: "Additional service configuration details remain readable on narrow screens without hiding any actions." },
  zh_CN: { title: "内容与弹层", open: "打开服务对话框", dialog: "连接服务", description: "开发样本：不会发送服务商请求。", close: "关闭对话框", details: "高级详情", hidden: "端点详情", raw: "原文", json: "JSON", unavailable: "不可用", hint: "密钥说明", tooltip: "密钥只保存在本机。", row: "当前服务", rowHint: "选择 AI 翻译使用的服务。", clear: "清除合成记录", confirm: "清除记录", cancel: "取消", error: "模拟失败，记录已保留，可以重试。", run: "运行模拟检查", running: "正在检查合成配置…", success: "合成配置检查完成。", idle: "尚未运行模拟检查。", warning: "这是开发警告样本。", empty: "没有合成记录。", long: "较长的服务配置说明会在窄屏中自然换行，操作始终完整显示。" },
};
export const videoWords = {
  en: {
    title: 'Video components', first: 'Main subtitles', second: 'Second subtitles', off: 'Off', auto: 'Auto · Chinese', ai: 'AI translation → Chinese', native: 'Japanese',
    connect: 'Connect', needs: 'Needs a service', unavailable: 'Main subtitles are not text; translation is unavailable.',
    more: 'More', back: 'Back', settings: 'Open settings', swap: 'Swap lines', timing: 'Timing offset', decrease: 'Decrease timing offset', increase: 'Increase timing offset',
    target: 'Target language', source: 'Translate from', only: 'Translation only', language: 'Chinese', current: 'This video only',
    restore: 'Restore', missing: 'No Chinese subtitles for this video', connectHint: 'Connect an AI service to see Chinese translation.', notNow: 'Not now',
    missingTrack: 'No English subtitles for this video; using Chinese', useAI: 'Use AI translation', hide: 'Hide second subtitles', ok: 'OK',
    error: 'AI translation failed: service quota exceeded', retry: 'Retry', collapsed: 'Subtitle notice', select: 'Select',
    here: 'Bilingual subtitles here', myLanguage: 'My language: Chinese', change: 'Change', close: 'Close',
    next: 'Next', done: 'Done', skip: 'Skip', loading: 'Loading subtitles…', lower: "We still have three days. We can't give up.",
    coaches: ['AI subtitles are translated into this language', "Adds a line in my language when the first subtitle isn't in it, and can be turned off", 'When there are no subtitles in your language, AI can translate', 'Select second subtitle here', 'Pick this when there are no subtitles in your language'],
    long: 'Additional translated content continues across several lines while every action remains visible and available from the keyboard.',
  },
  zh_CN: {
    title: '视频组件', first: '第一字幕', second: '第二字幕', off: '关闭', auto: '自动 · 中文', ai: 'AI 翻译 → 中文', native: '日语',
    connect: '连接', needs: '需连接服务', unavailable: '第一字幕不是文字字幕，无法翻译。',
    more: '更多', back: '返回', settings: '打开设置', swap: '上下互换', timing: '时间轴偏移', decrease: '减少时间轴偏移', increase: '增加时间轴偏移',
    target: '目标语言', source: '翻译来源', only: '只显示译文', language: '中文', current: '仅本片',
    restore: '恢复提示', missing: '这部片没有中文字幕', connectHint: '连接 AI 服务就能看到中文翻译。', notNow: '不用了',
    missingTrack: '这部片没有 English 字幕，已改用中文', useAI: '改用 AI 翻译', hide: '不显示第二字幕', ok: '确定',
    error: 'AI 翻译失败：服务额度不足', retry: '重试', collapsed: '字幕提示', select: '选择',
    here: '双语字幕在这里', myLanguage: '我的语言：中文', change: '更改', close: '关闭',
    next: '下一步', done: '完成', skip: '跳过', loading: '正在加载字幕…', lower: '我们还有三天时间，不能放弃。',
    coaches: ['AI 字幕会翻译成这种语言', '第一字幕不是我的语言时，自动补上一行，也可以关闭', '没有中文字幕时，可以用 AI 翻译', '在这里换第二字幕', '没有中文字幕时选它'],
    long: '较长的本地化说明会自然换行，每个操作都保持完整可见，并可通过键盘到达。',
  },
};
