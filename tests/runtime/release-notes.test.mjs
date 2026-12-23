import { test } from "vitest";
import assert from "node:assert/strict";
import { extractReleaseNotes } from "../../scripts/release-notes.mjs";

const changelog = [
  "# Changelog",
  "",
  "## 0.3.0 (unreleased)",
  "",
  "### Added",
  "",
  "- Newest entry.",
  "",
  "## 0.2.0 (2026-11-02)",
  "",
  "### Changed",
  "",
  "- Middle entry.",
  "- Second middle line.",
  "",
  "## 0.1.0 (2026-10-21)",
  "",
  "### Fixed",
  "",
  "- Oldest entry.",
].join("\n");

test("returns only the requested version section without the heading or neighbouring sections", () => {
  const notes = extractReleaseNotes(changelog, "0.2.0");
  assert.equal(notes, "### Changed\n\n- Middle entry.\n- Second middle line.");
  assert.ok(!notes.includes("Newest entry."));
  assert.ok(!notes.includes("Oldest entry."));
});

test("matches a version heading with or without a parenthesised suffix", () => {
  assert.equal(extractReleaseNotes(changelog, "0.3.0"), "### Added\n\n- Newest entry.");
  assert.equal(extractReleaseNotes(changelog, "0.1.0"), "### Fixed\n\n- Oldest entry.");
  assert.equal(extractReleaseNotes("## 0.3.0\n\n- Bare heading.", "0.3.0"), "- Bare heading.");
  assert.throws(() => extractReleaseNotes("## 0.3.0-beta.1\n\n- Prerelease.", "0.3.0"), /no ## 0\.3\.0 section/);
});

test("fails when the changelog has no section for the version", () => {
  assert.throws(() => extractReleaseNotes(changelog, "9.9.9"), /no ## 9\.9\.9 section/);
});
