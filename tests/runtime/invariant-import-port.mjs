// [INPUT]: 真实导入卡片、设置 store、worker 路由及受控 WebExtension 存储。
// [OUTPUT]: 重放单次提交失败、确认框重试及独立服务选择。
// [POS]: invariant B02 的持久状态与 Vue host 观测端口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const ext = (path) => new URL(`../../extension/src/${path}`, import.meta.url);
const ui = (path) => new URL(`../../ui/src/${path}`, import.meta.url);
const clone = (value) => structuredClone(value);
const stubs = [
  // The shared host's SFC compiler is not used here; Vite compiles the real card.
  { specifier: "node:fs", code: "export function readFileSync() { throw new Error('unused host compiler'); }" },
  { specifier: "vue/compiler-sfc", code: "export const parse = () => { throw new Error('unused host compiler'); }; export const compileScript = parse;" },
  { specifier: "typescript", code: "export default {};" },
  { specifier: "invariant:ui-host", code: `export { Host, createHostRenderer } from ${JSON.stringify(fileURLToPath(new URL("./helpers/vueHost.ts", import.meta.url)))}; export { nextTick } from 'vue';` },
  { specifier: "i18next-vue", code: "export const useTranslation = () => ({ t: (key) => key });" },
  { specifier: "../context", code: "export const useSettingsContext = () => globalThis.invariantSettingsContext;" },
  { specifier: "../usage/exportAll", code: "export class ExportError extends Error {} export function downloadBlob() { throw new Error('unexpected export'); } export const downloadJson = downloadBlob;" },
  { specifier: "@/components/soft/BlCard.vue", code: "import {h} from 'vue'; export default { setup(_, {slots}) { return () => h('div', slots.default?.()); } };" },
  { specifier: "@/components/soft/BlButton.vue", code: "import {h} from 'vue'; export default { setup(_, {slots}) { return () => h('button', slots.default?.()); } };" },
  { specifier: "@/components/soft/BlNotice.vue", code: "import {h} from 'vue'; export default { props:['state','message'], setup(props) { return () => h('output', {state:props.state}, props.message); } };" },
  // Presentation port only: the real card owns open/busy/error and handles confirm/retry.
  { specifier: "@/components/soft/BlConfirmDialog.vue", code: "import {h} from 'vue'; export default { props:['open','busy','error','confirmLabel'], emits:['confirm','update:open'], setup(props, {emit}) { return () => props.open ? h('dialog', {...props}, [h('button', {disabled:props.busy, onClick:()=>emit('confirm')}, props.confirmLabel)]) : null; } };" },
];

function nodes(root, tag) {
  return [...(root.tag === tag ? [root] : []), ...root.children.flatMap((child) => nodes(child, tag))];
}
function uiView(root, store) {
  const dialog = nodes(root, "dialog")[0];
  const output = nodes(root, "output")[0];
  return {
    settings: clone(store.settings.value), providers: clone(store.providers.value),
    readState: store.readState.value, writeState: store.writeState.value,
    dialog: dialog ? { open: dialog.props.open, busy: dialog.props.busy, error: dialog.props.error ?? null,
      confirmLabel: dialog.props.confirmLabel, disabled: nodes(dialog, "button")[0].props.disabled } : null,
    notice: output ? { state: output.props.state, message: output.text } : null,
  };
}

export async function replayImport(settings, { selection = false } = {}) {
  const rawInput = JSON.stringify({ format: "bilayer-settings", schemaVersion: 1, settings });
  const sender = { url: "chrome-extension://example/settings.html" };
  const values = { enabled: true, aiProviderId: "a", providers: [{ id: "a", credential: "synthetic-a" }, { id: "b", credential: "synthetic-b" }] };
  const before = clone(values), calls = [], replies = [];
  const reached = Promise.withResolvers(), released = Promise.withResolvers();
  let dispatch, failureHits = 0, directWrites = 0;
  const runtime = { runtime: {}, storage: { local: {
    get(_keys, done) { queueMicrotask(() => done(clone(values))); },
    set(patch, done) {
      const call = { target: "worker", patch: clone(patch), failed: calls.length === 0 };
      calls.push(call);
      if (call.failed) {
        reached.resolve();
        void released.promise.then(() => {
          failureHits++;
          runtime.runtime.lastError = { message: "controlled write failure" };
          try { done(); } finally { delete runtime.runtime.lastError; }
        });
      } else {
        Object.assign(values, clone(patch));
        queueMicrotask(done);
      }
    },
  } } };
  const browser = { runtime: { sendMessage(message) {
    assert.equal(message.type, "BILAYER_MUTATE_PROVIDER");
    return new Promise((resolve) => {
      assert.equal(dispatch(message, sender, (result) => { replies.push(clone(result)); resolve(result); }), true);
    });
  } }, storage: { local: {
    get: async () => clone(values),
    set: async () => { directWrites++; throw new Error("unexpected frontend write"); },
  } } };
  const styleNodes = [];
  const { modules, context } = await loadModuleGraph({ modules: {
    worker: ext("background/provider_mutations.ts"), router: ext("background/message_router.ts"),
    transfer: ext("settingsTransfer.ts"), store: ui("composables/useSettingsStore.ts"),
    card: ui("settings/groups/SettingsTransferCard.vue"), host: "invariant:ui-host",
  }, stubs, globals: { browser, HTMLElement: class {}, document: {
    hidden: false, activeElement: null,
    // SFC stylesheet insertion is recorded; the host does not measure CSS.
    head: { appendChild: (node) => { styleNodes.push(node); return node; } },
    createElement: () => ({ relList: { supports: () => true } }),
  } } });
  const mutations = modules.worker.createProviderMutations({ runtime, isAllowedSender: (current) => current === sender });
  dispatch = modules.router.createMessageRouter({ providerMutations: mutations });
  const store = modules.store.createSettingsStore();
  await store.reload();
  assert.equal(store.readState.value, "ready");
  const beforeUi = { settings: clone(store.settings.value), providers: clone(store.providers.value) };
  context.invariantSettingsContext = { store };
  const { Host, createHostRenderer, nextTick } = modules.host;
  const root = new Host("root");
  const app = createHostRenderer(Host).createApp(modules.card.default);
  const card = app.mount(root);
  try {
    const parsed = modules.transfer.parseAndValidateSettingsImport(rawInput);
    assert.equal(parsed.ok, true);
    const expectedUpdate = clone(settings);
    const missing = Boolean(settings.aiProviderId && !before.providers.some(({ id }) => id === settings.aiProviderId));
    if (missing || settings.aiProviderId === "") delete expectedUpdate.aiProviderId;
    if (!selection) {
      await card.importText(rawInput);
      await nextTick();
      assert.equal(uiView(root, store).dialog?.open, true);
      assert.equal(calls.length, 0, "parsing and confirmation must not write");
    }
    // Missing-only/empty-only imports are successful no-ops, not a reached write failure.
    if (!selection && Object.keys(expectedUpdate).length === 0) {
      await card.confirmImport();
      await nextTick();
      const actual = uiView(root, store);
      assert.equal(actual.dialog, null);
      assert.equal(actual.notice?.message, missing ? "settingsTransferImportDoneSkippedProvider" : "settingsTransferImportDone");
      assert.deepEqual(values, before);
      assert.equal(calls.length, 0);
      return { rawInput, before, after: clone(values), calls, failureHits, actual, noOp: true, violated: false };
    }
    const pending = selection ? store.selectProvider(settings.aiProviderId) : card.confirmImport();
    await Promise.race([reached.promise, pending.then(() => assert.fail("submission settled without reaching the injected storage write"))]);
    await nextTick();
    const pendingUi = uiView(root, store);
    if (!selection) {
      assert.equal(pendingUi.dialog?.busy, true);
      assert.equal(pendingUi.dialog?.disabled, true);
      assert.deepEqual(pendingUi.settings, beforeUi.settings, "import must not optimistically publish uncommitted values");
    }
    assert.deepEqual(values, before);
    assert.equal(calls.length, 1);
    if (!selection) assert.deepEqual(calls[0].patch, expectedUpdate, "service selection and settings share one write");
    released.resolve();
    const result = await pending;
    await nextTick();
    const after = clone(values), actual = uiView(root, store);
    const saved = selection ? result : replies[0]?.ok;
    assert.equal(saved, false);
    assert.equal(replies[0]?.errorCode, "storage_unavailable");
    assert.equal(failureHits, 1, "the callback lastError fault must be consumed by production");
    assert.equal(directWrites, 0);
    assert.deepEqual(after, before);
    assert.deepEqual(actual.settings, beforeUi.settings);
    assert.deepEqual(actual.providers, beforeUi.providers);
    if (selection) assert.equal(actual.writeState, "unsaved");
    else {
      assert.deepEqual(actual.dialog, { open: true, busy: false, error: "settingsTransferSaveFailed", confirmLabel: "settingsRetry", disabled: false });
      assert.deepEqual(actual.notice, { state: "error", message: "settingsTransferSaveFailed" });
    }
    const retried = selection ? await store.retryPending() : await card.confirmImport();
    await nextTick();
    const control = { after: clone(values), actual: uiView(root, store), saved: replies.at(-1)?.ok };
    assert.equal(control.saved, true);
    if (selection) assert.equal(retried, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].patch, calls[0].patch, "retry must retain the original failed intent");
    assert.equal(failureHits, 1);
    assert.equal(directWrites, 0);
    if (selection) {
      // Selection normalizes legacy provider metadata, but must preserve identity and credentials.
      const credentials = (providers) => providers.map(({ id, credential }) => ({ id, credential }));
      assert.deepEqual(credentials(values.providers), credentials(before.providers));
    } else assert.deepEqual(values.providers, before.providers, "import must preserve the complete provider configuration");
    assert.equal(values.aiProviderId, expectedUpdate.aiProviderId ?? before.aiProviderId);
    assert.equal(values.enabled, selection ? before.enabled : settings.enabled ?? before.enabled);
    assert.equal(control.actual.settings.aiProviderId, values.aiProviderId);
    assert.equal(control.actual.settings.enabled, values.enabled);
    if (selection) assert.equal(control.actual.writeState, "saved");
    else {
      assert.equal(control.actual.dialog, null);
      assert.deepEqual(control.actual.notice, { state: "success", message: missing ? "settingsTransferImportDoneSkippedProvider" : "settingsTransferImportDone" });
    }
    return { rawInput, calls, failureHits, directWrites, saved, before, after, pendingUi, actual, control,
      violated: saved !== false || JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(actual.settings) !== JSON.stringify(beforeUi.settings) };
  } finally {
    app.unmount();
    store.stop();
  }
}
