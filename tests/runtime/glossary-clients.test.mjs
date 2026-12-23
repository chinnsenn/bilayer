import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const plain = value => structuredClone(value);
const show = { id: 94798, name: "Politica Lupin", language: "Japanese", premiered: "2026-11-01",
  externals: { imdb: "tt12345678", thetvdb: 456789 }, summary: "A plot that must not become a glossary term." };
const media = { id: 154587, title: { native: "葬送のフリーレン", romaji: "Sousou no Frieren", english: "Frieren: Beyond Journey's End" },
  synonyms: ["Frieren", "葬送のフリーレン", null], format: "TV", countryOfOrigin: "JP", startDate: { year: 2023 }, episodes: 28,
  externalLinks: [{ url: "https://www.imdb.com/title/tt22222222/" }, { url: "https://imdb.com.attacker.invalid/title/tt99999999/" }] };
const edge = { node: { id: 123, name: { native: "カナ", full: "Kana", alternative: ["かな", "Kana A", "カナ"],
  alternativeSpoiler: ["A later identity"] }, description: "Do not retain character relationships." },
  voiceActors: [{ id: 123, name: { native: "石川界人", full: "Kaito Ishikawa", alternative: [] } }] };

async function setup(respond) {
  const requests = [];
  const { modules: { clients: api } } = await loadModuleGraph({ modules: {
    clients: new URL("../../extension/src/background/glossary_clients.ts", import.meta.url),
  } });
  const clients = api.createGlossaryClients(async (source, input, body) => {
    const request = { source, url: new URL(input), body: body === undefined ? undefined : JSON.parse(body) };
    requests.push(request);
    return respond(request);
  });
  return { clients, requests };
}
function character(view, id = "anilist:c:123") { return plain(view.entries.find(entry => entry.entityId === id)); }

// Fixtures preserve the verified provider shapes: TVmaze cast combines person / character;
// AniList character edges include Japanese voice actors with native and full names.
test("TVmaze title search exposes stable IDs, original language and IMDb / TVDB links without plot text", async () => {
  const h = await setup(() => [{ show }, { show }, { show: { id: "bad", name: "Wrong" } }, { show: { id: 2, name: " \n " } }]);
  assert.deepEqual(plain(await h.clients.tvmaze.search(" Politica Lupin & Co ")), [{ source: "tvmaze", id: "94798", title: "Politica Lupin",
    titles: ["Politica Lupin"], kind: "series", year: "2026", originalLanguage: "ja",
    links: { tvmaze: "94798", imdb: "tt12345678", tvdb: "456789" } }]);
  assert.equal(h.requests[0].url.pathname, "/search/shows");
  assert.equal(h.requests[0].url.searchParams.get("q"), "Politica Lupin & Co");
  assert.equal(h.requests[0].body, undefined);
});

test("TVmaze cast keeps people and characters independent and stores only requested English name keys", async () => {
  const cast = [{ person: { id: 17, name: "Satomi Ishihara" }, character: { id: 17, name: "Kana" } },
    { person: { id: 17, name: "Satomi Ishihara" }, character: { id: 42, name: "Mina" } },
    { person: { id: -1, name: "Invalid" }, character: { id: 99, name: "bad\nname" } }];
  const h = await setup(({ url }) => url.pathname.endsWith("/cast") ? cast : show);
  const result = plain(await h.clients.tvmaze.load("94798", "en-US", "ko-KR"));
  assert.deepEqual(result, { title: "Politica Lupin", links: { tvmaze: "94798", imdb: "tt12345678", tvdb: "456789" }, entries: [
    { entityId: "tvmaze:p:17", kind: "person", names: { "en-US": { label: "Satomi Ishihara", source: "tvmaze" } },
      externalRefs: { tvmaze: "17" }, bridgeNames: [{ text: "Satomi Ishihara", source: "tvmaze" }] },
    { entityId: "tvmaze:c:17", kind: "character", names: { "en-US": { label: "Kana", source: "tvmaze" } },
      externalRefs: { tvmaze: "17" }, bridgeNames: [{ text: "Kana", source: "tvmaze" }],
      actors: [{ entityId: "tvmaze:p:17", kind: "cast", source: "tvmaze" }] },
    { entityId: "tvmaze:c:42", kind: "character", names: { "en-US": { label: "Mina", source: "tvmaze" } },
      externalRefs: { tvmaze: "42" }, bridgeNames: [{ text: "Mina", source: "tvmaze" }],
      actors: [{ entityId: "tvmaze:p:17", kind: "cast", source: "tvmaze" }] },
  ] });
  assert.deepEqual(h.requests.map(request => request.url.pathname), ["/shows/94798", "/shows/94798/cast"]);
});

test("TVmaze cannot manufacture Japanese source names from an English-only cast", async () => {
  const h = await setup(({ url }) => url.pathname.endsWith("/cast") ? [{ person: { id: 17, name: "Satomi Ishihara" },
    character: { id: 42, name: "Kana" } }] : show);
  const result = plain(await h.clients.tvmaze.load("94798", "ja", "zh-CN"));
  assert.deepEqual(result.entries.map(entry => entry.names), [{}, {}]);
  assert.deepEqual(result.entries.map(entry => entry.entityId), ["tvmaze:p:17", "tvmaze:c:42"]);
});

test("TVmaze returns deduplicated AKA titles only when explicitly requested", async () => {
  const h = await setup(() => [{ name: "Politica Lupin", country: null }, { name: "ポリティカルパン", country: { code: "JP" } },
    { name: "Politica Lupin" }, { name: "bad\u0000title" }, { name: "x".repeat(257) }]);
  assert.deepEqual(plain(await h.clients.tvmaze.akas("94798")), ["Politica Lupin", "ポリティカルパン"]);
  assert.equal(h.requests[0].url.pathname, "/shows/94798/akas");
});

for (const [links, parameter, value] of [[{ imdb: "tt12345678", tvdb: "456789" }, "imdb", "tt12345678"],
  [{ tvdb: "456789" }, "thetvdb", "456789"]]) {
  test(`TVmaze resolves a known ${parameter} identifier through the guarded lookup transport`, async () => {
    const h = await setup(() => show);
    assert.equal((await h.clients.tvmaze.lookup(links))[0].id, "94798");
    assert.equal(h.requests[0].url.pathname, "/lookup/shows");
    assert.equal(h.requests[0].url.searchParams.get(parameter), value);
    assert.equal(h.requests.length, 1);
  });
}

test("a TVmaze lookup miss stays empty, while an absent or invalid external ID does not query", async () => {
  const h = await setup(() => null);
  assert.deepEqual(plain(await h.clients.tvmaze.lookup({ imdb: "tt12345678" })), []);
  assert.deepEqual(plain(await h.clients.tvmaze.lookup({})), []);
  assert.deepEqual(plain(await h.clients.tvmaze.lookup({ imdb: "tt123&credential=private", tvdb: "../123" })), []);
  assert.equal(h.requests.length, 1);
});

test("AniList search preserves native, romanized and English relay titles plus valid IMDb links", async () => {
  const h = await setup(() => ({ data: { Page: { media: [media, media, { id: 2, title: {} }] } } }));
  assert.deepEqual(plain(await h.clients.anilist.search('葬送のフリーレン "特別"')), [{ source: "anilist", id: "154587",
    title: "Frieren: Beyond Journey's End", titles: ["葬送のフリーレン", "Sousou no Frieren", "Frieren: Beyond Journey's End", "Frieren"],
    links: { anilist: "154587", imdb: "tt22222222" }, year: "2023", originalLanguage: "ja", episodeCount: 28, kind: "series" }]);
  assert.equal(h.requests[0].source, "anilist");
  assert.equal(h.requests[0].url.href, "https://graphql.anilist.co/");
  assert.deepEqual(h.requests[0].body.variables, { search: '葬送のフリーレン "特別"' });
});

test("AniList movie and multi-episode OVA candidates use the correct work binding grain", async () => {
  const h = await setup(() => ({ data: { Page: { media: [{ ...media, id: 1, format: "MOVIE", episodes: 1 },
    { ...media, id: 2, format: "OVA", episodes: 4 }, { ...media, id: 3, format: "SPECIAL", episodes: null }] } } }));
  const results = plain(await h.clients.anilist.search("Frieren"));
  assert.deepEqual(results.map(result => result.kind), ["standalone", "series", undefined]);
  assert.equal(results[2].episodeCount, undefined);
});

test("AniList loads Japanese character aliases and voice actors, deduplicating across all character pages", async () => {
  const later = { node: { id: 123, name: { native: "カナ", full: "Kana Yamada", alternative: ["カナさん"] } },
    voiceActors: [{ id: 123, name: { native: "石川界人", full: "Ishikawa Kaito", alternative: [] } }] };
  const h = await setup(({ body }) => ({ data: { Media: { ...media, characters: {
    pageInfo: { hasNextPage: body.variables.page === 1 }, edges: body.variables.page === 1 ? [edge] : [later],
  } } } }));
  const result = plain(await h.clients.anilist.load("154587", "ja-JP", "en-GB"));
  assert.equal(result.title, "Frieren: Beyond Journey's End");
  assert.deepEqual(result.links, { anilist: "154587", imdb: "tt22222222" });
  assert.deepEqual(Object.fromEntries(result.entries.map(entry => [entry.entityId, entry])), {
    "anilist:c:123": { entityId: "anilist:c:123", kind: "character", names: {
      "ja-JP": { label: "カナ", aliases: ["かな", "カナさん"], source: "anilist" },
      "en-GB": { label: "Kana", aliases: ["Kana A", "Kana Yamada"], source: "anilist" },
    }, externalRefs: { anilist: "123" }, bridgeNames: [{ text: "Kana", source: "anilist" }, { text: "Kana A", source: "anilist" }],
    actors: [{ entityId: "anilist:p:123", kind: "voice", source: "anilist" }] },
    "anilist:p:123": { entityId: "anilist:p:123", kind: "person", names: {
      "ja-JP": { label: "石川界人", source: "anilist" },
      "en-GB": { label: "Kaito Ishikawa", aliases: ["Ishikawa Kaito"], source: "anilist" },
    }, externalRefs: { anilist: "123" }, bridgeNames: [{ text: "Kaito Ishikawa", source: "anilist" }] },
  });
  assert.equal(result.entries.length, 2);
  assert.deepEqual(h.requests.map(request => request.body.variables), [{ id: 154587, page: 1 }, { id: 154587, page: 2 }]);
});

test("AniList kanji names belong to Japanese rather than becoming fake Chinese translations", async () => {
  const h = await setup(() => ({ data: { Media: { ...media, characters: { pageInfo: { hasNextPage: false }, edges: [
    { ...edge, node: { id: 123, name: { native: "山田太郎", full: "Taro Yamada", alternative: ["たろう", "Taro"] } } },
  ] } } } }));
  const result = await h.clients.anilist.load("154587", "ja", "zh-CN");
  assert.equal(result.title, "葬送のフリーレン");
  assert.deepEqual(character(result).names, { ja: { label: "山田太郎", aliases: ["たろう"], source: "anilist" } });
  assert.equal(character(result, "anilist:p:123").names["zh-CN"], undefined);
});

test("AniList applies alias limits within each requested language rather than dropping later native aliases", async () => {
  const h = await setup(() => ({ data: { Media: { ...media, characters: { pageInfo: { hasNextPage: false }, edges: [
    { node: { id: 123, name: { native: "カナ", full: "Kana", alternative: [
      ...Array.from({ length: 20 }, (_, index) => `Latin Alias ${index}`), "かなさん",
    ] } }, voiceActors: [] },
  ] } } } }));
  const result = await h.clients.anilist.load("154587", "ja", "en");
  assert.deepEqual(character(result).names.ja.aliases, ["かなさん"]);
  assert.deepEqual(character(result).names.en.aliases, Array.from({ length: 16 }, (_, index) => `Latin Alias ${index}`));
});

test("AniList does not store unrequested English names or borrow simplified originals for traditional Chinese", async () => {
  const h = await setup(() => ({ data: { Media: { ...media, countryOfOrigin: "CN", title: { native: "动画", romaji: "Donghua" },
    characters: { pageInfo: { hasNextPage: false }, edges: [
      { node: { id: 123, name: { native: "张三", full: "Zhang San", alternative: ["Zhang"] } }, voiceActors: [] },
    ] } } } }));
  const result = await h.clients.anilist.load("154587", "zh-CN", "zh-TW");
  assert.deepEqual(character(result).names, { "zh-CN": { label: "张三", source: "anilist" } });
});

test("AniList rejects partial GraphQL errors and later-page failures instead of caching incomplete casts", async () => {
  const h = await setup(({ body }) => body.variables.page === 1 ? { data: { Media: { ...media,
    characters: { pageInfo: { hasNextPage: true }, edges: [edge] } } } } :
    { data: { Media: { ...media, characters: { pageInfo: { hasNextPage: false }, edges: [] } } }, errors: [{ message: "rate limit" }] });
  await assert.rejects(h.clients.anilist.load("154587", "ja", "en"), /glossary_network/);
  assert.equal(h.requests.length, 2);
  const malformed = await setup(() => ({ data: { Media: { ...media, characters: { edges: [edge] } } } }));
  await assert.rejects(malformed.clients.anilist.load("154587", "ja", "en"), /glossary_network/);
});

test("malformed provider payloads are failures rather than empty successful lookups", async () => {
  const h = await setup(() => ({ error: "unavailable" }));
  await assert.rejects(h.clients.tvmaze.search("Politica Lupin"), /glossary_network/);
  await assert.rejects(h.clients.tvmaze.akas("94798"), /glossary_network/);
  await assert.rejects(h.clients.tvmaze.lookup({ imdb: "tt12345678" }), /glossary_network/);
  await assert.rejects(h.clients.anilist.search("Frieren"), /glossary_network/);
});

test("invalid provider entity IDs never become outgoing request paths or GraphQL identifiers", async () => {
  const h = await setup(() => { throw new Error("Unexpected request"); });
  for (const id of ["0", "-1", "../42", "42?token=private", "12345678901234567"]) {
    await assert.rejects(h.clients.tvmaze.load(id, "en", "ko"), /glossary_invalid/);
    await assert.rejects(h.clients.tvmaze.akas(id), /glossary_invalid/);
    await assert.rejects(h.clients.anilist.load(id, "ja", "en"), /glossary_invalid/);
  }
  await assert.rejects(h.clients.anilist.load("2147483648", "ja", "en"), /glossary_invalid/);
  assert.equal(h.requests.length, 0);
});
