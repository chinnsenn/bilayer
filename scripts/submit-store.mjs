// [INPUT]: 商店名、dist/ 中的安装包、商店密钥环境变量与 wxt submit。
// [OUTPUT]: 提交一家商店，或在缺密钥时跳过。结果写入步骤输出 result：submitted、checked 或 skipped。
// [POS]: 发布工作流的商店提交入口。每家单独运行，一家失败不影响另外两家。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { addSummary, findPackage, missingSecrets, normalizePrivateKey, setOutput, STORES } from "./stores.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const EDGE_API = "https://api.addons.microsoftedge.microsoft.com";

/** AMO 审核员要按这段说明从源码包重建出同样的文件。 */
export function reviewerNotes({ version, buildTime, gitSha }) {
  return [
    `Bilayer ${version}. Source: https://github.com/chinnsenn/bilayer at commit ${gitSha}.`,
    "Build with Node.js 22 on Linux or macOS (system zip required):",
    "npm ci",
    `BILAYER_BUILD_TIME=${buildTime} BILAYER_GIT_SHA=${gitSha} npm run package:firefox`,
    "The XPI is written to dist/. Both variables are required to reproduce the submitted files.",
  ].join("\n");
}

/** 只传当前商店需要的变量，其余商店的密钥不进子进程。 */
export function submitEnvironment(storeId, { env, packagePath, sourcePath, metadataPath, dryRun }) {
  const shared = { PATH: env.PATH, HOME: env.HOME, CI: "true", DRY_RUN: String(dryRun) };
  if (storeId === "chrome") {
    return { ...shared,
      CHROME_API_VERSION: "v2",
      CHROME_ZIP: packagePath,
      CHROME_EXTENSION_ID: STORES.chrome.extensionId,
      CHROME_PUBLISHER_ID: env.CHROME_PUBLISHER_ID,
      CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL: env.CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL,
      CHROME_SERVICE_ACCOUNT_PRIVATE_KEY: normalizePrivateKey(env.CHROME_SERVICE_ACCOUNT_PRIVATE_KEY),
    };
  }
  if (storeId === "edge") {
    return { ...shared,
      EDGE_ZIP: packagePath,
      EDGE_PRODUCT_ID: env.EDGE_PRODUCT_ID,
      EDGE_CLIENT_ID: env.EDGE_CLIENT_ID,
      EDGE_API_KEY: env.EDGE_API_KEY,
      // wxt submit 发出 Edge 发布请求后不查结果。这里只让它上传和验证，发布由 publishEdge 完成并等到结果。
      EDGE_SKIP_SUBMIT_REVIEW: "true",
    };
  }
  return { ...shared,
    FIREFOX_ZIP: packagePath,
    FIREFOX_SOURCES_ZIP: sourcePath,
    FIREFOX_AMO_METADATA_FILE: metadataPath,
    FIREFOX_EXTENSION_ID: STORES.firefox.extensionId,
    FIREFOX_JWT_ISSUER: env.FIREFOX_JWT_ISSUER,
    FIREFOX_JWT_SECRET: env.FIREFOX_JWT_SECRET,
  };
}

function edgeRequest(env, fetch) {
  const base = `${EDGE_API}/v1/products/${env.EDGE_PRODUCT_ID.trim()}/submissions`;
  const headers = { Authorization: `ApiKey ${env.EDGE_API_KEY.trim()}`, "X-ClientID": env.EDGE_CLIENT_ID.trim() };
  return (path, init = {}) => fetch(`${base}${path}`, {
    ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(30_000),
  });
}

/** Edge 没有只验证密钥的接口。查一个不存在的操作：被拒说明密钥无效，其他答复只说明没有被拒。 */
export async function checkEdgeKey(env, { fetch = globalThis.fetch } = {}) {
  const response = await edgeRequest(env, fetch)("/operations/00000000-0000-0000-0000-000000000000");
  if (response.status === 401 || response.status === 403) {
    throw new Error(`Microsoft Edge Add-ons rejected the API key (HTTP ${response.status}). Keys expire after 72 days.`);
  }
}

/** 发布 Edge 草稿并等到服务端给出结果。返回即表示已进入审核。 */
export async function publishEdge(env, { fetch = globalThis.fetch, interval = 10_000, attempts = 60 } = {}) {
  const request = edgeRequest(env, fetch);
  const started = await request("", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const operation = started.headers.get("location");
  if (started.status !== 202 || !operation) {
    throw new Error(`Microsoft Edge Add-ons did not accept the submission: HTTP ${started.status} ${await started.text()}`);
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = await request(`/operations/${operation.split("/").at(-1)}`);
    if (response.ok) {
      const result = await response.json();
      if (result.status === "Succeeded") return;
      if (result.status !== "InProgress") {
        const details = [result.errorCode, result.message, ...(result.errors ?? []).map((error) => error?.message ?? String(error))];
        throw new Error(`Microsoft Edge Add-ons submission failed: ${details.filter(Boolean).join(" | ")}`);
      }
    } else if (response.status < 500) {
      throw new Error(`Microsoft Edge Add-ons status check returned HTTP ${response.status}`);
    }
    await delay(interval);
  }
  throw new Error("Microsoft Edge Add-ons did not report a result in time. Check Partner Center before submitting again.");
}

function runWxtSubmit(environment) {
  const result = spawnSync(process.execPath, [join(projectRoot, "node_modules/wxt/bin/wxt.mjs"), "submit"], {
    cwd: projectRoot, env: environment, stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`wxt submit exited with ${result.status ?? result.signal}`);
}

export async function submitStore(storeId, {
  env = process.env, directory = join(projectRoot, "dist"), dryRun = false, run = runWxtSubmit, fetch = globalThis.fetch, interval,
} = {}) {
  const store = STORES[storeId];
  if (!store) throw new Error(`Unknown store: ${storeId}`);
  const packagePath = findPackage(directory, store.packageSuffix);
  const missing = missingSecrets(storeId, env);
  if (missing.length > 0) return { result: "skipped", missing };

  const temporary = mkdtempSync(join(tmpdir(), "bilayer-submit-"));
  try {
    const options = { env, packagePath, dryRun };
    if (storeId === "firefox") {
      const { version } = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
      if (!env.BILAYER_BUILD_TIME || !env.BILAYER_GIT_SHA) throw new Error("BILAYER_BUILD_TIME and BILAYER_GIT_SHA are required for Firefox");
      options.sourcePath = findPackage(directory, "-source.zip");
      options.metadataPath = join(temporary, "amo.json");
      writeFileSync(options.metadataPath, JSON.stringify({ version: {
        approval_notes: reviewerNotes({ version, buildTime: env.BILAYER_BUILD_TIME, gitSha: env.BILAYER_GIT_SHA }),
      } }));
    }
    run(submitEnvironment(storeId, options));
    if (storeId === "edge") {
      if (dryRun) await checkEdgeKey(env, { fetch });
      else await publishEdge(env, { fetch, interval });
    }
    return { result: dryRun ? "checked" : "submitted" };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [storeId, option, ...extra] = process.argv.slice(2);
  if (!STORES[storeId] || (option && option !== "--dry-run") || extra.length > 0) {
    console.error("Usage: node scripts/submit-store.mjs <chrome|edge|firefox> [--dry-run]");
    process.exit(1);
  }
  const { name } = STORES[storeId];
  const dryRun = option === "--dry-run";
  try {
    const { result, missing } = await submitStore(storeId, { dryRun });
    setOutput("result", result);
    if (result === "skipped") {
      console.log(`::warning title=${name} 没有提交::缺少 Secret：${missing.join("、")}`);
      addSummary(`**${name}：没有提交。** 缺少 Secret：${missing.map((secret) => `\`${secret}\``).join("、")}。补齐后重跑这一个任务即可。`);
    } else if (result === "checked") {
      addSummary(storeId === "edge"
        ? `**${name}：试运行，没有提交。** 密钥没有被拒绝。Edge 不提供只验证密钥的接口，真正提交时才能完全确认。`
        : `**${name}：试运行，没有提交。** 密钥可用。`);
    } else {
      addSummary(`**${name}：已提交，等待审核。**`);
    }
  } catch (error) {
    const outcome = dryRun ? "检查没有通过" : "提交失败";
    console.error(`::error title=${name} ${outcome}::${String(error.message).replaceAll("\n", " ")}`);
    addSummary(`**${name}：${outcome}。** 原因见这一步的日志。`);
    process.exit(1);
  }
}
