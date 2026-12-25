import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKeys } from "i18next-cli";
import i18nextConfig from "../i18next.config.mjs";
import {
  buildSourceHashes,
  checkLocales,
  localeEntries,
  locales,
  manifestKeys,
  pluralBasesFromEnglish,
  pluralCategoriesFor,
  readLocales,
  sourceHashesPath,
  splitPluralKey,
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

const DYNAMIC_CONTENT_KEYS = [
  "langZhHans", "langZhHant", "langJa", "langKo", "langEn",
  "langEs", "langFr", "langDe", "langIt", "langPtBr", "langRu", "langAr", "langHi",
  "glossarySourceWikidata", "glossarySourceTvmaze", "glossarySourceAnilist", "glossarySourceTmdb",
  "glossarySourceLlm", "glossarySourceUser",
  "glossarySourcePermission", "glossarySourcePermissionPartial",
  "glossarySourceRateLimit", "glossarySourceRateLimitPartial",
  "glossarySourceNetwork", "glossarySourceNetworkPartial",
  "playerSettingsOpenFailed", "youtubeSubtitleSettingsOpen",
  "youtubeSubtitleToggleHide", "youtubeSubtitleToggleShow", "playerQuickMenuButton",
  "playbackLineMenuPrimary", "playbackLineMenuSecondary",
  "playbackContextCopyFirst", "playbackContextCopySecond", "playbackContextCopyBoth", "playbackContextViewRequest",
  "playbackStatusReasonAuth", "playbackStatusReasonQuota", "playbackStatusReasonPermission",
  "playbackStatusReasonConfiguration", "playbackStatusReasonUnknown",
  "playbackTranslationAuth", "playbackTranslationQuota", "playbackTranslationPermission",
  "playbackTranslationConfiguration", "playbackStatusNeedsActionTitle", "promptAiDemand",
  "netflixMenuBack", "youtubeNativeMenuEntry",
  "bilibiliUnreadLoginRequired",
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

export function syncSourceHashes(bundles = readLocales()) {
  const hashes = buildSourceHashes(bundles);
  writeFileSync(sourceHashesPath, JSON.stringify(hashes, null, 2) + "\n");
  return hashes;
}

export async function generateLocales({
  allowNonStrictGaps = process.env.BILAYER_ALLOW_LOCALE_GAPS === "1",
  writeHashes = false,
} = {}) {
  const bundles = readLocales();
  if (writeHashes) syncSourceHashes(bundles);
  checkLocales(bundles, { allowNonStrictGaps });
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
  const writeHashes = process.argv.includes("--sync-hashes");
  const allowNonStrictGaps = process.argv.includes("--allow-non-strict-gaps")
    || process.env.BILAYER_ALLOW_LOCALE_GAPS === "1";
  const result = await generateLocales({ allowNonStrictGaps, writeHashes });
  if (writeHashes) {
    console.log(`Source hashes synced and locales generated: ${result.locales} languages, ${result.contentKeys} content keys.`);
  } else {
    console.log(`Manifest & content locales generated: ${result.locales} languages × ${result.manifestKeys} manifest keys, ${result.contentKeys} content keys.`);
  }
}
