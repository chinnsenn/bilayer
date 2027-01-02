/**
 * [INPUT]: 依赖站点注册表、设置类型、默认值范围、服务语义身份、协议与参数校验。
 * [OUTPUT]: 提供 schemaVersion 2 设置导出（含脱敏 AI 服务）、向下兼容 v1 校验、深度机密拦截与两阶段导入计划。
 * [POS]: 设置页与后台之间的设置转移单一真相边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { listSites } from "./siteRegistry";
import { EDIT_RANGES, POSITION_EDIT_RANGE } from "./appearanceEdit";
import { GLOSSARY_SOURCES, isGlossarySource } from "./glossary";
import { isRegisteredLocale } from "./localeRegistry";
import { normalizeModelParameters, normalizePendingSecrets } from "./providerHeaders";
import { providerServiceKey } from "./providerIdentity";
import { endpointMatchesApiKind } from "./providerProtocol";
import {
  CACHE_RANGES, DEFAULT_GUIDANCE, DEFAULT_MODEL_PARAMETERS, NUMBER_RANGES,
  TARGET_LANGUAGE_CODES, normalizeSitePreferences,
} from "./settingsDefaults";
import {
  STYLE_SUFFIXES,
  type ApiKind,
  type ContentSettings,
  type GuidancePromptCount,
  type GuidanceState,
  type ModelParameters,
  type Provider,
  type ProviderPendingSecrets,
  type Role,
  type StoredSettings,
  type StreamMode,
  type StyleSuffix,
} from "./settingsTypes";
import { hasUrlCredentials } from "./urlSafety";

export const SETTINGS_TRANSFER_FORMAT = "bilayer-settings" as const;
export const SETTINGS_TRANSFER_SCHEMA_VERSION = 2 as const;
export const MAX_SETTINGS_IMPORT_BYTES = 512 * 1024;
export const MAX_IMPORTED_PROVIDERS = 100;

const SUPPORTED_SCHEMA_VERSIONS: ReadonlySet<number> = new Set([1, 2]);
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
const EXPORTED_PROVIDER_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "templateId",
  "endpoint",
  "apiKind",
  "streamMode",
  "model",
  "modelParameters",
  "credentialRedacted",
  "hadCustomHeaders",
]);
const SECRET_FIELD_NAMES: ReadonlySet<string> = new Set([
  "credential",
  "credentials",
  "apikey",
  "api_key",
  "secret",
  "token",
  "authorization",
  "headers",
  "tmdbkey",
  "tmdbapikey",
  "tmdb_api_key",
  "tmdbcredential",
  "password",
]);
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
  "localCachePromptPending",
] as const;

const BCP47_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const PROVIDER_ID_PATTERN = /^[\w-]{1,48}$/;
const MODEL_PATTERN = /^[^\s\x00-\x1f]{1,120}$/;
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

/** 导出备份中的脱敏 AI 服务条目；绝不包含 API 密钥与自定义请求头值。 */
export interface ExportedProvider {
  id: string;
  name: string;
  templateId?: string;
  endpoint: string;
  apiKind: ApiKind;
  streamMode: StreamMode;
  model: string;
  modelParameters: ModelParameters;
  credentialRedacted: boolean;
  hadCustomHeaders: boolean;
}

export interface SettingsExportPayload {
  format: typeof SETTINGS_TRANSFER_FORMAT;
  schemaVersion: typeof SETTINGS_TRANSFER_SCHEMA_VERSION;
  exportedAt: string;
  settings: ContentSettings & { providers: ExportedProvider[] };
}

export type SettingsImportErrorCode =
  | "invalid_json"
  | "invalid_structure"
  | "unsupported_version"
  | "contains_secrets"
  | "unknown_key"
  | "invalid_value";

export type SettingsImportPatch = Omit<Partial<ContentSettings>, "guidance"> & {
  guidance?: Partial<GuidanceState>;
};

export interface SkippedExportedProvider {
  id: string;
  name: string;
}

export interface SettingsExportReport {
  payload: SettingsExportPayload;
  skippedProviders: SkippedExportedProvider[];
}

export type SettingsImportResult =
  | {
    ok: true;
    schemaVersion?: 1 | 2;
    settings: SettingsImportPatch;
    providers: ExportedProvider[];
    skippedSites: string[];
  }
  | { ok: false; errorCode: SettingsImportErrorCode; detail?: string };

export interface SkippedImportedProvider {
  id: string;
  name: string;
  reason: "id" | "serviceKey";
}

export interface SettingsImportPlan {
  settingsPatch: Partial<ContentSettings>;
  providersToAdd: Provider[];
  providersSkipped: SkippedImportedProvider[];
  skippedSites: string[];
  skippedProviderId: boolean;
  keptCurrentProvider: boolean;
}

export type SettingsImportCommitResult =
  | {
    ok: true;
    update: Partial<ContentSettings>;
    skippedProviderId: boolean;
    addedProviders?: number;
    skippedProviders?: number;
    pendingSecretProviders?: number;
    keptCurrentProvider?: boolean;
  }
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

function isValidProviderEndpoint(raw: string, apiKind: ApiKind): boolean {
  if (raw === "") return true;
  if (raw.length > 2048) return false;
  try {
    const url = new URL(raw);
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return (url.protocol === "https:" || (url.protocol === "http:" && loopback))
      && !hasUrlCredentials(url) && !url.search && !url.hash
      && endpointMatchesApiKind(raw, apiKind) && url.href === raw;
  } catch {
    return false;
  }
}

/** 仅投影脱敏服务配置与布尔秘密声明；绝不输出 credential 或自定义请求头值。 */
export function exportSanitizedProvider(provider: Provider): ExportedProvider {
  const apiKind: ApiKind = provider.apiKind === "responses" ? "responses" : "chat_completions";
  const streamMode: StreamMode = provider.streamMode === "always" || provider.streamMode === "never" ? provider.streamMode : "auto";
  const params = normalizeModelParameters(provider.modelParameters);
  const credentialRedacted = (typeof provider.credential === "string" && provider.credential.trim().length > 0)
    || provider.pendingSecrets?.credential === true;
  const hadCustomHeaders = (Array.isArray(provider.headers)
    && provider.headers.some((header) => isPlainObject(header) && (Boolean(header.name) || Boolean(header.value))))
    || provider.pendingSecrets?.headers === true;
  return {
    id: provider.id,
    name: provider.name,
    ...(provider.templateId === undefined ? {} : { templateId: provider.templateId }),
    endpoint: provider.endpoint,
    apiKind,
    streamMode,
    model: provider.model,
    modelParameters: params.ok ? { ...params.parameters } : { ...DEFAULT_MODEL_PARAMETERS },
    credentialRedacted,
    hadCustomHeaders,
  };
}

/** 导出 schemaVersion 2 备份并复用导入校验规则：不合格服务将被跳过并回报给调用方。 */
export function exportNonSecretSettingsWithReport(settings: StoredSettings, now: Date = new Date()): SettingsExportReport {
  const projected = {} as Record<string, unknown>;
  for (const key of NON_SECRET_SETTING_KEYS) {
    projected[key] = cloneNonSecretValue(key, settings[key]);
  }
  const providers: ExportedProvider[] = [];
  const skippedProviders: SkippedExportedProvider[] = [];
  const skippedIds = new Set<string>();
  if (Array.isArray(settings.providers)) {
    for (const provider of settings.providers) {
      const sanitized = exportSanitizedProvider(provider);
      const checked = validateExportedProvider(sanitized);
      if (checked) {
        providers.push(checked);
      } else {
        const id = typeof provider?.id === "string" ? provider.id : "";
        const name = typeof provider?.name === "string" ? provider.name : "";
        skippedProviders.push({ id, name });
        if (id) skippedIds.add(id);
      }
    }
  }
  if (typeof projected.aiProviderId === "string" && skippedIds.has(projected.aiProviderId)) {
    projected.aiProviderId = "";
  }
  projected.providers = providers;
  return {
    payload: {
      format: SETTINGS_TRANSFER_FORMAT,
      schemaVersion: SETTINGS_TRANSFER_SCHEMA_VERSION,
      exportedAt: now.toISOString(),
      settings: projected as ContentSettings & { providers: ExportedProvider[] },
    },
    skippedProviders,
  };
}

/** 导出 schemaVersion 2 备份：服务配置置于 settings.providers，旧版扩展会先报 unsupported_version。 */
export function exportNonSecretSettings(settings: StoredSettings, now: Date = new Date()): SettingsExportPayload {
  return exportNonSecretSettingsWithReport(settings, now).payload;
}

export function serializeNonSecretSettings(settings: StoredSettings, now: Date = new Date()): string {
  return `${JSON.stringify(exportNonSecretSettings(settings, now), null, 2)}\n`;
}

export function settingsExportFilename(now: Date = new Date()): string {
  return `bilayer-settings-${now.toISOString().replace(/[:T]/g, "-").slice(0, 19)}.json`;
}

/** 深度递归拦截任何层级出现的机密键名（纵深防御，避免被篡改或误贴密钥的文件流入导入）。 */
function findSecretField(value: unknown, path = ""): string | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = findSecretField(value[index], `${path}[${index}]`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, nested] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (key !== "credentialRedacted" && key !== "hadCustomHeaders" && SECRET_FIELD_NAMES.has(lower)) {
      return path ? `${path}.${key}` : key;
    }
    if (lower.startsWith("tmdb")) {
      return path ? `${path}.${key}` : key;
    }
    const hit = findSecretField(nested, path ? `${path}.${key}` : key);
    if (hit !== null) return hit;
  }
  return null;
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

function validateSites(value: unknown): { sites: Record<string, boolean>; skippedSites: string[] } | null {
  if (!isPlainObject(value)) return null;
  const sites: Record<string, boolean> = {};
  const skippedSites: string[] = [];
  for (const [site, enabled] of Object.entries(value)) {
    if (!ALLOWED_SITE_KEYS.has(site)) {
      skippedSites.push(site);
      continue;
    }
    if (typeof enabled !== "boolean") return null;
    sites[site] = enabled;
  }
  return { sites, skippedSites };
}

function validateGuidance(value: unknown): Partial<GuidanceState> | null {
  if (!isPlainObject(value)) return null;
  const result: Partial<GuidanceState> = {};
  for (const boolKey of GUIDANCE_BOOL_KEYS) {
    if (!Object.hasOwn(value, boolKey)) continue;
    if (typeof value[boolKey] !== "boolean") return null;
    result[boolKey] = value[boolKey] as boolean;
  }
  if (Object.hasOwn(value, "aiPromptCount")) {
    if (!isSafeIntInRange(value.aiPromptCount, 0, 3)) return null;
    result.aiPromptCount = value.aiPromptCount as GuidancePromptCount;
  }
  return result;
}

function normalizeExistingGuidance(value: unknown): GuidanceState {
  const result: GuidanceState = { ...DEFAULT_GUIDANCE };
  if (!isPlainObject(value)) return result;
  for (const boolKey of GUIDANCE_BOOL_KEYS) {
    if (typeof value[boolKey] === "boolean") result[boolKey] = value[boolKey] as boolean;
  }
  if (isSafeIntInRange(value.aiPromptCount, 0, 3)) {
    result.aiPromptCount = value.aiPromptCount as GuidancePromptCount;
  }
  return result;
}

function validateExportedProvider(value: unknown): ExportedProvider | null {
  if (!isPlainObject(value)) return null;
  for (const key of Object.keys(value)) {
    if (!EXPORTED_PROVIDER_KEYS.has(key)) return null;
  }
  if (typeof value.id !== "string" || !PROVIDER_ID_PATTERN.test(value.id)) return null;
  if (typeof value.name !== "string" || value.name.length > 200) return null;
  if (value.templateId !== undefined && typeof value.templateId !== "string") return null;
  if (value.apiKind !== "chat_completions" && value.apiKind !== "responses") return null;
  if (value.streamMode !== "auto" && value.streamMode !== "always" && value.streamMode !== "never") return null;
  if (typeof value.endpoint !== "string" || !isValidProviderEndpoint(value.endpoint, value.apiKind)) return null;
  if (typeof value.model !== "string" || !MODEL_PATTERN.test(value.model)) return null;
  const parameters = normalizeModelParameters(value.modelParameters);
  if (!parameters.ok) return null;
  if (typeof value.credentialRedacted !== "boolean" || typeof value.hadCustomHeaders !== "boolean") return null;
  return {
    id: value.id,
    name: value.name,
    ...(value.templateId === undefined ? {} : { templateId: value.templateId }),
    endpoint: value.endpoint,
    apiKind: value.apiKind,
    streamMode: value.streamMode,
    model: value.model,
    modelParameters: parameters.parameters,
    credentialRedacted: value.credentialRedacted,
    hadCustomHeaders: value.hadCustomHeaders,
  };
}

function validateExportedProviders(value: unknown): ExportedProvider[] | null {
  if (!Array.isArray(value) || value.length > MAX_IMPORTED_PROVIDERS) return null;
  const providers: ExportedProvider[] = [];
  for (const entry of value) {
    const checked = validateExportedProvider(entry);
    if (!checked) return null;
    providers.push(checked);
  }
  return providers;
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
    case "aiProviderId":
      return typeof value === "string" && (value === "" || PROVIDER_ID_PATTERN.test(value)) ? value : null;
    case "aiContextCount":
      return isSafeIntInRange(value, 0, NUMBER_RANGES.aiContextCount) ? value : null;
    case "aiStyleGuide":
      return typeof value === "string" && utf8ByteLength(value) <= NUMBER_RANGES.aiStyleGuideBytes ? value : null;
    case "aiCacheMode":
      return typeof value === "string" && ALLOWED_CACHE_MODES.has(value) ? value : null;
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

/** 严格校验导入 JSON：深度机密扫描、兼容 v1/v2、容错未知站点与缺省 guidance。 */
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
  if (typeof parsed.schemaVersion !== "number" || !SUPPORTED_SCHEMA_VERSIONS.has(parsed.schemaVersion)) {
    return { ok: false, errorCode: "unsupported_version", detail: String(parsed.schemaVersion ?? "") };
  }
  if (parsed.exportedAt !== undefined && typeof parsed.exportedAt !== "string") {
    return { ok: false, errorCode: "invalid_structure", detail: "exportedAt" };
  }
  const secretHit = findSecretField(parsed);
  if (secretHit !== null) return { ok: false, errorCode: "contains_secrets", detail: secretHit };
  const version = parsed.schemaVersion as 1 | 2;
  const result = validateSettingsImportPatch(parsed.settings, version);
  return result.ok ? { ...result, schemaVersion: version } : result;
}

/** 文件与后台消息共用同一字段白名单；v2 允许 settings.providers 中的脱敏服务。 */
export function validateSettingsImportPatch(settings: unknown, schemaVersion: 1 | 2 = 2): SettingsImportResult {
  if (!isPlainObject(settings)) return { ok: false, errorCode: "invalid_structure", detail: "settings" };
  const entries = Object.entries(settings);
  if (entries.length === 0) return { ok: false, errorCode: "invalid_structure", detail: "settings" };
  const secretHit = findSecretField(settings);
  if (secretHit !== null) return { ok: false, errorCode: "contains_secrets", detail: secretHit };

  const validated: Record<string, unknown> = {};
  let providers: ExportedProvider[] = [];
  let skippedSites: string[] = [];
  for (const [key, value] of entries) {
    if (key === "providers") {
      if (schemaVersion === 1) return { ok: false, errorCode: "contains_secrets", detail: "providers" };
      const checkedProviders = validateExportedProviders(value);
      if (!checkedProviders) return { ok: false, errorCode: "invalid_value", detail: "providers" };
      providers = checkedProviders;
      continue;
    }
    if (key === "aiCacheRetentionDays") continue;
    if (!NON_SECRET_KEY_SET.has(key)) return { ok: false, errorCode: "unknown_key", detail: key };
    if (key === "sites") {
      const checkedSites = validateSites(value);
      if (!checkedSites) return { ok: false, errorCode: "invalid_value", detail: "sites" };
      skippedSites = checkedSites.skippedSites;
      if (Object.keys(checkedSites.sites).length > 0) validated.sites = checkedSites.sites;
      continue;
    }
    const checked = validateField(key as keyof ContentSettings, value);
    if (checked === null) return { ok: false, errorCode: "invalid_value", detail: key };
    validated[key] = checked;
  }
  return { ok: true, settings: validated as SettingsImportPatch, providers, skippedSites };
}

function isProviderUsable(provider: unknown): boolean {
  if (!isPlainObject(provider)) return false;
  const pending = normalizePendingSecrets(provider.pendingSecrets);
  if (pending?.credential === true) {
    if (!(typeof provider.credential === "string" && provider.credential.trim().length > 0)) return false;
  }
  if (pending?.headers === true) {
    if (!(Array.isArray(provider.headers) && provider.headers.length > 0)) return false;
  }
  return true;
}

/**
 * 纯函数生成确定性导入计划：
 * - 去重仅比对导入前本机既有服务快照，同备份内不同 id 的多密钥服务互不排重；
 * - 按 serviceKey 跳过且本机与备份两侧均唯一时，将 aiProviderId 换算为本机 id；任一侧有多个相同服务则保留当前选择；
 * - 精准按 credentialRedacted / hadCustomHeaders 生成 pendingSecrets；
 * - 任一秘密（credential 或 headers）待补即不可用，不顶掉本机当前可用服务；
 * - guidance 仅覆盖备份实际携带的键，不抹除本机已有标记。
 */
export function planSettingsImport(
  imported: {
    schemaVersion?: 1 | 2;
    settings: SettingsImportPatch;
    providers?: readonly ExportedProvider[];
    skippedSites?: readonly string[];
  },
  existingProviders: unknown,
  existingAiProviderId = "",
  existingSites?: unknown,
  existingAiCacheMode?: "session" | "local",
  existingGuidance?: unknown,
): SettingsImportPlan {
  const existingList = Array.isArray(existingProviders)
    ? existingProviders.filter(isPlainObject)
    : [];
  const existingIds = new Set<string>();
  const existingByServiceKey = new Map<string, Record<string, unknown>[]>();
  for (const item of existingList) {
    if (typeof item.id === "string") existingIds.add(item.id);
    const serviceKey = providerServiceKey(item);
    if (serviceKey !== null) {
      const bucket = existingByServiceKey.get(serviceKey);
      if (bucket) bucket.push(item);
      else existingByServiceKey.set(serviceKey, [item]);
    }
  }

  const uniqueBackupEntries: ExportedProvider[] = [];
  const seenBackupIds = new Set<string>();
  const backupByServiceKey = new Map<string, ExportedProvider[]>();
  for (const entry of imported.providers ?? []) {
    if (seenBackupIds.has(entry.id)) continue;
    seenBackupIds.add(entry.id);
    uniqueBackupEntries.push(entry);
    const serviceKey = providerServiceKey(entry);
    if (serviceKey !== null) {
      const bucket = backupByServiceKey.get(serviceKey);
      if (bucket) bucket.push(entry);
      else backupByServiceKey.set(serviceKey, [entry]);
    }
  }

  const providersToAdd: Provider[] = [];
  const providersSkipped: SkippedImportedProvider[] = [];
  const remappedIds = new Map<string, string>();
  const ambiguousIds = new Set<string>();

  for (const entry of uniqueBackupEntries) {
    if (existingIds.has(entry.id)) {
      providersSkipped.push({ id: entry.id, name: entry.name, reason: "id" });
      continue;
    }
    const serviceKey = providerServiceKey(entry);
    const existingMatches = serviceKey !== null ? existingByServiceKey.get(serviceKey) : undefined;
    if (existingMatches && existingMatches.length > 0) {
      providersSkipped.push({ id: entry.id, name: entry.name, reason: "serviceKey" });
      const backupMatches = serviceKey !== null ? backupByServiceKey.get(serviceKey) : undefined;
      if (existingMatches.length === 1 && backupMatches && backupMatches.length === 1 && typeof existingMatches[0]!.id === "string") {
        remappedIds.set(entry.id, existingMatches[0]!.id);
      } else {
        ambiguousIds.add(entry.id);
      }
      continue;
    }
    const pendingSecrets: ProviderPendingSecrets = {};
    if (entry.credentialRedacted) pendingSecrets.credential = true;
    if (entry.hadCustomHeaders) pendingSecrets.headers = true;
    providersToAdd.push({
      id: entry.id,
      name: entry.name,
      ...(entry.templateId === undefined ? {} : { templateId: entry.templateId }),
      endpoint: entry.endpoint,
      apiKind: entry.apiKind,
      streamMode: entry.streamMode,
      credential: "",
      model: entry.model,
      headers: [],
      modelParameters: { ...entry.modelParameters },
      ...(pendingSecrets.credential || pendingSecrets.headers ? { pendingSecrets } : {}),
    });
  }

  const settingsPatch: Partial<ContentSettings> = {
    ...(imported.settings as Partial<ContentSettings>),
  };
  if (
    imported.schemaVersion === 1
    && imported.settings.aiCacheMode === "session"
    && (existingAiCacheMode ?? "local") === "local"
  ) {
    delete settingsPatch.aiCacheMode;
  }
  if (imported.settings.sites) {
    settingsPatch.sites = { ...normalizeSitePreferences(existingSites), ...imported.settings.sites };
  }
  if (imported.settings.guidance) {
    settingsPatch.guidance = { ...normalizeExistingGuidance(existingGuidance), ...imported.settings.guidance };
  }

  let skippedProviderId = false;
  let keptCurrentProvider = false;
  const { aiProviderId } = imported.settings;
  if (aiProviderId === "") {
    delete settingsPatch.aiProviderId;
  } else if (aiProviderId !== undefined) {
    const current = existingAiProviderId ? existingList.find((item) => item.id === existingAiProviderId) : undefined;
    if (ambiguousIds.has(aiProviderId)) {
      delete settingsPatch.aiProviderId;
      keptCurrentProvider = Boolean(current);
    } else {
      const effectiveId = remappedIds.get(aiProviderId) ?? aiProviderId;
      if (effectiveId !== aiProviderId) settingsPatch.aiProviderId = effectiveId;
      const mergedProviders = [...existingList, ...providersToAdd];
      const target = mergedProviders.find((item) => item.id === effectiveId);
      if (!target) {
        delete settingsPatch.aiProviderId;
        skippedProviderId = true;
      } else if (!isProviderUsable(target) && current && isProviderUsable(current)) {
        delete settingsPatch.aiProviderId;
        keptCurrentProvider = true;
      }
    }
  }

  return {
    settingsPatch,
    providersToAdd,
    providersSkipped,
    skippedSites: [...(imported.skippedSites ?? [])],
    skippedProviderId,
    keptCurrentProvider,
  };
}

/** 仅覆盖备份中列出的站点。空选择与缺失服务均保留本机当前选择。 */
export function prepareImportedSettingsUpdate(
  imported: SettingsImportPatch,
  existingProviders: unknown,
  existingSites?: unknown,
  existingGuidance?: unknown,
): { update: Partial<ContentSettings>; skippedProviderId: boolean } {
  const plan = planSettingsImport({ settings: imported }, existingProviders, "", existingSites, undefined, existingGuidance);
  return { update: plan.settingsPatch, skippedProviderId: plan.skippedProviderId };
}
