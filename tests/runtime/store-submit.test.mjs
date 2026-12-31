// [INPUT]: 商店提交脚本、模拟的 wxt submit 与 Edge 接口。
// [OUTPUT]: 校验缺密钥时跳过、密钥只传给对应商店、Edge 等到真实结果才算提交成功。
// [POS]: 运行时测试中的商店提交回归，不访问网络。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { chromeReadToken, compareVersions, firefoxToken, missingSecrets, STORE_IDS, STORES } from "../../scripts/stores.mjs";
import { checkEdgeKey, publishEdge, submitStore } from "../../scripts/submit-store.mjs";
import { BROWSER_STORES } from "../../site/src/content/stores.ts";
import { temporaryDirectory } from "./helpers/packageFixture.mjs";

const secrets = Object.fromEntries(STORE_IDS.flatMap((id) => STORES[id].secrets).map((name) => [name, `value-of-${name}`]));
const pins = { BILAYER_BUILD_TIME: "1798700000", BILAYER_GIT_SHA: "183201b" };

function packages(context) {
  const directory = temporaryDirectory(context, "bilayer-store-submit-");
  for (const suffix of ["-chrome.zip", "-edge.zip", "-firefox.xpi", "-source.zip"]) {
    writeFileSync(join(directory, `Bilayer-1.2.3-build.20270105.0101${suffix}`), suffix);
  }
  return directory;
}

/** 依次给出预设应答，并记录请求。 */
function scriptedFetch(...responses) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method ?? "GET", headers: init.headers });
    return responses.shift();
  };
  return { fetch, requests };
}

const accepted = () => new Response(null, { status: 202, headers: { location: "op-1" } });
const operation = (body) => Response.json(body);

test("the website and the submit script name the same store listings", () => {
  for (const id of ["chrome", "edge"]) assert.ok(BROWSER_STORES[id].url.endsWith(`/${STORES[id].extensionId}`), id);
  const manifestConfig = readFileSync(new URL("../../wxt.config.ts", import.meta.url), "utf8");
  assert.ok(manifestConfig.includes(`id: "${STORES.firefox.extensionId}"`));
});

test("a store with any missing secret is skipped and names what is missing", async (context) => {
  const directory = packages(context);
  for (const id of STORE_IDS) {
    const run = () => assert.fail("a skipped store must not submit");
    assert.deepEqual(await submitStore(id, { env: {}, directory, run }), { result: "skipped", missing: STORES[id].secrets });
    const [first, ...rest] = STORES[id].secrets;
    const env = { ...secrets, ...pins, [first]: "  " };
    assert.deepEqual(await submitStore(id, { env, directory, run }), { result: "skipped", missing: [first] });
    assert.deepEqual(missingSecrets(id, { ...secrets, [first]: "" }), [first]);
    assert.ok(rest.length > 0);
  }
});

test("each store receives only its own credentials and package", async (context) => {
  const directory = packages(context);
  for (const id of STORE_IDS) {
    let received;
    let metadata;
    const run = (environment) => {
      received = environment;
      if (environment.FIREFOX_AMO_METADATA_FILE) metadata = JSON.parse(readFileSync(environment.FIREFOX_AMO_METADATA_FILE, "utf8"));
    };
    const { fetch } = scriptedFetch(accepted(), operation({ status: "Succeeded" }));
    const outcome = await submitStore(id, { env: { ...secrets, ...pins, UNRELATED_TOKEN: "x" }, directory, run, fetch, interval: 0 });
    assert.deepEqual(outcome, { result: "submitted" });
    assert.equal(received.DRY_RUN, "false");
    assert.equal(received.UNRELATED_TOKEN, undefined);
    for (const other of STORE_IDS.filter((value) => value !== id)) {
      for (const name of STORES[other].secrets) assert.equal(received[name], undefined, `${id} received ${name}`);
      assert.equal(received[`${other.toUpperCase()}_ZIP`], undefined);
    }
    assert.ok(received[`${id.toUpperCase()}_ZIP`].endsWith(STORES[id].packageSuffix));
    if (id === "firefox") {
      assert.ok(received.FIREFOX_SOURCES_ZIP.endsWith("-source.zip"));
      assert.deepEqual(Object.keys(metadata), ["version"]);
      assert.match(metadata.version.approval_notes, /BILAYER_BUILD_TIME=1798700000 BILAYER_GIT_SHA=183201b npm run package:firefox/);
    }
  }
});

test("a dry run never publishes the Edge draft and still reports a rejected key", async (context) => {
  const directory = packages(context);
  const env = { ...secrets, ...pins };
  let dryRun;
  const run = (environment) => { dryRun = environment.DRY_RUN; };
  const notFound = scriptedFetch(new Response("", { status: 404 }));
  assert.deepEqual(await submitStore("edge", { env, directory, run, dryRun: true, fetch: notFound.fetch }), { result: "checked" });
  assert.equal(dryRun, "true");
  assert.deepEqual(notFound.requests.map(({ method }) => method), ["GET"]);
  for (const status of [401, 403]) {
    await assert.rejects(checkEdgeKey(env, scriptedFetch(new Response("", { status }))), /rejected the API key/);
  }
});

test("a failed wxt submit stops before the Edge draft is published", async (context) => {
  const { fetch, requests } = scriptedFetch();
  await assert.rejects(submitStore("edge", {
    env: { ...secrets, ...pins }, directory: packages(context), fetch, run: () => { throw new Error("wxt submit exited with 1"); },
  }), /exited with 1/);
  assert.deepEqual(requests, []);
});

test("Edge counts as submitted only after the operation succeeds", async () => {
  const succeeded = scriptedFetch(accepted(), operation({ status: "InProgress" }), new Response("", { status: 503 }), operation({ status: "Succeeded" }));
  await publishEdge(secrets, { fetch: succeeded.fetch, interval: 0 });
  assert.deepEqual(succeeded.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`), [
    "POST /v1/products/value-of-EDGE_PRODUCT_ID/submissions",
    ...Array(3).fill("GET /v1/products/value-of-EDGE_PRODUCT_ID/submissions/operations/op-1"),
  ]);
  assert.equal(succeeded.requests[0].headers.Authorization, "ApiKey value-of-EDGE_API_KEY");
  const inReview = scriptedFetch(accepted(), operation({ status: "Failed", errorCode: "InProgressSubmission", message: "Try again later", errors: null }));
  await assert.rejects(publishEdge(secrets, { fetch: inReview.fetch, interval: 0 }), /InProgressSubmission \| Try again later/);
  await assert.rejects(publishEdge(secrets, scriptedFetch(new Response("denied", { status: 401 }))), /HTTP 401 denied/);
  await assert.rejects(publishEdge(secrets, scriptedFetch(new Response("", { status: 202 }))), /did not accept/);
  await assert.rejects(publishEdge(secrets, {
    fetch: scriptedFetch(accepted(), operation({ status: "InProgress" }), operation({ status: "InProgress" })).fetch, interval: 0, attempts: 2,
  }), /did not report a result in time/);
});

test("store tokens are signed, short-lived and accept a private key copied with literal \\n", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const now = Date.parse("2027-01-05T00:00:00Z");
  for (const key of [pem, JSON.stringify(pem), pem.replaceAll("\n", "\\n")]) {
    let assertion;
    const token = await chromeReadToken({ ...secrets, CHROME_SERVICE_ACCOUNT_PRIVATE_KEY: key }, {
      now, fetch: async (_url, { body }) => { assertion = body.get("assertion"); return Response.json({ access_token: "short-lived" }); },
    });
    assert.equal(token, "short-lived");
    const [header, claims, signature] = assertion.split(".");
    assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url"));
    assert.equal(JSON.parse(Buffer.from(claims, "base64url")).scope, "https://www.googleapis.com/auth/chromewebstore.readonly");
  }
  const claims = JSON.parse(Buffer.from(firefoxToken(secrets, now).split(".")[1], "base64url"));
  assert.equal(claims.iss, "value-of-FIREFOX_JWT_ISSUER");
  assert.ok(claims.exp - claims.iat <= 300);
});

test("versions compare numerically", () => {
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareVersions("0.5.0", "0.5"), 0);
  assert.equal(compareVersions("0.4.0", "0.5.0"), -1);
});
