import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { modules: { parser, ass, hls } } = await loadModuleGraph({
  modules: {
    parser: new URL("../../extension/src/content/subtitleParser.ts", import.meta.url),
    ass: new URL("../../extension/src/content/assParser.ts", import.meta.url),
    hls: new URL("../../extension/src/content/hlsSubtitle.ts", import.meta.url),
  },
});

const readCase = (name) => readFileSync(new URL(`../../cases/subtitles/${name}`, import.meta.url), "utf8");

test("ASS/SSA parser strips override tags, skips vector drawings, preserves commas, and parses centiseconds", () => {
  const raw = readCase("sample-ass-anime.ass");
  assert.equal(ass.isAssSubtitle(raw), true);
  assert.equal(ass.isAssSubtitle("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi"), false);

  const cues = parser.parseSubtitle(raw, "text/x-ssa");
  assert.deepEqual(JSON.parse(JSON.stringify(cues)), [
    { startMs: 1200, endMs: 4550, text: "Hello, world! Wait for me." },
    { startMs: 8100, endMs: 10350, text: "This line keeps, commas and spaces." },
    { startMs: 11000, endMs: 13000, text: "Actual sign text" },
  ]);
});

test("HLS master playlist resolves subtitle tracks and rejects unsafe schemes", () => {
  const playlist = hls.parseHlsSubtitlePlaylist(
    readCase("sample-hls-master.m3u8"),
    "https://stream.example.com/titles/123/master.m3u8",
  );
  assert.equal(playlist.kind, "master");
  assert.equal(playlist.tracks.length, 2);
  assert.equal(playlist.tracks[0].language, "en");
  assert.equal(playlist.tracks[0].uri, "https://stream.example.com/titles/123/en/playlist.m3u8");
  assert.equal(playlist.tracks[0].isDefault, true);
  assert.equal(playlist.tracks[1].language, "ja");
  assert.equal(playlist.tracks[1].uri, "https://cdn.example.com/ja/playlist.m3u8");
});

test("HLS media playlist resolves segments, discontinuity, init map, and drops userinfo URLs", () => {
  const playlist = hls.parseHlsSubtitlePlaylist(
    readCase("sample-hls-media.m3u8"),
    "https://stream.example.com/titles/123/en/playlist.m3u8",
  );
  assert.equal(playlist.kind, "media");
  assert.equal(playlist.targetDurationSec, 6);
  assert.equal(playlist.initMapUri, "https://stream.example.com/titles/123/en/init.mp4");
  assert.equal(playlist.segments.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(playlist.segments)), [
    { uri: "https://stream.example.com/titles/123/en/seg-1.vtt", durationSec: 5.5, discontinuity: false },
    { uri: "https://stream.example.com/titles/123/en/seg-2.vtt", durationSec: 6, discontinuity: true },
  ]);
});

test("mergeSubtitleSegments applies MPEGTS timestamp map offset and coalesces boundary repeats", () => {
  const merged = hls.mergeSubtitleSegments([
    { text: readCase("sample-hls-seg-1.vtt"), contentType: "text/vtt" },
    { text: readCase("sample-hls-seg-2.vtt"), contentType: "text/vtt" },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(merged)), [
    { startMs: 10500, endMs: 13000, text: "First line in segment one." },
    { startMs: 14200, endMs: 18000, text: "Continuing across boundary." },
    { startMs: 18400, endMs: 20100, text: "Second segment completes the thought." },
  ]);
});

test("TTML2/IMSC1 XML parses tickRate and duration cleanly", async () => {
  const xml = readCase("sample-ttml2-imsc.xml");
  const tickMatch = /ttp:tickRate="(\d+)"/.exec(xml);
  const tickRate = tickMatch ? Number(tickMatch[1]) : 10000000;
  const nodes = [...xml.matchAll(/<p\s+([^>]+)>([\s\S]*?)<\/p>/g)].map(([, attrs, inner]) => {
    const attrMap = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]+)"/g)].map(([, k, v]) => [k, v]));
    const childNodes = inner
      .replace(/<br\s*\/>/g, "\n")
      .split("\n")
      .flatMap((part, idx, arr) => {
        const text = part.replace(/<[^>]+>/g, "");
        return idx < arr.length - 1
          ? [{ nodeName: "#text", textContent: text }, { nodeName: "br", textContent: "" }]
          : [{ nodeName: "#text", textContent: text }];
      });
    return {
      getAttribute: (name) => attrMap[name] ?? null,
      childNodes,
    };
  });
  class StubDOMParser {
    parseFromString() {
      return {
        documentElement: { getAttribute: (name) => (name === "ttp:tickRate" ? String(tickRate) : null) },
        querySelectorAll: () => nodes,
      };
    }
  }
  const { modules: { parser: xmlParser } } = await loadModuleGraph({
    modules: { parser: new URL("../../extension/src/content/subtitleParser.ts", import.meta.url) },
    globals: { DOMParser: StubDOMParser },
  });
  const parsed = JSON.parse(JSON.stringify(xmlParser.parseSubtitle(xml, "application/ttml+xml")));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, "Welcome to Prime TTML2.");
  assert.equal(parsed[0].startMs, 1000);
  assert.equal(parsed[0].endMs, 3500);
  assert.equal(parsed[1].startMs, 5000);
  assert.equal(parsed[1].endMs, 7500);
  assert.equal(parsed[1].text, "Tick rate and duration. Second line.");
});
