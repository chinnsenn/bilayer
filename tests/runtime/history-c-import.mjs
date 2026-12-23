// [INPUT]: SettingsTransferCard, settings store, worker message router and provider mutations.
// [OUTPUT]: Controlled storage failure callbacks and rendered import outcomes for D104.
// [POS]: Shared by the green regression matrix and the independent atomicity witness.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { createDom } from './helpers/domFixture.mjs';
import { flush, plain, provider } from './history-c-harness.mjs';

const graph = await prepareModuleGraph({ modules: {
  card: new URL('../../ui/src/settings/groups/SettingsTransferCard.vue', import.meta.url),
  settings: new URL('../../ui/src/composables/useSettingsStore.ts', import.meta.url),
  provider: new URL('../../extension/src/background/provider_mutations.ts', import.meta.url),
  router: new URL('../../extension/src/background/message_router.ts', import.meta.url),
  defaults: new URL('../../extension/src/settingsDefaults.ts', import.meta.url),
  host: new URL('./helpers/vueHost.ts', import.meta.url),
}, stubs: [
  { specifier:'../context', code:'export const useSettingsContext = () => ({store: currentStore()});' },
  { specifier:'i18next-vue', code:'export const useTranslation = () => ({t: (key) => key});' },
  { specifier:/\/Bl(?:Button|Card)\.vue$/, code:"import { h } from 'vue'; export default { inheritAttrs:false, setup:(_, {attrs,slots}) => () => h('div', attrs, slots.default?.()) };" },
  { specifier:'@/components/soft/BlNotice.vue', code:"import { h } from 'vue'; export default { inheritAttrs:false, setup:(_, {attrs}) => () => h('notice', attrs) };" },
  { specifier:'@/components/soft/BlConfirmDialog.vue', code:`import { h } from 'vue'; export default {
    props:['open','busy','error'], emits:['confirm','update:open'], setup:(p,{emit}) => () => p.open ? h('dialog', { busy:p.busy, error:p.error,
      onConfirm:() => emit('confirm'), onCancel:() => emit('update:open',false) }) : null,
  };` },
] });

export const importFile = (settings) => JSON.stringify({ format:'bilayer-settings', schemaVersion:1, settings });

export async function importFixture(failure = null) {
  let store, route, disk;
  const writes = [], messages = [];
  const read = (keys) => structuredClone(Array.isArray(keys) ? Object.fromEntries(keys.filter((key) => key in disk).map((key) => [key,disk[key]])) : disk);
  const apply = (stage, patch) => {
    const ok = typeof failure === 'function' ? !failure(patch) : failure !== stage;
    writes.push({ stage, patch:plain(patch), ok });
    if (ok) Object.assign(disk, structuredClone(patch));
    return ok;
  };
  const sender = { id:'fixture', url:'chrome-extension://fixture/settings.html' };
  const runtime = { runtime:{}, storage:{ local:{
    get(keys, reply) { reply(read(keys)); },
    set(patch, reply) {
      if (!apply('provider',patch)) runtime.runtime.lastError = { message:'storage_unavailable' };
      try { reply(); } finally { delete runtime.runtime.lastError; }
    },
  } } };
  const browser = { runtime:{ sendMessage(message) {
    messages.push(plain(message));
    return new Promise((resolve) => assert.equal(route(message,sender,resolve),true));
  } }, storage:{ local:{
    async get(keys) { return read(keys); },
    async set(patch) { if (!apply('settings',patch)) throw Error('storage_unavailable'); },
  }, onChanged:{ addListener(){}, removeListener(){} } } };
  const { modules } = graph.run({ browser, document:createDom().document, HTMLElement:class {}, currentStore:() => store });
  disk = { ...modules.defaults.createDefaultSettings('en-US'), enabled:true, aiProviderId:'a', providers:[{...provider(), id:'a'}, {...provider(), id:'b'}] };
  const providerMutations = modules.provider.createProviderMutations({ runtime, isAllowedSender:(current) => current === sender });
  route = modules.router.createMessageRouter({ providerMutations });
  store = modules.settings.createSettingsStore();
  store.start(); store.setSavedToastPaused(true); await flush();
  assert.equal(store.readState.value,'ready');

  const { Host, createHostRenderer } = modules.host;
  const root = new Host('root');
  const app = createHostRenderer(Host).createApp(modules.card.default);
  app.mount(root);
  const find = (predicate, node = root) => predicate(node) ? node : node.children.map((child) => find(predicate,child)).find(Boolean);
  const fileInput = () => find(({tag,props}) => tag === 'input' && props.type === 'file');
  const dialog = () => find(({tag}) => tag === 'dialog');
  return {
    store, writes, messages, dialog, read, releaseFailure() { failure = null; },
    async stage(text) {
      const input = fileInput(); assert.ok(input);
      await input.props.onChange({ target:{ value:'fixture.json', files:[{ text:async () => { if (text instanceof Error) throw text; return text; } }] } });
      await flush();
    },
    async confirm() {
      const prompt = dialog(); assert.ok(prompt);
      prompt.props.onConfirm(); await flush();
    },
    async cancel() { dialog().props.onCancel(); await flush(); },
    notice: () => find(({tag}) => tag === 'notice')?.props.message,
    close() { app.unmount(); store.stop(); },
  };
}
