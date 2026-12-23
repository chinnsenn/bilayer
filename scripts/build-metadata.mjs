
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STAMP_PATTERN = /^\d{8}\.\d{4}$/;
// 至多 11 位的纯数字按 SOURCE_DATE_EPOCH 秒数解释；更长的串交给 ISO 解析
const EPOCH_SECONDS_PATTERN = /^\d{1,11}$/;
// ISO 时间必须自带时区，否则会随构建机本地时区漂移，破坏可复现性
const ISO_WITH_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * 解析本次构建时间。环境变量优先，缺省或空串则取 now。
 * 一次打包只应调用一次，其结果再传给所有格式化函数。
 */
export function resolveBuildTime({ env = process.env, now = new Date() } = {}) {
  const time = (env.BILAYER_BUILD_TIME ?? "").trim();
  const epoch = (env.SOURCE_DATE_EPOCH ?? "").trim();
  const raw = time || epoch;
  if (raw === "") return new Date(now.getTime());
  if (!time && !EPOCH_SECONDS_PATTERN.test(epoch)) {
    throw new Error(`SOURCE_DATE_EPOCH must be epoch seconds: ${epoch}`);
  }

  let date;
  if (EPOCH_SECONDS_PATTERN.test(raw)) {
    date = new Date(Number(raw) * 1000);
  } else if (ISO_WITH_ZONE_PATTERN.test(raw)) {
    date = new Date(raw);
  } else {
    throw new Error(`BILAYER_BUILD_TIME must be an ISO time with a time zone or epoch seconds: ${raw}`);
  }
  if (Number.isNaN(date.getTime())) {
    throw new Error(`BILAYER_BUILD_TIME is not a valid time: ${raw}`);
  }
  return date;
}

/** 环境覆盖只在此边界校验；无 git 或无 HEAD 的源包允许省略 SHA。 */
export function resolveGitSha({ env = process.env, cwd = fileURLToPath(new URL("..", import.meta.url)) } = {}) {
  if (env.BILAYER_GIT_SHA !== undefined) {
    const sha = env.BILAYER_GIT_SHA.trim();
    if (!/^[0-9a-f]{7}$/.test(sha)) throw new Error("BILAYER_GIT_SHA must be 7 lowercase hexadecimal characters");
    return sha;
  }
  const result = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

// 构建元数据：YYYYMMDD.HHmm，UTC，分钟精度
export function formatBuildStamp(date) {
  const pad = (value, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `.${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`;
}

function assertStamp(stamp) {
  if (!STAMP_PATTERN.test(stamp)) throw new Error(`Invalid build stamp: ${stamp}`);
  return stamp;
}

// Safari CFBundleVersion：去掉点的纯数字串，位数固定，因此按数值与字典序都单调递增
export function toBuildNumber(stamp) {
  return assertStamp(stamp).replace(".", "");
}

// SemVer 构建元数据：三端共用的展示名，不参与版本比较。
export function versionName(version, stamp, sha = "") {
  return `${version}+${assertStamp(stamp)}${sha ? `.${sha}` : ""}`;
}

// 产物文件名用 -build. 而非 +：GitHub Release 会改写资源名里的非字母数字字符，
// 使上传名与本地名不一致，且 gh upload --clobber 无法再按名覆盖
export function artifactName(version, stamp, suffix) {
  return `Bilayer-${version}-build.${assertStamp(stamp)}${suffix}`;
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "stamp") {
      console.log(formatBuildStamp(resolveBuildTime()));
    } else if (command === "number" && args.length === 1) {
      console.log(toBuildNumber(args[0]));
    } else if (command === "artifact" && args.length === 3) {
      console.log(artifactName(args[0], args[1], args[2]));
    } else {
      throw new Error("usage: build-metadata.mjs stamp | number <stamp> | artifact <version> <stamp> <suffix>");
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
