/**
 * [INPUT]: 依赖活动站点、设置类型、默认范围与外观编辑范围。
 * [OUTPUT]: 提供非秘密设置导出、导入校验、站点合并及服务选择过滤。
 * [POS]: 设置页与后台之间的设置转移边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { listSites } from "./siteRegistry";
import { EDIT_RANGES, POSITION_EDIT_RANGE } from "./appearanceEdit";
import { GLOSSARY_SOURCES, isGlossarySource } from "./glossary";
import { isRegisteredLocale } from "./localeRegistry";
import { CACHE_RANGES, NUMBER_RANGES, TARGET_LANGUAGE_CODES, normalizeSitePreferences } from "./settingsDefaults";
import {
  STYLE_SUFFIXES,
  type ContentSettings,
  type GuidancePromptCount,
  type GuidanceState,
  type Role,
  type StoredSettings,
  type StyleSuffix,
} from "./settingsTypes";

export const SETTINGS_TRANSFER_FORMAT = "bilayer-settings" as const;
export const SETTINGS_TRANSFER_SCHEMA_VERSION = 1 as const;
export const MAX_SETTINGS_IMPORT_BYTES = 512 * 1024;

const ROLES: readonly Role[] = ["primary", "secondary"];
const STYLE_KEYS = ROLES.flatMap((role) =>
  STYLE_SUFFIXES.map((suffix) => `${role}${suffix}` as `${Role}${StyleSuffix}`),
);

const GENERAL_NON_SECRET_KEYS = [
  "enabled",
  "myLanguage",
  "aiTargetLanguage",
  "aiSource",
  "secondSubtitle",
  "firstSubtitleOnTop",
  "translationOnly",
  "aiJapaneseRuby",
  "sites",
  "advancedDiagnostics",
  "aiProviderId",
  "aiContextCount",
  "aiStyleGuide",
  "aiGlossaryEnabled",
  "aiGlossaryInferenceEnabled",
  "aiGlossaryPlotEnabled",
  "aiGlossarySources",
  "aiWaitForFirstSubtitle",
  "aiCacheMode",
  "aiCacheRetentionDays",
  "aiCacheMaxMiB",
  "uiLanguage",
  "onboardingCompleted",
  "guidance",
] as const;

export const NON_SECRET_SETTING_KEYS: readonly (keyof ContentSettings)[] = Object.freeze([
  ...GENERAL_NON_SECRET_KEYS,
  ...STYLE_KEYS,
]);

const NON_SECRET_KEY_SET: ReadonlySet<string> = new Set(NON_SECRET_SETTING_KEYS);
const ROOT_KEYS: ReadonlySet<string> = new Set(["format", "schemaVersion", "exportedAt", "settings"]);
const TARGET_LANGUAGE_SET: ReadonlySet<string> = new Set(TARGET_LANGUAGE_CODES);
const ALLOWED_SITE_KEYS: ReadonlySet<string> = new Set(listSites().map((site) => site.id));
const ALLOWED_FONT_FAMILIES: ReadonlySet<string> = new Set(["system", "sans", "serif", "rounded"]);
const ALLOWED_FONT_WEIGHTS: ReadonlySet<number> = new Set([500, 600, 700, 800]);
const ALLOWED_CACHE_MODES: ReadonlySet<string> = new Set(["session", "local"]);
const ALLOWED_SECOND_KINDS: ReadonlySet<string> = new Set(["auto", "native", "ai", "off"]);
const GUIDANCE_BOOL_KEYS = [
  "entrySeen",
  "settingsSeen",
  "panelSeen",
  "aiPromptDismissed",
  "aiCostAcknowledged",
] as const;
const GUIDANCE_KEYS: ReadonlySet<string> = new Set([...GUIDANCE_BOOL_KEYS, "aiPromptCount"]);

const BCP47_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const PROVIDER_ID_PATTERN = /^[\w-]{1,48}$/;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const STYLE_NUMBER_BOUNDS: Readonly<Record<string, { min: number; max: number }>> = {
  FontSize: { min: EDIT_RANGES.FontSize.min, max: EDIT_RANGES.FontSize.max },
  CenterY: { min: POSITION_EDIT_RANGE.min, max: POSITION_EDIT_RANGE.max },
  MaxWidth: { min: EDIT_RANGES.MaxWidth.min, max: EDIT_RANGES.MaxWidth.max },
  LineHeight: { min: 1, max: 1.6 },
  TextOpacity: { min: 40, max: 100 },
  StrokeWidth: { min: 0, max: 4 },
  BackgroundOpacity: { min: 0, max: 90 },
};

export interface SettingsExportPayload {
  format: typeof SETTINGS_TRANSFER_FORMAT;
  schemaVersion: typeof SETTINGS_TRANSFER_SCHEMA_VERSION;
  exportedAt: string;
  settings: ContentSettings;
}

export type SettingsImportErrorCode =
  | "invalid_json"
  | "invalid_structure"
  | "unsupported_version"
  | "contains_secrets"
  | "unknown_key"
  | "invalid_value";

export type SettingsImportResult =
  | { ok: true; settings: Partial<ContentSettings> }
  | { ok: false; errorCode: SettingsImportErrorCode; detail?: string };

export type SettingsImportCommitResult =
  | { ok: true; update: Partial<ContentSettings>; skippedProviderId: boolean }
  | { ok: false; errorCode: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isSafeIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function cloneNonSecretValue<K extends keyof ContentSettings>(key: K, value: ContentSettings[K]): ContentSettings[K] {
  if (Array.isArray(value)) return value.slice() as ContentSettings[K];
  if (key === "aiSource" || key === "secondSubtitle" || key === "sites" || key === "guidance") {
    return { ...(value as Record<string, unknown>) } as ContentSettings[K];
  }
  return value;
}

/** 仅按显式白名单投影非秘密设置项；绝不访问或输出 providers、API key 或自定义头。 */
export function exportNonSecretSettings(settings: StoredSettings, now: Date = new Date()): SettingsExportPayload {
  const projected = {} as Record<string, unknown>;
  for (const key of NON_SECRET_SETTING_KEYS) {
    projected[key] = cloneNonSecretValue(key, settings[key]);
  }
  return {
    format: SETTINGS_TRANSFER_FORMAT,
    schemaVersion: SETTINGS_TRANSFER_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    settings: projected as ContentSettings,
  };
}

export function serializeNonSecretSettings(settings: StoredSettings, now: Date = new Date()): string {
  return `${JSON.stringify(exportNonSecretSettings(settings, now), null, 2)}\n`;
}

export function settingsExportFilename(now: Date = new Date()): string {
  return `bilayer-settings-${now.toISOString().replace(/[:T]/g, "-").slice(0, 19)}.json`;
}

function validateAiSource(value: unknown): ContentSettings["aiSource"] | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (value.kind === "first" && keys.length === 1) return { kind: "first" };
  if (
    value.kind === "language"
    && keys.length === 2
    && typeof value.language === "string"
    && BCP47_PATTERN.test(value.language)
  ) {
    return { kind: "language", language: value.language };
  }
  return null;
}

function validateSecondSubtitle(value: unknown): ContentSettings["secondSubtitle"] | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || typeof value.kind !== "string" || !ALLOWED_SECOND_KINDS.has(value.kind)) return null;
  return { kind: value.kind as ContentSettings["secondSubtitle"]["kind"] };
}

function validateSites(value: unknown): Record<string, boolean> | null {
  if (!isPlainObject(value)) return null;
  const entries = Object.entries(value);
  if (entries.length === 0) return null;
  const out: Record<string, boolean> = {};
  for (const [site, enabled] of entries) {
    if (!ALLOWED_SITE_KEYS.has(site) || typeof enabled !== "boolean") return null;
    out[site] = enabled;
  }
  return out;
}

function validateGuidance(value: unknown): GuidanceState | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== GUIDANCE_KEYS.size || keys.some((key) => !GUIDANCE_KEYS.has(key))) return null;
  for (const boolKey of GUIDANCE_BOOL_KEYS) {
    if (typeof value[boolKey] !== "boolean") return null;
  }
  if (!isSafeIntInRange(value.aiPromptCount, 0, 3)) return null;
  return {
    entrySeen: value.entrySeen as boolean,
    settingsSeen: value.settingsSeen as boolean,
    panelSeen: value.panelSeen as boolean,
    aiPromptCount: value.aiPromptCount as GuidancePromptCount,
    aiPromptDismissed: value.aiPromptDismissed as boolean,
    aiCostAcknowledged: value.aiCostAcknowledged as boolean,
  };
}

function validateStyleValue(suffix: string, value: unknown): string | number | null {
  if (suffix === "FontFamily") {
    return typeof value === "string" && ALLOWED_FONT_FAMILIES.has(value) ? value : null;
  }
  if (suffix === "FontWeight") {
    return typeof value === "number" && ALLOWED_FONT_WEIGHTS.has(value) ? value : null;
  }
  if (suffix === "TextColor" || suffix === "StrokeColor" || suffix === "BackgroundColor") {
    return typeof value === "string" && HEX_COLOR_PATTERN.test(value) ? value : null;
  }
  const bounds = STYLE_NUMBER_BOUNDS[suffix];
  if (!bounds) return null;
  return isFiniteInRange(value, bounds.min, bounds.max) ? value : null;
}

/** null 是唯一拒绝标记；false、0 与空字符串仍是合法设置值。 */
function validateField(key: keyof ContentSettings, value: unknown): unknown {
  switch (key) {
    case "aiGlossarySources":
      return Array.isArray(value) && value.length <= GLOSSARY_SOURCES.length && value.every(isGlossarySource)
        && new Set(value).size === value.length ? value.slice() : null;
    case "enabled":
    case "firstSubtitleOnTop":
    case "translationOnly":
    case "aiJapaneseRuby":
    case "advancedDiagnostics":
    case "aiGlossaryEnabled":
    case "aiGlossaryInferenceEnabled":
    case "aiGlossaryPlotEnabled":
    case "aiWaitForFirstSubtitle":
    case "onboardingCompleted":
      return typeof value === "boolean" ? value : null;
    case "myLanguage":
      return typeof value === "string" && TARGET_LANGUAGE_SET.has(value) ? value : null;
    case "aiTargetLanguage":
      return typeof value === "string" && (value === "inherit" || BCP47_PATTERN.test(value)) ? value : null;
    case "aiSource":
      return validateAiSource(value);
    case "secondSubtitle":
      return validateSecondSubtitle(value);
    case "sites":
      return validateSites(value);
    case "aiProviderId":
      return typeof value === "string" && (value === "" || PROVIDER_ID_PATTERN.test(value)) ? value : null;
    case "aiContextCount":
      return isSafeIntInRange(value, 0, NUMBER_RANGES.aiContextCount) ? value : null;
    case "aiStyleGuide":
      return typeof value === "string" && utf8ByteLength(value) <= NUMBER_RANGES.aiStyleGuideBytes ? value : null;
    case "aiCacheMode":
      return typeof value === "string" && ALLOWED_CACHE_MODES.has(value) ? value : null;
    case "aiCacheRetentionDays":
      return isSafeIntInRange(value, 0, CACHE_RANGES.aiCacheRetentionDays) ? value : null;
    case "aiCacheMaxMiB":
      return isSafeIntInRange(value, 0, CACHE_RANGES.aiCacheMaxMiB) ? value : null;
    case "uiLanguage": {
      if (typeof value !== "string") return null;
      const trimmed = value.trim();
      return trimmed === "auto" || isRegisteredLocale(trimmed) ? trimmed : "auto";
    }
    case "guidance":
      return validateGuidance(value);
    default: {
      const suffix = key.startsWith("primary")
        ? key.slice("primary".length)
        : key.startsWith("secondary")
          ? key.slice("secondary".length)
          : "";
      return validateStyleValue(suffix, value);
    }
  }
}

/** 严格校验导入 JSON：任一版本/结构/秘密键/未知键/值范围不合规即整包拒绝，绝不产生部分更新。 */
export function parseAndValidateSettingsImport(rawText: string): SettingsImportResult {
  if (typeof rawText !== "string" || !rawText.trim() || utf8ByteLength(rawText) > MAX_SETTINGS_IMPORT_BYTES) {
    return { ok: false, errorCode: "invalid_json" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, errorCode: "invalid_json" };
  }
  if (!isPlainObject(parsed)) return { ok: false, errorCode: "invalid_structure" };
  if (Object.hasOwn(parsed, "providers")) return { ok: false, errorCode: "contains_secrets", detail: "providers" };
  for (const key of Object.keys(parsed)) {
    if (!ROOT_KEYS.has(key)) return { ok: false, errorCode: "unknown_key", detail: key };
  }
  if (parsed.format !== SETTINGS_TRANSFER_FORMAT) return { ok: false, errorCode: "invalid_structure", detail: "format" };
  if (parsed.schemaVersion !== SETTINGS_TRANSFER_SCHEMA_VERSION) {
    return { ok: false, errorCode: "unsupported_version", detail: String(parsed.schemaVersion ?? "") };
  }
  if (parsed.exportedAt !== undefined && typeof parsed.exportedAt !== "string") {
    return { ok: false, errorCode: "invalid_structure", detail: "exportedAt" };
  }
  return validateSettingsImportPatch(parsed.settings);
}

/** 文件与后台消息共用同一字段白名单。 */
export function validateSettingsImportPatch(settings: unknown): SettingsImportResult {
  if (!isPlainObject(settings)) return { ok: false, errorCode: "invalid_structure", detail: "settings" };
  const entries = Object.entries(settings);
  if (entries.length === 0) return { ok: false, errorCode: "invalid_structure", detail: "settings" };

  const validated: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (key === "providers") return { ok: false, errorCode: "contains_secrets", detail: "providers" };
    if (!NON_SECRET_KEY_SET.has(key)) return { ok: false, errorCode: "unknown_key", detail: key };
    const checked = validateField(key as keyof ContentSettings, value);
    if (checked === null) return { ok: false, errorCode: "invalid_value", detail: key };
    validated[key] = checked;
  }
  return { ok: true, settings: validated as Partial<ContentSettings> };
}

/** 仅覆盖备份中列出的站点。空选择与缺失服务均保留本机当前选择。 */
export function prepareImportedSettingsUpdate(
  imported: Partial<ContentSettings>,
  existingProviders: unknown,
  existingSites?: unknown,
): { update: Partial<ContentSettings>; skippedProviderId: boolean } {
  const update = { ...imported };
  if (imported.sites) update.sites = { ...normalizeSitePreferences(existingSites), ...imported.sites };
  const { aiProviderId } = imported;
  if (aiProviderId === undefined || (aiProviderId && Array.isArray(existingProviders)
    && existingProviders.some((provider: unknown) => isPlainObject(provider) && provider.id === aiProviderId))) {
    return { update, skippedProviderId: false };
  }
  delete update.aiProviderId;
  return { update, skippedProviderId: aiProviderId !== "" };
}
