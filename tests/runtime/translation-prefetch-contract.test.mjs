import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const contract = (await loadModuleGraph({
  modules: { contract: new URL("../../extension/src/translationBlockContract.ts", import.meta.url) },
})).modules.contract;

const fence = { contextKey: "media-A", generation: 3, planRevision: 7, blockId: "block-17" };
const otherFence = { ...fence, generation: 4 };
const identity = { providerId: "provider", model: "model", modelParametersKey: "{\"temperature\":0.2}" };

function message(type, fields = {}) { return { type, ...fence, ...fields }; }

test("compares all fence fields and exposes the six port message shapes", () => {
  assert.equal(contract.sameFence(fence, { ...fence }), true);
  assert.equal(contract.sameFence(fence, otherFence), false);
  const messages = [
    message("block.open", { identity, items: [{ id: "17", text: "原文" }], expectedIds: ["17"], contextBefore: [{ source: "前文", translation: "译文" }], streamMode: "auto" }),
    message("block.cancel", { reason: "seek" }),
    message("block.accepted", { id: "17", text: "译文", acceptedAt: 1 }),
    message("block.completed", { acceptedIds: ["17"], missingIds: [], timing: { totalMs: 1 } }),
    message("block.failed", { classification: "transient", reason: "timeout", missingIds: ["17"], retryAt: 10 }),
    message("block.interrupted", { reason: "worker_shutdown", acceptedIds: [], unacceptedIds: ["17"] }),
  ];
  assert.deepEqual(messages.map(({ type }) => type), [
    "block.open", "block.cancel", "block.accepted", "block.completed", "block.failed", "block.interrupted",
  ]);
});

test("accepts lines idempotently and sends a stale event through the diagnostic effect", () => {
  let state = contract.createBlockState(fence, ["17", "42", "108"]);
  const accepted = (id) => message("block.accepted", { id, text: `译${id}`, acceptedAt: 1 });
  state = contract.reduceBlockState(state, accepted("42")).state;
  const duplicate = contract.reduceBlockState(state, accepted("42"));
  assert.equal(duplicate.effect, "applied");
  assert.equal(duplicate.state, state);
  const stale = contract.reduceBlockState(state, { ...accepted("17"), ...otherFence });
  assert.equal(stale.effect, "stale_event");
  assert.equal(stale.state, state);
  assert.deepEqual(JSON.parse(JSON.stringify(state.missingIds)), ["17", "108"]);
});

test("completed is complete only with no missing ids and partial completion returns the gap", () => {
  const partial = contract.createBlockState(fence, ["17", "42", "108"]);
  const partialResult = contract.reduceBlockState(partial, message("block.completed", {
    acceptedIds: ["42"], missingIds: ["17", "108"], timing: { totalMs: 2 },
  }));
  assert.equal(partialResult.state.status, "partial");
  assert.deepEqual(JSON.parse(JSON.stringify(partialResult.state.acceptedIds)), ["42"]);
  assert.deepEqual(JSON.parse(JSON.stringify(partialResult.state.missingIds)), ["17", "108"]);

  const complete = contract.createBlockState(fence, ["17", "42"]);
  const completeResult = contract.reduceBlockState(complete, message("block.completed", {
    acceptedIds: ["17", "42"], missingIds: [], timing: { totalMs: 2 },
  }));
  assert.equal(completeResult.state.status, "complete");
  assert.deepEqual(JSON.parse(JSON.stringify(completeResult.state.missingIds)), []);
});

test("failed and interrupted states retain accepted ids and return every unaccepted id", () => {
  let state = contract.createBlockState(fence, ["17", "42", "108"]);
  state = contract.reduceBlockState(state, message("block.accepted", { id: "17", text: "译17", acceptedAt: 1 })).state;
  const failed = contract.reduceBlockState(state, message("block.failed", {
    classification: "rate_limit", reason: "429", missingIds: ["42", "108"], retryAt: 100,
  }));
  assert.equal(failed.state.status, "failed");
  assert.deepEqual(JSON.parse(JSON.stringify(failed.state.acceptedIds)), ["17"]);
  assert.deepEqual(JSON.parse(JSON.stringify(failed.state.missingIds)), ["42", "108"]);
  assert.deepEqual(JSON.parse(JSON.stringify(failed.state.failure)), {
    classification: "rate_limit", reason: "429", retryAt: 100,
  });

  const interrupted = contract.reduceBlockState(state, message("block.interrupted", {
    reason: "port_closed", acceptedIds: ["17"], unacceptedIds: ["42", "108"],
  }));
  assert.equal(interrupted.state.status, "interrupted");
  assert.deepEqual(JSON.parse(JSON.stringify(interrupted.state.missingIds)), ["42", "108"]);
});
