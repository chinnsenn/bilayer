// [INPUT]: 依赖 extension/src/settingsTypes 的 SecondSubtitleChoice、SessionAiSource 与 TargetLanguage。
// [OUTPUT]: 导出 PlayerMenuAction 联合类型。
// [POS]: ui/src/contracts 的播放器菜单动作叶子合同，打破 playerMenu.ts 与 siteAdapter.ts 的跨层循环依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { SecondSubtitleChoice, SessionAiSource, TargetLanguage } from "../../../extension/src/settingsTypes";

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
  | { type: "changeModel" }
  | { type: "retryProvider" }
  | { type: "glossaryChanged"; mediaId: string; contextKey: string; sourceLanguage: string; targetLanguage: string; title: string }
  | { type: "openGlossary"; intent: "view" | "edit" | "add" | "select"; entityId?: string };
