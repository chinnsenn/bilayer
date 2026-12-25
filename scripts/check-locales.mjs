import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKeys } from "i18next-cli";
import i18nextConfig from "../i18next.config.mjs";

export const localeDirectory = fileURLToPath(new URL("../extension/locales/", import.meta.url));
export const localeRegistryPath = join(localeDirectory, "index.json");
export const sourceHashesPath = join(localeDirectory, "source-hashes.json");
export const manifestKeys = Object.freeze(["extName", "extDescription", "extActionTitle"]);

export function readLocaleEntries(rootDir = projectRoot) {
  const path = join(rootDir, "extension/locales/index.json");
  return Object.freeze(JSON.parse(readFileSync(path, "utf8")).map((entry) => Object.freeze({ ...entry })));
}

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
export const localeEntries = readLocaleEntries();
export const locales = Object.freeze(localeEntries.map((entry) => entry.id));

export const pluralSuffixPattern = /^(.+)_(zero|one|two|few|many|other)$/;
const CJK_FALLBACK_PATTERN = /defaultValue\s*:\s*(["'`])(?:\\.|(?!\1).)*[\u4e00-\u9fff](?:\\.|(?!\1).)*\1/;
const SOURCE_ROOTS = ["ui/src", "extension/src", "entrypoints"];
const DYNAMIC_STAGE_KEYS = [
  "diagnosticsStage_read_settings",
  "diagnosticsStage_resolve_context",
  "diagnosticsStage_identity",
  "diagnosticsStage_cache_prepare",
  "diagnosticsStage_before_dispatch",
  "diagnosticsStage_dispatched",
  "diagnosticsStage_repair_prepare",
];

export function pluralCategoriesFor(bcp47) {
  return [...new Intl.PluralRules(bcp47).resolvedOptions().pluralCategories];
}

export function splitPluralKey(key) {
  const match = pluralSuffixPattern.exec(key);
  return match ? { base: match[1], category: match[2] } : null;
}

export function pluralBasesFromEnglish(enBundle) {
  const bases = new Set();
  for (const key of Object.keys(enBundle)) {
    const split = splitPluralKey(key);
    if (!split) continue;
    if (Object.hasOwn(enBundle, `${split.base}_other`)) {
      bases.add(split.base);
    }
  }
  return bases;
}

export function expectedKeysForLocale(enBundle, entry, pluralBases = pluralBasesFromEnglish(enBundle)) {
  const categories = pluralCategoriesFor(entry.bcp47);
  const expected = [];
  for (const key of Object.keys(enBundle)) {
    const split = splitPluralKey(key);
    if (split && pluralBases.has(split.base)) continue;
    expected.push(key);
  }
  for (const base of pluralBases) {
    for (const category of categories) {
      expected.push(`${base}_${category}`);
    }
  }
  return expected.sort();
}

function englishSourceForHash(enBundle, key, pluralBases = pluralBasesFromEnglish(enBundle)) {
  const split = splitPluralKey(key);
  if (split && pluralBases.has(split.base)) {
    const parts = ["zero", "one", "two", "few", "many", "other"]
      .filter((category) => Object.hasOwn(enBundle, `${split.base}_${category}`))
      .map((category) => `${category}:${enBundle[`${split.base}_${category}`]}`);
    return parts.join("\0");
  }
  return enBundle[key];
}

export function computeSourceHash(enBundle, key, pluralBases = pluralBasesFromEnglish(enBundle)) {
  const source = englishSourceForHash(enBundle, key, pluralBases);
  if (typeof source !== "string") return "";
  return createHash("sha256").update(source, "utf8").digest("hex").slice(0, 8);
}

export function readSourceHashes(rootDir = projectRoot) {
  const path = join(rootDir, "extension/locales/source-hashes.json");
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8"));
}

export function buildSourceHashes(bundles = readLocales(), entries = localeEntries) {
  const result = {};
  const enBundle = bundles.en ?? {};
  const pluralBases = pluralBasesFromEnglish(enBundle);
  const hashCache = new Map();
  for (const entry of entries) {
    if (entry.id === "en") continue;
    const bundle = bundles[entry.id] ?? {};
    const hashes = {};
    for (const key of Object.keys(bundle).sort()) {
      let hash = hashCache.get(key);
      if (hash === undefined) {
        hash = computeSourceHash(enBundle, key, pluralBases);
        hashCache.set(key, hash);
      }
      if (hash) hashes[key] = hash;
    }
    result[entry.id] = hashes;
  }
  return result;
}

export function readLocales(entries = localeEntries, rootDir = projectRoot) {
  return Object.fromEntries(entries.map((entry) => [
    entry.id,
    JSON.parse(readFileSync(join(rootDir, "extension/locales", `${entry.id}.json`), "utf8")),
  ]));
}

function parameters(text) {
  return [...new Set([...text.matchAll(/{{\s*(p[1-3])\s*}}/g)].map((match) => match[1]))].sort().join(",");
}

function referenceEnglishKey(enBundle, key) {
  if (Object.hasOwn(enBundle, key)) return key;
  const split = splitPluralKey(key);
  if (split && Object.hasOwn(enBundle, `${split.base}_other`)) return `${split.base}_other`;
  return null;
}

export function checkLocales(bundles, options = {}) {
  const useRepoBundles = bundles === undefined;
  const entries = options.entries ?? localeEntries;
  const resolvedBundles = useRepoBundles ? readLocales(entries, options.rootDir ?? projectRoot) : bundles;
  const allowNonStrictGaps = options.allowNonStrictGaps === true;
  const sourceHashes = options.sourceHashes !== undefined
    ? options.sourceHashes
    : (useRepoBundles ? readSourceHashes(options.rootDir ?? projectRoot) : null);

  const enBundle = resolvedBundles.en;
  if (!enBundle || typeof enBundle !== "object") throw new Error("en: missing English source bundle");
  const enKeys = Object.keys(enBundle).sort();
  const pluralBases = pluralBasesFromEnglish(enBundle);
  const hashCache = new Map();
  const gaps = {};

  for (const entry of entries) {
    const locale = entry.id;
    const bundle = resolvedBundles[locale];
    if (!bundle || typeof bundle !== "object") {
      throw new Error(`${locale}: missing locale bundle`);
    }
    const expectedKeys = expectedKeysForLocale(enBundle, entry, pluralBases);
    const expectedSet = new Set(expectedKeys);
    const actualKeys = Object.keys(bundle).sort();
    const extra = actualKeys.filter((key) => !expectedSet.has(key));
    const missing = expectedKeys.filter((key) => !Object.hasOwn(bundle, key));

    if (extra.length > 0) {
      throw new Error(`${locale}: locale keys differ from en (unexpected: ${extra.slice(0, 10).join(", ")})`);
    }
    for (const key of manifestKeys) {
      if (!Object.hasOwn(bundle, key) || typeof bundle[key] !== "string" || !bundle[key]) {
        throw new Error(`${locale}.${key}: manifest key is required and must be non-empty`);
      }
    }
    for (const key of actualKeys) {
      const text = bundle[key];
      if (typeof text !== "string" || !text) throw new Error(`${locale}.${key}: expected non-empty string`);
      if (/\$\d/.test(text) || /{{(?!\s*p[1-3]\s*}})/.test(text)) throw new Error(`${locale}.${key}: invalid parameter`);
      const refKey = referenceEnglishKey(enBundle, key);
      if (refKey && parameters(text) !== parameters(enBundle[refKey])) {
        throw new Error(`${locale}.${key}: parameter set differs from en`);
      }
    }

    const stale = [];
    if (locale !== "en" && sourceHashes) {
      const recorded = sourceHashes[locale] ?? {};
      for (const key of actualKeys) {
        let expectedHash = hashCache.get(key);
        if (expectedHash === undefined) {
          expectedHash = computeSourceHash(enBundle, key, pluralBases);
          hashCache.set(key, expectedHash);
        }
        if (recorded[key] !== expectedHash) stale.push(key);
      }
    }

    if (missing.length > 0 || stale.length > 0) {
      const isStrict = entry.strict === true || !allowNonStrictGaps;
      if (isStrict) {
        const parts = [];
        if (missing.length > 0) parts.push(`missing ${missing.length} (${missing.slice(0, 10).join(", ")})`);
        if (stale.length > 0) parts.push(`stale ${stale.length} (${stale.slice(0, 10).join(", ")})`);
        throw new Error(`${locale}: locale keys differ from en — ${parts.join("; ")}`);
      }
      gaps[locale] = { missing, stale };
    }
  }

  return {
    keys: enKeys.length,
    parameterKeys: enKeys.filter((key) => parameters(enBundle[key])).length,
    gaps,
  };
}

function listSourceFiles(rootDir) {
  const files = [];
  const legacyUiPrefix = join(rootDir, "extension/src/ui") + sep;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (fullPath + sep === legacyUiPrefix || entry.name === "node_modules") continue;
        walk(fullPath);
      } else if (/\.(ts|js|vue)$/.test(entry.name) && !/\.test\.(ts|js|mjs)$/.test(entry.name)) {
        files.push(fullPath);
      }
    }
  };
  for (const root of SOURCE_ROOTS) {
    const dir = join(rootDir, root);
    try {
      walk(dir);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return files;
}

export function checkNoChineseFallbacks(rootDir = projectRoot) {
  const offenders = [];
  for (const file of listSourceFiles(rootDir)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (CJK_FALLBACK_PATTERN.test(line)) {
        offenders.push(`${relative(rootDir, file).split(sep).join("/")}:${index + 1}`);
      }
    });
  }
  if (offenders.length > 0) {
    throw new Error(`Chinese defaultValue fallback found in source: ${offenders.join(", ")}`);
  }
  return { checkedFiles: listSourceFiles(rootDir).length };
}

function readDiagnosticReasonKeys(rootDir) {
  const text = readFileSync(join(rootDir, "extension/src/diagnosticsTypes.ts"), "utf8");
  const match = text.match(/export const DIAGNOSTIC_REASONS\s*=\s*\{([\s\S]*?)\}\s*as const/);
  if (!match) return [];
  return [...match[1].matchAll(/^\s*([a-z0-9_]+)\s*:/gm)].map((entry) => `diagnosticsReason_${entry[1]}`);
}

export async function extractUsedKeys(rootDir = projectRoot) {
  const fileErrors = [];
  const logger = { info() {}, warn() {}, error() {} };
  const input = i18nextConfig.extract.input.map((pattern) => join(rootDir, pattern));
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
    throw new Error(`i18next-cli failed to parse source files:\n${fileErrors.join("\n")}`);
  }
  const keys = new Set([...allKeys.values()].map((entry) => entry.key));
  for (const key of DYNAMIC_STAGE_KEYS) keys.add(key);
  for (const key of readDiagnosticReasonKeys(rootDir)) keys.add(key);
  return [...keys].sort();
}

export async function checkLocaleUsage({
  bundles,
  extractedKeys,
  rootDir = projectRoot,
  entries = localeEntries,
  allowNonStrictGaps = false,
} = {}) {
  const resolvedBundles = bundles ?? readLocales(entries, rootDir);
  const usedKeys = extractedKeys ?? await extractUsedKeys(rootDir);
  const enBundle = resolvedBundles.en ?? {};
  const pluralBases = pluralBasesFromEnglish(enBundle);
  const missing = [];
  const nonStrictMissing = [];
  for (const entry of entries) {
    const bundle = resolvedBundles[entry.id];
    const categories = pluralCategoriesFor(entry.bcp47);
    const checked = new Set();
    for (const key of usedKeys) {
      const split = splitPluralKey(key);
      if (split && pluralBases.has(split.base)) {
        for (const category of categories) {
          const pluralKey = `${split.base}_${category}`;
          if (checked.has(pluralKey)) continue;
          checked.add(pluralKey);
          if (!Object.hasOwn(bundle, pluralKey)) {
            if (entry.strict === true || !allowNonStrictGaps) missing.push(`${entry.id}.${pluralKey}`);
            else nonStrictMissing.push(`${entry.id}.${pluralKey}`);
          }
        }
        continue;
      }
      if (checked.has(key)) continue;
      checked.add(key);
      if (!Object.hasOwn(bundle, key)) {
        if (entry.strict === true || !allowNonStrictGaps) missing.push(`${entry.id}.${key}`);
        else nonStrictMissing.push(`${entry.id}.${key}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing locale entries used in source (${missing.length}): ${missing.slice(0, 20).join(", ")}`);
  }
  return { usedKeys: usedKeys.length, nonStrictMissing };
}

function logGaps(gaps) {
  for (const [locale, detail] of Object.entries(gaps)) {
    console.warn(`[locales] non-strict gap in ${locale}: ${detail.missing.length} missing, ${detail.stale.length} stale`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allowNonStrictGaps = process.argv.includes("--allow-non-strict-gaps")
    || process.env.BILAYER_ALLOW_LOCALE_GAPS === "1";
  const result = checkLocales(undefined, { allowNonStrictGaps });
  const usage = await checkLocaleUsage({ allowNonStrictGaps });
  checkNoChineseFallbacks();
  logGaps(result.gaps);
  console.log(`Locales checked: ${locales.join(" / ")}, ${result.keys} keys, ${result.parameterKeys} parameter keys, ${usage.usedKeys} used keys verified, 0 Chinese fallbacks.`);
}
