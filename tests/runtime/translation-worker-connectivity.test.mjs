import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { settingsSender, createWorker, blockStream, plain } from "./helpers/translationWorkerHarness.mjs";

test("guidance marks are serialized, counted only when saved, and limited to three AI prompts", async () => {
  const worker = createWorker(async () => {
    throw new Error("must not reach the network");
  });
  const popupSender = { id: "extension-id", url: "extension://popup.html", tab: { id: 12, url: "extension://popup.html" } };

  // 自有页面与受支持播放页可读取；非播放页网页与外部扩展一律被拒。
  assert.deepEqual(plain(await worker({ type: "BILAYER_READ_GUIDANCE" }, popupSender)).ok, true);
  assert.equal(
    (
      await worker(
        { type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" },
        {
          id: "extension-id",
          url: "https://www.netflix.com/watch/1",
          tab: { id: 13, url: "https://www.netflix.com/watch/1" },
        },
      )
    ).ok,
    true,
    "受支持播放页的 content 需要领取 AI 提示次数与面板标记",
  );
  assert.deepEqual(
    plain(
      await worker(
        { type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" },
        {
          id: "extension-id",
          url: "https://example.com/",
          tab: { id: 14, url: "https://example.com/" },
        },
      ),
    ),
    { ok: false, errorCode: "configuration" },
  );
  assert.deepEqual(
    plain(
      await worker(
        { type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" },
        {
          id: "other-extension",
          url: "extension://popup.html",
        },
      ),
    ),
    { ok: false, errorCode: "configuration" },
  );

  // 并发标记必须全部落地：串行读改写不允许后写覆盖前写。
  const marks = ["entrySeen", "settingsSeen", "panelSeen", "aiCostAcknowledged"];
  const responses = await Promise.all(marks.map((mark) => worker({ type: "BILAYER_MARK_GUIDANCE", mark }, popupSender)));
  assert.equal(
    responses.every((response) => response.ok === true),
    true,
  );
  const guidance = (await worker({ type: "BILAYER_READ_GUIDANCE" }, popupSender)).guidance;
  assert.deepEqual(
    marks.map((mark) => guidance[mark]),
    [true, true, true, true],
  );

  // 未知标记不得写入任何内容。
  assert.deepEqual(plain(await worker({ type: "BILAYER_MARK_GUIDANCE", mark: "unknownSeen" }, popupSender)), {
    ok: false,
    errorCode: "configuration",
  });

  // AI 需求卡：合格才计数，达到 3 次后不再允许，永久拒绝同样生效。
  const context = {
    eligiblePlayback: true,
    hasHumanSubtitleInMyLanguage: false,
    providerConnected: false,
    shownThisPlayback: false,
  };
  const playbackSender = {
    id: "extension-id", frameId: 0, url: "https://www.netflix.com/watch/42",
    tab: { id: 42, url: "https://www.netflix.com/watch/42" },
  };
  const claim = { type: "BILAYER_CLAIM_AI_PROMPT", mediaId: "netflix:42", contextKey: "netflix:42" };
  assert.equal((await worker({ ...claim, context }, popupSender)).errorCode, "configuration");
  assert.equal((await worker({ type: "BILAYER_READ_GUIDANCE" }, popupSender)).guidance.aiPromptCount, 0);
  const claims = [];
  for (let index = 0; index < 4; index++) {
    const grant = await worker({ ...claim, context }, playbackSender);
    claims.push(grant.allowed);
    if (grant.allowed) assert.equal((await worker({ ...claim, type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE",
      reservationId: grant.reservation.id }, playbackSender)).recorded, true);
  }
  assert.deepEqual(claims, [true, true, true, false]);
  assert.equal((await worker({ type: "BILAYER_READ_GUIDANCE" }, popupSender)).guidance.aiPromptCount, 3);
  assert.equal(
    (await worker({ ...claim, context: { ...context, providerConnected: true } }, playbackSender)).allowed,
    false,
    "已连接服务时不提示",
  );
  assert.equal(
    (await worker({ ...claim, context: { ...context, hasHumanSubtitleInMyLanguage: true } }, playbackSender))
      .allowed,
    false,
    "已有我的语言人工字幕时不提示",
  );
  assert.equal((await worker({ type: "BILAYER_DISMISS_AI_PROMPT" }, popupSender)).ok, true);
});

test("onboarding page is authorized to run provider connectivity test and rejects unauthorized senders", async () => {
  let sent;
  const worker = createWorker(
    async (url, options) => {
      sent = { url, options };
      return blockStream(["[[c1]] 你好。", "[[c2]] 保持镇定。", "[[c3]] 我们应该离开了。", "[[c4]] 没人注意到。"]);
    },
    {
      aiProviderId: "openai",
      providers: [{ id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "key1" }],
    },
  );

  const onboardingSender = {
    id: "extension-id",
    url: "extension://onboarding.html",
    tab: { id: 10, url: "extension://onboarding.html" },
  };
  const result = await worker(
    { type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "openai" } },
    onboardingSender,
  );
  assert.equal(result.ok, true);
  assert.equal("jsonMode" in result, false, "探测回包不再携带 JSON 模式协商结果");
  assert.equal(sent.options.headers.authorization, "Bearer key1");
  // 探测发的是与块执行器同形状的逐行请求：非流式回退前先按 provider 的 streamMode 走流式。
  const request = JSON.parse(sent.options.body);
  assert.equal(request.stream, true);
  assert.equal(request.messages[0].content.includes("只翻译 items"), true);

  const maliciousSender = {
    id: "extension-id",
    url: "https://evil.com",
    tab: { id: 11, url: "https://evil.com" },
  };
  const deniedResult = await worker(
    { type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "openai" } },
    maliciousSender,
  );
  assert.equal(deniedResult.ok, false);
});

test("connectivity probe falls back once to a non-streaming body when the provider rejects streaming", async () => {
  const calls = [];
  const worker = createWorker(
    async (_url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ stream: body.stream, instruction: body.messages[0].content });
      if (body.stream) {
        return new Response(JSON.stringify({ error: { message: "stream unsupported by this proxy" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。" } }],
      });
    },
    {
      aiProviderId: "deepseek",
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          endpoint: "https://api.deepseek.com/v1/chat/completions",
          model: "deepseek-chat",
          credential: "key",
        },
      ],
    },
  );

  const result = await worker(
    { type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "deepseek" } },
    settingsSender,
  );
  assert.equal(result.ok, true);
  // 非流式请求不带 stream 字段，与块执行器的回退请求同形。
  assert.deepEqual(calls.map(({ stream }) => stream === true), [true, false], "能力错误只回退一次非流式");
  assert.equal(calls[1].instruction.includes("只翻译 items"), true);
  assert.equal("jsonMode" in result, false);
});

test("a non-streaming provider is probed with a plain body and accepted from the JSON envelope", async () => {
  let sent;
  const worker = createWorker(
    async (_url, options) => {
      sent = JSON.parse(options.body);
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。" } }] });
    },
    {
      aiProviderId: "plain",
      providers: [{ id: "plain", name: "Plain", endpoint: "https://plain.example/v1/chat/completions",
        streamMode: "never", model: "plain-v1", credential: "key" }],
    },
  );
  const result = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "plain" } }, settingsSender);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal("stream" in sent, false, "streamMode=never 不发送流式字段");
});

test("a non-streaming probe rejects a 200 body that is not an acceptable completion envelope", async () => {
  const bodies = [
    { nope: true },
    { choices: [] },
    { choices: [{ message: { content: {} } }] },
    // 合法信封但正文不是 wire 行：解析得到的行没有一条被接受。
    { choices: [{ finish_reason: "stop", message: { content: "这不是一行译文" } }] },
  ];
  for (const body of bodies) {
    const worker = createWorker(async () => Response.json(body), {
      aiProviderId: "plain",
      providers: [{ id: "plain", name: "Plain", endpoint: "https://plain.example/v1/chat/completions",
        streamMode: "never", model: "plain-v1", credential: "key" }],
    });
    const result = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "plain" } }, settingsSender);
    assert.equal(result.ok, false, `body ${JSON.stringify(body)} must not pass`);
    assert.equal(result.errorCode, "invalid_response");
    assert.equal("latencyMs" in result, false);
  }
});

test("the probe follows the provider's apiKind: a responses provider is tested with the responses shape", async () => {
  let sent;
  const worker = createWorker(
    async (_url, options) => {
      sent = JSON.parse(options.body);
      // Responses API 的事件形状：output_text.delta + response.completed。
      return new Response([
        `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。" })}\n\n`,
        `data: ${JSON.stringify({ type: "response.completed" })}\n\n`,
      ].join(""), { headers: { "Content-Type": "text/event-stream" } });
    },
    {
      aiProviderId: "responses",
      providers: [{
        id: "responses", name: "Responses", endpoint: "https://api.openai.com/v1/responses",
        apiKind: "responses", model: "gpt-4o-mini", credential: "key",
      }],
    },
  );
  const result = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "responses" } }, settingsSender);
  assert.equal(result.ok, true, JSON.stringify(result));
  // Responses 形状：instructions + input 字符串，而不是 chat completions 的 messages 数组。
  assert.equal(typeof sent.instructions, "string");
  assert.equal(sent.instructions.includes("只翻译 items"), true);
  assert.equal(typeof sent.input, "string");
  assert.equal(JSON.parse(sent.input).items[0].id, "c1");
  assert.equal("messages" in sent, false);
});

test("a provider that answers with a non-parseable body never reports a successful probe", async () => {
  const worker = createWorker(async () => new Response("not a translated line", {
    headers: { "Content-Type": "text/event-stream" },
  }), {
    aiProviderId: "legacy",
    providers: [{ id: "legacy", name: "Legacy", endpoint: "https://legacy.example/v1/chat/completions",
      model: "legacy-v1", credential: "key" }],
  });
  const result = await worker({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "legacy" } }, settingsSender);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "invalid_response");
  assert.equal("warning" in result, false);
});

test("strict probe accepts angle/double-bracket sentinels and rejects merged, incomplete and non-matching outputs", async () => {
  const angleInline = "<c1> 你好。 <c2> 保持镇定。 <c3> 我们应该离开了。 <c4> 没人注意到。";
  const bracketInline = "[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。";
  const bracketLines = "[[c1]] 你好。\n[[c2]] 保持镇定。\n[[c3]] 我们应该离开了。\n[[c4]] 没人注意到。";
  const mergedUnbracketed = "c1 你好。 c2 保持镇定。 c3 我们应该离开了。 c4 没人注意到。";

  for (const mode of ["always", "never"]) {
    const respond = (text) => mode === "always"
      ? blockStream([text])
      : Response.json({ choices: [{ finish_reason: "stop", message: { content: text } }] });
    const makeWorkerFor = (text) => createWorker(async () => respond(text), {
      aiProviderId: "probe",
      providers: [{ id: "probe", name: "Probe", endpoint: "https://probe.example/v1/chat/completions",
        streamMode: mode, model: "m1", credential: "key" }],
    });

    for (const okText of [angleInline, bracketInline, bracketLines]) {
      const result = await makeWorkerFor(okText)({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
      assert.equal(result.ok, true, `${mode} should accept: ${okText} -> ${JSON.stringify(result)}`);
    }

    const merged = await makeWorkerFor(mergedUnbracketed)({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(merged.ok, false, mode);
    assert.equal(merged.errorCode, "invalid_response", mode);
    assert.equal(merged.reason, "merged_output", mode);

    const incomplete = await makeWorkerFor("[[c1]] 你好。 [[c2]] 保持镇定。")({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(incomplete.ok, false, mode);
    assert.equal(incomplete.errorCode, "invalid_response", mode);
    assert.equal(incomplete.reason, "incomplete_output", `${mode}: truncated sentinel tail reports incomplete_output`);

    const duplicate = await makeWorkerFor("[[c1]] 你好。 [[c1]] 重复。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。")({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(duplicate.ok, true, `${mode}: duplicate sentinel must not count as merged_output -> ${JSON.stringify(duplicate)}`);

    const withThink = await makeWorkerFor("<think>Consider [[c1]] Hello</think>\n[[c1]] 你好。 [[c2]] 保持镇定。 [[c3]] 我们应该离开了。 [[c4]] 没人注意到。")({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(withThink.ok, true, `${mode}: think block should be ignored -> ${JSON.stringify(withThink)}`);

    const incompleteFallback = await makeWorkerFor("c1 你好。\nc2 保持镇定。")({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(incompleteFallback.ok, false, mode);
    assert.equal(incompleteFallback.errorCode, "invalid_response", mode);
    assert.equal(incompleteFallback.reason, "incomplete_output", mode);

    const mismatch = await makeWorkerFor("hello world")({ type: "BILAYER_TEST_PROVIDER", target: { kind: "saved", providerId: "probe" } }, settingsSender);
    assert.equal(mismatch.ok, false, mode);
    assert.equal(mismatch.errorCode, "invalid_response", mode);
    assert.equal(mismatch.reason, "format_mismatch", mode);
  }
});
