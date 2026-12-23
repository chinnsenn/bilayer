import { test } from "vitest";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

const plain = value => structuredClone(value);
const details = {
  id: 42, name: "Policy Lupin", original_name: "ポリティカルパン", original_language: "ja",
  first_air_date: "2026-02-03", number_of_episodes: 8, number_of_seasons: 1,
  overview: "Work plot stays outside the glossary.",
  external_ids: { imdb_id: "tt12345678", tvdb_id: 12345, wikidata_id: "Q987" },
  alternative_titles: { results: [{ title: "PoliticaLupin" }] },
  translations: { translations: [
    { iso_639_1: "zh", iso_3166_1: "CN", data: { name: "政界怪盗", overview: "Plot text" } },
    { iso_639_1: "zh", iso_3166_1: "TW", data: { name: "政界怪盜" } },
  ] },
};
const primary = { id: 17, name: "Satomi Ishihara", original_name: "石原さとみ", roles: [
  { credit_id: "primary-kana", character: "Kana" }, { credit_id: "primary-mina", character: "Mina" },
] };
const alternate = { id: 23, name: "Alice Chen", original_name: "Alice Chen", roles: [
  { credit_id: "alternate-kana", character: "Kana" },
] };

async function setup(respond, sourceLanguage = "ja-JP", targetLanguage = "zh-Hant") {
  const { modules: { tmdb } } = await loadModuleGraph({ modules: {
    tmdb: new URL("../../extension/src/background/glossary_tmdb.ts", import.meta.url),
  }, globals: { crypto: webcrypto } });
  const requests = [];
  const client = tmdb.createTmdbClient(async (input, optional) => {
    const url = new URL(input);
    requests.push({ url, optional });
    assert.equal(url.origin, "https://api.themoviedb.org");
    assert.equal(url.searchParams.has("api_key"), false);
    return respond(url, optional);
  }, sourceLanguage, targetLanguage);
  return { client, parse: tmdb.parseTmdbWorkId, requests };
}

test("TMDB searches movies and TV in one request, keeps typed IDs, and omits people and plot", async () => {
  const { client, parse, requests } = await setup(() => ({ results: [
    { ...details, media_type: "tv" }, { ...details, media_type: "tv" },
    { id: 42, title: "Stand-alone work", original_title: "作品", original_language: "ja", media_type: "movie" },
    { id: 42, name: "Real person", media_type: "person" },
    { ...details, id: 123, adult: true, media_type: "tv" },
  ] }));
  const candidates = plain(await client.search(" 政界怪盗 & Co "));
  assert.deepEqual(candidates.map(({ id, kind }) => ({ id, kind })), [
    { id: "tv:42", kind: "series" }, { id: "movie:42", kind: "standalone" },
  ]);
  assert.deepEqual(candidates[0].links, { tmdb: "tv:42", wikidata: "Q987", imdb: "tt12345678", tvdb: "12345" });
  assert.equal(candidates[0].description, undefined);
  assert.equal(candidates[0].year, "2026");
  assert.deepEqual(plain(parse("movie:42")), { type: "movie", id: "42" });
  for (const bad of ["42", "person:42", "tv:042", "tv:42/season/1", "tv:42?key=bad", "tmdb:tv:42"]) assert.equal(parse(bad), undefined);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.pathname, "/3/search/multi");
  assert.equal(requests[0].url.searchParams.get("query"), "政界怪盗 & Co");
  assert.equal(requests[0].url.searchParams.get("language"), "ja-JP");
});

test("TMDB find only accepts verified external ID families and keeps their typed matches", async () => {
  const { client, requests } = await setup(() => ({ movie_results: [{ id: 42, title: "Movie" }],
    tv_results: [{ id: 42, name: "TV" }], person_results: [{ id: 42, name: "Person" }],
  }));
  assert.deepEqual(plain(await client.lookup({ tmdb: "tv:123", netflix: "123", imdb: "tt1?private=secret", wikidata: "bad", tvdb: "../123" })), []);
  assert.equal(requests.length, 0);
  const ids = [
    [{ imdb: "tt12345678" }, "tt12345678", "imdb_id", ["movie:42", "tv:42"]],
    [{ wikidata: "Q987" }, "Q987", "wikidata_id", ["movie:42", "tv:42"]],
    [{ tvdb: "12345" }, "12345", "tvdb_id", ["tv:42"]],
  ];
  for (const [links, id, parameter, matched] of ids) {
    const result = plain(await client.lookup(links));
    assert.deepEqual(result.map(candidate => candidate.id), matched);
    assert.equal(requests.at(-1).url.pathname, `/3/find/${id}`);
    assert.equal(requests.at(-1).url.searchParams.get("external_source"), parameter);
    for (const candidate of result) assert.equal(candidate.links[Object.keys(links)[0]], id);
  }
});

test("TV credits join two languages through stable credits and retain independent cast and actor identities", async () => {
  const loadCast = (url, optional) => {
    if (url.pathname === "/3/tv/42") return { ...details, aggregate_credits: { id: 42, cast: [primary, alternate] } };
    if (url.pathname === "/3/person/17") {
      assert.equal(optional, true);
      return { id: 17, imdb_id: "nm12345", external_ids: { wikidata_id: "Q12345" },
        also_known_as: ["石原里美", "Ishihara Satomi", "Satomi Ishihara"], biography: "Do not retain this." };
    }
    if (url.pathname === "/3/person/23") return undefined;
    assert.equal(url.pathname, "/3/tv/42/aggregate_credits");
    const japanese = url.searchParams.get("language") === "ja-JP";
    const name = japanese ? "石原さとみ" : "石原里美";
    const kana = japanese ? "カナ" : "佳奈";
    return { cast: [{ ...primary, name, roles: [
      { credit_id: "primary-mina", character: japanese ? "ミナ" : "米娜" }, { credit_id: "primary-kana", character: kana },
    ] }] };
  };
  const { client, requests } = await setup(loadCast);
  assert.equal((await client.describe("tv:42")).episodeCount, 8);
  const result = plain(await client.load("tv:42"));
  const japaneseCharacter = result.entries.find(entry => entry.names["ja-JP"]?.label === "カナ");
  const person = result.entries.find(entry => entry.entityId === "tmdb:p:17");
  assert.equal(japaneseCharacter.kind, "character");
  assert.equal(japaneseCharacter.names["zh-Hant"].label, "佳奈");
  assert.equal(japaneseCharacter.externalRefs, undefined);
  assert.deepEqual(japaneseCharacter.actors, [
    { entityId: "tmdb:p:17", kind: "cast", source: "tmdb" }, { entityId: "tmdb:p:23", kind: "cast", source: "tmdb" },
  ]);
  assert.deepEqual(japaneseCharacter.bridgeNames, [{ text: "Kana", source: "tmdb" }]);
  assert.deepEqual(person.externalRefs, { tmdb: "17", imdb: "nm12345", wikidata: "Q12345" });
  assert.deepEqual(person.names["ja-JP"], { label: "石原さとみ", source: "tmdb" });
  assert.equal(person.names["zh-Hant"].label, "石原里美");
  assert.deepEqual(person.bridgeNames, [{ text: "Satomi Ishihara", source: "tmdb" }, { text: "Ishihara Satomi", source: "tmdb" }]);
  assert.deepEqual(result.titles, { "ja-JP": "ポリティカルパン", "zh-Hant": "政界怪盜" });
  assert.deepEqual(result.links, { tmdb: "tv:42", wikidata: "Q987", imdb: "tt12345678", tvdb: "12345" });
  assert.equal(JSON.stringify(result).includes("Plot"), false);
  assert.equal(JSON.stringify(result).includes("biography"), false);
  assert.deepEqual(requests.map(({ url }) => [url.pathname, url.searchParams.get("language")]), [
    ["/3/tv/42", "en-US"], ["/3/tv/42/aggregate_credits", "ja-JP"],
    ["/3/tv/42/aggregate_credits", "zh-TW"], ["/3/person/17", "ja-JP"], ["/3/person/23", "ja-JP"],
  ]);

  const rotated = await setup((url, optional) => {
    if (url.pathname.includes("/person/")) return;
    const response = loadCast(url, optional);
    if (!response) return;
    const recast = cast => cast.filter(row => row.id === 17).map(row => ({ ...row, id: 437,
      roles: row.roles.map(role => ({ ...role, credit_id: `new-${role.credit_id}` })),
    }));
    if (response.aggregate_credits) return { ...response, aggregate_credits: { cast: recast(response.aggregate_credits.cast) } };
    return { ...response, cast: recast(response.cast) };
  }, "zh-Hant", "ja-JP");
  const refreshed = await rotated.client.load("tv:42");
  const sameCharacter = refreshed.entries.find(entry => entry.names["ja-JP"]?.label === "カナ");
  assert.equal(sameCharacter.entityId, japaneseCharacter.entityId);
  assert.deepEqual(plain(sameCharacter.actors), [{ entityId: "tmdb:p:437", kind: "cast", source: "tmdb" }]);
});

test("TMDB keeps fallback Latin as bridge evidence and does not assign ambiguous Han text to requested languages", async () => {
  const cast = [{ id: 7, name: "Sora Aki", original_name: "山田太郎", character: "山田", credit_id: "film-role" }];
  const { client, requests } = await setup((url, optional) => {
    if (optional) return;
    if (url.pathname === "/3/movie/42") return { id: 42, title: "Work", original_language: "en", credits: { cast } };
    assert.equal(url.pathname, "/3/movie/42/credits");
    return { id: 42, cast };
  });
  const result = plain(await client.load("movie:42"));
  assert.deepEqual(result.entries.map(entry => entry.names), [{}, {}]);
  assert.deepEqual(result.entries[0].bridgeNames, [{ text: "Sora Aki", source: "tmdb" }]);
  assert.deepEqual(result.entries[1].actors, [{ entityId: "tmdb:p:7", source: "tmdb", kind: "cast" }]);
  assert.match(result.entries[1].entityId, /^tmdb:movie:42:/);
  assert.deepEqual(requests.map(({ url }) => url.pathname), ["/3/movie/42", "/3/movie/42/credits", "/3/movie/42/credits", "/3/person/7"]);
});

test("TMDB rejects a mismatched payload and will not treat malformed cast as a cached empty result", async () => {
  const mismatch = await setup(() => ({ ...details, id: 43 }));
  await assert.rejects(mismatch.client.load("tv:42"), /glossary_response/);
  const cast = await setup(() => ({ ...details, aggregate_credits: { id: 42, cast: null } }));
  await assert.rejects(cast.client.load("tv:42"), /glossary_response/);
  await assert.rejects(cast.client.load("movie:42/credits"), /glossary_invalid/);
  assert.equal(cast.requests.length, 1);
});

const API = "https://api.themoviedb.org/3";
const TMDB_ORIGIN = "https://api.themoviedb.org/*";
const TMDB_SEARCH = `${API}/search/multi?query=example`;
const TVMAZE_SEARCH = "https://api.tvmaze.com/search/shows?q=example";
const FAKE_V3_KEY = "0".repeat(32);
const FAKE_V4_TOKEN = "example.header.signature";

async function setupTransport(respond) {
  const { modules: { transport } } = await loadModuleGraph({ modules: {
    transport: new URL("../../extension/src/background/glossary_transport.ts", import.meta.url),
  } });
  const state = { enabled: true, active: true, grant: true, key: FAKE_V3_KEY, now: 5000 };
  const listeners = new Set();
  const requests = [];
  const request = transport.createGlossaryTransport({
    runtime: { runtime: {}, permissions: { contains({ origins }, callback) {
      callback(!origins.includes(TMDB_ORIGIN) || state.grant);
    } } },
    settings: {
      read: async () => ({ aiGlossaryEnabled: state.enabled, aiGlossarySources: state.active ? ["tmdb", "tvmaze"] : ["tvmaze"] }),
      readTmdbRequestCredential: async () => state.key ? { key: state.key } : undefined,
      onTmdbApiKeyChanged(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    fetch: (input, init) => {
      const url = new URL(input);
      requests.push({ url, init });
      return respond(url, init);
    },
    now: () => state.now,
    minIntervalMs: 0,
  });
  function replaceKey(key) {
    state.key = key;
    for (const listener of listeners) listener();
  }
  return { request, requests, state, replaceKey };
}

test("TMDB v3 and v4 auth are applied only on guarded HTTPS requests and redirects stay disabled", async () => {
  const h = await setupTransport(() => Response.json({ results: [] }));
  await h.request("tmdb", TMDB_SEARCH);
  h.replaceKey(FAKE_V4_TOKEN);
  await h.request("tmdb", TMDB_SEARCH);
  await h.request("tvmaze", TVMAZE_SEARCH);
  assert.equal(h.requests[0].url.searchParams.get("api_key"), FAKE_V3_KEY);
  assert.equal(new Headers(h.requests[0].init.headers).has("Authorization"), false);
  assert.equal(h.requests[1].url.searchParams.has("api_key"), false);
  assert.equal(new Headers(h.requests[1].init.headers).get("Authorization"), `Bearer ${FAKE_V4_TOKEN}`);
  for (const { init } of h.requests.slice(0, 2)) {
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.credentials, "omit");
  }
  assert.equal(new Headers(h.requests[2].init.headers).has("Authorization"), false);
  assert.equal(h.requests[2].url.searchParams.has("api_key"), false);
  await assert.rejects(h.request("tmdb", "https://api.themoviedb.org.example.invalid/3/search/multi"), /glossary_invalid/);
  assert.equal(h.requests.length, 3);
});

test("TMDB source selection, activated key, and live host permission each gate dispatch", async () => {
  const h = await setupTransport(() => Response.json({ results: [] }));
  h.state.active = false;
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /glossary_disabled/);
  h.state.active = true;
  h.replaceKey("");
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /glossary_disabled/);
  h.replaceKey(FAKE_V3_KEY);
  h.state.grant = false;
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /glossary_permission/);
  assert.equal(h.requests.length, 0);
});

test("TMDB maps invalid credentials and rate limits without affecting another source", async () => {
  const statuses = [401, 403, 429];
  const h = await setupTransport(url => {
    const status = url.origin === "https://api.themoviedb.org" ? statuses.shift() : undefined;
    return status ? new Response(null, { status, headers: { "Retry-After": "8" } }) : Response.json({ results: [] });
  });
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /^Error: glossary_invalid_key$/);
  h.replaceKey(FAKE_V4_TOKEN);
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /^Error: glossary_invalid_key$/);
  h.replaceKey(FAKE_V3_KEY);
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /glossary_backoff/);
  await h.request("tvmaze", TVMAZE_SEARCH);
  h.state.now += 7900;
  await assert.rejects(h.request("tmdb", TMDB_SEARCH), /glossary_backoff/);
  assert.equal(h.requests.length, 4);
  h.state.now += 100;
  await h.request("tmdb", TMDB_SEARCH);
  assert.equal(h.requests.length, 5);
});

test("TMDB key changes abort in-flight and queued work before a new credential can be reused", async () => {
  let signalStarted;
  const started = new Promise(resolve => { signalStarted = resolve; });
  let resolveOld;
  const oldResponse = new Promise(resolve => { resolveOld = resolve; });
  const h = await setupTransport((url, init) => {
    if (url.searchParams.has("api_key")) {
      signalStarted(init.signal);
      return oldResponse;
    }
    return Response.json({ results: ["new"] });
  });
  const first = h.request("tmdb", TMDB_SEARCH);
  const firstRejected = assert.rejects(first, /^Error: glossary_disabled$/);
  const signal = await started;
  const queued = h.request("tmdb", `${TMDB_SEARCH}-queued`);
  const queuedRejected = assert.rejects(queued, /^Error: glossary_disabled$/);
  h.replaceKey(FAKE_V4_TOKEN);
  resolveOld(Response.json({ results: ["old"] }));
  await Promise.all([firstRejected, queuedRejected]);
  assert.equal(signal.aborted, true);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(plain(await h.request("tmdb", TMDB_SEARCH)), { results: ["new"] });
});

async function setupCredentialChecks() {
  const database = createIndexedDBHarness();
  const dbWrites = [];
  const indexedDB = { open(...args) {
    const request = database.indexedDB.open(...args);
    let onSuccess;
    Object.defineProperty(request, "onsuccess", { get: () => () => {
      const db = request.result, transaction = db.transaction.bind(db);
      db.transaction = (...input) => {
        const tx = transaction(...input), objectStore = tx.objectStore.bind(tx);
        tx.objectStore = name => {
          const store = objectStore(name), put = store.put.bind(store);
          store.put = row => { dbWrites.push(plain(row)); return put(row); };
          return store;
        };
        return tx;
      };
      onSuccess?.();
    }, set: callback => { onSuccess = callback; } });
    return request;
  } };
  const { modules } = await loadModuleGraph({ modules: {
    transport: new URL("../../extension/src/background/glossary_transport.ts", import.meta.url),
    credential: new URL("../../extension/src/background/tmdb_credential_settings.ts", import.meta.url),
  }, globals: { indexedDB, crypto: webcrypto } });
  const disk = { aiGlossaryEnabled: true, aiGlossarySources: [] };
  const state = { granted: false, drawerGranted: false, now: 5000, response: () => Response.json({ success: true }) };
  const requests = [];
  const requestOptions = [];
  const writes = [];
  const runtime = { runtime: {}, permissions: {
    contains(_filter, callback) {
      if (callback) callback(state.granted);
      else return Promise.resolve(state.granted);
    },
    async remove() { state.granted = false; return true; },
  }, storage: { local: {
    get: async defaults => ({ ...defaults, ...disk }),
    set: async patch => Object.assign(disk, patch),
  } } };
  const sender = { id: "fixture", frameId: 0, url: "extension://fixture/settings.html" };
  function create() {
    const settings = modules.credential.createTmdbCredentialSettings(runtime);
    const transport = modules.transport.createGlossaryTransport({ runtime, settings: {
      ...settings,
      read: runtime.storage.local.get,
      saveTmdbCheck(revision, check, refresh) {
        writes.push(plain(check));
        return settings.saveTmdbCheck(revision, check, refresh);
      },
    }, minIntervalMs: 0, now: () => state.now, fetch(input, init) {
      requests.push(new URL(input));
      requestOptions.push(init);
      return state.response();
    } });
    const handle = modules.credential.createTmdbCredentialHandler({ settings, retryTmdb: transport.retryTmdb,
      isSettingsSender: candidate => candidate.id === "fixture" && candidate.url?.split("?")[0] === sender.url,
      authorizeDrawer: async candidate => ({ ok: state.drawerGranted && candidate.frameId === 2 }),
    });
    return { transport, settings, send: async (action, extra = {}, from = sender) => plain(await handle({ action, ...extra }, from)) };
  }
  return { ...create(), create, disk, state, requests, requestOptions, writes, dbWrites,
    snapshot: () => database.snapshot("bilayer-credentials").credentials };
}

test("TMDB status is passive and persists only outcome changes plus explicit check timestamps", async () => {
  const h = await setupCredentialChecks();
  assert.deepEqual(await h.send("retry", {}, { id: "web-page" }), { ok: false, errorCode: "configuration" });
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "missing_key" });
  assert.deepEqual(await h.send("save", { key: FAKE_V3_KEY }), { ok: true, configured: true, enabled: false, authorized: false });
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "permission" });
  h.state.granted = true;
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "disabled" });
  assert.equal((await h.send("enable")).lastCheck, undefined);
  assert.equal((await h.send("status")).lastCheck, undefined);
  assert.equal(h.requests.length, 0);

  await h.transport("tmdb", TMDB_SEARCH);
  h.state.now++;
  await h.transport("tmdb", TMDB_SEARCH);
  assert.deepEqual(h.writes, [{ outcome: "valid", at: 5000 }]);
  assert.deepEqual((await h.create().send("status")).lastCheck, { outcome: "valid", at: 5000 });
  const valid = await h.send("retry", { title: "private title", key: "ignored", url: "https://elsewhere.invalid" });
  assert.deepEqual(valid, { ok: true, configured: true, enabled: true, authorized: true, lastCheck: { outcome: "valid", at: 5001 } });
  assert.equal(h.requests.at(-1).pathname, "/3/authentication");
  assert.deepEqual([...h.requests.at(-1).searchParams.keys()], ["api_key"]);
  assert.equal(JSON.stringify(valid).includes(FAKE_V3_KEY), false);

  h.state.response = () => new Response(null, { status: 401 });
  h.state.now++;
  assert.deepEqual((await h.send("retry")).lastCheck, { outcome: "invalid_key", at: 5002 });
  h.state.response = () => new Response(null, { status: 503 });
  h.state.now++;
  assert.deepEqual((await h.send("retry")).lastCheck, { outcome: "network", at: 5003 });
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "rate_limit" });
  h.state.now += 2000;
  h.state.response = () => new Response(null, { status: 429, headers: { "Retry-After": "8" } });
  assert.deepEqual((await h.send("retry")).lastCheck, { outcome: "rate_limit", at: 7003 });
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "rate_limit" });
  assert.equal(h.requests.length, 6);
  assert.equal(h.writes.length, 5);
});

test("TMDB replacement clears saved validity and retires an in-flight retry", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key: FAKE_V3_KEY });
  h.state.granted = true;
  await h.send("enable");
  await h.send("retry");
  const old = await h.settings.readTmdbRequestCredential();
  let started, finish;
  const sent = new Promise(resolve => { started = resolve; });
  h.state.response = () => new Promise(resolve => { finish = resolve; started(); });
  const retry = h.send("retry");
  await sent;
  assert.deepEqual(await h.send("save", { key: FAKE_V4_TOKEN }), { ok: true, configured: true, enabled: false, authorized: false });
  assert.equal((await h.create().send("status")).lastCheck, undefined);
  assert.notEqual(h.snapshot()[0].revision, old.revision);
  finish(Response.json({ success: true }));
  assert.deepEqual(await retry, { ok: false, errorCode: "disabled" });
  h.state.granted = true;
  await h.send("enable");
  await h.settings.saveTmdbCheck(old.revision, { outcome: "valid", at: 9000 }, true);
  assert.deepEqual(await h.send("status"), { ok: true, configured: true, enabled: true, authorized: true });
});

for (const [outcome, status] of [["valid", 200], ["invalid_key", 401], ["network", 503], ["rate_limit", 429]]) {
  test(`TMDB ${outcome} status survives database reopen and repeated automatic checks do not rewrite it`, async () => {
    const h = await setupCredentialChecks();
    await h.send("save", { key: FAKE_V3_KEY }); h.state.granted = true; await h.send("enable");
    h.state.response = () => status === 200 ? Response.json({ success: true }) : new Response(null, { status });
    const check = h.transport("tmdb", TMDB_SEARCH);
    if (status === 200) await check;
    else await assert.rejects(check, /glossary_(invalid_key|network|backoff)/);
    const expected = { ok: true, configured: true, enabled: true, authorized: true, lastCheck: { outcome, at: 5000 } };
    assert.deepEqual(await h.create().send("status"), expected);
    const puts = h.dbWrites.length, checks = h.writes.length;
    h.state.now += 10000;
    const repeated = h.transport("tmdb", `${TMDB_SEARCH}&page=2`);
    if (status === 200) await repeated;
    else await assert.rejects(repeated, /glossary_(invalid_key|network|backoff)/);
    assert.equal(h.dbWrites.length, puts);
    assert.equal(h.writes.length, checks);
    assert.deepEqual(await h.create().send("status"), expected);
    const record = await h.settings.readTmdbRequestCredential();
    await h.settings.saveTmdbCheck(record.revision, { outcome, at: h.state.now + 1 }, false);
    assert.equal(h.dbWrites.length, puts, "identical non-retry outcomes coalesce even when already queued");
    h.state.now += 10000;
    assert.deepEqual((await h.send("retry")).lastCheck, { outcome, at: h.state.now });
    assert.equal(h.dbWrites.length, puts + 1, "explicit retry records its own check timestamp");
    h.state.granted = false;
    assert.equal((await h.create().send("status")).authorized, false);
    assert.equal(h.requests.length, 3, "passive status never makes a network request");
  });
}

for (const key of [FAKE_V3_KEY, FAKE_V4_TOKEN]) test("TMDB retry uses one guarded authentication GET without changing activation", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key }); h.state.granted = true; await h.send("enable");
  const sources = plain(h.disk.aiGlossarySources), revision = (await h.settings.readTmdbRequestCredential()).revision;
  const result = await h.send("retry", { key: "ignored", url: "https://ignored.invalid/", body: "ignored" });
  assert.deepEqual(result, { ok: true, configured: true, enabled: true, authorized: true, lastCheck: { outcome: "valid", at: 5000 } });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].pathname, "/3/authentication");
  const init = h.requestOptions[0];
  assert.equal(init.method ?? "GET", "GET"); assert.equal(init.body, undefined);
  assert.equal(h.requests[0].searchParams.get("api_key"), key === FAKE_V3_KEY ? key : null);
  assert.equal(new Headers(init.headers).get("Authorization"), key === FAKE_V4_TOKEN ? `Bearer ${key}` : null);
  assert.deepEqual(plain(h.disk.aiGlossarySources), sources);
  assert.equal((await h.settings.readTmdbRequestCredential()).revision, revision);
  assert.equal(h.snapshot()[0].enabled, true);
  assert.equal(JSON.stringify(result).includes(key), false);
});

test("TMDB retry rejects content and unapproved drawer senders before any credential check dispatch", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key: FAKE_V3_KEY }); h.state.granted = true; await h.send("enable");
  for (const sender of [{ id: "fixture", frameId: 0, tab: { id: 1 }, url: "https://www.netflix.com/watch/42" },
    { id: "foreign", frameId: 0 }, { id: "fixture", frameId: 2, url: "extension://fixture/settings.html?drawer=1" },
    { id: "fixture", tab: { id: 1 }, url: "extension://fixture/settings.html" }]) {
    assert.deepEqual(await h.send("retry", {}, sender), { ok: false, errorCode: "configuration" });
  }
  assert.equal(h.requests.length, 0);
  assert.equal((await h.send("status")).lastCheck, undefined);
});

test("TMDB retry accepts an explicitly authorized settings drawer but not an unapproved settings frame", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key: FAKE_V3_KEY }); h.state.granted = true; await h.send("enable");
  const drawer = { id: "fixture", frameId: 2, tab: { id: 1 }, url: "extension://fixture/settings.html?drawer=1" };
  assert.deepEqual(await h.send("retry", {}, drawer), { ok: false, errorCode: "configuration" });
  h.state.drawerGranted = true;
  assert.equal((await h.send("retry", {}, drawer)).lastCheck.outcome, "valid");
  assert.deepEqual(await h.send("retry", {}, { ...drawer, frameId: 3 }), { ok: false, errorCode: "configuration" });
  assert.equal(h.requests.length, 1);
});

test("TMDB retry respects live master and source gates without changing credential activation or check history", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key: FAKE_V3_KEY }); h.state.granted = true; await h.send("enable"); await h.send("retry");
  const saved = plain(await h.send("status")), puts = h.dbWrites.length;
  h.disk.aiGlossaryEnabled = false;
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "disabled" });
  h.disk.aiGlossaryEnabled = true; h.disk.aiGlossarySources = [];
  assert.deepEqual(await h.send("retry"), { ok: false, errorCode: "disabled" });
  assert.deepEqual(await h.send("status"), saved);
  assert.equal(h.requests.length, 1); assert.equal(h.dbWrites.length, puts);
});

test("TMDB removal clears check history and old credential revisions cannot write into a resaved key", async () => {
  const h = await setupCredentialChecks();
  await h.send("save", { key: FAKE_V3_KEY }); h.state.granted = true; await h.send("enable"); await h.send("retry");
  const old = await h.settings.readTmdbRequestCredential();
  let start, finish;
  const started = new Promise(resolve => { start = resolve; });
  h.state.response = () => new Promise(resolve => { finish = resolve; start(); });
  const retry = h.send("retry"); await started;
  assert.deepEqual(await h.send("remove"), { ok: true, configured: false, enabled: false, authorized: false });
  finish(new Response(null, { status: 401 }));
  assert.deepEqual(await retry, { ok: false, errorCode: "disabled" });
  assert.deepEqual(await h.create().send("status"), { ok: true, configured: false, enabled: false, authorized: false });
  await h.send("save", { key: FAKE_V3_KEY });
  assert.equal((await h.send("status")).lastCheck, undefined);
  h.state.granted = true; await h.send("enable");
  assert.notEqual((await h.settings.readTmdbRequestCredential()).revision, old.revision);
  await h.settings.saveTmdbCheck(old.revision, { outcome: "invalid_key", at: 9000 }, true);
  assert.equal((await h.create().send("status")).lastCheck, undefined);
});

async function setupService(tmdbFailure) {
  const { modules } = await loadModuleGraph({ modules: {
    service: new URL("../../extension/src/background/glossary_service.ts", import.meta.url),
    messages: new URL("../../extension/src/background/glossary_messages.ts", import.meta.url),
    rank: new URL("../../extension/src/background/glossary_rank.ts", import.meta.url),
  }, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, Error, crypto: webcrypto } });
  const requests = [];
  const state = { key: FAKE_V3_KEY };
  const runtime = { runtime: { id: "test-extension" } };
  const show = { id: 543, name: "Policy Lupin", premiered: "2026-02-03", language: "Japanese", externals: { imdb: "tt12345678" } };
  const service = modules.service.createGlossaryService({ runtime, settings: {
    read: async defaults => ({ ...defaults, aiGlossaryEnabled: true, aiGlossarySources: ["tvmaze", "tmdb"] }),
    readTmdbApiKey: async () => state.key,
  }, transport: async (source, input, body, signal) => {
    const url = new URL(input);
    requests.push({ source, url });
    assert.ok(signal);
    assert.equal(body, undefined);
    assert.equal(url.href.includes("Private subtitle"), false);
    if (source === "tvmaze") {
      if (url.pathname === "/search/shows") return [{ show }];
      if (url.pathname === "/shows/543/cast") return [];
      return show;
    }
    if (tmdbFailure) throw new Error(tmdbFailure);
    if (url.pathname === "/3/search/multi") return { results: [
      { media_type: "tv", id: 42, name: "Policy Lupin", original_language: "ja", first_air_date: "2026-02-03" },
    ] };
    if (url.pathname === "/3/tv/42") return { ...details, external_ids: { imdb_id: "tt12345678" }, aggregate_credits: { cast: [primary] } };
    if (url.pathname === "/3/tv/42/aggregate_credits") return { cast: [{ ...primary,
      roles: [{ credit_id: "primary-kana", character: "カナ" }],
    }] };
    return { id: 17, also_known_as: [] };
  } });
  const handler = modules.messages.createGlossaryMessages({ runtime, service, isOwnUiSender: () => true,
    isContentSender: () => false, verifyPlaybackMediaId: async () => "" });
  return { requests, service, state, rank: modules.rank, send(action, changes = {}) {
    return handler.handle({ type: "glossary", action, mediaId: "netflix:42", sourceLanguage: "ja", targetLanguage: "en",
      title: "Policy Lupin", year: 2026, episodeCount: 8, seasonCount: 1, netflixId: "2468", netflixKind: "series",
      sourceText: "Private subtitle", ...changes }, { id: runtime.runtime.id });
  } };
}

test("TMDB uses shared IMDb evidence to bind a Netflix series within the lookup request budget", async () => {
  const h = await setupService();
  const resolved = plain(await h.send("resolve"));
  assert.equal(resolved.ok, true);
  assert.equal(resolved.view.workId, "tmdb:tv:42");
  assert.deepEqual(resolved.view.links, { tmdb: "tv:42", tvmaze: "543", imdb: "tt12345678" });
  const character = resolved.view.entries.find(entry => entry.kind === "character" && entry.names.ja);
  assert.equal(character?.names.ja.label, "カナ");
  assert.equal(character.names.en.label, "Kana");
  assert.ok(h.requests.length <= 12);
  assert.ok(h.requests.some(({ url }) => url.pathname === "/3/tv/42/aggregate_credits"));
  assert.ok(h.requests.every(({ url }) => !url.pathname.includes("2468")));
  const management = plain(await h.send("readWork", { workId: "tmdb:tv:42" }));
  assert.equal(management.view.workId, "tmdb:tv:42");
  const invalid = plain(await h.send("select", { provider: "tmdb", sourceId: "42" }));
  assert.equal(invalid.ok, false);
});

test("TMDB credential failure leaves TVmaze candidates usable and an inactive key leaves TMDB unqueried", async () => {
  const h = await setupService("glossary_invalid_key");
  const failed = plain(await h.send("search", { query: "Policy Lupin" }));
  assert.equal(failed.ok, true);
  assert.deepEqual(failed.failures, { tmdb: "invalid_key" });
  assert.equal(failed.candidates[0].id, "543");
  h.requests.length = 0;
  h.state.key = "";
  const inactive = plain(await h.send("search", { query: "Policy Lupin" }));
  assert.deepEqual(inactive.queried, ["tvmaze"]);
  assert.ok(h.requests.every(({ source }) => source === "tvmaze"));
});

test("typed TMDB rankings cannot fold a movie into a series via a conflicting external identifier", async () => {
  const h = await setupService();
  const candidates = [
    { source: "tmdb", id: "movie:42", title: "Policy Lupin", links: { imdb: "tt12345678" } },
    { source: "tmdb", id: "tv:42", title: "Policy Lupin", links: { imdb: "tt12345678" } },
    { source: "tvmaze", id: "543", title: "Policy Lupin", links: { tmdb: "tv:42", imdb: "tt12345678" } },
  ];
  const result = h.rank.rankCandidates({ action: "search" }, ["Policy Lupin"], candidates);
  assert.deepEqual(plain(result.candidates.map(candidate => candidate.id)).sort(), ["movie:42", "tv:42"]);
});
