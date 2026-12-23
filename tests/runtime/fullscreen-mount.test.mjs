import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const fullscreenMount = await prepareModuleGraph({
  modules: { mount: new URL("../../extension/src/content/fullscreenMount.ts", import.meta.url) }
});

function createHarness() {
  const listeners = new Map();
  const mountRoot = () => ({
    append(node) {
      node.parentNode?.removeChild?.(node);
      node.parentNode = this;
      node.isConnected = true;
    },
    removeChild(node) {
      if (node.parentNode === this) node.parentNode = null;
    }
  });
  const documentElement = mountRoot();
  const document = {
    documentElement,
    fullscreenElement: null,
    webkitFullscreenElement: null,
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); }
  };
  const { modules } = fullscreenMount.run({ document });
  return { mount: modules.mount, document, documentElement, listeners, mountRoot };
}

test("mount resolver preserves document defaults and returns to the adapter root after fullscreen", () => {
  const harness = createHarness();
  const playerRoot = harness.mountRoot();
  const fullscreenRoot = harness.mountRoot();
  fullscreenRoot.tagName = "DIV";
  const videoElement = { tagName: "VIDEO" };
  const supportsFullscreenTarget = (target) => String(target?.tagName ?? "").toLowerCase() !== "video";
  const host = { parentNode: null, isConnected: false };

  assert.equal(harness.mount.pickMountTarget(), harness.documentElement);
  assert.equal(harness.mount.pickMountTarget(() => playerRoot), playerRoot);
  assert.equal(harness.mount.pickMountTarget(() => playerRoot, supportsFullscreenTarget), playerRoot,
    "an actual video element falls back to its positioned adapter root");
  assert.equal(harness.mount.pickMountTarget(() => null), null,
    "an explicit missing player root never falls back to the page viewport");

  playerRoot.append(host);
  harness.mount.installFullscreenHostManagement(host, () => playerRoot, supportsFullscreenTarget);
  const handler = harness.listeners.get("fullscreenchange");
  assert.equal(typeof handler, "function");

  harness.document.webkitFullscreenElement = videoElement;
  handler();
  assert.equal(host.parentNode, playerRoot, "the host is never appended to the video replacement element");

  harness.document.webkitFullscreenElement = fullscreenRoot;
  handler();
  assert.equal(host.parentNode, fullscreenRoot);

  harness.document.webkitFullscreenElement = null;
  handler();
  assert.equal(host.parentNode, playerRoot);
});

test("document fullscreen changes notify on entry and exit even if an ancestor owns fullscreen", () => {
  const { mount, document, listeners, mountRoot } = createHarness();
  const player = mountRoot();
  let calls = 0;
  const unbind = mount.bindFullscreenChange(document, () => { calls++; });
  document.fullscreenElement = player;
  listeners.get("fullscreenchange")();
  listeners.get("webkitfullscreenchange")();
  assert.equal(calls, 1);
  document.fullscreenElement = null;
  listeners.get("fullscreenchange")();
  assert.equal(calls, 2);
  document.webkitFullscreenElement = player;
  listeners.get("webkitfullscreenchange")();
  assert.equal(calls, 3);
  unbind();
  assert.equal(listeners.size, 0);
});
