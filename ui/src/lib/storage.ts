// [INPUT]: 扩展存储 API、共享设置合同与站点偏好归一函数。
// [OUTPUT]: 提供设置读取、普通字段写入和外部更新订阅。
// [POS]: UI 设置存储边界。初始读取与增量同步共用字段归一逻辑。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  CACHE_DEFAULTS, DEFAULT_SETTINGS, normalizeAiTargetLanguage, normalizeSecondSubtitle, normalizeSitePreferences, withDefaults,
} from "../../../extension/src/settingsDefaults";
import type { StoredSettings, Provider } from "../../../extension/src/settingsTypes";
import { callExtension } from "./runtime";
export type { Provider } from "../../../extension/src/settingsTypes";

/** 设置、缓存与位置均由共享持久合同定义，不追加旧字段。 */
export type SettingsState = StoredSettings;
export type SettingsPatch = Partial<Omit<SettingsState, "providers" | "aiProviderId">> & {
  providers?: never;
  aiProviderId?: never;
};

export type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;

/** 读取指定键的原始持久值，供欢迎页区分首次设置与已有设置。 */
export async function readStoredSettings(keys: string[]): Promise<Record<string, unknown>> {
  const stored = await callExtension<Record<string, unknown> | undefined>(
    rt => rt.storage.local.get(keys),
    (rt, done) => rt.storage.local.get(keys, done),
  );
  return stored ?? {};
}

/* ---- 对外 ---- */

/** 读取 DEFAULT_SETTINGS 键 + 缓存键 + providers，并只补齐 undefined 字段 */
export async function loadSettings(): Promise<SettingsState & { providers: Provider[] }> {
  const keys = [...new Set([...Object.keys(DEFAULT_SETTINGS), ...Object.keys(CACHE_DEFAULTS), "providers"])];
  const stored = await readStoredSettings(keys);
  const filled = withDefaults(stored);
  const providers = Array.isArray(stored.providers) ? (stored.providers as Provider[]) : [];
  return { ...filled, providers } as unknown as SettingsState & { providers: Provider[] };
}

export function hasProviderSettings(update: object): boolean {
  return Object.hasOwn(update, "providers") || Object.hasOwn(update, "aiProviderId");
}

/** 写入失败（含 lastError）时 reject，供 commitUpdate 回滚 */
export async function writeSettings(update: SettingsPatch): Promise<void> {
  if (hasProviderSettings(update)) throw new Error("configuration");
  const settings = { ...update };
  if (hasProviderSettings(settings)) throw new Error("configuration");
  if (Object.hasOwn(settings, "secondSubtitle")) settings.secondSubtitle = normalizeSecondSubtitle(settings.secondSubtitle);
  if (Object.hasOwn(settings, "aiTargetLanguage")) settings.aiTargetLanguage = normalizeAiTargetLanguage(settings.aiTargetLanguage);
  if (Object.keys(settings).length === 0) return;
  return callExtension<void>(
    rt => rt.storage.local.set(settings),
    (rt, done) => rt.storage.local.set(settings, done),
  );
}


/** 订阅 storage.local 变化；返回取消订阅函数。areaName 存在且不是 local 时忽略 */
export function onSettingsChanged(handler: (changes: StorageChanges) => void): () => void {
  const onChanged = (globalThis.browser ?? globalThis.chrome)?.storage?.onChanged;
  if (!onChanged?.addListener) return () => {};
  const listener = (changes: StorageChanges | undefined, areaName?: string) => {
    if (!changes || (areaName && areaName !== "local")) return;
    handler(changes);
  };
  onChanged.addListener(listener);
  return () => onChanged.removeListener?.(listener);
}

/** 把 onChanged 的变化转为设置补丁：被删除的键回落到默认值，不属于 DEFAULT_SETTINGS 的键丢弃 */
export function valuesFromChanges(changes: StorageChanges): Partial<SettingsState> {
  const known: Readonly<Record<string, unknown>> = DEFAULT_SETTINGS;
  const patch: Record<string, unknown> = {};
  for (const [key, change] of Object.entries(changes)) {
    if (!Object.hasOwn(known, key)) continue;
    const value = change.newValue === undefined ? known[key] : change.newValue;
    switch (key) {
      case "secondSubtitle": patch[key] = normalizeSecondSubtitle(value); break;
      case "aiTargetLanguage": patch[key] = normalizeAiTargetLanguage(value); break;
      case "sites": patch[key] = normalizeSitePreferences(value); break;
      default: patch[key] = value;
    }
  }
  return patch as Partial<SettingsState>;
}
