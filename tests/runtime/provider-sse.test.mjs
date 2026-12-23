import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { modules: { sse } } = await loadModuleGraph({
  modules: { sse: new URL("../../extension/src/background/provider_sse.ts", import.meta.url) },
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const encoder = new TextEncoder();
const frame = (body, event = "misleading", ending = "\r\n") => `event: ${event}${ending}data: ${JSON.stringify(body)}${ending}${ending}`;
function byteChunks(input, cuts) {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  const points = [0, ...new Set(cuts.filter((cut) => cut > 0 && cut < bytes.length)), bytes.length].sort((a, b) => a - b);
  // 非零 byteOffset：decoder 必须尊重 view 的范围。
  return points.slice(0, -1).map((start, index) => {
    const storage = new Uint8Array(points[index + 1] - start + 11).fill(255);
    storage.set(bytes.subarray(start, points[index + 1]), 7);
    return storage.subarray(7, storage.length - 4);
  });
}
function streamOf(chunks) {
  return new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });
}
async function events(chunks, apiKind = "chat_completions", signal = new AbortController().signal) {
  const result = [];
  const body = streamOf(chunks);
  for await (const event of sse.readStreamEvents(body, apiKind, signal)) result.push(event);
  assert.equal(body.locked, false);
  return plain(result);
}

test("decoder supports all SSE line endings, comments, multiline data and unfinished tail frames", () => {
  const decoder = new sse.SseDecoder();
  const text = ": comment\r\nevent: first\r\ndata: 甲😀\r\ndata:  第二行\r\n\r\nignored: field\rdata: 尾行\r\rdata:\ndata:第三行";
  const frames = byteChunks(text, Array.from({ length: encoder.encode(text).length - 1 }, (_, i) => i + 1)).flatMap((chunk) => decoder.push(chunk));
  frames.push(...decoder.finish());
  assert.deepEqual(plain(frames), [{ event: "first", data: "甲😀\n 第二行" }, { data: "尾行" }, { data: "\n第三行" }]);
  assert.equal(decoder.reason, null);
  assert.deepEqual(plain(decoder.finish()), []);
});

test("comments and event-only frames emit nothing; empty data emits a frame", () => {
  const decoder = new sse.SseDecoder();
  assert.deepEqual(plain(decoder.push(encoder.encode(":ping\n\nevent: unused\n\ndata:\n\n"))), [{ data: "" }]);
});

test("SSE comment lines surface one activity event each without becoming data", async () => {
  const text = ": keepalive\n\n: keepalive\n\n" + frame({ choices: [{ delta: { content: "17\t甲" } }] }) + "data: [DONE]\n\n";
  assert.deepEqual(await events(byteChunks(text, [])), [
    { kind: "activity" }, { kind: "activity" }, { kind: "delta", text: "17\t甲" }, { kind: "completed" },
  ]);
  // 注释不是帧：解码器仍只交付 data 帧，activity 由读流边界单独产出。
  const decoder = new sse.SseDecoder();
  assert.deepEqual(plain(decoder.push(encoder.encode(": keepalive\n\n"))), []);
  assert.equal(decoder.takeActivity(), 1);
  assert.equal(decoder.takeActivity(), 0);
});

for (const partition of ["one chunk", "every byte", "selected boundaries"]) {
  test(`both APIs preserve identical wire text through ${partition}`, async () => {
    const pieces = ["17\t中文😀\\n下一句\n", "42\t第二行\n", "108\t尾行"];
    const expected = pieces.join("");
    const chat = frame({ choices: [{ delta: { role: "assistant" } }] }) + pieces.map((content) => frame({ choices: [{ delta: { content } }] })).join("") + "data: [DONE]\r\n\r\n";
    const responses = frame({ type: "response.created" }) + pieces.map((delta) => frame({ type: "response.output_text.delta", delta })).join("") + frame({ type: "response.completed" });
    for (const [apiKind, text] of [["chat_completions", chat], ["responses", responses]]) {
      const bytes = encoder.encode(text);
      const cuts = partition === "one chunk" ? [] : partition === "every byte" ? Array.from({ length: bytes.length - 1 }, (_, i) => i + 1)
        : [text.indexOf("data:") + 2, text.indexOf("\r") + 1, encoder.encode(text.slice(0, text.indexOf("😀"))).length + 2,
          encoder.encode(text.slice(0, text.indexOf("\r\n\r\n") + 3)).length];
      const result = await events(byteChunks(text, cuts), apiKind);
      assert.equal(result.filter((event) => event.kind === "delta").map((event) => event.text).join(""), expected);
      assert.deepEqual(result.at(-1), { kind: "completed" });
      assert.equal(result.filter((event) => event.kind !== "delta").length, 1);
    }
  });
}

test("chat stop accepts EOF including a tail frame and retains same-frame content", async () => {
  const text = frame({ choices: [{ delta: { content: "17\t甲" }, finish_reason: "stop" }] }).trimEnd();
  assert.deepEqual(await events(byteChunks(text, [])), [{ kind: "delta", text: "17\t甲" }, { kind: "completed" }]);
});

for (const reason of ["length", "content_filter", "tool_calls"]) {
  test(`chat ${reason} is terminal and includes the original reason`, async () => {
    const text = frame({ choices: [{ delta: { content: "17\t已接受\n" } }] }) + frame({ choices: [{ delta: {}, finish_reason: reason }] }) + "data: [DONE]\n\n";
    assert.deepEqual(await events(byteChunks(text, [])), [{ kind: "delta", text: "17\t已接受\n" }, { kind: "failed", reason }]);
  });
}
for (const reason of ["response.failed", "response.incomplete", "error"]) {
  test(`${reason} is terminal even when event header claims completion`, async () => {
    const text = frame({ type: reason }, "response.completed") + frame({ type: "response.output_text.delta", delta: "late" });
    assert.deepEqual(await events(byteChunks(text, []), "responses"), [{ kind: "failed", reason }]);
  });
}

test("completed prevents later deltas and failures in the same chunk", async () => {
  for (const apiKind of ["chat_completions", "responses"]) {
    const text = apiKind === "responses" ? frame({ type: "response.completed" }) + frame({ type: "error" })
      : "data: [DONE]\n\n" + frame({ choices: [{ delta: { content: "late" } }] });
    assert.deepEqual(await events(byteChunks(text, []), apiKind), [{ kind: "completed" }]);
  }
});

test("EOF without completion fails after preserving earlier deltas", async () => {
  assert.deepEqual(await events(byteChunks(frame({ choices: [{ delta: { content: "17\t半行" } }] }), [])), [
    { kind: "delta", text: "17\t半行" }, { kind: "failed", reason: "unexpected_eof" },
  ]);
  assert.deepEqual(await events([], "responses"), [{ kind: "failed", reason: "unexpected_eof" }]);
});

for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0xe4, 0xb8])]) {
  test(`invalid UTF-8 ${Array.from(bytes)} terminates with decode_failed`, async () => {
    assert.deepEqual(await events([bytes]), [{ kind: "failed", reason: "decode_failed" }]);
    const decoder = new sse.SseDecoder();
    decoder.push(bytes);
    decoder.finish();
    assert.equal(decoder.reason, "decode_failed");
    assert.deepEqual(plain(decoder.push(encoder.encode("data: late\n\n"))), []);
  });
}

const responseDelta = (delta) => `data: ${JSON.stringify({ type: "response.output_text.delta", delta })}`;
const validPrefix = `\uFEFF${responseDelta("甲😀�")}\r\n\r\n:ping\r\n\uFEFF${responseDelta("ignored")}\n\n${responseDelta("乙")}\r\n\r`;
const partialFrame = `\n${responseDelta("unfinished")}\n`;
const suffix = `\n${responseDelta("late")}\n\n`;
for (const [label, prefix, malformed, tail] of [
  ["bad byte at a CRLF boundary", validPrefix, [0xff], suffix],
  ["invalid continuation after a data line", validPrefix + partialFrame, [0xf0, 0x9f], suffix],
  ["truncated UTF-8 at EOF", validPrefix + partialFrame, [0xe4, 0xb8], ""],
]) {
  test(`preserves complete SSE events for every split with ${label}`, async () => {
    const bytes = Uint8Array.of(...encoder.encode(prefix), ...malformed, ...encoder.encode(tail));
    const expected = [
      { kind: "delta", text: "甲😀�" }, { kind: "activity" }, { kind: "delta", text: "乙" },
      { kind: "failed", reason: "decode_failed" },
    ];
    const cuts = Array.from({ length: bytes.length - 1 }, (_, index) => index + 1);
    assert.deepEqual(await events(byteChunks(bytes, []), "responses"), expected, "single chunk");
    assert.deepEqual(await events(byteChunks(bytes, cuts), "responses"), expected, "one byte per chunk");
    for (const cut of cuts) {
      assert.deepEqual(await events(byteChunks(bytes, [cut]), "responses"), expected, `split at byte ${cut}`);
    }
  });
}

test("mapper ignores role/usage and Responses metadata; JSON type controls mapping", () => {
  for (const body of [{ choices: [{ delta: { role: "assistant" } }] }, { choices: [], usage: {} }]) {
    assert.equal(sse.mapSseFrame("chat_completions", { data: JSON.stringify(body) }), null);
  }
  for (const type of ["response.created", "response.in_progress", "response.usage"]) {
    assert.equal(sse.mapSseFrame("responses", { event: "response.completed", data: JSON.stringify({ type }) }), null);
  }
  assert.deepEqual(plain(sse.mapSseFrame("responses", { event: "error", data: JSON.stringify({ type: "response.output_text.delta", delta: "甲" }) })), { kind: "delta", text: "甲" });
  assert.equal(sse.mapSseFrame("responses", { event: "response.completed", data: "{}" }), null);
  assert.deepEqual(plain(sse.mapSseFrame("chat_completions", { data: "{" })), { kind: "failed", reason: "invalid_json" });
});

test("abort interrupts a pending read, cancels the source and releases its reader", async () => {
  const controller = new AbortController();
  let cancelled = 0;
  const body = new ReadableStream({ cancel() { cancelled++; } });
  const iterator = sse.readStreamEvents(body, "responses", controller.signal);
  const reading = iterator.next();
  controller.abort();
  const result = await reading;
  assert.equal(result.done, true);
  assert.equal(result.value, undefined);
  assert.equal(cancelled, 1);
  assert.equal(body.locked, false);
});

test("pre-aborted signals do not read; consumer return cancels an open body", async () => {
  const controller = new AbortController();
  controller.abort();
  const body = streamOf([encoder.encode("data: [DONE]\n\n")]);
  const result = await sse.readStreamEvents(body, "chat_completions", controller.signal).next();
  assert.equal(result.done, true);
  assert.equal(result.value, undefined);
  assert.equal(body.locked, false);
  let cancelled = 0;
  const open = new ReadableStream({ start(c) { c.enqueue(encoder.encode(frame({ type: "response.output_text.delta", delta: "甲" }))); }, cancel() { cancelled++; } });
  for await (const event of sse.readStreamEvents(open, "responses", new AbortController().signal)) {
    assert.equal(event.text, "甲");
    break;
  }
  assert.equal(cancelled, 1);
  assert.equal(open.locked, false);
});

test("source read failure becomes one terminal event and releases the reader", async () => {
  const body = new ReadableStream({ start(controller) { controller.error(new Error("network lost")); } });
  const result = [];
  for await (const event of sse.readStreamEvents(body, "responses", new AbortController().signal)) result.push(event);
  assert.deepEqual(plain(result), [{ kind: "failed", reason: "read_failed" }]);
  assert.equal(body.locked, false);
});
