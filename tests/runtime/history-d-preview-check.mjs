import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const options = { cwd: root, encoding: "utf8", timeout: 20000 };
const discovered = JSON.parse(execFileSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"),
  "list", "--project", "preview", "--json"], options));
const paths = discovered.map(({ file }) => file.replaceAll("\\", "/"));
const discoveredFiles = new Set(paths.map((file) => file.split("/").at(-1)));
for (const file of ["chromeShim.test.ts", "scaling.test.ts", "drawerMotion.test.ts"]) assert.ok(discoveredFiles.has(file), file);
assert.ok(paths.every((file) => file.includes("dev/ui-preview/")));
execFileSync("npm", ["run", "ui:preview:typecheck"], { ...options, stdio: "inherit" });

const result = await build({ configFile: join(root, "dev/ui-preview/vite.config.ts"), logLevel: "silent",
  build: { write: false, reportCompressedSize: false } });
const output = (Array.isArray(result) ? result : [result]).flatMap((entry) => entry.output);
const emitted = new Set(output.map(({ fileName }) => fileName));
for (const name of ["index.html", "surfaces.html", "surface-frame.html", "player-menu.html", "native.html", "prompts.html", "translation-live.html"]) {
  const page = output.find(({ fileName }) => fileName === name);
  assert.equal(page?.type, "asset", name);
  const scripts = [...String(page.source).matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)];
  assert.ok(scripts.length > 0, name);
  for (const [, source] of scripts) assert.ok(emitted.has(source.replace(/^\//, "")), source);
}
console.log(`D142 44aef0c 580dd62 75220f5 ba620c3: ${discovered.length} preview tests discovered, typecheck passed, seven HTML entries built`);
