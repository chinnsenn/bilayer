// [INPUT]: 依赖播放菜单状态、共享字幕标签与站点原生菜单接口。
// [OUTPUT]: 提供第二字幕列模型和操作转发。
// [POS]: 把第二字幕选择投影到站点菜单。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { translator } from "../i18n";
import { languageLabelKey } from "../../../ui/src/settings/ai/languages";
import { languageLabel, trackLabel } from "../../../ui/src/player-menu/model";
import type { TFunction } from "i18next";
import type { PlayerMenuAction, PlayerMenuState } from "../../../ui/src/contracts/playerMenu";
import type { Track } from "../runtimeTypes";
import type { ColumnItem, ColumnModel, NativeMenu, NativeMenuController, SiteAdapter } from "./siteAdapter";

// 纯函数：模式选择与具体 trackKey 映射为稳定条目，不派生额外来源栏。
function buildSecondaryColumnModel(state: PlayerMenuState, t: TFunction): ColumnModel {
  const choice = state.resolved.secondChoice;
  const target = state.session.targetLanguageOverride ?? state.settings.myLanguage;
  const tracks = state.tracks.filter((track) => track.format === "text");
  const items: ColumnItem[] = [
    { id: "off", label: t("playerColumnOff", { defaultValue: "Off" }), selected: choice.kind === "off", disabled: false, hint: "" },
    { id: "auto", label: `${t("playerColumnAuto", { defaultValue: "Auto" })} · ${languageLabel(t, target)}`, selected: choice.kind === "auto", disabled: false, hint: t("playerColumnAutoHint", { defaultValue: "Follow Bilayer’s source choice for this video’s second subtitle." }) },
    { id: "native", label: `${t("playerColumnNativeOnly", { defaultValue: "Native only" })} · ${languageLabel(t, target)}`, selected: choice.kind === "native", disabled: false, hint: "" },
  ];

  const firstKey = state.resolved.first.source.kind === "track" ? state.resolved.first.source.key : "";
  const sourceNotText = state.resolved.second.reason === "sourceNotText"
    || (state.resolved.aiSourceTrackKey === null
      && state.tracks.some((track) => track.key === firstKey && track.format === "image"));
  const configured = state.providerReadiness.configured;
  const targetLabel = languageLabel(t, target);
  const languageOf = (track: Track): string => {
    const key = languageLabelKey(track.language);
    return key ? String(t(key)) : String(track.label || track.language || track.key);
  };
  const languageLabels: string[] = [];
  const languageCounts = new Map<string, number>();
  for (const track of tracks) {
    const language = languageOf(track);
    languageLabels.push(language);
    languageCounts.set(language, (languageCounts.get(language) ?? 0) + 1);
  }
  items.push({
    id: "ai",
    label: t("playerColumnAi", { defaultValue: "AI translation → {{p1}}", p1: targetLabel }),
    selected: choice.kind === "ai",
    disabled: sourceNotText,
    hint: sourceNotText ? t("playerColumnAiNotText", { defaultValue: "The selected source subtitle has no text to translate." })
      : configured ? "" : t("playerColumnAiConnect", { defaultValue: "Connect a translation service to use AI." }),
  });
  if (!configured)
    items.push({ id: "connectProvider", label: t("commonConnect"), selected: false, disabled: sourceNotText, hint: t("playerColumnAiConnect") });

  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index]!;
    const language = languageLabels[index]!;
    const sameLanguage = languageCounts.get(language)! > 1;
    items.push({
      id: `track:${track.key}`,
      label: sameLanguage || track.origin === "site-translation" ? trackLabel(track, t, tracks) : language,
      selected: choice.kind === "track" && choice.trackKey === track.key,
      disabled: false,
      hint: track.origin === "site-translation" ? t("playerMenuPlatformTranslation") : "",
    });
  }
  if (choice.kind === "track" && !tracks.some((track) => track.key === choice.trackKey)) {
    items.push({
      id: `track:${choice.trackKey}`,
      label: t("playbackTrackMissingBody"),
      selected: true,
      disabled: true,
      hint: "",
    });
  }
  items.push({ id: "more", label: t("playerColumnMore", { defaultValue: "More…" }), selected: false, disabled: false, hint: "" });
  return {
    title: t("playerColumnTitle", { defaultValue: "Bilayer second subtitle" }),
    items,
  };
}


export interface SecondarySubtitleColumnOptions {
  adapter: SiteAdapter;
  getState: () => PlayerMenuState;
  onAction: (action: PlayerMenuAction) => boolean | Promise<boolean>;
  openQuickMenu: () => void;
  openAppearance?: () => void;
  onUnsupported: () => void;
}

export interface SecondarySubtitleColumn {
  /** 只读事实：原生菜单列是否真的注入成功；glyph 显隐只跟这个状态，不读 adapter.nativeMenu。 */
  readonly status: "mounted" | "unavailable";
  update(): void;
  dispose(): void;
}

function createSecondarySubtitleColumn({
  adapter,
  getState,
  onAction,
  openQuickMenu,
  openAppearance,
  onUnsupported
}: SecondarySubtitleColumnOptions): SecondarySubtitleColumn {
  const menu = adapter.nativeMenu;
  if (!menu) {
    return Object.freeze({ status: "unavailable" as const, update() {}, dispose() {} });
  }

  let disposed = false;
  const options: Parameters<NativeMenu["observe"]>[0] = {
    render: () => buildSecondaryColumnModel(getState(), translator.nativeCopyT()),
    // 原样转交：失败结果归 content 的动作处理（可见提示 / 状态回滚），这里不吞错
    onAction: (action) => { void onAction(action); },
    onUnsupported: () => { if (!disposed) onUnsupported(); },
    // nativeMenu 在转发 More / 外观回调前已关闭原生面板；下一 tick 再开紧凑菜单以避开外点判定
    onMore: () => { setTimeout(() => { if (!disposed) openQuickMenu(); }, 0); },


    ...(openAppearance ? { onOpenAppearance: () => { if (!disposed) openAppearance(); } } : {})
  };
  const controller: NativeMenuController = menu.observe(options);
  if (controller.status === "unavailable") onUnsupported();

  return Object.freeze({
    get status() { return disposed ? "unavailable" as const : controller.status; },
    update: () => { if (!disposed) controller.update(); },
    dispose: () => { if (disposed) return; disposed = true; controller.dispose(); }
  });
}

export { buildSecondaryColumnModel, createSecondarySubtitleColumn };
