// [INPUT]: 共享播放设置、轨道、站点几何与术语表元数据。
// [OUTPUT]: 提供播放器原生轨能力、菜单状态、动作与控制器合同。
// [POS]: UI 与 content 之间的无词条正文播放边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { PlaybackSession, SecondSubtitleChoice, SessionAiSource, SettingsTab, StoredSettings, TargetLanguage } from "../../../extension/src/settingsTypes";
import type { NativeSelectionSnapshot, Track } from "../../../extension/src/runtimeTypes";
import type { AdapterControls, AdapterGeometry } from "../../../extension/src/content/siteAdapter";
import type { ResolvedSubtitle, RowStatus } from "./view";
import type { GlossaryCandidate, GlossaryLinks, GlossaryResponse } from "../../../extension/src/glossary";

export interface SubtitleRect { left: number; top: number; right: number; bottom: number; width: number; height: number }
/** 只投影播放器需要的默认值；settings 与 session 分离，面板不持有整份持久设置。 */
export type PlayerMenuPublicSettings = Pick<StoredSettings,
  "enabled" | "myLanguage" | "aiTargetLanguage" | "aiSource" | "secondSubtitle" | "firstSubtitleOnTop" | "translationOnly" | "aiJapaneseRuby"
>;
export type PlayerMenuSession = Pick<PlaybackSession,
  "mediaId" | "contextKey" | "secondOverride" | "firstSubtitleOnTop" | "targetLanguageOverride" | "aiSourceOverride"
  | "translationOnly" | "subtitlesVisible" | "timingOffsetMs"
>;
export type PlayerMenuRowStatus = RowStatus;
export type PlayerMenuReadiness = "noVideo" | "reading" | "unread" | "noTracks" | "firstMissing" | "secondMissing"
  | "bodyFailed" | "providerMissing" | "sourceNotText" | "sourceUnavailable";
export interface PlayerMenuRowState { status: RowStatus; reason: ResolvedSubtitle["reason"] }
/** 已核验播放身份下的当前语言对；activeTitle 只来自后台绑定或用户保存。 */
export interface PlayerMenuGlossary {
  mediaId: string;
  contextKey: string;
  sourceLanguage: string;
  targetLanguage: string;
  title?: string;
  netflixId?: string;
  netflixKind?: "series" | "standalone";
  links?: GlossaryLinks;
  queried?: GlossaryResponse["queried"];
  failures?: GlossaryResponse["failures"];
  missingSourceNames?: boolean;
  activeTitle?: string;
  workId?: string;
  entryCount?: number;
  /** Redacted count of active entries usable in the current source language. */
  sourceEntryCount?: number;
  /** Unique terms observed in displayed cues, not historical seenAt or prefetch. */
  sessionHitCount?: number;
  sessionHitStatus?: "none" | "observed" | "unknown";
  candidateCount?: number;
  candidates?: GlossaryCandidate[];
  status?: "loading" | "bound" | "candidates" | "unbound" | "error";
  recognition?: "automatic" | "manual";
  errorCode?: GlossaryResponse["errorCode"];
  ai?: boolean;
}
export interface PlayerMenuState {
  /** 嵌入帧只提供本地原生双轨与显示操作。 */
  nativeOnly?: boolean;
  settings: PlayerMenuPublicSettings;
  session: PlayerMenuSession;
  tracks: readonly Track[];
  nativeSelection: NativeSelectionSnapshot;
  resolved: { first: ResolvedSubtitle; second: ResolvedSubtitle; secondChoice: SecondSubtitleChoice; aiSourceTrackKey: string | null; aiSourceFallsBackToFirst: boolean };
  subtitleAvailability: "unknown" | "unread" | "none" | "available";
  providerReadiness: { configured: boolean };
  siteId: string;
  nativeMenuStatus: "mounted" | "unavailable";
  readiness: PlayerMenuReadiness | null;
  glossary?: PlayerMenuGlossary;
}

/** 所有字幕切换只写 PlaybackSession；firstSubtitle 写宿主当前文本轨，不写 Bilayer 存储。
 * AI 未连接仍可选择并进入连接流程；仅非文本来源禁用。显示开关不清缓存、不暂停、不重新派发 AI。
 */
export type PlayerMenuAction =
  | { type: "firstSubtitle"; trackKey: string }
  | { type: "secondSubtitle"; value: SecondSubtitleChoice }
  | { type: "swap" }
  | { type: "targetLanguage"; language: TargetLanguage }
  | { type: "aiSource"; value: SessionAiSource }
  | { type: "translationOnly"; value: boolean }
  | { type: "visibility"; value: boolean }
  | { type: "timingOffset"; value: number }
  | { type: "restoreFirstSubtitle" }
  | { type: "reload" }
  | { type: "connectProvider" }
  | { type: "glossaryChanged"; mediaId: string; contextKey: string; sourceLanguage: string; targetLanguage: string; title: string }
  | { type: "openGlossary"; intent: "view" | "edit" | "add" | "select"; entityId?: string };

export interface PlayerMenuOptions {
  adapter: { geometry: AdapterGeometry; controls: AdapterControls };
  pageWindow?: Window;
  pageDocument?: Document;
  /** 仅自家 glyph；断开时返回 null，不能凭空创建归焦点目标。 */
  getButton(): HTMLElement | null;
  getAnchor(): Element | null;
  getState(): PlayerMenuState;
  onAction(action: PlayerMenuAction): boolean | Promise<boolean>;
  onOpenSettings(tab?: SettingsTab): unknown;
}
export interface PlayerMenuController {
  toggle(): void;
  /** 第二字幕入口复用已开面板，并在可见后一次性聚焦真实选择控件。 */
  open(focus?: "second"): boolean;
  /** 外部点击 restoreFocus=false；Escape / 显式返回归焦点，触发器断开时不移动焦点。 */
  close(options?: { restoreFocus?: boolean }): void;
  refresh(): void;
  update(): void;
  dispose(): void;
  readonly opened: boolean;
}
export type CreatePlayerQuickMenu = (options: PlayerMenuOptions) => PlayerMenuController;
