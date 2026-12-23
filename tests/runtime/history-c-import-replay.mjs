// [INPUT]: Real import card, worker selection router and failing extension storage port.
// [OUTPUT]: D104 atomicity, fault reachability, and retry evidence.
// [POS]: Shared replay for the CLI and the automatically discovered import test.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { importFile, importFixture } from './history-c-import.mjs';

export async function replayImportFailure() {
  // The ordinary field identifies the old second write and the new combined write.
  const h = await importFixture(patch => patch.enabled === false);
  try {
    const fields = ['enabled', 'aiProviderId'];
    const before = h.read(fields);
    await h.stage(importFile({ enabled: false, aiProviderId: 'b' }));
    assert.ok(h.dialog());
    assert.deepEqual(h.writes, []);
    await h.confirm();
    const after = h.read(fields);
    const writes = h.writes.slice();
    const failed = h.dialog()?.props.error === 'settingsTransferSaveFailed';
    const visibleAfter = Object.fromEntries(fields.map(key => [key, h.store.settings.value[key]]));
    assert.equal(writes.filter(({ patch, ok }) => patch.enabled === false && !ok).length, 1,
      'the injected failure must hit the physical write containing the imported ordinary setting');
    assert.equal(failed, true, 'the import dialog must report the failed write');
    h.releaseFailure();
    await h.confirm();
    return {
      id: 'D104', before, after, visibleAfter, writes, failed, messages:h.messages.slice(),
      retry: h.read(fields), retryNotice: h.notice(), retryWrites: h.writes.slice(writes.length),
    };
  } finally { h.close(); }
}

export function assertAtomicImport(replay) {
  const { before, after, visibleAfter, writes, messages, retry, retryNotice, retryWrites } = replay;
  assert.deepEqual(before, { enabled: true, aiProviderId: 'a' });
  assert.deepEqual(after, before, 'a failed import must preserve both persistent fields');
  assert.deepEqual(visibleAfter, before, 'the failed import must preserve visible settings');
  assert.deepEqual(messages.map(({operation}) => operation.kind), ['importSettings', 'importSettings']);
  const patch = { enabled: false, aiProviderId: 'b' };
  assert.deepEqual(writes, [{ stage: 'provider', patch, ok: false }]);
  assert.deepEqual(retry, patch);
  assert.equal(retryNotice, 'settingsTransferImportDone');
  assert.deepEqual(retryWrites, [{ stage: 'provider', patch, ok: true }]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const replay = await replayImportFailure();
  console.log(JSON.stringify(replay));
  assertAtomicImport(replay);
}
