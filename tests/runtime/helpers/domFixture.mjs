
const SVG_NS = "http://www.w3.org/2000/svg";

/** 只支持本仓库用到的选择器形状：#id、tag、.class、[attr]、[attr="v"]，逗号分隔取或。 */
function matchesSelector(node, selector) {
  return selector
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => matchesSimple(node, part));
}

function matchesSimple(node, selector) {
  if (selector === ":focus-visible") return node.ownerDocument?.activeElement === node;
  let rest = selector;
  const attribute = /\[([a-zA-Z-]+)(?:="([^"]*)")?\]$/.exec(rest);
  if (attribute) {
    rest = rest.slice(0, attribute.index);
    const value = node.getAttribute(attribute[1]);
    if (attribute[2] === undefined ? value === null : value !== attribute[2]) return false;
  }
  const id = /#([\w-]+)$/.exec(rest);
  if (id) {
    rest = rest.slice(0, id.index);
    if (node.id !== id[1]) return false;
  }
  const className = /\.([\w-]+)$/.exec(rest);
  if (className) {
    rest = rest.slice(0, className.index);
    if (!node.classList.contains(className[1])) return false;
  }
  return !rest || rest.toLowerCase() === node.tagName.toLowerCase();
}

class FakeClassList {
  constructor(node) {
    this.node = node;
  }
  get value() {
    return this.node.getAttribute("class") ?? "";
  }
  contains(name) {
    return this.value.split(/\s+/).includes(name);
  }
  add(...names) {
    const next = new Set([...this.value.split(/\s+/).filter(Boolean), ...names]);
    this.node.setAttribute("class", [...next].join(" "));
  }
  remove(...names) {
    const next = this.value.split(/\s+/).filter((name) => name && !names.includes(name));
    this.node.setAttribute("class", next.join(" "));
  }
}

class FakeNode {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.parentElement = null;
    this.hidden = false;
    this.nodeType = 1;
    this._text = "";
    this._style = {};
    this.classList = new FakeClassList(this);
    this.style = new Proxy(this._style, {
      get: (target, key) => {
        if (key === "setProperty") {
          return (name, value) => {
            target[name] = value;
          };
        }
        if (key === "getPropertyValue") return (name) => target[name] ?? "";
        if (key === "removeProperty") {
          return (name) => {
            delete target[name];
          };
        }
        if (key === "cssText") return target.cssText ?? "";
        return target[key] ?? "";
      },
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    });
  }

  get id() {
    return this.getAttribute("id") ?? "";
  }
  set id(value) {
    this.setAttribute("id", value);
  }
  get className() {
    return this.getAttribute("class") ?? "";
  }
  set className(value) {
    this.setAttribute("class", value);
  }
  get childNodes() {
    return this.children;
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  get firstElementChild() {
    return this.children.find((node) => node.nodeType === 1) ?? null;
  }
  get lastElementChild() {
    return [...this.children].reverse().find((node) => node.nodeType === 1) ?? null;
  }
  get textContent() {
    if (this.nodeType === 3) return this._text;
    // 注释节点（nodeType 8）是 Vue 的 v-if 占位，不属于可读文本。
    return this.children.filter((child) => child.nodeType !== 8).map((child) => child.textContent).join("");
  }
  set textContent(value) {
    if (this.nodeType === 3) {
      this._text = String(value);
      return;
    }
    this.children = [];
    const text = String(value);
    if (text) this.children.push(new FakeText(text, this.ownerDocument, this));
  }
  get parentNode() {
    return this.parentElement;
  }
  get isConnected() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.ownerDocument?.documentElement;
  }
  get nextElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    const index = siblings.indexOf(this);
    return siblings.slice(index + 1).find((node) => node.nodeType === 1) ?? null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "class") this._classCache = null;
    if (name.startsWith("data-")) this.dataset[name.slice(5)] = String(value);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }

  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  appendChild(node) {
    return this.insertBefore(node, null);
  }
  insertBefore(node, before) {
    const child = typeof node === "string" ? new FakeText(node, this.ownerDocument, this) : node;
    if (child.parentElement) child.parentElement.removeChild(child);
    const index = before ? this.children.indexOf(before) : -1;
    if (before && index < 0) throw new Error("insertBefore target is not a child");
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    child.parentElement = this;
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  remove() {
    this.parentElement?.removeChild(this);
  }

  attachShadow() {
    this.shadowRoot = new FakeShadowRoot(this);
    return this.shadowRoot;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }
  querySelector(selector) {
    return this.descendants().find((node) => node.nodeType === 1 && matchesSelector(node, selector)) ?? null;
  }
  querySelectorAll(selector) {
    return this.descendants().filter((node) => node.nodeType === 1 && matchesSelector(node, selector));
  }
  descendants() {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  contains(node) {
    return node === this || this.descendants().includes(node);
  }

  getBoundingClientRect() {
    return this.rect ?? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 };
  }
  get offsetWidth() {
    return this.getBoundingClientRect().width;
  }
  get offsetHeight() {
    return this.getBoundingClientRect().height;
  }
  get clientWidth() {
    return this.getBoundingClientRect().width;
  }
  get clientHeight() {
    return this.getBoundingClientRect().height;
  }
  get offsetParent() {
    return this.parentElement;
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }

  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  removeEventListener(type, callback) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== callback));
  }
  dispatchEvent(event) {
    const payload = typeof event === "string"
      ? {
        type: event,
        key: "",
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
      }
      : event;
    payload.target = payload.target ?? this;
    for (const listener of this.listeners.get(payload.type) ?? []) listener(payload);
    return true;
  }
}

class FakeText extends FakeNode {
  constructor(text, ownerDocument, parent) {
    super("#text", ownerDocument);
    this.nodeType = 3;
    this._text = text;
    this.parentElement = parent;
  }
}

/** closed ShadowRoot 无法从宿主查询：这里按 overlay 模板里的选择器造出对应容器。 */
class FakeShadowRoot extends FakeNode {
  constructor(host) {
    super("#shadow-root", host.ownerDocument);
    this.host = host;
    this.nodeType = 11;
    this._containers = new Map();
  }
  set innerHTML(html) {
    this._html = html;
    this.children = [];
    this._containers.clear();
    for (const role of ["primary", "secondary"]) {
      const container = new FakeNode("div", this.ownerDocument);
      container.setAttribute("data-role", role);
      container.parentElement = this;
      this._containers.set(`[data-role="${role}"]`, container);
      this.children.push(container);
    }
    const notice = new FakeNode("div", this.ownerDocument);
    notice.setAttribute("data-notice", "");
    notice.parentElement = this;
    this._containers.set("[data-notice]", notice);
    this.children.push(notice);
    // 原地调整层：真实模板里的固定节点，closed shadow root 只能由本夹具按选择器造出。
    const editLayer = new FakeNode("div", this.ownerDocument);
    editLayer.setAttribute("class", "edit-layer");
    editLayer.hidden = true;
    editLayer.parentElement = this;
    this.children.push(editLayer);
    this._containers.set(".edit-layer", editLayer);
    for (const [selector, className] of [
      [".edit-band", "edit-band"],
      [".edit-readout", "edit-readout"],
      [".edit-hud", "edit-hud"],
      [".edit-done", "edit-done"],
    ]) {
      const node = new FakeNode(className === "edit-done" ? "button" : "div", this.ownerDocument);
      node.setAttribute("class", className);
      node.hidden = true;
      node.parentElement = editLayer;
      editLayer.children.push(node);
      this._containers.set(selector, node);
    }
    const editHud = this._containers.get(".edit-hud");
    for (const [key, tag] of [
      ["role-primary", "button"],
      ["role-secondary", "button"],
      ["size-stepper", "div"],
      ["size-dec", "button"],
      ["size-inc", "button"],
      ["size-value", "span"],
      ["width-value", "span"],
      ["more", "button"],
    ]) {
      const node = new FakeNode(tag, this.ownerDocument);
      node.setAttribute("data-hud", key);
      node.parentElement = editHud;
      editHud.children.push(node);
      this._containers.set(`[data-hud="${key}"]`, node);
    }
    // 悬停外观入口：真实模板里位于 .affordance-layer 的按钮。
    const affordanceLayer = new FakeNode("div", this.ownerDocument);
    affordanceLayer.setAttribute("class", "affordance-layer");
    affordanceLayer.parentElement = this;
    this.children.push(affordanceLayer);
    const affordance = new FakeNode("button", this.ownerDocument);
    affordance.setAttribute("class", "edit-affordance");
    affordance.hidden = true;
    affordance.parentElement = affordanceLayer;
    affordanceLayer.children.push(affordance);
    this._containers.set(".edit-affordance", affordance);
    for (const grip of ["size-top", "size-bottom", "width-left", "width-right"]) {
      const node = new FakeNode("div", this.ownerDocument);
      node.setAttribute("class", "edit-grip");
      node.setAttribute("data-grip", grip);
      node.hidden = true;
      node.parentElement = editLayer;
      editLayer.children.push(node);
      this._containers.set(`[data-grip="${grip}"]`, node);
    }
  }
  get innerHTML() {
    return this._html ?? "";
  }
  querySelector(selector) {
    if (this._containers.has(selector)) return this._containers.get(selector);
    return super.querySelector(selector);
  }
  get isConnected() {
    return this.host.isConnected;
  }
}

/** Vue 运行时用 instanceof 判断容器命名空间与 patch 目标，固定装置因此导出自己的构造器。 */
export class DomElement extends FakeNode {}
export class DomText extends FakeText {}

export function createDom({ href = "https://www.netflix.com/watch/42" } = {}) {
  const document = {
    activeElement: null,
    fullscreenElement: null,
    hidden: false,
    listeners: new Map(),
    fonts: { add() {} },
  };
  document.documentElement = new DomElement("html", document);
  document.body = new DomElement("body", document);
  document.head = new DomElement("head", document);
  document.documentElement.appendChild(document.body);
  document.documentElement.appendChild(document.head);
  document.createElement = (tag) => new DomElement(tag, document);
  document.createElementNS = (_namespace, tag) => new DomElement(tag, document);
  document.createTextNode = (text) => new DomText(text, document, null);
  document.createComment = (text) => Object.assign(new DomText(text, document, null), { nodeType: 8 });
  document.querySelector = (selector) => document.documentElement.querySelector(selector);
  document.querySelectorAll = (selector) => document.documentElement.querySelectorAll(selector);
  document.getElementById = (id) => document.documentElement.querySelector(`#${id}`);
  document.addEventListener = (type, callback) => {
    if (!document.listeners.has(type)) document.listeners.set(type, []);
    document.listeners.get(type).push(callback);
  };
  document.removeEventListener = (type, callback) => {
    document.listeners.set(type, (document.listeners.get(type) ?? []).filter((item) => item !== callback));
  };
  const window = {
    location: { href, origin: new URL(href).origin },
    innerWidth: 1280,
    innerHeight: 720,
    listeners: new Map(),
    getComputedStyle: (node) => ({
      color: node?.computedColor ?? "#fff",
      getPropertyValue: () => "",
    }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, callback) {
      if (!window.listeners.has(type)) window.listeners.set(type, []);
      window.listeners.get(type).push(callback);
    },
    removeEventListener(type, callback) {
      window.listeners.set(type, (window.listeners.get(type) ?? []).filter((item) => item !== callback));
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  return {
    document,
    window,
    svgNamespace: SVG_NS,
    getById: (id) => document.getElementById(id),
    text: () => document.body.textContent,
    click: (node) => node.dispatchEvent("click"),
    fire: (node, type) => node.dispatchEvent(type),
    ids: () => document.documentElement.descendants()
      .filter((node) => node.nodeType === 1 && node.id)
      .map((node) => node.id),
  };
}
