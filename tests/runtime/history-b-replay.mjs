import assert from "node:assert/strict";
import { createWorker, sender } from "./helpers/translationWorkerHarness.mjs";
import { parseSubtitle, stripSrtMetadata } from "../../extension/src/content/subtitleParser.ts";

switch (process.argv[2]) {
  case "D068": {
    const storage = { guidance: { entrySeen: true, aiPromptCount: 2 } };
    let now = Date.UTC(2026, 10, 1);
    class Clock extends Date { static now() { return now; } }
    const worker = () => createWorker(async () => assert.fail("guidance must stay local"), storage, true, storage, {}, { Date: Clock });
    const claim = { type: "BILAYER_CLAIM_AI_PROMPT", mediaId: "netflix:42", contextKey: "netflix:42", context: {
      eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false,
    } };
    const grant = await worker()(claim, sender);
    assert.equal(grant.allowed, true);
    // Drop the reply at the transport boundary. No content consumer can display it.
    const restarted = worker();
    const { guidance } = await restarted({ type: "BILAYER_READ_GUIDANCE" }, sender);
    const whilePending = await restarted(claim, sender);
    assert.equal(guidance.aiPromptCount, 2);
    assert.equal(whilePending.retryable, true);
    now = grant.reservation.expiresAt;
    const retry = await restarted(claim, sender);
    assert.equal(retry.allowed, true);
    const exposure = { type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", mediaId: claim.mediaId, contextKey: claim.contextKey,
      reservationId: retry.reservation.id };
    assert.equal((await restarted(exposure, sender)).recorded, true);
    assert.equal((await worker()(exposure, sender)).recorded, true);
    const final = await restarted({ type: "BILAYER_READ_GUIDANCE" }, sender);
    assert.equal(final.guidance.aiPromptCount, 3);
    console.log(JSON.stringify({ defect: "D068", undelivered: guidance.aiPromptCount, afterExpiry: retry.allowed,
      confirmedAfterRestart: final.guidance.aiPromptCount }));
    break;
  }
  case "D072": {
    const stamp = "00:00:01,002 --> 00:00:02,010";
    for (const [text, cleaned, body] of [
      [`1984\n${stamp}\n本当です`, "本当です", "本当です"],
      [`1984\n\n${stamp}\n本当です`, "1984\n\n本当です", "1984 本当です"],
      [`${stamp}\n1984`, "1984", "1984"],
    ]) {
      const cue = { startMs: 5000, endMs: 9000, text };
      const result = { cleaned: stripSrtMetadata(text), cue: parseSubtitle(JSON.stringify([cue])) };
      assert.deepEqual(result, { cleaned, cue: [{ ...cue, text: body }] });
      assert.equal(stripSrtMetadata(result.cleaned), result.cleaned);
      console.log(JSON.stringify({ defect: "D072", input: cue, result }));
    }
    break;
  }
  default:
    throw Error("Pass D068 or D072");
}
