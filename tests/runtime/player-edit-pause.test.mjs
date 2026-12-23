import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { modules } = await loadModuleGraph({ modules: { pause: new URL("../../extension/src/content/playerEditPause.ts", import.meta.url) } });
class Video {
  paused = false;
  pauses = 0;
  plays = 0;
  listeners = new Set();
  pause() { this.pauses++; this.paused = true; this.emit("pause"); }
  play() { this.plays++; this.paused = false; this.emit("play"); return Promise.resolve(); }
  emit(event) { for (const listener of [...this.listeners]) listener(event); }
}
function harness({ paused = false, adopt = false } = {}) {
  const video = new Video(); video.paused = paused;
  let current = video;
  const edit = modules.pause.createPlayerEditPause({ media: {
    getVideo: () => current,
    observe(target, listener) { target.listeners.add(listener); return () => target.listeners.delete(listener); },
  }, adoptWaitPause: () => adopt });
  return { video, edit, change: (value) => { current = value; } };
}
test("glossary pauses once and resumes only after the last editor releases", () => {
  const { video, edit } = harness();
  edit.enter("appearance"); edit.enter("glossary"); edit.enter("glossary");
  assert.equal(video.pauses, 1);
  edit.exit("appearance"); assert.equal(video.plays, 0);
  edit.exit("glossary"); assert.equal(video.plays, 1);
  assert.equal(video.listeners.size, 0);
});
test("already paused video stays paused unless first-cue waiting transfers ownership", () => {
  const own = harness({ paused: true }); own.edit.enter("glossary"); own.edit.exit("glossary");
  assert.equal(own.video.plays, 0);
  const waiting = harness({ paused: true, adopt: true }); waiting.edit.enter("glossary"); waiting.edit.exit("glossary");
  assert.equal(waiting.video.pauses, 0); assert.equal(waiting.video.plays, 1);
});
test("user play then pause cancels restoration across repeated focus entries", () => {
  const { video, edit } = harness(); edit.enter("glossary");
  video.play(); video.pause(); edit.enter("glossary"); edit.exit("glossary");
  assert.equal(video.plays, 1); assert.equal(video.paused, true);
});
test("user pause is not mistaken for the editor's own pause", () => {
  const { video, edit } = harness(); edit.enter("glossary"); video.emit("pause"); edit.exit("glossary");
  assert.equal(video.plays, 0);
});
test("media changes, invalidation and unload never restore the old video", () => {
  for (const action of ["invalidate", "dispose"]) {
    const { video, edit } = harness(); edit.enter("glossary"); edit[action](); edit.exit("glossary");
    assert.equal(video.plays, 0); assert.equal(video.listeners.size, 0);
  }
  const { video, edit, change } = harness(); edit.enter("glossary"); change(new Video()); edit.exit("glossary");
  assert.equal(video.plays, 0);
});
test("late programmatic pause and user playback cancel the lease without an extra resume", () => {
  const video = new Video();
  video.pause = () => { video.pauses++; video.paused = true; };
  const edit = modules.pause.createPlayerEditPause({ media: { getVideo: () => video,
    observe(target, listener) { target.listeners.add(listener); return () => target.listeners.delete(listener); } } });
  edit.enter("glossary"); video.emit("pause"); edit.exit("glossary"); assert.equal(video.plays, 1);
});
