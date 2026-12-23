import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import { create as createCandidates } from "../../extension/src/background/japanese_candidates.ts";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createWorker } from "./helpers/translationWorkerHarness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const bridgeGraph = await prepareModuleGraph({ modules: {
  bridge: new URL("../../extension/src/page/netflix-page-bridge.ts", import.meta.url),
} });

function bridgeFixture(fetcher, globals = {}) {
  const listeners = new Map();
  const messages = [];
  const window = {
    location: new URL("https://www.netflix.com/watch/42"),
    fetch: fetcher,
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type) { listeners.delete(type); },
    postMessage(message) { messages.push(structuredClone(message)); },
  };
  const { modules } = bridgeGraph.run({ window, location: window.location,
    performance: { getEntriesByType: () => [] }, setInterval: () => 1, ...globals });
  modules.bridge.installNetflixPageBridge();
  return { window, messages, listeners };
}

const eventCycle = () => new Promise((resolve) => setImmediate(resolve));

test("D115 0c1eec3 bdddb3f Netflix fetch gates manifest bytes and leaves the host response intact", async () => {
  const cap = 2 * 1024 * 1024;
  const jsonWithPadding = (padding) => JSON.stringify({ result: { movieId: "42", timedtexttracks: [{
    trackId: "en;1", bcp47: "en", downloadables: { webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/en.vtt" } } },
  }], padding } });
  const room = cap - Buffer.byteLength(jsonWithPadding(""));
  for (const ch of ["x", "日", "😀"]) for (const delta of [-1, 0, 1]) {
    const remaining = room + delta;
    const width = Buffer.byteLength(ch);
    const body = jsonWithPadding(ch.repeat(Math.floor(remaining / width)) + "x".repeat(remaining % width));
    let clones = 0;
    const hostResponse = {
      ok: true, status: 200, url: "https://www.netflix.com/timedtext?trackid=1",
      headers: { get: (key) => key === "content-type" ? "application/json" : null },
      clone() { clones++; return new Response(body); },
      text: async () => body,
    };
    const { window, messages } = bridgeFixture(async () => hostResponse);
    assert.equal(await window.fetch(hostResponse.url), hostResponse);
    await eventCycle();
    assert.equal(clones, 1);
    assert.deepEqual(messages.flatMap(({ payload }) => payload?.timedtexttracks?.map((track) => track.trackId) ?? []),
      delta <= 0 ? ["en;1"] : [], `${ch}/${delta}`);
    assert.equal(await hostResponse.text(), body);
  }
});

test("D115 0c1eec3 bdddb3f manifest scans stop at the object budget without altering host serialization", () => {
  const json = { parse: JSON.parse, stringify: JSON.stringify };
  bridgeFixture(async () => assert.fail("manifest discovery does not fetch"), { JSON: json });
  for (const [nodeCount, hints] of [[0, true], [9997, true], [9998, false], [10001, false]]) {
    let accesses = 0;
    const input = { children: Array.from({ length: nodeCount }, () => ({ get probe() { accesses++; return 1; } })),
      url: "https://www.netflix.com/api/licensedManifest", profiles: ["host-profile"], showAllSubDubTracks: false };
    const serialized = JSON.parse(json.stringify(input));
    assert.equal(serialized.children.length, nodeCount);
    assert.equal(serialized.showAllSubDubTracks, hints);
    assert.equal(serialized.profiles.includes("webvtt-lssdh"), hints);
    assert.equal(serialized.profiles.filter((profile) => profile === "host-profile").length, 1);
    assert.ok(accesses >= nodeCount && accesses <= nodeCount + 10000);
    const repeat = JSON.parse(json.stringify(input));
    assert.deepEqual(repeat.profiles, serialized.profiles);
  }
});

test("D115 0c1eec3 bdddb3f worker SSE accepts only an in-budget response and stops after a crossing chunk", async () => {
  const cap = 2 * 1024 * 1024;
  const accepted = `data: ${JSON.stringify({ choices: [{ delta: { content: "0\t你好😀\n" } }] })}\n\ndata: [DONE]\n\n`;
  for (const delta of [0, 1]) {
    let requests = 0;
    let pulls = 0;
    let cancels = 0;
    const head = Buffer.from(":" + "日".repeat(Math.floor((cap - Buffer.byteLength(accepted) - 3) / 3)));
    const tail = Buffer.from("x".repeat(cap + delta - head.length - Buffer.byteLength(accepted) - 2) + "\n\n" + accepted);
    assert.equal(head.length + tail.length, cap + delta);
    const worker = createWorker(async () => {
      requests++;
      const body = new ReadableStream({ pull(controller) {
        if (pulls === 0) controller.enqueue(head);
        else if (pulls === 1) controller.enqueue(tail);
        else if (pulls > 2) assert.fail("provider must not consume a later chunk");
        pulls++;
      }, cancel() { cancels++; } }, { highWaterMark: 0 });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    });
    const port = worker.connectBlock();
    port.open({ blockId: `large-sse-${delta}` });
    await waitForCondition(() => port.disconnected, "SSE terminal event");
    assert.equal(requests, 1);
    assert.equal(cancels, 1);
    const terminal = port.messages.at(-1);
    assert.equal(terminal.type, delta ? "block.failed" : "block.completed");
    if (delta) assert.equal(terminal.reason, "response_oversize");
    assert.deepEqual(port.accepted().map(({ text }) => text), delta ? [] : ["你好😀"]);
  }
});

test("D115 0c1eec3 bdddb3f over-cap split UTF-8 responses persist only a valid raw prefix without a cache write", async () => {
  const cap = 2097152;
  for (const [character, trailingBytes] of [["日", 1], ["😀", 2], ["😀", 3]]) {
    const width = Buffer.byteLength(character);
    const count = Math.floor((cap - trailingBytes - 1) / width);
    const prefix = ":" + "x".repeat(cap - trailingBytes - count * width - 1) + character.repeat(count);
    const cut = Buffer.from(character);
    const chunks = [Buffer.from(prefix), cut.subarray(0, 1), Buffer.concat([cut.subarray(1), Buffer.from("UNREAD")])];
    let reads = 0, cancels = 0, requests = 0;
    const worker = createWorker(async () => {
      requests++;
      return new Response(new ReadableStream({ pull(controller) {
        assert.ok(reads < chunks.length, "the provider was read beyond the crossing chunk");
        controller.enqueue(chunks[reads++]);
      }, cancel() { cancels++; } }, { highWaterMark: 0 }), {
        headers: { "Content-Type": "text/event-stream" },
      });
    });
    assert.equal((await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true })).enabled, true);
    const cacheBefore = worker.idbSnapshot();
    const port = worker.connectBlock();
    port.open({ blockId: `raw-utf8-${trailingBytes}` });
    await waitForCondition(() => worker.broadcasts.some(({ change }) => change.kind === "finish"), "raw diagnostic must commit");
    const history = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
    assert.equal(history.records.length, 1);
    const [{ id, generation }] = history.records;
    const detail = await worker.asSettings({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id, generation });
    assert.equal(detail.ok, true);
    const block = detail.record.response.block;
    const [response] = block.responses;
    assert.equal(response.oversize, true);
    assert.equal(block.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(block)) <= cap);
    const emptyBody = { ...block, responses: [{ ...response, body: "" }] };
    const bodyAllowance = cap - Buffer.byteLength(JSON.stringify(emptyBody));
    const completeCharacters = Math.floor((bodyAllowance - (prefix.length - count * character.length)) / width);
    const expected = prefix.slice(0, prefix.length - (count - completeCharacters) * character.length);
    assert.ok(completeCharacters > 0 && completeCharacters < count);
    assert.equal(response.body, expected);
    assert.ok(response.body.isWellFormed());
    assert.deepEqual([requests, reads, cancels], [1, chunks.length, 1]);
    assert.equal(port.messages.at(-1).reason, "response_oversize");
    assert.deepEqual(port.accepted(), []);
    const cacheAfter = worker.idbSnapshot();
    for (const table of ["cacheSources", "cacheBatches", "cues"]) {
      assert.deepEqual(cacheAfter[table], cacheBefore[table] ?? []);
    }
  }
});

test("D116 957b043 dictionary page corruption is rejected independently of position and can recover", async () => {
  const root = new URL("../../extension/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("src/background/japanese_lexicon/manifest.json", root), "utf8"));
  for (const text of ["今日", "生物"]) {
    const id = (text.codePointAt(0) >>> manifest.shardCodePointBits).toString(16).padStart(2, "0");
    const file = manifest.pages[id].file;
    for (const mutation of ["truncate", "header", "tail"]) {
      let corrupt = true;
      let reads = 0;
      const service = createCandidates({ runtime: { runtime: { getURL: (path) => new URL(path, root).href } },
        cryptoImpl: globalThis.crypto,
        fetchImpl: async (url) => {
          let bytes = Uint8Array.from(readFileSync(new URL(url)));
          if (url.endsWith(`/${file}`)) {
            reads++;
            if (corrupt) {
              if (mutation === "truncate") bytes = bytes.subarray(0, -1);
              else bytes[mutation === "header" ? 0 : bytes.length - 1] ^= 1;
            }
          }
          return new Response(new Uint8Array(bytes));
        },
      });
      const cues = [{ id: "cue", bodyVersion: "base", text }];
      const failed = await service.getCandidateBatch(cues);
      assert.equal(failed.ok, false, `${text}/${mutation}`);
      assert.equal(failed.reason, "dictionary_unavailable");
      assert.equal(reads, 1);
      corrupt = false;
      const recovered = await service.getCandidateBatch(cues);
      assert.equal(recovered.ok, true);
      const row = recovered.rows[0];
      const fullWord = row.spans.find((span) => span.start === 0 && span.end === text.length);
      assert.equal(fullWord?.surface, text);
      assert.ok(fullWord.candidates.length > 0);
      assert.equal(reads, 2);
    }
  }
});

const dictionaryRoot = new URL("../../extension/", import.meta.url);
const dictionaryManifest = new URL("src/background/japanese_lexicon/manifest.json", dictionaryRoot);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("D116 957b043 POS identity fails before shard IO and accepted snapshots survive reload and eviction", async () => {
  const manifest = JSON.parse(readFileSync(dictionaryManifest, "utf8"));
  const calls = [];
  let tamper = true;
  const service = createCandidates({ runtime: { runtime: { getURL: (path) => new URL(path, dictionaryRoot).href } },
    maxResidentPages: 1,
    fetchImpl: async (url) => {
      const path = new URL(url);
      calls.push(path.pathname.split("/").at(-1));
      if (path.href === dictionaryManifest.href && tamper) {
        return Response.json({ ...manifest, posTable: manifest.posTable.toReversed() });
      }
      return new Response(readFileSync(path));
    },
  });
  const cue = (text) => [{ id: text, bodyVersion: 1, text }];
  assert.equal((await service.getCandidateBatch(cue("今日"))).reason, "dictionary_unavailable");
  assert.deepEqual(calls, ["manifest.json"]);
  tamper = false;
  const first = await service.getCandidateBatch(cue("今日"));
  assert.equal(first.ok, true);
  const encode = (rows) => JSON.stringify(rows);
  const previous = encode(first.rows);
  for (const text of ["今日", "生物", "明日", "今日"]) {
    const batch = await service.getCandidateBatch(cue(text));
    assert.equal(batch.ok, true);
    assert.ok(batch.rows[0].spans.some((span) => span.surface === text));
    assert.equal(encode(first.rows), previous);
    assert.ok(service.getStats().residentPages <= 1);
    if (text === "今日") assert.equal(encode(batch.rows), previous);
  }
});

test("D116 957b043 checks decompressed size even when compressed bytes and their fingerprint are valid", async () => {
  const original = JSON.parse(readFileSync(dictionaryManifest, "utf8"));
  const pageId = ("今".codePointAt(0) >>> original.shardCodePointBits).toString(16).padStart(2, "0");
  const source = original.pages[pageId];
  for (const extra of [1, 8192]) {
    const raw = Buffer.from(`{"valid":0}${" ".repeat(512 * 1024 + extra - 11)}`);
    const compressed = gzipSync(raw);
    assert.equal(raw.byteLength, 512 * 1024 + extra);
    const manifest = structuredClone(original);
    manifest.pages[pageId] = { ...source, bytes: compressed.byteLength, rawBytes: 11, sha256: sha(compressed) };
    const data = Object.entries(manifest.pages).sort(([a], [b]) => parseInt(a, 16) - parseInt(b, 16))
      .flatMap(([, entry]) => [Buffer.from(`${entry.file}\0`), Buffer.from(entry.sha256, "hex")]);
    manifest.datasetSha256 = sha(Buffer.concat(data));
    manifest.dictionaryFingerprint = sha([
      `schema=${manifest.schemaVersion}`, `dictionary=${manifest.dictionaryVersion}`, `semantics=${manifest.semanticsVersion}`,
      `source=${manifest.sourceCsvSha256}`, `shard=${manifest.shardCodePointBits}`, `pos=${manifest.posTable.join(",")}`,
      `dataset=${manifest.datasetSha256}`,
    ].join("\n"));
    const requests = [];
    const service = createCandidates({ runtime: { runtime: { getURL: (path) => new URL(path, dictionaryRoot).href } },
      fetchImpl: async (url) => {
        requests.push(new URL(url).pathname.split("/").at(-1));
        return url === dictionaryManifest.href ? Response.json(manifest) : new Response(compressed);
      },
    });
    const result = await service.getCandidateBatch([{ id: "cue", bodyVersion: 1, text: "今" }]);
    assert.equal(result.reason, "dictionary_unavailable");
    assert.deepEqual(requests, ["manifest.json", source.file]);
    assert.equal(service.getStats().manifestLoaded, true);
    assert.equal(service.getStats().residentPages, 0);
  }
});

test("D115 D118 0c1eec3 bdddb3f XHR discovery preserves host events, bounded parsing and disposal", () => {
  const trace = [];
  const manifest = { result: { movieId: "42", timedtexttracks: [{ trackId: "en;xhr", bcp47: "en" }] } };
  const body = JSON.stringify(manifest);
  class HostXHR extends EventTarget {
    open(method, url) { trace.push(["open", method, url]); }
    send() { trace.push(["send"]); }
    get responseText() { trace.push(["read"]); return this.body; }
  }
  const observableJson = { parse(text, ...args) { trace.push(["parse"]); return JSON.parse(text, ...args); }, stringify: JSON.stringify };
  const { window, messages, listeners } = bridgeFixture(async () => assert.fail("XHR hooks must not fetch"),
    { XMLHttpRequest: HostXHR, JSON: observableJson });
  function request(url, status, responseType, text) {
    const xhr = new HostXHR();
    Object.assign(xhr, { status, responseType, body: text });
    xhr.addEventListener("load", () => trace.push(["host"]));
    xhr.open("GET", url);
    xhr.send();
    xhr.dispatchEvent(new Event("load"));
    return trace.splice(0).map(([step]) => step);
  }
  for (const status of [199, 304, 500]) {
    assert.deepEqual(request("/timedtext", status, "text", body), ["open", "send", "host"]);
  }
  assert.deepEqual(request("/timedtext", 200, "arraybuffer", body), ["open", "send", "host"]);
  for (const text of ['{"unrelated":true}', `${body}${"日".repeat(700000)}`]) {
    assert.deepEqual(request("/account/ping", 200, "text", text), ["open", "send", "host", "read"]);
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(request("/account/ping", 200, "text", body), ["open", "send", "host", "read", "parse"]);
  assert.deepEqual(messages.flatMap(({ payload }) => payload.timedtexttracks.map(({ trackId }) => trackId)), ["en;xhr"]);
  listeners.get("message")({ source: window, origin: window.location.origin,
    data: { source: "bilayer-bridge", type: "dispose-netflix-bridge" } });
  assert.deepEqual(request("/timedtext", 200, "text", body), ["open", "send", "host"]);
  assert.equal(messages.length, 1);
});

test("D118 bdddb3f Netflix host fetch is transparent and hydration diagnostics deduplicate by stage", async () => {
  let clones = 0;
  const response = new Response('{"ok":true}');
  const clone = response.clone.bind(response);
  response.clone = () => { clones++; return clone(); };
  const { window, messages, listeners } = bridgeFixture(async () => response);
  const dispatch = (type) => listeners.get(type)?.({ source: window, origin: window.location.origin,
    data: { source: "bilayer-bridge", type: "query-player-tracks" } });
  for (const host of ["assets.example.invalid", "www.netflix.com"]) {
    assert.equal(await window.fetch(`https://${host}/account/ping`), response);
    await eventCycle();
    dispatch("pageshow");
  }
  assert.equal(clones, 0);
  assert.equal(messages.length, 0);
  assert.deepEqual(await response.json(), { ok: true });
  Object.defineProperty(window, "netflix", {
    configurable: true, value: { get appContext() { throw new Error("opaque host value"); } },
  });
  for (const type of ["popstate", "pageshow", "message", "message", "popstate"]) dispatch(type);
  const diagnostics = messages.filter(({ type }) => type === "netflix-bridge-diagnostic");
  assert.deepEqual(diagnostics.map(({ stage, reason, path }) => [stage, reason, path]), [
    ["lifecycle", "player_api_threw", "/watch/42"], ["request", "player_api_threw", "/watch/42"],
  ]);
  assert.equal(JSON.stringify(messages).includes("opaque host value"), false);
  const tracks = [{ trackId: "en;1", bcp47: "en" }, { trackId: "ja;2", bcp47: "ja" }];
  const player = { getMovieId: () => "42", getTimedTextTrackList: () => tracks, getTimedTextTrack: () => tracks[1] };
  const videoPlayer = { getAllPlayerSessionIds: () => ["old", "current"],
    getVideoPlayerBySessionId: (session) => session === "current" ? player : null };
  Object.defineProperty(window, "netflix", { value: { appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer }) } } } } });
  for (const signal of ["pageshow", "message", "popstate"]) dispatch(signal);
  const snapshots = messages.filter(({ payload }) => payload?.playerApi).map(({ payload }) => payload);
  assert.equal(snapshots.length, 3);
  for (const snapshot of snapshots) {
    assert.deepEqual(snapshot.tracks.map(({ trackId }) => trackId), ["en;1", "ja;2"]);
    assert.equal(snapshot.activeTrack.trackId, "ja;2");
  }
  assert.equal(messages.filter(({ type }) => type === "netflix-bridge-diagnostic").length, diagnostics.length);
});
