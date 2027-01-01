// [INPUT]: 真实入口、传输、UI 状态与固定宿主端口。
// [OUTPUT]: 提供 surface 的有限域状态和独立判据。
// [POS]: invariant 界面与内容入口的 runtime 规约。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { test } from "vitest";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createMessageRouter } from "../../extension/src/background/message_router";
import { activeMatchPatterns } from "../../extension/src/siteRegistry";
import { createContextTransport } from "../../extension/src/content/extensionTransport";
import { layoutSubtitleBoxes } from "../../extension/src/subtitleGeometry";
import { stepRovingIndex } from "../../extension/src/content/overlayFocus";
import { DEFAULT_GUIDANCE } from "../../extension/src/settingsDefaults";
import { claimAiDemandPrompt, dismissAiDemandPrompts } from "../../extension/src/onboardingPolicy";
import { completeWelcome } from "../../ui/src/onboarding/completion";
import { buildPopupModel } from "../../ui/src/popup/model";
import { pickDensity, placePanel } from "../../ui/src/player-menu/fit";
import { stepValue } from "../../ui/src/components/soft/stepper";
import { parseNumericInput } from "../../ui/src/settings/appearance/numeric";
import { createSettingsGuide, initialGroup, tabUrl } from "../../ui/src/settings/shell";
import { modelsFromResult, filterModels } from "../../ui/src/settings/services/diagnostics";
import { resolveNativeCopyLocale } from "../../extension/src/i18n";
import { createDrawerMotionController } from "../../dev/ui-preview/drawerMotion";

const settle = () => Promise.resolve();
const record = (id, count, extra = {}) => console.log(JSON.stringify({ id, count, ...extra }));

test("E11 real WXT entry definitions invoke only their designated work when started", async () => {
  const calls = [];
  const descriptors = [
    ["background", "installBackground", "../extension/src/background/service_worker"],
    ["bilayer.content", "startContent", "../extension/src/content/content"],
    ["netflix-page-bridge", "installNetflixPageBridge", "../extension/src/page/netflix-page-bridge"],
    ["youtube-page-bridge", "installYouTubePageBridge", "../extension/src/page/youtube-page-bridge"],
    ["bilibili-page-bridge", "installBilibiliPageBridge", "../extension/src/page/bilibili-page-bridge"],
  ];
  const { modules } = await loadModuleGraph({
    modules: Object.fromEntries(descriptors.map(([name]) => [name, new URL(`../../entrypoints/${name}.ts`, import.meta.url)])),
    stubs: descriptors.map(([name, symbol, specifier]) => ({ specifier, code: `export function ${symbol}() { started(${JSON.stringify(name)}); }` })),
    globals: { started: (name) => calls.push(name) },
  });
  assert.deepEqual(calls, []);
  const content = modules["bilayer.content"].default;
  assert.deepEqual(Array.from(content.matches).sort(), [...activeMatchPatterns("static")].sort());
  assert.equal(content.runAt, "document_start");
  for (const [name] of descriptors) await modules[name].default.main();
  assert.deepEqual(calls, descriptors.map(([name]) => name));
  record("E11", descriptors.length);
});

test("E12 content transport settles precisely once over callback and Promise orderings", async () => {
  const results = ["ok", "failure", "invalid"];
  let count = 0;
  for (const first of ["callback", "promise"]) for (const cb of results) for (const pr of results) {
    const response = [];
    const promise = Promise.withResolvers();
    let callback, lost = 0;
    const runtime = { runtime: { id: "fixture", lastError: null, sendMessage(_message, done) { callback = done; return promise.promise; } } };
    createContextTransport(runtime, { disposed: () => false, lost: () => lost++ })({}, (...args) => response.push(args));
    const message = (result) => result === "invalid" ? "Extension context invalidated" : "ordinary failure";
    const finishCallback = () => {
      runtime.runtime.lastError = cb === "ok" ? null : { message: message(cb) };
      callback("callback");
      runtime.runtime.lastError = null;
    };
    const finishPromise = () => pr === "ok" ? promise.resolve("promise") : promise.reject(new Error(message(pr)));
    if (first === "callback") { finishCallback(); finishPromise(); }
    else { finishPromise(); await settle(); finishCallback(); }
    await settle();
    const winner = first === "callback" ? cb : pr;
    assert.equal(response.length, 1);
    assert.equal(response[0][0], winner === "ok" ? first : undefined);
    assert.equal(response[0][1]?.message, winner === "ok" ? undefined : message(winner));
    assert.equal(lost, Number(winner === "invalid"));
    count++;
  }
  for (const disposed of [false, true]) for (const identified of [false, true]) {
    let sent = 0, lost = 0, answered = 0;
    const runtime = { runtime: { id: identified ? "fixture" : "", sendMessage(_message, done) { sent++; done(); } } };
    createContextTransport(runtime, { disposed: () => disposed, lost: () => lost++ })({}, () => answered++);
    assert.deepEqual([sent, lost, answered], [Number(!disposed && identified), Number(!disposed && !identified), 1]);
    count++;
  }
  record("E12", count);
});

test("E13 overlay geometry stays within its frame and focus stays within visible rows", () => {
  let layout = 0, focus = 0;
  for (const area of [12, 20, 64]) for (const a of [0, 5, 15, 80]) for (const b of [0, 5, 15, 80]) {
    for (const x of [0, 50, 100]) for (const y of [0, 50, 100]) for (const gap of [0, 4]) {
      const boxes = layoutSubtitleBoxes({ primary: x, secondary: y }, { primary: a, secondary: b }, area, gap);
      assert.deepEqual(boxes.map(({ role }) => role), [a ? "primary" : null, b ? "secondary" : null].filter(Boolean));
      for (const { role, top, height, clipped } of boxes) {
        assert.ok(top >= 0 && height >= 0 && top + height <= area + 1e-8);
        assert.equal(clipped, height < (role === "primary" ? a : b) || boxes.some((box) => box.height < (box.role === "primary" ? a : b)));
      }
      const [upper, lower] = [...boxes].sort((left, right) => left.top - right.top);
      if (lower) assert.ok(upper.top + upper.height <= lower.top + 1e-8);
      layout++;
    }
  }
  for (let length = 0; length <= 5; length++) for (let current = -1; current <= length; current++) for (const direction of [-1, 1]) {
    const next = stepRovingIndex(current, length, direction);
    const expected = length === 0 ? -1 : Math.max(0, Math.min(length - 1, current < 0 || current >= length ? 0 : current + direction));
    assert.equal(next, expected);
    focus++;
  }
  record("E13", layout + focus, { layout, focus });
});

test("E14 guidance claim budget is closed under all Boolean playback conditions", () => {
  const events = Array.from({ length: 16 }, (_, mask) => ({ eligiblePlayback: Boolean(mask & 1),
    hasHumanSubtitleInMyLanguage: Boolean(mask & 2), providerConnected: Boolean(mask & 4), shownThisPlayback: Boolean(mask & 8) }));
  const queue = [DEFAULT_GUIDANCE];
  const key = (state) => `${state.aiPromptCount}/${state.aiPromptDismissed}`;
  const visited = new Set(queue.map(key));
  let count = 0;
  for (const state of queue) for (const ctx of [...events, null]) {
    let next;
    if (ctx === null) {
      next = dismissAiDemandPrompts(state);
      assert.equal(next.aiPromptDismissed, true);
      assert.equal(next.aiPromptCount, state.aiPromptCount);
    } else {
      const claim = claimAiDemandPrompt(state, ctx);
      const shouldAllow = ctx === events[1] && !state.aiPromptDismissed && state.aiPromptCount < 3;
      assert.equal(claim.allowed, shouldAllow);
      next = claim.guidance;
      assert.equal(next.aiPromptCount, state.aiPromptCount + Number(shouldAllow));
      assert.equal(next.aiPromptDismissed, state.aiPromptDismissed);
    }
    assert.ok(next.aiPromptCount >= 0 && next.aiPromptCount <= 3);
    if (!visited.has(key(next))) { queue.push(next); visited.add(key(next)); }
    count++;
  }
  assert.equal(visited.size, 8);
  record("E14", count, { states: visited.size });
});

test("E15 welcome only marks completion after success and popup gates status by current identity", async () => {
  let welcome = 0, popup = 0;
  for (const skipped of [false, true]) for (const service of [undefined, true, false, "reject"]) for (const writes of [false, true]) {
    const patches = [];
    const storage = { async write(patch) { patches.push(patch); if (!writes) throw new Error("write failed"); } };
    const serviceSaved = service === "reject" ? Promise.reject(new Error("save failed")) : service === undefined ? undefined : Promise.resolve(service);
    const result = await completeWelcome(storage, { skipped, language: "ja", serviceSaved });
    const shouldWrite = service === true || service === undefined;
    assert.equal(result, shouldWrite && writes);
    assert.deepEqual(patches, shouldWrite ? [{ myLanguage: "ja", onboardingCompleted: true }] : []);
    welcome++;
  }
  const url = "https://www.netflix.com/watch/42";
  for (const enabled of [false, true]) for (const authorized of [false, true]) for (const siteEnabled of [false, true]) {
    for (const sameMedia of [false, true]) for (const second of ["ready", "waiting", "off", "error"]) {
      const response = { url, siteId: "netflix", contextKey: "netflix:42", mediaId: sameMedia ? "netflix:42" : "netflix:43",
        subtitleAvailability: "available", resolved: { first: { status: "ready" }, second: { status: second } } };
      const view = buildPopupModel(url, { enabled, sites: { netflix: siteEnabled } }, authorized, response);
      const expected = !enabled ? "disabled" : !authorized ? "unauthorized" : !siteEnabled ? "disabled" : !sameMedia ? "disconnected"
        : ({ ready: "ready", waiting: "ready", off: "firstOnly", error: "secondUnavailable" })[second];
      assert.equal(view.status, expected);
      assert.equal(view.waitingForAi, expected === "ready" && second === "waiting");
      assert.equal(view.canAuthorize, enabled && !authorized);
      popup++;
    }
  }
  for (const reportedUrl of [undefined, "https://www.netflix.com/watch/43", "https://www.youtube.com/watch?v=video"]) {
    const response = { url: reportedUrl, siteId: "netflix", contextKey: "netflix:42", mediaId: "netflix:42",
      subtitleAvailability: "available", resolved: { first: { status: "ready" }, second: { status: "ready" } } };
    const view = buildPopupModel(url, { enabled: true, sites: { netflix: true } }, true, response);
    assert.equal(view.status, "disconnected", "matching claimed IDs must not override an absent or foreign reported URL");
    assert.equal(view.waitingForAi, false);
    popup++;
  }
  record("E15", welcome + popup, { welcome, popup });
});

test("E16 menu density is the highest fitting choice with an anchored panel", async () => {
  const tiers = ["std", "compact", "min", "bar"];
  const options = [0, 1, 2, 3, 4];
  let count = 0;
  for (const height of [59, 60, 359, 360]) for (const available of options) for (let mask = 0; mask < 16; mask++) {
    const fits = tiers.filter((_, index) => mask & (1 << index));
    const eligible = height < 60 ? [] : height < 360 ? tiers.slice(2) : tiers;
    const observed = [];
    const picked = await pickDensity((tier) => { observed.push(tier); return available + Number(!fits.includes(tier)); },
      { clear: available, inside: available, playerHeight: height });
    const best = eligible.find((tier) => fits.includes(tier));
    assert.equal(picked, best ?? "tiny");
    assert.deepEqual(observed, best ? eligible.slice(0, eligible.indexOf(best) + 1) : eligible);
    const bounds = { left: 0, right: 200, top: 0, bottom: height };
    const anchor = { left: available * 50, right: available * 50 + 10, top: height - 10, bottom: height };
    const panel = { width: 40, height: available };
    const placed = placePanel(anchor, bounds, panel);
    assert.ok(placed.left >= 16 && placed.left + panel.width <= 184);
    assert.equal(placed.top + panel.height, anchor.top - 8);
    count++;
  }
  record("E16", count);
});

test("E17 stepper preserves exact decimal grid and saturates at both ends", () => {
  let count = 0;
  for (const denominator of [1, 10, 100, 1000]) for (const step of [1, 2, 3]) {
    for (let tick = -4; tick <= 6; tick++) for (const direction of [-1, 1]) {
      const bounds = { min: -4 / denominator, max: 6 / denominator, step: step / denominator };
      const actual = stepValue(tick / denominator, direction, bounds);
      assert.ok(actual === Math.max(-4, Math.min(6, tick + direction * step)) / denominator);
      count++;
    }
  }
  record("E17", count);
});

test("E18 settings links round trip and rejected save keeps the guide retryable", async () => {
  let count = 0;
  for (const tab of ["subtitles", "appearance", "ai", "data", "about"]) for (const encoded of ["x=1", "tab=missing&x=1"]) {
    const href = new URL(tabUrl(`https://fixture.invalid/settings.html?${encoded}#hash`, tab));
    assert.equal(initialGroup(href.search), tab);
    assert.equal(href.searchParams.get("x"), "1");
    assert.equal(href.hash, "#hash");
    count++;
  }
  for (const [raw, expected] of [["", null], ["1e1", null], ["2px rem", null], ["-0.1", null], ["10.1", null], [" .5 % ", 0.5], ["10 px", 10]]) {
    assert.equal(parseNumericInput(raw, { min: 0, max: 10, step: 0.5 }), expected);
    count++;
  }
  for (const outcome of [false, true, "reject"]) {
    const persisted = [];
    const guide = createSettingsGuide({ read: async () => DEFAULT_GUIDANCE, mark: async (name) => {
      persisted.push(name);
      if (outcome === "reject") throw new Error("failed");
      return outcome;
    } });
    assert.equal((await guide.open()).active, true);
    const state = await guide.skip();
    assert.equal(state.active, outcome !== true);
    assert.equal(state.error, outcome === true ? null : "save");
    if (outcome !== true) assert.equal((await guide.retry()).active, true);
    assert.deepEqual(persisted, outcome === true ? ["settingsSeen"] : ["settingsSeen", "settingsSeen"]);
    count++;
  }
  record("E18", count);
});

test("E19 model discovery view preserves first-seen identity and reports full match count", () => {
  const inputs = [null, { ok: true, models: [] }, { ok: true, models: ["Gpt", "gpt-mini", "Gpt", 3, "", "別"] }];
  const expected = [[], [], ["Gpt", "gpt-mini", "別"]];
  let count = 0;
  for (let index = 0; index < inputs.length; index++) for (const query of ["", " GPT ", "別", " absent "]) for (const limit of [0, 1, 5]) {
    const models = modelsFromResult(inputs[index]);
    assert.deepEqual(models, expected[index]);
    const filtered = expected[index].filter((name) => name.toLowerCase().includes(query.trim().toLowerCase()));
    assert.deepEqual(filterModels(models, query, limit), { shown: filtered.slice(0, limit), total: filtered.length });
    count++;
  }
  record("E19", count);
});

test("E20 native display language honors supported host language before UI locale", () => {
  let count = 0;
  for (const [host, own] of [["en-US", "en"], [" ZH_hant ", "zh_TW"], ["ja", "ja"], ["fr-FR", "fr"], ["it-IT", null], [null, null]]) {
    for (const ui of ["en", "zh_CN", "ja", "zh_TW", "ko", "es", "pt_BR", "fr", "de", "auto", undefined]) {
      const expectedUi = ["en", "zh_CN", "ja", "zh_TW", "ko", "es", "pt_BR", "fr", "de"].includes(String(ui)) ? ui : "en";
      assert.equal(resolveNativeCopyLocale(host, ui), own ?? expectedUi);
      count++;
    }
  }
  record("E20", count);
});

test("E21 preview exit generation rejects stale completions over the reachable phase quotient", () => {
  const actions = ["close", "close-key", "open", "open-key", "finish", "stale", "dispose", "untrusted"];
  let count = 0, totalStates = 0;
  for (const reduced of [false, true]) {
    const makeController = () => {
      let message;
      const controller = createDrawerMotionController({ isReducedMotion: () => reduced, isTrustedCloseMessage: () => false, onStateChange() {} });
      controller.connect({ addEventListener(_name, next) { message = next; }, removeEventListener() { message = undefined; } });
      return { controller, untrusted: () => message?.({ data: { type: "BILAYER_SETTINGS_DRAWER_CLOSE" } }) };
    };
    const run = (fixture, action) => {
      const { controller } = fixture;
      const before = controller.state;
      if (action === "finish" || action === "stale") {
        const success = controller.finishExit(before.generation - Number(action === "stale"));
        assert.equal(success, action === "finish" && before.phase === "closing");
      } else if (action === "dispose") controller.dispose();
      else if (action === "untrusted") fixture.untrusted();
      else if (action.startsWith("open")) controller.open(action.endsWith("key") ? "keyboard" : "pointer");
      else controller.close(action.endsWith("key") ? "keyboard" : "pointer");
      const after = controller.state;
      if (["stale", "untrusted"].includes(action) || !before.mounted) assert.deepEqual(after, before);
      if (action === "dispose") assert.equal(after.mounted, false);
      if (before.mounted && action.startsWith("open")) assert.equal(after.phase, "open");
      if (before.open && action.startsWith("close")) assert.equal(after.phase, action === "close" && !reduced ? "closing" : "closed");
      if (action === "finish" && before.phase === "closing") assert.equal(after.phase, "closed");
      assert.equal(after.open, after.phase === "open");
      assert.ok(after.generation === before.generation || after.generation === before.generation + 1);
      return after;
    };
    const key = ({ mounted, phase, animate }) => JSON.stringify([mounted, phase, animate]);
    const initial = makeController();
    const seen = new Set([key(initial.controller.state)]), traces = [[]];
    for (const trace of traces) for (const action of actions) {
      const fixture = makeController();
      for (const prefix of trace) run(fixture, prefix);
      const next = key(run(fixture, action));
      if (!seen.has(next)) { seen.add(next); traces.push([...trace, action]); }
      count++;
    }
    totalStates += seen.size;
  }
  record("E21", count, { states: totalStates });
});

test("E35 private context preempts worker operations before any handler is accessed", () => {
  let count = 0;
  for (const workerPrivate of [false, true]) for (const tabPrivate of [false, true]) {
    for (const type of ["BILAYER_TRANSLATION_BLOCK", "BILAYER_LIST_MODELS", "BILAYER_CLEAR_TRANSLATION_CACHE", "BILAYER_QUERY_RAW_DIAGNOSTICS", "unknown"]) {
      if (!workerPrivate && !tabPrivate) continue;
      const handlers = new Proxy({}, { get() { throw new Error("private dispatch touched a handler"); } });
      const replies = [];
      const handled = createMessageRouter(handlers, workerPrivate)({ type }, { tab: { incognito: tabPrivate } }, (reply) => replies.push(reply));
      assert.equal(handled, false);
      assert.deepEqual(replies, [{ ok: false, errorCode: "private_window" }]);
      count++;
    }
  }
  const replies = [];
  const router = createMessageRouter({ translationBlock: (value) => ({ echoed: value }) });
  assert.equal(router({ type: "BILAYER_TRANSLATION_BLOCK", message: "fixture" }, { tab: { incognito: false } }, (reply) => replies.push(reply)), false);
  assert.deepEqual(replies, [{ echoed: "fixture" }]);
  record("E35", count + 1);
});
