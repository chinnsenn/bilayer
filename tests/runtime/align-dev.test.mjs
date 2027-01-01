// [INPUT]: release.yml 的 next-version 步骤、align-dev.mjs 与临时 git 仓库。
// [OUTPUT]: 校验发布后 dev 接在 main 后面且不丢提交，下一次 dev 合进 main 没有冲突，失败时 dev 不变。
// [POS]: 运行时测试中的发布后分支对齐回归。直接执行工作流里的脚本。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "vitest";
import { nextVersionStep } from "./history-d-release-workflow.mjs";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const lockfile = (version) => `${JSON.stringify({ name: "fixture", version, lockfileVersion: 3, packages: { "": { name: "fixture", version } } }, null, 2)}\n`;

/** main 停在 0.4.0，dev 已经做好 0.5.0 并填了发布日期。 */
function createProject() {
  const root = mkdtempSync(join(tmpdir(), "bilayer-align-dev-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  // 不继承外层的 GIT_*，避免在 git hook 里运行时改到真实仓库
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "unused-gitconfig"),
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const git = (...args) => run(work, ...args);
  const write = (path, text) => writeFileSync(join(work, path), text);
  const commit = (message) => { git("add", "-A"); git("commit", "--quiet", "-m", message); };

  run(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  run(root, "init", "--quiet", "--initial-branch=main", work);
  git("config", "committer.name", "Fixture");
  git("remote", "add", "origin", origin);
  mkdirSync(join(work, "scripts"));
  for (const script of ["align-dev.mjs", "release-version.mjs", "versioning.mjs"]) cpSync(join(repository, "scripts", script), join(work, "scripts", script));
  write("package.json", `${JSON.stringify({ name: "fixture", version: "0.4.0", type: "module" }, null, 2)}\n`);
  write("package-lock.json", lockfile("0.4.0"));
  write("CHANGELOG.md", "# Changelog\n\n## 0.4.0 (2026-12-22)\n\n- First.\n");
  write("player.txt", "one\ntwo\nthree\n");
  write("actions.txt", "checkout v6\n");
  commit("release 0.4.0");
  git("push", "--quiet", "origin", "main");

  git("switch", "--quiet", "-c", "dev");
  write("package.json", readFileSync(join(work, "package.json"), "utf8").replace("0.4.0", "0.5.0"));
  write("package-lock.json", lockfile("0.5.0"));
  write("CHANGELOG.md", "# Changelog\n\n## 0.5.0 (unreleased)\n\n- Second.\n\n## 0.4.0 (2026-12-22)\n\n- First.\n");
  commit("feat: start 0.5.0");
  write("player.txt", "one\ntwo, changed in 0.5.0\nthree\n");
  commit("fix: player");
  write("CHANGELOG.md", readFileSync(join(work, "CHANGELOG.md"), "utf8").replace("unreleased", "2027-01-05"));
  commit("chore(release): date 0.5.0");
  git("push", "--quiet", "origin", "dev");

  return {
    git, write, commit,
    append: (path, text) => appendFileSync(join(work, path), text),
    push: () => git("push", "--quiet", "origin", "dev"),
    dev: () => { git("fetch", "--quiet", "origin"); return git("rev-parse", "origin/dev"); },
    show: (path) => git("show", `origin/dev:${path}`),
    /** 不经过 dev，直接在 main 上提交。 */
    commitOnMain(path, text) {
      git("fetch", "--quiet", "origin");
      git("switch", "--quiet", "--detach", "origin/main");
      write(path, text);
      commit(`main: ${path}`);
      git("push", "--quiet", "origin", "HEAD:main");
      git("switch", "--quiet", "dev");
    },
    /** 与 GitHub 的两种合并按钮一样，先要求没有冲突，再在 main 上产生新的提交。 */
    mergeIntoMain(method) {
      git("fetch", "--quiet", "origin");
      const merged = git("merge-tree", "--write-tree", "origin/main", "origin/dev");
      let head = git("commit-tree", merged, "-p", "origin/main", "-m", "release");
      if (method === "rebase") {
        git("switch", "--quiet", "--detach", "origin/dev");
        // GitHub 的 rebase 合并总是生成新的提交
        git("-c", "committer.name=GitHub", "rebase", "--quiet", "--no-ff", "origin/main");
        head = git("rev-parse", "HEAD");
        git("switch", "--quiet", "dev");
      }
      git("push", "--quiet", "origin", `${head}:main`);
      git("fetch", "--quiet", "origin");
    },
    align() {
      const result = spawnSync(process.execPath, ["scripts/align-dev.mjs"], { cwd: work, env, encoding: "utf8" });
      return { status: result.status, output: result.stdout + result.stderr };
    },
    /** 在全新的检出里执行 next-version 步骤。beforeStep 用来制造运行期间的变化。 */
    runNextVersion({ beforeStep } = {}) {
      const job = mkdtempSync(join(root, "job-"));
      const summary = join(job, "..", "summary.md");
      rmSync(summary, { force: true });
      run(root, "clone", "--quiet", "--branch", "dev", origin, job);
      beforeStep?.();
      const result = spawnSync("bash", ["-e", "-c", nextVersionStep], { cwd: job, encoding: "utf8",
        env: { ...env, VERSION: "0.5.0", RELEASE_DATE: "2027-01-05", GITHUB_STEP_SUMMARY: summary } });
      return { status: result.status, output: result.stdout + result.stderr, summary: existsSync(summary) ? readFileSync(summary, "utf8") : "" };
    },
  };
}

for (const method of ["squash", "rebase"]) {
  test(`after a ${method} merge, dev restarts from main, keeps later commits, and merges cleanly next time`, { timeout: 60_000 }, () => {
    const project = createProject();
    project.mergeIntoMain(method);
    // 合并之后、正式发布之前，dev 又改了同一处内容
    project.write("player.txt", "one\ntwo, changed again\nthree\n");
    project.commit("fix: player again");
    project.append("new.txt", "later\n");
    project.commit("feat: later");
    project.push();
    const before = project.dev();

    const first = project.runNextVersion();
    assert.equal(first.status, 0, first.output);
    const after = project.dev();
    assert.ok(first.summary.includes(before), "the summary names the previous dev commit");
    assert.deepEqual(project.git("log", "--reverse", "--format=%s", "origin/main..origin/dev").split("\n"),
      ["fix: player again", "feat: later", "chore(release): start 0.5.1 after v0.5.0"]);
    assert.equal(project.git("merge-base", "origin/main", "origin/dev"), project.git("rev-parse", "origin/main"));
    assert.deepEqual(project.git("diff", "--name-only", before, after).split("\n"), ["CHANGELOG.md", "package-lock.json", "package.json"]);
    assert.equal(JSON.parse(project.show("package.json")).version, "0.5.1");

    const again = project.runNextVersion();
    assert.equal(again.status, 0, again.output);
    assert.equal(project.dev(), after, "running the job again changes nothing");

    // 本地还有没推送的提交时，git pull --rebase 能直接跟上
    project.append("local.txt", "unpushed\n");
    project.commit("fix: unpushed");
    project.git("branch", "--quiet", "--set-upstream-to=origin/dev", "dev");
    project.git("pull", "--quiet", "--rebase");
    assert.equal(project.git("log", "--format=%s", "origin/dev..dev"), "fix: unpushed");

    project.write("CHANGELOG.md", project.show("CHANGELOG.md").replace("## 0.5.1 (unreleased)\n", "## 0.5.1 (2027-02-01)\n\n- Third.\n"));
    project.commit("chore(release): date 0.5.1");
    project.push();
    project.mergeIntoMain(method);
    assert.equal(project.git("rev-parse", "origin/main^{tree}"), project.git("rev-parse", "origin/dev^{tree}"));
  });
}

test("commits that reached main without passing through dev are brought along", { timeout: 60_000 }, () => {
  const project = createProject();
  project.commitOnMain("actions.txt", "checkout v7\n");
  project.mergeIntoMain("squash");
  project.append("new.txt", "later\n");
  project.commit("feat: later");
  project.push();
  const first = project.runNextVersion();
  assert.equal(first.status, 0, first.output);
  project.dev();
  assert.equal(project.show("actions.txt"), "checkout v7");
  assert.equal(project.git("log", "--format=%s", "origin/main..origin/dev"), "chore(release): start 0.5.1 after v0.5.0\nfeat: later");

  // 合并之后直接在 main 上改了这次发布的同一行
  const fixed = createProject();
  fixed.mergeIntoMain("rebase");
  fixed.commitOnMain("player.txt", "one\ntwo, fixed on main\nthree\n");
  fixed.append("new.txt", "later\n");
  fixed.commit("feat: later");
  fixed.push();
  const second = fixed.runNextVersion();
  assert.equal(second.status, 0, second.output);
  fixed.dev();
  assert.equal(fixed.show("player.txt"), "one\ntwo, fixed on main\nthree");
  assert.equal(fixed.show("new.txt"), "later");
});

test("a conflict, an unsafe history or a push during the run leaves dev alone and fails the job", { timeout: 60_000 }, () => {
  const conflicting = createProject();
  conflicting.mergeIntoMain("squash");
  conflicting.commitOnMain("player.txt", "one\ntwo, fixed on main\nthree\n");
  conflicting.write("player.txt", "one\ntwo, fixed on dev\nthree\n");
  conflicting.commit("fix: on dev");
  conflicting.push();
  let before = conflicting.dev();
  let result = conflicting.runNextVersion();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /::error title=dev 没有对齐 main::.*player\.txt/);
  assert.equal(result.summary, "");
  assert.equal(conflicting.dev(), before);

  // 合并提交里夹带的改动不属于任何一个普通提交，重放会丢掉它
  const merged = createProject();
  merged.mergeIntoMain("squash");
  merged.git("switch", "--quiet", "-c", "topic");
  merged.append("topic.txt", "topic\n");
  merged.commit("feat: topic");
  merged.git("switch", "--quiet", "dev");
  merged.git("merge", "--quiet", "--no-ff", "--no-commit", "topic");
  merged.append("only-in-merge.txt", "extra\n");
  merged.commit("merge topic");
  merged.push();
  before = merged.dev();
  result = merged.runNextVersion();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /内容和原来不一致/);
  assert.equal(merged.dev(), before);

  const raced = createProject();
  raced.mergeIntoMain("rebase");
  result = raced.runNextVersion({ beforeStep() {
    raced.append("new.txt", "pushed meanwhile\n");
    raced.commit("feat: pushed meanwhile");
    raced.push();
  } });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /::error title=dev 没有更新::/);
  assert.equal(raced.git("log", "-1", "--format=%s", raced.dev()), "feat: pushed meanwhile");
  assert.equal(raced.runNextVersion().status, 0, "the job succeeds when it runs again");
  raced.dev();
  assert.equal(raced.show("new.txt"), "pushed meanwhile");
});

test("running the script locally never touches uncommitted work", { timeout: 60_000 }, () => {
  const project = createProject();
  project.mergeIntoMain("squash");
  const head = project.git("rev-parse", "HEAD");
  project.write("player.txt", "draft\n");
  const blocked = project.align();
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.output, /有未提交的改动/);
  assert.deepEqual([project.git("rev-parse", "HEAD"), project.git("status", "--porcelain")], [head, "M player.txt"]);
  project.git("checkout", "--quiet", "--", "player.txt");
  assert.equal(project.align().status, 0);
  assert.equal(project.git("rev-parse", "dev"), project.git("rev-parse", "origin/main"));
});
