// [INPUT]: 宿主控制器、欢迎页资源夹具、安装页和 WebKit 消息桥。
// [OUTPUT]: 校验主执行器边界、离线主题、安装路径、签名和三语操作入口。
// [POS]: 运行时测试中的 Safari 离线安装引导回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { test } from "vitest";
import { createDom } from "./helpers/domFixture.mjs";

const host = new URL("../../scripts/safari-native/", import.meta.url);
const html = readFileSync(new URL("Main.html", host), "utf8");
const guide = new Script(readFileSync(new URL("Script.js", host), "utf8"), { filename: "Script.js" });

test("Safari embeds the shipped welcome theme and local fonts without depending on chunk names", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-guide-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const assets = join(root, "assets");
  mkdirSync(assets);
  writeFileSync(join(root, "onboarding.html"), '<link rel="stylesheet" crossorigin href="/assets/main-123.css"><link href="./assets/keys-456.css" rel="stylesheet">');
  writeFileSync(join(assets, "main-123.css"), '[data-bl2-root]{--bl2-canvas:white;--bl2-page-glow:none}.bl2-card{}.bl2-well{}');
  writeFileSync(join(assets, "keys-456.css"), ".bl2-button-face{}.bl2-select-face{}");
  for (const name of ["plus-jakarta-sans-500", "plus-jakarta-sans-700", "geist-mono-500"]) {
    writeFileSync(join(assets, name + "-hash.woff2"), name);
  }
  const output = join(root, "Style.css");
  const bundle = () => execFileSync(process.execPath, [fileURLToPath(new URL("guideStyles.mjs", host)), root, output], { stdio: "pipe" });
  bundle();
  const css = readFileSync(output, "utf8");
  assert.match(css, /--bl2-canvas:white[\s\S]*\.bl2-button-face/);
  assert.ok(css.endsWith(readFileSync(new URL("Style.css", host), "utf8")));
  assert.match(css, /Bl2 Plus Jakarta Sans/);
  assert.match(css, /Bl2 Geist Mono/);
  assert.equal(css.match(/data:font\/woff2;base64,/g)?.length, 3);
  assert.match(html, /font-src data:/);
  assert.match(html, /data-bl2-root data-bl2-surface="page"/);
  assert.match(html, /class="bl2-card\b/);
  assert.match(html, /data-bl2-part="button" data-variant="primary"/);
  writeFileSync(join(assets, "main-123.css"), "");
  assert.throws(bundle, /--bl2-canvas/);
});

test("Safari resumes the state query on the main actor before checking freshness and rendering WebKit", () => {
  const controller = readFileSync(new URL("ViewController.swift", host), "utf8");
  // The completion API can invoke its UI-annotated block on the ExtensionHelper XPC queue.
  assert.doesNotMatch(controller, /\bgetStateOfSafariExtension\s*\(/);
  const refresh = controller.match(/func refresh\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";
  assert.match(refresh, /Task\s*\{\s*@MainActor\b[\s\S]*?await SFSafariExtensionManager\.stateOfSafariExtension\([\s\S]*?current == self\.revision[\s\S]*?self\.render\(/);
});

function mount(language = "en-US", withBridge = true) {
  const dom = createDom();
  const { document, window } = dom;
  let change;
  window.matchMedia = (query) => {
    assert.equal(query, "(prefers-color-scheme: dark)");
    return { matches: true, addEventListener: (_, listener) => { change = listener; } };
  };
  // Build the guide's named targets from the shipped page so renamed or missing elements fail here.
  for (const [, tag, attributes] of html.matchAll(/<(\w+)\b([^>]*)>/g)) {
    const id = attributes.match(/\bid="([^"]+)"/)?.[1];
    if (!id && tag !== "details" && tag !== "footer") continue;
    const node = document.createElement(tag);
    if (id) node.id = id;
    node.hidden = /\bhidden\b/.test(attributes);
    document.body.append(node);
  }
  const messages = [];
  if (withBridge) {
    const controller = { postMessage: (message) => messages.push(message) };
    window.webkit = { messageHandlers: { controller } };
  }
  guide.runInNewContext({ document, window, navigator: { language } });
  return {
    ...dom,
    messages,
    setDark: (matches) => change({ matches }),
    details: document.querySelector("details"),
    footer: document.querySelector("footer"),
    render: (snapshot) => window.installState({
      location: "installed", signature: "adhoc", status: "disabled", build: "123", ...snapshot,
    }),
  };
}

test("Safari follows system appearance while the guide is open and keeps the current setup stage", () => {
  const { document, render, setDark, messages, getById } = mount();
  assert.equal(document.body.dataset.bl2Theme, "dark");
  render({ location: "image" });
  assert.equal(getById("progress").textContent, "Step 1 of 3");
  render({});
  assert.equal(getById("progress").textContent, "Step 2 of 3");
  setDark(false);
  assert.equal(document.body.dataset.bl2Theme, "light");
  assert.equal(document.body.dataset.state, "disabled");
  render({ status: "enabled" });
  assert.equal(getById("progress").textContent, "Step 3 of 3");
  assert.deepEqual(messages, []);
});

test("Safari waits for a host snapshot and distinguishes a missing bundled extension", () => {
  const { document, getById, render, details, footer } = mount("de-DE");
  assert.equal(document.documentElement.lang, "en");
  assert.equal(document.body.dataset.state, "checking");
  assert.equal(getById("steps").hidden, true);
  assert.equal(footer.hidden, true);
  render({ signature: "missing", status: "unknown" });
  assert.equal(document.body.dataset.state, "missing");
  assert.match(getById("summary").textContent, /copy the entire app again/);
  assert.equal(getById("steps").hidden, true);
  assert.equal(details.hidden, true);
  assert.equal(footer.hidden, true);
});

test.each([
  ["zh-Hans", "image", "请先从磁盘映像安装"],
  ["ja-JP", "translocated", "一時的な場所から起動しています"],
  ["en-GB", "outside", "Open Bilayer from Applications"],
])("Safari prioritizes install location in %s when launched from %s", (language, location, title) => {
  const { document, getById, render, details, footer } = mount(language);
  render({ location, signature: "missing", status: "unknown" });
  assert.equal(document.body.dataset.state, location);
  assert.equal(getById("title").textContent, title);
  const steps = getById("steps").children;
  assert.equal(steps.length, 2);
  assert.match(steps[0].textContent, /Bilayer\.app/);
  assert.match(steps[1].textContent, /⇧⌘A/);
  assert.equal(details.hidden, true);
  assert.equal(footer.hidden, true);
});

test("Safari localizes the same ad hoc snapshot without sending unsolicited host commands", () => {
  const { document, getById, render, details, footer, messages, fire, click } = mount("zh-CN");
  render({});
  assert.equal(getById("steps").children.length, 3);
  assert.match(getById("steps").textContent, /显示网页开发者功能.*允许未签名的扩展.*启用扩展/);
  assert.match(getById("summary").textContent, /退出 Safari 后需要重新勾选/);
  assert.equal(details.hidden, false);
  assert.equal(footer.hidden, false);
  const language = getById("language");
  language.value = "ja";
  fire(language, "change");
  assert.equal(document.documentElement.lang, "ja");
  assert.match(getById("build").textContent, /123.*アドホック署名/);
  assert.match(getById("steps").textContent, /未署名の機能拡張を許可/);
  assert.equal(getById("openLabel").textContent, "Safari の機能拡張設定を開く");
  assert.equal(getById("refreshLabel").textContent, "再確認");
  assert.deepEqual(messages, []);
  click(getById("open"));
  click(getById("refresh"));
  assert.deepEqual(messages, ["open-preferences", "refresh"]);
});

test.each([
  ["development", "Local development"],
  ["certificate", "Certificate signed"],
  ["unknown", "Unknown signature"],
])("Safari omits the unsigned build setup for %s signatures", (signature, label) => {
  const { getById, render } = mount();
  render({ signature });
  assert.ok(getById("build").textContent.includes(label));
  assert.equal(getById("steps").children.length, 1);
  assert.match(getById("steps").textContent, /Turn on the extension/);
  assert.doesNotMatch(getById("steps").textContent, /unsigned/i);
});

test("Safari clears lookup and open errors on recovery and shows site permissions", () => {
  const { getById, render, details, footer } = mount();
  render({ status: "unknown", error: "SafariServices 42" });
  assert.equal(getById("error").hidden, false);
  assert.equal(getById("error").textContent, "SafariServices 42");
  render({ status: "openFailed", error: "SafariServices 43" });
  assert.equal(getById("error").textContent, "SafariServices 43");
  assert.match(getById("summary").textContent, /⌘,/);
  assert.equal(getById("steps").children.length, 3);
  render({ status: "enabled", error: "" });
  assert.equal(getById("error").hidden, true);
  assert.equal(getById("error").textContent, "");
  assert.equal(getById("steps").children.length, 2);
  assert.match(getById("steps").textContent, /Netflix, YouTube, Bilibili, TED and Vimeo.*Authorize and enable.*Allow the video site.*reload/);
  assert.equal(details.hidden, true);
  assert.equal(footer.hidden, false);
});

test("Safari hides native actions without the WebKit bridge but keeps manual guidance", () => {
  const { getById, render, footer } = mount("en-US", false);
  render({});
  assert.equal(footer.hidden, true);
  assert.match(getById("steps").textContent, /Allow unsigned extensions/);
});
