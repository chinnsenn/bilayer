import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));

function withReleaseFixture(run) {
  const project = mkdtempSync(join(tmpdir(), "bilayer-version-"));
  try {
    const scripts = join(project, "scripts");
    mkdirSync(scripts);
    for (const script of ["assert-release-version.sh", "versioning.mjs", "release-notes.mjs"]) {
      cpSync(join(root, "scripts", script), join(scripts, script));
    }
    writeFileSync(join(project, "package.json"), JSON.stringify({ version: "0.1.0" }));
    run(project);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

test("release guard requires a matching dated tag and limits Actions to tag pushes", () => withReleaseFixture((project) => {
  const changelog = join(project, "CHANGELOG.md");
  const run = (tag, githubContext = {}) => spawnSync("bash", ["scripts/assert-release-version.sh", tag], {
    cwd: project,
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...githubContext },
  });
  writeFileSync(changelog, "## 0.1.0 (2026-10-21)\n");
  const matchingTag = run("v0.1.0");
  assert.equal(matchingTag.status, 0, matchingTag.stderr || matchingTag.stdout);
  writeFileSync(changelog, "## 0.1.0 (unreleased)\n");
  assert.notEqual(run("v0.1.0").status, 0);
  writeFileSync(changelog, "## 0.1.0 (2026-10-21)\n");
  assert.notEqual(run("v0.2.0").status, 0);
  assert.match(run("0.1.0").stderr, /v0\.1\.0/);
  assert.equal(run("0.1.0").status, 1);

  const githubTag = { GITHUB_ACTIONS: "true", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.1.0" };
  const pushedTag = run("v0.1.0", { ...githubTag, GITHUB_EVENT_NAME: "push" });
  assert.equal(pushedTag.status, 0, pushedTag.stderr || pushedTag.stdout);
  const dispatchedTag = run("v0.1.0", { ...githubTag, GITHUB_EVENT_NAME: "workflow_dispatch" });
  assert.equal(dispatchedTag.status, 1, dispatchedTag.stderr || dispatchedTag.stdout);
  assert.match(dispatchedTag.stderr, /::error::.*tag push/);
  const pushedBranch = run("v0.1.0", { ...githubTag, GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "branch" });
  assert.equal(pushedBranch.status, 1, pushedBranch.stderr || pushedBranch.stdout);
}));

test("release workflow runs preflight for dispatches on tags and branches and publishes only tag pushes or a confirmed run on main", () => {
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  const preflight = workflow.match(/- name: Assert release preconditions and extract changelog section\n +id: preconditions\n +run: \|\n((?: {10}[^\n]*\n)+)/)?.[1];
  assert.ok(preflight, "expected the workflow's preflight shell block");
  assert.match(workflow, /release:\n +if: github\.event_name != 'push' \|\| !github\.event\.deleted\n/);
  assert.match(workflow, /fetch-depth: \$\{\{ github\.event_name == 'push' && '0' \|\| '1' \}\}/);
  assert.match(workflow, /- name: Create or update the GitHub Release\n +if: github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\) \|\| inputs\.publish\n/);
  assert.match(workflow, /publish:\n +description: [^\n]+\n +type: boolean\n +default: false\n/);
  assert.match(workflow, /PUBLISH: \$\{\{ github\.event_name == 'push' \|\| inputs\.publish \}\}/);
  assert.match(workflow, /- name: Upload the ad-hoc DMG as a workflow artifact \(manual dry run\)\n +if: github\.event_name == 'workflow_dispatch'\n/);

  withReleaseFixture((project) => {
    const gitEnvironment = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args) => {
      const result = spawnSync("git", args, { cwd: project, encoding: "utf8", env: gitEnvironment });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const check = (cwd, event, refType, refName, heading, passes) => {
      const notes = join(cwd, "release-notes.md");
      rmSync(notes, { force: true });
      writeFileSync(join(cwd, "CHANGELOG.md"), `## ${heading}\n\n- Fixture entry.\n`);
      const { status, stderr } = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", preflight], {
        cwd,
        encoding: "utf8",
        env: {
          ...gitEnvironment,
          RUNNER_TEMP: cwd,
          GITHUB_ACTIONS: "true",
          GITHUB_EVENT_NAME: event,
          GITHUB_REF_TYPE: refType,
          GITHUB_REF_NAME: refName,
        },
      });
      assert.equal(status, passes ? 0 : 1, `${event} ${refType} ${refName} ${heading}\n${stderr}`);
      assert.equal(existsSync(notes), passes);
      if (passes) assert.equal(readFileSync(notes, "utf8").trim(), "- Fixture entry.");
      return stderr;
    };
    const main = "refs/remotes/origin/main";
    git("init", "--initial-branch=main", "--template=");
    git("config", "user.name", "Release test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "base");
    const base = git("rev-parse", "HEAD");
    git("commit", "--allow-empty", "-m", "main tip");
    const mainTip = git("rev-parse", "HEAD");
    git("checkout", "--detach", base);
    git("commit", "--allow-empty", "-m", "off main");
    const sideTip = git("rev-parse", "HEAD");

    for (const [event, refType, refName, heading, head, mainRef, passes] of [
      ["push", "tag", "v0.1.0", "0.1.0 (2026-10-21)", mainTip, mainTip, true],
      ["push", "tag", "v0.1.0", "0.1.0 (2026-10-21)", base, mainTip, true],
      ["push", "tag", "v0.1.0", "0.1.0 (2026-10-21)", sideTip, mainTip, false],
      ["push", "tag", "v0.1.0", "0.1.0 (2026-10-21)", mainTip, null, false],
      ["push", "tag", "v0.2.0", "0.1.0 (2026-10-21)", mainTip, mainTip, false],
      ["push", "tag", "v0.1.0", "0.1.0 (unreleased)", mainTip, mainTip, false],
      ["workflow_dispatch", "tag", "v0.2.0", "0.1.0 (unreleased)", sideTip, null, true],
      ["workflow_dispatch", "branch", "dev", "0.1.0 (unreleased)", sideTip, null, true],
      ["workflow_dispatch", "tag", "v0.1.0", "0.2.0 (unreleased)", sideTip, null, false],
    ]) {
      git("checkout", "--detach", head);
      if (mainRef) git("update-ref", main, mainRef);
      else git("update-ref", "-d", main);
      const stderr = check(project, event, refType, refName, heading, passes);
      if (event === "push" && (head === sideTip || !mainRef)) assert.match(stderr, /::error::.*main/);
    }

    const tag = "v0.1.0";
    const dated = "0.1.0 (2026-10-21)";

    // 勾选正式发布的手动运行：只认 main、要求日期，同一版本不能换一个提交再发
    const remote = join(project, "remote.git");
    git("init", "--bare", "--template=", remote);
    git("remote", "add", "origin", remote);
    git("checkout", "--detach", mainTip);
    const publish = (ref, heading, passes) => {
      const output = join(project, "output");
      rmSync(output, { force: true });
      writeFileSync(join(project, "CHANGELOG.md"), `## ${heading}\n\n- Fixture entry.\n`);
      const { status, stderr } = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", preflight], {
        cwd: project,
        encoding: "utf8",
        env: { ...gitEnvironment, RUNNER_TEMP: project, GITHUB_OUTPUT: output, GITHUB_ACTIONS: "true", PUBLISH: "true",
          GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: ref, GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: ref.split("/").at(-1) },
      });
      assert.equal(status, passes ? 0 : 1, `${ref} ${heading}\n${stderr}`);
      if (passes) assert.equal(readFileSync(output, "utf8"), "version=0.1.0\npublish=true\ndate=2026-10-21\n");
      return stderr;
    };
    publish("refs/heads/main", dated, true);
    assert.match(publish("refs/heads/dev", dated, false), /::error::.*main/);
    assert.match(publish("refs/heads/main", "0.1.0 (unreleased)", false), /::error::.*Prepare Release/);
    git("push", "--quiet", "origin", `${mainTip}:refs/tags/${tag}`);
    publish("refs/heads/main", dated, true);
    git("push", "--quiet", "--delete", "origin", tag);
    git("tag", "-a", "published-elsewhere", base, "-m", "earlier release");
    git("push", "--quiet", "origin", `published-elsewhere:refs/tags/${tag}`);
    assert.match(publish("refs/heads/main", dated, false), /::error::.*已经在别的提交上发布过/);
    git("tag", "-d", "published-elsewhere");
    git("remote", "remove", "origin");

    git("tag", "-a", tag, base, "-m", "historical release");
    const checkout = join(project, "checkout");
    git("clone", "--depth=1", "--branch", tag, pathToFileURL(project).href, checkout);
    const checkoutGit = (...args) => git("-C", checkout, ...args);
    cpSync(join(project, "package.json"), join(checkout, "package.json"));
    cpSync(join(project, "scripts"), join(checkout, "scripts"), { recursive: true });
    assert.equal(checkoutGit("rev-parse", "--is-shallow-repository"), "true");
    assert.equal(checkoutGit("rev-parse", "HEAD"), base);
    assert.equal(checkoutGit("for-each-ref", "--format=%(objectname)", main), "");
    check(checkout, "workflow_dispatch", "tag", tag, "0.1.0 (unreleased)", true);
    assert.match(check(checkout, "push", "tag", tag, dated, false), /::error::.*main/);

    checkoutGit("fetch", "--depth=1", "origin", `+refs/heads/main:${main}`);
    assert.equal(checkoutGit("rev-parse", main), mainTip);
    assert.match(check(checkout, "push", "tag", tag, dated, false), /::error::.*main/);
    checkoutGit("fetch", "--unshallow", "origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/tags/*:refs/tags/*");
    assert.equal(checkoutGit("rev-parse", "--is-shallow-repository"), "false");
    check(checkout, "push", "tag", tag, dated, true);
  });
}, 30_000); // 多轮 git 与 bash 子进程，CI runner 上会超过默认 5s
