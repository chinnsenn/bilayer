import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { createFirstCueWait } = (await loadModuleGraph({ modules: {
  wait: new URL("../../extension/src/content/first_cue_wait.ts", import.meta.url),
} })).modules.wait;
const cue = { id: "cue-73", start: 37.4, end: 39.1 };
function harness() {
  let now = 17000, sequence = 0;
  const timers = new Map(), callbacks = [];
  const clock = { setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms }); callbacks.push(fn); return id; },
    clearTimeout(id) { timers.delete(id); } };
  const w = createFirstCueWait({ clock });
  function video() { return { paused: false, pauses: 0, plays: 0,
    pause() { this.pauses++; this.paused = true; },
    async play() { this.plays++; this.paused = false; } }; }
  const v = video();
  const observe = (patch = {}) => w.observe({ video: v, playheadSeconds: 37.8, firstCue: cue, accepted: false, ...patch });
  function tick(ms) { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } }
  w.setContext("episode:73", 2, true);
  return { w, v, video, observe, tick, timers, callbacks };
}

test("only first cue acceptance resumes; duplicate and unrelated events do not replay", () => {
  const h = harness(); h.observe(); assert.equal(h.v.pauses, 1);
  h.w.onAccepted("cue-80"); assert.equal(h.v.plays, 0);
  h.w.onVideoPause(h.v); h.w.onAccepted(cue.id);
  assert.equal(h.v.plays, 1); assert.equal(h.timers.size, 0);
  h.w.onAccepted(cue.id); h.tick(3000); h.observe();
  assert.equal(h.v.plays, 1); assert.equal(h.v.pauses, 1);
});

test("three second deadline is exact; asynchronous own pause remains consumable after acceptance", () => {
  const h = harness(); h.observe(); h.tick(2999); assert.equal(h.v.plays, 0);
  h.tick(1); assert.equal(h.v.plays, 1); assert.equal(h.timers.size, 0);
  h.w.onVideoPause(h.v); h.tick(30000); assert.equal(h.v.plays, 1);
  h.w.setContext("episode:73", 3, true); h.observe();
  h.w.onAccepted(cue.id); h.w.onVideoPause(h.v); assert.equal(h.v.plays, 2);
});

test("own asynchronous pause is consumed, subsequent user pause revokes resume", () => {
  const h = harness(); h.observe(); h.w.onVideoPause(h.v);
  h.w.onVideoPause(h.v); h.w.onAccepted(cue.id); h.tick(3000);
  assert.equal(h.v.plays, 0); assert.equal(h.timers.size, 0);
});

for (const transition of ["seek", "context", "generation", "dispose"]) {
  test(`${transition} invalidates wait and stale timer without resuming`, () => {
    const h = harness(); h.observe(); const oldTimer = h.callbacks[0];
    if (transition === "seek") h.w.onSeek();
    if (transition === "context") h.w.setContext("episode:80", 2, true);
    if (transition === "generation") h.w.setContext("episode:73", 3, true);
    if (transition === "dispose") h.w.dispose();
    oldTimer(); assert.equal(h.v.plays, 0); assert.equal(h.timers.size, 0);
    h.w.onVideoPause(h.v);
    h.v.paused = false; h.observe();
    assert.equal(h.v.pauses, transition === "context" || transition === "generation" ? 2 : 1);
    if (transition === "context" || transition === "generation") {
      oldTimer(); assert.equal(h.v.plays, 0);
      h.w.onAccepted(cue.id); assert.equal(h.v.plays, 1);
    }
    h.w.dispose();
  });
}

test("seek before the first cue consumes this generation; toggling enabled cannot rearm it", () => {
  const h = harness(); h.w.onSeek(); h.observe(); assert.equal(h.v.pauses, 0);
  h.w.setContext("episode:73", 2, false); h.w.setContext("episode:73", 2, true); h.observe();
  assert.equal(h.v.pauses, 0);
  h.w.setContext("episode:73", 3, true); h.observe(); assert.equal(h.v.pauses, 1);
});

for (const classification of ["user_action", "rate_limit"]) {
  for (const waiting of [false, true]) test(`${classification} ${waiting ? "ends own pause" : "prevents first pause"}`, () => {
    const h = harness(); if (waiting) h.observe();
    h.w.onBlockFailed(classification); h.observe(); h.tick(3000);
    assert.equal(h.v.pauses, waiting ? 1 : 0); assert.equal(h.v.plays, waiting ? 1 : 0);
    h.w.setContext("episode:73", 3, true); h.v.paused = false; h.observe();
    assert.equal(h.v.pauses, waiting ? 2 : 1); h.w.dispose();
  });
}

test("transient failure retains wait until timeout; disabling provider resumes and prevents a new wait", () => {
  const h = harness(); h.w.onBlockFailed("transient"); h.observe();
  h.w.onBlockFailed("transient"); h.tick(2999); assert.equal(h.v.plays, 0);
  h.tick(1); assert.equal(h.v.plays, 1);
  h.w.setContext("episode:73", 3, true); h.observe();
  h.w.setContext("episode:73", 3, false); assert.equal(h.v.plays, 2);
  h.observe(); assert.equal(h.v.pauses, 2);
  h.w.setContext("episode:80", 4, false); h.observe(); assert.equal(h.v.pauses, 2);
});

test("cue interval, accepted state, absent cue and preexisting pause gate waiting", () => {
  const h = harness();
  h.observe({ firstCue: null }); h.observe({ playheadSeconds: 37.39 });
  h.observe({ playheadSeconds: 39.1 }); h.observe({ accepted: true });
  h.v.paused = true; h.observe(); assert.equal(h.v.pauses, 0);
  h.v.paused = false; h.observe(); assert.equal(h.v.pauses, 1); h.w.dispose();
});

test("only the same still-paused video is resumed; other video's pause is ignored", () => {
  const h = harness(), other = h.video(); h.observe(); h.w.onVideoPause(other);
  h.w.onAccepted(cue.id); assert.equal(h.v.plays, 1); assert.equal(other.plays, 0);
  h.w.setContext("episode:73", 3, true); h.observe(); h.v.paused = false;
  h.w.onAccepted(cue.id); assert.equal(h.v.plays, 1);
  h.w.setContext("episode:73", 4, true); h.observe(); h.observe({ video: other });
  h.w.onAccepted(cue.id); assert.equal(h.v.plays, 1); assert.equal(other.plays, 0);
});
