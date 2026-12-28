// [INPUT]: 依赖隔离模块加载器与站点适配注册表。
// [OUTPUT]: 验证内置与可选站点解析。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { modules: { adapterRegistry } } = await loadModuleGraph({
  modules: {
    adapterRegistry: new URL("../../extension/src/content/siteAdapterRegistry.ts", import.meta.url),
  },
  stubs: [
    {
      specifier: "./vimeoAdapter",
      code: 'export const createVimeoAdapter = (options) => ({ siteId: "vimeo", options });',
    },
    {
      specifier: "./tedAdapter",
      code: 'export const createTedAdapter = (options) => ({ siteId: "ted", options });',
    },
    {
      specifier: "./netflixAdapter",
      code: 'export const createNetflixAdapter = (options) => ({ siteId: "netflix", options });',
    },
    {
      specifier: "./youtubeAdapter",
      code: 'export const createYouTubeAdapter = (options) => ({ siteId: "youtube", options });',
    },
    {
      specifier: "./bilibiliAdapter",
      code: 'export const createBilibiliAdapter = (options) => ({ siteId: "bilibili", options });',
    },
  ],
});

test("adapter registry lists built-in and optional sites, resolves factories, and returns null for unknown IDs", () => {
  assert.deepEqual([...adapterRegistry.registeredAdapterIds()], ["netflix", "youtube", "bilibili", "ted", "vimeo"]);
  for (const id of ["netflix", "youtube", "bilibili", "ted", "vimeo"]) {
    assert.equal(adapterRegistry.hasSiteAdapter(id), true);
    const created = adapterRegistry.createSiteAdapter(id, { runtime: {}, registry: {} });
    assert.equal(created.siteId, id);
  }
  assert.equal(adapterRegistry.hasSiteAdapter("unknown-site"), false);
  assert.equal(adapterRegistry.createSiteAdapter("unknown-site", { runtime: {}, registry: {} }), null);
});
