import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "vitest";
import { checkArchitecture } from "../../scripts/check-architecture.mjs";
import { temporaryDirectory } from "./helpers/packageFixture.mjs";

function writeTree(directory, files) {
  for (const [path, body] of Object.entries(files)) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
}

test("D175 7b30aa15 a5a88866 contract addition: ordered alias resolution follows reachable barrel edges only", (context) => {
  const dir = temporaryDirectory(context, "bilayer-history-e-arch-");
  const origin = "extension/src/content/fixture.ts";
  const target = "@rt/impl/worker";
  const bare = JSON.stringify(target);
  writeTree(dir, { "extension/src/background/impl/worker.ts": "export const run = 1;",
    "extension/src/shared/worker.ts": "export const run = 2;",
    "extension/src/shared/barrel.ts": `export { run } from ${bare};` });
  const entries = [
    [`import { run } from ${bare};\nexport { run };`, true],
    [`export const load = () => import(\`${target}\`);`, true],
    ['export { run } from "../shared/barrel.js";', true],
    [`// import ${bare};\nexport const note = 'export * from ${bare}';`, false],
    ["export const load = () => Promise.resolve(2);", false],
  ];
  for (const sharedFirst of [false, true]) {
    const order = [["@rt", "extension/src/background"], ["@rt/impl", "extension/src/shared"]];
    const alias = Object.fromEntries(sharedFirst ? order.toReversed() : order);
    for (const [code, reachable] of entries) {
      writeTree(dir, { "wxt.config.ts": `export default defineConfig({ alias: ${JSON.stringify(alias)} });`, [origin]: code });
      const errors = checkArchitecture(dir);
      const edges = errors.filter((error) => error.startsWith(`[layer-isolation] ${origin} ->`));
      assert.equal(edges.length, Number(!sharedFirst && reachable), `${sharedFirst}: ${code}: ${errors.join("; ")}`);
      if (edges.length) assert.match(edges[0], /extension\/src\/background\/impl\/worker\.ts/);
    }
  }
});

test("D175 7b30aa15 a5a88866 contract addition: architecture gates independently detect credential reads, CSS edges and fixture roles", (context) => {
  const dir = temporaryDirectory(context, "bilayer-history-e-arch-");
  const utilities = '@import "tailwindcss/utilities.css" layer(utilities) source(none);';
  for (let mask = 0; mask < 8; mask++) {
    const wrongCss = Boolean(mask & 1);
    const wrongCredentials = Boolean(mask & 2);
    const wrongFixture = Boolean(mask & 4);
    writeTree(dir, {
      "extension/src/content/fixture.ts": wrongCredentials ? 'export const read = () => chrome.storage.local.get("providers");'
        : 'export const read = () => chrome.storage.local.get("enabled");',
      "ui/src/styles/app-soft.css": utilities,
      "ui/src/styles/player-soft.css": utilities,
      "ui/src/player-menu/fixture.ts": `import css from "../styles/${wrongCss ? "app" : "player"}-soft.css?inline"; export { css };`,
      "cases/fixture.json": JSON.stringify(wrongFixture ? { cases: [], contractGuards: [] } : { response: "1\tok", expectedItems: [] }),
    });
    const issues = checkArchitecture(dir);
    assert.deepEqual(issues.map((issue) => issue.split("]")[0].slice(1)).toSorted(), [
      ...(wrongCss ? ["css-surface-isolation"] : []),
      ...(wrongCredentials ? ["content-no-credentials"] : []),
      ...(wrongFixture ? ["case-layout"] : []),
    ].toSorted(), issues.join("\n"));
  }
});
