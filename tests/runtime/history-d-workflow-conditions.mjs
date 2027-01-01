import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactCondition, checkoutDepth, publishCondition, releaseCondition, releaseEvents } from "./history-d-release-workflow.mjs";

const root = mkdtempSync(join(tmpdir(), "bilayer-history-d-act-"));
try {
  const env = { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root, ACT_DISABLE_VERSION_CHECK: "true",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "unused-gitconfig"), GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
  const workflow = join(root, "probes.yml");
  const eventFile = join(root, "event.json");
  const report = join(root, "report");
  const runner = "history-release-probe";
  const marker = (name, condition) => ({ name, if: condition, run: `echo ${name} >> "$PROBE_REPORT"` });
  // Evaluate the production conditions with act. Every step body is constructed here and only writes a local marker.
  assert.ok(releaseCondition && publishCondition && artifactCondition && checkoutDepth);
  writeFileSync(workflow, JSON.stringify({ name: "Local release conditions", on: releaseEvents, env: { PROBE_REPORT: report },
    jobs: { probe: { "runs-on": runner, if: releaseCondition, steps: [
      { name: "checkout depth", run: 'echo "checkout-$DEPTH" >> "$PROBE_REPORT"', env: { DEPTH: checkoutDepth } },
      marker("artifact", artifactCondition), marker("publish", publishCondition),
    ] } } }));
  for (const args of [["init", "--quiet"], ["commit", "--quiet", "--allow-empty", "-m", "local event fixture"]]) {
    const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }
  // act's host runner requires a writable isolated cache and a workspace, but no image or remote action.
  mkdirSync(join(root, "cache"));
  for (const [event, ref, deleted, expected, inputs] of [
    ["push", "refs/tags/v3.6.1", false, ["checkout-0", "publish"]],
    ["push", "refs/tags/v3.6.1", true, []],
    ["push", "refs/tags/other", false, ["checkout-0"]],
    ["push", "refs/heads/main", false, ["checkout-0"]],
    ["workflow_dispatch", "refs/heads/main", false, ["checkout-1", "artifact"]],
    ["workflow_dispatch", "refs/tags/v3.6.1", false, ["checkout-1", "artifact"]],
    ["workflow_dispatch", "refs/heads/main", false, ["checkout-1", "artifact", "publish"], { publish: "true" }],
  ]) {
    rmSync(report, { force: true });
    writeFileSync(eventFile, JSON.stringify({ ref, deleted, inputs, repository: { default_branch: "main", full_name: "local/release-probe" } }));
    const run = spawnSync("act", [event, "-W", workflow, "-e", eventFile, "-P", `${runner}=-self-hosted`, "--pull=false",
      "--action-offline-mode", "--no-cache-server", "--action-cache-path", join(root, "cache")],
    { cwd: root, env, encoding: "utf8", timeout: 8000 });
    if (run.error?.code === "ENOENT") throw new Error("The optional local Actions check requires act on PATH", { cause: run.error });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const observed = existsSync(report) ? readFileSync(report, "utf8").trim().split("\n") : [];
    assert.deepEqual(observed, expected, `${event} ${ref} deleted=${deleted}\n${run.stdout}\n${run.stderr}`);
  }
  console.log("D133 09bcebc: seven Actions condition cases passed using local markers");
} finally {
  rmSync(root, { recursive: true, force: true });
}
