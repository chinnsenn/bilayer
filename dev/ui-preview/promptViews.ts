import { t } from "../../extension/src/i18n";
import { localeBcp47 } from "../../extension/src/localeRegistry";
import { previewTranslator } from "./locale";
import { languageLabelKey } from "@/settings/ai/languages";
import { canonicalizeMyLanguage } from "../../extension/src/settingsDefaults";
import type { PromptView } from "@/player-menu/promptView";

export type Scenario =
  | "none"
  | "twoRows"
  | "oneRow"
  | "translationOnly"
  | "swapped"
  | "hidden"
  | "loadingZero"
  | "loadingOne"
  | "loadingHidden"
  | "failedSilent"
  | "panel"
  | "noService"
  | "entry"
  | "entryHidden"
  | "aiDemand"
  | "aiHidden"
  | "billingCloud"
  | "billingLocal"
  | "consentError"
  | "nativeMissing"
  | "vanished"
  | "fallback"
  | "noTracks"
  | "restricted"
  | "timeout"
  | "transient"
  | "rate"
  | "invalidKey"
  | "quota"
  | "configuration"
  | "permission"
  | "generic"
  | "coach1"
  | "coach2"
  | "coach3";

export interface PromptConfig {
  host: "youtube" | "netflix" | "bilibili";
  size: "standard" | "narrow" | "short";
  frame: "dark" | "bright";
  language: string;
  scenario: Scenario;
  controls: boolean;
  /** 有我的语言原生轨：胶囊追加“改用原生字幕”。 */
  native: boolean;
  visible: boolean;
  translationOnly: boolean;
  firstOnTop: boolean;
  /** 动作一律失败：用于费用确认保存失败原位重试。 */
  failAction: boolean;
}

export const SIZES = {
  standard: { width: 1100, height: 650 },
  narrow: { width: 360, height: 520 },
  short: { width: 360, height: 270 }
} as const;

/** 语言名按界面语言显示；缺映射时回落到代码本身。 */
function languageName(code: string): string {
  const key = languageLabelKey(code);
  return key ? t(key) : code;
}

function myLanguageName(config: PromptConfig): string {
  return languageName(canonicalizeMyLanguage(localeBcp47(config.language)));
}

/** 后台用完整语言包译好再发给播放页的文案（通知类），以及只在夹具里出现的动作名。 */
const backgroundCopy = (key: string): string => previewTranslator.t(key);

export function parseConfig(params: URLSearchParams): PromptConfig {
  const raw = params.get("p");
  if (raw) return { ...base(params), ...(JSON.parse(raw) as Partial<PromptConfig>) };
  return base(params);
}

function base(params: URLSearchParams): PromptConfig {
  const host = params.get("site");
  const size = params.get("size");
  const scenario = params.get("state") ?? "twoRows";
  return {
    host: host === "youtube" || host === "bilibili" ? host : "netflix",
    size: size === "narrow" || size === "short" ? size : "standard",
    frame: params.get("frame") === "bright" ? "bright" : "dark",
    language: params.get("language") || "en",
    scenario: scenario as Scenario,
    controls: params.get("controls") !== "0",
    native: params.get("native") === "1",
    visible: params.get("visible") !== "0",
    translationOnly: params.get("translationOnly") === "1",
    firstOnTop: params.get("swapped") !== "1",
    failAction: params.get("fail") === "1"
  };
}

const FIRST_LINE = "The train will leave in a moment.";
const SECOND_LINE = "火车马上就要出发了。";

export interface SubtitleScene {
  primary: string[];
  secondary: string[];
  pending: { primary?: boolean; secondary?: boolean };
}

const FAILED_SCENARIOS: ReadonlySet<Scenario> = new Set<Scenario>([
  "transient", "rate", "invalidKey", "quota", "configuration", "permission", "vanished", "failedSilent"
]);
const NO_ROW_SCENARIOS: ReadonlySet<Scenario> = new Set<Scenario>(["noTracks", "restricted", "timeout"]);

/** 字幕与加载：可见性、只显示译文与上下互换都只改内容位置，不换样式角色。 */
export function subtitleScene(config: PromptConfig): SubtitleScene {
  if (config.scenario === "loadingHidden") return { primary: [], secondary: [], pending: {} };
  if (config.scenario === "failedSilent") return { primary: [FIRST_LINE], secondary: [], pending: {} };
  if (config.scenario === "loadingZero") {
    return { primary: [], secondary: [], pending: { secondary: true } };
  }
  if (config.scenario === "loadingOne") {
    return { primary: [FIRST_LINE], secondary: [], pending: { secondary: true } };
  }
  if (config.scenario === "hidden" || !config.visible) return { primary: [], secondary: [], pending: {} };
  // 失败 cue 的第二行留空，不回填原文或站点机翻；无轨与读取受限没有可画的行。
  if (FAILED_SCENARIOS.has(config.scenario)) return { primary: [FIRST_LINE], secondary: [], pending: {} };
  if (NO_ROW_SCENARIOS.has(config.scenario)) return { primary: [], secondary: [], pending: {} };
  if (config.scenario === "oneRow") return { primary: [FIRST_LINE], secondary: [], pending: {} };
  if (config.scenario === "translationOnly" || config.translationOnly)
    return { primary: [], secondary: [SECOND_LINE], pending: {} };
  const upper = config.firstOnTop ? FIRST_LINE : SECOND_LINE;
  const lower = config.firstOnTop ? SECOND_LINE : FIRST_LINE;
  return { primary: [upper], secondary: [lower], pending: {} };
}

const HINT: Record<PromptConfig["host"], string> = {
  youtube: "promptHintYouTube",
  netflix: "promptHintNetflix",
  bilibili: "promptHintBilibili"
};


function entryView(config: PromptConfig): PromptView {
  return {
    key: `entry:${config.host}`,
    title: t("promptEntry"),
    message: t(HINT[config.host]),
    chip: `${t("commonMyLanguage")}${t("commonValueSeparator")}${myLanguageName(config)}`,
    variant: "first-run",
    primary: { label: t("promptChange"), run: () => {} },
    close: () => {}
  };
}

function aiDemandView(config: PromptConfig): PromptView {
  return {
    key: `aiDemand:${config.host}`,
    title: t("promptAiDemand", { p1: myLanguageName(config) }),
    message: t("promptAiDemandHint", { p1: myLanguageName(config) }),
    primary: { label: t("promptConnect"), run: () => {} },
    dismiss: { label: t("promptNoThanks"), run: () => {} },
    close: () => {}
  };
}

function billingView(config: PromptConfig, local: boolean): PromptView {
  return {
    key: `aiCost:${config.host}`,
    title: t("playbackAiCostTitle"),
    message: t(local ? "aiCostLocal" : "aiCostProvider"),
    ...(local ? {} : { link: { href: "https://developers.openai.com/api/docs/pricing", label: t("aiCostPricing") } }),
    errorLabel: t("playbackAiCostNotSaved"),
    primary: { label: t("playbackAiCostAgree"), run: () => {} },
    close: () => {}
  };
}

function failurePill(reason: string, tone: "error" | "warning", withActions: boolean, native: boolean): PromptView {
  return {
    key: `translation:${reason}`,
    title: t(reason),
    variant: "pill",
    tone,
    ...(withActions ? {
      primary: { label: t("playbackOpenSettings"), shortLabel: t("playbackOpenSettingsShort"), run: () => {} },
      ...(native ? { secondary: { label: backgroundCopy("playbackUseNative"), shortLabel: backgroundCopy("playbackUseNativeShort"), run: () => {} } } : {})
    } : {}),
    close: () => {}
  };
}

/** 每个显示组件对应一条提示；null 表示这一屏只有字幕。 */
export function promptView(config: PromptConfig): PromptView | null {
  switch (config.scenario) {
    case "entry":
    case "entryHidden":
      return entryView(config);
    case "aiDemand":
    case "aiHidden":
      return aiDemandView(config);
    case "billingCloud":
    case "consentError":
      return billingView(config, false);
    case "billingLocal":
      return billingView(config, true);
    case "nativeMissing":
      return {
        key: "secondMissing:playback",
        title: t("playbackNativeMissingTitle", { p1: myLanguageName(config) }),
        message: t("playbackChooseSubtitleBody"),
        errorLabel: t("playbackSessionChangeFailed"),
        primary: { label: t("playbackChooseOtherSubtitle"), run: () => {} },
        secondary: { label: t("playbackTranslateToLanguage", { p1: myLanguageName(config) }), run: () => {} },
        close: () => {}
      };
    case "vanished":
      return {
        key: "status:vanished:playback",
        title: t("playbackSourceVanishedTitle"),
        message: t("playbackSourceVanishedBody"),
        errorLabel: t("playbackSessionChangeFailed"),
        primary: { label: t("playbackReselectSource"), run: () => {} },
        close: () => {}
      };
    case "fallback":
      return { key: "status:fallback:playback", title: t("playbackSourceFallback"), variant: "pill", tone: "neutral", close: () => {} };
    case "noTracks":
    case "generic":
      return { key: "status:tracks:playback", title: backgroundCopy("noticeNoSubtitles"), variant: "pill", tone: "neutral", close: () => {} };
    case "noService":
      return {
        key: "status:provider:playback",
        title: backgroundCopy("noticeProviderMissing"),
        variant: "pill",
        tone: "warning",
        primary: { label: t("playbackOpenSettings"), shortLabel: t("playbackOpenSettingsShort"), run: () => {} },
        close: () => {}
      };
    case "restricted":
      return { key: "status:unread:playback", title: t("bilibiliUnreadLoginRequired"), variant: "pill", tone: "error", close: () => {} };
    case "timeout":
      return { key: "status:unread:timeout", title: backgroundCopy("noticeSubtitleTracksUnread"), variant: "pill", tone: "error", close: () => {} };
    case "transient":
      return failurePill("playbackTranslationTemporarilyUnavailable", "warning", false, false);
    case "rate":
      return failurePill("playbackTranslationRateLimited", "warning", false, false);
    case "invalidKey":
      return failurePill("playbackTranslationAuth", "error", true, config.native);
    case "quota":
      return failurePill("playbackTranslationQuota", "error", true, config.native);
    case "configuration":
      return failurePill("playbackTranslationConfiguration", "error", true, config.native);
    case "permission":
      return failurePill("playbackTranslationPermission", "error", true, config.native);
    default:
      return null;
  }
}

export function showsControls(config: PromptConfig): boolean {
  return config.scenario === "entryHidden" || config.scenario === "aiHidden" ? false : config.controls;
}

export function isCoach(config: PromptConfig): boolean {
  return config.scenario === "coach1" || config.scenario === "coach2" || config.scenario === "coach3";
}

/** coach 的推进次数：面板引导三步，截图脚本按真实按钮点 N 次。 */
export function coachAdvance(config: PromptConfig): number {
  if (config.scenario === "coach2") return 1;
  if (config.scenario === "coach3") return 2;
  return 0;
}

/** 面板单独取证（Q051 的头部 Logo）：只挂面板，不显示 coach 或提示。 */
export function showsPanel(config: PromptConfig): boolean {
  return isCoach(config) || config.scenario === "panel";
}

/** 面板 coach 的三步文案与生产一致：本片调整 → AI 目标 / 来源 → 显示 / 时间。 */
export const COACH_MESSAGES = ["promptTourPanel", "promptTourAi", "promptTourOptions"] as const;
