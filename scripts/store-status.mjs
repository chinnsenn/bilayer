// [INPUT]: 三家商店的公开版本、审核接口、GitHub 上的提交记录，以及线上官网的上一次结果。
// [OUTPUT]: 写入官网使用的 storeStatus.json，并给出 changed 与 attention 两个步骤输出。
// [POS]: 官网商店状态的唯一来源，由 pages.yml 定时和部署时运行。只用 Node 自带模块，不需要先装依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { addSummary, chromeReadToken, compareVersions, firefoxToken, missingSecrets, setOutput, STORE_IDS, STORES } from "./stores.mjs";

export const STATUS_FILE = fileURLToPath(new URL("../site/src/content/storeStatus.json", import.meta.url));
const PUBLISHED_STATUS_URL = "https://bilayer.chinnsenn.com/store-status.json";
const VERSION_PATTERN = /^\d+(?:\.\d+){1,3}$/;
// Edge 的接口不给审核结果。提交这么久还没上架，就不再写「审核中」，改为提醒维护者去后台看。
const SUBMISSION_LIMIT_MS = 14 * 24 * 60 * 60 * 1000;

// Edge 把版本号补成四段（0.4.0.0），展示前去掉补上的 0。
const versionOrNull = (value) => (typeof value === "string" && VERSION_PATTERN.test(value)
  ? value.replace(/^(\d+\.\d+\.\d+)\.0$/, "$1") : null);
const entry = (value) => ({ available: versionOrNull(value?.available), inReview: versionOrNull(value?.inReview) });

export function normalizeStatus(value) {
  return Object.fromEntries(STORE_IDS.map((id) => [id, entry(value?.[id])]));
}

/** 读浏览器更新检查的应答。商店明确没有可安装的版本时返回 null，看不懂的应答抛错。 */
export function parseUpdateCheck(xml, extensionId) {
  const app = xml.match(/<app\b[^>]*>[\s\S]*?<\/app>|<app\b[^>]*\/>/g)
    ?.find((block) => block.includes(extensionId));
  if (!app) throw new Error("Update check answered without this extension");
  const check = /<updatecheck\b[^>]*>/.exec(app)?.[0] ?? "";
  const version = versionOrNull(/\bversion="([^"]+)"/.exec(check)?.[1]);
  if (version) return version;
  if (/\bstatus="(?:noupdate|error-[\w-]+)"/.test(app)) return null;
  throw new Error("Update check answered without a version");
}

/**
 * 合成一家商店的状态。
 * publicVersion：可安装版本，undefined 表示这次没查到。
 * review：审核接口的答复 { version, state }。null 表示没有正在审核的提交，undefined 表示这次没查到，"none" 表示没有接口可查。
 * submission：发布工作流记录的最近一次提交 { version, at }。
 */
export function resolveStore({ previous, publicVersion, review, submission, now = Date.now() }) {
  const available = publicVersion === undefined ? previous.available : publicVersion;
  const isNewer = (version) => Boolean(version) && (!available || compareVersions(version, available) > 0);
  let inReview = null;
  let attention = false;
  if (review === undefined || (review === "none" && !submission)) {
    // 没有新消息：沿用上一次的「审核中」，直到这个版本上架。
    if (isNewer(previous.inReview)) inReview = previous.inReview;
  } else if (review === "none") {
    if (isNewer(submission.version)) {
      if (now - submission.at <= SUBMISSION_LIMIT_MS) inReview = submission.version;
      else attention = submission.version === previous.inReview;
    }
  } else if (review?.state === "pending") {
    if (isNewer(review.version)) inReview = review.version;
  } else if (review?.state === "rejected") {
    // 只在「审核中」变成「被退回」的那一次提醒，避免每次定时查询都报。
    attention = Boolean(review.version) && review.version === previous.inReview;
  }
  return { status: { available, inReview }, attention };
}

export function readChromeReview(body) {
  const submitted = body.submittedItemRevisionStatus;
  if (!submitted) return null;
  const version = versionOrNull(submitted.distributionChannels?.[0]?.crxVersion);
  if (submitted.state === "PENDING_REVIEW") return { version, state: "pending" };
  if (submitted.state === "REJECTED" || submitted.state === "CANCELLED") return { version, state: "rejected" };
  return null;
}

export function readFirefoxReview(body) {
  const newest = body.results?.[0];
  const version = versionOrNull(newest?.version);
  if (newest?.file?.status === "unreviewed") return { version, state: "pending" };
  if (newest?.file?.status === "disabled") return { version, state: "rejected" };
  return null;
}

/** 从新到旧找到每家商店最近一次成功提交的发布版本。 */
export function readSubmissions(releases) {
  const submissions = {};
  for (const { tag, statuses } of releases) {
    const version = versionOrNull(tag.replace(/^v/, ""));
    if (!version) continue;
    for (const id of STORE_IDS) {
      const record = statuses.find((status) => status.context === `store/${id}` && status.state === "success");
      if (record && !submissions[id]) submissions[id] = { version, at: Date.parse(record.created_at) };
    }
  }
  return submissions;
}

function createReader({ fetch = globalThis.fetch, retryDelay = 3_000 } = {}) {
  return async (url, { headers = {}, as = "json", allowMissing = false } = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
        if (allowMissing && response.status === 404) return null;
        if (response.ok) return as === "json" ? await response.json() : await response.text();
        const error = new Error(`${new URL(url).host} returned HTTP ${response.status}`);
        error.permanent = response.status < 500 && response.status !== 429;
        throw error;
      } catch (error) {
        if (error.permanent || attempt === 3) throw error;
        await delay(retryDelay);
      }
    }
  };
}

// 按浏览器的更新请求提问，已装版本写 0.0.0.0。Edge 缺少 v 时返回 HTTP 500。
const updateCheckUrl = (base, extensionId) =>
  `${base}?response=updatecheck&acceptformat=crx3&prodversion=999.0.0.0&x=${encodeURIComponent(`id=${extensionId}&v=0.0.0.0&uc`)}`;

export async function collectStatus({ env = process.env, fetch = globalThis.fetch, retryDelay, now = Date.now(), warn = console.warn } = {}) {
  const read = createReader({ fetch, retryDelay });
  /** 单项查询失败只记警告，由 resolveStore 决定沿用哪个旧值。 */
  const attempt = async (label, query) => {
    try {
      return await query();
    } catch (error) {
      warn(`::warning title=商店状态查询失败::${label}：${error.message}`);
      return undefined;
    }
  };
  const github = env.GITHUB_REPOSITORY && `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const githubHeaders = { Accept: "application/vnd.github+json", ...(env.GH_TOKEN ? { Authorization: `Bearer ${env.GH_TOKEN}` } : {}) };

  const publicVersions = {
    chrome: async () => parseUpdateCheck(await read(updateCheckUrl("https://clients2.google.com/service/update2/crx", STORES.chrome.extensionId), { as: "text" }), STORES.chrome.extensionId),
    edge: async () => parseUpdateCheck(await read(updateCheckUrl("https://edge.microsoft.com/extensionwebstorebase/v1/crx", STORES.edge.extensionId), { as: "text" }), STORES.edge.extensionId),
    firefox: async () => {
      const addon = await read(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(STORES.firefox.extensionId)}/`, { allowMissing: true });
      return versionOrNull(addon?.current_version?.version);
    },
  };
  const reviews = {
    chrome: async () => readChromeReview(await read(
      `https://chromewebstore.googleapis.com/v2/publishers/${env.CHROME_PUBLISHER_ID.trim()}/items/${STORES.chrome.extensionId}:fetchStatus`,
      { headers: { Authorization: `Bearer ${await chromeReadToken(env, { fetch })}` } },
    )),
    firefox: async () => readFirefoxReview(await read(
      `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(STORES.firefox.extensionId)}/versions/?filter=all_without_unlisted&page_size=5`,
      { headers: { Authorization: `JWT ${firefoxToken(env)}` } },
    )),
  };

  const [published, submissions, ...stores] = await Promise.all([
    attempt("官网上一次的状态", () => read(`${PUBLISHED_STATUS_URL}?t=${now}`, { allowMissing: true })),
    attempt("GitHub 上的提交记录", async () => {
      if (!github) return {};
      const releases = await read(`${github}/releases?per_page=5`, { headers: githubHeaders });
      return readSubmissions(await Promise.all(releases.filter((release) => !release.draft).map(async ({ tag_name: tag }) => ({
        tag, statuses: (await read(`${github}/commits/${encodeURIComponent(tag)}/status`, { headers: githubHeaders })).statuses,
      }))));
    }),
    ...STORE_IDS.map(async (id) => ({
      id,
      publicVersion: await attempt(`${STORES[id].name} 的可安装版本`, publicVersions[id]),
      review: reviews[id] && missingSecrets(id, env).length === 0
        ? await attempt(`${STORES[id].name} 的审核状态`, reviews[id])
        : "none",
    })),
  ]);

  const previous = normalizeStatus(published);
  const resolved = stores.map(({ id, publicVersion, review }) => ({
    id, ...resolveStore({ previous: previous[id], publicVersion, review, submission: submissions?.[id], now }),
  }));
  const status = Object.fromEntries(resolved.map(({ id, status: value }) => [id, value]));
  return {
    status,
    // 读不到线上结果时不算变化：定时任务宁可不部署，也不拿不完整的结果覆盖它。
    changed: published !== undefined && JSON.stringify(status) !== JSON.stringify(published === null ? null : previous),
    attention: resolved.filter((store) => store.attention).map((store) => store.id),
  };
}

export function describeStatus(status) {
  return STORE_IDS.map((id) => {
    const { available, inReview } = status[id];
    const parts = [available && `${available} 可安装`, inReview && `${inReview} 审核中`].filter(Boolean);
    return `- ${STORES[id].name}：${parts.join("，") || "没有版本信息，官网只显示商店链接"}`;
  }).join("\n");
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [option, ...extra] = process.argv.slice(2);
  if ((option && option !== "--print") || extra.length > 0) {
    console.error("Usage: node scripts/store-status.mjs [--print]");
    process.exit(1);
  }
  const { status, changed, attention } = await collectStatus();
  const text = `${JSON.stringify(status, null, 2)}\n`;
  addSummary(`官网的商店状态：\n\n${describeStatus(status)}`);
  if (option !== "--print") {
    if (readFileSync(STATUS_FILE, "utf8") !== text) writeFileSync(STATUS_FILE, text);
    setOutput("changed", changed);
    setOutput("attention", attention.map((id) => STORES[id].name).join("、"));
  }
}
