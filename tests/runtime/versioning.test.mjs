import { test } from "vitest";
import assert from "node:assert/strict";
import { assertChangelogVersion } from "../../scripts/versioning.mjs";

test("accept matching unreleased and dated changelog headings", () => {
  assert.doesNotThrow(() => assertChangelogVersion("# Changelog\n\n## 0.1.0 (unreleased)", "0.1.0"));
  assert.doesNotThrow(() => assertChangelogVersion("## 0.1.0 (2026-10-21)", "0.1.0", { requireReleaseDate: true }));
});
test("reject mismatched, malformed, invalid-date, or missing version headings", () => {
  for (const text of ["## 0.2.0 (unreleased)", "## 0.1.0 (2026-1-1)", "## 0.1.0 (2026-02-30)", "# Changelog\n\n### Added"]) {
    assert.throws(() => assertChangelogVersion(text, "0.1.0"));
  }
  assert.throws(() => assertChangelogVersion("## 0.1.0 (unreleased)", "0.1.0", { requireReleaseDate: true }), /release date/);
});
