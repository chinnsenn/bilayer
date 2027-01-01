import { test } from "vitest";
import assert from "node:assert/strict";
import { createOverlay } from "./helpers/overlayHarness.mjs";

test("unchanged subtitles retain their DOM nodes across playback frames", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({ primaryCues: [{ text: "私はいつも案内の人と" }], secondaryCues: [{ text: "我总是跟着讲解员" }] });
  const original = [primary.children[0], secondary.children[0]];
  overlay.render({ primaryCues: [{ text: "私はいつも案内の人と" }], secondaryCues: [{ text: "我总是跟着讲解员" }] });
  assert.equal(primary.children[0], original[0]);
  assert.equal(secondary.children[0], original[1]);
  assert.equal(primary.replacements, 1);
  assert.equal(secondary.replacements, 1);
});

test("subtitle text changes and disappearance still update each row independently", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({ primaryCues: [{ text: "原文" }], secondaryCues: [{ text: "旧译文" }] });
  const original = primary.children[0];
  overlay.render({ primaryCues: [{ text: "原文" }], secondaryCues: [{ text: "新译文" }] });
  assert.equal(primary.children[0], original);
  assert.equal(secondary.children[0].textContent, "新译文");
  overlay.render({ primaryCues: [], secondaryCues: [{ text: "新译文" }] });
  assert.equal(primary.hidden, true);
  assert.equal(primary.children.length, 0);
  assert.equal(secondary.hidden, false);
  assert.equal(secondary.replacements, 2);
});


test("selected UTF-16 spans render exact duplicate-surface readings and reuse normalized DOM rows", () => {
  const { overlay, primary } = createOverlay();
  const first = {
    text: "今日今日",
    annotations: [
      { start: 0, end: 2, surface: "今日", reading: "きょう", occurrenceId: "first", candidateId: "word-a" },
      { start: 2, end: 4, surface: "今日", reading: "こんにち", occurrenceId: "second", candidateId: "word-b" }
    ]
  };
  overlay.render({ primaryCues: [first], secondaryCues: [] });
  const line = primary.children[0];
  assert.equal(line.textContent, "今日きょう今日こんにち");
  assert.deepEqual(line.children.filter(({ tagName }) => tagName === "RUBY").map((ruby) => ruby.children[0].textContent),
    ["きょう", "こんにち"]);

  overlay.render({
    primaryCues: [{
      text: first.text,
      annotations: first.annotations.map(({ start, end, surface, reading }) => ({ start, end, surface, reading }))
    }],
    secondaryCues: []
  });
  assert.equal(primary.children[0], line, "materialized identity fields do not break normalized node reuse");

  overlay.render({ primaryCues: ["今日今日"], secondaryCues: [] });
  assert.notEqual(primary.children[0], line);
  assert.equal(primary.children[0].textContent, "今日今日");
});

test("matching okurigana stays outside ruby for whole-word annotation spans", () => {
  for (const [surface, reading, base, rubyReading, suffix] of [
    ["試し", "ためし", "試", "ため", "し"],
    ["食べる", "たべる", "食", "た", "べる"],
    ["申し込む", "もうしこむ", "申し込", "もうしこ", "む"],
    ["今日", "きょう", "今日", "きょう", ""],
    ["試し", "こころみ", "試し", "こころみ", ""]
  ]) {
    const { overlay, primary } = createOverlay();
    overlay.render({ primaryCues: [{ text: surface, annotations: [
      { start: 0, end: surface.length, surface, reading }
    ] }], secondaryCues: [] });
    const line = primary.children[0];
    const ruby = line.children.find(({ tagName }) => tagName === "RUBY");
    assert.equal(ruby.textContent, base + rubyReading);
    assert.equal(ruby.children[0].textContent, rubyReading);
    assert.equal(line.textContent, base + rubyReading + suffix);
  }
});

test("valid UTF-16 spans preserve surrogate pairs and invalid split, overlap, or reading data falls back to text", () => {
  const { overlay, primary } = createOverlay();
  overlay.render({ primaryCues: [{ text: "😀今日", annotations: [
    { start: 2, end: 4, surface: "今日", reading: "きょう" }
  ] }] });
  assert.equal(primary.children[0].textContent, "😀今日きょう");
  assert.equal(primary.children[0].children.find(({ tagName }) => tagName === "RUBY").textContent, "今日きょう");

  for (const [text, annotations] of [
    ["😀今日", [{ start: 1, end: 2, surface: "�", reading: "ご" }]],
    ["今日今日", [{ start: 0, end: 2, surface: "今日", reading: "きょう" }, { start: 1, end: 3, surface: "日今", reading: "にち" }]],
    ["今日", [{ start: 0, end: 2, surface: "今日", reading: "<script>" }]]
  ]) {
    overlay.render({ primaryCues: [{ text, annotations }], secondaryCues: [] });
    assert.equal(primary.children[0].textContent, text);
    assert.equal(primary.children[0].children.some(({ tagName }) => tagName === "RUBY"), false);
  }

  overlay.render({ primaryCues: [{ text: "<b>safe", annotations: [
    { start: 3, end: 7, surface: "safe", reading: "せーふ" }
  ] }], secondaryCues: [] });
  const line = primary.children[0];
  assert.equal(line.textContent, "<b>safeせーふ");
  assert.equal(line.children.some(({ tagName }) => tagName === "B" || tagName === "SCRIPT"), false);
  assert.equal(line.children.find(({ tagName }) => tagName === "RUBY").children[0].textContent, "せーふ");
});
test("multiple concurrent cues render as multiple line elements and manage visibility", () => {
  const { overlay, primary } = createOverlay();
  overlay.render({ primaryCues: [{ text: "Line 1" }, { text: "Line 2" }] });
  assert.equal(primary.children.length, 2);
  assert.equal(primary.children[0].textContent, "Line 1");
  assert.equal(primary.children[1].textContent, "Line 2");
  assert.equal(primary.hidden, false);

  overlay.render({ primaryCues: [] });
  assert.equal(primary.children.length, 0);
  assert.equal(primary.hidden, true);
});

test("applySettings writes role styles with opacity and both numeric CenterY positions", () => {
  const { overlay, host } = createOverlay();
  overlay.applySettings({
    primaryCenterY: 40,
    secondaryCenterY: 60,
    primaryFontSize: 32,
    primaryTextColor: "#ff0000",
    primaryTextOpacity: 80,
    primaryBackgroundColor: "#fff",
    primaryBackgroundOpacity: 50,
    primaryFontFamily: "rounded",
    primaryFontWeight: 800,
    primaryLineHeight: 1.4,
    primaryStrokeWidth: 2,
    primaryStrokeColor: "#000000",
    primaryMaxWidth: 80,
    secondaryFontSize: 24,
    secondaryTextColor: "#ffffff",
    secondaryTextOpacity: 100,
    secondaryBackgroundColor: "#000000",
    secondaryBackgroundOpacity: 64,
    secondaryFontFamily: "system",
    secondaryFontWeight: 700,
    secondaryLineHeight: 1.28,
    secondaryStrokeWidth: 1,
    secondaryStrokeColor: "#000000",
    secondaryMaxWidth: 86
  });

  assert.equal(host.style.position, "fixed");
  assert.equal(host.style["--primary-subtitle-center"], "40vh");
  assert.equal(host.style["--secondary-subtitle-center"], "60vh");
  assert.equal(host.style["--primary-subtitle-size"], "32px");
  assert.equal(host.style["--primary-subtitle-color"], "rgba(255, 0, 0, 0.8)");
  assert.equal(host.style["--primary-subtitle-background"], "rgba(255, 255, 255, 0.5)");
  assert.match(host.style["--primary-subtitle-font-family"], /SF Pro Rounded/);
  assert.equal(host.style["--primary-subtitle-stroke-width"], "2px");
  assert.doesNotMatch(Object.keys(host.style).join(" "), /(primary|secondary)-subtitle-offset|stack-bottom|stack-gap/);
});

test("legacy ruby/readings fields are ignored by the body-only subtitle renderer", () => {
  const { overlay, primary } = createOverlay();
  overlay.render({ primaryCues: [{ text: "明日", ruby: "{明日（あした）}", readings: { 明日: "あした" } }] });
  assert.equal(primary.children[0].textContent, "明日");
  assert.equal(primary.children[0].children.some(({ tagName }) => tagName === "RUBY"), false);
});

const PLACEHOLDER_CLASS = "subtitle-placeholder";

function isPlaceholder(node) {
  return typeof node?.className === "string" && node.className.includes(PLACEHOLDER_CLASS);
}

test("pending role renders a non-text placeholder only after the anti-flicker delay", () => {
  const { overlay, primary, clock } = createOverlay();
  overlay.render({ primaryCues: [], secondaryCues: [], pending: { primary: true } });
  assert.equal(primary.children.length, 0);
  assert.equal(primary.hidden, true);

  clock.advance(199);
  assert.equal(primary.children.length, 0);
  assert.equal(primary.hidden, true);

  clock.advance(1);
  assert.equal(primary.children.length, 1);
  assert.equal(primary.hidden, false);
  const placeholder = primary.children[0];
  assert.equal(placeholder.tagName, "DIV");
  assert.equal(placeholder.className.includes(PLACEHOLDER_CLASS), true);
  assert.equal(placeholder.textContent, "");
  assert.equal(placeholder.children.length, 1);
  assert.equal(placeholder.children[0].className, "subtitle-loading");
});

test("播放器字号按画面高度封顶：360×270 保留原型 24/28px，1100×650 用设置值", () => {
  const context = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => ({ append(node) { node.parentNode = this; } }),
    getMountFrame: () => ({ left: 0, top: 0, width: 360, height: 270 }),
  });
  context.overlay.applySettings({ ...baseSettings, primaryFontSize: 24, secondaryFontSize: 28 });
  context.overlay.render({ primaryCues: [{ text: "The train will leave in a moment." }], secondaryCues: [{ text: "火车马上就要出发了。" }] });
  assert.equal(context.host.style["--player-primary-subtitle-size"], "24px");
  assert.equal(context.host.style["--player-secondary-subtitle-size"], "28px");

  const large = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => ({ append(node) { node.parentNode = this; } }),
    getMountFrame: () => ({ left: 0, top: 0, width: 1100, height: 650 }),
  });
  large.overlay.applySettings({ ...baseSettings, primaryFontSize: 80, secondaryFontSize: 80 });
  large.overlay.render({ primaryCues: [{ text: "上" }], secondaryCues: [{ text: "下" }] });
  assert.equal(large.host.style["--player-primary-subtitle-size"], "80px");
  assert.equal(large.host.style["--player-secondary-subtitle-size"], "80px");
});

test("a second-row shimmer never moves the first row and honours reduced motion", () => {
  const context = measuredOverlay({ primaryHeight: 40, secondaryHeight: 40 });
  const { overlay, primary, secondary, host, clock, root } = context;
  overlay.applySettings({ ...baseSettings, primaryCenterY: 70, secondaryCenterY: 82 });
  overlay.render({ primaryCues: [{ text: "第一行" }], secondaryCues: [], pending: { secondary: true } });
  const upperTop = host.style["--primary-subtitle-top"];
  clock.advance(200);
  assert.equal(isPlaceholder(secondary.children[0]), true, "第二行进入等待后显示微光");
  assert.equal(host.style["--primary-subtitle-top"], upperTop, "第二行加载不移动第一行");
  // 只有一条珊瑚微光，没有三点，也没有转圈；减少动态效果时静止。
  assert.match(root.html, /width: 120px/);
  assert.match(root.html, /height: 2px/);
  assert.match(root.html, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none;[\s\S]*?transform: none;/);
});

test("placeholder never replaces real text and clears immediately when cues arrive", () => {
  const { overlay, primary, clock } = createOverlay();
  overlay.render({ primaryCues: [], pending: { primary: true } });
  clock.advance(200);
  assert.equal(isPlaceholder(primary.children[0]), true);

  overlay.render({ primaryCues: [{ text: "原文" }], pending: { primary: true } });
  assert.equal(primary.children.length, 1);
  assert.equal(isPlaceholder(primary.children[0]), false);
  assert.equal(primary.children[0].textContent, "原文");
  assert.equal(primary.hidden, false);

  clock.advance(500);
  assert.equal(primary.children.length, 1);
  assert.equal(isPlaceholder(primary.children[0]), false);
});

test("stopping pending removes the placeholder immediately without waiting", () => {
  const { overlay, primary, clock } = createOverlay();
  overlay.render({ primaryCues: [], pending: { primary: true } });
  clock.advance(200);
  assert.equal(isPlaceholder(primary.children[0]), true);

  overlay.render({ primaryCues: [], pending: {} });
  assert.equal(primary.children.length, 0);
  assert.equal(primary.hidden, true);

  clock.advance(500);
  assert.equal(primary.children.length, 0);
});

test("a role that resolves before the delay never flashes the placeholder", () => {
  const { overlay, primary, clock } = createOverlay();
  overlay.render({ primaryCues: [], pending: { primary: true } });
  clock.advance(100);
  overlay.render({ primaryCues: [{ text: "快" }], pending: { primary: true } });
  assert.equal(primary.children[0].textContent, "快");

  clock.advance(1000);
  assert.equal(primary.children.length, 1);
  assert.equal(isPlaceholder(primary.children[0]), false);
});

test("placeholder reuses the role line style contract and appearance variables", () => {
  const { overlay, primary, host, root, clock } = createOverlay();
  overlay.applySettings({
    primaryCenterY: 55,
    secondaryCenterY: 75,
    primaryFontSize: 32,
    primaryTextColor: "#ff0000",
    primaryTextOpacity: 80,
    primaryBackgroundColor: "#fff",
    primaryBackgroundOpacity: 50,
    primaryFontFamily: "rounded",
    primaryFontWeight: 800,
    primaryLineHeight: 1.4,
    primaryStrokeWidth: 2,
    primaryStrokeColor: "#000000",
    primaryMaxWidth: 80,
    secondaryFontSize: 24,
    secondaryTextColor: "#ffffff",
    secondaryTextOpacity: 100,
    secondaryBackgroundColor: "#000000",
    secondaryBackgroundOpacity: 64,
    secondaryFontFamily: "system",
    secondaryFontWeight: 700,
    secondaryLineHeight: 1.28,
    secondaryStrokeWidth: 1,
    secondaryStrokeColor: "#000000",
    secondaryMaxWidth: 86
  });

  overlay.render({ primaryCues: [], pending: { primary: true } });
  clock.advance(200);
  const placeholder = primary.children[0];
  assert.equal(placeholder.className.includes("line"), true);
  assert.equal(host.style["--primary-subtitle-size"], "32px");
  assert.equal(host.style["--primary-subtitle-color"], "rgba(255, 0, 0, 0.8)");
  assert.equal(host.style["--primary-subtitle-background"], "rgba(255, 255, 255, 0.5)");
  assert.equal(host.style["--primary-subtitle-center"], "55vh");

  assert.match(root.html, /\.subtitle\[data-role="primary"\] \.line/);
  assert.match(root.html, /\.subtitle \.line\.subtitle-placeholder/);
  assert.match(root.html, /height: 2px/);
  assert.match(root.html, /background: linear-gradient\(90deg, transparent, var\(--subtitle-loading-color, #f38160\), transparent\)/);
  assert.match(root.html, /animation: bilayer-subtitle-shimmer 1\.4s linear infinite/);
  assert.doesNotMatch(root.html, /subtitle-placeholder-dot|bilayer-placeholder-pulse/);

  overlay.render({ primaryCues: [], pending: { primary: true } });
  assert.equal(primary.children[0], placeholder);
});

test("repeated identical pending frames do not churn placeholder nodes", () => {
  const { overlay, primary, clock } = createOverlay();
  overlay.render({ primaryCues: [], pending: { primary: true } });
  clock.advance(200);
  const placeholder = primary.children[0];
  const replacements = primary.replacements;

  overlay.render({ primaryCues: [], pending: { primary: true } });
  overlay.render({ primaryCues: [], pending: { primary: true } });
  assert.equal(primary.replacements, replacements);
  assert.equal(primary.children[0], placeholder);
});

test("placeholder node is reused across repeated appear/disappear cycles without leaking", () => {
  const { overlay, primary, clock } = createOverlay();
  let firstPlaceholder;
  for (let cycle = 0; cycle < 4; cycle++) {
    overlay.render({ primaryCues: [], pending: { primary: true } });
    clock.advance(200);
    assert.equal(primary.children.length, 1);
    assert.equal(isPlaceholder(primary.children[0]), true);
    firstPlaceholder ??= primary.children[0];
    assert.equal(primary.children[0], firstPlaceholder);

    overlay.render({ primaryCues: [], pending: {} });
    assert.equal(primary.children.length, 0);
    assert.equal(primary.hidden, true);
  }

  overlay.render({ primaryCues: [{ text: "回到文本" }], pending: { primary: true } });
  clock.advance(500);
  assert.equal(primary.children.length, 1);
  assert.equal(primary.children[0].textContent, "回到文本");
});

test("primary and secondary placeholders are independent roles", () => {
  const { overlay, primary, secondary, clock } = createOverlay();
  overlay.render({
    primaryCues: [{ text: "原文" }],
    secondaryCues: [],
    pending: { primary: true, secondary: true }
  });

  assert.equal(primary.children[0].textContent, "原文");
  assert.equal(secondary.children.length, 0);

  clock.advance(200);
  assert.equal(primary.children.length, 1);
  assert.equal(isPlaceholder(primary.children[0]), false);
  assert.equal(secondary.children.length, 1);
  assert.equal(isPlaceholder(secondary.children[0]), true);
});

test("omitting pending renders exactly as before", () => {
  const { overlay, primary, secondary, clock } = createOverlay();
  overlay.render({ primaryCues: [{ text: "A" }], secondaryCues: [{ text: "B" }] });
  assert.equal(primary.children.length, 1);
  assert.equal(primary.hidden, false);
  assert.equal(primary.replacements, 1);

  const firstPrimary = primary.children[0];
  overlay.render({ primaryCues: [{ text: "A" }], secondaryCues: [{ text: "B" }] });
  assert.equal(primary.children[0], firstPrimary);
  assert.equal(primary.replacements, 1);

  overlay.render({});
  assert.equal(primary.children.length, 0);
  assert.equal(primary.hidden, true);
  assert.equal(secondary.children.length, 0);
  assert.equal(secondary.hidden, true);

  clock.advance(1000);
  assert.equal(primary.children.length, 0);
  assert.equal(secondary.children.length, 0);
});

// ===== CenterY：唯一的行定位输入 =====
const baseSettings = {
  primaryCenterY: 67, secondaryCenterY: 79,
  primaryFontSize: 26, secondaryFontSize: 28, primaryMaxWidth: 86, secondaryMaxWidth: 86
};
const snapshot = ({ host }) => JSON.parse(JSON.stringify({ style: host.style, dataset: host.dataset }));

test("missing or invalid CenterY falls back to the settingsDefaults row centers", () => {
  const reference = createOverlay();
  reference.overlay.applySettings(baseSettings);
  assert.equal(reference.host.style["--primary-subtitle-center"], "67vh");
  assert.equal(reference.host.style["--secondary-subtitle-center"], "79vh");
  for (const bad of [undefined, null, NaN, Infinity, "50", {}, -1, 101]) {
    const candidate = createOverlay();
    candidate.overlay.applySettings({ ...baseSettings, primaryCenterY: bad, secondaryCenterY: bad });
    assert.deepEqual(snapshot(candidate), snapshot(reference), String(bad));
  }
});

test("numeric CenterY positions each row by its measured box and keeps it inside the viewport area", () => {
  const ctx = createOverlay();
  const { overlay, host, primary, secondary, root } = ctx;
  overlay.applySettings({ ...baseSettings, primaryCenterY: 40, secondaryCenterY: 60 });
  assert.equal(host.style["--primary-subtitle-center"], "40vh");
  assert.equal(host.style["--secondary-subtitle-center"], "60vh");

  host.clientHeight = 720;
  primary.offsetHeight = 40;
  secondary.offsetHeight = 44;
  overlay.render({ primaryCues: [{ text: "上" }], secondaryCues: [{ text: "下" }] });
  assert.equal(host.style["--primary-subtitle-top"], "268px"); // 40% * 720 - 40 / 2
  assert.equal(host.style["--secondary-subtitle-top"], "410px"); // 60% * 720 - 44 / 2
  assert.equal(host.style["--primary-subtitle-ty"], "0px");
  assert.match(root.html,
    /\.subtitle\[data-role="primary"\] \{\s*top: var\(--primary-subtitle-top, var\(--primary-subtitle-center, 67%\)\)/);
  assert.match(root.html, /top: var\(--secondary-subtitle-top, var\(--secondary-subtitle-center, 79%\)\)/);

  // 盒高变化（换行）时中心保持，上下边随之伸缩
  primary.offsetHeight = 80;
  overlay.render({ primaryCues: [{ text: "两行\n文字" }], secondaryCues: [{ text: "下" }] });
  assert.equal(host.style["--primary-subtitle-top"], "248px");
});

test("CenterY near the edges is clamped so the box never leaves the positioning area", () => {
  const { overlay, host, primary, secondary } = createOverlay();
  overlay.applySettings({ ...baseSettings, primaryCenterY: 0, secondaryCenterY: 100 });
  host.clientHeight = 720;
  primary.offsetHeight = 60;
  secondary.offsetHeight = 60;
  overlay.render({ primaryCues: [{ text: "a" }], secondaryCues: [{ text: "b" }] });
  assert.equal(host.style["--primary-subtitle-top"], "0px");
  assert.equal(host.style["--secondary-subtitle-top"], "660px"); // 720 - 60
});

test("player mode uses % units and the fitted frame height", () => {
  const playerRoot = { append(node) { node.parentNode = this; node.isConnected = true; }, removeChild() {} };
  const { overlay, host, primary, secondary } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => playerRoot, getMountFrame: () => ({ left: 0, top: 0, width: 1280, height: 720 })
  });
  overlay.applySettings({ ...baseSettings, primaryCenterY: 25, secondaryCenterY: 70 });
  assert.equal(host.style["--primary-subtitle-center"], "25%");
  host.clientHeight = 720;
  primary.offsetHeight = 40;
  secondary.offsetHeight = 40;
  overlay.render({ primaryCues: [{ text: "a" }], secondaryCues: [{ text: "b" }] });
  assert.equal(host.style["--primary-subtitle-top"], "160px");
  assert.equal(host.style["--secondary-subtitle-top"], "484px");
});

test("without a measurable box the CSS percentage fallback stays in effect", () => {
  const { overlay, host } = createOverlay();
  overlay.applySettings({ ...baseSettings, primaryCenterY: 40, secondaryCenterY: 60 });
  overlay.render({ primaryCues: [{ text: "a" }], secondaryCues: [{ text: "b" }] });
  assert.ok(!host.style["--primary-subtitle-top"], "no px top without a measured box");
  assert.equal(host.style["--primary-subtitle-center"], "40vh");

  const noModule = createOverlay({ positionModule: "absent" });
  noModule.overlay.applySettings({ ...baseSettings, primaryCenterY: 40, secondaryCenterY: 60 });
  noModule.host.clientHeight = 720;
  noModule.primary.offsetHeight = 40;
  noModule.overlay.render({ primaryCues: [{ text: "a" }] });
  assert.ok(!noModule.host.style["--primary-subtitle-top"], "missing position module degrades to CSS fallback");
  assert.equal(noModule.host.style["--primary-subtitle-center"], "40vh");
});

test("changing CenterY rewrites only the center variables and never layout presets", () => {
  const { overlay, host } = createOverlay();
  overlay.applySettings({ ...baseSettings, primaryCenterY: 40, secondaryCenterY: 60 });
  overlay.applySettings({ ...baseSettings, primaryCenterY: 20, secondaryCenterY: 80 });
  assert.equal(host.style["--primary-subtitle-center"], "20vh");
  assert.equal(host.style["--secondary-subtitle-center"], "80vh");
  assert.equal(host.dataset.layout, undefined);
  assert.equal(host.style["--subtitle-stack-bottom"], undefined);
  assert.equal(host.style["--primary-subtitle-offset"], undefined);
});

test("getSubtitleRects returns only visible rows in viewport coordinates", () => {
  const { overlay, primary, secondary } = createOverlay();
  const box = (top) => ({ left: 10, top, right: 210, bottom: top + 30, width: 200, height: 30 });
  primary.getBoundingClientRect = () => box(100);
  secondary.getBoundingClientRect = () => box(140);
  overlay.render({ primaryCues: [], secondaryCues: [{ text: "下行" }] });
  assert.deepEqual([...overlay.getSubtitleRects()].map((rect) => ({ ...rect })), [box(140)], "hidden primary row is not reported");
  overlay.render({ primaryCues: [{ text: "上行" }], secondaryCues: [{ text: "下行" }] });
  assert.equal(overlay.getSubtitleRects().length, 2);
  overlay.render({ primaryCues: [], secondaryCues: [] });
  assert.equal(overlay.getSubtitleRects().length, 0);
});

// ===== 实测盒碰撞：DOM 替身只反映写入的 CSS，不复制避让算法 =====
function measuredOverlay({ height = 720, primaryHeight = 160, secondaryHeight = 80, ...options } = {}) {
  const context = createOverlay(options);
  const { host, primary, secondary } = context;
  host.clientHeight = height;
  for (const [role, container, naturalHeight] of [
    ["primary", primary, primaryHeight],
    ["secondary", secondary, secondaryHeight]
  ]) {
    container.naturalHeight = naturalHeight;
    Object.defineProperty(container, "offsetHeight", {
      get() {
        const limit = Number.parseFloat(host.style[`--${role}-subtitle-max-height`]);
        return Math.min(this.naturalHeight, Number.isFinite(limit) ? limit : Infinity);
      }
    });
    container.getBoundingClientRect = () => {
      const top = Number.parseFloat(host.style[`--${role}-subtitle-top`]);
      const boxHeight = container.hidden ? 0 : container.offsetHeight;
      return { left: 50, top: top + 100, right: 650, bottom: top + 100 + boxHeight, width: 600, height: boxHeight };
    };
  }
  return context;
}

function renderMeasured(context, centers = {}) {
  context.overlay.applySettings({ ...baseSettings, ...centers });
  context.overlay.render({ primaryCues: ["Tall first subtitle"], secondaryCues: ["訳文"] });
  return [...context.overlay.getSubtitleRects()].sort((left, right) => left.top - right.top);
}

function assertSeparated(rects, gap, height = 720) {
  assert.equal(rects.length, 2);
  assert.ok(rects[1].top - rects[0].bottom >= gap, `gap ${rects[1].top - rects[0].bottom} must be >= ${gap}`);
  assert.ok(rects[0].top >= 100, "upper box remains inside the positioning area");
  assert.ok(rects[1].bottom <= 100 + height, "lower box remains inside the positioning area");
}

test("tall primary subtitles move the box farther from an edge and report separated rectangles", () => {
  const context = measuredOverlay();
  const rects = renderMeasured(context);
  assertSeparated(rects, 4);
  assert.equal(rects[1].top, 628.8, "secondary keeps its configured center");
  assert.equal(rects[0].bottom, 624.8, "primary moves upward by the missing gap");
});

test("non-overlapping centers stay exact and return to their original positions after a tall cue", () => {
  const context = measuredOverlay({ primaryHeight: 40, secondaryHeight: 44 });
  const before = renderMeasured(context);
  assert.deepEqual(before.map(({ top }) => top), [562.4, 646.8]);
  context.primary.naturalHeight = 180;
  context.overlay.render({ primaryCues: ["A taller replacement"], secondaryCues: ["訳文"] });
  assertSeparated([...context.overlay.getSubtitleRects()], 4);
  context.primary.naturalHeight = 40;
  context.overlay.render({ primaryCues: ["Short again"], secondaryCues: ["訳文"] });
  assert.deepEqual([...context.overlay.getSubtitleRects()], before);
});

test("collision displacement remains bounded when either row reaches an area edge", () => {
  for (const center of [0, 100]) {
    const context = measuredOverlay();
    const rects = renderMeasured(context, { primaryCenterY: center, secondaryCenterY: center });
    assertSeparated(rects, 4);
    if (center === 0) assert.equal(rects[0].top, 100);
    else assert.equal(rects[1].bottom, 820);
  }
});

test("collision order follows measured tops even when role centers are reversed or equal", () => {
  for (const centers of [
    { primaryCenterY: 79, secondaryCenterY: 67 },
    { primaryCenterY: 50, secondaryCenterY: 50 }
  ]) {
    const context = measuredOverlay({ primaryHeight: 80, secondaryHeight: 160 });
    const rects = renderMeasured(context, centers);
    assertSeparated(rects, 4);
    assert.equal(context.secondary.getBoundingClientRect().top, rects[0].top, "taller secondary is initially above");
  }
});

test("collision resolution uses both rows when the preferred row exhausts its edge space", () => {
  const context = measuredOverlay({ primaryHeight: 400, secondaryHeight: 300 });
  const rects = renderMeasured(context, { primaryCenterY: 60, secondaryCenterY: 70 });
  assertSeparated(rects, 4);
  assert.equal(rects[0].top, 100);
  assert.equal(rects[1].top, 504);
});

test("small player collisions use the scaled existing line gap and refresh without cue replacement", () => {
  const playerRoot = {
    append(node) {
      node.parentNode = this;
    }
  };
  const context = measuredOverlay({
    height: 180,
    primaryHeight: 70,
    secondaryHeight: 40,
    coordinateSpace: "player",
    getMountTarget: () => playerRoot,
    getMountFrame: () => ({ left: 0, top: 0, width: 320, height: 180 })
  });
  assertSeparated(renderMeasured(context), 2, 180);
  const original = context.primary.children[0];
  context.primary.naturalHeight = 90;
  context.overlay.refreshLayout();
  assertSeparated([...context.overlay.getSubtitleRects()], 2, 180);
  assert.equal(context.primary.children[0], original);
});

test("a pending placeholder is separated immediately when its fake timer reveals the row", () => {
  const context = measuredOverlay();
  const { overlay, clock } = context;
  overlay.applySettings(baseSettings);
  overlay.render({ primaryCues: ["Tall first subtitle"], pending: { secondary: true } });
  assert.equal(overlay.getSubtitleRects().length, 1);
  clock.advance(200);
  assertSeparated([...overlay.getSubtitleRects()], 4);
});

test("boxes too tall to fit share bounded height and restore their full height when space returns", () => {
  const context = measuredOverlay({ height: 180, primaryHeight: 160, secondaryHeight: 80 });
  assertSeparated(renderMeasured(context), 4, 180);
  context.host.clientHeight = 720;
  context.overlay.refreshLayout();
  assert.equal(context.primary.offsetHeight, 160);
  assert.equal(context.secondary.offsetHeight, 80);
  assertSeparated([...context.overlay.getSubtitleRects()], 4);
});

test("collisions near the top move the lower row first and leave the upper row at its center", () => {
  const context = measuredOverlay();
  const rects = renderMeasured(context, { primaryCenterY: 20, secondaryCenterY: 30 });
  assertSeparated(rects, 4);
  assert.equal(rects[0].top, 164);
  assert.equal(rects[1].top, 328);
});

test("non-overlapping rows keep even a gap smaller than the collision minimum", () => {
  const context = measuredOverlay({ height: 1000, primaryHeight: 40, secondaryHeight: 40 });
  const rects = renderMeasured(context, { primaryCenterY: 40, secondaryCenterY: 44.2 });
  assert.deepEqual(rects.map(({ top }) => top), [480, 522]);
  assert.equal(rects[1].top - rects[0].bottom, 2);
});

test("hiding a colliding role restores the remaining role and repeated frames keep the resolved positions", () => {
  const context = measuredOverlay();
  const first = renderMeasured(context);
  context.overlay.render({ primaryCues: ["Tall first subtitle"], secondaryCues: ["訳文"] });
  assert.deepEqual([...context.overlay.getSubtitleRects()], first);
  context.overlay.render({ primaryCues: ["Tall first subtitle"], secondaryCues: [] });
  assert.equal(context.overlay.getSubtitleRects()[0].top, 502.4, "第二行只是此刻没有正文，第一行回到自己的位置");
  context.overlay.render({ primaryCues: ["Tall first subtitle"], secondaryCues: [], singleLine: true });
  assert.equal(context.overlay.getSubtitleRects()[0].top, 588.8, "本片只有一行时下沉");
});

test("unmount is terminal: it clears rows and the host, and later frames cannot remount it", () => {
  const { overlay, primary, secondary, host, documentElement } = createOverlay();
  overlay.render({ primaryCues: [{ text: "原文" }], secondaryCues: [{ text: "译文" }] });
  documentElement.append(host);
  assert.equal(host.isConnected, true);

  overlay.unmount();
  assert.equal(host.isConnected, false, "字幕 host 离开页面");
  assert.equal(primary.children.length, 0, "第一行清空");
  assert.equal(secondary.children.length, 0, "第二行清空");

  overlay.render({ primaryCues: [{ text: "迟到帧" }], secondaryCues: [{ text: "迟到译文" }] });
  overlay.mount();
  assert.equal(host.isConnected, false, "卸载后迟到帧不得把 host 重新挂回");
  assert.equal(primary.children.length, 0);
  assert.equal(secondary.children.length, 0);
});

// ---------------------------------------------------------------------------
// 右键命中与原始正文：DOM 里有 ruby 读音，剪贴板只能拿到 cue 原文
// ---------------------------------------------------------------------------

test("getContextTarget only reports a visible non-empty cue and keeps the original text", () => {
  const { overlay, primary, secondary } = createOverlay();
  const annotated = {
    text: "試し",
    annotations: [{ start: 0, end: 2, surface: "試し", reading: "ためし" }],
  };
  overlay.render({ primaryCues: [annotated], secondaryCues: [{ text: "试试" }] });
  primary.rect = { left: 100, top: 300, width: 500, height: 50 };
  secondary.rect = { left: 100, top: 400, width: 500, height: 50 };
  primary.children[0].rect = { left: 200, top: 300, width: 300, height: 40 };
  secondary.children[0].rect = { left: 200, top: 400, width: 300, height: 40 };
  assert.equal(primary.children[0].textContent, "試ためし", "ruby reading is rendered in the DOM");

  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 320))), { role: "primary", text: "試し" });
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 420))), { role: "secondary", text: "试试" });
  assert.equal(overlay.getContextTarget(50, 320), null, "outside any row");
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTexts())), { primary: "試し", secondary: "试试" });

  overlay.render({ primaryCues: [{ text: "   " }], secondaryCues: [] });
  primary.children[0].rect = { left: 200, top: 300, width: 300, height: 40 };
  assert.equal(overlay.getContextTarget(250, 320), null, "empty row is not a target");
});

test("same-text lines keep distinct request refs and refresh them when nodes are reused", () => {
  const { overlay, primary } = createOverlay();
  primary.rect = { left: 100, top: 300, width: 500, height: 120 };
  const requestA = { task: "translation", batchId: "block-a", cueId: "3" };
  const requestB = { task: "annotation", batchId: "ann-b", cueId: null };
  overlay.render({ primaryCues: [{ text: "同句", request: requestA }, { text: "同句", request: requestB }], secondaryCues: [] });
  primary.children[0].rect = { left: 200, top: 300, width: 300, height: 40 };
  primary.children[1].rect = { left: 200, top: 360, width: 300, height: 40 };
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 320).request)), requestA);
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 380).request)), requestB);
  // 正文完全相同不重建节点；下一次渲染必须把各自的新关联写回，不能沿用旧 source。
  overlay.render({ primaryCues: [{ text: "同句", request: requestB }, { text: "同句", request: requestA }], secondaryCues: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 320).request)), requestB);
  assert.deepEqual(JSON.parse(JSON.stringify(overlay.getContextTarget(250, 380).request)), requestA);
});

test("edit mode suppresses the context target even when the pointer is on a line", () => {
  const { overlay, primary } = createOverlay();
  overlay.render({ primaryCues: ["原文"], secondaryCues: [] });
  primary.rect = { left: 100, top: 300, width: 500, height: 50 };
  primary.children[0].rect = { left: 200, top: 300, width: 300, height: 40 };
  assert.ok(overlay.getContextTarget(250, 320));
  overlay.setEditMode({
    role: "primary",
    labels: {
      done: "完成", move: "移动", size: "字号", width: "宽度", band: "最大宽度",
      positionReadout: "位置 {{p1}}% · 画面高度",
      sizeReadout: "字号 {{p1}}px",
      widthReadout: "最大宽度 {{p1}}% · 画面宽度",
    },
  });
  assert.equal(overlay.getContextTarget(250, 320), null);
  overlay.setEditMode(null);
  assert.ok(overlay.getContextTarget(250, 320));
});

function keydown(key, extra = {}) {
  const calls = { prevented: 0, stopped: 0 };
  return {
    event: {
      key,
      isComposing: false,
      shiftKey: false,
      preventDefault() { calls.prevented++; },
      stopPropagation() { calls.stopped++; },
      ...extra,
    },
    calls,
  };
}

test("字幕行是单一 Tab 停靠点，方向键在同屏行之间推进 roving 焦点", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({ primaryCues: ["第一行", "第二行"], secondaryCues: ["译文"] });
  const lines = [primary.children[0], primary.children[1], secondary.children[0]];
  const tabindexes = () => lines.map((line) => line.getAttribute("tabindex"));
  assert.deepEqual(tabindexes(), ["0", "-1", "-1"], "只有当前行进入 Tab 序列");

  const down = keydown("ArrowDown");
  primary.dispatch("keydown", down.event);
  assert.deepEqual(tabindexes(), ["-1", "0", "-1"]);
  assert.equal(down.calls.prevented, 1, "方向键被覆盖层消费，不滚动页面");

  primary.dispatch("keydown", keydown("ArrowDown").event);
  assert.deepEqual(tabindexes(), ["-1", "-1", "0"], "越过第一行后进入第二行");
  primary.dispatch("keydown", keydown("ArrowDown").event);
  assert.deepEqual(tabindexes(), ["-1", "-1", "0"], "末行夹住，不循环出界");
  secondary.dispatch("keydown", keydown("ArrowUp").event);
  assert.deepEqual(tabindexes(), ["-1", "0", "-1"]);

  overlay.render({ primaryCues: [], secondaryCues: ["译文"] });
  assert.equal(primary.hidden, true);
  assert.equal(secondary.children[0].getAttribute("tabindex"), "0", "空行不占停靠点，剩余行接替");
});

test("Enter、Shift+F10 与菜单键在焦点行打开右键菜单意图", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({
    primaryCues: [{ text: "Hello.", request: { task: "translation", batchId: "b1", cueId: "1" } }],
    secondaryCues: ["你好。"],
  });
  primary.rect = { left: 200, top: 300, width: 800, height: 60 };
  secondary.rect = { left: 200, top: 500, width: 800, height: 60 };
  primary.children[0].rect = { left: 300, top: 300, width: 400, height: 50 };
  secondary.children[0].rect = { left: 300, top: 500, width: 400, height: 50 };
  const intents = [];
  overlay.setContextMenuHandler((intent) => intents.push(intent));

  const enter = keydown("Enter");
  primary.dispatch("keydown", enter.event);
  assert.equal(intents.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(intents[0])), {
    role: "primary",
    request: { task: "translation", batchId: "b1", cueId: "1" },
    clientX: 500,
    clientY: 325,
  });
  assert.equal(enter.calls.prevented, 1);

  primary.dispatch("keydown", keydown("ArrowDown").event);
  const f10 = keydown("F10", { shiftKey: true });
  secondary.dispatch("keydown", f10.event);
  assert.equal(intents.length, 2);
  assert.equal(intents[1].role, "secondary");
  assert.equal(intents[1].clientX, 500);
  assert.equal(intents[1].clientY, 525);
  assert.equal(f10.calls.prevented, 1, "Shift+F10 打开菜单");

  secondary.dispatch("keydown", keydown("ContextMenu").event);
  assert.equal(intents.length, 3, "键盘菜单键同样打开");

  overlay.setEditMode({
    role: "primary",
    labels: {
      done: "完成", move: "移动", size: "字号", width: "宽度", band: "最大宽度",
      positionReadout: "位置 {{p1}}% · 画面高度",
      sizeReadout: "字号 {{p1}}px",
      widthReadout: "最大宽度 {{p1}}% · 画面宽度",
    },
  });
  primary.dispatch("keydown", keydown("Enter").event);
  assert.equal(intents.length, 3, "调整模式内不弹菜单");
});

test("restoreContextFocus 在菜单关闭后把焦点还给原行", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({ primaryCues: ["第一行"], secondaryCues: ["第二行"] });
  const second = secondary.children[0];
  let focused = 0;
  second.focus = () => { focused++; };
  primary.dispatch("keydown", keydown("ArrowDown").event);
  assert.equal(focused, 1, "roving 移动同时移动真实焦点");
  focused = 0;
  overlay.restoreContextFocus();
  assert.equal(focused, 1);
  assert.equal(second.getAttribute("tabindex"), "0");
});

test("焦点行带菜单触发器语义与各自的可访问名，非焦点行不带", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.setLineLabels({ primary: "第一字幕行操作", secondary: "第二字幕行操作" });
  overlay.render({ primaryCues: ["第一行"], secondaryCues: ["第二行"] });
  const first = primary.children[0];
  const second = secondary.children[0];
  assert.equal(first.getAttribute("aria-haspopup"), "menu");
  assert.equal(first.getAttribute("aria-label"), "第一字幕行操作");
  assert.equal(first.getAttribute("role"), "button");
  assert.equal(second.getAttribute("aria-haspopup"), null);
  assert.equal(second.getAttribute("aria-label"), null);
  assert.equal(second.getAttribute("role"), null);

  primary.dispatch("keydown", keydown("ArrowDown").event);
  assert.equal(first.getAttribute("aria-haspopup"), null);
  assert.equal(first.getAttribute("aria-label"), null);
  assert.equal(first.getAttribute("role"), null);
  assert.equal(second.getAttribute("aria-haspopup"), "menu");
  assert.equal(second.getAttribute("aria-label"), "第二字幕行操作");
  assert.notEqual(first.getAttribute("aria-label"), second.getAttribute("aria-label"));
});

test("最后一条 cue 消失时焦点落在 host，行重新出现后回到第一行", () => {
  const { overlay, primary, document, host } = createOverlay();
  overlay.setLineLabels({ primary: "第一字幕行操作", secondary: "第二字幕行操作" });
  overlay.render({ primaryCues: ["第一行"], secondaryCues: [] });
  primary.children[0].focus();
  primary.dispatch("focusin", {});

  overlay.render({ primaryCues: [], secondaryCues: [] });
  assert.equal(document.activeElement, host);
  assert.equal(host.tabIndex, -1, "host 只接收程序化焦点，不进入 Tab 顺序");

  overlay.render({ primaryCues: ["又出现了"], secondaryCues: [] });
  assert.equal(document.activeElement, primary.children[0], "可见行回来后焦点随 roving 停靠点");
  assert.equal(primary.children[0].getAttribute("tabindex"), "0");
});

test("每个手柄在调整模式有字段可访问名，退出后清名", () => {
  const labels = {
    done: "完成",
    move: "移动",
    size: "字号",
    width: "最大宽度",
    band: "最大宽度",
    positionReadout: "位置 {{p1}}% · 画面高度",
    sizeReadout: "字号 {{p1}}px",
    widthReadout: "最大宽度 {{p1}}% · 画面宽度",
  };
  const { overlay, edit } = createOverlay();
  overlay.setEditMode({ role: "primary", labels });
  for (const kind of ["size-top", "size-bottom"]) {
    assert.equal(edit.grips[kind].hidden, true);
    assert.equal(edit.grips[kind].getAttribute("role"), null);
  }
  for (const kind of ["width-left", "width-right"]) {
    assert.equal(edit.grips[kind].getAttribute("aria-label"), labels.width);
    assert.equal(edit.grips[kind].getAttribute("role"), "slider");
  }

  overlay.setEditMode(null);
  for (const grip of Object.values(edit.grips)) {
    assert.equal(grip.getAttribute("aria-label"), null, "退出后不留旧字段名");
    assert.equal(grip.getAttribute("role"), null, "退出后清除隐藏手柄的 slider 语义");
    assert.equal(grip.hidden, true);
  }

});

test("空格键与 Enter 一样打开焦点行菜单", () => {
  const { overlay, primary, secondary } = createOverlay();
  overlay.render({
    primaryCues: [{ text: "Hello.", request: { task: "translation", batchId: "b1", cueId: "1" } }],
    secondaryCues: ["你好。"],
  });
  primary.rect = { left: 200, top: 300, width: 800, height: 60 };
  secondary.rect = { left: 200, top: 500, width: 800, height: 60 };
  primary.children[0].rect = { left: 300, top: 300, width: 400, height: 50 };
  secondary.children[0].rect = { left: 300, top: 500, width: 400, height: 50 };
  const intents = [];
  overlay.setContextMenuHandler((intent) => intents.push(intent));

  const space = keydown(" ");
  primary.dispatch("keydown", space.event);
  assert.equal(intents.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(intents[0])), {
    role: "primary",
    request: { task: "translation", batchId: "b1", cueId: "1" },
    clientX: 500,
    clientY: 325,
  });
  assert.equal(space.calls.prevented, 1, "空格被覆盖层消费，不触发站点播放/暂停");
  assert.equal(space.calls.stopped, 1);
});

test("重复同帧渲染不重新读取播放器几何，仅在显式布局失效时测量", () => {
  let measurements = 0;
  const frame = { left: 10, top: 20, width: 960, height: 540 };
  const mountTarget = { append(host) { host.parentNode = this; host.isConnected = true; } };
  const { overlay } = createOverlay({
    coordinateSpace: "player",
    getMountTarget: () => mountTarget,
    getMountFrame: () => {
      measurements += 1;
      return frame;
    },
  });
  overlay.render({ primaryCues: [{ text: "一行" }], secondaryCues: ["二行"] });
  assert.equal(measurements, 1, "首帧必须测量播放器几何");
  overlay.render({ primaryCues: [{ text: "一行" }], secondaryCues: ["二行"] });
  overlay.render({ primaryCues: [{ text: "换了一行" }], secondaryCues: ["二行"] });
  assert.equal(measurements, 1, "同帧或仅正文变化时不得每帧读取播放器几何");
  overlay.refreshLayout();
  assert.equal(measurements, 2, "显式布局失效必须重新测量");
});
