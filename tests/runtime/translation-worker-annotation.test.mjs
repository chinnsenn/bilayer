import { test, vi } from "vitest";
import assert from "node:assert/strict";
import {
  blockStream,
  sender,
  testProvider,
  providerResponse,
  createWorker,
  annotationSender,
  annotationPrepare,
  annotationResponse,
} from "./helpers/translationWorkerHarness.mjs";

test("one bad item only rejects that row while the rest of the batch still annotates", async () => {
  const worker = createWorker(
    async (_url, options) => {
      const input = JSON.parse(JSON.parse(options.body).messages[1].content);
      return providerResponse(JSON.stringify({ items: input.items.map((row, index) => ({
        id: row.id,
        bodyVersion: row.bodyVersion,
        selections: index === 0
          ? [{ occurrenceId: row.spans[0].occurrenceId, candidateId: row.spans[0].candidates[0].id }]
          : [{ occurrenceId: row.spans[0].occurrenceId, candidateId: "candidate-from-another-span" }],
      })) }));
    },
    { enabled: true, aiJapaneseRuby: true, aiProviderId: testProvider.id, providers: [testProvider] },
  );
  const port = 4272;
  const target = annotationSender(port);
  const prepared = await worker(annotationPrepare({
    items: [
      { id: "line-a", bodyVersion: "body-v1", body: "生物" },
      { id: "line-b", bodyVersion: "body-v1", body: "今日" },
    ],
  }), target);
  const dispatched = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
    target,
  );
  assert.equal(dispatched.ok, true, JSON.stringify(dispatched));
  assert.equal(dispatched.items.length, 2);
  const byId = new Map(dispatched.items.map((item) => [item.id, item]));
  assert.equal(byId.get("line-a").status, "annotated");
  assert.equal(byId.get("line-a").selections.length, 1);
  assert.equal(typeof byId.get("line-a").selections[0].reading, "string");
  assert.equal(byId.get("line-b").status, "abstain");
  assert.equal(byId.get("line-b").reason, "candidate_identity_mismatch");
  assert.equal(byId.get("line-b").selections.length, 0);
});

test("Responses provider builds instructions/input and decodes output_text selections", async () => {
  const responsesProvider = { id: "responses-provider", name: "Responses", endpoint: "https://provider.example/v1/responses",
    model: "test-model", apiKind: "responses", credential: "private-key" };
  const calls = [];
  // 与 dispatch 修好后的正文完全同形：只有 instructions + input，没有 messages。
  const responsesPayload = (body) => {
    const input = JSON.parse(body.input);
    return JSON.stringify({ output_text: JSON.stringify({ items: input.items.map((row) => ({
      id: row.id, bodyVersion: row.bodyVersion,
      selections: row.spans.length ? [{ occurrenceId: row.spans[0].occurrenceId, candidateId: row.spans[0].candidates[0].id }] : [],
    })) }) });
  };
  const worker = createWorker(async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return new Response(responsesPayload(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }, { enabled: true, aiJapaneseRuby: true, aiProviderId: responsesProvider.id, providers: [responsesProvider] });
  const sender = annotationSender(4270);
  const prepared = await worker(annotationPrepare(), sender);
  assert.equal(prepared.dispatches.length, 1, JSON.stringify(prepared));
  const dispatched = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
    sender,
  );
  assert.equal(dispatched.ok, true, JSON.stringify(dispatched));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://provider.example/v1/responses");
  assert.equal(typeof calls[0].body.instructions, "string");
  assert.equal(typeof calls[0].body.input, "string");
  assert.equal("messages" in calls[0].body, false);
  assert.equal("stream" in calls[0].body, false);
  assert.equal(dispatched.items[0].selections.length, 1);
  const requestedCandidate = JSON.parse(calls[0].body.input).items[0].spans[0].candidates[0];
  assert.equal(dispatched.items[0].selections[0].candidateId, requestedCandidate.id);
  assert.equal(dispatched.items[0].selections[0].reading, requestedCandidate.reading);
});

test("Responses provider without an endpoint derives the Responses path and keeps HTTP 400 as configuration", async () => {
  const responsesProvider = { id: "responses-provider", name: "Responses", endpoint: "",
    model: "test-model", apiKind: "responses", credential: "private-key" };
  const calls = [];
  const worker = createWorker(async (url) => { calls.push(url); return new Response(
    JSON.stringify({ error: { message: "invalid input", type: "invalid_request_error" } }),
    { status: 400, headers: { "Content-Type": "application/json" } });
  }, { enabled: true, aiJapaneseRuby: true, aiProviderId: responsesProvider.id, providers: [responsesProvider] });
  const sender = annotationSender(4271);
  const prepared = await worker(annotationPrepare({ items: [{ id: "a0", bodyVersion: "body-v1", body: "生物" }] }), sender);
  const dispatched = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
    sender,
  );
  assert.equal(dispatched.ok, false);
  assert.equal(dispatched.errorCode, "configuration");
  assert.equal(dispatched.requestCount, 1);
  assert.equal(typeof dispatched.batchId, "string", "a dispatched HTTP failure still keeps its diagnostic ref");
  assert.equal(typeof dispatched.items[0].id, "string");
  assert.equal(calls[0], "https://api.openai.com/v1/responses");
  const page = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 10 });
  const summary = page.records.find((record) => record.task === "annotation");
  assert.ok(summary, "the failed annotation stays locatable");
  assert.equal(summary.httpStatus, 400);
  assert.equal(summary.failure.status, 400);
  assert.equal(summary.failure.reason, "http_error");
  assert.equal(summary.failure.message, undefined);
  assert.equal(summary.failure.detail, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(summary.cueIds)), ["a0"]);
  const { record } = await worker.asSettings({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: summary.id, generation: page.generation });
  assert.equal(record.request.url, "https://api.openai.com");
  assert.equal(record.request.protocol, "responses");
  assert.equal(record.request.body, undefined);
  assert.equal(record.request.headers, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(record.response)), { status: 400 });
});

test("an annotation request the service rejects leaves subtitle translation running, a bad key does not", async () => {
  for (const [status, terminal, translated] of [[400, "block.completed", 1], [401, "block.failed", 0]]) {
    let translations = 0;
    const worker = createWorker(async (_url, options) => {
      if (JSON.parse(options.body).stream !== true) return new Response('{"error":{"message":"stream must be true"}}', { status });
      translations++;
      return blockStream(["0\t你好"]);
    }, { enabled: true, aiJapaneseRuby: true, aiProviderId: testProvider.id, providers: [{ ...testProvider, streamMode: "always" }] });
    const target = annotationSender(4274);
    const prepared = await worker(annotationPrepare(), target);
    const dispatched = await worker(
      { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
      target,
    );
    assert.equal(dispatched.ok, false);
    const port = worker.connectBlock();
    port.open();
    await vi.waitFor(() => assert.ok(port.messages.some(({ type }) => type === "block.completed" || type === "block.failed")));
    assert.equal(port.messages.at(-1).type, terminal, `HTTP ${status}`);
    assert.equal(translations, translated, `HTTP ${status}`);
  }
});

test("a Responses provider pointed at a chat endpoint fails configuration without a request", async () => {
  const mismatched = { id: "mismatched-provider", name: "Mismatched", endpoint: "https://provider.example/v1/chat/completions",
    model: "test-model", apiKind: "responses", credential: "private-key" };
  let calls = 0;
  const worker = createWorker(async () => { calls += 1; return new Response("{}", { status: 200 }); },
    { enabled: true, aiJapaneseRuby: true, aiProviderId: mismatched.id, providers: [mismatched] });
  const sender = annotationSender(4272);
  const prepared = await worker(annotationPrepare(), sender);
  const dispatched = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
    sender,
  );
  assert.equal(dispatched.ok, false);
  assert.equal(dispatched.errorCode, "configuration");
  assert.equal(dispatched.requestCount, 0);
  assert.equal(dispatched.batchId, undefined, "a request rejected before dispatch has no diagnostic ref");
  assert.equal(calls, 0);
});

test("Japanese annotation is independent of aiRole and preserves different context readings for repeated surfaces", async () => {
  const calls = [];
  const store = {
    enabled: true,
    aiJapaneseRuby: true,
    aiContextCount: 1,
    aiStyleGuide: "x".repeat(5000),
    aiProviderId: testProvider.id,
    providers: [testProvider],
  };
  const worker = createWorker(async (url, options) => {
    calls.push({ url, options });
    const request = JSON.parse(options.body);
    return providerResponse(
      annotationResponse(request, (row) =>
        row.contextBefore.includes("研究") ? "せいぶつ" : row.contextAfter.includes("食べる") ? "なまもの" : "せいぶつ",
      ),
    );
  }, store);
  const sender = annotationSender();
  const prepared = await worker(
    annotationPrepare({
      items: [
        { id: "earlier", bodyVersion: "body-v1", body: "生物" },
        { id: "later", bodyVersion: "body-v1", body: "生物" },
      ],
      contextBefore: ["研究"],
      contextAfter: ["食べる"],
      contextCount: 4,
    }),
    sender,
  );
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requestCount, 0, "prepare and local dictionary candidates are free");
  assert.equal(prepared.dispatches.length, 1, `one token maps to one size-bounded provider batch: ${JSON.stringify(prepared)}`);
  assert.equal((await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" })).records.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(prepared.dispatches[0].cueIds)), ["earlier", "later"]);
  const dispatched = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
    sender,
  );
  assert.equal(dispatched.ok, true);
  assert.equal(dispatched.requestCount, 1);
  assert.equal(calls.length, 1);
  const diagnostics = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
  assert.equal(diagnostics.records.length, 1);
  assert.deepEqual(
    [diagnostics.records[0].attempt, diagnostics.records[0].split, diagnostics.records[0].targetLanguage],
    [1, false, null],
  );
  const request = JSON.parse(calls[0].options.body);
  const modelItems = JSON.parse(request.messages[1].content).items;
  assert.deepEqual(
    modelItems.map((item) => [item.contextBefore, item.contextAfter]),
    [
      [["研究"], ["生物"]],
      [["生物"], ["食べる"]],
    ],
  );
  assert.equal(calls[0].options.credentials, "omit");
  assert.equal(
    request.messages[1].content.includes("x".repeat(50)),
    false,
    "translation style guide is not part of annotation requests",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(dispatched.items.map((item) => item.selections[0].reading))), [
    "せいぶつ",
    "なまもの",
  ]);
});

test("Japanese annotation cache identity includes each cue context and cache-only preparation never dispatches", async () => {
  let calls = 0;
  const store = {
    enabled: true,
    aiJapaneseRuby: true,
    aiCacheMode: "local",
    aiContextCount: 2,
    aiProviderId: testProvider.id,
    providers: [testProvider],
  };
  const worker = createWorker(async (_url, options) => {
    calls++;
    return providerResponse(annotationResponse(JSON.parse(options.body)));
  }, store);
  const sender = annotationSender(4251);
  const prepare = (before) => annotationPrepare({ contextBefore: [before], contextCount: 2 });
  const first = await worker(prepare("研究"), sender);
  assert.equal(first.dispatches.length, 1, JSON.stringify(first));
  assert.equal(
    (await worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: first.dispatches[0].nonce }, sender))
      .ok,
    true,
  );
  const exactHit = await worker(prepare("研究"), sender);
  assert.equal(exactHit.dispatches.length, 0);
  assert.equal(exactHit.items[0].status, "cached");
  const changedContext = await worker(prepare("食材"), sender);
  assert.equal(changedContext.dispatches.length, 1, "same body with different real context must not reuse the cached reading");
  assert.equal(calls, 1, "the changed context is prepared but not dispatched by this test");
});

test("an oversized single-cue candidate payload abstains during prepare without dispatching", async () => {
  let calls = 0;
  const worker = createWorker(
    async () => {
      calls++;
      throw new Error("oversized candidates must not dispatch");
    },
    {
      enabled: true,
      aiJapaneseRuby: true,
      aiProviderId: testProvider.id,
      providers: [testProvider],
    },
  );
  const sender = annotationSender(4260);
  const prepared = await worker(
    annotationPrepare({ items: [{ id: "large", bodyVersion: "body-v1", body: "今日".repeat(40) }], contextCount: 0 }),
    sender,
  );
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requestCount, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(prepared.dispatches)), []);
  assert.equal(prepared.items[0].status, "abstain");
  assert.equal(prepared.items[0].reason, "candidate_payload_limit");
  assert.equal(calls, 0);
});

test("disabled annotation preferences return no paid nonce and invalidate an already prepared token", async () => {
  let calls = 0;
  for (const blockedKey of ["enabled", "aiJapaneseRuby"]) {
    const base = { enabled: true, aiJapaneseRuby: true, aiProviderId: testProvider.id, providers: [testProvider] };
    const worker = createWorker(async () => {
      calls++;
      return providerResponse("{}");
    }, base);
    const sender = annotationSender(blockedKey === "enabled" ? 4253 : 4254);
    const prepared = await worker(annotationPrepare(), sender);
    assert.equal(prepared.dispatches.length, 1, JSON.stringify(prepared));
    worker.fireStorageChanged(blockedKey, false);
    const rejected = await worker(
      { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
      sender,
    );
    assert.equal(rejected.ok, false);
    assert.equal(rejected.requestCount, 0);
    worker.fireStorageChanged(blockedKey, true);
    const staleAfterReenable = await worker(
      { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce },
      sender,
    );
    assert.equal(staleAfterReenable.ok, false, "an on/off/on preference cycle cannot revive an old nonce");
  }
  const disabled = createWorker(
    async () => {
      calls++;
      return providerResponse("{}");
    },
    {
      enabled: false,
      aiJapaneseRuby: true,
      aiProviderId: testProvider.id,
      providers: [testProvider],
    },
  );
  const noExtensionPermission = await disabled(annotationPrepare(), annotationSender(4255));
  assert.equal(noExtensionPermission.ok, true);
  assert.equal(noExtensionPermission.requestCount, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(noExtensionPermission.dispatches)), []);
  const noRuby = createWorker(
    async () => {
      calls++;
      return providerResponse("{}");
    },
    {
      enabled: true,
      aiJapaneseRuby: false,
      aiProviderId: testProvider.id,
      providers: [testProvider],
    },
  );
  assert.deepEqual(JSON.parse(JSON.stringify((await noRuby(annotationPrepare(), annotationSender(4256))).dispatches)), []);
  assert.equal(calls, 0);
});

test(
  "cancelling a hidden pending annotation token prevents dispatch and malformed candidate IDs keep a specific diagnostic reason",
  async () => {
  let calls = 0;
  const worker = createWorker(
    async (_url, options) => {
      calls++;
      const request = JSON.parse(options.body);
      const input = JSON.parse(request.messages[1].content);
      return providerResponse(
        JSON.stringify({
          items: input.items.map((row) => ({
            id: row.id,
            bodyVersion: row.bodyVersion,
            selections: [{ occurrenceId: row.spans[0].occurrenceId, candidateId: "candidate-from-another-span" }],
          })),
        }),
      );
    },
    {
      enabled: true,
      aiJapaneseRuby: true,
      aiProviderId: testProvider.id,
      providers: [testProvider],
      __raw_capture_enabled__: true,
    },
  );
  const sender = annotationSender(4258);
  const pending = await worker(annotationPrepare(), sender);
  const canceled = await worker(
    { type: "BILAYER_CANCEL_JA_ANNOTATION", contextKey: "netflix:42", nonce: pending.dispatches[0].nonce },
    sender,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(canceled)), { ok: true, cancelled: true });
  const fenced = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: pending.dispatches[0].nonce },
    sender,
  );
  assert.equal(fenced.ok, false);
  assert.equal(fenced.requestCount, 0);
  assert.equal(calls, 0);

  const malformed = await worker(annotationPrepare(), annotationSender(4259));
  const rejected = await worker(
    { type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: malformed.dispatches[0].nonce },
    annotationSender(4259),
  );
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errorCode, "invalid_response");
  assert.equal(rejected.requestCount, 1);
  assert.equal(calls, 1);
  const page = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 10 });
  const summary = page.records.find((record) => record.task === "annotation");
  assert.ok(summary);
  assert.equal(summary.failure.reason, "candidate_identity_mismatch");
  assert.equal(summary.failure.expectedCount, undefined);
  assert.equal(summary.failure.receivedCount, undefined);
  const { record } = await worker.asSettings({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: summary.id, generation: page.generation });
  assert.equal(record.request.headers.authorization, "Bearer private-key");
  assert.ok(JSON.parse(record.request.body).messages.length > 0);
  assert.ok(JSON.parse(record.response.body).choices.length > 0);
  assert.equal(summary.failure.contentType, "application/json");
});

test("cancelling an in-flight annotation records context_changed instead of timeout and retains its paid attempt", async () => {
  let enteredFetch;
  const entered = new Promise((resolve) => {
    enteredFetch = resolve;
  });
  const worker = createWorker(
    async (_url, options) => {
      enteredFetch();
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
    },
    {
      enabled: true,
      aiJapaneseRuby: true,
      aiProviderId: testProvider.id,
      providers: [testProvider],
      __raw_capture_enabled__: true,
    },
  );
  const sender = annotationSender(4261);
  const prepared = await worker(annotationPrepare(), sender);
  const nonce = prepared.dispatches[0].nonce;
  const pending = worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce }, sender);
  await entered;
  await worker({ type: "BILAYER_CANCEL_JA_ANNOTATION", contextKey: "netflix:42", nonce }, sender);
  const result = await pending;
  assert.equal(result.errorCode, "context_changed");
  assert.equal(result.requestCount, 1);
  const page = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 10 });
  assert.equal(page.records[0].error, "cancelled");
  assert.equal(page.records[0].failure.errorCode, "context_changed");
  assert.equal(page.records[0].failure.reason, "cancelled");
});

test("the request deadline still records timeout when annotation cancellation follows it", async () => {
  let deadline, enteredFetch;
  const entered = new Promise((resolve) => {
    enteredFetch = resolve;
  });
  const worker = createWorker(
    async (_url, options) => {
      enteredFetch();
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
      );
    },
    {
      enabled: true,
      aiJapaneseRuby: true,
      aiProviderId: testProvider.id,
      providers: [testProvider],
      __raw_capture_enabled__: true,
    },
    true,
    undefined,
    {},
    {
      setTimeout(callback, ms) {
        if (ms === 20000) {
          deadline = callback;
          return 0;
        }
        return setTimeout(callback, ms);
      },
    },
  );
  const sender = annotationSender(4262);
  const prepared = await worker(annotationPrepare(), sender);
  const nonce = prepared.dispatches[0].nonce;
  const pending = worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce }, sender);
  await entered;
  deadline();
  await worker({ type: "BILAYER_CANCEL_JA_ANNOTATION", contextKey: "netflix:42", nonce }, sender);
  await pending;
  const page = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 10 });
  assert.equal(page.records[0].error, "timeout");
  assert.equal(page.records[0].failure.errorCode, "unavailable");
});
