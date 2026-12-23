import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { test } from "vitest";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({ modules: {
  rank: new URL("../../extension/src/background/glossary_rank.ts", import.meta.url),
} });
const message = (changes = {}) => ({ type: "glossary", action: "resolve", mediaId: "netflix:42",
  sourceLanguage: "ja", targetLanguage: "zh-CN", title: "作品", netflixKind: "series", ...changes });
const plain = value => JSON.parse(JSON.stringify(value));
const candidate = (changes = {}) => ({ source: "wikidata", id: "Q42", qid: "Q42", title: "作品",
  year: "2026", kind: "series", originalLanguage: "ja", episodeCount: 12, seasonCount: 1, ...changes });
const clues = changes => message({ year: 2026, episodeCount: 12, seasonCount: 1, ...changes });
function setup(dictionary = false) {
  const requests = [];
  const globals = dictionary ? { crypto: webcrypto,
    chrome: { runtime: { getURL: path => `https://extension.test/${path}` } },
    fetch: async (input, options) => {
      const url = new URL(input);
      requests.push({ url, options });
      assert.equal(url.origin, "https://extension.test");
      const bytes = readFileSync(new URL(`../../extension/${url.pathname.slice(1)}`, import.meta.url));
      return new Response(bytes);
    } } : {};
  return { ...graph.run(globals).modules.rank, requests };
}

test("manual queries exclude the playing title and split Latin camel-case aliases", async () => {
  const h = setup();
  const terms = await h.searchTerms(message({ action: "search", query: "  PoliticaLupin  ", title: "政界怪盗", titles: ["別の作品"] }));
  assert.deepEqual(plain(terms), ["PoliticaLupin", "Politica Lupin"]);
  assert.deepEqual(plain(await h.searchTerms(message({ action: "search", query: "  " }))), []);
});

test("search terms preserve distinct original names before stripped season and subtitle variants", async () => {
  const h = setup();
  assert.deepEqual(plain(await h.searchTerms(message({ title: "  《進撃の巨人》 第２季（字幕版） ",
    titles: ["Attack on Titan Season 2", "《進撃の巨人》 第2季（字幕版）"] }))),
  ["《進撃の巨人》 第2季(字幕版)", "Attack on Titan Season 2", "進撃の巨人", "Attack on Titan"]);
  assert.deepEqual(plain(await h.searchTerms(message({ title: "アニメ", titles: ["Anime", "動畫", "动画", "Another"] }))),
    ["アニメ", "Anime", "動畫", "动画"], "readings never displace original titles");
});

test("pure kana gets one deterministic Hepburn term without loading dictionary assets", async () => {
  const h = setup(true);
  assert.deepEqual(plain(await h.searchTerms(message({ title: "ポリティカルパン" }))), ["ポリティカルパン", "poritikarupan"]);
  assert.deepEqual(plain(await h.searchTerms(message({ title: "しんよう・マッチャ・コーヒー" }))),
    ["しんよう・マッチャ・コーヒー", "しんよう マッチャ コーヒー", "shin'you matcha koohii"]);
  assert.equal(h.requests.length, 0);
});

test("IPADIC romanization covers every Han span and rejects ambiguous or unknown readings", async () => {
  const h = setup(true);
  assert.deepEqual(plain(await h.searchTerms(message({ title: "東京カナ" }))), ["東京カナ", "toukyoukana"]);
  assert.ok(h.requests.some(({ url }) => url.pathname.endsWith("manifest.json")));
  assert.deepEqual(plain(await h.searchTerms(message({ title: "今日" }))), ["今日"], "きょう/こんにち must not become a guessed title");
  assert.deepEqual(plain(await h.searchTerms(message({ title: "𠮷東京" }))), ["𠮷東京"], "partial dictionary coverage must not delete unknown Han");
});

test("Chinese titles and unavailable packaged dictionaries keep original search terms", async () => {
  const h = setup(true);
  assert.deepEqual(plain(await h.searchTerms(message({ title: "東京", originalLanguage: "zh-CN" }))), ["東京"]);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(plain(await setup().searchTerms(message({ title: "東京" }))), ["東京"]);
});

test("normalized external IDs cluster transitively and retain all titles and source links", () => {
  const h = setup();
  const input = [candidate({ qid: "https://www.wikidata.org/wiki/Q42", id: "q42", links: { imdb: "https://www.imdb.com/title/tt1234567/?ref_=x" } }),
    candidate({ qid: undefined, source: "tvmaze", id: "0009", title: "Work", titles: ["作品"], links: { imdb: "TT1234567", tvdb: "https://thetvdb.com/dereferrer/series/80" } }),
    candidate({ qid: undefined, source: "anilist", id: "https://anilist.co/anime/10/work/", title: "Sakuhin", links: { tvdb: "080" } })];
  const before = plain(input);
  const result = plain(h.rankCandidates(clues(), ["作品"], input));
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.candidates[0].links, { wikidata: "Q42", imdb: "tt1234567", tvmaze: "9", tvdb: "80", anilist: "10" });
  assert.deepEqual(result.candidates[0].titles, ["作品", "Sakuhin", "Work"]);
  assert.equal(result.automatic.qid, "Q42");
  assert.deepEqual(plain(input), before, "ranking must not mutate provider results");
});

test("same names without shared IDs stay distinct and malformed external URLs cannot establish consensus", () => {
  const h = setup();
  const result = h.rankCandidates(clues(), ["作品"], [candidate({ links: { imdb: "https://imdb.com.attacker.test/title/tt1234567/" } }),
    candidate({ source: "tvmaze", qid: undefined, id: "9", links: { imdb: "tt1234567" } })]);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.automatic, undefined);
});

test("multi-source evidence requires independent providers rather than duplicated rows", () => {
  const h = setup();
  const result = h.rankCandidates(clues(), ["作品"], [candidate(), candidate({ title: "AKA", titles: ["作品"] })]);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.automatic, undefined);
});

test("Netflix uses complementary metadata and all aliases to identify an external-ID-confirmed work", () => {
  const h = setup();
  const result = h.rankCandidates(clues({ title: "PoliticaLupin", originalLanguage: "es" }), ["Politica Lupin"], [
    candidate({ title: "政界怪盗", year: undefined, originalLanguage: undefined, episodeCount: undefined, seasonCount: undefined, links: { tvmaze: "9" } }),
    candidate({ qid: undefined, source: "tvmaze", id: "9", title: "Unrelated display name", titles: ["Politica Lupin"], originalLanguage: "Spanish" }),
  ]);
  assert.equal(result.automatic.qid, "Q42");
  assert.equal(result.candidates[0].year, "2026");
  assert.ok(result.candidates[0].titles.includes("Politica Lupin"));
});

test("close or equally strong competing clusters never auto-bind", () => {
  const h = setup();
  const first = [candidate({ links: { tvmaze: "9" } }), candidate({ qid: undefined, source: "tvmaze", id: "9" })];
  const second = [candidate({ qid: "Q43", id: "Q43", year: undefined, links: { anilist: "10" } }),
    candidate({ qid: undefined, source: "anilist", id: "10", year: undefined })];
  const result = h.rankCandidates(clues(), ["作品"], [...second, ...first]);
  assert.equal(result.candidates[0].qid, "Q42");
  assert.equal(result.automatic, undefined, "a 0.05 lead is below the required 0.15");
});

test("missing or contradictory metadata cannot promote a title-only consensus over the threshold", () => {
  const h = setup();
  const pair = [candidate({ links: { tvmaze: "9" } }), candidate({ qid: undefined, source: "tvmaze", id: "9" })];
  assert.equal(h.rankCandidates(message({ netflixKind: undefined }), ["作品"], pair).automatic, undefined);
  assert.equal(h.rankCandidates(clues({ year: 2020, netflixKind: "standalone", originalLanguage: "es" }), ["作品"], pair).automatic, undefined);
});

test("YouTube, Bilibili and manual searches always leave even unanimous matches for user selection", () => {
  const h = setup();
  const pair = [candidate({ links: { tvmaze: "9" } }), candidate({ qid: undefined, source: "tvmaze", id: "9" })];
  for (const changes of [{ mediaId: "youtube:42" }, { mediaId: "bilibili:BV42:1" }, { action: "search", query: "作品" }]) {
    assert.equal(h.rankCandidates(clues(changes), ["作品"], pair).automatic, undefined);
  }
});

test("CJK character Dice and Latin token edit distance rank aliases without conflating unrelated works", () => {
  const h = setup();
  const minimal = message({ netflixKind: undefined, originalLanguage: "en", sourceLanguage: "en" });
  assert.deepEqual(plain(h.rankCandidates(minimal, ["進撃の巨人"], [
    { source: "tvmaze", id: "1", title: "進撃の小人" }, { source: "tvmaze", id: "2", title: "進撃の巨人" },
    { source: "tvmaze", id: "3", title: "怪盗の物語" },
  ]).candidates.map(value => value.id)), ["2", "1", "3"]);
  assert.deepEqual(plain(h.rankCandidates(minimal, ["La Casa de Papel"], [
    { source: "tvmaze", id: "1", title: "La Casa del Papel" }, { source: "tvmaze", id: "2", title: "The House", titles: ["La casa de papel"] },
    { source: "tvmaze", id: "3", title: "A different series" },
  ]).candidates.map(value => value.id)), ["2", "1", "3"]);
});

test("Netflix partition differences tolerate a close season and episode count", () => {
  const h = setup();
  const result = h.rankCandidates(clues({ episodeCount: 13, seasonCount: 2 }), ["作品"], [
    candidate({ links: { tvmaze: "9" } }), candidate({ qid: undefined, source: "tvmaze", id: "9" }),
  ]);
  assert.equal(result.automatic.qid, "Q42");
  assert.deepEqual(plain(h.rankCandidates(clues(), [], []).candidates), []);
});
