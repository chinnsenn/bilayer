// [INPUT]: 商店状态脚本与三家商店、GitHub、线上官网的应答样本。
// [OUTPUT]: 校验可安装与审核中版本的来源、查询失败时沿用旧值、退回只提醒一次。
// [POS]: 运行时测试中的官网商店状态回归，不访问网络。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "vitest";
import { collectStatus, normalizeStatus, parseUpdateCheck, readChromeReview, readFirefoxReview, readSubmissions, resolveStore } from "../../scripts/store-status.mjs";
import { STORES } from "../../scripts/stores.mjs";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse("2027-01-05T00:00:00Z");
const none = { available: null, inReview: null };
const reviewing = { available: "0.4.0", inReview: "0.5.0" };

const updateCheck = (id, attributes, status = "ok") =>
  `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><daystart elapsed_days="7300"/><app appid="${id}" status="${status}"><updatecheck ${attributes}/></app></gupdate>`;

test("the update check yields the installable version, a definite absence, or an error", () => {
  const id = STORES.chrome.extensionId;
  assert.equal(parseUpdateCheck(updateCheck(id, 'codebase="https://x.invalid/a.crx" prodversionmin="111" status="ok" version="0.4.0"'), id), "0.4.0");
  assert.equal(parseUpdateCheck(updateCheck(id, 'status="ok" version="0.4.0.0"'), id), "0.4.0");
  assert.equal(parseUpdateCheck(updateCheck(id, 'status="ok" version="0.4.0.1"'), id), "0.4.0.1");
  assert.equal(parseUpdateCheck(updateCheck(id, 'status="noupdate"'), id), null);
  assert.equal(parseUpdateCheck(`<gupdate><app appid="${id}" status="error-unknownApplication"/></gupdate>`, id), null);
  assert.throws(() => parseUpdateCheck(updateCheck("other", 'version="9.9.9"'), id), /without this extension/);
  assert.throws(() => parseUpdateCheck(updateCheck(id, 'status="ok"'), id), /without a version/);
  assert.throws(() => parseUpdateCheck("<html>Sign in</html>", id), /without this extension/);
});

test("a newer version in review sits beside the installable one until it is published", () => {
  const review = { version: "0.5.0", state: "pending" };
  const resolve = (options) => resolveStore({ previous: none, now, ...options });
  assert.deepEqual(resolve({ publicVersion: "0.4.0", review }), { status: reviewing, attention: false });
  assert.deepEqual(resolve({ publicVersion: "0.5.0", review }).status, { available: "0.5.0", inReview: null });
  assert.deepEqual(resolve({ publicVersion: null, review }).status, { available: null, inReview: "0.5.0" });
  assert.deepEqual(resolve({ publicVersion: "0.4.0", review: null, previous: reviewing }).status, { available: "0.4.0", inReview: null });
});

test("a store without a review API is inferred from the recorded submission and gives up after two weeks", () => {
  const resolve = (options) => resolveStore({ previous: none, publicVersion: "0.4.0", review: "none", now, ...options });
  const submission = { version: "0.5.0", at: now - DAY };
  assert.deepEqual(resolve({ submission }), { status: reviewing, attention: false });
  assert.deepEqual(resolve({ submission, publicVersion: "0.5.0" }).status, { available: "0.5.0", inReview: null });
  assert.deepEqual(resolve({}).status, { available: "0.4.0", inReview: null });
  const stale = { version: "0.5.0", at: now - 15 * DAY };
  assert.deepEqual(resolve({ submission: stale, previous: reviewing }), { status: { available: "0.4.0", inReview: null }, attention: true });
  assert.equal(resolve({ submission: stale, previous: { available: "0.4.0", inReview: null } }).attention, false);
});

test("a rejection leaves the website silent and asks the maintainer once", () => {
  const review = { version: "0.5.0", state: "rejected" };
  const first = resolveStore({ previous: reviewing, publicVersion: "0.4.0", review, now });
  assert.deepEqual(first, { status: { available: "0.4.0", inReview: null }, attention: true });
  assert.equal(resolveStore({ previous: first.status, publicVersion: "0.4.0", review, now }).attention, false);
  assert.equal(resolveStore({ previous: none, publicVersion: "0.4.0", review: { version: null, state: "rejected" }, now }).attention, false);
});

test("a failed query keeps the last known answer and never infers a review from the submission record", () => {
  const submission = { version: "0.5.0", at: now };
  assert.deepEqual(resolveStore({ previous: reviewing, publicVersion: undefined, review: undefined, submission, now }).status, reviewing);
  assert.deepEqual(resolveStore({ previous: reviewing, publicVersion: "0.5.0", review: undefined, now }).status, { available: "0.5.0", inReview: null });
  const afterRejection = { available: "0.4.0", inReview: null };
  assert.deepEqual(resolveStore({ previous: afterRejection, publicVersion: "0.4.0", review: undefined, submission, now }).status, afterRejection);
});

test("review answers map to pending or rejected", () => {
  const chrome = (state) => readChromeReview({ submittedItemRevisionStatus: { state, distributionChannels: [{ crxVersion: "0.5.0" }] } });
  assert.deepEqual(chrome("PENDING_REVIEW"), { version: "0.5.0", state: "pending" });
  for (const state of ["REJECTED", "CANCELLED"]) assert.deepEqual(chrome(state), { version: "0.5.0", state: "rejected" });
  for (const state of ["STAGED", "PUBLISHED"]) assert.equal(chrome(state), null);
  assert.equal(readChromeReview({ publishedItemRevisionStatus: { state: "PUBLISHED" } }), null);
  const firefox = (status) => readFirefoxReview({ results: [{ version: "0.5.0", file: { status } }, { version: "0.4.0", file: { status: "disabled" } }] });
  assert.deepEqual(firefox("unreviewed"), { version: "0.5.0", state: "pending" });
  assert.deepEqual(firefox("disabled"), { version: "0.5.0", state: "rejected" });
  assert.equal(firefox("public"), null);
  assert.equal(readFirefoxReview({ results: [] }), null);
});

test("the newest successful submission wins and unknown content is dropped", () => {
  const record = (context, state = "success") => ({ context, state, created_at: "2027-01-04T00:00:00Z" });
  assert.deepEqual(readSubmissions([
    { tag: "v0.5.1", statuses: [record("store/chrome"), record("store/edge", "failure")] },
    { tag: "nightly", statuses: [record("store/firefox")] },
    { tag: "v0.5.0", statuses: [record("store/chrome"), record("store/edge"), record("ci")] },
  ]), { chrome: { version: "0.5.1", at: Date.parse("2027-01-04T00:00:00Z") }, edge: { version: "0.5.0", at: Date.parse("2027-01-04T00:00:00Z") } });
  assert.deepEqual(normalizeStatus({ chrome: { available: "<b>", inReview: 5 }, extra: 1 }), { chrome: none, edge: none, firefox: none });
});

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const credentials = {
  CHROME_PUBLISHER_ID: "publisher",
  CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL: "robot@example.invalid",
  CHROME_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  FIREFOX_JWT_ISSUER: "issuer",
  FIREFOX_JWT_SECRET: "secret",
};

/** 按主机和路径给应答，没有登记的请求返回 503。 */
function network(overrides = {}) {
  const requested = [];
  const routes = {
    "bilayer.chinnsenn.com/store-status.json": () => new Response("", { status: 404 }),
    "clients2.google.com/service/update2/crx": () => new Response(updateCheck(STORES.chrome.extensionId, 'status="ok" version="0.4.0"')),
    // 真实服务把版本号补成四段，请求没有带已装版本时返回 500
    "edge.microsoft.com/extensionwebstorebase/v1/crx": (url) => new URLSearchParams(url.searchParams.get("x")).get("v")
      ? new Response(updateCheck(STORES.edge.extensionId, 'status="ok" version="0.4.0.0"'))
      : new Response("", { status: 500 }),
    "addons.mozilla.org/api/v5/addons/addon/bilayer%40chinnsenn.com/": () => Response.json({ current_version: { version: "0.5.0" } }),
    "addons.mozilla.org/api/v5/addons/addon/bilayer%40chinnsenn.com/versions/": () => Response.json({ results: [{ version: "0.5.0", file: { status: "public" } }] }),
    "oauth2.googleapis.com/token": () => Response.json({ access_token: "token" }),
    [`chromewebstore.googleapis.com/v2/publishers/publisher/items/${STORES.chrome.extensionId}:fetchStatus`]: () =>
      Response.json({ submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.5.0" }] } }),
    "api.github.com/repos/owner/repo/releases": () => Response.json([{ tag_name: "v0.5.0" }, { tag_name: "v0.6.0", draft: true }]),
    "api.github.com/repos/owner/repo/commits/v0.5.0/status": () => Response.json({ statuses: [{ context: "store/edge", state: "success", created_at: new Date(now).toISOString() }] }),
    ...overrides,
  };
  const fetch = async (input) => {
    const url = new URL(input);
    requested.push(url.host + url.pathname);
    return routes[url.host + url.pathname]?.(url) ?? new Response("", { status: 503 });
  };
  return { fetch, requested };
}

const collect = (overrides, env = credentials) => {
  const warnings = [];
  const { fetch, requested } = network(overrides);
  return collectStatus({ env: { GITHUB_REPOSITORY: "owner/repo", ...env }, fetch, retryDelay: 0, now, warn: (line) => warnings.push(line) })
    .then((result) => ({ ...result, warnings, requested }));
};
const published = (status) => ({ "bilayer.chinnsenn.com/store-status.json": () => Response.json(status) });

test("a full refresh combines all sources and deploys only when something changed", async () => {
  const expected = { chrome: reviewing, edge: reviewing, firefox: { available: "0.5.0", inReview: null } };
  const first = await collect();
  assert.deepEqual(first.status, expected);
  assert.deepEqual([first.changed, first.attention, first.warnings], [true, [], []]);
  assert.equal((await collect(published(expected))).changed, false);
});

test("without credentials the site still shows public versions and never calls the review APIs", async () => {
  const result = await collect({}, {});
  assert.deepEqual(result.status, { chrome: { available: "0.4.0", inReview: null }, edge: reviewing, firefox: { available: "0.5.0", inReview: null } });
  assert.ok(!result.requested.some((path) => /oauth2|chromewebstore|\/versions\//.test(path)));
});

test("an outage keeps the published answer, and an unreadable website never triggers a scheduled deployment", async () => {
  const live = { chrome: reviewing, edge: reviewing, firefox: { available: "0.4.0", inReview: null } };
  const down = () => new Response("", { status: 500 });
  const outage = Object.fromEntries(["clients2.google.com/service/update2/crx", "edge.microsoft.com/extensionwebstorebase/v1/crx",
    "addons.mozilla.org/api/v5/addons/addon/bilayer%40chinnsenn.com/", "addons.mozilla.org/api/v5/addons/addon/bilayer%40chinnsenn.com/versions/",
    "oauth2.googleapis.com/token", "api.github.com/repos/owner/repo/releases"].map((path) => [path, down]));
  const result = await collect({ ...outage, ...published(live) });
  assert.deepEqual(result.status, live);
  assert.equal(result.changed, false);
  assert.ok(result.warnings.length >= 5);
  const blind = await collect({ "bilayer.chinnsenn.com/store-status.json": down });
  assert.equal(blind.changed, false);
  assert.equal(blind.status.chrome.available, "0.4.0");
});
