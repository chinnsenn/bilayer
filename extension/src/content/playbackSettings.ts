// [INPUT]: 宿主本地存储、共享默认设置和播放状态。
// [OUTPUT]: 提供设置归一、加载与可撤销订阅。
// [POS]: 播放页设置适配层。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  createDefaultSettings,
  createContentSettings,
  normalizeAiTargetLanguage,
  NUMBER_RANGES,
  TARGET_LANGUAGE_CODES,
} from "../settingsDefaults";
import { isGlossarySource } from "../glossary";
import type { ContentSettings } from "../settingsTypes";
import type { ContentRuntime } from "./ports";
import type { PlaybackState } from "./playbackState";
import type { StorageChange } from "./types";

export interface PlaybackSettingsDeps {
  state: PlaybackState;
  runtime: ContentRuntime;
  browserLanguage: string;
  /** 设置生效后重放 UI：覆盖层样式与菜单。 */
  applySettings(settings: ContentSettings): void;
}

export interface PlaybackSettings {
  /** 归一 storage 原始键值；变更订阅与初始读取共用。 */
  normalize(raw: Record<string, unknown>): ContentSettings;
  /** 读取持久设置并写入本片事实；完成时 initialized 已置位。 */
  load(): Promise<void>;
  /** 订阅 storage 变更；回调只带“服务配置是否变化”，其余重绘由调用方按原顺序完成。 */
  subscribe(onChanged: (providersChanged: boolean) => void): () => void;
}

export function createPlaybackSettings({
  state,
  runtime,
  browserLanguage,
  applySettings,
}: PlaybackSettingsDeps): PlaybackSettings {
  function normalize(raw: Record<string, unknown>): ContentSettings {
    const value = createContentSettings(raw, browserLanguage);
    const defaults = createDefaultSettings(browserLanguage);
    for (const key of ["primaryCenterY", "secondaryCenterY"] as const)
      if (!Number.isFinite(value[key]) || value[key] < 0 || value[key] > 100)
        value[key] = defaults[key];
    if (!TARGET_LANGUAGE_CODES.includes(value.myLanguage)) value.myLanguage = defaults.myLanguage;
    value.aiTargetLanguage = normalizeAiTargetLanguage(value.aiTargetLanguage);
    for (const [key, max] of [
      ["aiContextCount", NUMBER_RANGES.aiContextCount],
      ["aiCacheRetentionDays", 3650],
      ["aiCacheMaxMiB", 65536],
    ] as const)
      if (!Number.isInteger(value[key]) || value[key] < 0 || value[key] > max)
        value[key] = defaults[key];
    if (!["session", "local"].includes(value.aiCacheMode)) value.aiCacheMode = defaults.aiCacheMode;
    if (typeof value.aiStyleGuide !== "string") value.aiStyleGuide = "";
    if (!value.aiSource || !["first", "language"].includes(value.aiSource.kind))
      value.aiSource = defaults.aiSource;
    if (!value.sites || typeof value.sites !== "object") value.sites = defaults.sites;
    if (!value.guidance || typeof value.guidance !== "object") value.guidance = defaults.guidance;
    if (
      value.aiSource.kind === "language" &&
      (typeof value.aiSource.language !== "string" || !value.aiSource.language.trim())
    )
      value.aiSource = defaults.aiSource;
    value.aiSource =
      value.aiSource.kind === "language"
        ? { kind: "language", language: value.aiSource.language }
        : { kind: "first" };
    for (const key of [
      "enabled",
      "firstSubtitleOnTop",
      "translationOnly",
      "aiJapaneseRuby",
      "aiWaitForFirstSubtitle",
      "aiGlossaryEnabled",
      "aiGlossaryPlotEnabled",
    ] as const)
      if (typeof value[key] !== "boolean") value[key] = defaults[key];
    if (!Array.isArray(value.aiGlossarySources) || !value.aiGlossarySources.every(isGlossarySource))
      value.aiGlossarySources = defaults.aiGlossarySources;
    return value;
  }
  function load(): Promise<void> {
    return new Promise<void>((resolve) => {
      runtime.storage.local.get(Object.keys(createContentSettings({}, browserLanguage)), (items) => {
        if (state.disposal.disposed) {
          resolve();
          return;
        }
        state.settings = normalize(items);
        applySettings(state.settings);
        state.disposal.initialized = true;
        resolve();
      });
    });
  }
  function subscribe(onChanged: (providersChanged: boolean) => void) {
    const listener = (changes: Record<string, StorageChange>, area: string) => {
      if (state.disposal.disposed || area !== "local") return;
      const providersChanged = Object.hasOwn(changes, "providers") || Object.hasOwn(changes, "aiProviderId");
      const knownKeys = Object.keys(changes).filter((key) => key !== "providers" && Object.hasOwn(state.settings, key));
      if (!knownKeys.length && !providersChanged) return;
      state.settings = normalize({
        ...state.settings,
        ...Object.fromEntries(knownKeys.map((key) => [key, changes[key].newValue])),
      });
      applySettings(state.settings);
      onChanged(providersChanged);
    };
    runtime.storage.onChanged.addListener(listener);
    return () => runtime.storage.onChanged.removeListener?.(listener);
  }
  return { normalize, load, subscribe };
}
