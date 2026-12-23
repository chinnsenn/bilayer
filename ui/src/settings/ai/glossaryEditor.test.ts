// [INPUT]: Full glossary components with deterministic stored work/entry responses and a focus-capable host renderer.
// [OUTPUT]: Consumer-visible keyboard, ARIA, spoiler, compact suggestion review/recovery, undo, binding and local subtitle-prefill coverage.
// [POS]: Focused settings glossary tests; no browser, network, timers or storage are shared between cases.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as Vue from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { compileSfc, createHostRenderer } from '../../../../tests/runtime/helpers/vueHost';
import * as glossary from '../../../../extension/src/glossary';
import * as editor from './glossaryEditor';
import * as glossarySources from './glossarySources';
import type { GlossaryEntry, GlossaryMessage, GlossaryResponse, GlossaryView, GlossaryWorkSummary } from '../../../../extension/src/glossary';

let focused: Host | null = null;
class Host {
  props: Record<string, any> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = '';
  constructor(public tag: string) { Vue.markRaw(this); }
  get isConnected(): boolean { return this.tag === 'root' || Boolean(this.parent?.isConnected); }
  get dataset() { return { glossaryEntry: this.props['data-glossary-entry'] }; }
  get ownerDocument() { return { activeElement: focused }; }
  focus = vi.fn((_options?: FocusOptions) => { focused = this; });
  scrollIntoView = vi.fn((_options?: ScrollIntoViewOptions) => {});
  getAttribute(name: string): string | null { return name in this.props ? String(this.props[name]) : null; }
  contains(node: Host | null): boolean { return node === this || this.children.some((child) => child.contains(node)); }
  matches(selector: string): boolean {
    const attribute = /^\[([^=\]]+)(?:=['"]([^'"]+)['"])?\]$/.exec(selector);
    return attribute ? attribute[2] === undefined ? attribute[1]! in this.props : String(this.props[attribute[1]!]) === attribute[2] : this.tag === selector;
  }
  closest(selector: string): Host | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  querySelectorAll(selector: string): Host[] { return all(this).filter((node) => node.matches(selector)); }
  querySelector(selector: string): Host | null { return this.querySelectorAll(selector)[0] ?? null; }
}
const renderer = createHostRenderer(Host);
const all = (root: Host): Host[] => root.children.flatMap((child) => [child, ...all(child)]);
const text = (root: Host): string => root.text + root.children.map(text).join('');
const stubButton = Vue.defineComponent({
  props: ['disabled', 'busy'], emits: ['click'],
  setup(props, { attrs, slots, emit }) { return () => Vue.h('button', { ...attrs, disabled: props.disabled || props.busy, onClick: (event: unknown) => { if (!props.disabled && !props.busy) emit('click', event); } }, slots.default?.()); },
});
const stubInput = Vue.defineComponent({
  props: ['modelValue', 'disabled'], emits: ['update:modelValue'],
  setup(props, { attrs, emit }) { return () => Vue.h('input', { ...attrs, value: props.modelValue, disabled: props.disabled, onInput: (event: { target: { value: string } }) => emit('update:modelValue', event.target.value) }); },
});
const stubSelect = Vue.defineComponent({
  props: ['modelValue', 'options', 'disabled'], emits: ['update:modelValue'],
  setup(props, { attrs, emit }) { return () => Vue.h('select', { ...attrs, value: props.modelValue, disabled: props.disabled, onChange: (value: string) => emit('update:modelValue', value) }, (props.options ?? []).map((option: { value: string; label: string }) => Vue.h('option', { value: option.value }, option.label))); },
});
const stubDisclosure = Vue.defineComponent({
  props: ['open', 'label'], emits: ['update:open'],
  setup(props, { attrs, slots, emit }) { return () => Vue.h('section', attrs, [Vue.h('button', { 'aria-expanded': Boolean(props.open), onClick: () => emit('update:open', !props.open) }, props.label), props.open ? slots.default?.() : null]); },
});
const stubNotice = Vue.defineComponent({ props: ['message'], setup(props, { slots }) { return () => Vue.h('aside', [Vue.h('p', { role: 'status' }, props.message), slots.action?.()]); } });
const stubTag = Vue.defineComponent({ setup(_props, { attrs, slots }) { return () => Vue.h('span', attrs, slots.default?.()); } });
const stubTooltip = Vue.defineComponent({ props: ['text'], setup(props, { slots }) { return () => Vue.h('span', { title: props.text }, slots.trigger?.()); } });
const stubSkeleton = Vue.defineComponent({ props: ['label'], setup(props) { return () => Vue.h('div', { role: 'status' }, props.label); } });
const stubConfirm = Vue.defineComponent({ props: ['open', 'description'], emits: ['confirm', 'update:open'], setup(props, { emit }) { return () => props.open ? Vue.h('div', { role: 'alertdialog' }, [props.description, Vue.h('button', { onClick: () => emit('confirm') }, 'confirm')]) : null; } });
const translate = (key: string, options: Record<string, unknown> = {}) => `${key}${Object.values(options).map((value) => ` ${value}`).join('')}`;
let context: Record<string, any>;
let granted: Vue.Ref<boolean>;
let locale = 'en';
let request: Mock<(message: Omit<GlossaryMessage, 'type'>) => Promise<GlossaryResponse>>;
const components = new Map<string, Vue.Component>();
function component(name: string): Vue.Component {
  if (components.has(name)) return components.get(name)!;
  const filename = new URL(name, import.meta.url).pathname;
  const modules: Record<string, unknown> = {
    vue: Vue, 'i18next-vue': { useTranslation: () => ({ t: translate, i18next: { language: locale } }) },
    '../context': { useSettingsContext: () => context },
    '../../../../extension/src/glossary': glossary,
    './glossaryEditor': { ...editor, requestGlossary: (message: Omit<GlossaryMessage, 'type'>) => request(message) },
    './glossarySources': glossarySources,
    '@lucide/vue': { ChevronDown: () => null, MoreHorizontal: () => null, Search: () => null },
    './useGlossaryPermission': { useGlossaryPermission: () => ({ granted, unavailableSources: Vue.computed(() => granted.value ? [] : [...glossary.GLOSSARY_SOURCES]), partiallyGranted: Vue.ref(false), requesting: Vue.ref(false), denied: Vue.ref(false), authorize: async () => { granted.value = true; return true; } }) },
  };
  const stubs: Record<string, Vue.Component> = { BlButton: stubButton, BlInput: stubInput, BlSelect: stubSelect, BlDisclosure: stubDisclosure, BlNotice: stubNotice, BlTag: stubTag, BlTooltip: stubTooltip, BlSkeleton: stubSkeleton, BlConfirmDialog: stubConfirm };
  const load = (id: string): unknown => {
    if (id in modules) return modules[id];
    const soft = /\/(Bl\w+)\.vue$/.exec(id)?.[1];
    if (soft && stubs[soft]) return { __esModule: true, default: stubs[soft] };
    if (id.endsWith('BlField.vue')) {
      const output = { exports: {} as { default: Vue.Component } };
      new Function('require', 'module', 'exports', compileSfc(new URL('../../components/soft/BlField.vue', import.meta.url).pathname))((dep: string) => dep === 'vue' ? Vue : undefined, output, output.exports);
      return { __esModule: true, default: output.exports.default };
    }
    if (id.endsWith('.vue')) return { __esModule: true, default: component(id) };
    throw new Error(`Unexpected glossary dependency ${id}`);
  };
  const output = { exports: {} as { default: Vue.Component } };
  new Function('require', 'module', 'exports', compileSfc(filename))(load, output, output.exports);
  components.set(name, output.exports.default);
  return output.exports.default;
}
const disposals: (() => void)[] = [];
function mount(name = './AiGlossaryPage.vue', props: Record<string, unknown> = {}) {
  const root = new Host('root');
  const app = renderer.createApp(component(name), props);
  app.mount(root);
  disposals.push(() => app.unmount());
  return root;
}
async function flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); await Vue.nextTick(); } }
function named(root: Host, label: string) { const match = all(root).find((node) => node.tag === 'button' && text(node) === label); if (!match) throw new Error(`Missing button ${label}`); return match; }
function click(node: Host) { node.focus(); node.props.onClick({ currentTarget: node, detail: 0 }); }
/** 作品操作收在 ⋯ 菜单、类型/来源/排序收在“筛选”里：先展开再找里面的控件。 */
async function openByProp(root: Host, prop: string) { const node = all(root).find((node) => node.tag === 'button' && prop in node.props); if (!node) throw new Error(`Missing ${prop}`); if (node.props['aria-expanded'] !== true) { click(node); await flush(); } }
async function changeWork(root: Host) { await openByProp(root, 'data-glossary-work-menu'); click(named(root, 'glossaryChangeWork')); await flush(); }
function input(root: Host, id: string) { const node = all(root).find((node) => node.tag === 'input' && String(node.props.id).endsWith(id)); if (!node) throw new Error(`Missing input ${id}`); return node; }
function fill(node: Host, value: string) { node.props.onInput({ target: { value } }); }
function sampleEntry(id: string, source: string, target: string, extra: Partial<GlossaryEntry> = {}): GlossaryEntry { return { entityId: id, kind: 'character', names: { ja: { label: source, source: 'wikidata' }, ar: { label: target, source: 'wikidata' } }, ...extra }; }
let stored: GlossaryView;
let summaries: GlossaryWorkSummary[];
beforeEach(() => {
  focused = null;
  locale = 'en';
  vi.stubGlobal('HTMLElement', Host); vi.stubGlobal('Element', Host); vi.stubGlobal('HTMLInputElement', Host);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('addEventListener', vi.fn()); vi.stubGlobal('removeEventListener', vi.fn());
  vi.stubGlobal('window', { parent: { postMessage: vi.fn() } });
  granted = Vue.ref(true);
  stored = { workId: 'wikidata:Q123', title: 'Example work', qid: 'Q123', languages: ['ja', 'ar'], entries: [sampleEntry('Q1', 'アキラ', 'أكيرا', { seenAt: 1 }), sampleEntry('Q2', 'Secret name', 'Secret target'), sampleEntry('user:1', 'My term', 'مصطلح', { custom: true, names: { ja: { label: 'My term', source: 'user' }, ar: { label: 'مصطلح', source: 'user' } } })] };
  summaries = [{ workId: stored.workId, title: stored.title, qid: 'Q123', entryCount: 3, languages: ['ja', 'ar'], mediaIds: ['youtube:video'] }];
  context = { store: { settings: Vue.ref({ myLanguage: 'ar', aiTargetLanguage: 'inherit', aiGlossaryEnabled: true }) }, glossaryWorkId: Vue.ref<string | null>(stored.workId), selectGroup: vi.fn(), closeGlossary: vi.fn(), drawerGlossary: Vue.shallowRef(null) };
  context.consumeDrawerGlossary = () => { const value = context.drawerGlossary.value; context.drawerGlossary.value = null; return value; };
  request = vi.fn(async (message: Omit<GlossaryMessage, 'type'>) => {
    if (message.action === 'list') return { ok: true, works: summaries };
    if (message.action === 'search') return { ok: true, candidates: [{ qid: 'Q456', title: 'Same title', year: '2023', description: 'Japanese television animation' }] };
    if (message.action === 'read' || message.action === 'readWork') return { ok: true, view: { ...stored, entries: stored.entries.map((entry) => ({ ...entry, names: Object.fromEntries(Object.entries(entry.names).filter(([language]) => language === message.sourceLanguage || language === message.targetLanguage)) })) } };
    if (message.action === 'delete') stored = { ...stored, entries: stored.entries.map((entry) => entry.entityId === message.entityId ? { ...entry, deleted: true } : entry) };
    if (message.action === 'undo' || message.action === 'restore') stored = { ...stored, entries: stored.entries.map((entry) => entry.entityId === message.entityId ? { ...entry, deleted: false } : entry) };
    if (message.action === 'upsert') stored = { ...stored, entries: stored.entries.map((entry) => entry.entityId === message.entityId ? { ...entry, names: { ...entry.names, ar: { label: message.target ?? entry.names.ar?.label, source: 'user' } } } : entry) };
    return { ok: true, view: stored };
  });
});
afterEach(() => { disposals.splice(0).forEach((dispose) => dispose()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('full glossary keyboard and accessibility', () => {
  it('keeps unseen names out of the rendered tree until explicit disclosure; custom terms stay visible', async () => {
    const root = mount(); await flush();
    expect(text(root)).toContain('My term'); expect(text(root)).not.toContain('Secret name'); expect(text(root)).not.toContain('Secret target');
    const reveal = named(root, 'glossaryUnseenCount 1'); expect(reveal.props['aria-expanded']).toBe(false);
    click(reveal); await flush(); expect(text(root)).toContain('Secret name');
    context.glossaryWorkId.value = null; await flush(); context.glossaryWorkId.value = stored.workId; await flush();
    expect(text(root)).not.toContain('Secret name');
  });
  it('reviews local suggestions separately, accepts a translation, and dismisses without updating an entry', async () => {
    const acceptId = '11111111-1111-4111-8111-111111111111';
    const dismissId = '22222222-2222-4222-8222-222222222222';
    stored.inferenceCandidates = [
      { candidateId: acceptId, source: '未確認名', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'character', confidence: 'candidate', evidence: 'speaker', occurrences: 2 },
      { candidateId: dismissId, source: '確認済み名', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'person', confidence: 'verified', evidence: 'mentions', occurrences: 5 },
    ];
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (message) => {
      if (message.action !== 'acceptInference' && message.action !== 'rejectInference') return original(message);
      const candidate = stored.inferenceCandidates?.find((item) => item.candidateId === message.candidateId);
      if (!candidate) return { ok: false, errorCode: 'storage' };
      stored = {
        ...stored,
        inferenceCandidates: stored.inferenceCandidates?.filter((item) => item.candidateId !== candidate.candidateId),
        entries: message.action === 'acceptInference'
          ? [...stored.entries, sampleEntry('user:2', candidate.source, message.target ?? '', { custom: true })]
          : stored.entries,
      };
      return { ok: true, view: stored, inferenceUndoToken: `undo:${candidate.candidateId}` };
    });
    const root = mount(); await flush();
    expect(text(root)).not.toContain('未確認名');
    click(named(root, 'glossaryInferenceCount 2')); await flush();
    expect(text(root)).toContain('glossaryInferenceUnverified');
    expect(text(root)).toContain('glossaryInferenceSpeaker');
    expect(text(root)).toContain('glossaryInferenceVerified');
    expect(text(root)).toContain('glossaryInferenceMentions');
    expect(all(root).some((node) => node.tag === 'input' && node.props.lang === 'ar')).toBe(false);
    click(named(root, 'glossaryInferenceAddTarget')); await flush();
    const target = all(root).find((node) => node.tag === 'input' && node.props.lang === 'ar')!;
    expect(focused).toBe(target);
    fill(target, ' اسم '); await flush();
    const accept = all(root).find((node) => node.props['aria-label'] === 'glossaryInferenceAcceptName 未確認名')!;
    click(accept); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'acceptInference', workId: stored.workId, candidateId: acceptId, sourceLanguage: 'ja', targetLanguage: 'ar', target: 'اسم' }));
    expect(all(root).some((node) => node.props.role === 'status' && text(node) === 'glossaryInferenceAccepted')).toBe(true);
    expect(focused?.props['aria-label']).toBe('glossaryInferenceAcceptName 確認済み名');
    expect(focused?.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    click(all(root).find((node) => node.props['aria-label'] === 'glossaryInferenceDismissName 確認済み名')!); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'rejectInference', candidateId: dismissId }));
    expect(text(root)).not.toContain('確認済み名');
    expect(all(root).some((node) => node.props.role === 'status' && text(node) === 'glossaryInferenceDismissed')).toBe(true);
    const review = all(root).find((node) => 'data-glossary-inference-review' in node.props)!;
    expect(named(review, 'glossaryInferenceCount 0').props['aria-expanded']).toBe(true);
    expect(focused).toBe(named(review, 'glossaryUndoAction'));
    expect(focused?.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  });

  it('reveals and cancels the optional suggestion translation, and submits Enter without leaking drawer keystrokes', async () => {
    const accept = vi.fn(); const editing = vi.fn();
    const candidate = { candidateId: '11111111-1111-4111-8111-111111111111', source: 'Term', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'term', confidence: 'verified', evidence: 'mentions', occurrences: 3 };
    const root = mount('./GlossaryInferenceRow.vue', { candidate, targetLanguage: 'ar', busy: false, onAccept: accept, onEditing: editing });
    expect(all(root).some((node) => node.tag === 'input')).toBe(false);
    expect(text(root)).toContain('glossaryInferenceVerified');
    expect(text(root)).toContain('glossaryInferenceOccurrences 3');
    let toggle = named(root, 'glossaryInferenceAddTarget');
    expect(toggle.props['aria-expanded']).toBe(false);
    click(toggle); await flush();
    let target = input(root, `glossary-inference-${candidate.candidateId}-target`);
    expect(focused).toBe(target);
    expect(named(root, 'glossaryCancelAction').props['aria-controls']).toBe(target.props.id);
    target.props.onFocus(); target.props.onBlur();
    expect(editing.mock.calls).toEqual([[true], [false]]);
    fill(target, 'Discard this'); await flush();
    click(named(root, 'glossaryCancelAction')); await flush();
    expect(all(root).some((node) => node.tag === 'input')).toBe(false);
    toggle = named(root, 'glossaryInferenceAddTarget');
    expect(focused).toBe(toggle);
    click(toggle); await flush();
    target = input(root, `glossary-inference-${candidate.candidateId}-target`);
    expect(target.props.value).toBe('');
    fill(target, ' اسم '); await flush();
    const enter = { key: 'Enter', isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    target.props.onKeydown(enter); await flush();
    expect(enter.preventDefault).toHaveBeenCalledOnce(); expect(enter.stopPropagation).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledExactlyOnceWith('اسم');
    expect(named(root, 'glossaryInferenceAccept').props['data-glossary-inference-action']).toBe(candidate.candidateId);
    const composing = { key: 'Enter', isComposing: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    target.props.onKeydown(composing);
    expect(accept).toHaveBeenCalledTimes(1); expect(composing.preventDefault).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps suggestion translation mounted after a local failure and retries the same decision (view=%s)', async (withView) => {
    const candidateId = '11111111-1111-4111-8111-111111111111';
    stored.inferenceCandidates = [{ candidateId, source: 'Retry term', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'term', confidence: 'candidate', evidence: 'mentions', occurrences: 2 }];
    const original = request.getMockImplementation()!;
    let failed = false;
    request.mockImplementation(async (message) => {
      if (message.action !== 'acceptInference') return original(message);
      if (!failed) {
        failed = true;
        return { ok: false, errorCode: 'storage', ...(withView ? { view: { ...stored, inferenceCandidates: stored.inferenceCandidates?.map((candidate) => ({ ...candidate })) } } : {}) };
      }
      stored = { ...stored, inferenceCandidates: [], entries: [...stored.entries, sampleEntry('user:retry', 'Retry term', message.target!, { custom: true })] };
      return { ok: true, view: stored, inferenceUndoToken: 'retry-undo' };
    });
    const root = mount(); await flush();
    click(named(root, 'glossaryInferenceCount 1')); await flush();
    click(named(root, 'glossaryInferenceAddTarget')); await flush();
    const target = input(root, `glossary-inference-${candidateId}-target`);
    fill(target, ' Keep this translation '); await flush();
    click(named(root, 'glossaryInferenceAccept')); await flush();
    expect(input(root, `glossary-inference-${candidateId}-target`)).toBe(target);
    expect(target.props.value).toBe(' Keep this translation ');
    const review = all(root).find((node) => 'data-glossary-inference-review' in node.props)!;
    expect(text(all(review).find((node) => node.props.role === 'alert')!)).toBe('glossaryInferenceReviewFailed');
    expect(all(root).some((node) => node.props.role === 'alert' && text(node) === 'glossaryStorageFailure')).toBe(false);
    const retry = named(review, 'settingsRetry');
    expect(focused).toBe(retry);
    expect(retry.focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(retry.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    click(retry); await flush();
    expect(request.mock.calls.filter(([message]) => message.action === 'acceptInference').map(([message]) => message.target)).toEqual(['Keep this translation', 'Keep this translation']);
    expect(text(root)).toContain('Keep this translation');
    expect(text(root)).not.toContain('glossaryInferenceReviewFailed');
    expect(focused?.props['data-glossary-inference-undo']).toBeDefined();
    expect(named(review, 'glossaryInferenceCount 0').props['aria-expanded']).toBe(true);
  });

  it.each(['acceptInference', 'rejectInference'] as const)('undoes %s and restores focus to the exact suggestion rather than the first row', async (action) => {
    const firstId = '11111111-1111-4111-8111-111111111111';
    const restoredId = '22222222-2222-4222-8222-222222222222';
    const candidates: NonNullable<GlossaryView['inferenceCandidates']> = [
      { candidateId: firstId, source: 'First term', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'term', confidence: 'candidate', evidence: 'mentions', occurrences: 1 },
      { candidateId: restoredId, source: 'Undo term', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'term', confidence: 'verified', evidence: 'speaker', occurrences: 2 },
    ];
    stored.inferenceCandidates = candidates;
    const entriesBefore = stored.entries;
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (message) => {
      if (message.action === action) {
        stored = { ...stored, inferenceCandidates: candidates.filter((candidate) => candidate.candidateId !== message.candidateId), entries: action === 'acceptInference' ? [...entriesBefore, sampleEntry('user:undo', 'Undo term', '', { custom: true })] : entriesBefore };
        return { ok: true, view: stored, inferenceUndoToken: 'review-undo' };
      }
      if (message.action === 'undo' && message.inferenceUndoToken) {
        stored = { ...stored, inferenceCandidates: candidates, entries: entriesBefore };
        return { ok: true, view: stored };
      }
      return original(message);
    });
    const root = mount(); await flush();
    click(named(root, 'glossaryInferenceCount 2')); await flush();
    const decision = all(root).find((node) => node.props['aria-label'] === `${action === 'acceptInference' ? 'glossaryInferenceAcceptName' : 'glossaryInferenceDismissName'} Undo term`)!;
    click(decision); await flush();
    expect(focused?.props['data-glossary-inference-action']).toBe(firstId);
    expect(all(root).some((node) => node.props['data-glossary-entry'] === 'user:undo')).toBe(action === 'acceptInference');
    click(named(root, 'glossaryUndoAction')); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'undo', inferenceUndoToken: 'review-undo', workId: stored.workId }));
    expect(request.mock.lastCall?.[0].candidateId).toBeUndefined();
    expect(all(root).some((node) => node.props['data-glossary-entry'] === 'user:undo')).toBe(false);
    expect(focused?.props['data-glossary-inference-action']).toBe(restoredId);
    expect(focused?.focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(focused?.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    expect(text(root)).toContain('glossaryInferenceUndone');
    expect(all(root).some((node) => 'data-glossary-inference-undo' in node.props)).toBe(false);
  });

  it('expires a stale suggestion undo locally while keeping the empty review disclosure and focus visible', async () => {
    const candidateId = '11111111-1111-4111-8111-111111111111';
    stored.inferenceCandidates = [{ candidateId, source: 'Dismissed term', sourceLanguage: 'ja', targetLanguage: 'ar', kind: 'term', confidence: 'candidate', evidence: 'mentions', occurrences: 1 }];
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (message) => {
      if (message.action === 'rejectInference') {
        stored = { ...stored, inferenceCandidates: [] };
        return { ok: true, view: stored, inferenceUndoToken: 'expired-undo' };
      }
      if (message.action === 'undo') return { ok: false, errorCode: 'stale', view: stored };
      return original(message);
    });
    const root = mount(); await flush();
    click(named(root, 'glossaryInferenceCount 1')); await flush();
    click(named(root, 'glossaryInferenceDismiss')); await flush();
    click(named(root, 'glossaryUndoAction')); await flush();
    const review = all(root).find((node) => 'data-glossary-inference-review' in node.props)!;
    expect(text(all(review).find((node) => node.props.role === 'alert')!)).toBe('glossaryInferenceUndoExpired');
    expect(all(review).some((node) => 'data-glossary-inference-undo' in node.props || 'data-glossary-inference-retry' in node.props)).toBe(false);
    expect(text(review)).not.toContain('Dismissed term');
    expect(focused).toBe(named(review, 'glossaryInferenceCount 0'));
    expect(focused?.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  });

  it('orders encountered terms by first appearance even after a later repeat hit', async () => {
    stored.entries[0]!.firstSeenAt = 1; stored.entries[0]!.seenAt = 50;
    stored.entries[2]!.firstSeenAt = 2; stored.entries[2]!.seenAt = 2;
    const root = mount(); await flush();
    await openByProp(root, 'data-glossary-filters');
    const sort = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossaryOrderLabel')!;
    sort.props.onChange('seen'); await flush();
    expect(all(root).filter((node) => node.props['data-glossary-entry'] !== undefined).map((node) => node.props['data-glossary-entry'])).toEqual(['Q1', 'user:1']);
  });
  it('names each row with source, target and provenance and gives RTL names language/direction', async () => {
    const root = mount(); await flush();
    const row = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    expect(row.props['aria-label']).toBe('glossaryEntryAccessibleName アキラ أكيرا glossarySourceWikidata');
    expect(all(row).some((node) => node.props.lang === 'ar' && node.props.dir === 'auto' && text(node) === 'أكيرا')).toBe(true);
  });
  it('formats saved-work dates and unfamiliar language names using the Chinese UI locale', async () => {
    locale = 'zh_CN';
    stored.languages = ['ja', 'fa'];
    stored.fetchedAt = Date.UTC(2026, 11, 18);
    summaries[0]!.fetchedAt = stored.fetchedAt;
    context.store.settings.value.myLanguage = 'fa';
    const root = mount(); await flush();
    expect(text(root)).toContain('波斯语');
    expect(text(root)).toContain('2026');
    context.glossaryWorkId.value = null; await flush();
    expect(text(root)).toContain('2026');
    expect(text(root)).toContain('Example work');
  });
  it('re-reads stored names for each language pair without changing the work or preferred pair', async () => {
    stored.languages!.push('en');
    stored.entries[0]!.names.en = { label: 'Akira', source: 'wikidata' };
    const root = mount(); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'readWork', sourceLanguage: 'ja', targetLanguage: 'ar' }));
    expect(text(root)).toContain('アキラ');
    click(named(root, 'glossaryUnseenCount 1')); await flush();
    const source = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceLanguage')!;
    source.props.onChange('en'); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'readWork', workId: stored.workId, sourceLanguage: 'en', targetLanguage: 'ar' }));
    const row = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    expect(text(row)).toContain('Akira'); expect(text(row)).not.toContain('アキラ');
    expect(context.glossaryWorkId.value).toBe(stored.workId);
    expect(source.props.value).toBe('en');
    expect(named(root, 'glossaryUnseenCount 1').props['aria-expanded']).toBe(false);
  });
  it('ignores a delayed response for an older language pair', async () => {
    stored.languages!.push('en'); stored.entries[0]!.names.en = { label: 'Akira', source: 'wikidata' };
    const root = mount(); await flush();
    const original = request.getMockImplementation()!;
    const delayed = Promise.withResolvers<GlossaryResponse>();
    request.mockImplementation((message) => message.action === 'readWork' && message.sourceLanguage === 'en' ? delayed.promise : original(message));
    const source = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceLanguage')!;
    source.props.onChange('en'); await Vue.nextTick();
    source.props.onChange('ja'); await flush();
    delayed.resolve({ ok: true, view: { ...stored, entries: [sampleEntry('Q1', 'Late stale name', 'Late target', { seenAt: 1 })] } }); await flush();
    expect(text(root)).toContain('アキラ'); expect(text(root)).not.toContain('Late stale name');
    expect(source.props.value).toBe('ja');
  });
  it('shows edited provenance and the automatic baseline when only the source name was changed', async () => {
    stored.entries[0]!.names.ja = { label: 'My source name', source: 'user' };
    stored.entries[0]!.automaticNames = { ar: { label: 'Original target', source: 'wikidata' } };
    const root = mount(); await flush();
    const row = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    expect(text(row)).toContain('glossarySourceUserEdited');
    expect(all(row).find((node) => node.props.title)?.props.title).toBe('glossaryAutomaticValue Original target');
  });
  it('Enter saves, Escape cancels without closing the drawer, and both restore the edit-button focus', async () => {
    const root = mount(); await flush();
    const firstRow = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    click(named(firstRow, 'glossaryEditAction')); await flush();
    fill(input(root, '-target'), 'New name'); await flush();
    const form = all(root).find((node) => node.props['data-glossary-form'] !== undefined)!;
    const enter = { key: 'Enter', target: input(root, '-target'), isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    form.props.onKeydown(enter); await flush();
    expect(enter.preventDefault).toHaveBeenCalled(); expect(enter.stopPropagation).toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'upsert', entityId: 'Q1', target: 'New name' }));
    expect(focused?.props['data-glossary-edit']).toBeDefined();
    expect(text(root)).toContain('glossarySaved');
    click(named(all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!, 'glossaryEditAction')); await flush();
    const escape = { key: 'Escape', isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    all(root).find((node) => node.props['data-glossary-form'] !== undefined)!.props.onKeydown(escape); await flush();
    expect(escape.preventDefault).toHaveBeenCalled(); expect(escape.stopPropagation).toHaveBeenCalled();
    expect(all(root).some((node) => node.tag === 'form')).toBe(false); expect(focused?.props['data-glossary-edit']).toBeDefined();
  });
  it('reports errors only on the invalid fields with describedby and never saves overlong names/aliases', async () => {
    const root = mount('./GlossaryTermForm.vue', { initial: { source: 'x'.repeat(257), target: '', reading: '', aliases: Array.from({ length: 17 }, (_, i) => `a${i}`).join('，') }, sourceLanguage: 'ja', targetLanguage: 'ar' });
    const form = all(root).find((node) => node.tag === 'form')!;
    form.props.onSubmit({ preventDefault() {} }); await flush();
    for (const field of ['source', 'target', 'aliases']) {
      const control = input(root, `-${field}`); expect(control.props['aria-invalid']).toBe(true);
      expect(control.props['aria-describedby']).toContain(`${control.props.id}-error`);
      expect(all(root).find((node) => node.props.id === `${control.props.id}-error`)?.props.role).toBe('alert');
    }
    expect(input(root, '-reading').props['aria-invalid']).toBeUndefined(); expect(request).not.toHaveBeenCalled();
  });
  it('keeps unsaved values after a storage failure and allows the same save to be retried', async () => {
    const root = mount(); await flush();
    click(named(all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!, 'glossaryEditAction')); await flush();
    fill(input(root, '-target'), 'Retry this value'); await flush();
    const original = request.getMockImplementation()!;
    let failed = false;
    request.mockImplementation((message) => {
      if (message.action === 'upsert' && !failed) { failed = true; return Promise.resolve({ ok: false, errorCode: 'storage' }); }
      return original(message);
    });
    click(named(root, 'glossarySaveAction')); await flush();
    expect(all(root).find((node) => node.props.role === 'alert') && text(root)).toContain('glossaryStorageFailure');
    expect(input(root, '-target').props.value).toBe('Retry this value');
    click(named(root, 'glossarySaveAction')); await flush();
    expect(text(root)).toContain('glossarySaved'); expect(text(root)).toContain('Retry this value');
  });
  it('keeps the add form conditional and uses authorized caption text only in the local form', async () => {
    const root = mount(); await flush(); expect(all(root).some((node) => node.tag === 'form')).toBe(false);
    context.drawerGlossary.value = { token: 'once', mediaId: 'youtube:video', contextKey: 'context', sourceLanguage: 'ja', targetLanguage: 'ar', workId: stored.workId, intent: 'add', sourceText: 'Private caption text' }; await flush();
    expect(input(root, '-source').props.value).toBe('Private caption text');
    expect(request.mock.calls.some(([message]) => JSON.stringify(message).includes('Private caption text'))).toBe(false);
    expect(window.parent.postMessage).toHaveBeenCalledWith({ type: glossary.DRAWER_GLOSSARY_EDIT, action: 'enter' }, '*');
    click(named(root, 'glossaryCancelAction')); await flush();
    expect(window.parent.postMessage).toHaveBeenLastCalledWith({ type: glossary.DRAWER_GLOSSARY_EDIT, action: 'exit' }, '*');
  });
  it('keeps saved editing available offline while remote work search is disabled with an explanation', async () => {
    vi.stubGlobal('navigator', { onLine: false }); const root = mount(); await flush();
    expect(text(root)).toContain('glossaryOfflineHint'); expect(Boolean(named(root, 'glossaryEditAction').props.disabled)).toBe(false);
    await changeWork(root); expect(named(root, 'glossarySearchAction').props.disabled).toBe(true);
  });
});

describe('glossary deletion and recovery', () => {
  it('moves focus to the next row, pauses the eight-second undo notice on hover/focus and restores row focus', async () => {
    vi.useFakeTimers(); const root = mount(); await flush();
    const row = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    click(named(row, 'glossaryDeleteAction')); await flush();
    expect(focused?.parent?.props['data-glossary-entry'] ?? focused?.parent?.parent?.props['data-glossary-entry']).not.toBe('Q1');
    const undoButton = named(root, 'glossaryUndoAction'); const notice = all(root).find((node) => node.props.onPointerenter)!;
    vi.advanceTimersByTime(3000); notice.props.onPointerenter({ type: 'pointerenter', pointerType: 'mouse' }); vi.advanceTimersByTime(9000);
    expect(text(root)).toContain('glossaryUndoAction');
    notice.props.onPointerleave({ type: 'pointerleave', pointerType: 'mouse' });
    notice.props.onFocusin({ type: 'focusin', currentTarget: notice, relatedTarget: null }); vi.advanceTimersByTime(9000);
    expect(text(root)).toContain('glossaryUndoAction'); click(undoButton); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'undo', entityId: 'Q1' }));
    expect(stored.entries.find((entry) => entry.entityId === 'Q1')?.deleted).toBe(false);
    expect(focused?.props['aria-label']).toContain('アキラ'); expect(text(root)).toContain('glossaryUndeleted');
  });
  it('restores a deleted customized automatic entry without clearing user names or model translations', async () => {
    stored.entries[0] = { ...stored.entries[0]!, deleted: true, automaticNames: { ar: { label: 'Automatic value', source: 'wikidata' } }, names: { ja: { label: 'アキラ', source: 'wikidata' }, ar: { label: 'My edited name', source: 'user' } } };
    const root = mount(); await flush(); click(named(root, 'glossaryDeletedCount 1')); await flush();
    click(named(root, 'glossaryUndeleteAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'undo', entityId: 'Q1' }));
    expect(stored.entries[0]!.names.ar?.label).toBe('My edited name');
    expect(text(root)).toContain('My edited name');
  });
  it('expires undo without exposing deleted names; the folded deleted group still permits restore', async () => {
    vi.useFakeTimers(); const root = mount(); await flush(); const row = all(root).find((node) => node.props['data-glossary-entry'] === 'Q1')!;
    click(named(row, 'glossaryDeleteAction')); await flush(); vi.advanceTimersByTime(8000); await flush();
    expect(text(root)).not.toContain('glossaryUndoAction'); expect(text(root)).not.toContain('アキラ');
    click(named(root, 'glossaryDeletedCount 1')); await flush(); click(named(root, 'glossaryUndeleteAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'undo', entityId: 'Q1' }));
    expect(stored.entries.find((entry) => entry.entityId === 'Q1')?.deleted).toBe(false);
  });
});

describe('work identification', () => {
  it('renders distinguishing title/year/description and binds with one accessible Select action', async () => {
    const root = mount(); await flush(); await changeWork(root);
    const search = input(root, 'glossary-work-search'); fill(search, 'Same title'); await flush();
    all(root).find((node) => node.tag === 'form')!.props.onSubmit({ preventDefault() {} }); await flush();
    expect(text(root)).toContain('2023'); expect(text(root)).toContain('Japanese television animation');
    const select = named(root, 'glossarySelectAction'); expect(select.props['aria-label']).toContain('Same title'); expect(select.props['aria-label']).toContain('2023');
    expect(all(root).find((node) => node.tag === 'a' && text(node).includes('Q456'))?.props.target).toBe('_blank');
    click(select); await flush(); expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'select', qid: 'Q456', mediaId: 'youtube:video' }));
    expect(text(root)).toContain('glossaryBound Example work'); expect(focused?.tag).toBe('h1');
  });
  it('binds a provider candidate without a QID and forwards standalone identity', async () => {
    context.drawerGlossary.value = { token: 'standalone', mediaId: 'netflix:123', contextKey: 'ctx', sourceLanguage: 'ja', targetLanguage: 'ar', netflixId: '123', netflixKind: 'standalone', workId: stored.workId, intent: 'select' };
    const base = request.getMockImplementation()!;
    request.mockImplementation(async message => message.action === 'search' ? { ok: true, candidates: [{ source: 'anilist', id: '456', title: 'Anime movie', year: '2023', kind: 'standalone' }], queried: ['anilist', 'wikidata'] } : base(message));
    const root = mount(); await flush();
    expect(text(root)).toContain('glossaryVideoBindingHint');
    fill(input(root, 'glossary-work-search'), 'Anime movie'); await flush();
    all(root).find(node => node.tag === 'form')!.props.onSubmit({ preventDefault() {} }); await flush();
    expect(text(root)).toContain('glossarySourceAnilist'); expect(text(root)).toContain('glossaryWorkStandalone');
    expect(all(root).find(node => node.tag === 'a' && node.props.href === 'https://anilist.co/anime/456')?.props.target).toBe('_blank');
    click(named(root, 'glossarySelectAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'select', provider: 'anilist', sourceId: '456', netflixId: '123', netflixKind: 'standalone' }));
    const selected = request.mock.calls.find(([message]) => message.action === 'select')![0]; expect(selected.qid).toBeUndefined();
  });

  it('offers an automatic translation without replacing the saved model until explicitly chosen', async () => {
    stored.entries[0] = { ...stored.entries[0]!, names: { ja: { label: 'アキラ', source: 'anilist', sources: ['anilist', 'wikidata'] }, ar: { label: 'Model name', source: 'llm' } }, automaticNames: { ar: { label: 'New official name', source: 'wikidata' } } };
    const root = mount(); await flush();
    expect(text(root)).toContain('Model name'); expect(text(root)).toContain('glossaryAutomaticSuggestion glossarySourceWikidata New official name');
    expect(request.mock.calls.some(([message]) => message.action === 'upsert')).toBe(false);
    click(named(root, 'glossaryUseSuggestion')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'upsert', entityId: 'Q1', target: 'New official name' }));
    expect(stored.entries[0]!.names.ar).toEqual({ label: 'New official name', source: 'user' });
    expect(text(root)).not.toContain('glossaryUseSuggestion');
  });

  it('shows actual work sources and only the sources used by its entries as filters', async () => {
    stored.workId = 'tvmaze:94798'; stored.qid = undefined; stored.links = { tvmaze: '94798', anilist: '456' }; stored.missingSourceNames = true;
    stored.entries[0]!.names = { ja: { label: 'アキラ', source: 'anilist' }, ar: { label: 'أكيرا', source: 'tvmaze' } };
    context.glossaryWorkId.value = stored.workId;
    const root = mount(); await flush();
    expect(all(root).some(node => node.tag === 'a' && node.props.href === 'https://www.tvmaze.com/shows/94798')).toBe(true);
    expect(text(root)).toContain('glossaryMissingSourceNames');
    await openByProp(root, 'data-glossary-filters');
    const filter = all(root).find(node => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceFilter')!;
    expect(filter.children.map(node => node.props.value)).toEqual(['all', 'tvmaze', 'wikidata', 'user']);
  });

  it('requires an explicit video choice before replacing a work used by multiple independent videos', async () => {
    summaries[0]!.mediaIds = ['youtube:first', 'youtube:second'];
    const root = mount(); await flush(); await changeWork(root);
    expect(all(root).some((node) => node.tag === 'input' && node.props.id === 'glossary-work-search')).toBe(false);
    const binding = all(root).find((node) => node.tag === 'select' && node.props['aria-labelledby'])!;
    binding.props.onChange('1'); await flush();
    fill(input(root, 'glossary-work-search'), 'Title'); await flush(); all(root).find((node) => node.tag === 'form')!.props.onSubmit({ preventDefault() {} }); await flush();
    click(named(root, 'glossarySelectAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'select', mediaId: 'youtube:second' }));
  });

  it('recovers bridge-only TVmaze names in search, sorting, provenance and editing', async () => {
    stored = { ...stored, entries: [
      { entityId: 'tvmaze:satomi', kind: 'person', names: {}, bridgeNames: [{ text: 'Satomi Ishihara', source: 'tvmaze' }] },
      { entityId: 'tvmaze:alpha', kind: 'person', names: {}, bridgeNames: [{ text: 'Alpha Bridge', source: 'tvmaze' }] },
      { entityId: 'tvmaze:zeta', kind: 'person', names: {}, bridgeNames: [{ text: 'Zeta Bridge', source: 'tvmaze' }] },
    ] };
    summaries = [{ ...summaries[0]!, entryCount: 3 }];
    const root = mount(); await flush();
    await openByProp(root, 'data-glossary-filters');
    const sourceFilter = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceFilter')!;
    expect(all(sourceFilter).map((node) => node.text)).toContain('glossarySourceTvmaze');
    expect(all(sourceFilter).map((node) => node.text)).not.toContain('glossarySourceUser');
    click(named(root, 'glossaryUnseenCount 3')); await flush();
    const row = all(root).find((node) => node.props['data-glossary-entry'] === 'tvmaze:satomi')!;
    expect(text(row)).toContain('glossarySourceTvmaze');
    fill(input(root, 'glossary-term-search'), 'Satomi'); await flush();
    expect(text(root)).toContain('Satomi Ishihara');
    fill(input(root, 'glossary-term-search'), ''); await flush();
    expect(text(root).indexOf('Alpha Bridge')).toBeLessThan(text(root).indexOf('Zeta Bridge'));
    const satomiRow = all(root).find((node) => node.props['data-glossary-entry'] === 'tvmaze:satomi')!;
    const del = all(satomiRow).find((node) => String(node.props['aria-label']).includes('glossaryDeleteAction'))!;
    expect(del.props['aria-label']).toContain('Satomi Ishihara');
    fill(input(root, 'glossary-term-search'), ''); await flush();
    click(named(root, 'glossaryMissingSourceGo')); await flush();
    expect(text(root)).toContain('Satomi Ishihara');
    fill(input(root, '-source'), '石原さとみ'); click(named(root, 'glossarySaveAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'upsert', entityId: 'tvmaze:satomi', source: '石原さとみ' }));
    const upsert = request.mock.calls.find(([message]) => message.action === 'upsert')?.[0];
    expect(upsert).not.toHaveProperty('target');
    const deleteButton = all(root).find((node) => String(node.props['aria-label']).includes('glossaryDeleteAction'))!;
    click(deleteButton); await flush();
    expect(text(root)).toContain('Satomi Ishihara');
  });

  it('prevents Safari menu focusout and focuses the selector when changing work', async () => {
    const root = mount(); await flush(); await openByProp(root, 'data-glossary-work-menu');
    const menu = all(root).find((node) => node.props.id === 'glossary-work-menu-items')!;
    const event = { preventDefault: vi.fn() };
    menu.props.onMousedown(event); menu.props.onPointerdown(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    click(named(root, 'glossaryChangeWork')); await flush();
    expect(focused?.props.id).toBe('glossary-work-search');
    const root2 = mount(); summaries[0]!.mediaIds = ['youtube:first', 'youtube:second']; await flush();
    await openByProp(root2, 'data-glossary-work-menu'); click(named(root2, 'glossaryChangeWork')); await flush();
    expect('data-glossary-binding' in (focused?.props ?? {})).toBe(true);
  });

  it('adds a term from an unbound drawer and sends the local title', async () => {
    context.drawerGlossary.value = { mediaId: 'youtube:unbound', contextKey: 'ctx', sourceLanguage: 'ja', targetLanguage: 'ar', intent: 'view' };
    request.mockImplementation(async (message) => {
      if (message.action === 'read') return { ok: true, view: { workId: '', title: '', entries: [], languages: ['ja', 'ar'] } };
      if (message.action === 'upsert') return { ok: true, view: { ...stored, workId: 'local:unbound', title: 'glossaryLocalVideoTitle', entries: [{ entityId: 'user:new', kind: 'term', custom: true, names: { ja: { label: message.source, source: 'user' }, ar: { label: message.target, source: 'user' } } }] } };
      return { ok: true, works: [] };
    });
    const root = mount(); await flush();
    click(all(root).find((node) => 'data-glossary-add' in node.props)!); await flush();
    expect(all(root).some((node) => node.tag === 'input' && node.props.disabled)).toBe(false);
    fill(input(root, '-source'), '新角色'); fill(input(root, '-target'), 'New Role'); click(named(root, 'glossarySaveAction')); await flush();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'upsert', mediaId: 'youtube:unbound', source: '新角色', target: 'New Role', title: 'glossaryLocalVideoTitle' }));
    expect(text(root)).toContain('新角色');
  });


describe('pair-scoped AI inference review', () => {
  const candidate = (source: string, targetLanguage = 'zh-Hans', extra: Record<string, unknown> = {}) => ({
    candidateId: '11111111-1111-4111-8111-111111111111', source, sourceLanguage: source === '英语名' ? 'en' : 'ja', targetLanguage,
    kind: 'character' as const, confidence: 'verified' as const, evidence: 'speaker' as const, occurrences: 2,
    modelProviderId: 'provider-1', modelName: 'Pair model', ...extra,
  });

  it('shows the current ja→zh pair and re-reads an independent en→zh pair', async () => {
    stored.languages = ['ja', 'en', 'zh-Hans'];
    stored.entries[0]!.names = {
      ja: { label: 'アキラ', source: 'wikidata' },
      en: { label: 'Akira', source: 'wikidata' },
      'zh-Hans': { label: '阿晶', source: 'wikidata' },
    };
    context.store.settings.value.myLanguage = 'zh-Hans';
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    stored.inferenceCandidates = [candidate('日语名'), candidate('其他语言对', 'zh-Hans', { sourceLanguage: 'en' })];
    const root = mount(); await flush();
    click(named(root, 'glossaryInferenceCount 1')); await flush();
    const review = all(root).find((node) => 'data-glossary-inference-review' in node.props)!;
    expect(text(review)).toContain('langJa'); expect(text(review)).toContain('langZhHans');
    expect(text(review)).toContain('glossaryInferenceModel Pair model');
    expect(text(review)).not.toContain('其他语言对');
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ sourceLanguage: 'ja', targetLanguage: 'zh-Hans' }));

    stored.inferenceCandidates = [candidate('英语名')];
    const source = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceLanguage')!;
    source.props.onChange('en'); await flush(); click(named(root, 'glossaryInferenceCount 1')); await flush();
    expect(text(root)).toContain('英语名'); expect(text(root)).not.toContain('日语名');
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ sourceLanguage: 'en', targetLanguage: 'zh-Hans' }));
  });

  it('keeps accept, reject and undo inside the active pair', async () => {
    context.store.settings.value.myLanguage = 'zh-Hans';
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    stored.languages = ['ja', 'zh-Hans'];
    const accepted = candidate('接受名', 'zh-Hans', { candidateId: '11111111-1111-4111-8111-111111111111' });
    const rejected = candidate('忽略名', 'zh-Hans', { candidateId: '22222222-2222-4222-8222-222222222222' });
    stored.inferenceCandidates = [accepted, rejected];
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (message) => {
      if (message.action === 'acceptInference' || message.action === 'rejectInference') {
        stored = { ...stored, inferenceCandidates: stored.inferenceCandidates?.filter((item) => item.candidateId !== message.candidateId) };
        return { ok: true, view: stored, inferenceUndoToken: `undo-${message.candidateId}` };
      }
      if (message.action === 'undo' && message.inferenceUndoToken) {
        const restored = message.inferenceUndoToken.endsWith(accepted.candidateId) ? accepted : rejected;
        stored = { ...stored, inferenceCandidates: [...(stored.inferenceCandidates ?? []), restored] };
        return { ok: true, view: stored };
      }
      return base(message);
    });
    const root = mount(); await flush(); click(named(root, 'glossaryInferenceCount 2')); await flush();
    click(all(root).find((node) => node.props['aria-label'] === 'glossaryInferenceAcceptName 接受名')!); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'acceptInference', sourceLanguage: 'ja', targetLanguage: 'zh-Hans', candidateId: accepted.candidateId }));
    click(named(root, 'glossaryUndoAction')); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'undo', sourceLanguage: 'ja', targetLanguage: 'zh-Hans', mediaId: '' }));
    click(all(root).find((node) => node.props['aria-label'] === 'glossaryInferenceDismissName 忽略名')!); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'rejectInference', sourceLanguage: 'ja', targetLanguage: 'zh-Hans', candidateId: rejected.candidateId }));
    click(named(root, 'glossaryUndoAction')); await flush();
    expect(text(root)).toContain('忽略名');
  });

  it('shows the no-network notice while inference is disabled', async () => {
    context.store.settings.value.aiGlossaryInferenceEnabled = false;
    const root = mount(); await flush(); click(named(root, 'glossaryInferenceCount 0')); await flush();
    expect(text(root)).toContain('glossaryInferenceOffNotice');
    expect(text(root)).not.toContain('glossaryInferenceNetworkNotice');
  });

  it('shows no-network data when the glossary master switch is off', async () => {
    context.store.settings.value.aiGlossaryEnabled = false;
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    const root = mount(); await flush();
    expect(text(root)).toContain('glossaryInferenceOffNotice');
    expect(text(root)).not.toContain('glossaryInferenceNetworkNotice');
  });

  it('accepts a resolved candidate without an optional target field', async () => {
    context.store.settings.value.myLanguage = 'zh-Hans';
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    stored.languages = ['ja', 'zh-Hans'];
    stored.inferenceCandidates = [candidate('已知实体', 'zh-Hans', { entityId: 'Q1' })];
    const root = mount(); await flush(); click(named(root, 'glossaryInferenceCount 1')); await flush();
    expect(all(root).some((node) => node.tag === 'input' && node.props.lang === 'zh-Hans')).toBe(false);
    click(all(root).find((node) => node.props['aria-label'] === 'glossaryInferenceAcceptName 已知实体')!); await flush();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'acceptInference', sourceLanguage: 'ja', targetLanguage: 'zh-Hans', candidateId: expect.any(String) }));
    expect(request.mock.lastCall?.[0].target).toBeUndefined();
  });

  it('keeps an empty pair review explicit and local', async () => {
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    stored.inferenceCandidates = [];
    const root = mount(); await flush(); click(named(root, 'glossaryInferenceCount 0')); await flush();
    expect(text(root)).toContain('glossaryInferenceEmpty');
    expect(all(root).some((node) => 'data-glossary-inference-action' in node.props)).toBe(false);
  });

  it('keeps the pair review error visible without changing terms', async () => {
    context.store.settings.value.myLanguage = 'zh-Hans';
    context.store.settings.value.aiGlossaryInferenceEnabled = true;
    stored.languages = ['ja', 'en', 'zh-Hans'];
    stored.entries[0]!.names['zh-Hans'] = { label: '阿晶', source: 'wikidata' };
    stored.entries[0]!.names.en = { label: 'Akira', source: 'wikidata' };
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (message) => {
      if (message.action === 'readWork' && message.sourceLanguage === 'en') return { ok: false, errorCode: 'network', view: stored };
      const response = await base(message);
      if (message.action === 'readWork' && response.view) return { ...response, view: { ...response.view, entries: stored.entries } };
      return response;
    });
    const root = mount(); await flush();
    const source = all(root).find((node) => node.tag === 'select' && node.props['aria-label'] === 'glossarySourceLanguage')!;
    source.props.onChange('en'); await flush();
    click(named(root, 'glossaryInferenceCount 0')); await flush();
    expect(text(root)).toContain('glossaryInferenceLoadFailed');
    expect(stored.entries[0]!.names.en?.label).toBe('Akira');
    expect(request.mock.calls.some(([message]) => message.action === 'upsert' || message.action === 'acceptInference' || message.action === 'rejectInference')).toBe(false);
  });
});
});
