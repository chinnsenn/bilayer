// [INPUT]: 依赖i18next 提取配置与语言包检查器。
// [OUTPUT]: 提供 generateLocales、键集合、语言子集和双哈希同步。
// [POS]: WXT 构建和语言命令共用的资源生成入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { findKeys } from "i18next-cli";
import i18nextConfig from "../i18next.config.mjs";
import {
  checkLocales,
  localeEntries,
  locales,
  logGaps,
  manifestKeys,
  pluralBasesFromEnglish,
  pluralCategoriesFor,
  readLocales,
  readSourceHashes,
  sourceHashesPath,
  splitPluralKey,
  updateSourceHashes,
} from "./check-locales.mjs";

export { manifestKeys };
const projectRoot = fileURLToPath(new URL("..", import.meta.url));

const CONTENT_INPUT = [
  "extension/src/content/**/*.{ts,js}",
  "extension/src/playbackStatusCopy.ts",
  "ui/src/player-menu/**/*.{ts,vue}",
  "ui/src/settings/ai/glossarySources.ts",
  "ui/src/settings/ai/languages.ts",
  "ui/src/components/soft/**/*.{ts,vue}",
];

// 静态提取看不到的条目：经对象表、三元或变量传给 t()/text() 的键名。漏登记会被 check.mjs 的 auditContentLocaleKeys 拦下。
const DYNAMIC_CONTENT_KEYS = [
  "langZhHans", "langZhHant", "langJa", "langKo", "langEn",
  "langEs", "langFr", "langDe", "langIt", "langPtBr", "langRu", "langAr", "langHi",
  "glossarySourceWikidata", "glossarySourceTvmaze", "glossarySourceAnilist", "glossarySourceTmdb",
  "glossarySourceLlm", "glossarySourceUser", "glossarySourceUserEdited",
  "glossarySourcePermission", "glossarySourcePermissionPartial",
  "glossarySourceRateLimit", "glossarySourceRateLimitPartial",
  "glossarySourceNetwork", "glossarySourceNetworkPartial",
  "playerSettingsOpenFailed", "youtubeSubtitleSettingsOpen",
  "youtubeSubtitleToggleHide", "youtubeSubtitleToggleShow", "playerQuickMenuButton",
  "playbackLineMenuPrimary", "playbackLineMenuSecondary",
  "playbackContextCopyFirst", "playbackContextCopySecond", "playbackContextCopyBoth", "playbackContextViewRequest",
  "playbackStatusReasonAuth", "playbackStatusReasonModelNotFound", "playbackStatusReasonQuota", "playbackStatusReasonPermission",
  "playbackStatusReasonConfiguration", "playbackStatusReasonUnknown",
  "playbackTranslationAuth", "playbackTranslationQuota", "playbackTranslationPermission",
  "playbackTranslationConfiguration", "playbackStatusNeedsActionTitle", "promptAiDemand",
  "netflixMenuBack", "youtubeNativeMenuEntry",
  "aiCostNoService", "aiCostLocal", "aiCostProvider",
  "bilibiliUnreadLoginRequired", "bilibiliUnreadBridgeUnavailable",
  "bilibiliUnreadNativeUnobserved", "bilibiliUnreadIdentityMismatch",
  "playerMenuNoticeNoVideo", "playerMenuNoticeReading", "playerMenuNoticeUnread", "playerMenuNoticeNoTracks",
  "playerMenuNoticeFirstMissing", "playerMenuNoticeBodyFailed", "playerMenuNoticeProviderMissing",
  "playerMenuNoticeSourceNotText", "playerMenuNoticeSourceUnavailable",
  "glossaryWorkSeries", "glossaryWorkStandalone",
  "glossaryPlaybackHits_other", "glossaryPlaybackHitsPartial_other",
  "glossarySourceEntryCount_other", "glossaryEntryCount_other", "glossaryMissingSourceCount_other",
  "playbackStatusRateLimitRetryDetail_other", "playbackStatusRateLimitRetryShortDetail_other",
  "commonConnect",
];

export async function extractContentKeys(rootDir = projectRoot) {
  const fileErrors = [];
  const logger = { info() {}, warn() {}, error() {} };
  const input = CONTENT_INPUT.map((pattern) => join(rootDir, pattern));
  const ignore = i18nextConfig.extract.ignore.map((pattern) => pattern.startsWith("**/") ? pattern : join(rootDir, pattern));
  const { allKeys } = await findKeys({
    ...i18nextConfig,
    extract: {
      ...i18nextConfig.extract,
      input,
      ignore,
      output: join(rootDir, i18nextConfig.extract.output),
    },
  }, logger, fileErrors);
  if (fileErrors.length > 0) {
    throw new Error(`i18next-cli failed to extract content keys:\n${fileErrors.join("\n")}`);
  }
  const keys = new Set([...allKeys.values()].map((entry) => entry.key));
  for (const key of DYNAMIC_CONTENT_KEYS) keys.add(key);
  return [...keys].sort();
}

export function subsetForLocale(bundle, enBundle, baseKeys, entry) {
  const pluralBases = pluralBasesFromEnglish(enBundle);
  const categories = pluralCategoriesFor(entry.bcp47);
  const selected = new Set();
  for (const key of baseKeys) {
    const split = splitPluralKey(key);
    if (split && pluralBases.has(split.base)) {
      for (const category of categories) {
        const pluralKey = `${split.base}_${category}`;
        if (Object.hasOwn(bundle, pluralKey)) selected.add(pluralKey);
      }
    } else if (Object.hasOwn(bundle, key)) {
      selected.add(key);
    }
  }
  return Object.fromEntries([...selected].sort().map((key) => [key, bundle[key]]));
}

export function syncSourceHashes(bundles = readLocales(), accepted = []) {
  const { hashes, stale } = updateSourceHashes(bundles, readSourceHashes(), { accepted });
  writeFileSync(sourceHashesPath, JSON.stringify(hashes, null, 2) + "\n");
  for (const [locale, keys] of Object.entries(stale)) {
    console.warn(`[locales] ${locale}: ${keys.length} still stale, the English text changed but the translation did not: ${keys.join(", ")}`);
  }
  if (Object.keys(stale).length > 0) {
    console.warn("[locales] Update these translations, or confirm that one needs no change with: npm run locales:sync-hashes -- --accept <locale>:<key>");
  }
  return hashes;
}

export async function generateLocales({
  allowNonStrictGaps = process.env.BILAYER_ALLOW_LOCALE_GAPS === "1",
  writeHashes = false,
  accepted = [],
} = {}) {
  const bundles = readLocales();
  if (writeHashes) syncSourceHashes(bundles, accepted);
  logGaps(checkLocales(bundles, { allowNonStrictGaps }).gaps);
  const contentKeys = await extractContentKeys();
  const contentRoot = new URL("../extension/locales/content/", import.meta.url);
  mkdirSync(contentRoot, { recursive: true });
  for (const entry of localeEntries) {
    const locale = entry.id;
    const directory = new URL(`../extension/_locales/${locale}/`, import.meta.url);
    mkdirSync(directory, { recursive: true });
    const messages = Object.fromEntries(manifestKeys.map((key) => [key, { message: bundles[locale][key] }]));
    writeFileSync(new URL("messages.json", directory), JSON.stringify(messages, null, 2) + "\n");
    const contentSubset = subsetForLocale(bundles[locale], bundles.en, contentKeys, entry);
    writeFileSync(new URL(`${locale}.json`, contentRoot), JSON.stringify(contentSubset, null, 2) + "\n");
  }
  return { locales: locales.length, manifestKeys: manifestKeys.length, contentKeys: contentKeys.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      "sync-hashes": { type: "boolean", default: false },
      "allow-non-strict-gaps": { type: "boolean", default: false },
      accept: { type: "string", multiple: true, default: [] },
    },
  });
  const writeHashes = values["sync-hashes"];
  // 登记时非 strict 语言允许暂缺：先写出能登记的部分，剩余缺口由 locales:check、打包与发布流程严格拦截。
  const allowNonStrictGaps = writeHashes || values["allow-non-strict-gaps"] || process.env.BILAYER_ALLOW_LOCALE_GAPS === "1";
  const accepted = values.accept.flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
  if (accepted.length > 0 && !writeHashes) throw new Error("--accept only applies to --sync-hashes");
  const result = await generateLocales({ allowNonStrictGaps, writeHashes, accepted });
  if (writeHashes) {
    console.log(`Source hashes synced and locales generated: ${result.locales} languages, ${result.contentKeys} content keys.`);
  } else {
    console.log(`Manifest & content locales generated: ${result.locales} languages × ${result.manifestKeys} manifest keys, ${result.contentKeys} content keys.`);
  }
}
