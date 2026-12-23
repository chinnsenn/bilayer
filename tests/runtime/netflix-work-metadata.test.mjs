import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const graph = await prepareModuleGraph({ modules: {
  metadata: new URL("../../extension/src/page/netflix-work-metadata.ts", import.meta.url)
} });
const { modules } = graph.run();
const read = (state, watchId = "83197067") => modules.metadata.netflixWorkFromPlayer({}, { getState: () => state }, watchId, "s");
const plain = value => JSON.parse(JSON.stringify(value));

// Reduced from the Safari capture. Native model accessors are prototype methods.
class CurrentVideo {
  constructor(video) { this._video = video; }
  getId() { throw new Error("unverified accessor"); }
}
class WorkMetadata {
  constructor(current, work) { this.current = new CurrentVideo(current); this._metadataObject = { video: work }; }
  getCurrentVideo() { return this.current; }
  getVideo() { return { _video: this._metadataObject.video }; }
}
const episode = { id: 83197067, episodeId: 83197067, title: "第 10 集" };
const series = { id: 83197046, type: "show", title: "政界怪盜" };
const movie = { id: 83197067, type: "movie", title: "Film", year: 2026 };
const appState = (metadata, key = "83197067") => ({ videoPlayer: { videoMetadata: { [key]: metadata } } });

test("indexed native metadata reads the current series without scanning unrelated state", () => {
  const state = appState(new WorkMetadata(episode, {
    ...series, currentEpisode: {}, seasons: [], originalTitle: "PoliticaLupin",
    year: 2026, originalLanguage: "ja", synopsis: "PRIVATE_PLOT", cast: ["PRIVATE_CAST"]
  }));
  let fallbackRead = false;
  Object.defineProperty(state, "unrelated", { enumerable: true, get() { fallbackRead = true; return {}; } });
  const work = read(state);
  assert.deepEqual(plain(work), { netflixId: "83197046", netflixKind: "series", title: "政界怪盜",
    titles: ["政界怪盜", "PoliticaLupin"], year: 2026, originalLanguage: "ja" });
  assert.equal(fallbackRead, false);
  assert.equal(JSON.stringify(work).includes("PRIVATE_"), false);
  assert.equal(read(state, "83197068"), null);
});

test("opt-in Netflix plot selects the immediate previous episode by verified identity and numbering", () => {
  const seasons = [{ seq: 2, episodes: [
    { id: 83197066, seq: 9, synopsis: "The previous episode" },
    { ...episode, seq: 10, synopsis: "The current episode" },
    { id: 83197068, seq: 11, synopsis: "A future episode" },
  ] }];
  const state = appState(new WorkMetadata(episode, { ...series, synopsis: "The work", seasons }));
  const { netflixWorkFromPlayer } = modules.metadata;
  assert.equal(read(state).plot, undefined);
  assert.deepEqual(plain(netflixWorkFromPlayer({}, { getState: () => state }, "83197067", "s", true).plot), {
    netflixId: "83197046", netflixKind: "series", position: { season: 2, episode: 10 }, overview: "The work", previous: "The previous episode",
  });
  assert.equal(netflixWorkFromPlayer({}, { getState: () => state }, "83197068", "s", true), null);
});

test("contradictory Netflix episode numbers keep work context without a predecessor", () => {
  const current = { ...episode, seasonNumber: 2, episodeNumber: 9 };
  const work = { ...series, synopsis: "The work", seasons: [{ seq: 2, episodes: [{ ...episode, seq: 10 }] }] };
  const state = appState(new WorkMetadata(current, work));
  const { netflixWorkFromPlayer } = modules.metadata;
  assert.deepEqual(plain(netflixWorkFromPlayer({}, { getState: () => state }, "83197067", "s", true).plot), {
    netflixId: "83197046", netflixKind: "series", overview: "The work",
  });
});

test("an indexed native movie retains only its verified watch identity", () => {
  const state = appState(new WorkMetadata({ id: "83197067" }, movie));
  assert.deepEqual(plain(read(state)), { netflixId: "83197067", netflixKind: "standalone",
    title: "Film", titles: ["Film"], year: 2026 });
  assert.equal(read(state, "83197068"), null);
});

for (const [name, metadata, key] of [
  ["a stale episode under the new watch index", new WorkMetadata({ id: 83197066, episodeId: 83197066 }, series)],
  ["a movie under the wrong index", new WorkMetadata({ id: 83197067 }, movie), "83197066"],
  ["a movie with the wrong current ID", new WorkMetadata({ id: 83197066, episodeId: 83197067 }, movie)],
  ["a movie with the wrong current episode ID", new WorkMetadata({ id: 83197067, episodeId: 83197066 }, movie)],
  ["a movie without a current ID", new WorkMetadata({}, movie)],
  ["a parent ID equal to the episode ID", new WorkMetadata(episode, { ...series, id: 83197067 })],
  ["an unrelated movie", new WorkMetadata(episode, { ...movie, id: 83197066 })],
  ["an episode without a parent", new WorkMetadata(episode, { ...movie, type: "episode" })],
]) test(`indexed native metadata rejects ${name}`, () => {
  assert.equal(read(appState(metadata, key)), null);
});

test("legacy metadata can recover a throwing native getter but cannot override a conflicting identity", () => {
  const metadata = new WorkMetadata({ id: 83197066 }, movie);
  const state = appState(metadata);
  state.legacy = { videoId: 83197067, series };
  assert.equal(read(state), null);
  metadata.getCurrentVideo = () => { throw new Error("unavailable"); };
  delete state.legacy;
  assert.equal(read(state), null);
  state.legacy = { videoId: 83197067, series };
  assert.deepEqual(plain(read(state)), { netflixId: "83197046", netflixKind: "series",
    title: "政界怪盜", titles: ["政界怪盜"] });
});
