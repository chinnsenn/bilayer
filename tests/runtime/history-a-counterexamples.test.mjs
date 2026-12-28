// [INPUT]: Original source-entry replays for frame identity and native caption takeover.
// [OUTPUT]: Vitest discovers both independent observables and checks every recorded phase.
// [POS]: Default runner for the standalone counterexamples.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { beforeAll, test } from 'vitest';

// The replay launches a separate compiler and loads both extension entry graphs.
const replayTimeout = 120_000;
const replay = fileURLToPath(new URL('./history-a-baseline-replay.mjs', import.meta.url));
let reports;

beforeAll(async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [replay], { timeout: replayTimeout });
  reports = new Map(stdout.trim().split('\n').map((line) => {
    const report = JSON.parse(line);
    return [report.id, report];
  }));
}, replayTimeout + 10_000);

function assertReplay(id, caseCount) {
  const { cases, violated, predicate } = reports.get(id);
  assert.equal(cases.length, caseCount);
  const failures = cases.filter(({ expected, observed }) => !isDeepStrictEqual(expected, observed));
  assert.deepEqual(failures, [], predicate);
  assert.equal(violated, false);
}

test('D018 cd6fc1b6 top-frame controls fetch and every child-frame case rejects before body IO', () => {
  assertReplay('D018', 6);
});

test('D024 30fc0619 native renderer remains available until an active replacement cue', () => {
  assertReplay('D024', 9);
});
