import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

// 桥在主世界安装时改写 window/JSON/XHR；adapter 侧只用到 normalizeTracks。
const bridgeGraph = await prepareModuleGraph({
  modules: {
    bridge: new URL("../../extension/src/page/netflix-page-bridge.ts", import.meta.url),
    adapter: new URL("../../extension/src/content/netflixAdapter.ts", import.meta.url),
    limits: new URL("../../extension/src/ingestLimits.ts", import.meta.url)
  },
  stubs: [{ specifier: /^wxt\/utils\/inject-script$/, code: "export async function injectScript() { return { script: {} }; }\n" }]
});

function createBridge({ netflix, fetchImpl } = {}) {
  const messages = [];
  const fetches = [];
  const listeners = new Map();
  class FakeXHR {
    addEventListener(type, listener) {
      listeners.set(`xhr:${type}`, listener);
    }
    open(method, url) {
      this.url = url;
    }
    send() {}
  }
  const pageWindow = {
    location: { origin: "https://www.netflix.com", href: "https://www.netflix.com/watch/42", pathname: "/watch/42" },
    fetch: async (...args) => {
      fetches.push(args);
      if (fetchImpl) return fetchImpl(...args);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "text/vtt" },
        clone() {
          return this;
        },
        text: async () => "WEBVTT"
      };
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
    postMessage(message, origin) {
      messages.push({ message, origin });
    },
    __BilayerBridgeInstalled: false,
    ...(netflix ? { netflix } : {})
  };
  // 主世界的 JSON 观察器改写 JSON.parse：给它一个可观察的宿主对象，等价于页面自身的 JSON 全局。
  const observableJson = { parse: (...args) => JSON.parse(...args), stringify: (...args) => JSON.stringify(...args) };
  const { modules, context } = bridgeGraph.run({
    window: pageWindow,
    location: pageWindow.location,
    XMLHttpRequest: FakeXHR,
    performance: { getEntriesByType: () => [] },
    JSON: observableJson,
    fetch: pageWindow.fetch,
    setInterval() {
      return 1;
    }
  });
  modules.bridge.installNetflixPageBridge();
  return { context, messages, listeners, fetches, adapter: modules.adapter, limits: modules.limits };
}

test("bridge exposes only normalized manifest track facts and allowlisted HTTPS URLs", () => {
  const { context, messages } = createBridge();
  // 桥把主世界的 JSON.parse 换成了观察器；这里以同一份上下文调用，等价于页面自身解析 manifest。
  context.JSON.parse(
    JSON.stringify({
      result: {
        movieId: "movie-42",
        timedtexttracks: [
          {
            trackId: "en;1",
            bcp47: "en",
            languageDescription: "English",
            rawTrackType: "SUBTITLES",
            downloadables: {
              webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/text/en.vtt?sig=private" }, accessToken: "must-not-cross" },
              untrusted: { urls: [{ url: "https://attacker.example/steal" }] }
            },
            credential: "page-secret",
            accountState: { profile: "private" }
          }
        ],
        accessToken: "manifest-secret",
        profile: { email: "person@example.test" }
      }
    })
  );

  const bridgeMessage = messages.find(({ message }) => message.source === "bilayer-bridge");
  assert.ok(bridgeMessage);
  assert.equal(bridgeMessage.message.url, undefined, "resource query strings must not cross the bridge");
  assert.deepEqual(JSON.parse(JSON.stringify(bridgeMessage.message.payload)), {
    source: "manifest",
    movieId: "movie-42",
    timedtexttracks: [
      {
        trackId: "en;1",
        bcp47: "en",
        languageDescription: "English",
        rawTrackType: "SUBTITLES",
        downloadables: {
          webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/text/en.vtt?sig=private" } }
        }
      }
    ]
  });
  assert.equal(JSON.stringify(bridgeMessage.message).includes("page-secret"), false);
  assert.equal(JSON.stringify(bridgeMessage.message).includes("manifest-secret"), false);
  assert.equal(JSON.stringify(bridgeMessage.message).includes("person@example.test"), false);
});

test("player API bridge keeps direct subtitle URLs after sanitizing track metadata", () => {
  const playableTrack = {
    trackId: "en;1",
    bcp47: "en",
    languageDescription: "English",
    rawTrackType: "SUBTITLES",
    downloadables: {
      webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/text/en.vtt" }, secret: "strip-me" }
    },
    credential: "strip-this-too"
  };
  const player = {
    getTimedTextTrackList: () => [playableTrack],
    getTimedTextTrack: () => playableTrack,
    getMovieId: () => "movie-42"
  };
  const api = {
    videoPlayer: {
      getAllPlayerSessionIds: () => ["session"],
      getVideoPlayerBySessionId: () => player
    }
  };
  const netflix = {
    appContext: { state: { playerApp: { getAPI: () => api, getState: () => ({}) } } }
  };
  const { adapter: netflixAdapter, messages } = createBridge({ netflix });
  const playerMessage = messages.find(({ message }) => message.source === "bilayer-bridge" && message.payload?.playerApi === true);
  assert.ok(playerMessage);

  const tracks = netflixAdapter.normalizeTracks(playerMessage.message.payload);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].url, undefined);
  assert.equal(tracks[0].format, "text");
  assert.equal(JSON.stringify(playerMessage.message).includes("strip-me"), false);
  assert.equal(JSON.stringify(playerMessage.message).includes("strip-this-too"), false);
});

test("Netflix hiding never changes native selection and external Off is reported", () => {
  const ja = { trackId: "ja;1", bcp47: "ja", languageDescription: "日本語" };
  const fr = { trackId: "fr;1", bcp47: "fr", languageDescription: "Français" };
  const off = { trackId: "off", isNoneTrack: true };
  let current = ja;
  let movieId = "42";
  const transitions = [];
  const player = {
    getTimedTextTrackList: () => [off, ja, fr],
    getTimedTextTrack: () => current,
    getMovieId: () => movieId,
    setTimedTextTrack(track) {
      transitions.push(track?.trackId);
      current = track;
    }
  };
  const api = { videoPlayer: { getAllPlayerSessionIds: () => ["session"], getVideoPlayerBySessionId: () => player } };
  const { context, messages, listeners } = createBridge({ netflix: { appContext: { state: { playerApp: { getAPI: () => api } } } } });
  const send = (data) =>
    listeners.get("message")({
      source: context.window,
      origin: context.window.location.origin,
      data: { source: "bilayer-bridge", ...data }
    });
  const reportedTrack = () => messages.findLast(({ message }) => message.payload?.playerApi)?.message.payload.activeTrack?.trackId;
  send({ type: "set-native-subtitles-hidden", hidden: true });
  assert.deepEqual(transitions, []);
  send({ type: "query-player-tracks" });
  assert.equal(reportedTrack(), "ja;1");
  current = fr;
  send({ type: "query-player-tracks" });
  assert.equal(reportedTrack(), "fr;1", "an actual user subtitle change remains observable");
  movieId = "43";
  current = off;
  send({ type: "query-player-tracks" });
  assert.notEqual(reportedTrack(), "fr;1", "a new movie cannot inherit the previous movie's selection");
});

test("Netflix subtitle download restores the actual original selection", async () => {
  const ja = { trackId: "ja;1", bcp47: "ja", languageDescription: "日本語" };
  const fr = { trackId: "fr;1", bcp47: "fr", languageDescription: "Français" };
  const off = { trackId: "off", isNoneTrack: true };
  const repository = {};
  let current = ja;
  const player = {
    getTimedTextTrackList: () => [off, ja, fr],
    getTimedTextTrack: () => current,
    getMovieId: () => "42",
    setTimedTextTrack(track) {
      current = track;
      if (track === fr)
        repository.download = { type: "timedtext", trackId: fr.trackId, urls: [{ url: "https://assets.nflxvideo.net/fr.vtt" }] };
    }
  };
  const api = { videoPlayer: { getAllPlayerSessionIds: () => ["session"], getVideoPlayerBySessionId: () => player } };
  const getState = () => ({ videoPlayer: { cadmiumPlayerRepository: { playersById: { session: repository } } } });
  const { context, messages, listeners } = createBridge({
    netflix: { appContext: { state: { playerApp: { getAPI: () => api, getState } } } }
  });
  const send = (data) =>
    listeners.get("message")({
      source: context.window,
      origin: context.window.location.origin,
      data: { source: "bilayer-bridge", movieId: "42", path: "/watch/42", ...data }
    });
  send({ type: "set-native-subtitles-hidden", hidden: true });
  send({ type: "resolve-track-url", requestId: "download-fr", trackId: fr.trackId, language: "fr" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.find(({ message }) => message.requestId === "download-fr")?.message.ok, true);
  assert.equal(current, ja, "download restores the actual original track even while rendering is hidden");
  send({ type: "query-player-tracks" });
  assert.equal(messages.findLast(({ message }) => message.payload?.playerApi)?.message.payload.activeTrack.trackId, ja.trackId);
});

test("Netflix subtitle download omits credentials and rejects redirects", async () => {
  const { context, listeners, fetches } = createBridge();
  listeners.get("message")({
    source: context.window,
    origin: context.window.location.origin,
    data: {
      source: "bilayer-bridge",
      type: "load-subtitle",
      requestId: "subtitle-1",
      url: "https://assets.nflxvideo.net/ja.vtt"
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetches[0][1].credentials, "omit");
  assert.equal(fetches[0][1].redirect, "error");
});

test("irrelevant fetch responses are never cloned for extraction", async () => {
  let clones = 0;
  const hostResponse = {
    ok: true,
    status: 200,
    url: "https://example.invalid/api/ping",
    headers: { get: () => "application/json" },
    clone() {
      clones += 1;
      return this;
    },
    text: async () => "{\"ping\":true}"
  };
  const { context, messages } = createBridge({ fetchImpl: async () => hostResponse });
  const returned = await context.window.fetch("https://example.invalid/api/ping");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(returned, hostResponse, "host fetch return identity is preserved");
  assert.equal(clones, 0, "an irrelevant response is not cloned");
  assert.equal(messages.length, 0);
  assert.equal(await hostResponse.text(), "{\"ping\":true}", "host response stays readable");
});

test("oversized relevant fetch bodies abandon extraction at the byte budget", async () => {
  const { limits } = createBridge();
  const track = {
    trackId: "en;9",
    bcp47: "en",
    downloadables: { webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/text/en.vtt" } } }
  };
  // 超预算的合法 manifest：若没有字节预算，这条消息会被完整提取并发布。
  const body = JSON.stringify({ result: { movieId: "movie-9", timedtexttracks: [track], padding: "x".repeat(limits.MAX_BRIDGE_BODY_BYTES + 1) } });
  const hostResponse = {
    ok: true,
    status: 200,
    url: "https://www.netflix.com/timedtext?trackid=1",
    headers: { get: () => "application/json" },
    clone() {
      return { ...this, clone() { return this; }, text: async () => body };
    },
    text: async () => body
  };
  const { context, messages } = createBridge({ fetchImpl: async () => hostResponse });
  const returned = await context.window.fetch("https://www.netflix.com/timedtext?trackid=1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 0, "an oversized body is not published");
  assert.equal(await returned.text(), body, "host response stays readable after the budget hit");
  assert.equal(returned.status, 200);
});

test("JSON.stringify hook bounds its scan and abandons oversized manifest extraction", () => {
  const { context, limits } = createBridge();
  const budget = limits.MAX_BRIDGE_SCAN_NODES;
  let reads = 0;
  const request = {
    url: "https://www.netflix.com/api/licensedManifest",
    profiles: ["existing-profile"],
    showAllSubDubTracks: false,
    children: []
  };
  const nodes = budget * 3;
  for (let i = 0; i < nodes; i++) request.children.push({ get probe() { reads += 1; return 1; } });
  const expected = JSON.stringify(request);
  reads = 0;
  const output = context.JSON.stringify(request);
  assert.equal(output, expected, "abandoned extraction keeps the host stringify output unchanged");
  const parsed = JSON.parse(output);
  assert.deepEqual(parsed.profiles, ["existing-profile"], "no profile hints are injected past the budget");
  assert.equal(parsed.showAllSubDubTracks, false);
  assert.ok(reads > nodes, "host serialization itself still reads the whole graph");
  assert.ok(reads <= nodes + budget + 8, `scan must stop at the node budget (reads=${reads})`);
});

test("small manifest requests still receive subtitle profile hints", () => {
  const { context } = createBridge();
  const request = {
    url: "https://www.netflix.com/api/licensedManifest",
    profiles: ["existing-profile"],
    showAllSubDubTracks: false
  };
  context.JSON.stringify(request);
  for (const hint of ["webvtt-lssdh-ios8", "webvtt-lssdh", "dfxp-ls-sdh", "dfxp-ls-sdh-ios8", "simplesdh"])
    assert.ok(request.profiles.includes(hint), `${hint} stays injected for normal-size requests`);
  assert.ok(request.profiles.includes("existing-profile"));
  assert.equal(request.showAllSubDubTracks, true);
});

test("irrelevant oversized JSON XHR payloads are never serialized", () => {
  const { context, limits, listeners, messages } = createBridge();
  let serialized = 0;
  const payload = {
    toJSON() {
      serialized += 1;
      return { huge: true };
    },
    children: []
  };
  for (let i = 0; i < limits.MAX_BRIDGE_SCAN_NODES * 3; i++) payload.children.push({ index: i });
  const xhr = new context.XMLHttpRequest();
  xhr.open("GET", "https://example.invalid/api/state");
  xhr.responseType = "json";
  xhr.response = payload;
  xhr.send();
  listeners.get("xhr:load")();
  assert.equal(serialized, 0, "an oversized irrelevant payload is never stringified");
  assert.equal(messages.length, 0);
});

test("small JSON XHR payloads still publish through text relevance when the URL is irrelevant", () => {
  const { context, listeners, messages } = createBridge();
  const payload = {
    result: {
      movieId: "movie-9",
      timedtexttracks: [
        {
          trackId: "en;9",
          bcp47: "en",
          downloadables: { webvtt: { downloadUrls: { primary: "https://assets.nflxvideo.net/text/en.vtt" } } }
        }
      ]
    }
  };
  const xhr = new context.XMLHttpRequest();
  xhr.open("GET", "https://example.invalid/api/session");
  xhr.responseType = "json";
  xhr.response = payload;
  xhr.send();
  listeners.get("xhr:load")();
  const bridgeMessage = messages.find(({ message }) => message.source === "bilayer-bridge" && message.payload?.source === "manifest");
  assert.ok(bridgeMessage, "text relevance still rescues small payloads on irrelevant URLs");
  assert.equal(bridgeMessage.message.payload.movieId, "movie-9");
});

test("normal cold boot with window.netflix absent emits no spurious diagnostics", () => {
  const { messages } = createBridge();
  assert.equal(messages.length, 0, "cold boot before Netflix hydrates must stay silent");
});

test("drifted or throwing window.netflix.appContext emits secret-free deduplicated diagnostics without throwing", async () => {
  const drifted = createBridge({
    netflix: { appContext: { state: {} } }
  });
  const bootDiagnostics = drifted.messages.filter(({ message }) => message.type === "netflix-bridge-diagnostic");
  assert.equal(bootDiagnostics.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(bootDiagnostics[0].message)), {
    source: "bilayer-bridge",
    type: "netflix-bridge-diagnostic",
    stage: "boot",
    reason: "player_app_missing",
    path: "/watch/42"
  });
  // 同一阶段与原因再次触发必须去重
  drifted.listeners.get("message")({
    source: drifted.context.window,
    origin: drifted.context.window.location.origin,
    data: { source: "bilayer-bridge", type: "query-player-tracks" }
  });
  drifted.listeners.get("message")({
    source: drifted.context.window,
    origin: drifted.context.window.location.origin,
    data: { source: "bilayer-bridge", type: "query-player-tracks" }
  });
  const requestDiagnostics = drifted.messages.filter(
    ({ message }) => message.type === "netflix-bridge-diagnostic" && message.stage === "request"
  );
  assert.equal(requestDiagnostics.length, 1);

  const throwing = createBridge({
    netflix: {
      appContext: {
        state: {
          playerApp: {
            getAPI() {
              throw new Error("secret-token-must-not-leak");
            }
          }
        }
      }
    }
  });
  throwing.listeners.get("message")({
    source: throwing.context.window,
    origin: throwing.context.window.location.origin,
    data: {
      source: "bilayer-bridge",
      type: "select-native-track",
      requestId: "req-drift-1",
      movieId: "42",
      path: "/watch/42",
      trackId: "en;1"
    }
  });
  await new Promise((resolve) => setImmediate(resolve));
  const result = throwing.messages.find(({ message }) => message.requestId === "req-drift-1")?.message;
  assert.equal(result?.ok, false);
  assert.equal(result?.reason, "context_changed");
  assert.equal(result?.diagnosticReason, "player_api_threw");
  assert.equal(JSON.stringify(throwing.messages).includes("secret-token-must-not-leak"), false);
});
