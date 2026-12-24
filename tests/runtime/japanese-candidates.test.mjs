
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const extensionRoot = join(projectRoot, "extension");
const lexiconRoot = join(extensionRoot, "src/background/japanese_lexicon");
const manifest = JSON.parse(readFileSync(join(lexiconRoot, "index.json"), "utf8"));
const candidatesGraph = await prepareModuleGraph({
  modules: { candidates: join(extensionRoot, "src/background/japanese_candidates.ts") }
});

test("IPADIC v2 assets are versioned, hashed, deterministic JSON data with the complete escaped notice", async () => {
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.encoding, "json");
  assert.equal(manifest.shardCodePointBits, 6);
  assert.equal(manifest.sourcePackage, "mecab-ipadic-seed");
  assert.equal(manifest.sourcePackageVersion, "0.0.2");
  assert.equal(manifest.sourceArchiveSha256, "64a6cc686b9c0e2a3e96f6894981cbd582cda3f1a17f8db9a50e112bcf757d85");
  assert.equal(manifest.sourceCsvSha256, "080197eb0284f6206329ce79c3277ad7245797dc73962ebe23c27f4edc2666f7");
  assert.equal(manifest.dictionaryVersion, "mecab-ipadic-2.7.0-20070801");
  assert.equal(manifest.semanticsVersion, "bilayer-ipadic-hiragana-v2");
  assert.equal(manifest.records, 266967);
  assert.equal(Object.keys(manifest.pages).length, 328);
  assert.equal(manifest.posTable.length, 11);
  assert.equal(manifest.datasetSha256, "ba1c089a5d017f86a199fbc492cc1416c3c4f1af2d09cde4c9d9413e4f71a770");
  assert.equal(manifest.dictionaryFingerprint, "dad345c89512aeafa57ea715e472959f8beca17dead287167070c1fa657a9f83");

  const dataset = createHash("sha256");
  let rawBytes = 0;
  for (const [pageId, descriptor] of Object.entries(manifest.pages).sort(([left], [right]) => Number.parseInt(left, 16) - Number.parseInt(right, 16))) {
    assert.equal(descriptor.file, `page-${pageId}.json`);
    assert.ok(descriptor.bytes <= 512 * 1024, `${pageId} bytes exceed limit`);
    const page = readFileSync(join(lexiconRoot, descriptor.file));
    assert.equal(page.byteLength, descriptor.bytes);
    assert.equal(createHash("sha256").update(page).digest("hex"), descriptor.sha256, pageId);
    dataset.update(Buffer.from(descriptor.file, "utf8"));
    dataset.update(Buffer.from([0]));
    dataset.update(Buffer.from(descriptor.sha256, "hex"));
    rawBytes += page.byteLength;
  }
  assert.equal(rawBytes, manifest.rawBytes);
  assert.equal(rawBytes, 9390628);
  assert.equal(dataset.digest("hex"), manifest.datasetSha256);

  const noticeHtml = readFileSync(join(extensionRoot, "src/settings/third-party-notices.html"), "utf8");
  const escapedNotice = noticeHtml.match(/<pre>([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(escapedNotice);
  const notice = escapedNotice.replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  assert.equal(createHash("sha256").update(notice, "utf8").digest("hex"), manifest.sourceNoticeSha256);
  assert.match(notice, /Nara Institute of Science and Technology/);
  assert.match(notice, /NO WARRANTY/);
});

test("all overlapping morphology candidates retain UTF-16 occurrence identity and kana-leading Han spans", async () => {
  const harness = createHarness();
  assert.equal(harness.requests.length, 0, "the packaged lexicon stays lazy until a cue batch is requested");
  const body = "😀今日今日、生物とお祝い";
  const result = await harness.service.getCandidateBatch([{ id: "line-1", bodyVersion: 7, text: body }]);
  assert.equal(result.ok, true);
  assert.equal(result.dictionary.fingerprint, manifest.dictionaryFingerprint);
  const spans = result.rows[0].spans;

  const todays = spans.filter((span) => span.surface === "今日");
  assert.deepEqual(JSON.parse(JSON.stringify(Array.from(todays, ({ start, end }) => [start, end]))), [[2, 4], [4, 6]]);
  assert.deepEqual(JSON.parse(JSON.stringify(Array.from(todays, (span) => Array.from(span.candidates, (candidate) => candidate.reading)))), [
    ["きょう", "こんにち"], ["きょう", "こんにち"]
  ]);
  assert.notEqual(todays[0].occurrenceId, todays[1].occurrenceId);
  assert.ok(spans.some((span) => span.surface === "今" && span.start === 2));
  assert.ok(spans.some((span) => span.surface === "日" && span.start === 3));
  assert.ok(spans.some((span) => span.surface === "生物" && span.start === body.indexOf("生物")
    && span.candidates.some((candidate) => candidate.reading === "せいぶつ")
    && span.candidates.some((candidate) => candidate.reading === "なまもの")));
  assert.ok(spans.some((span) => span.surface === "生" && span.start === body.indexOf("生物")));
  assert.ok(spans.some((span) => span.surface === "物" && span.start === body.indexOf("生物") + 1));
  assert.ok(spans.some((span) => span.surface === "お祝い" && span.start === body.indexOf("お祝い")
    && span.candidates.some((candidate) => candidate.reading === "おいわい")));
  assert.equal(result.rows[0].body, body);
  assert.equal(result.rows[0].bodyCodeUnits, body.length);
  assert.ok(result.rows[0].spans.every((span) => span.start >= 2 && span.end <= body.length));
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.rows[0]) && Object.isFrozen(todays[0].candidates[0]));
  assert.ok(harness.requests.every(({ url, options }) => url.startsWith("bilayer-extension://")
    && options.credentials === "omit" && options.redirect === "error"));
});

test("unknown spans abstain while later known spans still resolve; a fully unknown cue stays plain", async () => {
  const harness = createHarness();
  const result = await harness.service.getCandidateBatch([
    { id: "mixed", bodyVersion: "v1", text: "𠮷 今日" },
    { id: "unknown", bodyVersion: "v1", text: "𠮷" }
  ]);
  assert.equal(result.rows[0].status, "ready");
  assert.ok(result.rows[0].spans.some((span) => span.surface === "今日" && span.start === 3 && span.end === 5));
  assert.ok(result.rows[0].spans.every((span) => span.start >= 3 && span.end >= 3));
  assert.equal(result.rows[1].status, "abstain");
  assert.equal(result.rows[1].reason, "no_candidates");
});

test("invalid source readings are filtered without losing valid names or later candidates", async () => {
  const harness = createHarness();
  const body = "佐々木さんが今日来る。〇とひん斥を調べた今日。";
  const result = await harness.service.getCandidateBatch([{ id: "name-line", bodyVersion: "body-v1", text: body }]);
  assert.equal(result.ok, true);
  const spans = result.rows[0].spans;
  const name = spans.find((span) => span.surface === "佐々木");
  assert.ok(name?.candidates.some((candidate) => candidate.reading === "ささき"));
  assert.ok(!spans.some((span) => span.surface === "々"), "the invalid standalone symbol does not poison valid name candidates");
  const zero = spans.find((span) => span.surface === "〇");
  assert.ok(zero?.candidates.some((candidate) => candidate.reading === "れい"));
  assert.ok(zero?.candidates.every((candidate) => /^[\u3041-\u3096\u309d\u309eー]+$/.test(candidate.reading)));
  const rareWord = spans.find((span) => span.surface === "ひん斥");
  assert.ok(rareWord?.candidates.some((candidate) => candidate.reading === "ひんせき"));
  assert.ok(rareWord?.candidates.every((candidate) => candidate.reading !== "ひん斥"));
  const todays = spans.filter((span) => span.surface === "今日");
  assert.equal(todays.length, 2, "valid spans after unsupported dictionary readings remain available");
  assert.notEqual(todays[0].occurrenceId, todays[1].occurrenceId);
  assert.ok(spans.every((span) => span.candidates.every((candidate) => /^[\u3041-\u3096\u309d\u309eー]+$/.test(candidate.reading))));
});

test("LRU eviction is bounded while the current multi-page snapshot remains immutable", async () => {
  const harness = createHarness({ maxResidentPages: 1, maxResidentDictionaryBytes: 4 * 1024 * 1024 });
  const cues = [
    { id: "today", bodyVersion: 1, text: "今日" },
    { id: "biology", bodyVersion: 1, text: "生物" },
    { id: "name", bodyVersion: 1, text: "山田" }
  ];
  const result = await harness.service.getCandidateBatch(cues);
  assert.equal(result.ok, true);
  assert.ok(result.rows.every((row) => row.status === "ready" && row.spans.length > 0));
  assert.equal(harness.service.getStats().residentPages, 1);
  const before = JSON.stringify(result);
  await harness.service.getCandidateBatch([{ id: "today-again", bodyVersion: 2, text: "今日" }]);
  assert.equal(JSON.stringify(result), before);
  assert.equal(harness.service.getStats().residentPages, 1);
});

test("page bounds, oversized batches and queue saturation return abstain without partial candidates", async () => {
  const harness = createHarness();
  const tooManyPageIds = Object.keys(manifest.pages).slice(0, harness.limits.pagesPerBatch + 1);
  const tooManyPagesText = tooManyPageIds.map((pageId) => {
    const descriptor = manifest.pages[pageId];
    const page = JSON.parse(readFileSync(join(lexiconRoot, descriptor.file), "utf8"));
    return String.fromCodePoint(Number.parseInt(Object.keys(page.entries)[0], 16));
  }).join("");
  const tooManyPages = await harness.service.getCandidateBatch([{ id: "pages", bodyVersion: 1, text: tooManyPagesText }]);
  assert.equal(tooManyPages.reason, "batch_page_limit");
  assert.equal(harness.requests.filter(({ url }) => !url.endsWith("index.json")).length, 0);

  const tooManyCues = await harness.service.getCandidateBatch(Array.from({ length: 21 }, (_, index) => ({ id: `id-${index}`, bodyVersion: 1, text: "日" })));
  assert.equal(tooManyCues.reason, "batch_cue_limit");
  const tooMuchText = await harness.service.getCandidateBatch(Array.from({ length: 7 }, (_, index) => ({ id: `text-${index}`, bodyVersion: 1, text: "a".repeat(2000) })));
  assert.equal(tooMuchText.reason, "batch_text_limit");

  const gate = deferred();
  const queuedHarness = createHarness({ fetchGate: gate });
  const first = queuedHarness.service.getCandidateBatch([{ id: "active", bodyVersion: 1, text: "今日" }]);
  await queuedHarness.waitForRequest("index.json");
  const queued = Array.from({ length: 8 }, (_, index) => queuedHarness.service.getCandidateBatch([
    { id: `queued-${index}`, bodyVersion: 1, text: "生物" }
  ]));
  const overflow = await queuedHarness.service.getCandidateBatch([{ id: "overflow", bodyVersion: 1, text: "山田" }]);
  assert.equal(overflow.reason, "candidate_queue_limit");
  gate.resolve();
  const results = await Promise.all([first, ...queued]);
  assert.ok(results.every((result) => result.ok));
  assert.equal(queuedHarness.service.getStats().queuedBatches, 0);
});

test("failed local page loads are not retried inside a call and can recover on the next call", async () => {
  const harness = createHarness();
  const pageId = ("今日".codePointAt(0) >>> manifest.shardCodePointBits).toString(16).padStart(2, "0");
  const pageFile = manifest.pages[pageId].file;
  let failPage = true;
  harness.setFetchHook((url, options) => {
    if (failPage && url.endsWith(pageFile)) {
      failPage = false;
      return { ok: false, async arrayBuffer() { return new ArrayBuffer(0); } };
    }
    return harness.readResponse(url, options);
  });
  const cue = [{ id: "retry", bodyVersion: 1, text: "今日" }];
  const first = await harness.service.getCandidateBatch(cue);
  assert.equal(first.reason, "dictionary_unavailable");
  assert.equal(harness.requests.filter(({ url }) => url.endsWith(pageFile)).length, 1);
  const second = await harness.service.getCandidateBatch(cue);
  assert.equal(second.ok, true);
  assert.equal(harness.requests.filter(({ url }) => url.endsWith(pageFile)).length, 2);
});

test("corrupted JSON payload or hash mismatch is rejected fail-closed", async () => {
  const pageId = ("今".codePointAt(0) >>> manifest.shardCodePointBits).toString(16).padStart(2, "0");
  const pageFile = manifest.pages[pageId].file;

  // 1) 单字节篡改：解析前即被 SHA-256 校验拦截
  const hashHarness = createHarness();
  hashHarness.setFetchHook((url, options) => {
    if (url.endsWith(pageFile)) {
      const corrupted = Uint8Array.from(readFileSync(join(lexiconRoot, pageFile)));
      corrupted[corrupted.length - 1] ^= 0xff;
      return { ok: true, async arrayBuffer() { return corrupted.buffer; } };
    }
    return hashHarness.readResponse(url, options);
  });
  const hashMismatch = await hashHarness.service.getCandidateBatch([{ id: "corrupt-hash", bodyVersion: 1, text: "今" }]);
  assert.equal(hashMismatch.ok, false);
  assert.equal(hashMismatch.reason, "dictionary_unavailable");
  assert.equal(hashHarness.service.getStats().residentPages, 0);

  // 2) 合法签名的坏 JSON：通过哈希校验后在 JSON.parse 阶段 fail-closed
  const corruptJson = Uint8Array.from(Buffer.from("{bad json", "utf8"));
  const resignedManifest = resignManifestPage(manifest, pageId, {
    bytes: corruptJson.byteLength,
    sha256: createHash("sha256").update(corruptJson).digest("hex")
  });
  const jsonHarness = createHarness();
  jsonHarness.setFetchHook((url, options) => {
    if (url.endsWith("index.json")) return jsonBytesResponse(resignedManifest);
    if (url.endsWith(pageFile)) return { ok: true, async arrayBuffer() { return corruptJson.buffer; } };
    return jsonHarness.readResponse(url, options);
  });
  const corruptResult = await jsonHarness.service.getCandidateBatch([{ id: "corrupt-json", bodyVersion: 1, text: "今" }]);
  assert.equal(corruptResult.ok, false);
  assert.equal(corruptResult.reason, "dictionary_unavailable");
  assert.equal(jsonHarness.service.getStats().residentPages, 0);
});

test("page payload exceeding LIMITS.pageBytes is rejected fail-closed before JSON.parse", async () => {
  const pageId = ("今".codePointAt(0) >>> manifest.shardCodePointBits).toString(16).padStart(2, "0");
  const pageFile = manifest.pages[pageId].file;
  const oversizedRaw = Uint8Array.from(Buffer.alloc(512 * 1024 + 64, 0x20));

  const oversizedManifest = resignManifestPage(manifest, pageId, {
    bytes: 128,
    sha256: createHash("sha256").update(oversizedRaw).digest("hex")
  });

  let jsonParseCalls = 0;
  const countingJson = {
    stringify: JSON.stringify,
    parse(...args) {
      jsonParseCalls += 1;
      return JSON.parse(...args);
    }
  };
  const harness = createHarness({ globals: { JSON: countingJson } });
  harness.setFetchHook((url, options) => {
    if (url.endsWith("index.json")) return jsonBytesResponse(oversizedManifest);
    if (url.endsWith(pageFile)) return { ok: true, async arrayBuffer() { return oversizedRaw.buffer; } };
    return harness.readResponse(url, options);
  });

  const result = await harness.service.getCandidateBatch([{ id: "oversized", bodyVersion: 1, text: "今" }]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "dictionary_unavailable");
  assert.equal(jsonParseCalls, 1, "only index.json is parsed; oversized page aborts before JSON.parse");
  assert.equal(harness.service.getStats().residentPages, 0);
});

test("tampered posTable in index.json is rejected by dictionaryFingerprint check", async () => {
  const tampered = structuredClone(manifest);
  [tampered.posTable[0], tampered.posTable[1]] = [tampered.posTable[1], tampered.posTable[0]];
  const harness = createHarness();
  harness.setFetchHook((url, options) => {
    if (url.endsWith("index.json")) return jsonBytesResponse(tampered);
    return harness.readResponse(url, options);
  });

  const result = await harness.service.getCandidateBatch([{ id: "tampered-pos", bodyVersion: 1, text: "今" }]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "dictionary_unavailable");
  assert.equal(harness.requests.filter(({ url }) => !url.endsWith("index.json")).length, 0);
  assert.equal(harness.service.getStats().manifestLoaded, false);
});

function resignManifestPage(baseManifest, pageId, descriptorOverrides) {
  const cloned = structuredClone(baseManifest);
  cloned.pages[pageId] = { ...cloned.pages[pageId], ...descriptorOverrides };
  const dataset = createHash("sha256");
  for (const [, descriptor] of Object.entries(cloned.pages).sort(([left], [right]) => Number.parseInt(left, 16) - Number.parseInt(right, 16))) {
    dataset.update(Buffer.from(descriptor.file, "utf8"));
    dataset.update(Buffer.from([0]));
    dataset.update(Buffer.from(descriptor.sha256, "hex"));
  }
  cloned.datasetSha256 = dataset.digest("hex");
  cloned.dictionaryFingerprint = createHash("sha256").update([
    `schema=${cloned.schemaVersion}`,
    `dictionary=${cloned.dictionaryVersion}`,
    `semantics=${cloned.semanticsVersion}`,
    `source=${cloned.sourceCsvSha256}`,
    `shard=${cloned.shardCodePointBits}`,
    `pos=${cloned.posTable.join(",")}`,
    `dataset=${cloned.datasetSha256}`
  ].join("\n"), "utf8").digest("hex");
  return cloned;
}

function jsonBytesResponse(value) {
  const bytes = Uint8Array.from(Buffer.from(JSON.stringify(value), "utf8"));
  return { ok: true, async arrayBuffer() { return bytes.buffer; } };
}

function createHarness({ maxResidentPages, maxResidentDictionaryBytes, fetchGate, globals } = {}) {
  const requests = [];
  let fetchHook = null;
  const runtime = { runtime: { getURL: (path) => `bilayer-extension://${path}` } };
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (fetchGate && url.endsWith("index.json")) await fetchGate.promise;
    if (fetchHook) return fetchHook(url, options);
    return readResponse(url, options);
  };
  const { modules } = candidatesGraph.run({ crypto: webcrypto, browser: runtime, ...globals });
  const service = modules.candidates.create({
    runtime,
    fetchImpl,
    cryptoImpl: webcrypto,
    maxResidentPages,
    maxResidentDictionaryBytes
  });
  return {
    requests,
    service,
    limits: modules.candidates.limits,
    setFetchHook(hook) { fetchHook = hook; },
    readResponse,
    async waitForRequest(suffix) {
      while (!requests.some(({ url }) => url.endsWith(suffix))) await new Promise((resolve) => setImmediate(resolve));
    }
  };

  function readResponse(url) {
    const relativePath = decodeURIComponent(url.replace("bilayer-extension://", ""));
    const bytes = Uint8Array.from(readFileSync(join(extensionRoot, relativePath)));
    return { ok: true, async arrayBuffer() { return bytes.buffer; } };
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
