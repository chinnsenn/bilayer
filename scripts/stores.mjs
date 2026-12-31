// [INPUT]: 环境变量里的商店密钥与 dist/ 中的安装包。
// [OUTPUT]: 提供三家商店的公开标识、所需密钥名、令牌签发、安装包定位与版本比较。
// [POS]: 商店提交与审核状态查询共用的事实来源。密钥只从环境读取，不写文件也不打印。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHmac, createSign, randomUUID } from "node:crypto";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const STORES = {
  chrome: {
    name: "Chrome Web Store",
    extensionId: "doabnhncdcfnonmeifcdmgpkeocicpgj",
    packageSuffix: "-chrome.zip",
    secrets: ["CHROME_PUBLISHER_ID", "CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL", "CHROME_SERVICE_ACCOUNT_PRIVATE_KEY"],
  },
  edge: {
    name: "Microsoft Edge Add-ons",
    extensionId: "emomdngbklohgkminmgjpogchipjmfdm",
    packageSuffix: "-edge.zip",
    secrets: ["EDGE_PRODUCT_ID", "EDGE_CLIENT_ID", "EDGE_API_KEY"],
  },
  firefox: {
    name: "Firefox Add-ons",
    extensionId: "bilayer@chinnsenn.com",
    packageSuffix: "-firefox.xpi",
    secrets: ["FIREFOX_JWT_ISSUER", "FIREFOX_JWT_SECRET"],
  },
};

export const STORE_IDS = Object.keys(STORES);

export function missingSecrets(storeId, env = process.env) {
  return STORES[storeId].secrets.filter((name) => !env[name]?.trim());
}

/** 服务账号 JSON 里的私钥把换行写成 \n 两个字符，照抄进 Secret 也要能用。 */
export function normalizePrivateKey(value) {
  return value.trim().replace(/^"|"$/g, "").replaceAll("\\n", "\n");
}

/** 比较 a.b.c 形式的版本号，缺位按 0 计。 */
export function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export function findPackage(directory, suffix) {
  const matches = readdirSync(directory).filter((name) => name.endsWith(suffix));
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one *${suffix} in ${directory}, found ${matches.length}`);
  }
  return join(directory, matches[0]);
}

function encodeJwt(header, claims, sign) {
  const input = [header, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  return `${input}.${sign(input)}`;
}

export function firefoxToken(env = process.env, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  return encodeJwt({ alg: "HS256", typ: "JWT" },
    { iss: env.FIREFOX_JWT_ISSUER.trim(), jti: randomUUID(), iat, exp: iat + 60 },
    (input) => createHmac("sha256", env.FIREFOX_JWT_SECRET.trim()).update(input).digest("base64url"));
}

/** 用服务账号换取只读的 Chrome Web Store 访问令牌。 */
export async function chromeReadToken(env = process.env, { fetch = globalThis.fetch, now = Date.now() } = {}) {
  const iat = Math.floor(now / 1000);
  const audience = "https://oauth2.googleapis.com/token";
  const assertion = encodeJwt({ alg: "RS256", typ: "JWT" }, {
    iss: env.CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL.trim(),
    scope: "https://www.googleapis.com/auth/chromewebstore.readonly",
    aud: audience,
    iat,
    exp: iat + 300,
  }, (input) => createSign("RSA-SHA256").update(input).sign(normalizePrivateKey(env.CHROME_SERVICE_ACCOUNT_PRIVATE_KEY), "base64url"));
  const response = await fetch(audience, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Google token exchange returned HTTP ${response.status}`);
  return (await response.json()).access_token;
}

/** 在 Actions 里写步骤输出，本地运行时什么都不写。 */
export function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

export function addSummary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
}
