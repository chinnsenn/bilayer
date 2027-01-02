// [INPUT]: 依赖术语来源、界面语言与原生选轨快照。
// [OUTPUT]: 提供持久设置、播放页偏好与字幕会话类型。
// [POS]: 扩展界面、播放页和后台共享的设置合同。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossarySource } from "./glossary";
import type { UiLanguage } from "./localeRegistry";
import type { NativeSelectionSnapshot } from "./selectionTypes";

export type Role = "primary" | "secondary";
export type TargetLanguage = "zh-Hans" | "zh-Hant" | "ja" | "ko" | "en" | "es" | "fr" | "de" | "it" | "pt-BR" | "ru" | "ar" | "hi";
export type AiTargetLanguage = "inherit" | string;
export type SettingsTab = "subtitles" | "appearance" | "ai" | "data" | "about";
export type AiSource = { kind: "first" } | { kind: "language"; language: string };
/** 所有模式使用本片目标语言覆盖或 My language；全局默认不保存原生轨身份。 */
export type SecondSubtitle = { kind: "auto" } | { kind: "native" } | { kind: "ai" } | { kind: "off" };
/** 精确原生轨只对本片生效，可显式选择其他语言，身份使用规范 trackKey。 */
export type SecondSubtitleChoice = SecondSubtitle | { kind: "track"; trackKey: string };
export type SessionAiSource = AiSource | { kind: "track"; trackKey: string };

/** 全部头值均是秘密；只能留在服务私有草稿与后台请求快照。 */
export interface ProviderHeader { name: string; value: string }
/** null 表示显式留空，不发送；缺字段的边界默认由 providerHeaders 处理。 */
export interface ModelParameters { temperature: number | null; top_p: number | null; max_tokens: number | null }
export type NormalizedModelParameters = Partial<{ temperature: number; top_p: number; max_tokens: number }>;
export type ApiKind = "chat_completions" | "responses";
export type StreamMode = "auto" | "always" | "never";
/** 从备份导入后仍需用户补填的秘密槽位标记；仅记录原服务确实配置过相应秘密。 */
export interface ProviderPendingSecrets { credential?: true; headers?: true }
export interface ProviderConfiguration {
  name: string;
  templateId?: string;
  endpoint: string;
  apiKind: ApiKind;
  streamMode: StreamMode;
  credential: string;
  model: string;
  headers: ProviderHeader[];
  modelParameters: ModelParameters;
  pendingSecrets?: ProviderPendingSecrets;
}
export interface Provider extends ProviderConfiguration { id: string }
/** draft 只接受设置 / 欢迎页；发送方授权归后台边界。 */
export type ProviderRequestTarget = { kind: "saved"; providerId: string } | { kind: "draft"; provider: ProviderConfiguration };

/** 只有设置 / 欢迎页可发；后台按操作读取最新列表，页面不提交整数组。 */
export type ProviderMutation =
  | { kind: "add"; provider: Provider }
  | { kind: "patch"; id: string; patch: Partial<Omit<ProviderConfiguration, "pendingSecrets">> & { pendingSecrets?: ProviderPendingSecrets | null } }
  | { kind: "remove"; id: string }
  | { kind: "select"; id: string };
export type ProviderMutationResult =
  | { ok: true; providers: Provider[]; aiProviderId: string }
  | { ok: false; errorCode: string };

export type TmdbCredentialOperation =
  | { action: "status" | "remove" | "enable" | "disable" | "retry" }
  | { action: "save"; key: string };
export type TmdbCredentialCheck = { outcome: "valid" | "invalid_key" | "network" | "rate_limit"; at: number };
export type TmdbCredentialResult =
  | { ok: true; configured: boolean; enabled: boolean; authorized: boolean; lastCheck?: TmdbCredentialCheck }
  | { ok: false; errorCode: "configuration" | "permission" | "invalid_key" | "missing_key" | "storage_unavailable" | "disabled" | "rate_limit" };

export type GuidancePromptCount = 0 | 1 | 2 | 3;
export interface GuidanceState {
  entrySeen: boolean;
  settingsSeen: boolean;
  panelSeen: boolean;
  aiPromptCount: GuidancePromptCount;
  aiPromptDismissed: boolean;
  aiCostAcknowledged: boolean;
  localCachePromptPending: boolean;
}

/** primary / secondary 始终指屏幕上 / 下位置，与逻辑第一 / 第二字幕无关。 */
export const STYLE_SUFFIXES = [
  "FontSize", "CenterY", "FontFamily", "FontWeight", "TextColor", "TextOpacity",
  "StrokeWidth", "StrokeColor", "BackgroundColor", "BackgroundOpacity", "LineHeight", "MaxWidth",
] as const;
export type StyleSuffix = (typeof STYLE_SUFFIXES)[number];
type RoleStyle<R extends Role> = {
  [S in StyleSuffix as `${R}${S}`]: S extends "FontFamily" | "TextColor" | "StrokeColor" | "BackgroundColor" ? string : number;
};

/** 各站共享默认值。sites 表示启用意愿，宿主提供实际权限。 */
export type StoredSettings = RoleStyle<"primary"> & RoleStyle<"secondary"> & {
  enabled: boolean;
  myLanguage: TargetLanguage;
  aiTargetLanguage: AiTargetLanguage;
  aiSource: AiSource;
  secondSubtitle: SecondSubtitle;
  firstSubtitleOnTop: boolean;
  translationOnly: boolean;
  aiJapaneseRuby: boolean;
  sites: Record<string, boolean>;
  advancedDiagnostics: boolean;
  aiProviderId: string;
  providers: Provider[];
  aiContextCount: number;
  aiStyleGuide: string;
  aiGlossaryEnabled: boolean;
  aiGlossaryInferenceEnabled: boolean;
  aiGlossaryPlotEnabled: boolean;
  aiGlossarySources: GlossarySource[];
  aiWaitForFirstSubtitle: boolean;
  aiCacheMode: "session" | "local";
  /** 0 不限；上限由 CACHE_RANGES 定义。 */
  aiCacheMaxMiB: number;
  uiLanguage: UiLanguage;
  onboardingCompleted: boolean;
  guidance: GuidanceState;
};
/** content 只消费播放设置；服务配置与全部秘密留在后台/自有设置页。 */
export type ContentSettings = Omit<StoredSettings, "providers">;

export type PlaybackPrompt = "secondMissing" | "aiDemand" | "entry";
/** 每片副本；同媒体重建保留覆盖与去重，换媒体或离开播放页销毁。 */
export interface PlaybackSession {
  mediaId: string;
  contextKey: string;
  nativeSelection: NativeSelectionSnapshot;
  /** null 继承最新共用默认；所有本片菜单和缺失卡选择均只写此覆盖。 */
  secondOverride: SecondSubtitleChoice | null;
  firstSubtitleOnTop: boolean;
  targetLanguageOverride: TargetLanguage | null;
  aiSourceOverride: SessionAiSource | null;
  translationOnly: boolean;
  subtitlesVisible: boolean;
  timingOffsetMs: number;
  previousFirstKey: string | null;
  startup: "pending" | "handled";
  pendingNativeOff: { observedAt: number } | null;
  promptsShown: Record<PlaybackPrompt, boolean>;
}
