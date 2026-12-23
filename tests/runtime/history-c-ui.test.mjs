// [INPUT]: ServiceModelField.vue, the shared service editor and the repository Vue host.
// [OUTPUT]: D106 and D107 permission and stale-result behavior from the rendered Fetch button.
// [POS]: The field and editor run together with deterministic permission and runtime replies.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { test } from 'vitest';
import * as Vue from 'vue';
import { fileURLToPath } from 'node:url';
import { compileSfc, createHostRenderer, Host } from './helpers/vueHost';
import { prepareModuleGraph } from './helpers/esm-test-loader.mjs';
import { deferred, plain, provider, waitFor } from './history-c-harness.mjs';

const folder = new URL('../../ui/src/settings/services/', import.meta.url);
const graph = await prepareModuleGraph({ modules: {
  dialog: new URL('serviceDialog.ts', folder), diagnostics: new URL('diagnostics.ts', folder),
  presets: new URL('presets.ts', folder), providerOps: new URL('providerOps.ts', folder),
}, stubs: [{specifier:'vue', code:'export const {ref,shallowRef,computed}=globalThis.historyVue;'}] });
const compiled = compileSfc(fileURLToPath(new URL('ServiceModelField.vue', folder)));
const passive = { __esModule:true, default: Vue.defineComponent({ render: () => Vue.h('span') }) };
const button = { __esModule:true, default: Vue.defineComponent({ inheritAttrs:false, setup: (_, {attrs,slots}) => () => Vue.h('button',attrs,slots.default?.()) }) };
const field = { __esModule:true, default: Vue.defineComponent({ props:['id'], setup:(props,{slots}) => () => Vue.h('div',slots.default?.({control:{id:props.id}})) }) };

function mountField(kind) {
  const permission = [], requests = [], handlers = new Set();
  const api = {
    permissions:{request(scope) { const gate = deferred(); permission.push({...gate,scope:plain(scope)}); return gate.promise; }},
    runtime:{sendMessage(message, done) { const gate = deferred(); requests.push({...gate,message:plain(message)}); if (kind === 'chrome') { void gate.promise.then(done); return; } return gate.promise; }},
  };
  const {modules} = graph.run({historyVue:Vue,[kind]:api});
  const editor = modules.dialog.useServiceDialog(() => 'other');
  editor.open({...provider(),modelParameters:{temperature:0.2,top_p:null,max_tokens:null}});
  const componentPorts = {
    vue:Vue, 'i18next-vue':{useTranslation:() => ({t:(key) => key})},
    './diagnostics':modules.diagnostics, './presets':modules.presets, './providerOps':modules.providerOps,
    '@/components/soft/BlButton.vue':button, '@/components/soft/BlField.vue':field,
    '@/components/soft/BlInput.vue':passive, '@/components/soft/BlNotice.vue':passive, '../FailureLog.vue':passive,
  };
  const output = {exports:{}};
  new Function('require','module','exports',compiled)((id) => {
    assert.ok(Object.hasOwn(componentPorts,id),id);
    return componentPorts[id];
  },output,output.exports);
  const document = {addEventListener:(_name,fn) => handlers.add(fn),removeEventListener:(_name,fn) => handlers.delete(fn)};
  class FieldNode extends Host {
    ownerDocument = document;
    style = {};
    contains(node) { return this === node || this.children.some((child) => child.contains(node)); }
    querySelector() { return null; } // Focus scrolling is separately exercised by the diagnostic host.
  }
  const root = new FieldNode('root'), epoch = Vue.ref(0);
  const app = createHostRenderer(FieldNode).createApp({render: () => Vue.h(output.exports.default, {
    state:editor,touched:false,discoveryEpoch:epoch.value,validateForDiscover:() => true,
  })});
  app.mount(root);
  const all = (node = root) => node.children.flatMap((child) => [child,...all(child)]);
  const textOf = (node) => node.text + node.children.map(textOf).join('');
  const buttonClick = () => {
    const target = all().find((node) => node.tag === 'button' && textOf(node) === 'providerModelFetch');
    assert.ok(target, 'real model field must render its Fetch control');
    return target.props.onClick({target,currentTarget:target});
  };
  return {permission, requests, buttonClick, editor, all, epoch, handlers, close:() => app.unmount()};
}

test('D106 d798cb99 D107 d18e18ef c028191e Fetch keeps permission on the click stack and never reopens an invalidated model menu', async () => {
  for (const kind of ['browser','chrome']) for (const disposition of ['grant','deny','edit','unmount']) {
    const h = mountField(kind);
    let mounted = true;
    try {
      const first = h.buttonClick(), second = h.buttonClick();
      assert.equal(h.permission.length,1);
      assert.deepEqual(h.permission[0].scope.origins,['https://fixture.invalid/*']);
      assert.equal(h.requests.length,0);
      h.permission[0].resolve(disposition !== 'deny');
      if (disposition !== 'deny') {
        await waitFor(() => h.requests.length === 1);
        if (disposition === 'edit') {
          h.editor.update('credential','replacement'); h.epoch.value++; await Vue.nextTick();
        } else if (disposition === 'unmount') {
          h.close(); mounted = false; h.editor.close();
        }
        h.requests[0].resolve({ok:true,models:['fresh-model']});
      }
      await Promise.all([first,second]); await Vue.nextTick();
      assert.equal(h.requests.length,Number(disposition !== 'deny'));
      assert.equal(h.all().some(({props}) => Object.hasOwn(props,'data-model-popover')),disposition === 'grant');
    } finally { if (mounted) h.close(); assert.equal(h.handlers.size,0); }
  }
});
