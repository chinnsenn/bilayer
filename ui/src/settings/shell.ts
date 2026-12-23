import { shouldShowGuidance, type GuidanceMark } from "../../../extension/src/onboardingPolicy";
import type { GuidanceState } from "../../../extension/src/settingsTypes";
import { coachProgress } from "../player-menu/guidance";
import { DEFAULT_GROUP, resolveGroupId, type GroupId } from "./groups";

/** 设置页引导只读真实持久状态；保存失败必须如实返回 false，由外壳显示错误。 */
export interface SettingsGuidePort {
  read(): Promise<GuidanceState | null>;
  mark(mark: GuidanceMark): Promise<boolean>;
}

export interface GuideStep {
  /** 稳定选择器：App 用它测量目标矩形 */
  target: string;
  /** 每步标题承接可访问名，正文是说明 */
  titleKey: string;
  titleFallback: string;
  messageKey: string;
  messageFallback: string;
}

/* 至多三步：我的语言、第二字幕默认、AI 设置入口；三步都在字幕页内，不切组（IA §5 第 4 条） */
export const SETTINGS_GUIDE_STEPS: readonly GuideStep[] = [
  {
    target: "[data-guide='my-language']",
    titleKey: "settingsGuideLanguageTitle", titleFallback: "选择我的语言",
    messageKey: "settingsGuideLanguage", messageFallback: "这是你能理解的语言，也是 AI 翻译的默认目标语言。",
  },
  {
    target: "[data-guide='second-subtitle']",
    titleKey: "settingsGuideSecondTitle", titleFallback: "设置第二字幕默认值",
    messageKey: "settingsGuideSecond", messageFallback: "自动模式只在有帮助时补充我的语言。",
  },
  {
    target: "[data-guide='ai-link']",
    titleKey: "settingsGuideAiTitle", titleFallback: "查看 AI 设置",
    messageKey: "settingsGuideAi", messageFallback: "在「AI 翻译」中可以配置服务和目标语言。",
  },
];

export type GuideError = "read" | "save";

export interface SettingsGuideSnapshot {
  /** 引导是否显示；只有真实读取确认 settingsSeen 为 false 才为 true */
  active: boolean;
  busy: boolean;
  step: number;
  total: number;
  error: GuideError | null;
}

export interface SettingsGuide {
  snapshot(): SettingsGuideSnapshot;
  open(): Promise<SettingsGuideSnapshot>;
  advance(): Promise<SettingsGuideSnapshot>;
  skip(): Promise<SettingsGuideSnapshot>;
  retry(): Promise<SettingsGuideSnapshot>;
  clearError(): SettingsGuideSnapshot;
}

export function initialGroup(search: string): GroupId {
  return resolveGroupId(new URLSearchParams(search).get("tab")) ?? DEFAULT_GROUP;
}

/** 写回 ?tab= 的地址；环境无 URL 解析能力时返回 null，由调用方忽略。 */
export function tabUrl(href: string, id: GroupId): string | null {
  try {
    const url = new URL(href);
    url.searchParams.set("tab", id);
    return url.toString();
  } catch {
    return null;
  }
}

export function createSettingsGuide(port: SettingsGuidePort): SettingsGuide {
  let snapshot: SettingsGuideSnapshot = {
    active: false, busy: false, step: 0, total: SETTINGS_GUIDE_STEPS.length, error: null,
  };
  const update = (patch: Partial<SettingsGuideSnapshot>): SettingsGuideSnapshot => {
    snapshot = { ...snapshot, ...patch };
    return snapshot;
  };

  /* 读失败只报错，不当成“已看过”，也不显示引导 */
  async function open(): Promise<SettingsGuideSnapshot> {
    update({ busy: true, error: null });
    let guidance: GuidanceState | null = null;
    try {
      guidance = await port.read();
    } catch {
      guidance = null;
    }
    if (!guidance) return update({ busy: false, active: false, step: 0, error: "read" });
    return update({ busy: false, active: shouldShowGuidance(guidance, "settingsSeen"), step: 0, error: null });
  }

  /* 只有真实保存成功才收起引导并宣称已记住；失败保留可重试的错误提示 */
  async function finish(): Promise<SettingsGuideSnapshot> {
    update({ busy: true, error: null });
    let saved = false;
    try {
      saved = await port.mark("settingsSeen");
    } catch {
      saved = false;
    }
    if (!saved) return update({ busy: false, active: true, error: "save" });
    return update({ busy: false, active: false, step: 0, error: null });
  }

  async function advance(): Promise<SettingsGuideSnapshot> {
    if (!snapshot.active || snapshot.busy) return snapshot;
    const progress = coachProgress(snapshot.step, SETTINGS_GUIDE_STEPS.length);
    if (progress.last) return finish();
    return update({ step: progress.index + 1 });
  }

  async function retry(): Promise<SettingsGuideSnapshot> {
    if (snapshot.error === "save") return finish();
    return open();
  }

  function clearError(): SettingsGuideSnapshot {
    return update({ error: null });
  }

  return { snapshot: () => snapshot, open, advance, skip: finish, retry, clearError };
}
