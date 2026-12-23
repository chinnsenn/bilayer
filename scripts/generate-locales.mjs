import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkLocales, locales, readLocales } from "./check-locales.mjs";

export const manifestKeys = Object.freeze(["extName", "extDescription", "extActionTitle"]);
export function generateLocales() {
  const bundles = readLocales();
  checkLocales(bundles);
  for (const locale of locales) {
    const directory = new URL(`../extension/_locales/${locale}/`, import.meta.url);
    mkdirSync(directory, { recursive: true });
    const messages = Object.fromEntries(manifestKeys.map((key) => [key, { message: bundles[locale][key] }]));
    writeFileSync(new URL("messages.json", directory), JSON.stringify(messages, null, 2) + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  generateLocales();
  console.log(`Manifest locales generated: ${locales.length} languages × ${manifestKeys.length} keys.`);
}
