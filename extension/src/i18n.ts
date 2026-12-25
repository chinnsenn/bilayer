import { createInstance } from "i18next";
import type { TFunction } from "i18next";
import {
  availableLanguages,
  isRegisteredLocale,
  localeBcp47,
  localeDir,
  normalizePreference,
  resolveLocale,
  resolveNativeCopyLocale,
  type Locale,
  type UiLanguage,
} from "./localeRegistry";

export {
  availableLanguages,
  isRegisteredLocale,
  localeBcp47,
  localeDir,
  normalizePreference,
  resolveLocale,
  resolveNativeCopyLocale,
};
export type { Locale, UiLanguage };

const CACHE_KEY = "bilayer.uiLanguage";

type StorageChanges = Record<string, { newValue?: unknown }>;
export type LocaleResourceLoader = (
  locale: Locale,
) => Record<string, string> | null | Promise<Record<string, string> | null>;

export interface I18nRuntime {
  runtime?: { getURL?(path: string): string; lastError?: unknown };
  i18n?: { getUILanguage?(): string };
  storage?: {
    local?: {
      get(keys: Record<string, unknown>, callback: (stored: Record<string, unknown>) => void): unknown;
      set(update: Record<string, unknown>, callback?: () => void): unknown;
    };
    onChanged?: {
      addListener(listener: (changes: StorageChanges, area: string) => void): void;
      removeListener?(listener: (changes: StorageChanges, area: string) => void): void;
    };
  };
}

function isPromise(value: unknown): value is PromiseLike<unknown> {
  return value !== null && typeof value === "object" && "then" in value && typeof value.then === "function";
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((entry) => typeof entry === "string");
}

export function createTranslator() {
  const instance = createInstance();
  // i18next 默认循环替换会把参数值中的后续占位符当成模板；format 插件保持旧文案的单次扫描合同。
  instance.use({
    type: "i18nFormat",
    parse(text: string, values: Record<string, unknown>): string {
      return text.replace(/{{\s*p([1-3])\s*}}/g, (_match, number: string) => {
        const value = values[`p${number}`];
        return value === undefined ? `$${number}` : String(value);
      });
    },
  });
  // 资源由受世代保护的 select 加入；fallbackLng 仅在入口通过 setFallback 注入英文资源时逐键生效，绝不自动发起下载。
  void instance.init({
    initAsync: false,
    lng: "en",
    resources: {},
    fallbackLng: "en",
    load: "currentOnly",
    keySeparator: false,
    nsSeparator: false,
    returnNull: false,
    interpolation: {
      escapeValue: false,
    },
  });
  const boundT = instance.t.bind(instance);
  const bundles = new Map<Locale, Promise<Record<string, string> | null>>();
  let runtime: I18nRuntime | undefined;
  let resources: LocaleResourceLoader | undefined;
  let retryOnFailure = false;
  let preference: UiLanguage = "auto";
  let browserLanguage = "en";
  let epoch = 0;
  let initialized: Promise<void> | undefined;
  let pendingLanguage: Promise<void> | undefined;
  let page = false;
  let reloading = false;
  let stopped = false;
  // 扩展页面与 content 入口可注入兜底英文资源：包内文案缺失或读不到时逐键回落英文，不显示键名。
  let fallback: Record<string, string> | null = null;
  // 宿主原生注入文案的固定语言 translator；null 表示注入文案仍随界面语言。
  let nativeCopyFixed: TFunction | null = null;

  function mirror() {
    if (!page) return;
    try { globalThis.localStorage?.setItem(CACHE_KEY, preference); } catch { /* 启动缓存不可用不阻断权威存储 */ }
  }

  function load(locale: Locale): Promise<Record<string, string> | null> {
    const cached = bundles.get(locale);
    if (cached) return cached;
    const request: Promise<Record<string, string> | null> = (async () => {
      try {
        if (resources) {
          const loaded = await resources(locale);
          return isStringRecord(loaded) ? loaded : null;
        }
        const url = runtime?.runtime?.getURL?.(`locales/${locale}.json`);
        if (!url) return null;
        const response = await fetch(url);
        if (!response.ok) return null;
        const value: unknown = await response.json();
        if (!isStringRecord(value)) return null;
        return { ...value };
      } catch {
        return null;
      }
    })().then((result) => {
      // 仅对允许重试的加载器（如 content 经后台 IPC 读取）在失败时剔除缓存，避免静态 fetch 反复锤击失效资源。
      if (retryOnFailure && result === null && bundles.get(locale) === request) {
        bundles.delete(locale);
      }
      return result;
    });
    bundles.set(locale, request);
    return request;
  }

  async function changeLanguage(value: unknown): Promise<void> {
    preference = normalizePreference(value);
    mirror();
    const mine = ++epoch;
    const locale = resolveLocale(preference, browserLanguage);
    const bundle = await load(locale);
    if (mine !== epoch || stopped) return;
    // 有包内资源就注册到目标语言，缺键由 fallbackLng: "en" 逐键回落到 setFallback 注入的英文；后台无兜底时保持调用点空默认值。
    if (bundle) {
      instance.addResourceBundle(locale, "translation", bundle, true, true);
    } else if (fallback && !instance.hasResourceBundle("en", "translation")) {
      instance.addResourceBundle("en", "translation", fallback, true, true);
    }
    await instance.changeLanguage(locale);
    if (page && typeof document !== "undefined") {
      document.documentElement.lang = localeBcp47(locale);
      document.documentElement.dir = localeDir(locale);
    }
  }

  /** 为固定注入语言补齐 bundle（复用单飞缓存）；资源可用返回 true，世代失效或全不可用返回 false。 */
  async function ensureBundle(locale: Locale): Promise<boolean> {
    const bundle = await load(locale);
    if (stopped) return false;
    if (bundle) {
      instance.addResourceBundle(locale, "translation", bundle, true, true);
      return true;
    }
    if (fallback && instance.hasResourceBundle("en", "translation")) return true;
    if (fallback) {
      instance.addResourceBundle("en", "translation", fallback, true, true);
      return true;
    }
    return false;
  }

  /** 设定注入宿主原生 UI 的文案语言；null 回落界面语言。调用方须先 ensureBundle，否则固定语言只显示键名。 */
  function setNativeCopyLocale(locale: Locale | null): void {
    nativeCopyFixed = locale ? instance.getFixedT(locale, "translation") : null;
  }

  /** 注入宿主原生 UI 的文案端口：同一列 / 菜单只取这一种语言，未设定时随界面语言。 */
  function nativeCopyT(): TFunction {
    return nativeCopyFixed ?? boundT;
  }

  function onChanged(changes: StorageChanges, area: string) {
    if (area !== "local" || !Object.hasOwn(changes, "uiLanguage")) return;
    pendingLanguage = changeLanguage(changes.uiLanguage?.newValue);
  }

  function initialize(api: I18nRuntime, options: {
    page?: boolean;
    preference?: unknown;
    resources?: LocaleResourceLoader;
    retryOnFailure?: boolean;
  } = {}): Promise<void> {
    if (initialized) return initialized;
    runtime = api;
    resources = options.resources;
    retryOnFailure = options.retryOnFailure ?? Boolean(options.resources);
    page = options.page === true;
    try { browserLanguage = api.i18n?.getUILanguage?.() || "en"; } catch { browserLanguage = "en"; }
    if (page) {
      try { preference = normalizePreference(globalThis.localStorage?.getItem(CACHE_KEY)); } catch { /* 缓存缺失使用 auto */ }
    }
    api.storage?.onChanged?.addListener(onChanged);
    const readEpoch = epoch;
    initialized = (async () => {
      // background 可复用本次 readiness 的权威存储快照，避免再读一次同一偏好。
      const stored = Object.hasOwn(options, "preference") ? { uiLanguage: options.preference } : await new Promise<unknown>((resolve) => {
        try {
          if (!api.storage?.local) { resolve(undefined); return; }
          const result = api.storage.local.get({ uiLanguage: "auto" }, (value) => resolve(api.runtime?.lastError ? undefined : value));
          if (isPromise(result)) result.then(resolve, () => resolve(undefined));
        } catch { resolve(undefined); }
      });
      if (readEpoch !== epoch || stopped) { await pendingLanguage; return; }
      const value = stored && typeof stored === "object" && "uiLanguage" in stored ? stored.uiLanguage : preference;
      await changeLanguage(value);
    })();
    return initialized;
  }

  /** 合法选择同步返回 true；保存回调/Promise 完成后只重载一次，与现有设置/引导行为一致。 */
  function setLanguage(value: string): boolean {
    const code = value.trim();
    if (!availableLanguages.some((language) => language === code)) return false;
    preference = normalizePreference(code);
    ++epoch;
    mirror();
    const reload = () => {
      if (!page || reloading) return;
      reloading = true;
      globalThis.location?.reload();
    };
    try {
      if (!runtime?.storage?.local) { reload(); return true; }
      const request = runtime.storage.local.set({ uiLanguage: preference }, reload);
      if (isPromise(request)) request.then(reload, reload);
    } catch { reload(); }
    return true;
  }

  /** 注入英文兜底资源：同步注册到 en 命名空间，让非英文缺键与读取失败都能逐键回落英文。 */
  function setFallback(resources: Record<string, string>): void {
    fallback = resources;
    instance.addResourceBundle("en", "translation", resources, true, true);
  }

  function dispose() {
    stopped = true;
    ++epoch;
    runtime?.storage?.onChanged?.removeListener?.(onChanged);
  }

  return { instance, initialize, changeLanguage, ensureBundle, setNativeCopyLocale, nativeCopyT, setFallback, setLanguage, dispose,
    get preference() { return preference; },
    t: boundT,
  };
}

export const translator = createTranslator();
export const t = translator.t;
