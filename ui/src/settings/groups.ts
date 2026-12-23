
export const GROUP_IDS = ["subtitles", "appearance", "ai", "data", "about"] as const;
export type GroupId = (typeof GROUP_IDS)[number];
export const DEFAULT_GROUP: GroupId = "subtitles";

export interface GroupMeta {
  id: GroupId;
  titleKey: string;
  titleFallback: string;
}

const SUBTITLES_GROUP: GroupMeta = { id: "subtitles", titleKey: "groupSubtitlesTitle", titleFallback: "字幕" };
const APPEARANCE_GROUP: GroupMeta = { id: "appearance", titleKey: "groupAppearanceTitle", titleFallback: "外观" };
export const AI_GROUP: GroupMeta = { id: "ai", titleKey: "groupAiTitle", titleFallback: "AI 翻译" };
const DATA_GROUP: GroupMeta = { id: "data", titleKey: "groupDataTitle", titleFallback: "数据与诊断" };
const ABOUT_GROUP: GroupMeta = { id: "about", titleKey: "groupAboutNavTitle", titleFallback: "关于" };

/* 顺序与信息架构一致：字幕、外观、AI 翻译、数据与诊断、关于 */
export const GROUPS: readonly GroupMeta[] = [SUBTITLES_GROUP, APPEARANCE_GROUP, AI_GROUP, DATA_GROUP, ABOUT_GROUP];

/* 按 ID 取组元数据；键与 GroupId 一一对应，调用方不需要枚举查找 */
export const GROUP_META: Record<GroupId, GroupMeta> = {
  subtitles: SUBTITLES_GROUP, appearance: APPEARANCE_GROUP, ai: AI_GROUP, data: DATA_GROUP, about: ABOUT_GROUP,
};

/** 把 ?tab= 或设置页消息解析为当前公共合同中的分组 ID；旧组名不再解析。 */
export function resolveGroupId(raw: unknown): GroupId | null {
  if (typeof raw !== "string") return null;
  if ((GROUP_IDS as readonly string[]).includes(raw)) return raw as GroupId;
  return null;
}
