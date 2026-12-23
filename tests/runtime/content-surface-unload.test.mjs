import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { openSurfaces } from "./helpers/contentSurfaces.mjs";

const opened = [];
afterEach(() => {
  for (const page of opened.splice(0)) page.dispose();
});

async function surface(options = {}) {
  const p = await openSurfaces(options);
  opened.push(p);
  return p;
}

// 引导状态：未看过入口提示时才会挂出真实提示宿主，看过时只剩 glyph / 面板 / 覆盖层。
const UNSEEN = {
  entrySeen: false,
  settingsSeen: false,
  panelSeen: false,
  aiDemandSeen: false,
  aiPromptCount: 0,
};
const SEEN = { entrySeen: true, settingsSeen: true, panelSeen: true, aiDemandSeen: true, aiPromptCount: 0 };

/** 页面上每一处 Bilayer UI 的宿主 id：全部消失才算真的卸载。 */
const SURFACE_IDS = [
  "bilayer-player-settings-slot",
  "bilayer-player-settings-button",
  "bilayer-host",
  "bilayer-playback-prompt",
  "bilayer-player-quick-menu-portal",
];

function present(p) {
  return SURFACE_IDS.filter((id) => p.byId(id));
}

test.each([
  ["youtube", "https://www.youtube.com/watch?v=abcdefghijk", "bilayer-youtube-native-hide-style"],
  ["netflix", "https://www.netflix.com/watch/42", "bilayer-native-hide-style"],
])("%s takes over captions only when its real overlay is mounted, including paused geometry changes", async (siteId, href, styleId) => {
  const p = await surface({ siteId, href, nativeMenu: false, playback: true });
  const subtitle = () => p.byId("bilayer-host")?.shadowRoot.querySelector('[data-role="primary"]').textContent;
  const resize = async (width) => {
    Object.assign(p.player.rect, { width, right: width });
    for (const notify of p.window.listeners.get("resize") ?? []) notify();
    await p.settle();
  };
  assert.equal(p.video.paused, true);
  assert.equal(p.byId("bilayer-host"), null);
  assert.equal(p.byId(styleId), null, "zero width preserves native rendering even after the body loads");

  await resize(800);
  const host = p.byId("bilayer-host");
  const nativeStyle = p.byId(styleId);
  assert.equal(subtitle(), "Replacement");
  assert.ok(nativeStyle?.textContent.includes("visibility"));
  host.remove();
  p.video.dispatchEvent("timeupdate");
  assert.equal(p.byId("bilayer-host"), host);
  assert.equal(p.byId(styleId), nativeStyle);

  await resize(0);
  assert.equal(p.byId("bilayer-host"), null);
  assert.equal(p.byId(styleId), null);
  await resize(800);
  assert.equal(p.byId("bilayer-host"), host);
  assert.equal(subtitle(), "Replacement");
  assert.ok(p.byId(styleId));
  p.video.currentTime = 3;
  p.video.dispatchEvent("seeked");
  assert.equal(subtitle(), "");
  assert.equal(p.byId(styleId), null);
  p.video.currentTime = 1;
  p.video.dispatchEvent("seeked");
  assert.equal(subtitle(), "Replacement");
  assert.ok(p.byId(styleId));

  const { geometries } = p.captureLate();
  p.dispose();
  assert.ok(geometries.length > 0);
  for (const notify of geometries) notify();
  assert.equal(p.byId("bilayer-host"), null);
  assert.equal(p.byId(styleId), null);
});

/** 引导状态由用例决定：未看过入口提示时才会挂出真实提示宿主。 */
function guidanceReply(guidance) {
  return (message, callback) => {
    if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") return callback({ ok: true, granted: true });
    if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: { ...guidance } });
    if (message.type === "BILAYER_MARK_GUIDANCE") return callback({ ok: true, guidance: { ...SEEN } });
    return callback({ ok: true });
  };
}

test("a vanished runtime id removes the real glyph, panel, overlay and prompt", async () => {
  const p = await surface({ nativeMenu: false, guidance: UNSEEN, sendMessage: guidanceReply(UNSEEN) });
  p.tick();
  await p.settle();
  p.openMenu();
  await p.settle();
  assert.deepEqual(
    present(p).sort(),
    [...SURFACE_IDS].sort(),
    "失效前五处真实 UI 都在页面里",
  );
  assert.equal(p.byId("bilayer-player-quick-menu-portal").style.visibility, "visible");

  // 扩展被重装：runtime.id 消失，下一次既有 storage 订阅触发的往返即判失效。
  delete p.runtime.id;
  p.storageChange({ providers: [] });
  await p.settle();

  assert.deepEqual(present(p), [], "页面里不再有 Bilayer 节点");
});

test("a vanished runtime id also removes the injected native column", async () => {
  const p = await surface({ nativeMenu: true, guidance: SEEN, sendMessage: guidanceReply(SEEN) });
  await p.settle();
  assert.notEqual(p.byId("native-subtitle-column"), null, "原生列已注入");

  delete p.runtime.id;
  p.tick();
  await p.settle();

  assert.equal(p.byId("native-subtitle-column"), null, "原生列随失效撤掉");
  assert.deepEqual(present(p), []);
});

test("after invalidation the same user actions send nothing and no late callback remounts UI", async () => {
  const p = await surface({ nativeMenu: false, guidance: SEEN, sendMessage: guidanceReply(SEEN) });
  p.openMenu();
  await p.settle();
  // 卸载前抓下页面侧已排队的轨道 / 几何回调与面板设置按钮：卸载会退订，这些引用仍在手上。
  const late = p.captureLate();
  const before = p.sends.length;
  assert.ok(late.reports.length > 0, "卸载前确实订阅了轨道报告");
  assert.ok(late.geometries.length > 0, "卸载前确实订阅了几何信号");
  assert.ok(late.settingsClicks.length > 0, "卸载前抓到了面板设置入口的监听器");

  delete p.runtime.id;
  p.tick();
  await p.settle();
  assert.deepEqual(p.subscriptionCounts(), { reports: 0, geometries: 0 }, "卸载真的退订了");
  assert.equal(p.sends.length, before, "失效判定本身不发消息");

  // 卸载后显式投递这些迟到动作：它们必须真的执行过，否则下面的断言只是空跑。
  const ran = p.deliverLate();
  p.openMenu();
  p.tick();
  await p.settle();

  assert.ok(ran >= 3, `迟到动作确实被调用（实际 ${ran} 次）`);
  assert.equal(p.sends.length, before, "失效后用户操作与迟到回调都不再发消息");
  assert.deepEqual(present(p), [], "迟到回调不得把任何节点挂回页面");
});

test("a direct settings request from the open panel unloads every surface once the context dies", async () => {
  const p = await surface({
    nativeMenu: false,
    guidance: SEEN,
    sendMessage(message, callback, runtime) {
      if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") return callback({ ok: true, granted: true });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: { ...SEEN } });
      if (message.type === "BILAYER_OPEN_SETTINGS_DRAWER") {
        // 用户点“详细设置”的这一刻扩展已被重装：这次往返带回失效上下文。
        delete runtime.id;
        runtime.lastError = { message: "Extension context invalidated." };
        return callback(undefined);
      }
      return callback({ ok: true });
    },
  });
  p.openMenu();
  await p.settle();
  assert.notEqual(p.byId("bilayer-player-quick-menu-portal"), null, "面板已打开");
  // 卸载前抓下已排队的轨道 / 几何回调与面板设置入口：卸载后要显式投递它们。
  const late = p.captureLate();

  p.clickPanelSettings();
  await p.settle();

  assert.deepEqual(present(p), [], "详细设置往返探到失效后整层卸载");
  const sends = p.sends.length;
  const ran = p.deliverLate();
  p.openMenu();
  p.tick();
  await p.settle();
  assert.ok(ran >= 3, `卸载后的迟到动作确实被调用（实际 ${ran} 次）`);
  assert.equal(p.sends.length, sends, "卸载后的相同操作不再发消息");
  assert.deepEqual(present(p), []);
});

test("a rejected settings promise unloads the surfaces just like a callback error", async () => {
  // Firefox 的 sendMessage 返回 Promise：拒绝同样必须走同一条卸载路径。
  const p = await surface({
    nativeMenu: false,
    guidance: SEEN,
    sendMessage(message, callback, runtime) {
      if (message.type === "BILAYER_GET_CONTENT_SITE_ACCESS") return callback({ ok: true, granted: true });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: { ...SEEN } });
      if (message.type === "BILAYER_OPEN_SETTINGS_DRAWER") {
        delete runtime.id;
        return Promise.reject(new Error("Invalid extension context"));
      }
      return callback({ ok: true });
    },
  });
  p.openMenu();
  await p.settle();
  const late = p.captureLate();
  p.clickPanelSettings();
  await p.settle();

  assert.deepEqual(present(p), [], "Promise 拒绝探到失效后同样整层卸载");
  assert.ok(late.reports.length > 0 && late.geometries.length > 0, "卸载前确实拿到了迟到回调");
  assert.ok(late.settingsClicks.length > 0, "卸载前确实拿到了面板设置监听器");
  const sends = p.sends.length;
  const ran = p.deliverLate();
  p.openMenu();
  p.tick();
  await p.settle();
  assert.ok(ran >= 1, `卸载后的迟到动作确实被调用（实际 ${ran} 次）`);
  assert.equal(p.sends.length, sends, "卸载后的相同操作不再发消息");
});
