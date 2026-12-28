// [INPUT]: 语言注册表与扩展运行时。
// [OUTPUT]: 浏览器版本、语言选项与页面导航。
// [POS]: 关于页的展示模型。引导和字幕设置共用界面语言选项。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { openOnboardingPage } from "../../lib/runtime";
import { LOCALE_ENTRIES, normalizePreference, type UiLanguage } from "../../../../extension/src/localeRegistry";

/** 引导页相对扩展根的路径：WXT unlisted page，产物为 onboarding.html */
export const ONBOARDING_PATH = "onboarding.html";
/** 第三方许可页保留在 src/settings/（该目录现仅此一个文件），页面产物在扩展根，故按扩展根路径取 */
export const NOTICES_PATH = "src/settings/third-party-notices.html";
const NOTICES_RELATIVE_FALLBACK = "settings/third-party-notices.html";

export interface LanguageOption {
  readonly code: UiLanguage;
  readonly key: string | null;
  readonly autonym: string | null;
  readonly machineTranslated: boolean;
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = Object.freeze([
  { code: "auto", key: "uiLanguageAuto", autonym: null, machineTranslated: false },
  ...LOCALE_ENTRIES.map((entry) => ({
    code: entry.id,
    key: null,
    autonym: entry.autonym,
    machineTranslated: entry.machineTranslated === true,
  })),
]);

export function interfaceLanguageOptions(t: (key: string) => string) {
  return LANGUAGE_OPTIONS.map((option) => ({
    value: option.code,
    label: option.key
      ? t(option.key)
      : option.machineTranslated
        ? `${option.autonym ?? option.code} (${t("uiLanguageMachineTranslated")})`
        : option.autonym ?? option.code,
  }));
}

export const BROWSER_MIN_VERSIONS = {
  safari: { version: "18", os: "macOS 13.3+" },
  chrome: { version: "111" },
  firefox: { version: "140" },
} as const;

export function browserCompatParams(lang = "zh_CN"): { p1: string; p2: string; p3: string } {
  const isZh = lang.startsWith("zh");
  const safariText = isZh
    ? `${BROWSER_MIN_VERSIONS.safari.version}（${BROWSER_MIN_VERSIONS.safari.os}）`
    : `${BROWSER_MIN_VERSIONS.safari.version} (${BROWSER_MIN_VERSIONS.safari.os})`;
  return {
    p1: safariText,
    p2: BROWSER_MIN_VERSIONS.chrome.version,
    p3: BROWSER_MIN_VERSIONS.firefox.version,
  };
}

export function formatCompatSupported(locale = "zh_CN"): string {
  const params = browserCompatParams(locale);
  if (locale.startsWith("zh")) {
    return `桌面浏览器：Safari ${params.p1}、Chrome / Edge ${params.p2}+、Firefox ${params.p3}+。`;
  }
  return `Desktop browsers: Safari ${params.p1}, Chrome / Edge ${params.p2}+, Firefox ${params.p3}+.`;
}

type Api = any;
function api(): Api | undefined {
  const g = globalThis as { browser?: Api; chrome?: Api };
  return g.browser ?? g.chrome;
}

/** version 必有；version_name 与之不同时附在后面，缺失 version 返回 null 由界面如实说明 */
export function versionLabel(manifest: { version?: unknown; version_name?: unknown } | null | undefined): string | null {
  const version = typeof manifest?.version === "string" ? manifest.version : "";
  if (!version) return null;
  const name = typeof manifest?.version_name === "string" ? manifest.version_name : "";
  return name && name !== version ? `${version} (${name})` : version;
}

/** 关于页版本行与侧栏共用的唯一清单读取；读不到时返回 null。 */
function readManifest(): { version?: unknown; version_name?: unknown } | null {
  try { return api()?.runtime?.getManifest?.() ?? null; } catch { return null; }
}

/** version 必有；manifest 的 version_name 优先，Firefox 缺该字段时回落到构建期完整名 */
export function readVersionLabel(): string | null {
  const manifest = readManifest();
  const buildName = typeof manifest?.version_name === "string" && manifest.version_name
    ? manifest.version_name
    : import.meta.env.BILAYER_VERSION_NAME;
  return versionLabel({ version: manifest?.version, version_name: buildName });
}

/** 侧栏与更新比较只读取 manifest.version，不带构建展示名。 */
export function readVersion(): string | null {
  const version: unknown = readManifest()?.version;
  return typeof version === "string" && version ? version : null;
}

/** 共享 translator 把偏好同步镜像到 localStorage；读不到（隐私模式、预览）按 auto */
export function readLanguagePreference(): UiLanguage {
  try {
    return normalizePreference(globalThis.localStorage?.getItem("bilayer.uiLanguage"));
  } catch { return "auto"; }
}

export function onboardingUrl(): string {
  const base = globalThis.location?.href ?? "https://bilayer.invalid";
  return api()?.runtime?.getURL?.(ONBOARDING_PATH) ?? new URL("onboarding.html", base).href;
}

/** 经后台代理 tabs.create 打开欢迎页，无扩展运行时或后台失败时退回 window.open */
export function openOnboarding(): void {
  const url = onboardingUrl();
  if (api()?.runtime?.sendMessage) {
    void openOnboardingPage().then((result) => {
      if (!result.ok) globalThis.open?.(url, "_blank");
    });
    return;
  }
  globalThis.open?.(url, "_blank");
}

export function thirdPartyNoticesUrl(): string {
  return api()?.runtime?.getURL?.(NOTICES_PATH) ?? NOTICES_RELATIVE_FALLBACK;
}
