// [INPUT]: 宿主控制器、欢迎页资源夹具、安装页和 WebKit 消息桥。
// [OUTPUT]: 校验主执行器边界、离线主题、用户步骤、签名和临时扩展操作。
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

test("Safari language picker matches all locales in extension/locales/index.json", () => {
  const registry = JSON.parse(readFileSync(new URL("../../extension/locales/index.json", import.meta.url), "utf8"));
  const options = [...html.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
    .map(([, value, label]) => ({ id: value, autonym: label }));
  assert.deepEqual(options, registry.map(({ id, autonym }) => ({ id, autonym })));
});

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
  const appear = controller.match(/func viewWillAppear\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";
  const disappear = controller.match(/func viewWillDisappear\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";
  const poll = controller.match(/func pollStatus\(\) \{([\s\S]*?)\n    \}/)?.[1] ?? "";
  assert.match(appear, /startPolling\(\)/);
  assert.match(disappear, /stopPolling\(\)/);
  assert.match(poll, /Task\s*\{\s*@MainActor\b[\s\S]*?await SFSafariExtensionManager\.stateOfSafariExtension\([\s\S]*?current == self\.revision[\s\S]*?self\.render\(/);
  assert.match(controller, /NSRunningApplication\.runningApplications\(withBundleIdentifier:\s*Self\.safariBundleID\)/);
  assert.match(controller, /"com\.apple\.Safari"/);
  assert.match(controller, /didLaunchApplicationNotification/);
  assert.match(controller, /didTerminateApplicationNotification/);
  assert.match(controller, /case\s+"quit-safari":/);
});

function mount(language = "en-US", withBridge = true) {
  const dom = createDom();
  const { document, window } = dom;
  let change;
  window.matchMedia = (query) => {
    assert.equal(query, "(prefers-color-scheme: dark)");
    return { matches: true, addEventListener: (_, listener) => { change = listener; } };
  };
  for (const [, tag, attributes] of html.matchAll(/<(\w+)\b([^>]*)>/g)) {
    const id = attributes.match(/\bid="([^"]+)"/)?.[1];
    if (!id && tag !== "footer") continue;
    const node = document.createElement(tag);
    if (id) node.id = id;
    node.hidden = /\bhidden\b/.test(attributes);
    document.body.append(node);
  }
  const messages = [];
  if (withBridge) window.webkit = { messageHandlers: { controller: { postMessage: (message) => messages.push(message) } } };
  guide.runInNewContext({ document, window, navigator: { language } });
  return {
    ...dom, messages, setDark: (matches) => change({ matches }), footer: document.querySelector("footer"),
    render: (snapshot) => window.installState({
      location: "installed", signature: "adhoc", status: "disabled", build: "123",
      extensionPath: "/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex/Contents/Resources", ...snapshot,
    }),
  };
}

function next(dom) {
  dom.click(dom.getById("next"));
}

function reachEnablement(dom) {
  next(dom);
  for (let index = 0; index < 3 && dom.getById("confirmation").hidden; index++) next(dom);
}

function confirmEnabled(dom) {
  const input = dom.getById("enabledConfirm");
  input.checked = true;
  dom.fire(input, "change");
}

test("Safari follows system appearance without changing the user's current action", () => {
  const dom = mount();
  dom.render({});
  next(dom);
  next(dom);
  assert.equal(dom.getById("subprogress").textContent, "Action 2/4");
  dom.setDark(false);
  dom.render({ status: "enabled" });
  assert.equal(dom.document.body.dataset.bl2Theme, "light");
  assert.equal(dom.getById("progress").textContent, "Step 2 of 3");
  assert.equal(dom.getById("subprogress").textContent, "Action 2/4");
  assert.deepEqual(dom.messages, []);
});

test("Safari never skips setup from an enabled state before the user confirms the extension", () => {
  const dom = mount();
  dom.render({ status: "enabled" });
  assert.equal(dom.getById("progress").textContent, "Step 1 of 3");
  assert.equal(dom.getById("title").textContent, "App installed");
  next(dom);
  assert.equal(dom.getById("title").textContent, "Show developer settings");
  assert.equal(dom.getById("steps").children.length, 1);
  assert.match(dom.getById("steps").textContent, /Show features for web developers/);
  for (let index = 0; index < 3; index++) next(dom);
  assert.equal(dom.getById("title").textContent, "Enable and confirm");
  assert.equal(dom.getById("next").disabled, true);
  next(dom);
  assert.equal(dom.getById("progress").textContent, "Step 2 of 3");
  confirmEnabled(dom);
  next(dom);
  assert.equal(dom.getById("progress").textContent, "Step 3 of 3");
  assert.match(dom.getById("steps").textContent, /Choose video sites.*Allow the video site/);
});

test("Safari exposes contextual controls only on their own tutorial action", () => {
  const dom = mount();
  dom.render({});
  next(dom);
  assert.equal(dom.getById("copyOpen").hidden, true);
  assert.equal(dom.getById("copy").hidden, true);
  assert.equal(dom.getById("open").hidden, false);
  assert.equal(dom.getById("confirmation").hidden, true);
  assert.equal(dom.getById("temporary").hidden, true);
  next(dom);
  assert.equal(dom.getById("title").textContent, "Allow unsigned extensions");
  assert.equal(dom.getById("copyOpen").hidden, true);
  next(dom);
  assert.equal(dom.getById("title").textContent, "Add Bilayer");
  assert.equal(dom.getById("copyOpen").hidden, false);
  assert.equal(dom.getById("copy").hidden, true);
  assert.equal(dom.getById("open").hidden, true);
  assert.equal(dom.getById("refresh").hidden, true);
  assert.equal(dom.getById("temporary").hidden, false);
  assert.equal(dom.getById("next").hidden, false);
  assert.equal(dom.getById("next").disabled, false);
  assert.equal(dom.getById("visual").hidden, false);
  next(dom);
  assert.equal(dom.getById("title").textContent, "Enable and confirm");
  assert.equal(dom.getById("subprogress").textContent, "Action 4/4");
  assert.equal(dom.getById("copyOpen").hidden, true);
  assert.equal(dom.getById("copy").hidden, true);
  assert.equal(dom.getById("open").hidden, false);
  assert.equal(dom.getById("refresh").hidden, false);
  assert.equal(dom.getById("confirmation").hidden, false);
  assert.equal(dom.getById("next").disabled, true);
});

test("Safari keeps earlier actions reachable after user-confirmed enablement", () => {
  const dom = mount();
  dom.render({ status: "enabled" });
  reachEnablement(dom);
  confirmEnabled(dom);
  next(dom);
  dom.click(dom.getById("back"));
  assert.equal(dom.getById("title").textContent, "Enable and confirm");
  for (let index = 0; index < 3; index++) dom.click(dom.getById("back"));
  assert.equal(dom.getById("title").textContent, "Show developer settings");
  dom.click(dom.getById("back"));
  assert.equal(dom.getById("progress").textContent, "Step 1 of 3");
  assert.match(dom.getById("steps").textContent, /Copy the app/);
});

test("Safari help uses its own page and returns to the same action", () => {
  const dom = mount();
  dom.render({});
  next(dom);
  next(dom);
  next(dom);
  dom.click(dom.getById("help"));
  assert.equal(dom.getById("title").textContent, "Setup help");
  assert.equal(dom.getById("steps").hidden, true);
  assert.equal(dom.getById("visual").hidden, true);
  assert.equal(dom.getById("copyOpen").hidden, true);
  assert.equal(dom.getById("copy").hidden, false);
  assert.equal(dom.getById("open").hidden, false);
  assert.equal(dom.getById("next").hidden, true);
  assert.equal(dom.getById("backLabel").textContent, "Back to setup");
  assert.match(dom.getById("summary").textContent, /Run only the copy in Applications/);
  dom.click(dom.getById("back"));
  assert.equal(dom.getById("title").textContent, "Add Bilayer");
  assert.equal(dom.getById("subprogress").textContent, "Action 3/4");
});

test("Safari resolves regional locales and falls back to English for unsupported tags", () => {
  for (const [tag, expectedLang, expectedTitle] of [
    ["de-DE", "de", "App installiert"],
    ["zh-TW", "zh-TW", "應用程式已安裝"],
    ["pt-BR", "pt-BR", "App instalado"],
    ["ko-KR", "ko", "앱 설치됨"],
    ["fr-FR", "fr", "App installée"],
    ["es-ES", "es", "App instalada"],
    ["sv-SE", "en", "App installed"],
  ]) {
    const dom = mount(tag);
    dom.render({});
    assert.equal(dom.document.documentElement.lang, expectedLang, tag);
    assert.equal(dom.getById("title").textContent, expectedTitle, tag);
  }
});

test("Safari waits for installation facts and distinguishes a missing bundled extension", () => {
  const { document, getById, render, footer } = mount("sv-SE");
  assert.equal(document.documentElement.lang, "en");
  assert.equal(document.body.dataset.state, "checking");
  assert.equal(getById("progress").textContent, "Step 1 of 3");
  assert.equal(getById("steps").hidden, true);
  assert.equal(getById("visual").hidden, true);
  assert.equal(getById("next").disabled, true);
  assert.equal(getById("nativeActions").hidden, true);
  assert.equal(footer.hidden, false);
  render({ signature: "missing", status: "unknown" });
  assert.equal(document.body.dataset.state, "missing");
  assert.match(getById("summary").textContent, /copy the entire app again/);
  assert.equal(getById("steps").hidden, true);
  assert.equal(getById("visual").hidden, true);
  assert.equal(getById("next").disabled, true);
  assert.equal(getById("help").hidden, true);
});

test.each([
  ["zh-Hans", "image", "请先从磁盘映像安装"],
  ["ja-JP", "translocated", "一時的な場所から起動しています"],
  ["en-GB", "outside", "Open Bilayer from Applications"],
])("Safari prioritizes install location in %s when launched from %s", (language, location, title) => {
  const { document, getById, render } = mount(language);
  render({ location, signature: "missing", status: "enabled" });
  assert.equal(document.body.dataset.state, location);
  assert.equal(getById("title").textContent, title);
  assert.equal(getById("steps").children.length, 2);
  assert.match(getById("steps").textContent, /Bilayer\.app.*⇧⌘A/);
  assert.equal(getById("next").disabled, true);
  assert.equal(getById("nativeActions").hidden, true);
  assert.equal(getById("help").hidden, true);
});

test("Safari localizes the current action without unsolicited native operations", () => {
  const dom = mount("zh-CN");
  const { document, getById, render, messages, fire, click, window } = dom;
  render({});
  next(dom);
  assert.match(getById("steps").textContent, /显示网页开发者功能/);
  next(dom);
  assert.match(getById("steps").textContent, /允许未签名的扩展/);
  assert.match(getById("summary").textContent, /不会添加扩展.*退出 Safari 后需重新允许/);
  next(dom);
  assert.match(getById("steps").textContent, /添加临时扩展/);
  assert.equal(getById("copyOpen").hidden, false);
  assert.equal(getById("copy").hidden, true);
  assert.equal(getById("open").hidden, true);
  assert.equal(getById("visual").hidden, false);
  const language = getById("language");
  language.value = "ja";
  fire(language, "change");
  assert.equal(document.documentElement.lang, "ja");
  assert.match(getById("build").textContent, /123.*アドホック署名/);
  assert.equal(getById("subprogress").textContent, "手順 3/4");
  assert.match(getById("steps").textContent, /一時的な機能拡張を追加/);
  assert.equal(getById("openLabel").textContent, "Safari の設定を開く");
  assert.deepEqual(messages, []);
  click(getById("copyOpen"));
  window.extensionPathCopied(true);
  assert.equal(getById("copyOpenLabel").textContent, "コピー済み・設定を開きました");
  assert.match(getById("visual").textContent, /パスをコピーしました/);
  next(dom);
  click(getById("open"));
  click(getById("refresh"));
  assert.deepEqual(messages, ["copy-and-open-preferences", "open-preferences", "refresh"]);
});

test("selected guide language stays pure across copy, mockups and Safari menu names", () => {
  const dom = mount("zh-CN");
  dom.render({ systemLanguage: "ja-JP", status: "enabled" });
  next(dom);
  assert.equal(dom.getById("visual").hidden, false);
  assert.match(dom.getById("steps").textContent, /设置.*高级.*显示网页开发者功能/);
  assert.match(dom.getById("visual").textContent, /高级.*开发者.*扩展.*显示网页开发者功能/);
  assert.doesNotMatch(dom.getById("steps").textContent + dom.getById("visual").textContent, /デベロッパ|設定|詳細|機能拡張/);
  next(dom);
  assert.match(dom.getById("steps").textContent, /允许未签名的扩展/);
  next(dom);
  assert.match(dom.getById("steps").textContent, /添加临时扩展/);
  assert.match(dom.getById("steps").textContent, /复制路径并打开 Safari 设置/);
  const language = dom.getById("language");
  language.value = "ja";
  dom.fire(language, "change");
  assert.match(dom.getById("steps").textContent, /一時的な機能拡張を追加/);
  assert.match(dom.getById("visual").textContent, /デベロッパ|一時的な機能拡張を追加/);
});

test.each([
  ["development", "Local development"],
  ["certificate", "Certificate signed"],
  ["unknown", "Unknown signature"],
])("Safari uses one native enablement action for %s signatures", (signature, label) => {
  const dom = mount();
  dom.render({ signature });
  next(dom);
  assert.ok(dom.getById("build").textContent.includes(label));
  assert.equal(dom.getById("steps").children.length, 1);
  assert.equal(dom.getById("title").textContent, "Enable and confirm");
  assert.doesNotMatch(dom.getById("steps").textContent, /unsigned/i);
  assert.equal(dom.getById("copyOpen").hidden, true);
  assert.equal(dom.getById("copy").hidden, true);
  assert.equal(dom.getById("confirmation").hidden, false);
});

test("Safari clears errors without skipping actions or confirming enablement", () => {
  const dom = mount();
  dom.render({ status: "unknown", error: "SafariServices 42" });
  next(dom);
  assert.equal(dom.getById("error").textContent, "SafariServices 42");
  dom.render({ status: "openFailed", error: "SafariServices 43" });
  assert.equal(dom.getById("error").textContent, "SafariServices 43");
  assert.equal(dom.getById("steps").children.length, 1);
  for (let index = 0; index < 3; index++) next(dom);
  assert.match(dom.getById("stateHint").textContent, /manually/);
  dom.render({ status: "enabled", error: "" });
  assert.equal(dom.getById("error").hidden, true);
  assert.equal(dom.getById("error").textContent, "");
  assert.equal(dom.getById("progress").textContent, "Step 2 of 3");
  assert.equal(dom.getById("next").disabled, true);
  confirmEnabled(dom);
  next(dom);
  assert.match(dom.getById("steps").textContent, /Netflix, YouTube, Bilibili, TED and Vimeo.*Allow the video site.*reload/);
  assert.equal(dom.getById("visual").hidden, false);
  assert.equal(dom.getById("nativeActions").hidden, true);
  assert.equal(dom.getById("next").hidden, false);
  assert.equal(dom.getById("next").disabled, false);
  assert.equal(dom.getById("nextLabel").textContent, "Done");
  dom.click(dom.getById("next"));
  assert.deepEqual(dom.messages, ["close-window"]);
});

test("a temporarily loaded extension can be confirmed even when its native ID is unknown", () => {
  const dom = mount();
  dom.render({ status: "unknown", error: "SafariServices 1" });
  reachEnablement(dom);
  confirmEnabled(dom);
  next(dom);
  assert.equal(dom.getById("progress").textContent, "Step 3 of 3");
  dom.render({ status: "checking", error: "" });
  assert.equal(dom.getById("progress").textContent, "Step 3 of 3");
});

test("moving away from the installed copy resets actions and clears confirmation", () => {
  const dom = mount();
  dom.render({ status: "enabled" });
  reachEnablement(dom);
  confirmEnabled(dom);
  next(dom);
  dom.render({ location: "image" });
  assert.equal(dom.getById("progress").textContent, "Step 1 of 3");
  assert.equal(dom.getById("enabledConfirm").checked, false);
  assert.equal(dom.getById("next").disabled, true);
});

test("Safari keeps manual tutorial navigation and help without the native bridge", () => {
  const dom = mount("en-US", false);
  dom.render({});
  next(dom);
  assert.equal(dom.getById("nativeActions").hidden, true);
  assert.equal(dom.footer.hidden, false);
  assert.equal(dom.getById("title").textContent, "Show developer settings");
  assert.equal(dom.getById("help").hidden, false);
  dom.click(dom.getById("help"));
  assert.equal(dom.getById("title").textContent, "Setup help");
});

test("Safari running warning shows on Step 1, handles sandbox quit fallback, and clears when Safari quits", () => {
  const dom = mount("zh-CN");
  dom.render({ safariRunning: "true" });
  assert.equal(dom.getById("safariRunning").hidden, false);
  assert.equal(dom.getById("quitSafari").hidden, false);
  assert.equal(dom.getById("next").disabled, false);
  assert.match(dom.getById("safariRunningText").textContent, /Safari 正在运行.*⌘Q/);
  dom.click(dom.getById("quitSafari"));
  assert.deepEqual(dom.messages, ["quit-safari"]);
  dom.window.safariQuitResult(false);
  assert.match(dom.getById("safariRunningText").textContent, /已切到 Safari.*⌘Q/);
  next(dom);
  assert.equal(dom.getById("safariRunning").hidden, true);
  dom.click(dom.getById("back"));
  assert.equal(dom.getById("safariRunning").hidden, false);
  dom.render({ safariRunning: "false" });
  assert.equal(dom.getById("safariRunning").hidden, true);
  dom.render({ safariRunning: "true" });
  assert.match(dom.getById("safariRunningText").textContent, /Safari 正在运行.*⌘Q/);
});
