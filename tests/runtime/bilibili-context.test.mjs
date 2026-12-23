import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL("../../cases/bilibili/" + name, import.meta.url), "utf8"));
const playerWithSubtitle = (name) => {
  const player = fixture("player.json");
  const subtitle = fixture(name).data;
  player.data.need_login_subtitle = subtitle.need_login_subtitle;
  player.data.subtitle = subtitle.subtitle;
  return player;
};
const { context: contextApi, sender: senderApi } = (await loadModuleGraph({
  modules: {
    context: new URL("../../extension/src/background/bilibili_context.ts", import.meta.url),
    sender: new URL("../../extension/src/background/sender_context.ts", import.meta.url)
  }
})).modules;
const pageUrl = "https://www.bilibili.com/video/BV1TEST00001?p=1";
const contextKey = "bilibili:BV1TEST00001:p:1";
const routePayloads = {
  "/x/player/pagelist": fixture("pagelist.json"),
  "/x/player/v2": fixture("player.json")
};
const jsonResponse = (body, contentType = "application/json") => new Response(JSON.stringify(body), {
  status: 200, headers: { "content-type": contentType }
});

function pagePlayerResult(payload, status = 200) {
  const data = payload?.data;
  const view = data?.view && typeof data.view === "object" ? data.view : data;
  const sourceTracks = Array.isArray(data?.subtitle?.subtitles) ? data.subtitle.subtitles : null;
  return {
    ok: true,
    status,
    apiCode: payload?.code,
    player: payload?.code === 0 ? {
      bvid: view?.bvid,
      aid: view?.aid ?? data?.aid,
      cid: data?.cid ?? view?.cid,
      needLogin: data?.need_login_subtitle,
      subtitles: sourceTracks,
      reportedTrackCount: sourceTracks?.length ?? null,
      trackListComplete: sourceTracks !== null && sourceTracks.length <= 128
    } : null
  };
}

function pagePlayerReader(payloadOverrides = {}, override = null) {
  return async ({ route, cid }) => {
    if (override) return override({ route, cid });
    assert.equal(Number.isSafeInteger(cid), true);
    const payload = payloadOverrides["/x/player/v2"] ?? routePayloads["/x/player/v2"];
    return pagePlayerResult(payload);
  };
}

function fetchFor(payloadOverrides = {}, subtitleBody = null) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    if (url.hostname === "aisubtitle.hdslb.com") return new Response(JSON.stringify(subtitleBody), {
      status: 200, headers: { "content-type": "application/json" }
    });
    const payload = payloadOverrides[url.pathname] ?? routePayloads[url.pathname];
    return payload === undefined ? new Response("", { status: 404 }) : jsonResponse(payload);
  };
  return { fetchImpl, calls };
}

test("ordinary BV route identity includes p and rejects malformed or privileged URLs", () => {
  const route = contextApi.parsePlaybackUrl(pageUrl);
  assert.equal(route.contextKey, contextKey);
  assert.equal(route.page, 1);
  assert.equal(contextApi.parsePlaybackUrl("https://www.bilibili.com/video/BV1TEST00001?p=2").contextKey,
    "bilibili:BV1TEST00001:p:2");
  for (const url of [
    "https://www.bilibili.com/video/BV1TEST00001?p=1&p=2",
    "https://www.bilibili.com/video/BV1TEST00001?p=0",
    "https://user@www.bilibili.com/video/BV1TEST00001",
    "https://www.bilibili.com:444/video/BV1TEST00001",
    "http://www.bilibili.com/video/BV1TEST00001",
    "https://www.bilibili.com/bangumi/play/ep1"
  ]) assert.equal(contextApi.parsePlaybackUrl(url), null, url);
  assert.equal(contextApi.routeMatches(pageUrl, "bilibili:BV1TEST00001:p:2"), false);
});

test("locale-prefixed playback URLs resolve to the same background route identity", () => {
  const canonical = contextApi.parsePlaybackUrl(pageUrl);
  for (const url of [
    "https://www.bilibili.com/ja/video/BV1TEST00001?p=1",
    "https://www.bilibili.com/zh-Hans/video/BV1TEST00001/?p=1",
    "https://bilibili.com/video/BV1TEST00001?p=1"
  ]) {
    const route = contextApi.parsePlaybackUrl(url);
    assert.equal(route?.contextKey, canonical.contextKey, url);
    assert.equal(route?.videoId, canonical.videoId, url);
    assert.equal(route?.page, canonical.page, url);
  }
  const av = contextApi.parsePlaybackUrl("https://www.bilibili.com/en/video/av123");
  assert.equal(av?.contextKey, "bilibili:av123:p:1");
  assert.equal(av?.videoKind, "aid");
  assert.equal(contextApi.parsePlaybackUrl("https://www.bilibili.com/zh-Hans/video/BV1TEST00001/?p=2")?.contextKey,
    "bilibili:BV1TEST00001:p:2");
  assert.equal(contextApi.routeMatches("https://www.bilibili.com/ja/video/BV1TEST00001?p=1", contextKey), true,
    "the worker fence compares canonical identity, not the locale prefix");
  for (const url of [
    "https://www.bilibili.com/foo/bar/video/BV1TEST00001",
    "https://www.bilibili.com/JA/video/BV1TEST00001",
    "https://www.bilibili.com/zh-Hans-xx-yy/video/BV1TEST00001",
    "https://www.bilibili.com/ja/"
  ]) assert.equal(contextApi.parsePlaybackUrl(url), null, url);
});

test("locale prefixes preserve the verified media identity for each selected page", async () => {
  for (const page of [1, 2]) {
    const player = fixture("player.json");
    const cid = page === 1 ? 99887766 : 99887767;
    player.data.cid = cid;
    const overrides = { "/x/player/v2": player };
    const service = contextApi.createService({ fetchImpl: fetchFor(overrides).fetchImpl });
    const reader = pagePlayerReader(overrides);
    const key = "bilibili:BV1TEST00001:p:" + page;
    const canonical = await service.resolve(
      "https://www.bilibili.com/video/BV1TEST00001?p=" + page, key, reader
    );
    const localized = await service.resolve(
      "https://bilibili.com/zh-Hans/video/BV1TEST00001/?p=" + page, key, reader
    );
    assert.equal(canonical.ok, true);
    assert.equal(localized.ok, true);
    assert.equal(localized.contextKey, canonical.contextKey);
    assert.equal(localized.mediaId, "bilibili:BV1TEST00001:" + cid);
    assert.equal(localized.mediaId, canonical.mediaId);
    assert.equal(localized.watchId, canonical.watchId);
    assert.equal(localized.cid, canonical.cid);
    assert.equal(localized.page, page);
  }
});

test("worker binds selected cid to pagelist and reads track state from the verified player snapshot", async () => {
  const { fetchImpl, calls } = fetchFor();
  const service = contextApi.createService({ fetchImpl });
  const result = await service.resolve(pageUrl, contextKey, pagePlayerReader());
  assert.equal(result.ok, true);
  assert.equal(result.mediaId, "bilibili:BV1TEST00001:99887766");
  assert.equal(result.availability, "none");
  assert.deepEqual(JSON.parse(JSON.stringify(result.readDiagnostic)), {
    stage: "tracks", reason: "none", httpStatus: 200
  });
  assert.deepEqual(calls.map(({ url }) => [url.origin, url.pathname]), [
    ["https://api.bilibili.com", "/x/player/pagelist"]
  ]);
  assert.equal(calls[0].url.searchParams.get("bvid"), "BV1TEST00001");
  assert.deepEqual(calls.map(({ options }) => options.credentials), ["omit"]);

  const restrictedPayload = { "/x/player/v2": playerWithSubtitle("subtitle-restricted.json") };
  const restricted = contextApi.createService({ fetchImpl: fetchFor(restrictedPayload).fetchImpl });
  const restrictedResult = await restricted.resolve(pageUrl, contextKey, pagePlayerReader(restrictedPayload));
  assert.equal(restrictedResult.availability, "unread");
  assert.equal(restrictedResult.tracksUnread, true);

  const noPlayerFlag = playerWithSubtitle("subtitle-empty.json");
  delete noPlayerFlag.data.need_login_subtitle;
  const unknownPayload = {
    "/x/player/v2": noPlayerFlag,
  };
  const unknown = contextApi.createService({ fetchImpl: fetchFor(unknownPayload).fetchImpl });
  assert.equal((await unknown.resolve(pageUrl, contextKey, pagePlayerReader(unknownPayload))).availability, "unread");
});

test("worker retains verified media identity when player metadata has no readable subtitle array", async () => {
  const player = fixture("player.json");
  delete player.data.subtitle;
  const overrides = { "/x/player/v2": player };
  const service = contextApi.createService({ fetchImpl: fetchFor(overrides).fetchImpl });
  const result = await service.resolve(pageUrl, contextKey, pagePlayerReader(overrides));
  assert.equal(result.ok, true);
  assert.equal(result.mediaId, "bilibili:BV1TEST00001:99887766");
  assert.equal(result.availability, "unread");
  assert.deepEqual(JSON.parse(JSON.stringify(result.readDiagnostic)), {
    stage: "tracks", reason: "list_unreadable", httpStatus: 200
  });
});

test("Bilibili unread reports expose only a finite read reason and HTTP status", async () => {
  const restrictedPayload = { "/x/player/v2": playerWithSubtitle("subtitle-restricted.json") };
  const restricted = contextApi.createService({ fetchImpl: fetchFor(restrictedPayload).fetchImpl });
  const restrictedResult = await restricted.resolve(pageUrl, contextKey, pagePlayerReader(restrictedPayload));
  assert.equal(restrictedResult.availability, "unread");
  assert.deepEqual(JSON.parse(JSON.stringify(restrictedResult.readDiagnostic)), {
    stage: "tracks", reason: "login_required", httpStatus: 200
  });
  assert.equal(JSON.stringify(restrictedResult.readDiagnostic).includes("subtitle_url"), false);

  const rejected = contextApi.createService({ fetchImpl: fetchFor().fetchImpl });
  const rejectedResult = await rejected.resolve(pageUrl, contextKey, pagePlayerReader({}, async () => ({
    ok: false, status: 403, reason: "http_error", responseBody: "private body must never enter diagnostics"
  })));
  assert.deepEqual(JSON.parse(JSON.stringify(rejectedResult.readDiagnostic)), {
    stage: "player", reason: "http_error", httpStatus: 403
  });
  assert.equal(JSON.stringify(rejectedResult.readDiagnostic).includes("private body"), false);

  const unavailable = contextApi.createService({ fetchImpl: fetchFor().fetchImpl });
  const unavailableResult = await unavailable.resolve(pageUrl, contextKey, pagePlayerReader({}, async () => {
    throw new Error("session cookie secret");
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(unavailableResult.readDiagnostic)), {
    stage: "player", reason: "request_failed"
  });
  assert.equal(JSON.stringify(unavailableResult.readDiagnostic).includes("session cookie"), false);

  const unrecognized = playerWithSubtitle("subtitle-available.json");
  unrecognized.data.subtitle.subtitles[0].id_str = "invalid/id";
  const unrecognizedOverrides = { "/x/player/v2": unrecognized };
  const unrecognizedService = contextApi.createService({ fetchImpl: fetchFor(unrecognizedOverrides).fetchImpl });
  const unrecognizedResult = await unrecognizedService.resolve(pageUrl, contextKey, pagePlayerReader(unrecognizedOverrides));
  assert.equal(unrecognizedResult.availability, "unread", "an unrecognized nonempty list is not evidence of no tracks");
  assert.deepEqual(JSON.parse(JSON.stringify(unrecognizedResult.readDiagnostic)), {
    stage: "tracks", reason: "tracks_unrecognized", httpStatus: 200
  });

  const badCdn = playerWithSubtitle("subtitle-available.json");
  badCdn.data.subtitle.subtitles[0].subtitle_url = "https://evil.example/subtitle.json";
  const badCdnOverrides = { "/x/player/v2": badCdn };
  const badCdnService = contextApi.createService({ fetchImpl: fetchFor(badCdnOverrides).fetchImpl });
  const badCdnResult = await badCdnService.resolve(pageUrl, contextKey, pagePlayerReader(badCdnOverrides));
  assert.equal(badCdnResult.availability, "unread", "a nonempty list whose URLs all fail the exact CDN allowlist cannot become none");
  assert.equal(badCdnResult.readDiagnostic.reason, "tracks_unrecognized");
});

test("worker fails closed for context, pagelist and player identity mismatches even when a wrong cid is echoed", async () => {
  const { fetchImpl, calls } = fetchFor();
  const service = contextApi.createService({ fetchImpl });
  assert.equal((await service.resolve(pageUrl, "bilibili:BV1TEST00001:p:2")).errorCode, "context_mismatch");
  assert.equal(calls.length, 0);

  const wrongPageService = contextApi.createService({ fetchImpl: fetchFor({
    "/x/player/pagelist": { code: 0, data: [{ page: 2, cid: 99887767 }] }
  }).fetchImpl });
  assert.equal((await wrongPageService.resolve(pageUrl, contextKey, pagePlayerReader())).errorCode, "page_unavailable");

  const wrongCid = fixture("player.json");
  wrongCid.data.cid = 77665544;
  const wrongCidOverrides = { "/x/player/v2": wrongCid };
  const wrongPlayerService = contextApi.createService({ fetchImpl: fetchFor(wrongCidOverrides).fetchImpl });
  assert.equal((await wrongPlayerService.resolve(pageUrl, contextKey, pagePlayerReader(wrongCidOverrides))).errorCode, "player_unreadable");

  const wrongVideo = fixture("player.json");
  wrongVideo.data.bvid = "BV1OTHER00001";
  const wrongVideoOverrides = { "/x/player/v2": wrongVideo };
  const wrongVideoService = contextApi.createService({ fetchImpl: fetchFor(wrongVideoOverrides).fetchImpl });
  const wrongVideoResult = await wrongVideoService.resolve(pageUrl, contextKey, pagePlayerReader(wrongVideoOverrides));
  assert.equal(wrongVideoResult.errorCode, "player_unreadable");
  assert.deepEqual(JSON.parse(JSON.stringify(wrongVideoResult.readDiagnostic)), {
    stage: "player", reason: "identity_mismatch", httpStatus: 200
  });
});

test("track fetch re-resolves current metadata once and accepts only the exact observed CDN host", async () => {
  const trackList = playerWithSubtitle("subtitle-available.json");
  const { fetchImpl, calls } = fetchFor({ "/x/player/v2": trackList }, fixture("subtitle-body.json"));
  const service = contextApi.createService({ fetchImpl });
  const body = await service.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:101:en:u-u", pagePlayerReader({ "/x/player/v2": trackList }));
  assert.equal(body.ok, true);
  assert.match(body.text, /Synthetic line one/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.pathname, "/x/player/pagelist");
  assert.equal(calls.at(-1).url.hostname, "aisubtitle.hdslb.com");
  assert.equal(calls.at(-1).options.credentials, "omit");
  assert.equal(calls.at(-1).options.redirect, "error");

  for (const value of [
    "http://aisubtitle.hdslb.com/subtitle.json",
    "https://user@aisubtitle.hdslb.com/subtitle.json",
    "https://aisubtitle.hdslb.com:444/subtitle.json",
    "https://evil.example/subtitle.json"
  ]) assert.equal(contextApi.normalizeSubtitleUrl(value), null, value);
  assert.equal(contextApi.normalizeSubtitleUrl("//aisubtitle.hdslb.com/synthetic/path/subtitle.json")?.href,
    "https://aisubtitle.hdslb.com/synthetic/path/subtitle.json");
  assert.equal(contextApi.normalizeSubtitleUrl("//evil.example/subtitle.json"), null);
});

test("production CDN path must contain the verified aid+cid prefix and a 32-hex suffix", async () => {
  const productionPath = (aid, cid, suffix = "0123456789abcdef0123456789abcdef") =>
    `//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/${aid}${cid}${suffix}`;
  const valid = playerWithSubtitle("subtitle-available.json");
  valid.data.subtitle.subtitles[0].subtitle_url = productionPath(987654321, 99887766);
  const validOverrides = { "/x/player/v2": valid };
  const validResult = await contextApi.createService({ fetchImpl: fetchFor(validOverrides).fetchImpl })
    .resolve(pageUrl, contextKey, pagePlayerReader(validOverrides));
  assert.equal(validResult.ok, true);
  assert.equal(validResult.availability, "available");
  assert.equal(validResult.tracks.length, 1);

  for (const path of [
    productionPath(987654322, 99887766),
    productionPath(987654321, 11223344),
    productionPath(987654321, 99887766, "not-a-32-hex-suffix"),
    "//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/987654321/99887766/track.json"
  ]) {
    const wrongVideo = playerWithSubtitle("subtitle-available.json");
    wrongVideo.data.subtitle.subtitles[0].subtitle_url = path;
    const overrides = { "/x/player/v2": wrongVideo };
    const result = await contextApi.createService({ fetchImpl: fetchFor(overrides).fetchImpl })
      .resolve(pageUrl, contextKey, pagePlayerReader(overrides));
    assert.equal(result.ok, true);
    assert.equal(result.availability, "unread", path);
    assert.equal(result.tracks.length, 0, path);
    assert.equal(result.readDiagnostic.reason, "tracks_unrecognized", path);
  }

  assert.equal(contextApi.normalizeSubtitleUrl(
    "//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/98765432199887766/track.json", 987654321, 99887766), null,
  "unobserved segmented production layouts fail closed");
});

test("a truncated native track snapshot remains unread and cannot authorize a cue download", async () => {
  const player = playerWithSubtitle("subtitle-available.json");
  const template = player.data.subtitle.subtitles[0];
  player.data.subtitle.subtitles = Array.from({ length: 129 }, (_, index) => ({
    ...template,
    id: 1000 + index,
    subtitle_url: `//aisubtitle.hdslb.com/synthetic/track-${index}`
  }));
  const overrides = { "/x/player/v2": player };
  const { fetchImpl, calls } = fetchFor(overrides, fixture("subtitle-body.json"));
  const service = contextApi.createService({ fetchImpl });
  const requestPagePlayer = pagePlayerReader(overrides);
  const resolved = await service.resolve(pageUrl, contextKey, requestPagePlayer);
  assert.equal(resolved.availability, "unread");
  assert.equal(resolved.tracks.length, 0);
  assert.equal(resolved.readDiagnostic.reason, "list_unreadable");

  const body = await service.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:101:en:u-u", requestPagePlayer);
  assert.equal(body.ok, false);
  assert.equal(body.errorCode, "tracks_unreadable");
  assert.equal(body.readDiagnostic.reason, "list_unreadable");
  assert.equal(calls.some(({ url }) => url.hostname === "aisubtitle.hdslb.com"), false);
});

test("track fetch rejects a changed ID instead of guessing from language and source", async () => {
  const current = playerWithSubtitle("subtitle-available.json");
  const selected = current.data.subtitle.subtitles[0];
  Object.assign(selected, {
    id: 1597251902972754176,
    id_str: "1597251902972754176",
    lan: "ai-zh",
    lan_doc: "中文",
    ai_type: 0,
    type: 1,
    subtitle_url: "//aisubtitle.hdslb.com/synthetic/current-track?token=fresh"
  });
  current.data.subtitle.subtitles.push(
    { ...selected, id: 201, id_str: "201", lan: "zh", subtitle_url: "//aisubtitle.hdslb.com/synthetic/manual" },
    { ...selected, id: 202, id_str: "202", type: 0, subtitle_url: "//aisubtitle.hdslb.com/synthetic/other-source" }
  );
  const overrides = { "/x/player/v2": current };
  const { fetchImpl, calls } = fetchFor(overrides, fixture("subtitle-body.json"));
  const service = contextApi.createService({ fetchImpl });
  const result = await service.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:1602244298525398016:ai-zh:0-1", pagePlayerReader(overrides));

  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "track_unavailable");
  assert.equal(calls.some(({ url }) => url.hostname === "aisubtitle.hdslb.com"), false);
});

test("track fetch requires an exact key and rejects duplicate or changed identities", async () => {
  const requestedKey = "bilibili:1602244298525398016:ai-zh:0-1";
  const makeRow = (id, overrides = {}) => ({
    id,
    id_str: String(id),
    lan: "ai-zh",
    lan_doc: "中文",
    ai_type: 0,
    type: 1,
    subtitle_url: `//aisubtitle.hdslb.com/synthetic/${id}`,
    ...overrides
  });
  const exact = playerWithSubtitle("subtitle-available.json");
  exact.data.subtitle.subtitles = [makeRow("1602244298525398016"), makeRow("1597251902972754176")];
  const exactOverrides = { "/x/player/v2": exact };
  const exactFetch = fetchFor(exactOverrides, fixture("subtitle-body.json"));
  const exactResult = await contextApi.createService({ fetchImpl: exactFetch.fetchImpl }).fetchTrack(
    pageUrl, contextKey, "bilibili:BV1TEST00001:99887766", requestedKey, pagePlayerReader(exactOverrides));
  assert.equal(exactResult.ok, true);
  assert.equal(exactFetch.calls.at(-1).url.pathname, "/synthetic/1602244298525398016");

  const rejectedLists = [
    [makeRow("101"), makeRow("102")],
    [makeRow("106"), makeRow("106"), makeRow("107")],
    [makeRow("1602244298525398016"), makeRow("1602244298525398016"), makeRow("108")],
    [makeRow("103", { lan: "zh" })],
    [makeRow("104", { type: 0 })],
    [makeRow("105", { type: undefined })]
  ];
  for (const rows of rejectedLists) {
    const list = playerWithSubtitle("subtitle-available.json");
    list.data.subtitle.subtitles = rows;
    const overrides = { "/x/player/v2": list };
    const { fetchImpl, calls } = fetchFor(overrides, fixture("subtitle-body.json"));
    const result = await contextApi.createService({ fetchImpl }).fetchTrack(pageUrl, contextKey,
      "bilibili:BV1TEST00001:99887766", requestedKey, pagePlayerReader(overrides));
    assert.equal(result.errorCode, "track_unavailable");
    assert.equal(result.readDiagnostic.reason, "track_unavailable");
    assert.equal(calls.some(({ url }) => url.hostname === "aisubtitle.hdslb.com"), false);
  }
});

test("Bilibili body failures expose only a bounded stage, reason and optional HTTP status", async () => {
  const trackList = playerWithSubtitle("subtitle-available.json");
  const overrides = { "/x/player/v2": trackList };
  const playerFailure = contextApi.createService({ fetchImpl: fetchFor(overrides).fetchImpl });
  const failedPlayer = await playerFailure.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:101:en:u-u", pagePlayerReader(overrides, async () => ({
      ok: false, status: 401, reason: "http_error", response: "private response text"
    })));
  assert.deepEqual(JSON.parse(JSON.stringify(failedPlayer.readDiagnostic)), {
    stage: "player", reason: "http_error", httpStatus: 401
  });
  assert.equal(JSON.stringify(failedPlayer).includes("private response text"), false);

  const cdnService = contextApi.createService({ fetchImpl: async (input) => {
    const url = new URL(input);
    if (url.pathname === "/x/player/pagelist") return jsonResponse(routePayloads[url.pathname]);
    if (url.hostname === "aisubtitle.hdslb.com") return new Response("", { status: 403 });
    throw new Error("unexpected URL");
  } });
  const deniedBody = await cdnService.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:101:en:u-u", pagePlayerReader(overrides));
  assert.deepEqual(JSON.parse(JSON.stringify(deniedBody.readDiagnostic)), {
    stage: "subtitle", reason: "http_error", httpStatus: 403
  });

  const blockedService = contextApi.createService({ fetchImpl: async (input) => {
    const url = new URL(input);
    if (url.pathname === "/x/player/pagelist") return jsonResponse(routePayloads[url.pathname]);
    throw new Error("private browser/network detail");
  } });
  const blockedBody = await blockedService.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:101:en:u-u", pagePlayerReader(overrides));
  assert.deepEqual(JSON.parse(JSON.stringify(blockedBody.readDiagnostic)), {
    stage: "subtitle", reason: "request_failed"
  });
  assert.equal(JSON.stringify(blockedBody).includes("private browser/network detail"), false);

  const missingTrack = await cdnService.fetchTrack(pageUrl, contextKey, "bilibili:BV1TEST00001:99887766",
    "bilibili:999:en:u-u", pagePlayerReader(overrides));
  assert.deepEqual(JSON.parse(JSON.stringify(missingTrack.readDiagnostic)), {
    stage: "tracks", reason: "track_unavailable", httpStatus: 200,
    trackLookup: {
      source: "native-wbi",
      requestedTrackKey: "bilibili:999:en:u-u",
      availableTrackCount: 1,
      availableTrackKeys: ["bilibili:101:en:u-u"]
    }
  });
  assert.equal(JSON.stringify(missingTrack.readDiagnostic).includes("subtitle_url"), false);
});

test("readable tracks remain available without a login flag and duplicate track identities are omitted", async () => {
  const list = playerWithSubtitle("subtitle-available.json");
  delete list.data.need_login_subtitle;
  const listOverrides = { "/x/player/v2": list };
  const service = contextApi.createService({ fetchImpl: fetchFor(listOverrides).fetchImpl });
  const result = await service.resolve(pageUrl, contextKey, pagePlayerReader(listOverrides));
  assert.equal(result.availability, "available");
  assert.deepEqual(JSON.parse(JSON.stringify(result.readDiagnostic)), {
    stage: "tracks", reason: "available", httpStatus: 200
  });
  assert.equal(Object.hasOwn(result.tracks[0], "url"), false);

  const separateLanguages = playerWithSubtitle("subtitle-available.json");
  separateLanguages.data.subtitle.subtitles.push({ ...separateLanguages.data.subtitle.subtitles[0], lan: "fr", lan_doc: "French" });
  const separateOverrides = { "/x/player/v2": separateLanguages };
  const twoTracks = contextApi.createService({ fetchImpl: fetchFor(separateOverrides).fetchImpl });
  assert.deepEqual(JSON.parse(JSON.stringify(
    (await twoTracks.resolve(pageUrl, contextKey, pagePlayerReader(separateOverrides))).tracks.map(({ key }) => key)
  )), [
    "bilibili:101:en:u-u", "bilibili:101:fr:u-u"
  ]);

  const aiJapanese = playerWithSubtitle("subtitle-available.json");
  aiJapanese.data.subtitle.subtitles[0].lan = "ai-ja";
  const japaneseOverrides = { "/x/player/v2": aiJapanese };
  const japanese = contextApi.createService({ fetchImpl: fetchFor(japaneseOverrides).fetchImpl });
  assert.equal((await japanese.resolve(pageUrl, contextKey, pagePlayerReader(japaneseOverrides))).tracks[0].language, "ja");

  separateLanguages.data.subtitle.subtitles.push({ ...separateLanguages.data.subtitle.subtitles[0] });
  const duplicateRows = contextApi.createService({ fetchImpl: fetchFor(separateOverrides).fetchImpl });
  assert.deepEqual(JSON.parse(JSON.stringify(
    (await duplicateRows.resolve(pageUrl, contextKey, pagePlayerReader(separateOverrides))).tracks.map(({ key }) => key)
  )), [
    "bilibili:101:fr:u-u"
  ]);
});

test("identical route requests share one bounded fetch chain and a stalled body is aborted", async () => {
  const { fetchImpl, calls } = fetchFor();
  let pagePlayerCalls = 0;
  const delayedFetch = async (input, options) => {
    calls.push({ url: new URL(input), options });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const payload = routePayloads[new URL(input).pathname];
    return jsonResponse(payload);
  };
  const service = contextApi.createService({ fetchImpl: delayedFetch, requestTimeoutMs: 1000 });
  const requestPagePlayer = async () => {
    pagePlayerCalls++;
    await new Promise((resolve) => setTimeout(resolve, 2));
    return pagePlayerResult(routePayloads["/x/player/v2"]);
  };
  const [left, right] = await Promise.all([
    service.resolve(pageUrl, contextKey, requestPagePlayer),
    service.resolve(pageUrl, contextKey, requestPagePlayer)
  ]);
  assert.equal(left.mediaId, "bilibili:BV1TEST00001:99887766");
  assert.equal(left.mediaId, right.mediaId);
  assert.equal(calls.length, 1);
  assert.equal(pagePlayerCalls, 1);

  let aborted = false;
  const stalledBody = {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    text: () => new Promise((_resolve, reject) => {
      // 模拟响应头已到但正文流挂起；超时必须仍持有同一个 AbortSignal。
      const signal = currentSignal;
      signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true });
    })
  };
  let currentSignal;
  const timeoutService = contextApi.createService({
    requestTimeoutMs: 5,
    fetchImpl: async (_input, options) => { currentSignal = options.signal; return stalledBody; }
  });
  const timeoutResult = await timeoutService.resolve(pageUrl, contextKey, pagePlayerReader());
  assert.equal(timeoutResult.ok, false);
  assert.equal(timeoutResult.errorCode, "api_unavailable");
  assert.equal(aborted, true);
});

test("AV route uses its route aid and still emits canonical bvid/cid identity", async () => {
  const url = "https://www.bilibili.com/video/av987654321?p=2";
  const key = "bilibili:av987654321:p:2";
  const pagelist = { code: 0, data: [{ page: 2, cid: 99887767 }] };
  const player = { code: 0, data: { aid: 987654321, bvid: "BV1TEST00001", cid: 99887767 } };
  const subtitle = { code: 0, data: { need_login_subtitle: false, subtitle: { subtitles: [] } } };
  const overrides = {
    "/x/player/pagelist": pagelist,
    "/x/player/v2": { ...player, data: { ...player.data, ...subtitle.data } }
  };
  const service = contextApi.createService({ fetchImpl: fetchFor(overrides).fetchImpl });
  assert.equal((await service.resolve(url, key, pagePlayerReader(overrides))).mediaId, "bilibili:BV1TEST00001:99887767");
});

function senderHarness(rewrittenUrl) {
  let liveUrl = pageUrl;
  const payload = playerWithSubtitle("subtitle-available.json");
  const service = contextApi.createService({
    fetchImpl: fetchFor({}, { body: [{ from: 0, to: 1, content: "synthetic subtitle" }] }).fetchImpl
  });
  const runtime = {
    runtime: { id: "extension-id", lastError: null },
    tabs: {
      async get() { return { url: liveUrl }; },
      async sendMessage(_tabId, message, options) {
        assert.equal(options.frameId, 0);
        liveUrl = rewrittenUrl;
        return {
          ...pagePlayerResult(payload),
          requestId: message.requestId,
          contextKey: message.contextKey
        };
      }
    }
  };
  const sender = { id: "extension-id", frameId: 0, url: pageUrl, tab: { id: 7, url: pageUrl } };
  return { sender, context: senderApi.createSenderContext({ runtime, bilibiliService: service }) };
}

test("sender accepts tracking query rewrites through context, subtitle and annotation reads", async () => {
  vi.useFakeTimers();
  try {
    const rewritten = pageUrl + "&vd_source=synthetic&spm_id_from=333.788.videopod.episodes";
    const lookup = senderHarness(rewritten);
    const result = await lookup.context.getBilibiliContext({ contextKey }, lookup.sender);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.mediaId, "bilibili:BV1TEST00001:99887766");
    assert.equal(result.tracks[0].key, "bilibili:101:en:u-u");

    const download = senderHarness(rewritten);
    const body = await download.context.fetchBilibiliSubtitle({
      contextKey, mediaId: result.mediaId, trackKey: result.tracks[0].key
    }, download.sender);
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(JSON.parse(body.text).body[0].content, "synthetic subtitle");

    const annotation = senderHarness(rewritten);
    const verified = await annotation.context.verifyJapaneseAnnotationContext(annotation.sender, contextKey);
    assert.equal(verified?.mediaId, result.mediaId);
    assert.equal(verified?.contextKey, contextKey);
  } finally {
    vi.useRealTimers();
  }
});

test("sender rejects actual part or video changes while reading native player metadata", async () => {
  vi.useFakeTimers();
  try {
    for (const rewritten of [
      "https://www.bilibili.com/video/BV1TEST00001?p=2",
      "https://www.bilibili.com/video/BV1NEXT00002?p=1"
    ]) {
      const lookup = senderHarness(rewritten);
      const result = await lookup.context.getBilibiliContext({ contextKey }, lookup.sender);
      assert.equal(result.ok, false, rewritten);
      assert.equal(result.readDiagnostic.reason, "page_changed");
      const annotation = senderHarness(rewritten);
      assert.equal(await annotation.context.verifyJapaneseAnnotationContext(annotation.sender, contextKey), null);
    }
  } finally {
    vi.useRealTimers();
  }
});
