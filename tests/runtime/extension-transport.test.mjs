import { readFileSync } from "node:fs";
import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../cases/youtube/captions.json", import.meta.url), "utf8"));
const graph = await prepareModuleGraph({
  modules: {
    registry: new URL("../../extension/src/siteRegistry.ts", import.meta.url),
    adapter: new URL("../../extension/src/content/youtubeAdapter.ts", import.meta.url),
    transport: new URL("../../extension/src/content/extensionTransport.ts", import.meta.url),
  },
});

/** 一次播放页 + 受控定时器；轨道查询按桥协议在微任务里回包。 */
function makePage(sendMessage) {
  const listeners = new Map();
  const posted = [];
  const timers = new Map();
  let sequence = 0;
  const pageWindow = {
    location: new URL(`https://www.youtube.com/watch?v=${fixture.videoId}`),
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) listeners.delete(type);
    },
    postMessage(message, origin) {
      posted.push({ message, origin });
      if (message.type !== "query-youtube-caption-tracks") return;
      const requestId = message.requestId;
      queueMicrotask(() => {
        listeners.get("message")?.({
          source: pageWindow,
          origin: pageWindow.location.origin,
          data: {
            source: "bilayer-bridge",
            type: "youtube-caption-tracks",
            payload: {
              source: "youtube-player",
              requestId,
              videoId: fixture.videoId,
              reportedTrackCount: fixture.captionTracks.length,
              captionTracks: fixture.captionTracks,
              translationLanguages: [],
            },
          },
        });
      });
    },
  };
  const pageDocument = {
    documentElement: { append() { throw new Error("YouTube MAIN bridge must not use DOM script injection"); } },
    head: null,
    createElement() { throw new Error("YouTube MAIN bridge must not use DOM script injection"); },
    querySelector() { return null; },
  };
  const runtime = { runtime: { id: "extension-id", lastError: null, sendMessage } };
  return {
    pageWindow,
    pageDocument,
    runtime,
    posted,
    trackQueries: () => posted.filter((item) => item.message.type === "query-youtube-caption-tracks"),
    fireTimers() {
      const callbacks = [...timers.values()];
      timers.clear();
      for (const callback of callbacks) callback();
    },
    async flush() {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    },
    adapter(modules, lifecycle = { disposed: () => false, lost() {} }) {
      const guarded = modules.transport.createGuardedRuntime(runtime, lifecycle);
      return modules.adapter.createYouTubeAdapter({
        runtime: guarded,
        registry: modules.registry,
        pageWindow,
        pageDocument,
      });
    },
    globals: {
      window: pageWindow,
      document: pageDocument,
      setTimeout: (callback) => {
        sequence += 1;
        timers.set(sequence, callback);
        return sequence;
      },
      clearTimeout: (id) => timers.delete(id),
    },
  };
}

test("a promise-only runtime acknowledgement installs the bridge through the guarded facade", async () => {
  const lost = [];
  const page = makePage(() => Promise.resolve({ ok: true, videoId: fixture.videoId }));
  const modules = graph.run(page.globals).modules;
  const adapter = page.adapter(modules, { disposed: () => false, lost: () => lost.push("lost") });

  const install = adapter.injectBridge();
  await page.flush();
  // 若成功响应没有回传，桥安装会一直等到截止；先推进截止再断言，避免用例挂住。
  page.fireTimers();
  await page.flush();
  const ready = await install;

  assert.equal(ready, true, "Promise 成功回包必须让桥安装成功");
  assert.equal(page.trackQueries().length, 1, "桥安装成功后查询一次当前轨道");
  assert.deepEqual(lost, [], "成功往返不是失效");
  adapter.dispose();
});

test("a callback-only runtime still settles through the facade", async () => {
  const page = makePage((message, callback) => {
    callback?.({ ok: true, videoId: message.videoId });
  });
  const modules = graph.run(page.globals).modules;
  const adapter = page.adapter(modules);

  const ready = await adapter.injectBridge();
  assert.equal(ready, true, "只有回调的浏览器同样能完成桥安装");
  assert.equal(page.trackQueries().length, 1);
  adapter.dispose();
});

test("a runtime that answers on both channels settles the round trip exactly once", async () => {
  let callbacks = 0;
  const page = makePage((message, callback) => {
    callback?.({ ok: true, videoId: fixture.videoId });
    return Promise.resolve({ ok: false, errorCode: "duplicate" });
  });
  const modules = graph.run(page.globals).modules;
  const guarded = modules.transport.createGuardedRuntime(page.runtime, {
    disposed: () => false,
    lost() {},
  });

  const response = await new Promise((resolve) => {
    guarded.runtime.sendMessage({ type: "BILAYER_INSTALL_YOUTUBE_BRIDGE", videoId: fixture.videoId }, (value) => {
      callbacks += 1;
      resolve(value);
    });
  });
  await page.flush();

  assert.equal(callbacks, 1, "回调与 Promise 不得各自结算一次");
  assert.deepEqual(response, { ok: true, videoId: fixture.videoId }, "先到的回调结果胜出");
});

test("an invalidated promise rejection still notifies the lifecycle", async () => {
  const lost = [];
  const page = makePage(() => Promise.reject(new Error("Extension context invalidated.")));
  const modules = graph.run(page.globals).modules;
  const guarded = modules.transport.createGuardedRuntime(page.runtime, {
    disposed: () => false,
    lost: () => lost.push("lost"),
  });

  const response = await new Promise((resolve) => {
    guarded.runtime.sendMessage({ type: "BILAYER_INSTALL_YOUTUBE_BRIDGE" }, resolve);
  });
  await page.flush();

  assert.equal(response, undefined, "失效往返不给回包");
  assert.deepEqual(lost, ["lost"], "失效拒绝仍走同一条卸载通知");
});
