
import type { SubtitleCueInput } from "./overlayTypes";
import type { SubtitleLine } from "./overlayTemplate";

/** 通过校验的注音 span：下标、原文片段与假名读音。 */
export interface AnnotationSpan {
  start: number;
  end: number;
  surface: string;
  reading: string;
}

/** 计时器句柄：window.setTimeout 返回 number，Node 类型声明下的全局返回 NodeJS.Timeout。 */
type TimerHandle = number | NodeJS.Timeout;

/** 单行渲染状态：容器、复用占位节点与 pending 计时。 */
export interface RoleState {
  container: HTMLElement;
  placeholder: HTMLElement;
  placeholderShown: boolean;
  waiting: boolean;
  timer: TimerHandle | null;
  pending: boolean;
  hasCues: boolean;
}

export const PLACEHOLDER_DELAY_MS = 200;

export function createRoleState(container: HTMLElement): RoleState {
  return {
    container,
    placeholder: createPlaceholderElement(),
    placeholderShown: false,
    waiting: false,
    timer: null,
    pending: false,
    hasCues: false
  };
}

function createPlaceholderElement(): HTMLElement {
  const placeholder = document.createElement("div");
  placeholder.className = "line subtitle-placeholder";
  if (typeof placeholder.setAttribute === "function") {
    placeholder.setAttribute("aria-hidden", "true");
  }
  const shimmer = document.createElement("span");
  shimmer.className = "subtitle-loading";
  if (typeof placeholder.append === "function") placeholder.append(shimmer);
  return placeholder;
}

export function syncRole(
  state: RoleState,
  cues: readonly SubtitleCueInput[] | undefined,
  isPending: boolean | undefined,
  refreshLayout: () => void
): boolean {
  const list: readonly SubtitleCueInput[] = Array.isArray(cues) ? cues : [];
  state.pending = Boolean(isPending);
  state.hasCues = list.length > 0;

  if (state.hasCues || !state.pending) {
    cancelPlaceholderWait(state);
    hidePlaceholder(state);
    return renderLines(state.container, list);
  }

  if (state.placeholderShown || state.waiting) return false;

  const hiddenChanged = state.container.hidden !== true;
  if (hiddenChanged) state.container.hidden = true;
  state.waiting = true;
  state.timer = schedulePlaceholderTimer(() => {
    state.waiting = false;
    state.timer = null;
    if (!state.pending || state.hasCues) return;
    showPlaceholder(state);
    refreshLayout();
  }, PLACEHOLDER_DELAY_MS);
  return hiddenChanged;
}

function showPlaceholder(state: RoleState): void {
  state.placeholderShown = true;
  state.container.replaceChildren(state.placeholder);
  state.container.hidden = false;
}

export function hidePlaceholder(state: RoleState): void {
  if (!state.placeholderShown) return;
  state.placeholderShown = false;
  state.container.replaceChildren();
}

export function cancelPlaceholderWait(state: RoleState): void {
  state.waiting = false;
  if (state.timer !== null) {
    cancelPlaceholderTimer(state.timer);
    state.timer = null;
  }
}

function schedulePlaceholderTimer(callback: () => void, delay: number): TimerHandle | null {
  if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
    return window.setTimeout(callback, delay);
  }
  if (typeof setTimeout === "function") return setTimeout(callback, delay);
  callback();
  return null;
}

function cancelPlaceholderTimer(timerId: TimerHandle | null | undefined): void {
  if (timerId === null || timerId === undefined) return;
  if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
    window.clearTimeout(timerId);
    return;
  }
  if (typeof clearTimeout === "function") clearTimeout(timerId);
}

export function renderLines(container: HTMLElement, cues: readonly SubtitleCueInput[]): boolean {
  const children = container.children;
  let changed = children.length !== cues.length;
  if (!changed) {
    for (let index = 0; index < cues.length; index++) {
      const cue = cues[index] as SubtitleCueInput;
      const expected = lineRenderKey(cue);
      const current = (children[index] as SubtitleLine).__rawText ?? children[index].textContent;
      if (current !== expected) {
        changed = true;
        break;
      }
    }
  }
  if (changed) container.replaceChildren(...cues.map((cue) => createLine(cue)));
  else {
    // 正文相同不代表 cue 相同：每次渲染都把当前行的请求关联写回复用节点，重复正文也不串。
    for (let index = 0; index < cues.length; index++) {
      const cue = cues[index] as SubtitleCueInput;
      (children[index] as SubtitleLine).__cueRequest = typeof cue === "object" ? cue?.request : undefined;
    }
  }
  const hiddenChanged = container.hidden !== (cues.length === 0);
  if (hiddenChanged) container.hidden = cues.length === 0;
  return changed || hiddenChanged;
}

export function cueText(cue: SubtitleCueInput): string {
  return typeof cue === "string" ? cue : cue?.text ?? "";
}

function createLine(cue: SubtitleCueInput): SubtitleLine {
  const text = cueText(cue);
  const annotations = typeof cue === "object" ? cue?.annotations : null;
  const line = document.createElement("div") as SubtitleLine;
  line.className = "line";
  line.__cueText = text;
  line.__cueRequest = typeof cue === "object" ? cue?.request : undefined;
  const spans = validateAnnotationSpans(text, annotations);
  line.__rawText = JSON.stringify({ text, annotations: spans });
  if (spans.length) renderAnnotatedText(line, text, spans);
  else line.textContent = text;
  return line;
}

function lineRenderKey(cue: SubtitleCueInput): string {
  const text = typeof cue === "string" ? cue : cue?.text ?? "";
  const spans = validateAnnotationSpans(text, typeof cue === "object" ? cue?.annotations : null);
  return JSON.stringify({ text, annotations: spans });
}

function validateAnnotationSpans(text: string, annotations: unknown): AnnotationSpan[] {
  if (!Array.isArray(annotations) || !annotations.length) return [];
  const spans: AnnotationSpan[] = [];
  for (const candidate of annotations) {
    const span = validateAnnotationSpan(candidate, text);
    if (!span) return [];
    spans.push(span);
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  return spans.some((span, index) => index > 0 && span.start < spans[index - 1]!.end) ? [] : spans;
}

/**
 * 单个注音 span 的收窄：下标必须是文本内的整数、不切代理对、surface 与原文一致、读音为假名。
 * 任一条件不满足即视为整帧不可用（返回 null），由调用方清空该行注音。
 */
function validateAnnotationSpan(candidate: unknown, text: string): AnnotationSpan | null {
  if (typeof candidate !== "object" || candidate === null) return null;
  const { start, end, surface, reading } = candidate as Record<string, unknown>;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (typeof surface !== "string" || typeof reading !== "string") return null;
  const from = start as number;
  const to = end as number;
  const isPairBoundary = (index: number): boolean =>
    !(index > 0 && index < text.length && /[\uD800-\uDBFF]/.test(text[index - 1]!) && /[\uDC00-\uDFFF]/.test(text[index]!));
  if (from < 0 || to > text.length || from >= to) return null;
  if (!isPairBoundary(from) || !isPairBoundary(to)) return null;
  if (text.slice(from, to) !== surface) return null;
  if (!/^[\u3041-\u3096\u309d\u309eー]+$/.test(reading)) return null;
  return { start: from, end: to, surface, reading };
}

function renderAnnotatedText(container: HTMLElement, text: string, spans: readonly AnnotationSpan[]): void {
  let lastIndex = 0;
  for (const span of spans) {
    if (span.start > lastIndex) appendSafeText(container, text.slice(lastIndex, span.start));
    let suffixLength = 0;
    if (/\p{Script=Han}/u.test(span.surface)) {
      while (suffixLength < span.surface.length - 1 && suffixLength < span.reading.length - 1) {
        const kana = span.surface[span.surface.length - suffixLength - 1]!;
        if (!/[\u3041-\u3096\u309d\u309eー]/.test(kana)
          || kana !== span.reading[span.reading.length - suffixLength - 1]) break;
        suffixLength++;
      }
    }
    const rubyEl = document.createElement("ruby");
    appendSafeText(rubyEl, span.surface.slice(0, span.surface.length - suffixLength));
    const rtEl = document.createElement("rt");
    rtEl.textContent = span.reading.slice(0, span.reading.length - suffixLength);
    appendChildNode(rubyEl, rtEl);
    appendChildNode(container, rubyEl);
    if (suffixLength) appendSafeText(container, span.surface.slice(-suffixLength));
    lastIndex = span.end;
  }
  if (lastIndex < text.length) appendSafeText(container, text.slice(lastIndex));
}

function appendSafeText(container: HTMLElement, string: string): void {
  if (!string) return;
  if (typeof document.createTextNode === "function") {
    appendChildNode(container, document.createTextNode(string));
  } else {
    appendChildNode(container, string);
  }
}

function appendChildNode(container: HTMLElement, nodeOrText: Node | string): void {
  if (typeof container.append === "function") {
    container.append(nodeOrText);
  } else if (typeof container.appendChild === "function" && typeof nodeOrText === "object" && nodeOrText !== null) {
    container.appendChild(nodeOrText);
  } else if (typeof nodeOrText === "string") {
    container.textContent = (container.textContent ?? "") + nodeOrText;
  }
}
