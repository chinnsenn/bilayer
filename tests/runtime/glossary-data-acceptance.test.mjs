import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const plain = value => structuredClone(value);
const day = 24 * 60 * 60 * 1000;
const message = (action, changes = {}) => ({ type: "glossary", action, mediaId: "netflix:42",
  sourceLanguage: "es", targetLanguage: "ko", ...changes });
const uri = id => ({ type: "uri", value: `http://www.wikidata.org/entity/${id}` });
const literal = value => ({ type: "literal", value });
function label(language, value) { return { language, value }; }
const defaultNames = {
  Q45: { es: "La casa de papel", ko: "종이의 집", fr: "La Casa de Papel", "zh-cn": "纸钞屋", "zh-hans": "纸钞屋", "zh-tw": "紙房子", "zh-hant": "紙房子" },
  Q17: { es: "Álvaro", ko: "알바로", fr: "Alvaro", "zh-cn": "阿尔瓦罗", "zh-hans": "阿尔瓦罗", "zh-tw": "阿爾瓦羅", "zh-hant": "阿爾瓦羅" },
  Q42: { es: "Nairobi", ko: "나이로비", fr: "Nairobi", "zh-cn": "内罗毕", "zh-hans": "内罗毕", "zh-tw": "奈洛比", "zh-hant": "奈洛比" },
};
async function setup({ enabled = true, permission = true, names = defaultNames, metadata = {}, failLanguages = [], timeout = false, idb = createIndexedDBHarness() } = {}) {
  const state = { enabled, permission, names: plain(names), metadata: plain(metadata), failLanguages: new Set(failLanguages), now: 1700000000000, timeout, beforeFetch: null };
  const requests = [], permissionRequests = [];
  const runtime = { runtime: { lastError: null },
    permissions: { contains(query, callback) { permissionRequests.push(plain(query)); callback(state.permission); } } };
  const settings = { read: async defaults => ({ ...defaults, aiGlossaryEnabled: state.enabled, aiGlossarySources: state.sources ?? ["wikidata"] }) };
  const fetcher = async (input, options) => {
    const url = new URL(input);
    requests.push({ url, options });
    await state.beforeFetch?.(url);
    if (url.hostname === 'api.tvmaze.com') {
      if (url.pathname.endsWith('/cast')) return Response.json([{ person: { id: 12, name: 'Satomi Ishihara' } }]);
      return Response.json({ id: 94798, name: 'Politica Lupin', language: 'Japanese' });
    }
    if (state.timeout) return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    if (url.hostname === "query.wikidata.org") {
      const query = url.searchParams.get("query");
      if (query.includes("P1874")) return Response.json({ results: { bindings: state.netflixBindings ?? [{ work: uri("Q45") }] } });
      return Response.json({ results: { bindings: [{ entity: uri("Q17"), kind: literal("person") },
        { entity: uri("Q42"), kind: literal("character"), ...state.credit }] } });
    }
    assert.equal(url.hostname, "www.wikidata.org");
    if (url.searchParams.get("action") === "query") return Response.json({ query: { search: state.noMatch ? [] : [{ title: "Q45" }] } });
    assert.equal(url.searchParams.get("action"), "wbgetentities");
    if (state.maxlag) return Response.json({ error: { code: "maxlag" } }, { headers: { "Retry-After": "5" } });
    const languages = url.searchParams.get("languages").split("|");
    if (languages.some(language => state.failLanguages.has(language))) return new Response("refused", { status: 403 });
    const entities = {};
    for (const id of url.searchParams.get("ids").split("|")) {
      entities[id] = { id, labels: {}, aliases: {} };
      if (url.searchParams.get("props").includes("descriptions")) entities[id].descriptions = Object.fromEntries(languages.flatMap(language =>
        state.metadata[id]?.descriptions?.[language] ? [[language, label(language, state.metadata[id].descriptions[language])]] : []));
      if (url.searchParams.get("props").includes("claims")) entities[id].claims = state.metadata[id]?.claims ?? {};
      for (const language of languages) {
        const value = state.names[id]?.[language];
        if (value !== undefined) entities[id].labels[language] = label(language, value);
        if (id === "Q17" && language === "es") entities[id].aliases.es = [label("es", "Profesor")];
      }
    }
    return Response.json({ entities });
  };
  const { modules } = await loadModuleGraph({ modules: {
    service: new URL("../../extension/src/background/glossary_service.ts", import.meta.url),
    lookup: new URL("../../extension/src/background/glossary_lookup.ts", import.meta.url),
    client: new URL("../../extension/src/background/glossary_wikidata.ts", import.meta.url),
    boundary: new URL("../../extension/src/background/glossary_messages.ts", import.meta.url),
    store: new URL("../../extension/src/background/glossary_store.ts", import.meta.url),
  }, globals: { indexedDB: idb.indexedDB, IDBKeyRange, fetch: fetcher,
    setTimeout: (...args) => setTimeout(...args), clearTimeout: handle => clearTimeout(handle) } });
  const make = () => {
    const wikidata = modules.client.createGlossaryWikidata({ runtime, settings, fetch: fetcher, now: () => state.now, timeoutMs: 20, minIntervalMs: 0 });
    return modules.service.createGlossaryService({ runtime, settings, wikidata, now: () => state.now });
  };
  const service = make();
  return { service, make, state, requests, permissionRequests, modules, runtime, settings,
    async send(action, changes = {}) { return plain(await service.handle(message(action, changes))); },
    async read(changes = {}) { const query = message("read", changes); return plain(await service.read(query.mediaId, query.sourceLanguage, query.targetLanguage)); } };
}
function term(view, id) { return view.entries.find(entry => entry.entityId === id); }

// These requests operate on the real Wikidata client, service and IndexedDB stores.
test("persistent sightings retain first appearance while recording the newest accepted hit", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45" });
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 200);
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 400);
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 100);
  const entry = term(await h.read(), "Q17");
  assert.equal(entry.firstSeenAt, 100);
  assert.equal(entry.seenAt, 400);
  const restarted = h.make();
  const saved = term(await restarted.read("netflix:42", "es", "ko"), "Q17");
  assert.equal(saved.firstSeenAt, 100);
  assert.equal(saved.seenAt, 400);
});

test("Netflix resolves the series P1874, shares it across episodes, and keeps English bridge names outside the language pair", async () => {
  const h = await setup();
  const first = await h.send("resolve", { netflixId: "80192098" });
  assert.equal(first.ok, true);
  assert.equal(first.view.workId, "wikidata:Q45");
  assert.equal(first.view.title, "종이의 집");
  assert.deepEqual(first.view.entries.map(({ entityId, kind }) => ({ entityId, kind })),
    [{ entityId: "Q17", kind: "person" }, { entityId: "Q42", kind: "character" }]);
  assert.equal(term(first.view, "Q17").names.es.label, "Álvaro");
  assert.equal(term(first.view, "Q17").names.ko.label, "알바로");
  const queries = h.requests.filter(({ url }) => url.hostname === "query.wikidata.org").map(({ url }) => url.searchParams.get("query"));
  assert.match(queries[0], /wdt:P1874 "80192098"/);
  assert.equal(queries[0].includes('"42"'), false);
  assert.match(queries[1], /P161/);
  assert.match(queries[1], /P725/);
  assert.match(queries[1], /P674/);
  const before = h.requests.length;
  const second = await h.send("resolve", { mediaId: "netflix:43", netflixId: "80192098" });
  assert.equal(second.view.workId, first.view.workId);
  assert.deepEqual(second.view.entries, first.view.entries);
  assert.equal(h.requests.length, before, "fresh series data must not be downloaded per episode");
  for (const { url, options } of h.requests) {
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(Object.keys(options.headers).some(key => /authorization|cookie|api.key/i.test(key)), false);
    assert.match(options.headers["Api-User-Agent"], /Bilayer/);
    assert.equal(options.body, undefined);
    if (url.searchParams.get("action") === "wbgetentities") {
      assert.deepEqual(url.searchParams.get("languages").split("|").sort(), ["en", "es", "ko"]);
      assert.equal(url.searchParams.get("props"), "labels|aliases");
      assert.equal(url.searchParams.has("languagefallback"), false);
    }
    assert.equal(url.href.includes("netflix%3A42"), false);
  }
});

test("Wikidata retains ja→zh bridge names and the work-scoped actor credit", async () => {
  const h = await setup({ names: { Q45: { ja: "作品", "zh-hans": "剧名" }, Q17: { ja: "出演者", en: "Taro Sato" },
    Q42: { "zh-hans": "太郎", en: "Taro" } } });
  h.state.credit = { actor: uri("Q17"), credit: literal("cast") };
  const { view } = await h.send("select", { qid: "Q45", sourceLanguage: "ja", targetLanguage: "zh-Hans" });
  assert.deepEqual(term(view, "Q42").bridgeNames, [{ text: "Taro", source: "wikidata" }]);
  assert.deepEqual(term(view, "Q42").actors, [{ entityId: "Q17", source: "wikidata", kind: "cast" }]);
  assert.deepEqual(Object.keys(term(view, "Q42").names), ["zh-Hans"]);
  assert.deepEqual(term(view, "Q17").bridgeNames, [{ text: "Taro Sato", source: "wikidata" }]);
  assert.match(h.requests.find(({ url }) => url.hostname === "query.wikidata.org").url.searchParams.get("query"), /ps:P161 \?actor ; pq:P453 \?entity/);
});

test("unique Netflix identity survives maxlag and reuses an existing linked work", async () => {
  const h = await setup();
  h.state.sources = ["tvmaze"];
  const title = "政界怪盜";
  const selected = await h.send("select", { mediaId: "netflix:40", provider: "tvmaze", sourceId: "94798",
    sourceLanguage: "ja", targetLanguage: "zh-TW", title: "TVmaze title" });
  assert.equal(selected.view.workId, "tvmaze:94798");
  h.state.sources = ["wikidata"];
  h.state.netflixBindings = [
    { work: uri("Q141131776"), tvmaze: literal("94798") },
    { work: uri("Q141131776"), anilist: literal("12345"), imdb: literal("invalid") },
  ];
  h.state.maxlag = true;
  const netflixId = "83197046";
  const first = await h.send("resolve", { mediaId: "netflix:83197067", netflixId, title });
  assert.equal(first.ok, false);
  assert.equal(first.errorCode, "network");
  assert.equal(first.failures.wikidata, "network");
  assert.equal(first.view.workId, selected.view.workId);
  assert.equal(first.view.manual, false);
  assert.equal(first.view.title, title);
  assert.deepEqual(first.view.links, { tvmaze: "94798", wikidata: "Q141131776", anilist: "12345" });
  assert.equal((await h.read({ mediaId: "netflix:83197067" })).workId, selected.view.workId);

  h.state.now += 5001;
  h.state.maxlag = false;
  const recovered = await h.send("resolve", { mediaId: "netflix:83197068", netflixId });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.view.workId, selected.view.workId);
  assert.equal(recovered.view.title, title);
  assert.equal(term(recovered.view, "Q17").names.ko.label, "알바로");
  const cached = await h.send("resolve", { mediaId: "netflix:83197069", netflixId, sourceLanguage: "fr", targetLanguage: "ja" });
  assert.equal(cached.view.title, title);
  assert.equal(h.requests.filter(({ url }) => url.searchParams.get("query")?.includes("P1874")).length, 1);
  const labels = h.requests.filter(({ url }) => url.searchParams.get("action") === "wbgetentities");
  assert.deepEqual(labels.map(({ url }) => url.searchParams.get("maxlag")), ["5", "5", "5"]);
});

test("only explicit editor search and select omit maxlag, including requested labels", async () => {
  const h = await setup();
  const automatic = await h.send("resolve", { mediaId: "youtube:ordinary-video", title: "La casa de papel" });
  assert.deepEqual(automatic.candidates, [{ qid: "Q45", source: "wikidata", id: "Q45", links: { wikidata: "Q45" }, titles: ["종이의 집"], title: "종이의 집" }]);
  assert.deepEqual(h.requests.map(({ url }) => url.searchParams.get("action")), ["query", "wbgetentities"]);
  assert.equal(h.requests.every(({ url }) => url.searchParams.get("maxlag") === "5"), true);

  let start = h.requests.length;
  const searched = await h.send("search", { query: "La casa de papel" });
  assert.deepEqual(searched.candidates, automatic.candidates);
  const interactiveSearch = h.requests.slice(start);
  assert.deepEqual(interactiveSearch.map(({ url }) => url.searchParams.get("action")), ["query", "wbgetentities"]);
  assert.equal(interactiveSearch.every(({ url }) => !url.searchParams.has("maxlag")), true);

  start = h.requests.length;
  const selected = await h.send("select", { qid: "Q45" });
  assert.equal(term(selected.view, "Q17").names.ko.label, "알바로");
  const selectedLabels = h.requests.slice(start).filter(({ url }) => url.hostname === "www.wikidata.org");
  assert.deepEqual(selectedLabels.map(({ url }) => url.searchParams.get("action")), ["wbgetentities"]);
  assert.equal(selectedLabels.every(({ url }) => !url.searchParams.has("maxlag")), true);

  start = h.requests.length;
  h.state.now += 31 * day;
  const refreshed = await h.send("resolve");
  assert.equal(term(refreshed.view, "Q17").names.ko.label, "알바로");
  const refreshedLabels = h.requests.slice(start).filter(({ url }) => url.hostname === "www.wikidata.org");
  assert.deepEqual(refreshedLabels.map(({ url }) => url.searchParams.get("action")), ["wbgetentities"]);
  assert.equal(refreshedLabels.every(({ url }) => url.searchParams.get("maxlag") === "5"), true);

  start = h.requests.length;
  const netflix = await h.send("resolve", { mediaId: "netflix:44", netflixId: "80192098" });
  assert.equal(netflix.view.workId, "wikidata:Q45");
  assert.equal(h.requests.length, start + 1);
  assert.match(h.requests[start].url.searchParams.get("query"), /P1874/);

  for (const mode of ["disabled", "refused"]) {
    const denied = await setup({ enabled: mode !== "disabled", permission: mode !== "refused" });
    assert.deepEqual((await denied.send("search", { query: "La casa de papel" })).candidates, []);
    await denied.send("select", { qid: "Q45" });
    assert.equal(denied.requests.length, 0);
  }
});

test("a manual series selection on a later episode replaces stale episode bindings and preserves shared edits", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45", netflixId: "80192098" });
  await h.send("resolve", { mediaId: "netflix:43", netflixId: "80192098" });
  await h.send("select", { mediaId: "netflix:43", qid: "Q46", netflixId: "80192098", title: "Manual series" });
  await h.send("upsert", { mediaId: "netflix:43", entityId: "Q17", target: "공유 사용자 이름" });
  const earlier = await h.read();
  assert.equal(earlier.workId, "wikidata:Q46");
  assert.equal(term(earlier, "Q17").names.ko.label, "공유 사용자 이름");
  const reopened = await h.send("resolve", { netflixId: "80192098" });
  assert.equal(reopened.view.workId, "wikidata:Q46");
  assert.equal(term(reopened.view, "Q17").names.ko.label, "공유 사용자 이름");
});

test("Chinese region fallbacks stay in the requested scripts and preserve original BCP-47 name keys", async () => {
  const h = await setup();
  const result = await h.send("select", { qid: "Q45", sourceLanguage: "zh-CN", targetLanguage: "zh-TW" });
  assert.equal(term(result.view, "Q17").names["zh-CN"].label, "阿尔瓦罗");
  assert.equal(term(result.view, "Q17").names["zh-TW"].label, "阿爾瓦羅");
  assert.deepEqual(Object.keys(term(result.view, "Q17").names).sort(), ["zh-CN", "zh-TW"]);
  const labelRequests = h.requests.filter(({ url }) => url.searchParams.get("action") === "wbgetentities");
  assert.equal(labelRequests.length, 1);
  assert.deepEqual(labelRequests[0].url.searchParams.get("languages").split("|").sort(), ["en", "zh-cn", "zh-hans", "zh-hant", "zh-tw"]);
});

for (const mediaId of ["youtube:ordinary-video", "bilibili:BV1TEST00001:99887766"]) {
  test(`${mediaId}: title results are candidates only and never adopt a work without user selection`, async () => {
    const h = await setup();
    const result = await h.send("resolve", { mediaId, title: "La casa de papel" });
    assert.deepEqual(result.candidates, [{ qid: "Q45", source: "wikidata", id: "Q45", links: { wikidata: "Q45" }, titles: ["종이의 집"], title: "종이의 집" }]);
    assert.equal(result.view.workId, "");
    assert.deepEqual(await h.read({ mediaId }), { workId: "", title: "", entries: [] });
    assert.equal(h.requests.some(({ url }) => url.hostname === "query.wikidata.org"), false);
    const search = h.requests[0].url;
    assert.equal(search.searchParams.get("srsearch"), 'inlabel:"La casa de papel@es,ko"');
    assert.equal(search.searchParams.get("srprop"), "");
    assert.equal(search.searchParams.get("srinfo"), "");
  });
}

test('one lookup budget bounds AniList pagination and discards incomplete names', async () => {
  const h = await setup();
  const pages = [];
  const lookup = h.modules.lookup.createLookup(message('select'), ['anilist'], {}, async (_, url, body) => {
    pages.push(JSON.parse(body).variables.page);
    return { data: { Media: { id: 12, title: { native: '作品' }, characters: { pageInfo: { hasNextPage: true }, edges: [] } } } };
  }, Date.now);
  try {
    assert.equal(await lookup.load('anilist', '12'), undefined);
    assert.deepEqual(pages, Array.from({ length: 12 }, (_, i) => i + 1));
    assert.equal(lookup.status().failures.anilist, 'network');
  } finally { lookup.close(); }
});

test('standalone skips TVmaze and keeps AniList results even when Wikidata fails', async () => {
  const h = await setup();
  const query = message('resolve', { netflixKind: 'standalone', sourceLanguage: 'ja', title: 'アニメ' });
  const lookup = h.modules.lookup.createLookup(query, ['wikidata', 'tvmaze', 'anilist'], {
    search: async () => { throw new Error('glossary_backoff'); },
  }, async source => {
    assert.equal(source, 'anilist');
    return { data: { Page: { media: [{ id: 12, title: { native: 'アニメ' }, format: 'MOVIE' }] } } };
  }, Date.now);
  try {
    const result = await lookup.identify();
    assert.equal(result.candidates[0].id, '12');
    assert.equal(result.automatic, undefined);
    assert.deepEqual(plain(lookup.status().queried), ['wikidata', 'anilist']);
    assert.equal(lookup.status().errorCode, undefined);
  } finally { lookup.close(); }
});
test('TVmaze-only selection reports missing Japanese names, retains the binding and never sends unrelated data', async () => {
  const h = await setup();
  h.state.sources = ['tvmaze'];
  const pair = { sourceLanguage: 'ja', targetLanguage: 'zh-Hans' };
  const result = await h.send('select', { ...pair, provider: 'tvmaze', sourceId: '94798', title: 'Politica Lupin' });
  assert.equal(result.view.workId, 'tvmaze:94798');
  assert.equal(result.view.missingSourceNames, true);
  assert.deepEqual(h.requests.map(({ url }) => url.href), ['https://api.tvmaze.com/shows/94798', 'https://api.tvmaze.com/shows/94798/cast']);
  h.state.sources = [];
  assert.equal((await h.send('resolve', pair)).view.workId, result.view.workId);
  assert.equal(h.requests.length, 2);
});
test("standalone P1874 lookup binds only the current video", async () => {
  const h = await setup();
  const result = await h.send("resolve", { netflixId: "42", netflixKind: "standalone" });
  assert.equal(result.view.workId, "wikidata:Q45");
  assert.match(h.requests[0].url.searchParams.get("query"), /P1874.*42/);
  assert.deepEqual((await h.send("list")).works[0].bindings, [{ mediaId: "netflix:42" }]);
  assert.equal((await h.read({ mediaId: "netflix:43" })).workId, "");
});

test("an empty automatic search expires after a day and cannot suppress manual or changed searches", async () => {
  const h = await setup();
  h.state.noMatch = true;
  const title = "Casablanca";
  await h.send("resolve", { title });
  assert.equal(h.requests.length, 1);
  h.state.noMatch = false;
  assert.deepEqual((await h.send("resolve", { title })).candidates, []);
  assert.equal(h.requests.length, 1);
  assert.equal((await h.send("search", { query: title })).candidates[0].qid, "Q45");
  assert.equal((await h.send("resolve", { title: "Another" })).candidates[0].qid, "Q45");
  h.state.now += day;
  assert.equal((await h.send("resolve", { title })).candidates[0].qid, "Q45");
});
test("an episode watch id alone never becomes a Netflix external work id", async () => {
  const h = await setup();
  const result = await h.send("resolve", { mediaId: "netflix:80192099" });
  assert.equal(result.ok, true);
  assert.equal(result.view.workId, "");
  assert.equal(h.requests.length, 0);
});

for (const mode of ["disabled", "refused"]) test(`${mode} public data degrades quietly while manual terms and ordinary reads remain usable`, async () => {
  const h = await setup({ enabled: mode !== "disabled", permission: mode !== "refused" });
  const result = await h.send("resolve", { netflixId: "80192098" });
  assert.equal(result.ok, mode === "disabled");
  assert.equal(result.errorCode, mode === "disabled" ? "disabled" : "permission");
  assert.equal(result.view.workId, "");
  assert.equal(h.requests.length, 0);
  const edited = await h.send("upsert", { title: "Mi película", entityId: "user:ana", source: "Ana", target: "아나", aliases: ["Anita"] });
  assert.equal(edited.ok, true);
  assert.equal(term(edited.view, "user:ana").names.ko.label, "아나");
  if (mode === "disabled") {
    assert.deepEqual(await h.read(), { workId: "", title: "", entries: [] });
    assert.equal(h.permissionRequests.length, 0);
    h.state.enabled = true;
  }
  assert.equal(term(await h.read(), "user:ana").names.ko.label, "아나");
  assert.equal(h.requests.length, 0);
});

test("HTTP 200 maxlag honors Retry-After before allowing a successful retry", async () => {
  const h = await setup();
  const requests = [];
  const client = h.modules.client.createGlossaryWikidata({ runtime: h.runtime, settings: h.settings,
    now: () => h.state.now, minIntervalMs: 0,
    fetch: async input => {
      const url = new URL(input);
      requests.push(url);
      if (requests.length === 1) return Response.json({ error: { code: "maxlag", info: "Waiting for replication lag" } },
        { headers: { "Retry-After": "5" } });
      if (url.searchParams.get("action") === "query") return Response.json({ query: { search: [{ title: "Q45" }] } });
      return Response.json({ entities: { Q45: { id: "Q45", labels: {
        es: label("es", "La casa de papel"), ko: label("ko", "종이의 집"),
      }, aliases: {} } } });
    } });

  await assert.rejects(client.search("La casa de papel", "es", "ko"), /glossary_response/);
  assert.equal(requests.length, 1);
  h.state.now += 3000;
  await assert.rejects(client.search("La casa de papel", "es", "ko"), /glossary_backoff/);
  assert.equal(requests.length, 1);
  h.state.now += 2001;
  const candidates = plain(await client.search("La casa de papel", "es", "ko"));
  assert.deepEqual(candidates, [{ qid: "Q45", links: { wikidata: "Q45" }, title: "종이의 집" }]);
  assert.equal(requests.length, 3);
  assert.equal(requests[1].searchParams.get("action"), "query");
  assert.equal(requests[2].searchParams.get("action"), "wbgetentities");
});

test("a timed-out public request is aborted and resolves quietly without binding an incorrect work", async () => {
  const h = await setup({ timeout: true });
  vi.useFakeTimers();
  try {
    const resolving = h.send("resolve", { netflixId: "80192098" });
    await waitForCondition(() => h.requests.length === 1, "Wikidata request was not dispatched");
    await vi.advanceTimersByTimeAsync(20);
    const result = await resolving;
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, "network");
    assert.equal(result.view.workId, "");
    assert.equal(h.requests[0].options.signal.aborted, true);
    assert.equal(h.requests.length, 1);
  } finally { vi.useRealTimers(); }
});

test("failure fetching Korean preserves cached Spanish and retries that language after backoff rather than caching failure", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45", targetLanguage: "fr" });
  h.state.failLanguages.add("ko");
  const failed = await h.send("resolve");
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, "network");
  assert.equal(term(failed.view, "Q17").names.es.label, "Álvaro");
  assert.equal(term(failed.view, "Q17").names.ko, undefined);
  const retainedFrench = await h.read({ targetLanguage: "fr" });
  assert.equal(term(retainedFrench, "Q17").names.fr.label, "Alvaro");
  h.state.failLanguages.clear();
  h.state.now += 2001;
  const recovered = await h.send("resolve");
  assert.equal(term(recovered.view, "Q17").names.ko.label, "알바로");
  assert.equal(term(await h.read({ targetLanguage: "fr" }), "Q17").names.fr.label, "Alvaro");
  for (const { url } of h.requests.filter(({ url }) => url.searchParams.get("action") === "wbgetentities")) {
    const languages = url.searchParams.get("languages").split("|").sort();
    assert.ok(JSON.stringify(languages) === '["en","es","fr"]' || JSON.stringify(languages) === '["en","es","ko"]');
  }
});

test("refresh preserves source edits, target edits, aliases and deletions; restore exposes the newest automatic value", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45" });
  await h.send("upsert", { entityId: "Q17", source: "Mi profesor", target: "내 교수님", aliases: ["Profe"] });
  await h.send("delete", { entityId: "Q42" });
  h.state.names.Q17.es = "Álvaro actualizado";
  h.state.names.Q17.ko = "새 알바로";
  h.state.names.Q42.ko = "새 나이로비";
  h.state.now += 30 * day + 1;
  const refreshed = await h.send("resolve");
  assert.equal(term(refreshed.view, "Q17").names.es.label, "Mi profesor");
  assert.equal(term(refreshed.view, "Q17").names.ko.label, "내 교수님");
  assert.deepEqual(term(refreshed.view, "Q17").names.es.aliases, ["Profe"]);
  assert.equal(term(refreshed.view, "Q17").names.ko.source, "user");
  assert.equal(term(refreshed.view, "Q42").deleted, true);
  assert.equal(term(await h.read(), "Q42"), undefined);
  const restarted = h.make();
  assert.equal(term(plain(await restarted.read("netflix:42", "es", "ko")), "Q17").names.ko.label, "내 교수님");
  const restored = await h.send("restore", { entityId: "Q17" });
  assert.equal(term(restored.view, "Q17").names.es.label, "Álvaro actualizado");
  assert.equal(term(restored.view, "Q17").names.ko.label, "새 알바로");
  assert.equal(term(restored.view, "Q17").names.ko.source, "wikidata");
  await h.send("restore", { entityId: "Q42" });
  assert.equal(term(await h.read(), "Q42").names.ko.label, "새 나이로비");
});

test("concurrent model saves are insert-once, survive restart/refresh, and cannot overwrite user or automatic target labels", async () => {
  const names = plain(defaultNames);
  delete names.Q17.ko;
  const h = await setup({ names });
  const selected = await h.send("select", { qid: "Q45" });
  assert.equal(term(selected.view, "Q17").names.ko, undefined);
  await Promise.all([h.service.saveModel(selected.view.workId, "Q17", "es", "ko", "ko", "알바로"),
    h.service.saveModel(selected.view.workId, "Q17", "es", "ko", "ko", "다른 이름")]);
  assert.equal(term(await h.read(), "Q17").names.ko.label, "알바로");
  assert.equal(term(await h.read(), "Q17").names.ko.source, "llm");
  h.state.names.Q17.ko = "새 자동 이름";
  h.state.now += 30 * day + 1;
  await h.send("resolve");
  assert.equal(term(await h.read(), "Q17").names.ko.label, "알바로");
  assert.equal(term(plain(await h.make().read("netflix:42", "es", "ko")), "Q17").names.ko.label, "알바로");
  await h.send("upsert", { entityId: "Q17", target: "사용자 이름" });
  await h.service.saveModel(selected.view.workId, "Q17", "es", "ko", "ko", "늦은 응답");
  await h.service.saveModel(selected.view.workId, "Q42", "es", "ko", "ko", "자동 이름 덮어쓰기");
  assert.equal(term(await h.read(), "Q17").names.ko.label, "사용자 이름");
  assert.equal(term(await h.read(), "Q42").names.ko.label, "나이로비");
  await h.send("restore", { entityId: "Q17" });
  assert.equal(term(await h.read(), "Q17").names.ko.label, "새 자동 이름", "automatic restore removes the prior model override");
  assert.equal(term(await h.read(), "Q17").names.ko.source, "wikidata");
});

test("restoring a deleted user-created term recovers saved names, aliases and model names without inventing automatic data", async () => {
  const h = await setup();
  const added = await h.send("upsert", { title: "Mi película", entityId: "user:ana", source: "Ana", aliases: ["Anita"] });
  await h.service.saveModel(added.view.workId, "user:ana", "es", "ko", "ko", "아나");
  const deleted = await h.send("delete", { entityId: "user:ana" });
  assert.equal(term(deleted.view, "user:ana").deleted, true);
  assert.equal(term(await h.read(), "user:ana"), undefined);
  const restored = await h.send("restore", { entityId: "user:ana" });
  assert.equal(term(restored.view, "user:ana").names.es.label, "Ana");
  assert.deepEqual(term(restored.view, "user:ana").names.es.aliases, ["Anita"]);
  assert.equal(term(restored.view, "user:ana").names.ko.label, "아나");
  assert.equal(term(restored.view, "user:ana").names.ko.source, "llm");
  assert.equal(term(await h.read(), "user:ana").names.ko.label, "아나");
  assert.equal(h.requests.length, 0);
});

test("v7 upgrade retains existing local overrides and model names while adding independent seen records", async () => {
  const idb = createIndexedDBHarness();
  const db = await new Promise((resolve, reject) => {
    const request = idb.indexedDB.open("bilayer-background", 7);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("glossaryBindings", { keyPath: "mediaId" });
      db.createObjectStore("glossaryWorks", { keyPath: "workId" });
      db.createObjectStore("glossaryAutomatic", { keyPath: ["workId", "language"] });
      db.createObjectStore("glossaryOverrides", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryModels", { keyPath: ["workId", "entityId", "language"] }).createIndex("workLanguage", ["workId", "language"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const workId = "local:old-title";
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["glossaryWorks", "glossaryBindings", "glossaryOverrides", "glossaryModels"], "readwrite");
    tx.oncomplete = resolve; tx.onabort = reject;
    tx.objectStore("glossaryWorks").put({ workId, title: "Old local title" });
    tx.objectStore("glossaryBindings").put({ workId, mediaId: "netflix:42", manual: true });
    tx.objectStore("glossaryOverrides").put({ workId, entityId: "user:ana", kind: "term", custom: true, names: { es: { label: "Ana", reading: "a-na", source: "user" } } });
    tx.objectStore("glossaryModels").put({ workId, entityId: "user:ana", language: "ko", label: "아나" });
  });
  db.close();
  const h = await setup({ idb });
  const initial = await h.read();
  assert.equal(initial.workId, workId);
  assert.equal(initial.title, "Old local title");
  assert.equal(term(initial, "user:ana").names.es.reading, "a-na");
  assert.equal(term(initial, "user:ana").names.ko.label, "아나");
  await h.service.markSeen("netflix:42", workId, "es", "ko", ["user:ana"], 10);
  assert.equal(term(await h.read(), "user:ana").seenAt, 10);
  assert.equal((await h.send("list", { mediaId: "" })).works[0].workId, workId);
  assert.equal(h.requests.length, 0);
});

async function loadStore(idb = createIndexedDBHarness()) {
  const { modules } = await loadModuleGraph({ modules: {
    store: new URL("../../extension/src/background/glossary_store.ts", import.meta.url),
    database: new URL("../../extension/src/background/background_db.ts", import.meta.url),
  }, globals: { indexedDB: idb.indexedDB, IDBKeyRange } });
  return { store: modules.store, database: modules.database };
}

for (const version of [7, 8]) test(`v${version} automatic caches migrate without moving works, entities or private records`, async () => {
  const idb = createIndexedDBHarness(), workId = "wikidata:Q45";
  const db = await new Promise((resolve, reject) => {
    const request = idb.indexedDB.open("bilayer-background", version);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("glossaryWorks", { keyPath: "workId" });
      db.createObjectStore("glossaryBindings", { keyPath: "mediaId" });
      db.createObjectStore("glossaryAutomatic", { keyPath: ["workId", "language"] });
      db.createObjectStore("glossaryOverrides", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryModels", { keyPath: ["workId", "entityId", "language"] }).createIndex("workLanguage", ["workId", "language"]);
      db.createObjectStore("glossarySeen", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
    };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["glossaryWorks", "glossaryBindings", "glossaryAutomatic", "glossaryOverrides", "glossaryModels", "glossarySeen"], "readwrite");
    tx.oncomplete = resolve; tx.onabort = reject;
    tx.objectStore("glossaryWorks").put({ workId, title: "Saved work", qid: "Q45", generation: "saved-generation" });
    tx.objectStore("glossaryBindings").put({ workId, mediaId: "youtube:old", manual: true });
    for (const language of ["es", "ko", "fr"]) tx.objectStore("glossaryAutomatic").put({ workId, language, fetchedAt: 123,
      title: `Title ${language}`, entries: [
        { entityId: "Q17", kind: "person", name: { label: `Automatic ${language}`, aliases: ["Alias"], source: "wikidata" } },
        { entityId: "Q42", kind: "character", ...(language === "es" ? { name: { label: "Character", source: "wikidata" } } : {}) },
        { entityId: "Q99", kind: "character", name: { label: "Deleted", source: "wikidata" } },
      ] });
    tx.objectStore("glossaryOverrides").put({ workId, entityId: "Q17", kind: "person", names: { ko: { label: "User", source: "user" } } });
  tx.objectStore("glossaryOverrides").put({ workId, entityId: "Q99", kind: "character", names: {}, deleted: true });
  tx.objectStore("glossaryOverrides").put({ workId, entityId: "override-only", kind: "term", names: { es: { label: "Solo override", source: "user" } } });
  tx.objectStore("glossaryModels").put({ workId, entityId: "Q42", language: "ko", label: "Model" });
  tx.objectStore("glossaryModels").put({ workId, entityId: "model-only", language: "fr", label: "Solo model" });
    tx.objectStore("glossarySeen").put({ workId, entityId: "Q17", seenAt: 40, firstSeenAt: 20 });
  });
  db.close();
  const { store } = await loadStore(idb);
  const view = await store.view(workId, "es", "ko", true);
  assert.equal(view.workId, workId);
  assert.equal(view.title, "Title ko");
  assert.deepEqual(plain(view.links), { wikidata: "Q45" });
  assert.equal(term(view, "Q17").names.ko.label, "User");
  assert.equal(term(view, "Q17").automaticNames.ko.label, "Automatic ko");
  assert.deepEqual(plain(term(view, "Q17").names.es.aliases), ["Alias"]);
  assert.equal(term(view, "Q17").firstSeenAt, 20);
  assert.equal(term(view, "Q17").seenAt, 40);
  assert.equal(term(view, "Q42").names.ko.label, "Model");
  assert.equal(term(view, "Q99").deleted, true);
  assert.equal((await store.binding("youtube:old")).workId, workId);
  assert.equal((await store.work(workId)).generation, "saved-generation");
  assert.equal((await store.automatic(workId, ["fr"]))[0].entries[0].name.label, "Automatic fr");
  assert.equal((await store.automatic(workId, ["es"], "tvmaze"))[0], undefined);
  await store.refresh([{ workId, language: "es", source: "tvmaze", fetchedAt: 200, title: "TV title",
    entries: [{ entityId: "tvmaze:p:7", kind: "person", externalRefs: { wikidata: "Q17", tvmaze: "7" }, name: { label: "TV actor", source: "tvmaze" } }] }], "saved-generation");
  const merged = await store.view(workId, "es", "ko", true);
  assert.equal(term(merged, "Q17").names.es.label, "Automatic es");
  assert.ok(term(merged, "Q17").names.es.aliases.includes("TV actor"));
  assert.equal(term(merged, "Q17").names.ko.label, "User");
  assert.equal(term(merged, "tvmaze:p:7"), undefined);
  const listedCount = (await store.list())[0].entryCount;
  assert.ok(listedCount >= 2);
  const bridgeView = await store.view(workId, "ja", "zh-Hans", true);
  const bridgeIds = new Set(bridgeView.entries.filter((entry) => entry.bridgeNames?.length).map((entry) => entry.entityId));
  assert.equal(bridgeIds.has("override-only"), false, "legacy names outside this pair are not exposed as user bridges");
  assert.equal(bridgeIds.has("model-only"), false, "legacy model names outside this pair are not exposed as bridges");
  const translationView = await store.view(workId, "ja", "zh-Hans", false);
  assert.equal(translationView.entries.some((entry) => bridgeIds.has(entry.entityId)), false);
});

test("source refreshes keep first-landed entity IDs, model names and sightings after shared-ID enrichment", async () => {
  const { store } = await loadStore(), workId = "tvmaze:94798", entityId = "tvmaze:c:456";
  await store.bind("netflix:movie", { workId, title: "Series", links: { tvmaze: "94798", imdb: "tt123" } }, true);
  const generation = (await store.work(workId)).generation;
  const row = (source, language, fetchedAt, entry) => ({ workId, source, language, fetchedAt, title: "Series", entries: [entry] });
  await store.refresh([row("tvmaze", "en", 1, { entityId, kind: "character", externalRefs: { tvmaze: "456" },
    name: { label: "English character", source: "tvmaze" } })], generation);
  assert.equal((await store.view(workId, "ja", "ko", false)).missingSourceNames, true);
  await store.saveModel(workId, entityId, "ja", "ko", "ko", "Saved model", generation);
  await store.upsert(workId, entityId, "en", "ko", "User original", undefined, ["User alias"]);
  await store.markSeen("netflix:movie", workId, "ja", "ko", [entityId], 50, generation);
  await store.refresh([
    row("wikidata", "ja", 2, { entityId: "Q123", kind: "character", externalRefs: { tvmaze: "456", wikidata: "Q123" }, name: { label: "日本語", source: "wikidata" } }),
    row("wikidata", "ko", 2, { entityId: "Q123", kind: "character", externalRefs: { wikidata: "Q123" }, name: { label: "New automatic", source: "wikidata" } }),
  ], generation);
  let view = await store.view(workId, "ja", "ko", false), entry = term(view, entityId);
  assert.equal(view.entries.length, 1);
  assert.equal(view.missingSourceNames, undefined);
  assert.equal(entry.names.ja.label, "日本語");
  assert.equal(entry.names.ko.label, "Saved model");
  assert.equal(entry.automaticNames.ko.label, "New automatic");
  assert.equal(entry.seenAt, 50);
  assert.deepEqual(plain(entry.externalRefs), { tvmaze: "456", wikidata: "Q123" });
  assert.equal((await store.automatic(workId, ["ko"]))[0].entries[0].entityId, entityId);
  assert.equal(term(await store.view(workId, "en", "ko", false), entityId).names.en.label, "User original");
  await store.refresh([row("tvmaze", "en", 3, { entityId, kind: "character", name: { label: "Updated TV", source: "tvmaze" } })], generation);
  await store.refresh([row("wikidata", "ja", 1, { entityId: "Q123", kind: "character", name: { label: "Stale", source: "wikidata" } })], generation);
  entry = term(await store.view(workId, "ja", "ko", false), entityId);
  assert.equal(entry.names.ja.label, "日本語");
  assert.equal(entry.names.ko.label, "Saved model");
  assert.equal((await store.automatic(workId, ["en"], "tvmaze"))[0].entries[0].externalRefs.wikidata, "Q123");
  await store.remove(workId, entityId, "ja", "ko");
  assert.equal(term(await store.view(workId, "ja", "ko", false), entityId), undefined);
  await store.restore(workId, entityId, "ja", "ko");
  view = await store.view(workId, "ja", "ko", false);
  assert.equal(term(view, entityId).names.ko.label, "New automatic");
  assert.equal(term(view, entityId).seenAt, 50);
});

test("name projection selects provider priority independently of refresh order and retains aliases from all sources", async () => {
  const { store } = await loadStore(), workId = "anilist:10";
  await store.bind("youtube:projection", { workId, title: "Anime" }, true);
  const generation = (await store.work(workId)).generation;
  for (const [source, label] of [["tvmaze", "TV spelling"], ["anilist", "Anime spelling"], ["wikidata", "Canonical spelling"]]) {
    await store.refresh([{ workId, source, language: "en", fetchedAt: 1, title: "Anime", entries: [
      { entityId: `${source}:p:10`, kind: "person", externalRefs: { imdb: "nm10" }, name: { label, aliases: [`${source} alias`], source } },
    ] }], generation);
  }
  const entry = (await store.view(workId, "en", "ko", false)).entries[0];
  assert.equal(entry.entityId, "tvmaze:p:10");
  assert.equal(entry.names.en.label, "Canonical spelling");
  assert.equal(entry.names.en.source, "wikidata");
  assert.deepEqual(plain(entry.names.en.sources), ["wikidata", "anilist", "tvmaze"]);
  assert.deepEqual(new Set(plain(entry.names.en.aliases)), new Set(["wikidata alias", "anilist alias", "tvmaze alias", "Anime spelling", "TV spelling"]));
});

test("actor aliases align unambiguous cross-source names without collapsing same-name actors or characters", async () => {
  const { store } = await loadStore(), workId = "wikidata:Q50";
  await store.bind("youtube:actors", { workId, title: "Actors" }, true);
  const generation = (await store.work(workId)).generation;
  await store.refresh([{ workId, language: "en", fetchedAt: 1, title: "Actors", entries: [
    { entityId: "Q1", kind: "person", name: { label: "Canonical actor", source: "wikidata" } },
    { entityId: "Q2", kind: "person", name: { label: "Alex Lee", source: "wikidata" } },
    { entityId: "Q3", kind: "person", name: { label: "Alex Lee", source: "wikidata" } },
    { entityId: "Q4", kind: "character", name: { label: "Hero", source: "wikidata" } },
  ] }], generation);
  await store.refresh([{ workId, language: "ja", fetchedAt: 1, title: "Actors", entries: [
    { entityId: "Q1", kind: "person", name: { label: "石原さとみ", aliases: ["Satomi Ishihara"], source: "wikidata" } },
  ] }], generation);
  await store.upsert(workId, "Q1", "en", "ko", undefined, "Saved user name");
  await store.refresh([{ workId, source: "tvmaze", language: "en", fetchedAt: 2, title: "Actors", entries: [
    { entityId: "tvmaze:p:1", kind: "person", name: { label: "SATOMI　ISHIHARA", source: "tvmaze" } },
    { entityId: "tvmaze:p:2", kind: "person", name: { label: "Alex Lee", source: "tvmaze" } },
    { entityId: "tvmaze:c:4", kind: "character", name: { label: "Hero", source: "tvmaze" } },
  ] }], generation);
  const view = await store.view(workId, "en", "ko", false);
  assert.equal(term(view, "Q1").names.ko.label, "Saved user name");
  assert.equal(term(view, "Q1").externalRefs.tvmaze, "1");
  assert.equal(term(view, "tvmaze:p:1"), undefined);
  assert.equal(term(view, "tvmaze:p:2").names.en.label, "Alex Lee");
  assert.equal(term(view, "Q2").entityId, "Q2");
  assert.equal(term(view, "Q3").entityId, "Q3");
  assert.equal(term(view, "tvmaze:c:4").names.en.label, "Hero");
  assert.equal(term(view, "Q4").entityId, "Q4");
});

test("same-role evidence aligns a unique credited actor and keeps multi-role credits separate", async () => {
  const { store } = await loadStore(), workId = "wikidata:Q50";
  await store.bind("youtube:roles", { workId, title: "Roles" }, true);
  const generation = (await store.work(workId)).generation;
  const person = (entityId, source, text) => ({ entityId, kind: "person", bridgeNames: [{ text, source }] });
  const role = (entityId, source, text, actor, label) => ({ entityId, kind: "character", bridgeNames: [{ text, source }],
    actors: [{ entityId: actor, source, kind: "cast" }], name: { label, source } });
  const row = (source, entries) => ({ workId, source, language: "ja", fetchedAt: 1, title: "Roles", entries });
  await store.refresh([row("wikidata", [person("Q1", "wikidata", "Taro Sato"), person("Q2", "wikidata", "Hana Ito"),
    role("Q3", "wikidata", "Akira", "Q1", "アキラ"), role("Q4", "wikidata", "Hana", "Q2", "ハナ")]),
  row("tvmaze", [person("tvmaze:p:1", "tvmaze", "Taro Sato"), person("tvmaze:p:2", "tvmaze", "Hana Ito"),
    role("tvmaze:c:3", "tvmaze", "Akira", "tvmaze:p:1", "明"), role("tvmaze:c:4", "tvmaze", "Hana", "tvmaze:p:2", "花"),
    role("tvmaze:c:5", "tvmaze", "Yuki", "tvmaze:p:2", "由紀")])], generation);
  const view = await store.view(workId, "ja", "zh", false);
  assert.deepEqual(plain(term(view, "Q3").names.ja.aliases), ["明"]);
  assert.equal(term(view, "tvmaze:c:3"), undefined);
  assert.equal(term(view, "tvmaze:c:4").names.ja.label, "花");
  assert.equal(term(view, "Q4").names.ja.label, "ハナ");
});

test("inference reservations are atomic, expire, and cannot survive a deleted work generation", async () => {
  const { store, database } = await loadStore(), workId = "wikidata:Q50", mediaId = "youtube:inference";
  const scope = { mediaId, sourceTrackKey: "ja", sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "ko" };
  const current = () => true;
  await store.bind(mediaId, { workId, title: "Names" }, true);
  const generation = (await store.work(workId)).generation;
  const both = await Promise.all([store.reserveInferenceBatch(workId, generation, scope, ["b".repeat(64)], 1, current),
    store.reserveInferenceBatch(workId, generation, scope, ["b".repeat(64)], 1, current)]);
  assert.deepEqual(both.map(list => list.length).sort(), [0, 1]);
  const evidence = { source: "月の社", kind: "org", confidence: "candidate", evidence: "mentions", occurrences: 1 };
  await store.saveInferenceBatch(workId, generation, scope, [{ ...evidence, witnesses: ["b".repeat(64)] }], 2, current);
  assert.equal((await store.listInferenceCandidates(workId, "ja", "ko", 2)).length, 0);
  assert.deepEqual(plain(await store.reserveInferenceBatch(workId, generation, scope, ["b".repeat(64)], 60001, current)), []);
  assert.deepEqual(plain(await store.reserveInferenceBatch(workId, generation, scope, ["c".repeat(64)], 60001, current)), ["c".repeat(64)]);
  await store.saveInferenceBatch(workId, generation, scope, [{ ...evidence, witnesses: ["c".repeat(64)] }], 60002, current);
  const candidates = await store.listInferenceCandidates(workId, "ja", "ko", 60002);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].occurrences, 2);
  assert.equal(candidates[0].witnesses, undefined);
  assert.equal((await store.listInferenceCandidates(workId, "ja", "ko", 31 * day)).length, 0);
  await store.deleteWork(workId);
  await store.bind(mediaId, { workId, title: "New Names" }, true);
  await store.saveInferenceBatch(workId, generation, scope, [{ source: "星の社", kind: "org", confidence: "candidate", evidence: "mentions", occurrences: 2 }], 3, current);
  const db = await database.openBackgroundDb();
  assert.equal(await new Promise(resolve => {
    const count = db.transaction("glossaryPairInference").objectStore("glossaryPairInference").count();
    count.onsuccess = () => resolve(count.result);
  }), 0);
});

const newReviewTerm = source => ({ source, kind: "org", confidence: "candidate", evidence: "mentions", occurrences: 2 });
const reviewPair = { sourceLanguage: "ja", targetLanguage: "ko" };
async function seedReviewBatch(h, workId, sourceTrackKey, proposals, sourceLanguage = "ja") {
  const generation = (await h.modules.store.work(workId)).generation;
  const scope = { mediaId: "netflix:42", sourceTrackKey, sourceVersion: "a".repeat(64), sourceLanguage, targetLanguage: "ko" };
  const now = h.state.now += 60001;
  assert.equal((await h.service.reserveInference(workId, generation, scope, ["b".repeat(64)], now, () => true)).length, 1);
  await h.service.saveInference(workId, generation, scope, proposals, now, () => true);
}

test("library review totals deduplicate across tracks, count across languages and exclude decided, named and expired suggestions", async () => {
  const h = await setup();
  const { view: selected } = await h.send("select", { qid: "Q45", ...reviewPair });
  const workId = selected.workId, draft = newReviewTerm("Midnight Guild");
  await seedReviewBatch(h, workId, "ja-1", [draft, { ...newReviewTerm("Insufficient witness"), occurrences: 1 },
    { source: "ナイロビ", kind: "character", entityId: "Q42", confidence: "verified", evidence: "speaker", occurrences: 1 }]);
  await seedReviewBatch(h, workId, "ja-2", [{ ...draft, source: "Ｍidnight Guild" }]);
  await seedReviewBatch(h, workId, "es-1", [draft], "es");
  const summary = async () => (await h.send("list", { mediaId: "" })).works[0];
  const initial = await summary();
  assert.equal(initial.pendingInferenceCount, 3);
  assert.doesNotMatch(JSON.stringify(initial), /Midnight|Insufficient|ナイロビ|candidateId|sourceTrackKey/);
  assert.equal((await h.send("upsert", { workId, entityId: "Q42", ...reviewPair, source: "ナイロビ" })).ok, true);
  assert.equal((await summary()).pendingInferenceCount, 2);
  const japanese = (await h.send("readWork", { workId, ...reviewPair })).view.inferenceCandidates;
  assert.equal(japanese.length, 1);
  assert.equal((await h.send("rejectInference", { workId, ...reviewPair, candidateId: japanese[0].candidateId })).ok, true);
  await seedReviewBatch(h, workId, "ja-3", [draft]);
  assert.equal((await summary()).pendingInferenceCount, 1);
  h.state.now += 31 * day;
  assert.equal((await summary()).pendingInferenceCount, undefined);
});

test("review undo survives service restart, stays with the original pair, and atomically restores the prior effective names", async () => {
  const h = await setup();
  const { view: selected } = await h.send("select", { qid: "Q45", ...reviewPair });
  const workId = selected.workId;
  const own = { id: "unit", url: "chrome-extension://unit/settings.html" };
  const content = { id: "unit", frameId: 0, tab: { id: 7 }, url: "https://www.netflix.com/watch/42" };
  await h.send("upsert", { workId, entityId: "Q42", ...reviewPair, target: "기존 이름" });
  await seedReviewBatch(h, workId, "ja-1", [newReviewTerm("Moon Temple"),
    { source: "ナイロビ", kind: "character", entityId: "Q42", confidence: "verified", evidence: "speaker", occurrences: 1 }]);
  await seedReviewBatch(h, workId, "ja-2", [newReviewTerm("Moon Temple")]);
  const management = { mediaId: "", workId, ...reviewPair };
  const candidates = (await h.send("readWork", management)).view.inferenceCandidates;
  const accepted = await h.send("acceptInference", { ...management, candidateId: candidates[0].candidateId, target: "새 이름" });
  assert.equal(accepted.ok, true);
  assert.equal(term(accepted.view, "Q42").names.ko.label, "새 이름");
  const rejected = await h.send("rejectInference", { ...management, candidateId: candidates[1].candidateId });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.view.inferenceCandidates, undefined);
  const boundary = h.modules.boundary.createGlossaryMessages({ runtime: { runtime: { id: "unit" } }, service: h.make(),
    isOwnUiSender: sender => sender.url === own.url, isContentSender: sender => sender.url === content.url,
    verifyPlaybackMediaId: async (_sender, mediaId) => mediaId });
  const undoAccept = message("undo", { ...management, inferenceUndoToken: accepted.inferenceUndoToken });
  assert.equal((await boundary.handle(undoAccept, content)).ok, false);
  assert.equal((await boundary.handle({ ...undoAccept, targetLanguage: "zh" }, own)).errorCode, "stale");
  assert.equal((await boundary.handle({ ...undoAccept, workId: "wikidata:Q99" }, own)).errorCode, "stale");
  const restored = await boundary.handle(undoAccept, own);
  assert.equal(restored.ok, true);
  assert.equal(term(restored.view, "Q42").names.ko.label, "기존 이름");
  assert.equal(term(restored.view, "Q42").names.ja, undefined);
  assert.deepEqual(plain(restored.view.inferenceCandidates.map(item => item.source)), ["ナイロビ"]);
  assert.equal((await boundary.handle(undoAccept, own)).errorCode, "stale");
  const reopened = await boundary.handle(message("undo", { ...management, inferenceUndoToken: rejected.inferenceUndoToken }), own);
  assert.deepEqual(plain(reopened.view.inferenceCandidates.map(item => item.source)), ["ナイロビ", "Moon Temple"]);
  assert.equal((await h.send("list", { mediaId: "" })).works[0].pendingInferenceCount, 2);
});

test("failed review undo can retry, while superseded, expired and deleted receipts cannot change current data", async () => {
  let failUndo = false;
  const idb = createIndexedDBHarness({ beforeTransaction({ mode, stores }) {
    if (failUndo && mode === "readwrite" && stores.includes("glossaryPairInference") && stores.includes("glossaryPairSeen")) {
      failUndo = false;
      throw new Error("storage_unavailable");
    }
  } });
  const h = await setup({ idb });
  const { view: selected } = await h.send("select", { qid: "Q45", ...reviewPair });
  const workId = selected.workId, management = { mediaId: "", workId, ...reviewPair };
  await seedReviewBatch(h, workId, "ja", [newReviewTerm("Moon Temple"), newReviewTerm("Star Circle")]);
  const [first, second] = (await h.send("readWork", management)).view.inferenceCandidates;
  const review = (action, candidate, target) => h.send(action, { ...management, candidateId: candidate.candidateId, target });
  const undo = inferenceUndoToken => h.send("undo", { ...management, inferenceUndoToken });
  const accepted = await review("acceptInference", first);
  const customId = accepted.view.entries.find(entry => entry.custom).entityId;
  await h.service.saveModel(workId, customId, "ja", "ko", "ko", "달의 사원");
  await h.service.markSeen("netflix:42", workId, "ja", "ko", [customId], h.state.now);
  failUndo = true;
  const failed = await undo(accepted.inferenceUndoToken);
  assert.equal(failed.errorCode, "storage");
  assert.equal(term(failed.view, customId).names.ja.label, "Moon Temple");
  const undone = await undo(accepted.inferenceUndoToken);
  assert.equal(undone.ok, true);
  assert.equal(term(undone.view, customId), undefined);
  const acceptedAgain = await review("acceptInference", first, "月の神殿");
  assert.equal(term(acceptedAgain.view, customId).seenAt, undefined);
  await h.send("upsert", { ...management, entityId: customId, target: "手修正" });
  const superseded = await undo(acceptedAgain.inferenceUndoToken);
  assert.equal(superseded.errorCode, "stale");
  assert.equal(term(superseded.view, customId).names.ko.label, "手修正");
  const rejected = await review("rejectInference", second);
  h.state.now += 16 * 60 * 1000;
  assert.equal((await undo(rejected.inferenceUndoToken)).errorCode, "stale");
  const deleted = await h.send("deleteWork", management);
  assert.deepEqual(deleted.works, []);
  await h.send("select", { qid: "Q45", ...reviewPair });
  assert.equal((await undo(acceptedAgain.inferenceUndoToken)).errorCode, "stale");
  assert.equal((await h.send("list", { mediaId: "" })).works[0].pendingInferenceCount, undefined);
});

test("shared work links retain the saved work ID, while per-video bindings and generation guards stay isolated", async () => {
  const { store } = await loadStore(), workId = "tvmaze:9";
  await store.bind("netflix:movieA", { workId, title: "Work", links: { tvmaze: "9", imdb: "tt9" } }, true);
  const generation = (await store.work(workId)).generation;
  await store.upsert(workId, "user:term", "en", "ko", "Original", "User target");
  const bound = await store.bind("youtube:linked", { workId: "wikidata:Q9", qid: "Q9", title: "Linked", links: { imdb: "tt9" } }, true);
  assert.equal(bound.workId, workId);
  assert.equal((await store.list()).length, 1);
  assert.equal((await store.work(workId)).generation, generation);
  assert.equal(term(await store.view(workId, "en", "ko", false), "user:term").names.ko.label, "User target");
  await store.updateLinks(workId, { anilist: "19" }, generation);
  assert.deepEqual(plain((await store.list())[0].links), { tvmaze: "9", imdb: "tt9", wikidata: "Q9", anilist: "19" });
  assert.equal(await store.binding("netflix:movieB"), undefined, "standalone bindings must not be shared");
  await store.saveModel(workId, "user:term", "es", "fr", "fr", "Rejected model", generation, () => false);
  assert.equal(term(await store.view(workId, "en", "fr", false), "user:term"), undefined, "another pair's custom term stays isolated");
  await store.deleteWork(workId);
  await store.bind("netflix:movieA", { workId, title: "Recreated" }, true);
  await store.updateLinks(workId, { wikidata: "Q999" }, generation);
  await store.refresh([{ workId, language: "en", fetchedAt: 10, title: "Stale", entries: [{ entityId: "Q99", kind: "person", name: { label: "Stale", source: "wikidata" } }] }], generation);
  assert.equal((await store.work(workId)).qid, undefined);
  assert.deepEqual(plain((await store.view(workId, "en", "ko", false)).entries), []);
});

test("saving a lookup miss prunes expired raw-title keys even when they are never queried again", async () => {
  const { store } = await loadStore(), now = Date.now();
  await store.saveMiss("title:Old search:2026:wikidata", now - 1);
  await store.saveMiss("title:New search:2026:wikidata", now + day);
  assert.equal(await store.lookupMiss("title:Old search:2026:wikidata", now - 2), false);
  assert.equal(await store.lookupMiss("title:New search:2026:wikidata", now), true);
});

test("negative lookup cache persists by exact key and expires at the supplied deadline", async () => {
  const idb = createIndexedDBHarness(), { store } = await loadStore(idb);
  const key = "title:Work:2026:wikidata,tvmaze";
  assert.equal(await store.lookupMiss(key, 0), false);
  await store.saveMiss(key, day);
  const restarted = (await loadStore(idb)).store;
  assert.equal(await restarted.lookupMiss(key, day - 1), true);
  assert.equal(await restarted.lookupMiss("title:Work:2026:wikidata", day - 1), false);
  assert.equal(await restarted.lookupMiss(key, day), false);
  assert.equal(await restarted.lookupMiss(key, 0), false, "expired rows are removed, not resurrected by a clock change");
  await restarted.saveMiss(key, 2 * day);
  assert.equal(await store.lookupMiss(key, day + 1), true);
});

test("the library keeps unbound works, language metadata, custom markers, automatic values and readings", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45", netflixId: "80192098" });
  await h.send("select", { qid: "Q45", targetLanguage: "fr" });
  const edited = await h.send("upsert", { entityId: "Q17", target: "사용자", reading: "al-ba-ro" });
  assert.deepEqual(edited.view.languages, ["es", "fr", "ko"]);
  assert.equal(edited.view.qid, "Q45");
  assert.equal(edited.view.manual, true);
  assert.equal(edited.view.fetchedAt, h.state.now);
  assert.equal(term(edited.view, "Q17").names.es.reading, "al-ba-ro");
  assert.equal(term(edited.view, "Q17").automaticNames.ko.label, "알바로");
  const added = await h.send("upsert", { entityId: "user:home", source: "Casa", target: "집" });
  assert.equal(term(added.view, "user:home").custom, true);
  await h.send("unbind", { mediaId: "", workId: "wikidata:Q45" });
  const library = await h.send("list", { mediaId: "" });
  assert.equal(library.works[0].entryCount, 3);
  assert.deepEqual(library.works[0].languages, ["es", "fr", "ko"]);
  assert.deepEqual(library.works[0].mediaIds, []);
  assert.deepEqual(library.works[0].bindings, []);
  const reopened = await h.send("readWork", { mediaId: "", workId: "wikidata:Q45" });
  assert.equal(term(reopened.view, "Q17").names.ko.label, "사용자");
  assert.equal(reopened.view.title, "종이의 집");
  assert.equal((await h.send("readWork", { mediaId: "", workId: "wikidata:Q45", targetLanguage: "fr" })).view.title, "La Casa de Papel");
});

test("force refresh bypasses fresh data without changing edits, models or monotonic seen records; undo is not automatic restore", async () => {
  const names = plain(defaultNames);
  delete names.Q17.ko;
  const h = await setup({ names });
  await h.send("select", { qid: "Q45" });
  await h.service.saveModel("wikidata:Q45", "Q17", "es", "ko", "ko", "모델 이름");
  await h.send("upsert", { entityId: "Q17", source: "Profesor", aliases: ["Profe"], reading: "profesor" });
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 10);
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 5);
  h.state.names.Q17.ko = "새 자동 이름";
  h.state.now += 1000;
  const start = h.requests.length;
  const fresh = await h.send("refresh", { mediaId: "", workId: "wikidata:Q45" });
  assert.equal(fresh.ok, true);
  assert.equal(h.requests.length, start + 2);
  assert.equal(h.requests.slice(start).filter(({ url }) => url.hostname === "www.wikidata.org").every(({ url }) => !url.searchParams.has("maxlag")), true);
  const name = term(fresh.view, "Q17");
  assert.equal(name.names.es.label, "Profesor");
  assert.equal(name.names.es.reading, "profesor");
  assert.deepEqual(name.names.es.aliases, ["Profe"]);
  assert.equal(name.names.ko.label, "모델 이름");
  assert.equal(name.automaticNames.ko.label, "새 자동 이름");
  assert.equal(name.seenAt, 10);
  await h.send("delete", { entityId: "Q17" });
  const undone = await h.send("undo", { mediaId: "", workId: "wikidata:Q45", entityId: "Q17" });
  assert.equal(term(undone.view, "Q17").deleted, undefined);
  assert.equal(term(undone.view, "Q17").names.es.label, "Profesor");
  assert.equal(term(undone.view, "Q17").names.es.reading, "profesor");
  assert.equal(term(undone.view, "Q17").names.ko.label, "모델 이름");
  assert.equal(term(undone.view, "Q17").seenAt, 10);
  const restored = await h.send("restore", { entityId: "Q17" });
  assert.equal(term(restored.view, "Q17").names.es.label, "Álvaro");
  assert.equal(term(restored.view, "Q17").names.es.reading, undefined);
  assert.equal(term(restored.view, "Q17").names.ko.label, "새 자동 이름");
});

test("Netflix series and per-video unbinding preserve other bindings and the saved work", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45", netflixId: "80192098" });
  await h.send("resolve", { mediaId: "netflix:43", netflixId: "80192098" });
  await h.send("select", { mediaId: "youtube:videoA", qid: "Q45" });
  await h.send("select", { mediaId: "youtube:videoB", qid: "Q45" });
  await h.send("select", { mediaId: "netflix:44", netflixId: "9999", qid: "Q45" });
  const initial = (await h.send("list", { mediaId: "" })).works[0];
  assert.deepEqual(initial.bindings, [{ mediaId: "netflix:42", netflixId: "80192098" }, { mediaId: "netflix:43", netflixId: "80192098" },
    { mediaId: "netflix:44", netflixId: "9999" }, { mediaId: "youtube:videoA" }, { mediaId: "youtube:videoB" }]);
  await h.send("unbind", { mediaId: "netflix:43", netflixId: "80192098" });
  assert.equal((await h.read()).workId, "");
  assert.equal((await h.read({ mediaId: "netflix:43" })).workId, "");
  assert.equal((await h.read({ mediaId: "netflix:44" })).workId, "wikidata:Q45");
  await h.send("unbind", { mediaId: "youtube:videoA" });
  assert.equal((await h.read({ mediaId: "youtube:videoA" })).workId, "");
  assert.equal((await h.read({ mediaId: "youtube:videoB" })).workId, "wikidata:Q45");
  assert.deepEqual((await h.send("list", { mediaId: "" })).works[0].mediaIds, ["netflix:44", "youtube:videoB"]);
});

test("whole-work deletion removes every language, edit, model, seen record and binding", async () => {
  const names = plain(defaultNames);
  delete names.Q17.ko;
  const h = await setup({ names });
  await h.send("select", { qid: "Q45", netflixId: "80192098" });
  await h.send("select", { mediaId: "youtube:videoB", qid: "Q45", targetLanguage: "fr" });
  await h.send("upsert", { entityId: "Q17", source: "Editado", reading: "editado" });
  await h.service.saveModel("wikidata:Q45", "Q17", "es", "ko", "ko", "모델 이름");
  await h.service.markSeen("netflix:42", "wikidata:Q45", "es", "ko", ["Q17"], 10);
  assert.equal(term(await h.read(), "Q17").seenAt, 10);
  await h.send("deleteWork", { mediaId: "", workId: "wikidata:Q45" });
  assert.deepEqual((await h.send("list", { mediaId: "" })).works, []);
  assert.equal((await h.read()).workId, "");
  assert.equal((await h.read({ mediaId: "youtube:videoB" })).workId, "");
  const recreated = await h.send("select", { qid: "Q45" });
  assert.equal(term(recreated.view, "Q17").names.es.label, "Álvaro");
  assert.equal(term(recreated.view, "Q17").names.es.reading, undefined);
  assert.equal(term(recreated.view, "Q17").names.ko, undefined);
  assert.equal(term(recreated.view, "Q17").seenAt, undefined);
  assert.deepEqual(recreated.view.languages, ["es", "ko"]);
});

test("only trusted UI can manage by workId; reading edits are bounded and content requires a live media identity", async () => {
  const h = await setup();
  await h.send("upsert", { title: "Local film", entityId: "user:ana", source: "Ana", target: "아나" });
  const workId = (await h.read()).workId;
  const own = { id: "unit", url: "chrome-extension://unit/settings.html" };
  const content = { id: "unit", frameId: 0, tab: { id: 7 }, url: "https://www.netflix.com/watch/42" };
  const boundary = h.modules.boundary.createGlossaryMessages({ runtime: { runtime: { id: "unit" } }, service: h.service,
    isOwnUiSender: sender => sender.url === own.url, isContentSender: sender => sender.url === content.url,
    verifyPlaybackMediaId: async (_sender, mediaId, contextKey) => contextKey === "live" ? mediaId : "" });
  const library = await boundary.handle(message("list", { mediaId: "" }), own);
  assert.equal(library.ok, true);
  assert.equal(library.works[0].workId, workId);
  const edit = await boundary.handle(message("upsert", { mediaId: "", workId, entityId: "user:ana", reading: "a-na" }), own);
  assert.equal(edit.ok, true);
  assert.equal(term(edit.view, "user:ana").names.es.reading, "a-na");
  for (const reading of ["x".repeat(257), "a\nb", 17]) assert.equal((await boundary.handle(message("upsert", { mediaId: "", workId, entityId: "user:ana", reading }), own)).ok, false);
  for (const action of ["readWork", "refresh", "upsert", "deleteWork", "unbind", "undo"])
    assert.equal((await boundary.handle(message(action, { workId, contextKey: "live", entityId: "user:ana", target: "침입" }), content)).ok, false);
  assert.equal((await boundary.handle(message("list", { mediaId: "" }), content)).ok, false);
  assert.equal((await boundary.handle(message("delete", { entityId: "user:ana", contextKey: "stale" }), content)).ok, false);
  assert.equal((await boundary.handle(message("read", { contextKey: "live" }), content)).ok, true);
  assert.equal(term(await h.read(), "user:ana").names.ko.label, "아나");
  assert.equal(term(await h.read(), "user:ana").names.es.reading, "a-na");
  assert.equal((await boundary.handle(message("select", { qid: "Q45", netflixId: "80192098" }), own)).ok, true);
});

test("unbound upsert creates a local work binding and persists the term", async () => {
  const h = await setup();
  const response = await h.send("upsert", { mediaId: "youtube:unbound", title: "Local video", entityId: "user:term", source: "Original", target: "Translation" });
  assert.equal(response.ok, true);
  assert.equal(response.view.title, "Local video");
  assert.equal(term(await h.read({ mediaId: "youtube:unbound" }), "user:term").names.es.label, "Original");
  assert.equal(term(await h.read({ mediaId: "youtube:unbound" }), "user:term").names.ko.label, "Translation");
  const listed = await h.send("list", { mediaId: "youtube:unbound" });
  assert.equal(listed.ok, true);
  assert.equal(listed.works.some((work) => work.workId === response.view.workId && work.entryCount >= 1), true);
});

test("same-title local videos have independent terms while Netflix episodes share only their own series", async () => {
  const h = await setup();
  const first = await h.send("upsert", { mediaId: "youtube:videoA", title: "Same title", entityId: "user:ana", source: "Ana", target: "첫 이름" });
  const second = await h.send("upsert", { mediaId: "youtube:videoB", title: "Same title", entityId: "user:ana", source: "Ana", target: "둘째 이름" });
  assert.notEqual(first.view.workId, second.view.workId);
  assert.equal(term(await h.read({ mediaId: "youtube:videoA" }), "user:ana").names.ko.label, "첫 이름");
  assert.equal(term(await h.read({ mediaId: "youtube:videoB" }), "user:ana").names.ko.label, "둘째 이름");
  const series = await h.send("select", { netflixId: "9999", title: "Same title" });
  await h.send("upsert", { entityId: "user:ana", source: "Ana", target: "시리즈 이름" });
  assert.equal((await h.send("resolve", { mediaId: "netflix:43", netflixId: "9999" })).view.workId, series.view.workId);
  assert.equal(term(await h.read({ mediaId: "netflix:43" }), "user:ana").names.ko.label, "시리즈 이름");
  assert.notEqual((await h.send("select", { mediaId: "netflix:44", netflixId: "8888", title: "Same title" })).view.workId, series.view.workId);
  await h.send("deleteWork", { mediaId: "", workId: first.view.workId });
  assert.equal(term(await h.read({ mediaId: "youtube:videoB" }), "user:ana").names.ko.label, "둘째 이름");
});

test("an in-flight refresh cannot recreate a deleted work or write into its replacement generation", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45" });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  h.state.beforeFetch = async url => {
    if (url.hostname !== "query.wikidata.org") return;
    h.state.beforeFetch = null;
    entered();
    await gate;
  };
  const pending = h.send("refresh");
  await started;
  await h.send("deleteWork", { mediaId: "", workId: "wikidata:Q45" });
  const replacement = h.modules.service.createGlossaryService({ runtime: h.runtime, settings: h.settings,
    wikidata: { load: async () => ({ title: "Fresh empty work", entries: [] }) }, now: () => h.state.now });
  await replacement.handle(message("select", { qid: "Q45" }));
  release();
  await pending;
  const recreated = await h.send("readWork", { mediaId: "", workId: "wikidata:Q45" });
  assert.deepEqual(recreated.view.entries, []);
  assert.equal(recreated.view.title, "Fresh empty work");
});

test("a model save waiting on settings cannot cross deletion into a recreated work", async () => {
  const h = await setup();
  await h.send("upsert", { title: "Local film", entityId: "user:ana", source: "Ana" });
  const workId = (await h.read()).workId;
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const delayed = h.modules.service.createGlossaryService({ runtime: h.runtime,
    settings: { read: async defaults => { entered(); await gate; return { ...defaults, aiGlossaryEnabled: true }; } } });
  const pending = delayed.saveModel(workId, "user:ana", "es", "ko", "ko", "늦은 이름");
  await started;
  await h.send("deleteWork", { mediaId: "", workId });
  await h.send("upsert", { title: "Local film", entityId: "user:ana", source: "Ana" });
  release();
  await pending;
  assert.equal(term(await h.read(), "user:ana").names.ko, undefined);
});

test("revocation preserves local injection/editing and yields explicit permission errors without network requests", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45" });
  h.state.permission = false;
  const start = h.requests.length;
  const failed = await h.send("refresh");
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, "permission");
  assert.equal(term(failed.view, "Q17").names.ko.label, "알바로");
  assert.equal((await h.send("search", { query: "Another film" })).errorCode, "permission");
  assert.equal(term(await h.read(), "Q17").names.ko.label, "알바로");
  assert.equal((await h.send("upsert", { entityId: "Q17", target: "오프라인 이름" })).ok, true);
  assert.equal(term(await h.read(), "Q17").names.ko.label, "오프라인 이름");
  assert.equal(h.requests.length, start);
  h.state.enabled = false;
  assert.deepEqual(await h.read(), { workId: "", title: "", entries: [] });
  assert.equal(term((await h.send("read")).view, "Q17").names.ko.label, "오프라인 이름");
});

test("native fetch failure is network, retains the cached view, and retry after cooldown recovers", async () => {
  const h = await setup();
  await h.send("select", { qid: "Q45" });
  h.state.beforeFetch = async () => { throw new TypeError("Failed to fetch"); };
  const failed = await h.send("refresh");
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, "network");
  assert.equal(term(failed.view, "Q17").names.ko.label, "알바로");
  h.state.beforeFetch = null;
  h.state.now += 2001;
  assert.equal((await h.send("refresh")).ok, true);
});

test("storage failure aborts the complete deletion and retains cached edits and seen records", async () => {
  let failWrites = false;
  const idb = createIndexedDBHarness({ beforeTransaction({ mode, stores }) {
    if (failWrites && mode === "readwrite" && stores.includes("glossaryPairSeen")) return Promise.reject(new Error("disk full"));
  } });
  const h = await setup({ idb });
  await h.send("upsert", { title: "Local film", entityId: "user:ana", source: "Ana", target: "아나" });
  const workId = (await h.read()).workId;
  await h.service.markSeen("netflix:42", workId, "es", "ko", ["user:ana"], 10);
  failWrites = true;
  const failed = await h.send("deleteWork", { mediaId: "", workId });
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, "storage");
  assert.equal(term(failed.view, "user:ana").names.ko.label, "아나");
  assert.equal(term(failed.view, "user:ana").seenAt, 10);
  assert.equal((await h.send("list", { mediaId: "" })).works[0].workId, workId);
  assert.equal((await h.read()).workId, workId);
});

test("candidate descriptions and publication years use only the language pair, never character descriptions", async () => {
  const date = (time, rank = "normal") => ({ rank, mainsnak: { datavalue: { value: { time, precision: 11 } } } });
  const h = await setup({ metadata: {
    Q45: { descriptions: { es: "serie española", ko: "2017년 스페인 드라마", fr: "description interdite" },
      claims: { P577: [date("+2019-01-01T00:00:00Z"), date("+2017-05-02T00:00:00Z"), date("+1900-01-01T00:00:00Z", "deprecated")] } },
    Q17: { descriptions: { ko: "character spoiler" } },
  } });
  assert.deepEqual((await h.send("search", { query: "La casa de papel" })).candidates,
    [{ qid: "Q45", source: "wikidata", id: "Q45", links: { wikidata: "Q45" }, titles: ["종이의 집"], title: "종이의 집", description: "2017년 스페인 드라마", year: "2017" }]);
  await h.send("select", { qid: "Q45" });
  for (const { url } of h.requests.filter(({ url }) => url.searchParams.get("action") === "wbgetentities")) {
    const languages = url.searchParams.get("languages").split("|").sort();
    if (url.searchParams.get("props").includes("descriptions")) {
      assert.deepEqual(languages, ["es", "ko"]);
      assert.equal(url.searchParams.get("ids"), "Q45");
    } else {
      assert.deepEqual(languages, ["en", "es", "ko"]);
      assert.equal(url.searchParams.get("props"), "labels|aliases");
    }
  }
  assert.equal(JSON.stringify((await h.read()).entries).includes("spoiler"), false);
  delete h.state.names.Q45.ko;
  delete h.state.metadata.Q45.descriptions.ko;
  assert.deepEqual((await h.send("search", { query: "La casa de papel" })).candidates,
    [{ qid: "Q45", source: "wikidata", id: "Q45", links: { wikidata: "Q45" }, titles: ["La casa de papel"], title: "La casa de papel", description: "serie española", year: "2017" }]);
});

test("management view keeps entries named only in other languages so the list count and detail page agree", async () => {
  const { store } = await loadStore(), workId = "tvmaze:94798", entityId = "tvmaze:c:9";
  await store.bind("netflix:series-a", { workId, title: "Political Lupin", links: { tvmaze: "94798" } }, true);
  const generation = (await store.work(workId)).generation;
  await store.refresh([{ workId, source: "tvmaze", language: "en", fetchedAt: 1, title: "Political Lupin",
    entries: [{ entityId, kind: "character", externalRefs: { tvmaze: "9" }, name: { label: "English only", source: "tvmaze" } },
      { entityId: "tvmaze:c:10", kind: "character", externalRefs: { tvmaze: "10" }, name: { aliases: ["Alias only"], source: "tvmaze" } }] }], generation);
  assert.deepEqual(plain(term(await store.view(workId, "ja", "zh-Hans", true), "tvmaze:c:10").bridgeNames), [{ text: "Alias only", source: "tvmaze" }]);
  const managed = await store.view(workId, "ja", "zh-Hans", true);
  assert.equal((await store.list())[0].entryCount, 2);
  assert.equal(managed.entries.length, 2);
  assert.deepEqual(plain(term(managed, entityId).bridgeNames), [{ text: "English only", source: "tvmaze" }]);
  assert.equal(term(managed, entityId).names.ja, undefined);
  // 翻译读取不变：没有原文名字的词条不会进入提示词。
  assert.equal(term(await store.view(workId, "ja", "zh-Hans", false), entityId), undefined);
  await store.upsert(workId, entityId, "ja", "zh-Hans", "日本語名", "中文名");
  const fixed = term(await store.view(workId, "ja", "zh-Hans", false), entityId);
  assert.equal(fixed.names.ja.label, "日本語名");
  assert.equal(fixed.names["zh-Hans"].label, "中文名");
});
