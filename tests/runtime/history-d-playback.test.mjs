import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test, vi } from "vitest";
import { createTranslator, resolveNativeCopyLocale } from "../../extension/src/i18n.ts";
import { classifyAnnotationFailure, createJapaneseAnnotationScheduler } from "../../extension/src/content/japaneseAnnotationScheduler.ts";
import { createTranslationDispatchCapacity } from "../../extension/src/content/translation_dispatch_capacity.ts";
import { renderPlayback } from "../../extension/src/content/playbackRendering.ts";
import { buildProviderRequestBody } from "../../extension/src/background/provider_protocol_adapter.ts";
import { validateCompletionResponse } from "../../extension/src/background/japanese_annotation_contract.ts";
import { createOverlay } from "./helpers/overlayHarness.mjs";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";
import {
  annotationPrepare, annotationResponse, annotationSender, createWorker, providerResponse, settingsSender, testProvider,
} from "./helpers/translationWorkerHarness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

afterEach(disposeAll);

function press(container, key, modifiers = {}) {
  let prevented = 0;
  let stopped = 0;
  container.dispatch("keydown", {
    key, ...modifiers,
    preventDefault() { prevented++; },
    stopPropagation() { stopped++; },
  });
  return [prevented, stopped];
}

test("D109 4ea3565 f17ea24 4669feb subtitle roving follows visible rows and consumes handled keys", () => {
  for (const primaryCount of [0, 1, 3]) for (const secondaryCount of [0, 1, 2]) {
    const { overlay, primary, secondary } = createOverlay();
    const primaryCues = Array.from({ length: primaryCount }, (_, index) => `Primary ${index}`);
    const secondaryCues = Array.from({ length: secondaryCount }, (_, index) => `Secondary ${index}`);
    overlay.render({ primaryCues, secondaryCues });
    const rows = [
      ...primary.children.slice(0, primaryCount).map((node) => ({ node, container: primary, role: "primary" })),
      ...secondary.children.slice(0, secondaryCount).map((node) => ({ node, container: secondary, role: "secondary" })),
    ];
    const intents = [];
    overlay.setContextMenuHandler((intent) => intents.push(intent));
    rows.forEach(({ node }, index) => { node.rect = { left: 20 * index, top: 40, width: 16, height: 10 }; });
    let index = 0;
    const assertFocus = () => assert.deepEqual(rows.map(({ node }) => node.getAttribute("tabindex")),
      rows.map((_, row) => row === index ? "0" : "-1"));
    for (const step of [1, 1, -1, 1, 1, 1, -1, -1, -1, -1]) {
      assertFocus();
      if (rows.length === 0) {
        assert.deepEqual(press(primary, "ArrowDown"), [0, 0]);
        continue;
      }
      const row = rows[index];
      assert.deepEqual(press(row.container, "Enter"), [1, 1]);
      assert.equal(intents.at(-1).role, row.role);
      assert.equal(intents.at(-1).clientX, index * 20 + 8);
      const next = Math.max(0, Math.min(rows.length - 1, index + step));
      const [prevented] = press(row.container, step > 0 ? "ArrowDown" : "ArrowUp");
      assert.equal(prevented, Number(next !== index));
      index = next;
    }
    assertFocus();
    overlay.unmount();
  }
});

test("D110 4ea3565 host locale changes native copy while retaining UI language and loaded bundles", async () => {
  const localeIds = JSON.parse(readFileSync(new URL("../../extension/locales/index.json", import.meta.url), "utf8")).map((entry) => entry.id);
  const copy = Object.fromEntries(localeIds.map((locale) => [locale,
    JSON.parse(readFileSync(new URL(`../../extension/locales/${locale}.json`, import.meta.url), "utf8"))]));
  for (const ui of ["en", "zh_CN"]) {
    const requested = [];
    const translator = createTranslator();
    await translator.initialize({ i18n: { getUILanguage: () => "en-US" } }, {
      preference: ui,
      resources(locale) { requested.push(locale); return copy[locale]; },
    });
    const seen = new Set([ui]);
    for (const [language, native] of [["it-IT", ui], [null, ui], [" EN_AU ", "en"], ["ZH-hant-TW", "zh_TW"], ["ja-JP", "ja"],
      ["ko-KR", "ko"], ["es-MX", "es"], ["pt-PT", "pt_BR"], ["fr-FR", "fr"], ["de-DE", "de"],
      ["zhong", ui], ["enough", ui], ["en-GB", "en"], ["zh_CN", "zh_CN"], ["", ui]]) {
      const locale = resolveNativeCopyLocale(language, ui);
      assert.equal(locale, native, String(language));
      if (locale !== ui) await translator.ensureBundle(locale);
      translator.setNativeCopyLocale(locale === ui ? null : locale);
      seen.add(native);
      assert.equal(translator.nativeCopyT()("netflixMenuBack"), copy[native].netflixMenuBack);
      assert.equal(translator.t("netflixMenuBack"), copy[ui].netflixMenuBack);
      assert.deepEqual(requested, [...seen]);
    }
  }
});

const annotationSettings = { enabled: true, aiJapaneseRuby: true, aiProviderId: testProvider.id, providers: [testProvider] };
const dispatchAnnotation = (nonce) => ({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce });

test("D111 0c1eec3 one malformed annotation selection cannot change neighboring cue results", async () => {
  for (const badPosition of [0, 1, 2]) {
    const worker = createWorker(async (_url, options) => {
      const { items } = JSON.parse(JSON.parse(options.body).messages[1].content);
      return providerResponse(JSON.stringify({ items: items.toReversed().map((row) => {
        const { occurrenceId, candidates } = row.spans.find((span) => span.surface === "今日");
        return { id: row.id, bodyVersion: row.bodyVersion, selections: [{ occurrenceId,
          candidateId: row.id === `cue-${badPosition}` ? "invalid" : candidates[0].id }] };
      }) }));
    }, annotationSettings);
    const target = annotationSender(6100 + badPosition);
    const prefixes = ["", "😀", "𠮷󠄀 "];
    const prepared = await worker(annotationPrepare({ items: prefixes.map((prefix, index) => ({
      id: `cue-${index}`, bodyVersion: `v${index}`, body: `${prefix}今日`,
    })), contextCount: 0 }), target);
    assert.equal(prepared.dispatches.length, 1);
    const result = await worker(dispatchAnnotation(prepared.dispatches[0].nonce), target);
    assert.equal(result.ok, true);
    assert.equal(result.items.length, prefixes.length);
    for (const [position, prefix] of prefixes.entries()) {
      const row = result.items.find(({ id }) => id === `cue-${position}`);
      if (position === badPosition) {
        assert.equal(row.status, "abstain");
        assert.equal(row.reason, "candidate_identity_mismatch");
        assert.equal(row.selections.length, 0);
      } else {
        assert.equal(row.status, "annotated");
        const [span] = row.selections;
        assert.equal(span.start, prefix.length);
        assert.equal(span.end, prefix.length + "今日".length);
      }
    }
  }
});

test("D112 0c1eec3 ff7ca29 old nonces stay dead after re-enable and only zero-cost configuration failures renew", async () => {
  for (const [index, preference] of ["enabled", "aiJapaneseRuby"].entries()) {
    let paid = 0;
    const worker = createWorker(async () => { paid++; return providerResponse("{}"); }, annotationSettings);
    const target = annotationSender(6110 + index);
    const initial = await worker(annotationPrepare(), target);
    assert.equal(initial.dispatches.length, 1);
    const [{ nonce }] = initial.dispatches;
    worker.fireStorageChanged(preference, false);
    assert.equal((await worker(dispatchAnnotation(nonce), target)).requestCount, 0);
    worker.fireStorageChanged(preference, true);
    const fresh = await worker(annotationPrepare(), target);
    assert.equal(fresh.dispatches.length, 1);
    assert.notEqual(fresh.dispatches[0].nonce, nonce);
    assert.equal((await worker(dispatchAnnotation(nonce), target)).requestCount, 0);
    assert.equal(paid, 0);
    await worker(dispatchAnnotation(fresh.dispatches[0].nonce), target);
    assert.equal(paid, 1);
  }
  for (const requestCount of [undefined, 0, 1, 4]) {
    assert.equal(classifyAnnotationFailure("configuration", requestCount).kind,
      requestCount === 0 ? "transient" : "permanent");
    for (const code of ["auth", "quota", "permission_denied", "invalid_format", "context_changed"]) {
      assert.equal(classifyAnnotationFailure(code, requestCount).kind, "permanent", code);
    }
    for (const code of ["rate_limit", "unavailable", "dispatch_timeout"]) {
      assert.equal(classifyAnnotationFailure(code, requestCount).kind, "transient", code);
    }
  }
});

test("D111 0c1eec3 generated oversized and dense rows leave independently valid neighboring cues dispatchable", async () => {
  for (const [index, body, reason] of [[0, "生".repeat(2001), "cue_text_limit"],
    [1, "東京特許許可局".repeat(30), "cue_span_limit"]]) {
    const sent = [];
    const worker = createWorker(async (_url, options) => {
      const request = JSON.parse(options.body);
      sent.push(...JSON.parse(request.messages[1].content).items.map(({ id }) => id));
      return providerResponse(annotationResponse(request));
    }, annotationSettings);
    const target = annotationSender(6130 + index);
    const items = [{ id: "left", bodyVersion: "v1", body: "生物" }, { id: "bad", bodyVersion: "v1", body },
      { id: "right", bodyVersion: "v1", body: "𠮷󠄀 今日" }];
    const prepared = await worker(annotationPrepare({ items: index ? items.toReversed() : items, contextCount: 0 }), target);
    assert.equal(prepared.ok, true);
    const rejected = prepared.items.find(({ id }) => id === "bad");
    assert.equal(rejected.status, "abstain");
    assert.equal(rejected.reason, reason);
    for (const { nonce } of prepared.dispatches) {
      const result = await worker(dispatchAnnotation(nonce), target);
      assert.equal(result.ok, true);
      assert.ok(result.items.every((row) => row.status === "annotated"));
    }
    assert.deepEqual(sent.toSorted(), ["left", "right"]);
  }
});

test("D111 0c1eec3 actual annotation wire accepts the exact byte cap and isolates an over-cap or unknown cue", async () => {
  const cap = 32768;
  let tabId = 6300;
  async function run(bodies) {
    const wires = [];
    const worker = createWorker(async (_url, options) => {
      const envelope = JSON.parse(options.body);
      wires.push({ bytes: Buffer.byteLength(options.body),
        ids: JSON.parse(envelope.messages[1].content).items.map(({ id }) => id) });
      return providerResponse(annotationResponse(envelope));
    }, { ...annotationSettings, providers: [{ ...testProvider, model: "x".repeat(120) }] });
    const target = annotationSender(tabId++);
    const items = Object.entries(bodies).map(([id, body]) => ({ id, bodyVersion: "v1", body }));
    const prepared = await worker(annotationPrepare({ items, contextCount: 0 }), target);
    assert.equal(prepared.ok, true);
    const completed = [];
    for (const { nonce } of prepared.dispatches) {
      const result = await worker(dispatchAnnotation(nonce), target);
      assert.equal(result.ok, true);
      completed.push(...result.items);
    }
    return { prepared, completed, wires };
  }

  // Locate a real dictionary row close enough to the wire cap to finish with Unicode padding.
  let low = 1, high = 128;
  let measured;
  while (low <= high) {
    const repetitions = Math.floor((low + high) / 2);
    const body = "生物 ".repeat(repetitions);
    const { wires } = await run({ boundary: body });
    if (wires.length === 0) high = repetitions - 1;
    else {
      assert.equal(wires.length, 1);
      measured = { body, bytes: wires[0].bytes };
      low = repetitions + 1;
    }
  }
  const remaining = cap - measured.bytes;
  assert.ok(remaining >= 1 && remaining < 1200);
  for (const delta of [-1, 0, 1]) {
    const bytes = remaining + delta;
    const boundary = measured.body + "😀".repeat(Math.floor(bytes / 4)) + "x".repeat(bytes % 4);
    const { prepared, completed, wires } = await run({ left: "今日", boundary, unknown: "𠮷󠄀", right: "天気" });
    assert.equal(prepared.items.find(({ id }) => id === "unknown").reason, "no_candidates");
    assert.ok(wires.every(({ bytes }) => bytes <= cap));
    const boundaryWire = wires.find(({ ids }) => ids.includes("boundary"));
    if (delta > 0) {
      assert.equal(boundaryWire, undefined);
      assert.equal(prepared.items.find(({ id }) => id === "boundary").reason, "candidate_payload_limit");
    } else {
      assert.equal(boundaryWire?.bytes, cap + delta);
      assert.deepEqual(boundaryWire.ids, ["boundary"]);
    }
    assert.deepEqual(completed.filter(({ status }) => status === "annotated").map(({ id }) => id).toSorted(),
      delta > 0 ? ["left", "right"] : ["boundary", "left", "right"]);
  }
});

test("D111 0c1eec3 a span splitting a supplementary Han or variation selector rejects only its own row", () => {
  const body = "漢𠮷󠄀今日";
  const candidate = { id: "known", reading: "きょう", partOfSpeech: ["名詞"] };
  const makeRow = (id, start, end) => ({ id, bodyVersion: "v1", body, spans: [{
    occurrenceId: id, start, end, surface: body.slice(start, end), candidates: [candidate],
  }] });
  for (const end of [2, 4]) {
    const rows = [makeRow("before", 0, 1), makeRow("split", 0, end), makeRow("after", 5, 7)];
    const response = JSON.stringify({ items: rows.toReversed().map(({ id, bodyVersion }) => ({ id, bodyVersion,
      selections: [{ occurrenceId: id, candidateId: candidate.id }] })) });
    const result = validateCompletionResponse(response, rows);
    assert.equal(result.ok, true);
    assert.deepEqual(result.rejected, [{ id: "split", reason: "candidate_snapshot_invalid" }]);
    assert.deepEqual(result.items.map(({ id }) => id).toSorted(), ["after", "before"]);
  }
});

test("D112 0c1eec3 ff7ca29 retry cooldown and cancellation fence background results by cue generation", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const base = { enabled: true, visible: true, identity: "netflix:42:ja", contextKey: "netflix:42",
    rows: [{ key: "cue", body: "今日" }] };
  for (const [index, status, expected] of [[0, 401, [0]], [1, 429, [0, 30000]], [2, 503, [0, 30000]]]) {
    const start = Date.now();
    const calls = [];
    const worker = createWorker(async () => { calls.push(Date.now() - start); return new Response("{}", { status }); }, annotationSettings);
    const target = annotationSender(6140 + index);
    const capacity = createTranslationDispatchCapacity();
    const scheduler = createJapaneseAnnotationScheduler({ capacity,
      prepare: (message) => worker(message, target), dispatch: (message) => worker(message, target), cancel: (message) => worker(message, target),
    });
    try {
      scheduler.update(base);
      await waitForCondition(() => calls.length === 1 && scheduler.status().pending === 0, "initial annotation failed");
      await vi.advanceTimersByTimeAsync(29999);
      assert.deepEqual(calls, [0]);
      await vi.advanceTimersByTimeAsync(1);
      if (expected.length === 2) await waitForCondition(() => calls.length === 2 && scheduler.status().pending === 0, "one cooled-down retry");
      await vi.advanceTimersByTimeAsync(90000);
      assert.deepEqual(calls, expected);
      assert.equal(scheduler.decorate([{ text: "今日" }], () => "cue")[0].annotations, undefined);
    } finally {
      scheduler.clear();
      capacity.dispose();
    }
  }
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  const worker = createWorker(async (_url, options) => {
    started.resolve(JSON.parse(options.body));
    return released.promise;
  }, annotationSettings);
  const target = annotationSender(6143);
  const dispatchFinished = Promise.withResolvers();
  const capacity = createTranslationDispatchCapacity();
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    prepare: (message) => worker(message, target),
    async dispatch(message) { const result = await worker(message, target); dispatchFinished.resolve(result); return result; },
    cancel: (message) => worker(message, target),
  });
  try {
    scheduler.update(base);
    const request = await started.promise;
    scheduler.update({ ...base, enabled: false, visible: false, identity: "netflix:43:ja", contextKey: "netflix:43", rows: [] });
    released.resolve(providerResponse(annotationResponse(request)));
    await dispatchFinished.promise;
    assert.equal(scheduler.status().pending, 0);
    assert.equal(scheduler.requestFor("cue"), null);
    assert.equal(scheduler.decorate([{ text: "今日" }], () => "cue")[0].annotations, undefined);
  } finally {
    scheduler.clear();
    capacity.dispose();
    vi.useRealTimers();
  }
});

test("D113 0c1eec3 3c3d1e3 paused frame scheduler tracks seeks without repainting clean frames", async () => {
  const p = await page();
  const timeline = Array.from({ length: 24 }, (_, index) => ({ startMs: index * 1000,
    endMs: index * 1000 + 700, text: `Line ${index}` }));
  p.video.currentTime = 0.2;
  p.setCues("en", timeline);
  p.report([english]);
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "Line 0", "initial cue");
  p.video.play();
  await flush();
  p.runFrames();
  p.video.pause();
  await flush();
  p.runFrames();
  for (const time of [18.2, 3.9, 23.2, 24.8, 0.2, 12.25]) {
    const baseline = p.frames.length;
    p.video.currentTime = time;
    p.video.emit("seeked");
    await flush();
    const expected = timeline.find(({ startMs, endMs }) => startMs <= time * 1000 && time * 1000 < endMs);
    assert.equal(p.frame().primaryCues[0]?.text, expected?.text);
    assert.equal(p.frames.length, baseline + 1);
    for (let frame = 0; frame < 3; frame++) p.runFrames();
    assert.equal(p.frames.length, baseline + 1);
  }
});

test("D113 0c1eec3 3c3d1e3 multiplying distant cues preserves a bounded read window and its active long cue", () => {
  const session = { mediaId: "netflix:42", contextKey: "netflix:42", subtitlesVisible: true,
    translationOnly: false, firstSubtitleOnTop: false };
  const resolved = { firstTrack: { key: "ja", language: "ja" }, secondTrack: null,
    second: { source: { kind: "ai" } }, aiSource: { key: "ja", language: "ja" }, targetLanguage: "zh-Hans" };
  for (const size of [180, 720, 1440]) {
    const timeline = Array.from({ length: size }, (_, index) => ({ startMs: index * 2000,
      endMs: index === 1 ? 180000 : index * 2000 + 1250, text: `日本語${index}` }));
    for (const index of [50, 71, 4]) {
      const timeMs = index * 2000 + 500;
      let view;
      let annotations;
      const reads = [];
      renderPlayback({ settings: { aiJapaneseRuby: true, aiContextCount: 2 }, session, resolved,
        timelines: { first: timeline, second: [], source: timeline, placeholder: [] }, timeMs, active: true, rate: 1, epoch: 1,
        annotation: { update(input) { annotations = input.rows; }, decorate: (cues) => cues, requestFor: () => null },
        translation: {
          secondLine(id) { reads.push(id); return `译${id}`; },
          isFailed: () => false, isPending: () => false, request: () => null, failure: () => null, consecutiveFailures: () => 0,
        },
        overlay: { render(next) { view = next; } },
      });
      const active = timeline.filter(({ startMs, endMs }) => startMs <= timeMs && timeMs < endMs);
      assert.deepEqual(view.secondaryCues.map(({ text }) => text), active.map(({ text }) => text));
      assert.ok(view.primaryCues.some(({ text }) => text === `译${index}`));
      assert.ok(annotations.some(({ key }) => key === "first:ja:1"));
      assert.ok(reads.length > 0 && reads.length < 80, `${size} cues: ${reads.length} body reads`);
    }
  }
});

test("D114 0c1eec3 284d665 private messages reject before network and absent senders reject safely", async () => {
  const requests = [];
  const worker = createWorker(async (...args) => { requests.push(args); return providerResponse("{}"); });
  for (const request of [annotationPrepare(), dispatchAnnotation("unknown"), { type: "BILAYER_TEST_PROVIDER" },
    { type: "BILAYER_LIST_MODELS" }, { type: "BILAYER_AI_READINESS" }]) {
    for (const sender of [annotationSender(6120), settingsSender]) {
      const privateSender = { ...sender, tab: { ...sender.tab, incognito: true } };
      const result = await worker(request, privateSender);
      assert.equal(result.ok, false, request.type);
      assert.equal(result.errorCode, "private_window", request.type);
    }
    assert.equal((await worker(request, null)).ok, false, request.type);
  }
  for (const id of [6121, 6122]) {
    const from = { ...worker.blockSender, tab: { ...worker.blockSender.tab, id, incognito: true } };
    const port = worker.connectBlock(from);
    assert.deepEqual(structuredClone(port.open({ blockId: `private-${id}` })), { ok: false, errorCode: "private_window" });
    assert.equal(port.disconnected, true);
    assert.deepEqual(port.messages, []);
  }
  const blockedClear = await worker({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", mediaId: "netflix:42" },
    { ...settingsSender, tab: { ...settingsSender.tab, incognito: true } });
  assert.equal(blockedClear.errorCode, "private_window");
  assert.equal(requests.length, 0);
});

test("D114 0c1eec3 284d665 private window prompts once across media and lifecycle events", async () => {
  for (const incognito of [true, false]) {
    const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } }, { incognito });
    for (const [index, media] of [42, 43, 42, 44].entries()) {
      p.go(`https://www.netflix.com/watch/${media}`);
      p.report([english]);
      await p.advance(500);
      await flush();
      if (incognito && index === 0) {
        assert.equal(p.prompt()?.key, "private-window");
        p.prompt().close();
      }
      p.video.play();
      p.runFrames();
      p.video.pause();
      await flush();
      assert.equal(p.promptKeys().filter((key) => key === "private-window").length, Number(incognito));
    }
    disposeAll();
  }
});

test("D117 978bed9 model families and wire protocols select a single limit field", () => {
  const families = [
    ["o1", "o3-mini", "o4-mini-2026-12-01", "gpt-5", "gpt-5-mini"],
    ["o10", "o30-mini", "o40-mini", "gpt-50", "gpt-4o", "deepseek-reasoner"],
  ];
  for (const [family, models] of families.entries()) for (const modelName of models) {
    for (const prefix of ["", "openai/"]) for (const apiKind of ["chat_completions", "responses"]) {
      for (const maxTokens of [undefined, 1, 1024]) {
        const body = JSON.parse(buildProviderRequestBody({ apiKind, model: prefix + modelName,
          systemInstruction: "instruction", userPayload: "fixture", stream: true,
          parameters: maxTokens === undefined ? {} : { max_tokens: maxTokens } }));
        const field = apiKind === "responses" ? "max_output_tokens" : family === 0 ? "max_completion_tokens" : "max_tokens";
        const limits = Object.fromEntries(Object.entries(body).filter(([key]) => ["max_output_tokens", "max_completion_tokens", "max_tokens"].includes(key)));
        assert.deepEqual(limits, maxTokens === undefined ? {} : { [field]: maxTokens }, `${modelName}/${apiKind}`);
      }
    }
  }
});
