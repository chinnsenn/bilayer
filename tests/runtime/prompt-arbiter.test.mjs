import { test, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { createPromptArbiter } from "../../extension/src/content/promptArbiter.ts";

function setup(overrides = {}) {
  const updates = [];
  const expired = [];
  let active = overrides.active ?? true;
  let disposed = false;
  let hasSession = overrides.hasSession ?? true;
  const arbiter = createPromptArbiter({
    prompts: { update: (view) => updates.push(view) },
    isActive: () => active,
    isDisposed: () => disposed,
    hasSession: () => hasSession,
    text: (key) => key,
    onTracksNoticeExpired: (mediaId) => expired.push(mediaId),
    privateWindow: overrides.privateWindow ?? false,
  });
  return {
    arbiter,
    updates,
    expired,
    setActive: (value) => { active = value; },
    setDisposed: (value) => { disposed = value; },
    setHasSession: (value) => { hasSession = value; },
  };
}

const makePrompt = (key, extra = {}) => ({ key, title: key, close: () => {}, ...extra });

test("slot tiers classify blocking vs lower slots and vanished blocks while staying derived", () => {
  const { arbiter, updates } = setup();
  for (const slot of ["entry", "aiDemand", "aiCost", "secondMissing", "appearance", "vanished"]) {
    arbiter.present(slot, makePrompt(`${slot}:1`));
    assert.equal(arbiter.hasBlocking(), true, `${slot} must block`);
    assert.equal(arbiter.isShowing(slot, `${slot}:1`), true);
    assert.equal(arbiter.isShowing(slot, "other"), false);
  }
  for (const slot of ["failure", "status"]) {
    arbiter.present(slot, makePrompt(`${slot}:1`));
    assert.equal(arbiter.hasBlocking(), false, `${slot} must be lower tier`);
  }
  // vanished is blocking yet owned by syncDerived so non-controlling clears it.
  arbiter.present("vanished", makePrompt("status:vanished:m1"));
  assert.equal(arbiter.hasBlocking(), true);
  updates.length = 0;
  arbiter.syncDerived({
    controlling: false,
    mediaId: "m1",
    failureKey: null,
    buildFailure: () => makePrompt("translation:err"),
    buildStatus: () => null,
    resetProviderDismissal: false,
  });
  assert.equal(arbiter.current(), null);
  assert.equal(arbiter.currentSlot(), null);
  assert.equal(updates.length, 1);
  assert.equal(updates[0], null);
});

test("non-derived blocking slots prevent syncDerived from building or consuming status", () => {
  const { arbiter } = setup();
  const entry = makePrompt("entry:m1");
  arbiter.present("entry", entry);
  let builtFailure = 0;
  let builtStatus = 0;
  arbiter.syncDerived({
    controlling: true,
    mediaId: "m1",
    failureKey: "err1",
    buildFailure: () => { builtFailure++; return makePrompt("translation:err1"); },
    buildStatus: () => { builtStatus++; return { slot: "status", prompt: makePrompt("status:tracks:m1") }; },
    resetProviderDismissal: false,
  });
  assert.equal(builtFailure, 0);
  assert.equal(builtStatus, 0);
  assert.equal(arbiter.current(), entry);
  assert.equal(arbiter.isShowingPrompt(entry), true);
  // dismiss with non-matching slot is a no-op
  arbiter.dismiss("appearance");
  assert.equal(arbiter.current(), entry);
  // dismiss with matching slot clears it
  arbiter.dismiss("entry");
  assert.equal(arbiter.current(), null);
});

test("failure dedup latches until failureKey clears, clearFailureDedup, or resetMedia", () => {
  const { arbiter, updates } = setup();
  let builds = 0;
  const sync = (failureKey) => arbiter.syncDerived({
    controlling: true,
    mediaId: "m1",
    failureKey,
    buildFailure: () => { builds++; return makePrompt(`translation:${failureKey}`); },
    buildStatus: () => null,
    resetProviderDismissal: false,
  });
  sync("k1");
  assert.equal(builds, 1);
  assert.equal(arbiter.current()?.key, "translation:k1");
  // steady-state frame does not re-push
  const countAfterFirst = updates.length;
  sync("k1");
  assert.equal(builds, 1);
  assert.equal(updates.length, countAfterFirst);
  // after user dismiss, same failureKey does not reopen
  arbiter.dismiss();
  assert.equal(arbiter.current(), null);
  sync("k1");
  assert.equal(builds, 1);
  assert.equal(arbiter.current(), null);
  // clearing failureKey unlocks k1 again
  sync(null);
  sync("k1");
  assert.equal(builds, 2);
  assert.equal(arbiter.current()?.key, "translation:k1");
  // explicit clearFailureDedup unlocks without clearing via sync(null)
  arbiter.dismiss();
  arbiter.clearFailureDedup();
  sync("k1");
  assert.equal(builds, 3);
  // resetMedia unlocks and clears active prompt
  arbiter.resetMedia();
  assert.equal(arbiter.current(), null);
  sync("k1");
  assert.equal(builds, 4);
});

test("status dismissal resets on media change and provider dismissal resets on flag", () => {
  const { arbiter } = setup();
  const provider = makePrompt("status:provider:m1");
  const sync = (mediaId, statusPrompt, resetProviderDismissal = false) => arbiter.syncDerived({
    controlling: true,
    mediaId,
    failureKey: null,
    buildFailure: () => makePrompt("translation:unused"),
    buildStatus: () => statusPrompt ? { slot: "status", prompt: statusPrompt } : null,
    resetProviderDismissal,
  });
  sync("m1", provider);
  assert.equal(arbiter.current()?.key, provider.key);
  arbiter.dismissStatus(provider.key);
  sync("m1", provider);
  assert.equal(arbiter.current(), null);
  // resetProviderDismissal clears only provider key
  sync("m1", null, true);
  sync("m1", provider);
  assert.equal(arbiter.current()?.key, provider.key);
  // media change clears dismissed status keys
  const tracks = makePrompt("status:tracks:m1");
  arbiter.dismissStatus(tracks.key);
  sync("m1", tracks);
  assert.equal(arbiter.current(), null);
  sync("m2", makePrompt("status:tracks:m2"));
  assert.equal(arbiter.current()?.key, "status:tracks:m2");
  sync("m1", tracks);
  assert.equal(arbiter.current()?.key, tracks.key);
});

test("secondMissing supports deferral, lookup, in-place refresh, and promotion", () => {
  const { arbiter } = setup();
  const first = makePrompt("secondMissing:m1", { title: "v1" });
  const refreshed = makePrompt("secondMissing:m1", { title: "v2" });
  arbiter.queueSecondMissing(first);
  assert.equal(arbiter.findSecondMissing("secondMissing:m1"), first);
  assert.equal(arbiter.findSecondMissing("secondMissing:m2"), null);
  arbiter.updateSecondMissing(first, refreshed);
  assert.equal(arbiter.findSecondMissing("secondMissing:m1"), refreshed);
  assert.equal(arbiter.takePendingSecondMissing(), refreshed);
  assert.equal(arbiter.takePendingSecondMissing(), null);

  arbiter.present("secondMissing", first, { flush: false });
  assert.equal(arbiter.findSecondMissing("secondMissing:m1"), first);
  arbiter.updateSecondMissing(first, refreshed);
  assert.equal(arbiter.current(), refreshed);

  arbiter.queueSecondMissing(first);
  arbiter.clearPendingSecondMissing();
  assert.equal(arbiter.takePendingSecondMissing(), null);
});

test("tracksNotice skips empty text, deduplicates per media/kind, expires in 5s, and cleans timer", () => {
  vi.useFakeTimers();
  try {
    const { arbiter, expired, setDisposed } = setup();
    assert.equal(arbiter.tracksNotice("m1", "none", ""), null);
    assert.equal(arbiter.tracksNotice("m1", "none", "no tracks"), "no tracks");
    vi.advanceTimersByTime(4999);
    assert.equal(expired.length, 0);
    // repeated call does not extend timer
    assert.equal(arbiter.tracksNotice("m1", "none", "no tracks"), "no tracks");
    vi.advanceTimersByTime(1);
    assert.deepEqual(expired, ["m1"]);
    assert.equal(arbiter.tracksNotice("m1", "none", "no tracks"), null);
    // unread is deduplicated independently
    assert.equal(arbiter.tracksNotice("m1", "unread", "cant read"), "cant read");
    // syncMedia with another mediaId cancels active timer
    arbiter.syncMedia("m2");
    vi.advanceTimersByTime(5000);
    assert.deepEqual(expired, ["m1"]);
    // dispose cancels timer and marks clean state
    assert.equal(arbiter.tracksNotice("m2", "none", "none m2"), "none m2");
    arbiter.dispose();
    vi.advanceTimersByTime(5000);
    assert.deepEqual(expired, ["m1"]);
    // disposed guard prevents callback if timer survived
    setDisposed(true);
    assert.equal(arbiter.tracksNotice("m3", "none", "none m3"), "none m3");
    vi.advanceTimersByTime(5000);
    assert.deepEqual(expired, ["m1"]);
  } finally {
    vi.useRealTimers();
  }
});

test("privateWindow fallback stays beneath active prompts and shows when inactive or empty", () => {
  const { arbiter, updates, setActive } = setup({ privateWindow: true, active: false });
  arbiter.enablePrivateWindowNotice();
  assert.equal(updates.at(-1)?.key, "private-window");
  assert.equal(arbiter.current(), null);

  setActive(true);
  const entry = makePrompt("entry:m1");
  arbiter.present("entry", entry);
  assert.equal(updates.at(-1), entry);

  // when inactive, fallback covers active slot
  setActive(false);
  arbiter.flush();
  assert.equal(updates.at(-1)?.key, "private-window");

  // dismissing fallback hides it independently of active slot
  updates.at(-1).close();
  assert.equal(updates.at(-1), null);
  assert.equal(arbiter.current(), entry);
});

test("steady-state syncDerived does not call prompts.update redundantly", () => {
  const { arbiter, updates } = setup();
  const statusPrompt = makePrompt("status:fallback:m1");
  const sync = () => arbiter.syncDerived({
    controlling: true,
    mediaId: "m1",
    failureKey: null,
    buildFailure: () => makePrompt("translation:unused"),
    buildStatus: () => ({ slot: "status", prompt: statusPrompt }),
    resetProviderDismissal: false,
  });
  sync();
  sync();
  sync();
  assert.equal(updates.length, 1);
  assert.equal(updates[0], statusPrompt);
});
