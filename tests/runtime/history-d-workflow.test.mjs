import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { projectRoot, temporaryDirectory } from "./helpers/packageFixture.mjs";
import { preconditions } from "./history-d-release-workflow.mjs";

test("D133 09bcebc workflow preconditions evaluate real Git ancestry and distinguish manual tag dispatch", (context) => {
  const root = temporaryDirectory(context, "bilayer-history-d-ancestry-");
  const scripts = join(root, "scripts");
  const runner = join(root, "runner");
  mkdirSync(scripts);
  mkdirSync(runner);
  for (const script of ["assert-release-version.sh", "versioning.mjs", "release-notes.mjs"]) {
    cpSync(join(projectRoot, "scripts", script), join(scripts, script));
  }
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "unused-gitconfig"),
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  const git = (args, input) => execFileSync("git", args, { cwd: root, env, input, encoding: "utf8" }).trim();
  git(["init", "--quiet"]);
  const tree = git(["mktree"], "");
  const commit = (name, ...parents) => git(["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], `${name}\n`);
  const ancestor = commit("ancestor");
  const main = commit("main", ancestor);
  const ahead = commit("ahead", main);
  const sibling = commit("sibling", ancestor);
  const orphan = commit("orphan");
  git(["update-ref", "refs/remotes/origin/main", main]);
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "3.6.1" }));
  const notes = join(runner, "release-notes.md");
  const run = ({ sha, event, type, name, date = "2024-02-29", heading = "3.6.1" }) => {
    rmSync(notes, { force: true });
    git(["update-ref", "--no-deref", "HEAD", sha]);
    writeFileSync(join(root, "CHANGELOG.md"), `# Changelog\n\n## ${heading} (${date})\n\n- verified fixture change\n\n## 3.6.0 (2023-02-28)\n\n- previous change\n`);
    return spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", preconditions], {
      cwd: root, encoding: "utf8", timeout: 5000, env: { ...env, RUNNER_TEMP: runner,
        GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: event, GITHUB_REF_TYPE: type, GITHUB_REF_NAME: name },
    });
  };
  const pass = (result) => {
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(notes, "utf8"), "- verified fixture change\n");
  };
  const fail = (result, reason) => {
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(notes), false);
  };
  const pushed = { event: "push", type: "tag", name: "v3.6.1" };
  const manual = { event: "workflow_dispatch", type: "tag", name: "v0.0.0" };
  for (const sha of [ancestor, main]) pass(run({ ...pushed, sha }));
  for (const sha of [ahead, sibling, orphan]) fail(run({ ...pushed, sha }), /main/);
  pass(run({ ...manual, sha: ahead, type: "branch", date: "unreleased" }));
  pass(run({ ...manual, sha: sibling, type: "tag", date: "unreleased" }));
  fail(run({ ...pushed, sha: main, name: "v3.6.0" }), /v3\.6\.1/);
  fail(run({ ...pushed, sha: main, date: "unreleased" }), /release date/);
  fail(run({ ...manual, sha: main, heading: "3.6.2" }), /3\.6\.2.*3\.6\.1/);
  git(["update-ref", "refs/remotes/origin/main", ahead]);
  pass(run({ ...pushed, sha: ahead }));
  git(["update-ref", "-d", "refs/remotes/origin/main"]);
  fail(run({ ...pushed, sha: ancestor }), /main/);
  pass(run({ ...manual, sha: ancestor, date: "unreleased" }));
}, 15000);
