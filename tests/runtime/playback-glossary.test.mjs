import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const visibility = { hidden: false };
const { modules } = await loadModuleGraph({ modules: {
  glossary: new URL("../../extension/src/content/playbackGlossary.ts", import.meta.url),
  rendering: new URL("../../extension/src/content/playbackRendering.ts", import.meta.url),
}, globals: { document: visibility } });
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function harness() {
  const context = { isPlaybackPage: true, mediaId: "youtube:video-a", contextKey: "ctx-a", title: "Page title" };
  const state = { disposal: { disposed: false, initialized: true, permissionGranted: true },
    settings: { enabled: true, aiGlossaryEnabled: true, aiGlossarySources: ["wikidata", "anilist", "tvmaze"],
      sites: { youtube: true }, aiSource: { kind: "first" } },
    session: { mediaId: context.mediaId, contextKey: context.contextKey, nativeSelection: {} }, glossary: null };
  const resolved = { firstTrack: { language: "ja" }, targetLanguage: "zh-Hans", aiTargetLanguage: "zh-Hans", second: { source: { kind: "ai" } } };
  const requests = [];
  const controller = modules.glossary.createPlaybackGlossary({ state,
    adapter: { siteId: "youtube", mediaContext: () => context }, resolution: () => resolved,
    send: message => new Promise((resolve, reject) => requests.push({ message, resolve, reject })), update() {} });
  return { state, context, resolved, requests, controller };
}
test("candidate replies become a count and candidate state, rather than manual-only fallback", async () => {
  const h = harness(); h.controller.sync(); assert.equal(h.state.glossary.status, "loading");
  h.requests[0].resolve({ ok: true, candidates: [{ qid: "Q45", title: "Work", description: "2023 television series", year: "2023" }] });
  await settle(); assert.equal(h.state.glossary.status, "candidates"); assert.equal(h.state.glossary.candidateCount, 1);
  assert.equal(h.state.glossary.candidates[0].year, "2023");
});
test("bound replies expose active count and recognition but never term names in the player state", async () => {
  const h = harness(); h.controller.sync(); h.requests[0].resolve({ ok: true, view: { workId: "wikidata:Q45", title: "Work", manual: false,
    entries: [{ entityId: "Q17", names: { ja: { label: "Secret name" } } }, { entityId: "Q18", deleted: true, names: {} }] } });
  await settle(); assert.equal(h.state.glossary.entryCount, 1); assert.equal(h.state.glossary.sourceEntryCount, 1);
  assert.equal(h.state.glossary.sessionHitStatus, "unknown"); assert.equal(h.state.glossary.recognition, "automatic");
  assert.equal(JSON.stringify(h.state.glossary).includes("Secret name"), false);
  h.resolved.second.source.kind = "track"; h.controller.sync(); assert.equal(h.state.glossary.ai, false);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].message.action, "read", "native-mode switch only reads saved data");
});
test("network and permission failure stays on the glossary state and retains cached binding", async () => {
  const h = harness(); h.controller.sync(); h.requests[0].resolve({ ok: false, errorCode: "permission",
    view: { workId: "wikidata:Q45", title: "Cached", entries: [] } });
  await settle(); assert.equal(h.state.glossary.status, "bound"); assert.equal(h.state.glossary.errorCode, "permission");
  h.controller.refresh(); assert.equal(h.requests[1].message.action, "read");
  h.requests[1].reject(new Error("offline")); await settle(); assert.equal(h.state.glossary.errorCode, "network");
});
test("late replies cannot project a previous video's title or candidate count", async () => {
  const h = harness(); h.controller.sync(); const first = h.requests[0];
  h.context.mediaId = "youtube:video-b"; h.context.contextKey = "ctx-b";
  h.state.session = { ...h.state.session, mediaId: h.context.mediaId, contextKey: h.context.contextKey }; h.controller.sync();
  h.requests[1].resolve({ ok: true, view: { workId: "wikidata:Q46", title: "Current", entries: [] } }); await settle();
  first.resolve({ ok: true, view: { workId: "wikidata:Q45", title: "Old", entries: [] }, candidates: [{ qid: "Q45", title: "Old" }] });
  await settle(); assert.equal(h.state.glossary.activeTitle, "Current"); assert.equal(h.state.glossary.candidateCount, 0);
});
test("disabled glossary sends no request and clears projected status", () => {
  const h = harness(); h.state.settings.aiGlossaryEnabled = false; h.controller.sync();
  assert.equal(h.requests.length, 0); assert.equal(h.state.glossary, null);
});

test("non-AI playback only reads local bindings and can identify after switching to AI", async () => {
  const h = harness(); h.resolved.second.source.kind = "track";
  h.controller.sync(); h.controller.sync();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].message.action, "read");
  assert.equal(Object.hasOwn(h.requests[0].message, "title"), false);
  assert.equal(Object.hasOwn(h.requests[0].message, "titles"), false);
  h.requests[0].resolve({ ok: true, view: null }); await settle();
  h.resolved.second.source.kind = "ai"; h.controller.sync();
  assert.equal(h.requests[1].message.action, "resolve");
  assert.equal(h.requests[1].message.title, "Page title");
  h.requests[1].resolve({ ok: true, candidates: [{ source: "tvmaze", id: "94798", title: "Work" }] }); await settle();
  assert.equal(h.state.glossary.status, "candidates");
});

test("switching out of AI isolates an in-flight lookup from the local-mode state", async () => {
  const h = harness(); h.controller.sync();
  h.resolved.second.source.kind = "none"; h.controller.sync();
  assert.equal(h.requests[1].message.action, "read");
  h.requests[1].resolve({ ok: true, view: { workId: "local:saved", title: "Saved", entries: [] } }); await settle();
  h.requests[0].resolve({ ok: true, view: { workId: "tvmaze:94798", title: "Online", entries: [] }, queried: ["tvmaze"] }); await settle();
  assert.equal(h.state.glossary.activeTitle, "Saved");
  assert.equal(h.state.glossary.ai, false);
  assert.equal(h.state.glossary.queried, undefined);
});

test("rapid AI off/on switches share the original flight without losing its result", async () => {
  const h = harness(); h.controller.sync();
  h.resolved.second.source.kind = "track"; h.controller.sync();
  h.resolved.second.source.kind = "ai"; h.controller.sync();
  assert.equal(h.requests.length, 2);
  h.requests[0].resolve({ ok: true, view: { workId: "tvmaze:94798", title: "Online", entries: [] } }); await settle();
  assert.equal(h.state.glossary.activeTitle, "Online");
  h.requests[1].resolve({ ok: true, view: null }); await settle();
  assert.equal(h.state.glossary.activeTitle, "Online");
});

test("source selection changes trigger a fresh AI lookup with unchanged media and languages", async () => {
  const h = harness(); h.controller.sync();
  h.requests[0].resolve({ ok: true, candidates: [], queried: ["wikidata"] }); await settle();
  h.state.settings.aiGlossarySources = ["tvmaze"]; h.controller.sync();
  assert.equal(h.requests[1].message.action, "resolve");
});

test("lookup uses the AI target language and forwards verified work clues", () => {
  const h = harness();
  Object.assign(h.context, { netflixId: "42", netflixKind: "standalone", title: "日本語の映画",
    titles: ["日本語の映画", "Movie"], year: 2026, originalLanguage: "ja", seasonCount: 1, episodeCount: 1 });
  h.resolved.aiTargetLanguage = "ko";
  h.controller.sync();
  const message = h.requests[0].message;
  assert.equal(message.action, "resolve");
  assert.equal(message.targetLanguage, "ko");
  assert.equal(message.netflixId, "42");
  assert.equal(message.netflixKind, "standalone");
  assert.deepEqual(JSON.parse(JSON.stringify(message.titles)), ["日本語の映画", "Movie"]);
  assert.equal(message.year, 2026);
  assert.equal(message.originalLanguage, "ja");
  assert.equal(message.seasonCount, 1);
  assert.equal(message.episodeCount, 1);
});

test("multi-source replies retain partial failures, attribution and missing source names without exposing terms", async () => {
  const h = harness(); h.controller.sync();
  h.requests[0].resolve({ ok: true, queried: ["wikidata", "tvmaze", "anilist"],
    failures: { wikidata: "network", anilist: "rate_limit" },
    view: { workId: "tvmaze:94798", title: "Work", links: { tvmaze: "94798", imdb: "tt12345" },
      missingSourceNames: true, entries: [{ entityId: "tvmaze:c:1", names: { en: { label: "Unseen character" } } }] } });
  await settle();
  assert.equal(h.state.glossary.status, "bound");
  assert.deepEqual(structuredClone(h.state.glossary.queried), ["wikidata", "tvmaze", "anilist"]);
  assert.deepEqual(structuredClone(h.state.glossary.failures), { wikidata: "network", anilist: "rate_limit" });
  assert.deepEqual(structuredClone(h.state.glossary.links), { tvmaze: "94798", imdb: "tt12345" });
  assert.equal(h.state.glossary.missingSourceNames, true);
  assert.equal(h.state.glossary.sourceEntryCount, 0);
  assert.equal(JSON.stringify(h.state.glossary).includes("Unseen character"), false);
});

test("source-term counts exclude deleted, blank and other-language names but include usable aliases", async () => {
  const h = harness(); h.controller.sync();
  h.requests[0].resolve({ ok: true, view: { workId: "local:work", title: "Work", entries: [
    { entityId: "label", names: { ja: { label: "原名" } } },
    { entityId: "alias", names: { ja: { label: " ", aliases: ["", "別名"] } } },
    { entityId: "blank", names: { ja: { label: " ", aliases: [" "] } } },
    { entityId: "other", names: { en: { label: "Name" } } },
    { entityId: "deleted", deleted: true, names: { ja: { label: "削除" } } },
  ] } }); await settle();
  assert.equal(h.state.glossary.entryCount, 4); assert.equal(h.state.glossary.sourceEntryCount, 2);
  assert.equal(JSON.stringify(h.state.glossary).includes("別名"), false);
});

async function boundPlayback() {
  const h = harness(); h.controller.sync();
  h.requests[0].resolve({ ok: true, view: { workId: "local:work", title: "Work", entries: [
    { entityId: "secret-id", names: { ja: { label: "Secret name" } }, seenAt: 12345 },
  ] } }); await settle();
  const cue = (cueId, entityIds, changes = {}) => ({ mediaId: h.context.mediaId, contextKey: h.context.contextKey,
    sourceLanguage: "ja", targetLanguage: "zh-Hans", cueId,
    ...(entityIds === undefined ? {} : { hits: { workId: "local:work", entityIds } }), ...changes });
  return { ...h, cue };
}

test("this playback counts unique displayed-cue hits, never historical seenAt or unobserved prefetch", async () => {
  const h = await boundPlayback();
  assert.equal(h.state.glossary.sessionHitCount, 0); assert.equal(h.state.glossary.sessionHitStatus, "unknown");
  h.controller.observeDisplayed(h.cue("0", []));
  assert.equal(h.state.glossary.sessionHitStatus, "none");
  h.controller.observeDisplayed(h.cue("1", ["secret-id"]));
  h.controller.observeDisplayed(h.cue("1", ["secret-id"]));
  h.controller.observeDisplayed(h.cue("2", ["secret-id", "second-secret-id"]));
  assert.equal(h.state.glossary.sessionHitCount, 2); assert.equal(h.state.glossary.sessionHitStatus, "observed");
  h.controller.observeDisplayed(h.cue("cached", undefined));
  assert.equal(h.state.glossary.sessionHitCount, 2); assert.equal(h.state.glossary.sessionHitStatus, "unknown");
  assert.equal(JSON.stringify(h.state.glossary).includes("secret-id"), false);
  assert.equal(JSON.stringify(h.state.glossary).includes("Secret name"), false);
  h.controller.refresh(); h.requests.at(-1).resolve({ ok: true, view: { workId: "local:work", title: "Work", entries: [] } }); await settle();
  assert.equal(h.state.glossary.sessionHitCount, 2); assert.equal(h.state.glossary.sessionHitStatus, "unknown");
});

for (const change of ["media", "context", "work", "source", "target"]) test(`playback hits reset on ${change} changes and late old evidence is ignored`, async () => {
  const h = await boundPlayback(), oldCue = h.cue("0", ["secret-id"]);
  h.controller.observeDisplayed(oldCue);
  if (change === "media") { h.context.mediaId = "youtube:video-b"; h.state.session.mediaId = h.context.mediaId; }
  if (change === "context") { h.context.contextKey = "ctx-b"; h.state.session.contextKey = h.context.contextKey; }
  if (change === "source") h.resolved.firstTrack.language = "en";
  if (change === "target") h.resolved.aiTargetLanguage = "ko";
  if (change === "work") h.controller.refresh(); else h.controller.sync();
  h.requests.at(-1).resolve({ ok: true, view: { workId: change === "work" ? "local:other" : "local:work", title: "Current", entries: [] } }); await settle();
  assert.equal(h.state.glossary.sessionHitCount, 0); assert.equal(h.state.glossary.sessionHitStatus, "unknown");
  h.controller.observeDisplayed(oldCue);
  assert.equal(h.state.glossary.sessionHitCount, 0);
});

for (const ruby of [false, true]) test(`rendered ${ruby ? "annotated" : "plain"} cues exclude future, hidden, context-only and unaccepted evidence`, async () => {
  const h = await boundPlayback();
  const timeline = [{ startMs: 0, endMs: 1000, text: "過去" }, { startMs: 1000, endMs: 2000, text: "現在" },
    { startMs: 3000, endMs: 4000, text: "未来" }];
  const accepted = new Set(["0", "1", "2"]), displayed = [];
  const input = { settings: { aiJapaneseRuby: ruby, aiContextCount: 2 },
    session: { ...h.state.session, subtitlesVisible: true, firstSubtitleOnTop: true },
    resolved: { ...h.resolved, firstTrack: { key: "ja", language: "ja" }, aiSource: { key: "ja", language: "ja" } },
    timelines: { first: timeline, source: timeline, second: [], placeholder: [] }, timeMs: 1500, active: true, epoch: 1,
    translation: { secondLine: id => accepted.has(id) ? "Translated" : "", request: () => null, isPending: () => false, isFailed: () => false,
      observeDisplayed: id => { displayed.push(id); h.controller.observeDisplayed(h.cue(id, ["secret-id"])); } },
    annotation: { update() {}, decorate: cues => cues, requestFor: () => null }, overlay: { render() {} } };
  input.session.subtitlesVisible = false; modules.rendering.renderPlayback(input);
  input.session.subtitlesVisible = true; input.active = false; modules.rendering.renderPlayback(input);
  input.active = true; visibility.hidden = true;
  try { modules.rendering.renderPlayback(input); } finally { visibility.hidden = false; }
  assert.deepEqual(displayed, []); assert.equal(h.state.glossary.sessionHitCount, 0);
  accepted.delete("1"); modules.rendering.renderPlayback(input);
  assert.deepEqual(displayed, [], "a prefetched or context-only translation is not currently displayed");
  accepted.add("1"); modules.rendering.renderPlayback(input);
  assert.deepEqual(displayed, ["1"]); assert.equal(h.state.glossary.sessionHitCount, 1);
});

test("master off clears hit state and ignores displayed evidence without sending new glossary requests", async () => {
  const h = await boundPlayback(); h.controller.observeDisplayed(h.cue("0", ["secret-id"]));
  h.state.settings.aiGlossaryEnabled = false; h.controller.sync(); h.controller.refresh();
  h.controller.observeDisplayed(h.cue("1", ["secret-id"]));
  assert.equal(h.state.glossary, null); assert.equal(h.requests.length, 1);
});

test("local refresh retains applicable source failures while a fresh source lookup replaces them", async () => {
  const h = harness(); h.controller.sync();
  const view = { workId: "local:work", title: "Work", entries: [] };
  h.requests[0].resolve({ ok: true, view, queried: ["wikidata", "tvmaze"], failures: { tvmaze: "permission" } }); await settle();
  h.controller.refresh();
  assert.deepEqual(structuredClone(h.state.glossary.failures), { tvmaze: "permission" }, "warning stays visible during a local refresh");
  h.requests[1].resolve({ ok: true, view, queried: [], failures: {} }); await settle();
  assert.deepEqual(structuredClone(h.state.glossary.failures), { tvmaze: "permission" });
  assert.deepEqual(structuredClone(h.state.glossary.queried), ["wikidata", "tvmaze"]);
  h.state.settings.aiGlossarySources = ["wikidata"]; h.controller.sync();
  h.requests[2].resolve({ ok: true, view, queried: ["wikidata"] }); await settle();
  assert.equal(h.state.glossary.failures, undefined);
});

test("unbound responses distinguish queried sources and all-provider failures", async () => {
  const h = harness(); h.controller.sync();
  h.requests[0].resolve({ ok: false, errorCode: "rate_limit", queried: ["wikidata", "tvmaze"],
    failures: { wikidata: "permission", tvmaze: "rate_limit" } }); await settle();
  assert.equal(h.state.glossary.status, "error");
  assert.equal(h.state.glossary.errorCode, "rate_limit");
  assert.deepEqual(structuredClone(h.state.glossary.queried), ["wikidata", "tvmaze"]);
  assert.deepEqual(structuredClone(h.state.glossary.failures), { wikidata: "permission", tvmaze: "rate_limit" });
});

