import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKeys } from "i18next-cli";
import i18nextConfig from "../i18next.config.mjs";

export const locales = Object.freeze(["en", "zh_CN"]);
export const localeDirectory = fileURLToPath(new URL("../extension/locales/", import.meta.url));
const projectRoot = fileURLToPath(new URL("..", import.meta.url));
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

export function readLocales() {
  return Object.fromEntries(locales.map((locale) => [locale,
    JSON.parse(readFileSync(new URL(`../extension/locales/${locale}.json`, import.meta.url), "utf8")),
  ]));
}

export function checkLocales(bundles = readLocales()) {
  const keys = Object.keys(bundles.en).sort();
  const parameters = (text) => [...new Set([...text.matchAll(/{{\s*(p[1-3])\s*}}/g)].map((match) => match[1]))].sort().join(",");
  for (const locale of locales) {
    const bundle = bundles[locale];
    if (JSON.stringify(Object.keys(bundle).sort()) !== JSON.stringify(keys)) throw new Error(`${locale}: locale keys differ from en`);
    for (const key of keys) {
      const text = bundle[key];
      if (typeof text !== "string" || !text) throw new Error(`${locale}.${key}: expected non-empty string`);
      if (/\$\d/.test(text) || /{{(?!\s*p[1-3]\s*}})/.test(text)) throw new Error(`${locale}.${key}: invalid parameter`);
      if (parameters(text) !== parameters(bundles.en[key])) throw new Error(`${locale}.${key}: parameter set differs from en`);
    }
  }
  return { keys: keys.length, parameterKeys: keys.filter((key) => parameters(bundles.en[key])).length };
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

export async function checkLocaleUsage({ bundles = readLocales(), extractedKeys, rootDir = projectRoot } = {}) {
  const usedKeys = extractedKeys ?? await extractUsedKeys(rootDir);
  const missing = [];
  for (const locale of locales) {
    const bundle = bundles[locale];
    for (const key of usedKeys) {
      if (!Object.hasOwn(bundle, key)) missing.push(`${locale}.${key}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing locale entries used in source (${missing.length}): ${missing.slice(0, 20).join(", ")}`);
  }
  return { usedKeys: usedKeys.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkLocales();
  const usage = await checkLocaleUsage();
  checkNoChineseFallbacks();
  console.log(`Locales checked: ${locales.join(" / ")}, ${result.keys} keys, ${result.parameterKeys} parameter keys, ${usage.usedKeys} used keys verified, 0 Chinese fallbacks.`);
}
