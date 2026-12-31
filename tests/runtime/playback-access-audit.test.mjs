// [INPUT]: 依赖构建检查器的访问范围审计。
// [OUTPUT]: 验证播放权限的覆盖与隔离。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";
import { auditPlaybackAccess } from "../../scripts/check.mjs";

const sites = [
  "https://www.youtube.com/*",
  "https://www.bilibili.com/*",
  "https://bilibili.com/*",
  "https://www.netflix.com/*",
  "https://netflix.com/*",
];
const grants = [
  "assets/*.woff2",
  "icons/icon-128.png",
  "bilibili-page-bridge.js",
  "netflix-page-bridge.js",
  "settings.html",
];
const contentScript = "content-scripts/bilayer.js";
const contentStyle = "content-scripts/bilayer.css";

function fixture(context, browser = "firefox") {
  const dir = mkdtempSync(join(tmpdir(), "bilayer-playback-access-"));
  context.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const resource of [
    contentScript, contentStyle, "settings.html", "bilibili-page-bridge.js", "netflix-page-bridge.js", "youtube-page-bridge.js",
    "assets/player-font.woff2", "icons/icon-128.png", "icons/icon-16.png", "locales/en.json", "popup.html",
  ]) {
    const file = join(dir, resource);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
  }
  const manifest = {
    content_scripts: [{ js: [contentScript], css: [contentStyle], matches: [...sites], run_at: "document_start" }],
    web_accessible_resources: [{ resources: [...grants], matches: [...sites] }],
  };
  return { dir, manifest, audit: () => auditPlaybackAccess(manifest, { browser, dir }) };
}

test("accepts current grants and equivalent reordered, overlapping entries", (context) => {
  const { manifest, audit } = fixture(context);
  audit();
  manifest.content_scripts[0].matches.reverse();
  manifest.web_accessible_resources = sites.toReversed().flatMap((site) => [
    { resources: ["settings.html"], matches: [site], extension_ids: [] },
    { resources: grants.filter((resource) => resource !== "settings.html").reverse(), matches: [site] },
  ]);
  manifest.web_accessible_resources.push({ resources: ["settings.html"], matches: [sites[0]], use_dynamic_url: false });
  audit();
});

test.for(["https://example.invalid/*", "https://*.netflix.com/*", "<all_urls>"])(
  "rejects unapproved playback site %s in both grant surfaces",
  (site, context) => {
    const { manifest, audit } = fixture(context);
    manifest.web_accessible_resources.push({ resources: ["settings.html"], matches: [site] });
    assert.throws(audit, { name: "Error", message: /^firefox: web_accessible_resources\[1\]\.matches\[0\].*unapproved/ });
    manifest.web_accessible_resources.pop();
    manifest.content_scripts.push({ ...manifest.content_scripts[0], matches: [...sites, site] });
    assert.throws(audit, { name: "Error", message: /^firefox: content_scripts\[1\]\.matches\[5\].*unapproved/ });
  },
);

test.for([
  "locales/en.json", "popup.html", "youtube-page-bridge.js",
  "locales/*.json", "icons/*.png", "*-page-bridge.js", "assets/*.woff*", "*",
])("rejects unapproved resource declaration %s", (resource, context) => {
  const { manifest, audit } = fixture(context);
  manifest.web_accessible_resources.push({ resources: [resource], matches: [sites[0]] });
  assert.throws(audit, {
    name: "Error",
    message: `firefox: web_accessible_resources[1].resources[0] has an unapproved value: ${JSON.stringify(resource)}`,
  });
});

test.for(grants)("requires WAR declaration %s", (omitted, context) => {
  const { manifest, audit } = fixture(context);
  manifest.web_accessible_resources[0].resources = grants.filter((resource) => resource !== omitted);
  assert.throws(audit, (error) => error.message.includes(`web_accessible_resources missing grant for ${omitted} on `));
});

test.for(sites)("requires site %s in WAR and content matches", (omitted, context) => {
  const { manifest, audit } = fixture(context);
  const remaining = sites.filter((site) => site !== omitted);
  manifest.web_accessible_resources[0].matches = remaining;
  assert.throws(audit, (error) => error.message.startsWith("firefox: web_accessible_resources missing grant for ") &&
    error.message.endsWith(` on ${omitted}`));
  manifest.web_accessible_resources[0].matches = [...sites];
  manifest.content_scripts[0].matches = remaining;
  assert.throws(audit, { name: "Error", message: `firefox: content_scripts[0].matches missing playback sites: ${omitted}` });
});

test("rejects crossed grants that keep every resource and site but lose pairs", (context) => {
  const { manifest, audit } = fixture(context);
  manifest.web_accessible_resources = [
    { resources: ["settings.html"], matches: sites.slice(1) },
    { resources: grants.filter((resource) => resource !== "settings.html"), matches: [...sites] },
  ];
  assert.throws(audit, /web_accessible_resources missing grant for settings\.html on https:\/\/www\.youtube\.com\/\*$/);
  manifest.web_accessible_resources.unshift({ resources: ["settings.html"], matches: ["https://www.youtube.com/*"] });
  audit();
});

test.for(["abcdefghijklmnopabcdefghijklmnop", "*"])("rejects extension-ID grant %s", (id, context) => {
  const { manifest, audit } = fixture(context);
  manifest.web_accessible_resources[0].extension_ids = [id];
  assert.throws(audit, { code: "WAR_EXTENSION_ID_GRANT" });
});

test("rejects static MAIN-world content scripts", (context) => {
  const { manifest, audit } = fixture(context);
  manifest.content_scripts[0].world = "MAIN";
  assert.throws(audit, { code: "STATIC_MAIN_WORLD" });
});

test.for([
  ["omitted list", undefined, /^firefox: web_accessible_resources must be a non-empty array/],
  ["object list", {}, /^firefox: web_accessible_resources must be a non-empty array/],
  ["empty list", [], /^firefox: web_accessible_resources must be a non-empty array/],
  ["null entry", [null], /web_accessible_resources\[0\] must be an object/],
  ["legacy string entry", ["settings.html"], /web_accessible_resources\[0\] must be an object/],
  ["missing resources", [{ matches: sites }], /\.resources must be a non-empty array/],
  ["string resources", [{ resources: "settings.html", matches: sites }], /\.resources must be a non-empty array/],
  ["non-string resource", [{ resources: [null], matches: sites }], /\.resources\[0\] must be a non-empty string/],
  ["missing matches", [{ resources: grants }], /\.matches must be a non-empty array/],
  ["empty matches", [{ resources: grants, matches: [] }], /\.matches must be a non-empty array/],
  ["non-string match", [{ resources: grants, matches: [{}] }], /\.matches\[0\] must be a non-empty string/],
  ["string extension IDs", [{ resources: grants, matches: sites, extension_ids: "*" }], /\.extension_ids must be/],
  ["null extension IDs", [{ resources: grants, matches: sites, extension_ids: null }], /\.extension_ids must be/],
  ["string dynamic URL flag", [{ resources: grants, matches: sites, use_dynamic_url: "true" }], /\.use_dynamic_url must be a boolean/],
  ["unknown grant field", [{ resources: grants, matches: sites, extensionIds: ["*"] }], /unexpected field: "extensionIds"/],
])("rejects malformed WAR declarations with a diagnostic for %s", ([, value, message], context) => {
  const { manifest, audit } = fixture(context);
  manifest.web_accessible_resources = value;
  assert.throws(audit, { name: "Error", message });
});

test.for([
  ["null list", null, /content_scripts must be a non-empty array/],
  ["null entry", [null], /content_scripts\[0\] must be an object/],
  ["missing matches", [{ js: [contentScript] }], /content_scripts\[0\]\.matches must be a non-empty array/],
  ["string matches", [{ js: [contentScript], matches: sites[0] }], /\.matches must be a non-empty array/],
  ["non-string match", [{ js: [contentScript], matches: [false] }], /\.matches\[0\] must be a non-empty string/],
  ["string CSS list", [{ js: [contentScript], matches: sites, run_at: "document_start", css: "asset.css" }], /\.css must be an array/],
])("rejects malformed content declarations with a diagnostic for %s", ([, value, message], context) => {
  const { manifest, audit } = fixture(context);
  manifest.content_scripts = value;
  assert.throws(audit, { name: "Error", message });
});

test("requires the declared content script, stylesheet, and page bridge files", (context) => {
  const { dir, manifest, audit } = fixture(context);
  const entry = manifest.content_scripts[0];
  entry.js.push("content-scripts/missing.js");
  assert.throws(audit, /content_scripts\[0\] resource points at a missing file: content-scripts\/missing\.js/);
  entry.js.pop();
  entry.css = ["content-scripts/missing.css"];
  assert.throws(audit, /content_scripts\[0\] resource points at a missing file: content-scripts\/missing\.css/);
  entry.css = [contentStyle];
  rmSync(join(dir, contentStyle));
  assert.throws(audit, /content_scripts\[0\] resource points at a missing file: content-scripts\/bilayer\.css/);
  writeFileSync(join(dir, contentStyle), "");
  rmSync(join(dir, contentScript));
  assert.throws(audit, /content_scripts\[0\] resource points at a missing file: content-scripts\/bilayer\.js/);
  writeFileSync(join(dir, contentScript), "");
  rmSync(join(dir, "bilibili-page-bridge.js"));
  assert.throws(audit, /web accessible resource points at a missing file: bilibili-page-bridge\.js/);
});

test.for(["chrome", "firefox", "safari"])("%s accepts disjoint playback entries with reordered sites and explicit defaults", (browser, context) => {
  const { manifest, audit } = fixture(context, browser);
  audit();
  const [entry] = manifest.content_scripts;
  manifest.content_scripts = [
    { ...entry, matches: sites.slice(2).reverse(), world: "ISOLATED", all_frames: false, exclude_matches: [] },
    { ...entry, matches: sites.slice(0, 2).reverse(), include_globs: [], exclude_globs: [],
      match_about_blank: false, match_origin_as_fallback: false },
  ];
  audit();
  manifest.content_scripts[0].matches.pop();
  assert.throws(audit, { message: `${browser}: content_scripts matches missing playback sites: ${sites[2]}` });
});

test.for([
  ["run_at", "document_idle"], ["run_at", "document_end"], ["run_at", undefined], ["run_at", null],
  ["all_frames", true], ["all_frames", "false"], ["match_about_blank", true], ["match_origin_as_fallback", true],
  ["exclude_matches", [sites[0]]], ["exclude_matches", null],
  ["include_globs", ["*watch*"]], ["include_globs", "*watch*"], ["exclude_globs", ["*watch*"]],
  ["world", "USER_SCRIPT"], ["world", null],
])("rejects changed playback %j", ([field, value], context) => {
  const { manifest, audit } = fixture(context);
  manifest.content_scripts[0][field] = value;
  assert.throws(audit, { name: "Error", message: new RegExp(`^firefox: content_scripts\\[0\\]\\.${field} must be `) });
});

test("rejects a substituted, added, or repeated script even when every file exists", (context) => {
  const { manifest, audit } = fixture(context);
  for (const js of [["youtube-page-bridge.js"], [contentScript, "youtube-page-bridge.js"], [contentScript, contentScript]]) {
    manifest.content_scripts[0].js = js;
    assert.throws(audit, { message: `firefox: content_scripts[0].js must list exactly ${contentScript}` });
  }
});

test.for(["chrome", "firefox", "safari"])("%s requires exactly the production stylesheet in every playback entry", (browser, context) => {
  const { dir, manifest, audit } = fixture(context, browser);
  const extra = "content-scripts/extra.css";
  writeFileSync(join(dir, extra), "html { outline: 1px solid transparent; }\n");
  const [entry] = manifest.content_scripts;
  manifest.content_scripts = [{ ...entry, matches: sites.slice(0, 2) }, { ...entry, matches: sites.slice(2) }];
  audit();

  const changed = manifest.content_scripts[1];
  for (const css of [undefined, [], [extra], [contentStyle, extra], [contentStyle, contentStyle]]) {
    changed.css = css;
    assert.throws(audit, { message: `${browser}: content_scripts[1].css must list exactly ${contentStyle}` });
  }
});

test("rejects repeated injection across identical and partially overlapping entries", (context) => {
  const { manifest, audit } = fixture(context);
  const [entry] = manifest.content_scripts;
  for (const matches of [[...sites], [sites[0]]]) {
    manifest.content_scripts = [entry, { ...entry, matches }];
    assert.throws(audit, { message: `firefox: content_scripts[1].matches would inject the playback script more than once on ${sites[0]}` });
  }
});

test("only the standard YouTube embed can opt into static all_frames, with no top-level duplicate", (context) => {
  const { manifest, audit } = fixture(context);
  const [top] = manifest.content_scripts;
  const embed = { ...top, matches: ["https://www.youtube.com/embed/*"], all_frames: true };
  manifest.content_scripts.push(embed);
  assert.throws(audit, /top-frame exclusion/);
  top.exclude_matches = [embed.matches[0]];
  audit();
  // 增强隐私域名按需授权。写进静态脚本同样会扩大升级时的权限范围。
  for (const extra of ["https://www.youtube.com/*", "https://www.youtube-nocookie.com/embed/*"]) {
    embed.matches.push(extra);
    assert.throws(audit);
    embed.matches.pop();
  }
  manifest.content_scripts.push(embed);
  assert.throws(audit, /one restricted/);
});

test("TED and Vimeo players get the settings UI but no main-world page bridges", (context) => {
  const { dir, manifest } = fixture(context);
  const audit = () => auditPlaybackAccess(manifest, { dir, browser: "chrome", requireOptionalSites: true });
  assert.throws(audit, /missing grant.*ted[.]com/);
  const entry = { matches: ["https://www.ted.com/*"], resources: ["settings.html", "icons/icon-128.png", "assets/*.woff2"] };
  manifest.web_accessible_resources.push(entry);
  assert.throws(audit, /missing grant.*vimeo[.]com/);
  entry.matches.push("https://vimeo.com/*", "https://www.vimeo.com/*", "https://player.vimeo.com/*");
  audit();
  entry.resources.push("netflix-page-bridge.js");
  assert.throws(audit, /unapproved value/);
});
