/**
 * [INPUT]: 依赖默认设置、存储迁移与服务协议。
 * [OUTPUT]: 提供后台设置读取、安装初始化与翻译设置快照。
 * [POS]: 后台连接持久设置与翻译请求的入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { DEFAULT_SETTINGS, createDefaultSettings, resolveTranslationStyleGuide } from "../settingsDefaults";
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

export interface BackgroundSettings extends TmdbCredentialSettings {
  onInstalled(details: chrome.runtime.InstalledDetails): Promise<void>;
  pickProvider(providers: unknown, providerId: unknown): Provider | null;
  read(defaults: JsonObject | string[]): Promise<JsonObject>;
  /** 翻译块派发的设置快照：当前服务、实际发送的风格指令与术语表开关。 */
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
    const remove = typeof runtime.storage.local.remove === "function"
      ? (keys: string[]) => new Promise<void>((resolve, reject) => {
        runtime.storage.local.remove(keys, () => {
          if (runtime.runtime.lastError) reject(new Error("storage unavailable")); else resolve();
        });
      })
      : undefined;
    await migrateStorage({ storage: { get: read, set, ...(remove ? { remove } : {}) } });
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
  async function readTranslation(): Promise<{ provider: Provider | null; aiStyleGuide: string; aiGlossaryEnabled: boolean; stored: JsonObject }> {
    const stored = await read({ aiProviderId: DEFAULT_PROVIDER_ID, aiStyleGuide: DEFAULT_SETTINGS.aiStyleGuide,
      aiGlossaryEnabled: DEFAULT_SETTINGS.aiGlossaryEnabled, aiGlossaryPlotEnabled: DEFAULT_SETTINGS.aiGlossaryPlotEnabled,
      aiContextCount: DEFAULT_SETTINGS.aiContextCount, providers: [] });
    return {
      provider: pickProvider(stored.providers, stored.aiProviderId),
      aiStyleGuide: resolveTranslationStyleGuide(stored.aiStyleGuide),
      aiGlossaryEnabled: stored.aiGlossaryEnabled === true,
      stored,
    };
  }
  return { onInstalled, pickProvider, read, readTranslation, defaultProviderId: DEFAULT_PROVIDER_ID, ...createTmdbCredentialSettings(runtime) };
}
