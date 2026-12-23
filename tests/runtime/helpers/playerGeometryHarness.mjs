import { prepareModuleGraph } from "./esm-test-loader.mjs";

export const screenshotPlayer = { left: 46, top: 290, width: 880, height: 495 };
export const screenshotControls = { left: 46, top: 737, width: 880, height: 48 };
export const screenshotSubtitle = { left: 200, top: 600, right: 700, bottom: 640, width: 500, height: 40 };

export async function geometryGraph(entry) {
  return prepareModuleGraph({
    modules: { consumer: entry },
    stubs: [
      {
        specifier: "vue",
        code: `
          export const ref = (value) => ({ value });
          export const shallowRef = ref;
          export const nextTick = () => Promise.resolve();
          export const h = (type, props, children) => ({ type, props, children });
          export const createApp = (component) => globalThis.renderApp(component);
        `,
      },
      {
        specifier: /\.vue$/,
        code: "export default {};",
      },
      {
        specifier: "i18next-vue",
        code: "export default {};",
      },
      {
        specifier: /(?:^|\/)i18n$/,
        code: `
          export const t = (key) => key;
          export const translator = { instance: { language: 'en', on() {}, off() {} } };
        `,
      },
      {
        specifier: /\/fonts$/,
        code: "export const loadSoftFonts = async () => {};",
      },
      {
        specifier: /\?(inline|url)$/,
        code: "export default '';",
      },
    ],
  });
}

/** 只实现定位与挂载消费的 DOM 表面；布局由每个渲染根的测量回调提供。 */
class GeometryElement {
  constructor(box = { left: 0, top: 0, width: 0, height: 0 }) {
    this.box = box;
    this.offsetWidth = box.width;
    this.offsetHeight = box.height;
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.clientLeft = 0;
    this.clientTop = 0;
    this.style = {};
    this.children = [];
    this.parentElement = null;
    this.isConnected = true;
    this.attributes = new Map();
    this.hidden = false;
  }

  get offsetParent() {
    return this.parentElement;
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  getBoundingClientRect() {
    return {
      ...this.box,
      right: this.box.left + this.box.width,
      bottom: this.box.top + this.box.height,
    };
  }

  append(...children) {
    for (const child of children) {
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }

  remove() {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }

  attachShadow() {
    this.shadow = new GeometryElement();
    return this.shadow;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  addEventListener() {}
  removeEventListener() {}
  querySelector() {
    return null;
  }

  focus() {}
}

export function geometryEnvironment({
  coordinateSpace = "player",
  playerBounds = screenshotPlayer,
  mountBounds = playerBounds,
  scaleX = 1,
  scaleY = 1,
} = {}) {
  const mount = new GeometryElement(mountBounds);
  mount.offsetWidth = mountBounds.width / scaleX;
  mount.offsetHeight = mountBounds.height / scaleY;
  const button = new GeometryElement({ left: 820, top: 745, width: 32, height: 32 });
  const apps = [];
  const document = {
    createElement: () => new GeometryElement(),
    addEventListener() {},
    removeEventListener() {},
  };
  const heights = { std: 270, compact: 220, min: 158, bar: 64, tiny: 32 };
  const adapter = {
    geometry: {
      coordinateSpace,
      getMountTarget: () => mount,
      getFrame: () => ({
        frame: { left: 0, top: 0, width: mount.offsetWidth, height: mount.offsetHeight },
        playerBounds,
        controlsBounds: screenshotControls,
        controlsVisible: true,
      }),
      observe: () => () => {},
    },
    controls: {
      getAnchor: () => button,
      observe: () => () => {},
    },
  };

  // 渲染端口只提供测量与 props；选档与坐标换算仍来自真实消费者。
  function renderApp(component) {
    const app = {
      props: () => component.render().children.default().props,
      use: () => app,
      mount(root) {
        app.root = root;
        const panel = new GeometryElement();
        panel.getBoundingClientRect = () => ({
          left: 0,
          top: 0,
          width: 320,
          height: heights[app.props().density] ?? 0,
        });
        root.append(panel);
        apps.push(app);
        return app;
      },
      unmount() {},
    };
    return app;
  }

  return {
    adapter,
    mount,
    button,
    apps,
    globals: {
      document,
      window: {
        addEventListener() {},
        removeEventListener() {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame() {},
      },
      chrome: { runtime: { getURL: () => "chrome-extension://geometry/" } },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      renderApp,
    },
  };
}
