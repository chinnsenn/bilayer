import { test, onTestFinished } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertNoPreviewArtifacts, previewSourceGuard } from "../../scripts/check-preview.mjs";
import { build } from "vite";
import { archiveExtensionOutput } from "../../scripts/package-chrome.mjs";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bilayer-preview-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
test("normal subtitle preview copy is allowed", () => {
  const root = fixture(); writeFileSync(join(root, "settings.html"), "subtitle preview");
  assertNoPreviewArtifacts(root);
});
for (const [file, contents] of [
  ["preview.html", "unused"], ["ui-preview/index.html", "unused"],
  ["assets/a9fc.js", 'document.body.setAttribute("data-bilayer-ui-preview-only", "")'],
  ["assets/a.js.map", JSON.stringify({ sources: ["C:\\repo\\dev\\ui-preview\\main.ts"] })],
  ["assets/a.css", "/* /repo/dev/ui-preview/App.vue */"],
]) test(`reject unreferenced preview: ${file}`, () => {
  const root = fixture(); mkdirSync(join(root, "assets")); mkdirSync(join(root, "ui-preview"));
  writeFileSync(join(root, file), contents);
  assert.throws(() => assertNoPreviewArtifacts(root), /preview/i);
});
test("archive rejects preview before touching existing staging or archive", () => {
  const root = fixture(); const source = join(root, "source"); const staging = join(root, "staging");
  mkdirSync(source); mkdirSync(staging);
  writeFileSync(join(source, "manifest.json"), JSON.stringify({ version: "1.0.0" }));
  writeFileSync(join(source, "preview.html"), "unused");
  writeFileSync(join(staging, "keep"), "original");
  const archive = join(root, "old.zip"); writeFileSync(archive, "old");
  assert.throws(() => archiveExtensionOutput({ browser: "fixture", sourceDir: source, stagingDir: staging, archivePath: archive, expectedVersion: "1.0.0" }), /preview/i);
  assert.equal(readFileSync(join(staging, "keep"), "utf8"), "original");
  assert.equal(readFileSync(archive, "utf8"), "old");
});
test("production build rejects a dynamic preview dependency", async () => {
  const root = fixture();
  mkdirSync(join(root, "dev/ui-preview"), { recursive: true });
  writeFileSync(join(root, "main.js"), 'import("./dev/ui-preview/hidden.js").then(console.log)');
  writeFileSync(join(root, "dev/ui-preview/hidden.js"), 'export const value = "development";');
  await assert.rejects(build({ root, configFile: false, logLevel: "silent", plugins: [previewSourceGuard(root)],
    build: { write: false, rolldownOptions: { input: join(root, "main.js") } } }), /Preview source is forbidden/);
});
