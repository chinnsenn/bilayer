// [INPUT]: 依赖 CHANGELOG 的版本标题。
// [OUTPUT]: 提供最近一次已发布的版本号与文案版本替换。
// [POS]: GitHub 发布接口不可用时的官网版本来源。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import changelogRaw from "../../../CHANGELOG.md?raw";

/** 取最靠前的带日期版本。`(unreleased)` 的下一版还不能下载，跳过。 */
export function latestReleasedVersion(changelog: string): string {
  const version = /^## (\d+\.\d+\.\d+) \(\d{4}-\d{2}-\d{2}\)\r?$/m.exec(changelog)?.[1];
  if (!version) throw new Error("CHANGELOG.md has no dated release heading");
  return version;
}

export const RELEASED_VERSION = latestReleasedVersion(changelogRaw);

export function withVersion(text: string, version: string): string {
  return text.replace("{version}", version);
}
