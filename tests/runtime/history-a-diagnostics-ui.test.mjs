import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { waitForCondition } from './helpers/test-wait.mjs';

const boundary = vi.hoisted(() => ({ mounted: [], unmount: [], query: vi.fn(), export: vi.fn(), download: vi.fn() }));
vi.mock('vue', async (load) => ({ ...(await load()), onMounted: (fn) => boundary.mounted.push(fn), onBeforeUnmount: (fn) => boundary.unmount.push(fn) }));
vi.mock('@/lib/runtime', () => ({ queryDiagnostics: boundary.query, exportDiagnostics: boundary.export,
  onDiagnosticsChanged: () => () => {}, getDiagnostic: vi.fn(), clearDiagnostics: vi.fn(), setDiagnosticsCapture: vi.fn() }));
vi.mock('../../ui/src/settings/usage/exportAll', async (load) => ({ ...(await load()), downloadJson: boundary.download, downloadBlob: vi.fn() }));
import { useDiagnostics } from '../../ui/src/settings/usage/useDiagnostics';

function snapshot(ids) {
  const scope = { filter: 'all', hasSearch: false, count: ids.length };
  const chunk = JSON.stringify({ schemaVersion: 2, exportMode: 'shareable', generation: 1, version: 1,
    exportedAt: '2026-01-01', scope, records: ids.map((id) => ({ id })) });
  return { ok: true, schemaVersion: 2, snapshotId: 'history-ui', generation: 1, version: 1, scope,
    offset: 0, totalChars: chunk.length, chunk, nextCursor: null };
}

test('D012 4ee78af1 b684ff6c export failure unlocks a retry while concurrent actions stay fenced', async () => {
  try {
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, setTimeout });
    for (const outcome of ['collect-failed', 'delivery-failed', 'download', 'handoff']) {
      for (const mock of [boundary.query, boundary.export, boundary.download]) mock.mockReset();
      let ids = [];
      boundary.query.mockImplementation(async () => ({ ok: true, generation: 1, version: 1, records: ids.map((id) => ({ id })),
        total: ids.length, enabled: true, nextCursor: null, counts: { all: ids.length, normal: ids.length, abnormal: 0, pending: 0 } }));
      const ui = useDiagnostics();
      for (const fn of boundary.mounted.splice(0)) fn();
      try {
        await waitForCondition(() => ui.list.value.total === 0, 'empty list did not load');
        await ui.exportScope();
        assert.equal(boundary.export.mock.calls.length, 0);
        assert.equal(ui.notice.value, null);
        ids = [2, 1];
        await ui.refreshNow();
        const receive = Promise.withResolvers(), deliver = Promise.withResolvers();
        boundary.export.mockReturnValueOnce(receive.promise);
        if (outcome !== 'collect-failed') boundary.download.mockReturnValueOnce(deliver.promise);
        const pending = ui.exportScope();
        await ui.exportScope();
        assert.equal(boundary.export.mock.calls.length, 1);
        assert.equal(ui.exporting.value, true);
        receive.resolve(outcome === 'collect-failed' ? { ok: false, errorCode: 'export_expired' } : snapshot(ids));
        if (outcome !== 'collect-failed') {
          await waitForCondition(() => boundary.download.mock.calls.length === 1, 'valid bundle did not reach delivery');
          assert.equal(ui.exporting.value, true);
          assert.equal(ui.notice.value, null);
          if (outcome === 'delivery-failed') deliver.reject(new Error('delivery failure'));
          else deliver.resolve(outcome === 'handoff' ? 'handed_off' : 'downloaded');
        }
        await pending;
        const expected = { 'collect-failed': 'diagnosticsExportExpired', 'delivery-failed': 'diagnosticsExportFailed',
          download: 'diagnosticsExportComplete', handoff: 'diagnosticsExportHandedOff' };
        assert.equal(ui.notice.value.key, expected[outcome]);
        assert.equal(ui.exporting.value, false);
        if (outcome === 'collect-failed') assert.equal(boundary.download.mock.calls.length, 0);
        boundary.export.mockResolvedValueOnce(snapshot(ids));
        boundary.download.mockResolvedValueOnce('downloaded');
        await ui.exportScope();
        assert.equal(boundary.export.mock.calls.length, 2);
        assert.equal(ui.notice.value.key, 'diagnosticsExportComplete');
        assert.equal(ui.exporting.value, false);
      } finally { for (const fn of boundary.unmount.splice(0)) fn(); }
    }
  } finally { vi.unstubAllGlobals(); }
});
