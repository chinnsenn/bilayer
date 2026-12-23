import { DEFAULT_SETTINGS, DEFAULT_TRANSLATION_PROMPT, DEFAULT_TRANSLATION_PROMPT_EN, createDefaultSettings } from "../settingsDefaults";
import type { ApiKind, StreamMode } from "../settingsTypes";
import { normalizeProviderProtocol } from "../providerHeaders";
import { isRecord, type JsonObject } from "./types";
import { migrateStorage } from "./storage_schema";
import { createTmdbCredentialSettings, type TmdbCredentialSettings } from "./tmdb_credential_settings";
export interface Provider extends JsonObject {
  id: string;
  apiKind?: ApiKind;
  streamMode?: StreamMode;
  endpoint?: unknown;
  model?: unknown;
  credential?: unknown;
}
/** 非负整数设置项：类型不符或越界一律回落到默认值 */
export function boundedInteger(value: unknown, max: number, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;
}

function isProvider(value: unknown): value is JsonObject & { id: string; apiKind?: unknown; streamMode?: unknown } {
  return isRecord(value) && typeof value.id === "string";
}

/** 归一自定义风格指南：等于任一内置默认值时视为未自定义，返回空串。 */
export function customStyleGuide(value: unknown): string {
  const style = typeof value === "string" ? value.trim() : "";
  return style === DEFAULT_TRANSLATION_PROMPT || style === DEFAULT_TRANSLATION_PROMPT_EN ? "" : style;
}
export interface BackgroundSettings extends TmdbCredentialSettings {
  onInstalled(details: chrome.runtime.InstalledDetails): Promise<void>;
  pickProvider(providers: unknown, providerId: unknown): Provider | null;
  read(defaults: JsonObject | string[]): Promise<JsonObject>;
  /** 翻译块派发的设置快照：当前 provider、自定义风格指南与术语表开关。 */
  readTranslation(): Promise<{ provider: Provider | null; aiStyleGuide: string; aiGlossaryEnabled: boolean; stored: JsonObject }>;
  defaultProviderId: string;
}
export function createBackgroundSettings({ runtime }: { runtime: typeof chrome }): BackgroundSettings {
  const DEFAULT_PROVIDER_ID = DEFAULT_SETTINGS.aiProviderId;
  const PROVIDER_PATTERN = /^[\w-]{1,48}$/;
  const ONBOARDING_PAGE = "onboarding.html";


  async function onInstalled(details: chrome.runtime.InstalledDetails): Promise<void> {
    const set = (values: JsonObject) => new Promise<void>((resolve, reject) => {
      runtime.storage.local.set(values, () => {
        if (runtime.runtime.lastError) reject(new Error("storage unavailable")); else resolve();
      });
    });
    await migrateStorage({ storage: { get: read, set } });
    const defaults = createDefaultSettings(runtime.i18n.getUILanguage());
    const stored = await read(Object.keys(defaults));
    // 只补真正缺失的默认键，避免把用户在初始化期间保存的值退回旧快照。
    const missing = Object.entries(defaults).filter(([key]) => stored[key] === undefined);
    if (missing.length) await set(Object.fromEntries(missing));
    if (details.reason === "install" && stored.onboardingCompleted !== true) {
      runtime.tabs?.create?.({ url: runtime.runtime.getURL(ONBOARDING_PAGE) });
    }
  }


  function pickProvider(providers: unknown, providerId: unknown): Provider | null {
    if (!Array.isArray(providers)) return null;
    const provider = providers.find((item: unknown) => isProvider(item) &&
      PROVIDER_PATTERN.test(item.id) && item.id === providerId);
    return isProvider(provider) ? { ...provider, ...normalizeProviderProtocol(provider) } : null;
  }

  function read(defaults: JsonObject | string[]): Promise<JsonObject> {
    return new Promise((resolve, reject) => runtime.storage.local.get(defaults, (value: JsonObject) => {
      if (runtime.runtime.lastError) reject(new Error("storage unavailable")); else resolve(value);
    }));
  }
  // 翻译块的设置快照：风格指南等于任一内置默认值时归一为空串，避免把默认提示词再叠加一次。
  async function readTranslation(): Promise<{ provider: Provider | null; aiStyleGuide: string; aiGlossaryEnabled: boolean; stored: JsonObject }> {
    const stored = await read({ aiProviderId: DEFAULT_PROVIDER_ID, aiStyleGuide: DEFAULT_TRANSLATION_PROMPT,
      aiGlossaryEnabled: DEFAULT_SETTINGS.aiGlossaryEnabled, aiGlossaryPlotEnabled: DEFAULT_SETTINGS.aiGlossaryPlotEnabled,
      aiContextCount: DEFAULT_SETTINGS.aiContextCount, providers: [] });
    return {
      provider: pickProvider(stored.providers, stored.aiProviderId),
      aiStyleGuide: customStyleGuide(stored.aiStyleGuide),
      aiGlossaryEnabled: stored.aiGlossaryEnabled === true,
      stored,
    };
  }
  return { onInstalled, pickProvider, read, readTranslation, defaultProviderId: DEFAULT_PROVIDER_ID, ...createTmdbCredentialSettings(runtime) };
}
