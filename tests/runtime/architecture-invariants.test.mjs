import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitecture } from "../../scripts/check-architecture.mjs";
import { TRANSLATION_BLOCK_WATCHDOG_MS } from "../../extension/src/translationBlockContract";
import { BLOCK_TIMEOUTS } from "../../extension/src/background/translation_block_executor";

function withTempRepo(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "bilayer-arch-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const scopedUtilities = '@import "tailwindcss/utilities.css" layer(utilities) source(none);';

describe("architecture invariants", () => {
  it("passes against the live repository", () => {
    expect(checkArchitecture()).toEqual([]);
  }, 30_000); // 扫描整个仓库，本地约 1.5s，Node 22 CI runner 上会超过默认 5s

  it("enforces watchdog timeout headroom over background prepare + first-line hard cap", () => {
    expect(TRANSLATION_BLOCK_WATCHDOG_MS).toBeGreaterThanOrEqual(
      BLOCK_TIMEOUTS.prepareMs + BLOCK_TIMEOUTS.firstLineHardMs + 5000,
    );
  });

  it("rejects cross-layer content <-> background imports and background englishFallback import", () => {
    const errors = withTempRepo(
      {
        "extension/src/content/bad.ts": 'import { x } from "../background/provider_service";\nexport const y = x;\n',
        "extension/src/background/bad.ts":
          'import { a } from "../content/overlay";\nimport { englishFallback } from "../englishFallback";\nexport { a, englishFallback };\n',
      },
      (dir) => checkArchitecture(dir),
    );
    expect(errors.some((e) => e.includes("[layer-isolation]") && e.includes("content/bad.ts"))).toBe(true);
    expect(errors.some((e) => e.includes("[layer-isolation]") && e.includes("background/bad.ts"))).toBe(true);
    expect(errors.some((e) => e.includes("[background-no-fallback]"))).toBe(true);
  });

  it("resolves WXT aliases on direct imports, barrels, and literal dynamic imports", () => {
    const errors = withTempRepo(
      {
        "wxt.config.ts": 'export default defineConfig({ srcDir: "ui/src", alias: { "@shared": "extension/src" } });',
        "extension/src/content/forward.ts": 'export * from "@@/extension/src/background/service.js";',
        "extension/src/content/lazy.ts": 'export const load = () => import(`~~/extension/src/background/service`);',
        "extension/src/content/glob.ts": 'export const load = import.meta.glob("../background/*.ts");',
        "extension/src/content/computed.ts": 'export const load = (name: string) => import(name);',
        "extension/src/background/worker.ts": 'import { load } from "~/shared/forward";',
        "ui/src/shared/forward.ts": 'export { load } from "@/shared/barrel";',
        "ui/src/shared/barrel.ts":
          'export const load = () => import("@shared/content/forward", { with: { mode: "test" } });',
        "extension/src/background/service.ts": "export const unrelated = 1;",
      },
      checkArchitecture,
    );
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/\[layer-isolation\].*content\/forward\.ts -> .*background\/service\.ts/),
      expect.stringMatching(/\[layer-isolation\].*content\/lazy\.ts -> .*background\/service\.ts/),
      expect.stringMatching(/\[layer-isolation\].*background\/worker\.ts -> .*\/forward\.ts -> .*\/barrel\.ts -> .*content\/forward\.ts/),
      expect.stringMatching(/\[layer-isolation\].*content\/glob\.ts.*no static import path/),
      expect.stringMatching(/\[layer-isolation\].*content\/computed\.ts.*no static import path/),
    ]));
  });

  it("uses the first matching WXT alias when configured prefixes overlap", () => {
    expect(withTempRepo({
      "wxt.config.ts": `export default defineConfig({ alias: {
        "@runtime": "extension/src", "@runtime/background": "extension/src/shared",
      } });`,
      "extension/src/content/reader.ts": 'export const open = () => import("@runtime/background/worker");',
      "extension/src/background/worker.ts": "export const run = () => {};",
      "extension/src/shared/worker.ts": "export const run = () => {};",
    }, checkArchitecture)).toEqual([
      "[layer-isolation] extension/src/content/reader.ts -> extension/src/background/worker.ts (@runtime/background/worker)",
    ]);
  });

  it("allows shared contracts and ignores import-shaped strings and comments", () => {
    expect(withTempRepo({
      "extension/src/translationBlockContract.ts": "export const deadline = 45000; export type Cue = string;",
      "extension/src/content/reader.ts": `
        import { deadline } from "@@/extension/src/translationBlockContract";
        // import "../background/worker";
        export const note = 'export * from "../background/worker"';
        export const read = () => deadline;
      `,
      "extension/src/background/worker.ts":
        'export type { Cue } from "~~/extension/src/translationBlockContract";\n' +
        'export const later = () => import(`../translationBlockContract`);',
    }, checkArchitecture)).toEqual([]);
  });

  it("follows the render projection through helpers and reports forbidden owners and ambient effects", () => {
    expect(withTempRepo({
      "extension/src/content/translation_render_model.ts": 'export { project } from "../project";',
      "extension/src/project.ts": 'export { project } from "./format";',
      "extension/src/format.ts": `
        export const project = () => import("@@/extension/src/content/translation_prefetch_scheduler");
        export const send = globalThis["fetch"];
        export const { setTimeout: retry } = globalThis;
      `,
      "extension/src/content/translation_prefetch_scheduler.ts": "export const dispatch = () => {};",
    }, checkArchitecture)).toEqual([
      "[render-projection-purity] extension/src/content/translation_render_model.ts -> extension/src/project.ts -> extension/src/format.ts -> extension/src/content/translation_prefetch_scheduler.ts",
      "[render-projection-purity] extension/src/format.ts accesses ambient fetch",
      "[render-projection-purity] extension/src/format.ts accesses ambient setTimeout",
    ]);
  });

  it("allows pure local helpers, type contracts, and a local binding that shares an ambient name", () => {
    expect(withTempRepo({
      "extension/src/content/translation_render_model.ts": `
        import type { PortLike } from "./translation_prefetch_scheduler";
        export { project } from "../pure";
        export type RenderPort = PortLike;
      `,
      "extension/src/pure.ts": `
        export { project } from "./helper";
        export const fallback = "";
      `,
      "extension/src/helper.ts": `
        import { fallback } from "./pure";
        const fetch = (value: string) => value.trim();
        const window = { fetch };
        const { fetch: format } = window;
        export const project = ({ fetch: text }: { fetch: string }) => format(text) || fallback;
      `,
      "extension/src/content/translation_prefetch_scheduler.ts":
        'export type PortLike = object; export const dispatch = () => globalThis.fetch("/queue");',
    }, checkArchitecture)).toEqual([]);
  });

  it("rejects cross-surface CSS through a Vue style src, a CSS reference, and a Tailwind scan", () => {
    const errors = withTempRepo({
      "ui/src/styles/app-soft.css": scopedUtilities,
      "ui/src/styles/player-soft.css": `${scopedUtilities}\n@import url("./player-pieces.css") layer(player);`,
      "ui/src/styles/player-pieces.css": '@reference "@/styles/app-soft.css";\n@source "../popup/**/*.vue";',
      "ui/src/settings/Screen.vue": '<template><main /></template><style scoped src="./screen.css" />',
      "ui/src/settings/screen.css": '@import url(../styles/player-soft.css);',
    }, checkArchitecture);
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/\[css-surface-isolation\] page: .*Screen\.vue -> .*screen\.css -> .*player-soft\.css/),
      expect.stringMatching(/\[css-surface-isolation\] player: .*player-soft\.css -> .*player-pieces\.css -> .*app-soft\.css/),
      expect.stringMatching(/\[css-surface-isolation\] player: .*player-pieces\.css -> ui\/src\/popup/),
    ]));
  });

  it("requires surface CSS on deployed entries and keeps the player stylesheet inline", () => {
    expect(withTempRepo({
      "entrypoints/popup/main.ts": "export {};",
      "entrypoints/bilayer.content.ts": 'import "@/styles/player-wrapper.css";',
      "ui/src/styles/app-soft.css": scopedUtilities,
      "ui/src/styles/player-soft.css": scopedUtilities,
      "ui/src/styles/player-wrapper.css": '@import "./player-soft.css";',
      "ui/vite.config.ts": "export default {};",
    }, checkArchitecture)).toEqual(expect.arrayContaining([
      expect.stringMatching(/\[css-entrypoint\].*entrypoints\/popup\/main\.ts.*app-soft\.css/),
      expect.stringMatching(/\[css-entrypoint\].*entrypoints\/bilayer\.content\.ts.*player-wrapper\.css.*\?inline/),
      expect.stringMatching(/\[production-build-config\].*ui\/vite\.config\.ts/),
    ]));
  });

  it("requires applied surface styles when entries only reference or read them", () => {
    expect(withTempRepo({
      "entrypoints/settings/main.ts": 'import "@/styles/app-wrapper.css";',
      "entrypoints/popup/main.ts": 'import "@/styles/app-soft.css?inline";',
      "entrypoints/bilayer.content.ts": 'import styles from "@/styles/player-soft.css?raw";',
      "ui/src/styles/app-wrapper.css": '@reference "./app-soft.css";',
      "ui/src/styles/app-soft.css": scopedUtilities,
      "ui/src/styles/player-soft.css": scopedUtilities,
    }, checkArchitecture)).toEqual([
      "[css-entrypoint] entrypoints/settings/main.ts must load ui/src/styles/app-soft.css",
      "[css-entrypoint] entrypoints/popup/main.ts must load ui/src/styles/app-soft.css",
      "[css-entrypoint] entrypoints/bilayer.content.ts must load ui/src/styles/player-soft.css",
    ]);
  });

  it("allows shared CSS, correct production entry wiring and the independent preview config", () => {
    expect(withTempRepo({
      "wxt.config.ts": 'export default defineConfig({ srcDir: "ui/src" });',
      "entrypoints/settings/main.ts": 'import Screen from "@/settings/Screen.vue";',
      "entrypoints/popup/main.ts": 'import "~/styles/app-soft.css";',
      "entrypoints/onboarding/main.ts": 'import "@/styles/app-soft.css";',
      "entrypoints/bilayer.content.ts": 'import styles from "@/styles/player-wrapper.css?inline";',
      "ui/src/settings/Screen.vue":
        '<script setup lang="ts">import "@/styles/app-soft.css";</script><template><main /></template>',
      "ui/src/styles/app-soft.css": `${scopedUtilities}\n@import "./common.css";\n@source "../settings";`,
      "ui/src/styles/player-soft.css": `${scopedUtilities}\n@import "./common.css";`,
      "ui/src/styles/player-wrapper.css": '@import "./player-soft.css";',
      "ui/src/styles/common.css": '/* @source "../../../dev/ui-preview"; */\n.box { color: red; }',
      "dev/ui-preview/vite.config.ts": "export default {};",
    }, checkArchitecture)).toEqual([]);
  });

  it("rejects direct UI owner bypasses while allowing view intents, type imports, and existing controller roles", () => {
    const files = {
      "ui/src/components/soft/BlCard.vue": '<script setup>import "@/styles/app-soft.css";</script>',
      "ui/src/settings/groups/AiGroup.vue": '<script setup>const open = () => import("./DataGroup.vue");</script>',
      "ui/src/composables/useSettings.ts": 'export { default } from "@/settings/groups/AiGroup.vue";',
      "ui/src/settings/cache/CacheSettings.vue":
        '<script setup>import { clearCache } from "@/lib/runtime";</script>',
      "ui/src/settings/groups/AppearanceGroup.vue":
        '<script setup>const storage = globalThis["chrome"].storage;</script>',
      "ui/src/lib/runtime.ts": "export const clearCache = () => {};",
      "ui/src/settings/groups/DataGroup.vue": '<script setup>import { clearCache } from "@/lib/runtime";</script>',
      "ui/src/settings/cache/useCacheStats.ts": 'import { clearCache } from "@/lib/runtime";',
    };
    const errors = withTempRepo(files, checkArchitecture);
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/\[ui-import-boundary\].*BlCard\.vue.*app-soft\.css/),
      expect.stringMatching(/\[ui-import-boundary\].*AiGroup\.vue.*DataGroup\.vue/),
      expect.stringMatching(/\[ui-import-boundary\].*useSettings\.ts.*AiGroup\.vue/),
      expect.stringMatching(/\[ui-import-boundary\].*CacheSettings\.vue.*lib\/runtime/),
      expect.stringMatching(/\[ui-import-boundary\].*AppearanceGroup\.vue accesses ambient chrome/),
    ]));
    expect(withTempRepo({
      ...files,
      "ui/src/components/soft/BlCard.vue": '<script setup>import { ref } from "vue";</script>',
      "ui/src/settings/groups/AiGroup.vue":
        '<script setup>import Card from "./SettingsTransferCard.vue";</script>',
      "ui/src/composables/useSettings.ts": 'import type { SettingsState } from "@/lib/storage";',
      "ui/src/settings/groups/AppearanceGroup.vue":
        '<script setup lang="ts">import type { SettingsState } from "@/lib/storage";</script>',
      "ui/src/settings/cache/CacheSettings.vue":
        '<script setup>import { useCacheStats } from "./useCacheStats";</script>',
    }, checkArchitecture)).toEqual([]);
  });

  it("rejects provider direct writes from UI/content and credential reads from content", () => {
    const errors = withTempRepo(
      {
        "ui/src/settings/bad.ts": "chrome.storage.local.set({ providers: [] });\n",
        "extension/src/content/bad.ts": 'chrome.storage.local.get(["providers"]);\n',
      },
      (dir) => checkArchitecture(dir),
    );
    expect(errors.some((e) => e.includes("[provider-single-writer]"))).toBe(true);
    expect(errors.some((e) => e.includes("[content-no-credentials]"))).toBe(true);
  });

  it("rejects unpinned GitHub Actions, console.log, @ts-ignore, CSS preview leaks, and dead doc links", () => {
    const errors = withTempRepo(
      {
        ".github/workflows/ci.yml": "steps:\n  - uses: actions/checkout@v4\n",
        "extension/src/bad.ts": "// @ts-ignore\nconsole.log('leak');\n",
        "ui/src/styles/app-soft.css": '@import "tailwindcss/utilities.css";\n@source "../../../dev/ui-preview";\n',
        "AGENTS.md": "See [missing](docs/does-not-exist.md)\n",
        "CLAUDE.md": "@MISSING.md\n",
      },
      (dir) => checkArchitecture(dir),
    );
    expect(errors.some((e) => e.includes("[workflow-sha-pin]"))).toBe(true);
    expect(errors.some((e) => e.includes("[no-ts-suppression]"))).toBe(true);
    expect(errors.some((e) => e.includes("[no-console-log]"))).toBe(true);
    expect(errors.some((e) => e.includes("[css-preview-isolation]"))).toBe(true);
    expect(errors.some((e) => e.includes("[css-source-none]"))).toBe(true);
    expect(errors.filter((e) => e.includes("[doc-dead-link]")).length).toBe(2);
  });

  it("keeps provider acceptance, rejection, and benchmark fixtures in their own directories", () => {
    const acceptance = '{"response":{},"expectedItems":[]}';
    const corrupt = '{"response":{},"expectedIds":["1"]}';
    const untranslated = '{"response":{},"expectedUntranslatedIds":["1"]}';
    const benchmark = '{"cases":[],"contractGuards":[]}';
    const valid = {
      "cases/acceptance.json": acceptance,
      "cases/invalid-output/corrupt.json": corrupt,
      "cases/invalid-output/untranslated.json": untranslated,
      "cases/model-benchmark/fixtures.json": benchmark,
      "cases/youtube/captions.json": '{"captionTracks":[]}',
    };
    expect(withTempRepo(valid, checkArchitecture)).toEqual([]);
    expect(withTempRepo({
      ...valid,
      "cases/benchmark.json": benchmark,
      "cases/bilibili/benchmark.json": benchmark,
      "cases/corrupt.json": corrupt,
      "cases/untranslated.json": untranslated,
      "cases/invalid-output/acceptance.json": acceptance,
      "cases/invalid-output/broken.json": "{",
    }, checkArchitecture)).toEqual(expect.arrayContaining([
      "[case-layout] cases/benchmark.json is a benchmark fixture and belongs in cases/model-benchmark",
      "[case-layout] cases/bilibili/benchmark.json is a benchmark fixture and belongs in cases/model-benchmark",
      "[case-layout] cases/corrupt.json is a rejection fixture and belongs in cases/invalid-output",
      "[case-layout] cases/untranslated.json is a rejection fixture and belongs in cases/invalid-output",
      "[case-layout] cases/invalid-output/acceptance.json is an acceptance fixture and belongs at the top level of cases",
      "[case-layout] cases/invalid-output/broken.json must contain valid JSON",
    ]));
  });

  it("accepts a minimal root map without a CLAUDE alias or nested maps", () => {
    expect(withTempRepo({
      "AGENTS.md": "# Bilayer\n\nSee [setup](README.md#setup).\n",
      "README.md": "# Setup\n",
      "extension/src/content/read.ts": "export const read = () => true;",
    }, checkArchitecture)).toEqual([]);
  });
});
