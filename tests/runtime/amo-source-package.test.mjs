import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "vitest";
import { packageAmoSource } from "../../scripts/package-amo-source.mjs";
import { archiveFiles, temporaryDirectory, version } from "./helpers/packageFixture.mjs";

test("AMO source archive packages committed HEAD cleanly without .git, node_modules, .output, or dist", (context) => {
  const tempRoot = temporaryDirectory(context, "bilayer-amo-source-");
  const archivePath = join(tempRoot, `Bilayer-${version}-source.zip`);
  const result = packageAmoSource({
    ref: "HEAD",
    archivePath,
    env: { BILAYER_BUILD_TIME: "2026-12-24T06:00:00Z" },
  });

  assert.equal(result.archivePath, archivePath);
  assert.equal(result.version, version);
  assert.equal(result.buildStamp, "20261224.0600");
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.ok(result.sizeBytes > 0);

  const entries = archiveFiles(archivePath);
  assert.equal(result.fileCount, entries.length);
  assert.ok(entries.includes("package.json"));
  assert.ok(entries.includes("package-lock.json"));
  assert.ok(entries.includes("wxt.config.ts"));
  for (const prefix of [".git/", "node_modules/", ".output/", "dist/"]) {
    assert.ok(!entries.some((entry) => entry.startsWith(prefix)), `unexpected ${prefix} entry in source archive`);
  }

  const archivedPkg = JSON.parse(execFileSync("unzip", ["-p", archivePath, "package.json"], { encoding: "utf8" }));
  assert.equal(archivedPkg.version, version);
});
