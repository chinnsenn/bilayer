// [INPUT]: 当前分支（dev）与已经收下它的 main。只用本地 git 历史，不联网。
// [OUTPUT]: 接在 main 后面的当前分支，保留合并之后才有的提交。对不齐时报错，分支保持原样。
// [POS]: 发布后的分支对齐，由 release.yml 在升版本号前运行，也可以在本地运行。不推送。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const lines = (text) => text.split("\n").filter(Boolean);

/**
 * main 只收 squash 或 rebase，合并后的提交和 dev 上的不是同一批，两边从上次发布起就分叉了。
 * 找到 dev 上内容已经全部进入 main 的最新提交，把它之后的提交接到 main 后面。
 */
export function alignWithMain(mainRef, { cwd = projectRoot } = {}) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  // 下面失败时会撤销 rebase 或重置分支，所以先确认没有别人的半成品
  if (git("status", "--porcelain", "--untracked-files=no") || existsSync(resolve(cwd, git("rev-parse", "--git-path", "rebase-merge")))) {
    throw new Error("有未提交的改动或没做完的 rebase，先处理完再运行");
  }
  const main = git("rev-parse", `${mainRef}^{commit}`);
  const before = git("rev-parse", "HEAD");
  const forkPoint = git("merge-base", main, before);
  if (forkPoint === main) return { main, before, after: before, kept: 0 };

  const tree = (commit) => git("rev-parse", `${commit}^{tree}`);
  /** 合并两边得到的内容。有冲突时返回 null。 */
  const mergedTree = (ours, theirs) => {
    try {
      return git("merge-tree", "--write-tree", "--no-messages", ours, theirs);
    } catch (error) {
      if (error.status === 1) return null;
      throw error;
    }
  };

  // 内容和 main 上某个提交完全相同，或者再合一次也不会改变 main，都说明 main 已经收下了它
  const mainTree = tree(main);
  const mainTrees = new Set(lines(git("log", "--format=%T", `${forkPoint}..${main}`)));
  const [released = forkPoint] = lines(git("log", "--topo-order", "--format=%H %T", `${main}..${before}`))
    .map((line) => line.split(" "))
    .find(([commit, content]) => mainTrees.has(content) || mergedTree(main, commit) === mainTree) ?? [];
  const snapshot = (commit) => git("commit-tree", tree(commit), "-p", released, "-m", "snapshot");
  const expected = mergedTree(snapshot(main), snapshot(before));

  try {
    git("rebase", "--quiet", "--onto", main, released);
  } catch (error) {
    const conflicts = lines(git("diff", "--name-only", "--diff-filter=U"));
    git("rebase", "--abort");
    if (conflicts.length === 0) throw error;
    throw new Error(`${released.slice(0, 7)} 之后的提交和 main 有冲突：${conflicts.join("、")}`);
  }
  const after = git("rev-parse", "HEAD");
  if (tree(after) !== expected) {
    git("reset", "--quiet", "--hard", before);
    throw new Error(`${released.slice(0, 7)} 之后的提交接到 main 后面，内容和原来不一致`);
  }
  return { main, before, after, kept: Number(git("rev-list", "--count", `${main}..${after}`)) };
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [mainRef = "origin/main", ...extra] = process.argv.slice(2);
  if (extra.length > 0) {
    console.error("Usage: node scripts/align-dev.mjs [main-ref]");
    process.exit(1);
  }
  try {
    const { main, before, after, kept } = alignWithMain(mainRef);
    console.log(before === after
      ? `dev 已经接在 main（${main.slice(0, 7)}）后面，不用对齐。`
      : `dev 已接到 main（${main.slice(0, 7)}）后面，保留了合并之后的 ${kept} 个提交。对齐前的 dev 是 ${before}。`);
  } catch (error) {
    const reason = error.message.trim().replaceAll("\n", "%0A");
    console.error(`::error title=dev 没有对齐 main::${reason}。dev 保持原样，处理步骤见 docs/distribution.md`);
    process.exit(1);
  }
}
