/**
 * [INPUT]: Repository Vue host/compiler, actual Vue runtime and explicit component dependency ports.
 * [OUTPUT]: Scoped mounts with real SFC execution, event delivery and measured DOM host nodes.
 * [POS]: History E UI fixture; does not implement product selection/status/positioning logic.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import * as Vue from "vue";
import { compileSfc, createHostRenderer, Host as BaseHost } from "./helpers/vueHost";
import { fileURLToPath } from "node:url";
const compiled = new Map();
export class Host extends BaseHost {
  constructor(tag) { super(tag); Vue.markRaw(this); this.nodeType = 1; this.ownerDocument = { addEventListener() {}, removeEventListener() {}, activeElement: null }; }
  get tagName() { return this.tag.toUpperCase(); }
  get parentElement() { return this.parent; }
  get isConnected() { return this.parent !== null || this.tag === "root"; }
  focus() { this.ownerDocument.activeElement = this; }
  getAttribute(name) { return this.props[name] ?? null; }
  hasAttribute(name) { return name in this.props; }
  contains(node) { return descendants(this).includes(node); }
  scrollIntoView() {}
  querySelector(selector) {
    const match = selector.match(/^\[([^=\]]+)(?:=['"]([^'"]*)['"])?\]$/);
    return match ? descendants(this).find(n => match[1] in n.props && (match[2] === undefined || String(n.props[match[1]]) === match[2])) : null;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.offsetWidth ?? 100, height: this.offsetHeight ?? 40 }; }
}
export const descendants = root => [root, ...root.children.flatMap(descendants)];
export const textOf = root => root.text + root.children.map(textOf).join("");
export const settle = async () => { for (let i = 0; i < 8; i++) await Vue.nextTick(); };
export const pass = Vue.defineComponent({ inheritAttrs: false, setup(_props, { slots, attrs }) {
  return () => Vue.h("div", attrs, [slots.default?.({ control: {} }), slots.control?.({ describedBy: undefined }), slots.footer?.()]);
} });
export const button = Vue.defineComponent({ inheritAttrs: false, setup(_props, { slots, attrs }) { return () => Vue.h("button", attrs, slots.default?.()); } });
export const input = Vue.defineComponent({ props: ["modelValue"], emits: ["update:modelValue"], inheritAttrs: false,
  setup(props, { emit, attrs }) { return () => Vue.h("input", { ...attrs, value: props.modelValue,
    onInput: event => emit("update:modelValue", event.target.value) }); } });
export const confirmation = Vue.defineComponent({ props: ["open", "description", "title", "confirmLabel", "error"], emits: ["confirm", "update:open"],
  setup(props, { emit }) { return () => Vue.h("confirmation", { ...props, onConfirm: () => emit("confirm") }); } });
export const select = Vue.defineComponent({ props: ["modelValue", "options"], emits: ["update:modelValue"],
  setup(props, { emit }) { return () => Vue.h("select", { value: props.modelValue, onChange: event => emit("update:modelValue", event.target.value) },
    props.options.map(o => Vue.h("option", { value: o.value }, o.label))); } });
export function compileComponent(url, modules) {
  const filename = fileURLToPath(url);
  if (!compiled.has(filename)) compiled.set(filename, compileSfc(filename));
  const output = { exports: {} };
  const load = id => {
    const value = id === "vue" ? Vue : modules[id];
    if (value === undefined) throw new Error(`History E missing SFC dependency: ${id}`);
    return value && typeof value === "object" && "default" in value ? { __esModule: true, ...value } : value;
  };
  new Function("require", "module", "exports", compiled.get(filename))(load, output, output.exports);
  return output.exports.default;
}
export function mount(Component, props = {}, { Node = Host } = {}) {
  const renderer = createHostRenderer(Node), root = new Node("root");
  const app = renderer.createApp({ render: () => Vue.h(Component, props) });
  app.mount(root);
  return { root, all: () => descendants(root), text: () => textOf(root), dispose: () => app.unmount() };
}
export async function deliver(node, name, event = {}) {
  const handlers = node.props[name];
  if (!handlers) throw new Error(`History E missing event ${name} on ${node.tag}`);
  for (const fn of [handlers].flat()) await fn({ target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, ...event });
  await settle();
}
export { Vue };
