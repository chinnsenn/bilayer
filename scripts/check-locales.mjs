import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const locales = Object.freeze(["en", "zh_CN"]);
export const localeDirectory = fileURLToPath(new URL("../extension/locales/", import.meta.url));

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkLocales();
  console.log(`Locales checked: ${locales.join(" / ")}, ${result.keys} keys, ${result.parameterKeys} parameter keys.`);
}
