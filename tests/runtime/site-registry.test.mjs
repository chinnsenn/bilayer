// [INPUT]: 依赖隔离模块加载器与站点清单。
// [OUTPUT]: 验证站点路由与媒体身份。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// 站点前缀防止媒体 ID 跨站碰撞。字幕授权必须限制在当前播放上下文。
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const registry = (await loadModuleGraph({
  modules: { registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url) }
})).modules.registry;

test("active adapters are detected from canonical playback URLs and returned for tab discovery", () => {
  assert.equal(registry.mediaIdFromUrl("https://www.netflix.com/watch/42?track=1"), "netflix:42");
  assert.equal(registry.mediaIdFromUrl("https://www.netflix.com/browse"), "");
  assert.equal(registry.mediaIdFromUrl("https://www.youtube.com/watch?v=abcdefgh"), "youtube:abcdefgh");
  assert.equal(registry.siteForUrl("https://www.youtube.com/watch?v=abcdefgh").playbackUrl, "https://www.youtube.com/watch?v=abcdefgh");
  assert.equal(registry.siteForUrl("https://www.youtube.com/watch?v=short").mediaId, "");
  assert.equal(registry.siteForUrl("https://www.youtube.com/watch?v=abcdefgh&v=ijklmnop").mediaId, "");
  assert.equal(registry.siteForUrl("https://www.youtube.com/shorts/abcdefgh").isPlaybackPage, false);
  const bilibili = registry.siteForUrl("https://www.bilibili.com/video/BV1TEST00001?p=2");
  assert.equal(bilibili.siteId, "bilibili");
  assert.equal(bilibili.isPlaybackPage, true);
  assert.equal(bilibili.mediaId, "", "cid binding is deferred to the background pagelist proof");
  assert.equal(bilibili.watchId, "BV1TEST00001");
  assert.equal(bilibili.contextKey, "bilibili:BV1TEST00001:p:2");
  assert.equal(bilibili.playbackUrl, "https://www.bilibili.com/video/BV1TEST00001?p=2");
  assert.equal(registry.siteForUrl("https://www.bilibili.com/video/BV1TEST00001?p=1&p=2").isPlaybackPage, false);
  assert.deepEqual(JSON.parse(JSON.stringify(registry.activeMatchPatterns("static"))), [
    "https://netflix.com/*", "https://www.netflix.com/*", "https://www.youtube.com/*",
    "https://bilibili.com/*", "https://www.bilibili.com/*"
  ]);
});

test("Bilibili episode routes are supported site routes but not playback pages", () => {
  const route = registry.siteForUrl("https://www.bilibili.com/bangumi/play/ep123456");
  assert.equal(route.siteId, "bilibili");
  assert.equal(route.isPlaybackPage, false);
  assert.equal(route.mediaId, "");
});

test("Bilibili active route still withholds media identity until the worker verifies page and cid", () => {
  const youtube = registry.siteForUrl("https://www.youtube.com/watch?v=abcdefgh", { includePlanned: true });
  assert.equal(youtube.siteId, "youtube");
  assert.equal(youtube.mediaId, "youtube:abcdefgh");
  assert.equal(youtube.playbackUrl, "https://www.youtube.com/watch?v=abcdefgh");
  const bilibili = registry.siteForUrl("https://www.bilibili.com/video/BV1TEST00001?p=2");
  assert.equal(bilibili.siteId, "bilibili");
  assert.equal(bilibili.active, true);
  assert.equal(bilibili.contextKey, "bilibili:BV1TEST00001:p:2");
  assert.equal(bilibili.mediaId, "", "cid binding is deliberately deferred");
  assert.equal(registry.isValidMediaId("bilibili:BV1TEST00001:456"), true);
  assert.equal(registry.isValidMediaId("youtube:BV1TEST00001:456"), false);
});

test("Bilibili locale prefixes preserve the canonical playback identity", () => {
  const canonical = registry.siteForUrl("https://www.bilibili.com/video/BV1TEST00001?p=2");
  assert.equal(canonical.isPlaybackPage, true);
  assert.equal(registry.siteForUrl("https://www.bilibili.com/ja/video/BV1TEST00001?p=2").contextKey,
    canonical.contextKey);
  const localized = registry.siteForUrl("https://www.bilibili.com/zh-Hans/video/BV1TEST00001/?p=2");
  assert.equal(localized.isPlaybackPage, true);
  assert.equal(localized.contextKey, canonical.contextKey);
  assert.equal(localized.mediaId, canonical.mediaId);
  assert.equal(localized.watchId, canonical.watchId);
  assert.equal(localized.playbackUrl, canonical.playbackUrl);
  const av = registry.siteForUrl("https://www.bilibili.com/en/video/av123");
  assert.equal(av.contextKey, "bilibili:av123:p:1");
  assert.equal(av.playbackUrl, "https://www.bilibili.com/video/av123");
  const bareHost = registry.siteForUrl("https://bilibili.com/video/BV1TEST00001?p=2");
  assert.equal(bareHost.contextKey, canonical.contextKey);
});

test("Bilibili rejects locale-shaped segments that are not a single optional prefix", () => {
  for (const url of [
    "https://www.bilibili.com/foo/bar/video/BV1TEST00001",
    "https://www.bilibili.com/JA/video/BV1TEST00001",
    "https://www.bilibili.com/zh-Hans-xx-yy/video/BV1TEST00001",
    "https://www.bilibili.com/ja/"
  ]) assert.equal(registry.siteForUrl(url).isPlaybackPage, false, url);
});

test("canonical identities require a site prefix and reject bare numbers or namespace collisions", () => {
  assert.equal(registry.canonicalMediaId("netflix:42"), "netflix:42");
  assert.equal(registry.canonicalMediaId("42"), "", "a bare Netflix id is no longer completed with a prefix");
  assert.equal("legacyWatchId" in registry, false, "the legacy watch id export is gone");
  assert.equal(registry.canonicalMediaId(42), "");
  assert.equal(registry.canonicalMediaId("youtube:42"), "");
  assert.equal(registry.canonicalMediaId("42:youtube"), "");
  assert.equal(registry.canonicalMediaId(""), "");
});

test("Netflix subtitle requests remain confined to the current Netflix watch page and HTTPS CDN allowlist", () => {
  const page = "https://www.netflix.com/watch/42";
  assert.equal(registry.allowsSubtitleUrl(page, "https://assets.nflxvideo.net/text.vtt"), true);
  assert.equal(registry.allowsSubtitleUrl(page, "https://www.netflix.com/api/subtitles.vtt"), true);
  assert.equal(registry.allowsSubtitleUrl(page, "http://assets.nflxvideo.net/text.vtt"), false);
  assert.equal(registry.allowsSubtitleUrl(page, "https://user@assets.nflxvideo.net/text.vtt"), false);
  assert.equal(registry.allowsSubtitleUrl(page, "https://assets.nflxvideo.net:444/text.vtt"), false);
  assert.equal(registry.allowsSubtitleUrl(page, "https://evil.example/text.vtt"), false);
  assert.equal(registry.allowsSubtitleUrl("https://www.netflix.com/browse", "https://assets.nflxvideo.net/text.vtt"), false);
  assert.equal(registry.mediaIdFromUrl("https://user@www.netflix.com/watch/42"), "");
  assert.equal(registry.mediaIdFromUrl("https://www.netflix.com:444/watch/42"), "");
});

test("YouTube timedtext is confined to the exact current desktop watch video", () => {
  const page = "https://www.youtube.com/watch?v=abcdefgh";
  assert.equal(registry.allowsSubtitleUrl(page, "https://www.youtube.com/api/timedtext?v=abcdefgh&lang=en&sig=synthetic"), true);
  for (const url of [
    "https://www.youtube.com/api/timedtext?v=ijklmnop",
    "https://www.youtube.com/api/player?videoId=abcdefgh",
    "https://youtube.com/api/timedtext?v=abcdefgh",
    "http://www.youtube.com/api/timedtext?v=abcdefgh",
    "https://user@www.youtube.com/api/timedtext?v=abcdefgh",
    "https://www.youtube.com:444/api/timedtext?v=abcdefgh",
    "https://www.youtube.com/api/timedtext?v=abcdefgh&v=ijklmnop",
    "https://attacker.example/api/timedtext?v=abcdefgh"
  ]) assert.equal(registry.allowsSubtitleUrl(page, url), false, url);
  assert.equal(registry.allowsSubtitleUrl(
    "https://www.youtube.com/shorts/abcdefgh", "https://www.youtube.com/api/timedtext?v=abcdefgh"
  ), false);
  assert.equal(registry.allowsSubtitleUrl(
    "https://www.youtube.com/watch?v=abcdefgh&v=ijklmnop", "https://www.youtube.com/api/timedtext?v=abcdefgh"
  ), false);
});

test("single-source registry helpers expose descriptors, static IDs, match patterns, and optional specs", () => {
  assert.deepEqual([...registry.staticSiteIds()], ["netflix", "youtube", "bilibili"]);
  assert.deepEqual(JSON.parse(JSON.stringify(registry.optionalSiteSpecs())), [
    { id: "ted", matches: ["https://www.ted.com/*"] },
    { id: "vimeo", matches: ["https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*"], allFrames: true },
    { id: "youtube-nocookie", matches: ["https://www.youtube-nocookie.com/*"], allFrames: true, scriptPath: "/embed/*", enabledBy: "youtube" },
  ]);
  assert.deepEqual([...registry.siteMatchPatterns(registry.YOUTUBE_PRIVACY_EMBED_ID)], ["https://www.youtube-nocookie.com/*"]);
  assert.equal(registry.getSite(registry.YOUTUBE_PRIVACY_EMBED_ID), null, "privacy-enhanced embeds are not a separate site");
  assert.equal(registry.activeMatchPatterns().includes("https://www.youtube-nocookie.com/*"), false);
  assert.deepEqual([...registry.siteMatchPatterns("youtube")], ["https://www.youtube.com/*"]);
  assert.deepEqual([...registry.siteMatchPatterns("missing")], []);
  const sites = registry.listSites({ registration: "static" });
  assert.deepEqual([...sites.map((site) => site.id)], ["netflix", "youtube", "bilibili"]);
  assert.equal(sites.every((site) => site.registration === "static" && site.matches.length > 0), true);
  assert.equal(registry.getSite("netflix").registration, "static");
});

test("YouTube single-video embeds preserve canonical identity and bind captions to the frame", () => {
  for (const host of ["www.youtube.com", "www.youtube-nocookie.com"]) {
    const url = `https://${host}/embed/abcdefgh?start=10&origin=https://example.org`;
    assert.equal(registry.mediaIdFromUrl(url), "youtube:abcdefgh");
    assert.equal(registry.siteForUrl(url).playbackUrl, "https://www.youtube.com/watch?v=abcdefgh");
    assert.equal(registry.allowsSubtitleUrl(url, "/api/timedtext?v=abcdefgh"), true);
    assert.equal(registry.allowsSubtitleUrl(url, "/api/timedtext?v=ijklmnop"), false);
    assert.equal(registry.allowsSubtitleUrl(url, "https://example.org/api/timedtext?v=abcdefgh"), false);
    for (const path of ["videoseries", "live_stream", "abcdefgh?v=other", "abcdefgh/more", "%2fabcdef"]) {
      assert.equal(registry.youtubeEmbedId(`https://${host}/embed/${path}`), "");
    }
  }
  assert.equal(registry.siteForUrl("https://www.youtube-nocookie.com/watch?v=abcdefgh"), null);
  assert.equal(registry.siteForUrl("https://www.youtube-nocookie.com.evil/embed/abcdefgh"), null);
});

test("optional TED playback uses a canonical slug and never accepts off-site URLs", () => {
  const url = "https://www.ted.com/talks/some_talk";
  const route = registry.siteForUrl(url + "?language=zh-cn#t=4");
  assert.equal(route.playbackUrl, url);
  assert.equal(route.mediaId, "ted:some_talk");
  assert.equal(route.contextKey, route.mediaId);
  assert.equal(registry.isValidMediaId(route.mediaId), true);
  assert.equal(registry.activeMatchPatterns("static").includes("https://www.ted.com/*"), false);
  assert.equal(registry.activeMatchPatterns().includes("https://www.ted.com/*"), true);
  for (const other of [url + "/transcript", url + "%2Fx", "https://www.ted.com/talks",
    "https://www.ted.com.evil.test/talks/test", "http://www.ted.com/talks/test",
    "https://user@www.ted.com/talks/test", "https://www.ted.com:8443/talks/test"]) {
    assert.equal(registry.mediaIdFromUrl(other), "");
  }
  assert.equal(registry.allowsSubtitleUrl(url, "https://evil.example/sub.vtt"), false);
});

test("Vimeo authorizes watch pages and player embeds under one canonical video id", () => {
  const embed = "https://player.vimeo.com/video/76979871";
  const watch = "https://vimeo.com/76979871";
  const route = registry.siteForUrl(embed + "/?h=private&texttrack=en#t=3");
  assert.equal(route.mediaId, "vimeo:76979871");
  assert.equal(route.contextKey, route.mediaId);
  assert.equal(route.playbackUrl, watch);
  assert.equal(registry.canonicalMediaId(route.mediaId), route.mediaId);
  assert.equal(registry.activeMatchPatterns("static").includes("https://player.vimeo.com/*"), false);
  assert.equal(registry.activeMatchPatterns("static").includes("https://vimeo.com/*"), false);
  assert.equal(registry.allowsSubtitleUrl(embed, "https://captions.vimeo.com/captions/1.vtt"), false);

  for (const url of [
    "https://vimeo.com/1252536313",
    "https://www.vimeo.com/1252536313/abcdef1234",
    "https://vimeo.com/channels/staffpicks/1252536313",
    "https://vimeo.com/groups/shortfilms/videos/1252536313",
    "https://vimeo.com/showcase/1234/video/1252536313",
  ]) {
    const resolved = registry.siteForUrl(url);
    assert.equal(resolved.siteId, "vimeo", url);
    assert.equal(resolved.isPlaybackPage, true, url);
    assert.equal(resolved.mediaId, "vimeo:1252536313", url);
    assert.equal(resolved.playbackUrl, "https://vimeo.com/1252536313", url);
  }
  const home = registry.siteForUrl("https://vimeo.com/");
  assert.equal(home.siteId, "vimeo");
  assert.equal(home.isPlaybackPage, false);

  for (const url of [
    embed + "/config",
    embed + "a",
    embed.replace("76979871", "0"),
    embed.replace("https", "http"),
    embed.replace("player.", ""),
    embed.replace("player.", "user@player."),
    embed.replace(".com/", ".com:8443/"),
    embed.replace(".com/", ".com.evil.test/"),
  ]) assert.equal(registry.mediaIdFromUrl(url), "", url);
});

test("YouTube /live/{id} routes resolve to canonical watch identity and allow timedtext captions", () => {
  const url = "https://www.youtube.com/live/abcdefgh?feature=share";
  const route = registry.siteForUrl(url);
  assert.equal(route.siteId, "youtube");
  assert.equal(route.isPlaybackPage, true);
  assert.equal(route.mediaId, "youtube:abcdefgh");
  assert.equal(route.playbackUrl, "https://www.youtube.com/watch?v=abcdefgh");
  assert.equal(registry.allowsSubtitleUrl(url, "https://www.youtube.com/api/timedtext?v=abcdefgh"), true);
  assert.equal(registry.allowsSubtitleUrl(url, "https://www.youtube.com/api/timedtext?v=ijklmnop"), false);
  assert.equal(registry.mediaIdFromUrl("https://www.youtube.com/live/abcdefgh/extra"), "");
  assert.equal(registry.mediaIdFromUrl("https://www.youtube-nocookie.com/live/abcdefgh"), "");
});
