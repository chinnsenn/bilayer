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

/** 复数条目按整组取文：任一形式变化都算这组文案变过。 */
function textForHash(bundle, key, pluralBases) {
  const split = splitPluralKey(key);
  if (split && pluralBases.has(split.base)) {
    const parts = ["zero", "one", "two", "few", "many", "other"]
      .filter((category) => Object.hasOwn(bundle, `${split.base}_${category}`))
      .map((category) => `${category}:${bundle[`${split.base}_${category}`]}`);
    return parts.join("\0");
  }
  return bundle[key];
}

function computeTextHash(bundle, key, pluralBases) {
  const text = textForHash(bundle, key, pluralBases);
  if (typeof text !== "string") return "";
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
}

/** source-hashes.json 的一条记录：英文哈希与当时译文哈希，格式 `<en>:<translation>`。 */
export function computeSourceRecord(enBundle, bundle, key, pluralBases = pluralBasesFromEnglish(enBundle)) {
  return `${computeTextHash(enBundle, key, pluralBases)}:${computeTextHash(bundle, key, pluralBases)}`;
}

export function readSourceHashes(rootDir = projectRoot) {
  const path = join(rootDir, "extension/locales/source-hashes.json");
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * 更新「译文对应哪版英文」的记录。英文变了而译文没变的条目保留旧记录，继续报 stale；
 * 只有译文也改过，或经 accepted 明确确认无需改动，才算跟上新英文。
 * accepted 的元素为 `key`（全部语言）或 `locale:key`；复数条目写不带后缀的 base 或任一形式均可。
 */
export function updateSourceHashes(bundles, recorded = {}, { entries = localeEntries, accepted = [] } = {}) {
  const enBundle = bundles.en ?? {};
  const pluralBases = pluralBasesFromEnglish(enBundle);
  const unitOf = (key) => {
    const split = splitPluralKey(key);
    return split && pluralBases.has(split.base) ? split.base : key;
  };
  const translated = entries.filter((entry) => entry.id !== "en");
  const acceptedUnits = new Set();
  for (const item of accepted) {
    const separator = item.indexOf(":");
    const locale = separator < 0 ? null : item.slice(0, separator);
    const unit = unitOf(item.slice(separator + 1));
    if (locale !== null && !translated.some((entry) => entry.id === locale)) throw new Error(`--accept ${item}: unknown locale`);
    if (!pluralBases.has(unit) && !Object.hasOwn(enBundle, unit)) throw new Error(`--accept ${item}: unknown key`);
    for (const entry of translated) if (locale === null || entry.id === locale) acceptedUnits.add(`${entry.id}:${unit}`);
  }

  const hashes = {};
  const stale = {};
  for (const { id } of translated) {
    const bundle = bundles[id] ?? {};
    const previous = recorded[id] ?? {};
    hashes[id] = {};
    const kept = [];
    for (const key of Object.keys(bundle).sort()) {
      const current = computeSourceRecord(enBundle, bundle, key, pluralBases);
      const [enHash, textHash] = current.split(":");
      const [previousEn, previousText] = (previous[key] ?? "").split(":");
      // previousText 缺失是只记英文哈希的旧格式：无从得知译文是否改过，按没改处理。
      const outdated = previousEn && previousEn !== enHash && (previousText === undefined || previousText === textHash);
      if (outdated && !acceptedUnits.has(`${id}:${unitOf(key)}`)) {
        hashes[id][key] = previous[key];
        kept.push(key);
      } else {
        hashes[id][key] = current;
      }
    }
    if (kept.length > 0) stale[id] = kept;
  }
  return { hashes, stale };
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
    const unrecorded = [];
    if (locale !== "en" && sourceHashes) {
      const recorded = sourceHashes[locale] ?? {};
      for (const key of actualKeys) {
        const current = computeSourceRecord(enBundle, bundle, key, pluralBases);
        if (recorded[key] === current) continue;
        // 译文改了却没登记：不拦下的话，下次英文变化时会被误认成“译文已跟上”。
        if (recorded[key]?.split(":")[0] === current.split(":")[0]) unrecorded.push(key);
        else stale.push(key);
      }
    }

    if (missing.length > 0 || stale.length > 0 || unrecorded.length > 0) {
      const isStrict = entry.strict === true || !allowNonStrictGaps;
      if (isStrict) {
        const parts = [];
        const list = (label, keys) => { if (keys.length > 0) parts.push(`${label} ${keys.length} (${keys.slice(0, 10).join(", ")})`); };
        list("missing", missing);
        list("stale", stale);
        list("unrecorded", unrecorded);
        const hint = stale.length + unrecorded.length > 0 ? "; run npm run locales:sync-hashes after updating the translation" : "";
        throw new Error(`${locale}: locale keys differ from en — ${parts.join("; ")}${hint}`);
      }
      gaps[locale] = { missing, stale, unrecorded };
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

export function logGaps(gaps) {
  for (const [locale, detail] of Object.entries(gaps)) {
    console.warn(`[locales] non-strict gap in ${locale}: ${detail.missing.length} missing, ${detail.stale.length} stale, ${detail.unrecorded.length} unrecorded`);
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
