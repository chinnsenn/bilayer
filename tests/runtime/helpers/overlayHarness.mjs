import { afterEach, beforeEach, vi } from "vitest";
import { prepareModuleGraph } from "./esm-test-loader.mjs";

// ===== 真实时钟与全局隔离：保留异步时序，仅回收用例遗留的任务 =====
const originalGlobals = Object.getOwnPropertyDescriptors(globalThis);
const pendingTimeouts = new Set();
const pendingIntervals = new Set();
const pendingImmediates = new Set();
const nativeTimers = { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate };

function installTrackedTimers() {
  vi.stubGlobal("setTimeout", (callback, delay, ...args) => {
    const timer = nativeTimers.setTimeout(() => {
      pendingTimeouts.delete(timer);
      callback(...args);
    }, delay);
    pendingTimeouts.add(timer);
    return timer;
  });
  vi.stubGlobal("clearTimeout", (timer) => { pendingTimeouts.delete(timer); nativeTimers.clearTimeout(timer); });
  vi.stubGlobal("setInterval", (callback, delay, ...args) => {
    const timer = nativeTimers.setInterval(callback, delay, ...args);
    pendingIntervals.add(timer);
    return timer;
  });
  vi.stubGlobal("clearInterval", (timer) => { pendingIntervals.delete(timer); nativeTimers.clearInterval(timer); });
  vi.stubGlobal("setImmediate", (callback, ...args) => {
    const timer = nativeTimers.setImmediate(() => {
      pendingImmediates.delete(timer);
      callback(...args);
    });
    pendingImmediates.add(timer);
    return timer;
  });
  vi.stubGlobal("clearImmediate", (timer) => { pendingImmediates.delete(timer); nativeTimers.clearImmediate(timer); });
}

installTrackedTimers();
beforeEach(installTrackedTimers);
afterEach(() => {
  for (const timer of pendingTimeouts) nativeTimers.clearTimeout(timer);
  for (const timer of pendingIntervals) nativeTimers.clearInterval(timer);
  for (const timer of pendingImmediates) nativeTimers.clearImmediate(timer);
  pendingTimeouts.clear();
  pendingIntervals.clear();
  pendingImmediates.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const key of Reflect.ownKeys(globalThis)) {
    if (!Object.hasOwn(originalGlobals, key)) Reflect.deleteProperty(globalThis, key);
  }
  Object.defineProperties(globalThis, originalGlobals);
});

const OVERLAY_MODULE = new URL("../../../extension/src/content/overlay.ts", import.meta.url);
// 两个入口共用同一真实模块图；"absent" 只把 subtitlePosition 换成测量不可用的替身，
// 以保留「拿不到盒高换算时退回 CSS 百分比」这条可观察行为（真实 ESM 图里该模块总是存在）。
const overlayGraphs = {
  real: await prepareModuleGraph({ modules: { overlay: OVERLAY_MODULE } }),
  absent: await prepareModuleGraph({
    modules: { overlay: OVERLAY_MODULE },
    stubs: [{ specifier: "./subtitlePosition", code: "export function rectFromCenter() { return null; }" }]
  })
};

export function createOverlay({
  coordinateSpace = "viewport",
  getMountTarget,
  getMountFrame,
  positionModule = "real"
} = {}) {
  function fakeElement(tag) {
    const listeners = new Map();
    return {
      tagName: String(tag).toUpperCase(),
      className: "",
      textContent: "",
      children: [],
      hidden: false,
      parentElement: null,
      style: {},
      dataset: {},
      rect: null,
      captured: new Set(),
      setAttribute(name, value) { this[name] = String(value); },
      getAttribute(name) { return this[name] ?? null; },
      removeAttribute(name) { delete this[name]; },
      append(...nodes) {
        for (const node of nodes) {
          if (typeof node === "string") {
            this.textContent += node;
          } else {
            node.parentElement = this;
            this.children.push(node);
            this.textContent += (node.textContent ?? "");
          }
        }
      },
      addEventListener(type, listener) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(listener);
      },
      removeEventListener(type, listener) {
        listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== listener));
      },
      dispatch(type, event = {}) {
        for (const listener of [...(listeners.get(type) ?? [])]) {
          listener({
            type, target: this, currentTarget: this,
            preventDefault() {}, stopPropagation() {},
            ...event
          });
        }
      },
      setPointerCapture(id) { this.captured.add(id); },
      hasPointerCapture(id) { return this.captured.has(id); },
      releasePointerCapture(id) { this.captured.delete(id); },
      getBoundingClientRect() {
        return this.rect ?? { left: 0, top: 0, width: 0, height: 0 };
      },
      focus() { document.activeElement = this; }
    };
  }
  const container = () => {
    const element = fakeElement("div");
    element.className = "subtitle";
    element.hidden = true;
    element.replacements = 0;
    element.replaceChildren = function replaceChildren(...nodes) {
      this.children = [];
      for (const node of nodes) {
        if (node && typeof node === "object") node.parentElement = this;
        this.children.push(node);
      }
      this.replacements++;
    };
    return element;
  };
  const primary = container();
  const secondary = container();
  const editLayer = fakeElement("div");
  editLayer.hidden = true;
  const editBand = fakeElement("div");
  editBand.hidden = true;
  const editReadout = fakeElement("div");
  editReadout.hidden = true;
  const editMeta = fakeElement("div");
  editMeta.hidden = true;
  const editDone = fakeElement("button");
  editDone.hidden = true;
  const editHud = fakeElement("div");
  editHud.hidden = true;
  const editHudRolePrimary = fakeElement("button");
  const editHudRoleSecondary = fakeElement("button");
  const editHudSizeStepper = fakeElement("div");
  const editHudSizeDec = fakeElement("button");
  const editHudSizeInc = fakeElement("button");
  const editHudSizeValue = fakeElement("span");
  const editHudWidthValue = fakeElement("span");
  const editHudMore = fakeElement("button");
  editHudMore.hidden = true;
  const editAffordance = fakeElement("button");
  editAffordance.hidden = true;
  const grips = {};
  for (const grip of ["size-top", "size-bottom", "width-left", "width-right"]) {
    grips[grip] = fakeElement("div");
    grips[grip].dataset.grip = grip;
    grips[grip].hidden = true;
  }
  const editNodes = new Map([
    [".edit-layer", editLayer],
    [".edit-band", editBand],
    [".edit-readout", editReadout],
    [".edit-meta", editMeta],
    [".edit-hud", editHud],
    ['[data-hud="role-primary"]', editHudRolePrimary],
    ['[data-hud="role-secondary"]', editHudRoleSecondary],
    ['[data-hud="size-stepper"]', editHudSizeStepper],
    ['[data-hud="size-dec"]', editHudSizeDec],
    ['[data-hud="size-inc"]', editHudSizeInc],
    ['[data-hud="size-value"]', editHudSizeValue],
    ['[data-hud="width-value"]', editHudWidthValue],
    ['[data-hud="more"]', editHudMore],
    [".edit-done", editDone],
    [".edit-affordance", editAffordance],
    ...Object.entries(grips).map(([grip, element]) => [`[data-grip="${grip}"]`, element])
  ]);
  const root = {
    set innerHTML(html) { this.html = html; },
    querySelector(selector) {
      if (editNodes.has(selector)) return editNodes.get(selector);
      return selector.includes("primary") ? primary : secondary;
    }
  };
  let host;
  let now = 0;
  let timerId = 0;
  const timers = [];
  const clock = {
    advance(ms) {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now).sort((a, b) => a.at - b.at);
      for (const timer of due) {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
        timer.fn();
      }
    }
  };
  const documentListeners = new Map();
  const document = {
    activeElement: null,
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      documentListeners.set(type, (documentListeners.get(type) ?? []).filter((item) => item !== listener));
    },
    dispatch(type, event = {}) {
      for (const listener of [...(documentListeners.get(type) ?? [])]) {
        listener({ type, target: this, preventDefault() {}, stopPropagation() {}, ...event });
      }
    },
    createElement(tag) {
      if (host) return fakeElement(tag);
      host = {
        id: "",
        parentNode: null,
        style: {
          setProperty(key, value) { this[key] = value; },
          removeProperty(key) { delete this[key]; }
        },
        dataset: {},
        isConnected: false,
        remove() {
          this.parentNode?.removeChild?.(this);
        },
        attachShadow() { return root; },
        focus() { document.activeElement = this; }
      };
      return host;
    },
    documentElement: {
      append(node) { node.parentNode = this; node.isConnected = true; },
      removeChild(node) { if (node.parentNode === this) { node.parentNode = null; node.isConnected = false; } }
    }
  };
  const documentElement = document.documentElement;
  const windowListeners = new Map();
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout(fn, delay) {
      timerId += 1;
      timers.push({ id: timerId, fn, at: now + delay });
      return timerId;
    },
    clearTimeout(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      windowListeners.set(type, (windowListeners.get(type) ?? []).filter((item) => item !== listener));
    },
    dispatch(type, event = {}) {
      for (const listener of [...(windowListeners.get(type) ?? [])]) {
        listener({ type, preventDefault() {}, stopPropagation() {}, ...event });
      }
    }
  };
  const { modules } = overlayGraphs[positionModule].run({ window, document });
  return {
    document,
    overlay: modules.overlay.createSubtitleOverlay({ coordinateSpace, getMountTarget, getMountFrame }),
    primary, secondary, host, root, clock, documentElement, window,
    edit: {
      layer: editLayer, band: editBand, readout: editReadout, meta: editMeta, done: editDone,
      hud: editHud, rolePrimary: editHudRolePrimary, roleSecondary: editHudRoleSecondary,
      sizeStepper: editHudSizeStepper, sizeDec: editHudSizeDec, sizeInc: editHudSizeInc,
      sizeValue: editHudSizeValue, widthValue: editHudWidthValue, more: editHudMore,
      grips, affordance: editAffordance,
    }
  };
}
