import { test } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { DEFAULT_SETTINGS } from "../../extension/src/settingsDefaults";

const graph = await prepareModuleGraph({
  modules: { editor: new URL("../../extension/src/content/playerAppearanceEdit.ts", import.meta.url) },
});

const settings = { ...DEFAULT_SETTINGS, primaryCenterY: 67, secondaryCenterY: 79 };
const plain = (value) => JSON.parse(JSON.stringify(value));

async function settle() {
  for (let round = 0; round < 8; round++) await Promise.resolve();
}

class FakeVideo {
  constructor({ paused = false } = {}) {
    this.paused = paused;
    this.pauseCalls = 0;
    this.playCalls = 0;
    this.listeners = new Map();
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
  }
  emit(type) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
  pause() {
    this.pauseCalls += 1;
    this.paused = true;
    this.emit("pause");
  }
  play() {
    this.playCalls += 1;
    this.paused = false;
    this.emit("play");
    return Promise.resolve();
  }
}

function fakeMedia(video) {
  return {
    getVideo: () => video ?? null,
    observe(target, listener) {
      const onPlay = () => listener("play");
      const onPause = () => listener("pause");
      target.addEventListener("play", onPlay);
      target.addEventListener("pause", onPause);
      return () => {
        target.removeEventListener("play", onPlay);
        target.removeEventListener("pause", onPause);
      };
    },
  };
}

function harness({ response = { ok: true }, media, adoptWaitPause } = {}) {
  const calls = [];
  const sends = [];
  const notices = [];
  const published = [];
  const overlay = {
    mode: undefined,
    role: undefined,
    handler: null,
    cleared: 0,
    setEditMode(mode) { this.mode = mode; calls.push(["mode", mode]); },
    setEditRole(role) { this.role = role; calls.push(["role", role]); },
    clearEditDraft() { this.cleared++; calls.push(["clear"]); },
    setEditIntentHandler(handler) { this.handler = handler; calls.push(["handler", handler]); },
  };
  const { modules } = graph.run({});
  const editor = modules.editor.createPlayerAppearanceEdit({
    overlay,
    media,
    ...(adoptWaitPause ? { adoptWaitPause } : {}),
    getSettings: () => settings,
    send: async (message) => {
      sends.push(message);
      return typeof response === "function" ? response(message) : response;
    },
    text: (key) => key,
    notify: (message) => notices.push(message),
    clearNotice: () => calls.push(["clearNotice"]),
    publish: (state) => published.push(state),
  });
  return { editor, overlay, calls, sends, notices, published };
}

test("抽屉入口进入调整模式并从播放器选中行同步角色", () => {
  const { editor, overlay, published } = harness();
  editor.handle({ action: "enter", role: "secondary" });
  assert.equal(editor.active(), true);
  assert.equal(editor.role(), "secondary");
  assert.equal(overlay.mode.role, "secondary");
  assert.equal(overlay.handler !== null, true);
  assert.deepEqual(plain(overlay.mode.labels), {
    done: "appearanceEditDone",
    move: "appearanceEditMove",
    size: "appearanceEditSize",
    width: "appearanceEditWidth",
    band: "appearanceEditBand",
    positionReadout: "appearanceEditReadoutPosition",
    sizeReadout: "appearanceEditReadoutSize",
    widthReadout: "appearanceEditReadoutWidth",
    rolePrimary: "appearanceSubtitleFirst",
    roleSecondary: "appearanceSubtitleSecond",
    escHint: "appearanceEditEscHint",
    more: "playerMenuSettings",
  });
  assert.deepEqual(plain(published), [{ active: true, role: "secondary" }]);

  overlay.handler({ type: "select", role: "primary" });
  assert.equal(editor.role(), "primary");
  assert.equal(overlay.role, "primary");
  assert.deepEqual(plain(published.at(-1)), { active: true, role: "primary" });
  assert.deepEqual(plain(published), [
    { active: true, role: "secondary" },
    { active: true, role: "primary" },
  ]);
});

test("松手只发一次后台消息，两行间隔与步长在提交前夹好", async () => {
  const { editor, overlay, sends, notices, calls } = harness();
  editor.enter("primary");

  overlay.handler({ type: "commit", edit: { role: "primary", field: "CenterY", value: 95 } });
  overlay.handler({ type: "commit", edit: { role: "primary", field: "FontSize", value: 30.6 } });
  await settle();

  assert.equal(sends.length, 2, "两次松手各一条消息，拖动过程没有逐帧写入");
  assert.deepEqual(plain(sends[0]), {
    type: "BILAYER_APPLY_APPEARANCE",
    edit: { role: "primary", field: "CenterY", value: 71 },
  });
  assert.deepEqual(plain(sends[1]), {
    type: "BILAYER_APPLY_APPEARANCE",
    edit: { role: "primary", field: "FontSize", value: 31 },
  });
  assert.deepEqual(notices, []);
  assert.equal(overlay.cleared, 0, "成功路径保留草稿直到 storage 回推");
  assert.equal(calls.some(([name]) => name === "clearNotice"), true);
});

test("提交沿用拖动时传入的最小间距，不被兜底 8% 覆盖", async () => {
  const { editor, overlay, sends } = harness();
  editor.enter("primary");
  overlay.handler({ type: "commit", edit: { role: "primary", field: "CenterY", value: 95, minGapPercent: 6 } });
  await settle();
  assert.deepEqual(plain(sends[0]), {
    type: "BILAYER_APPLY_APPEARANCE",
    edit: { role: "primary", field: "CenterY", value: 73 },
  });
});

test("后台失败回滚到持久值并给出可见提示", async () => {
  const { editor, overlay, sends, notices } = harness({ response: { ok: false, errorCode: "storage_unavailable" } });
  editor.enter("primary");
  overlay.handler({ type: "commit", edit: { role: "primary", field: "MaxWidth", value: 92 } });
  await settle();

  assert.equal(sends.length, 1);
  assert.equal(overlay.cleared, 1);
  assert.deepEqual(notices, ["appearanceSaveFailed"]);
});

test("消息被拒（ok 缺失）同样回滚，不把拒绝当成功", async () => {
  const { editor, overlay, notices } = harness({ response: null });
  editor.enter("secondary");
  overlay.handler({ type: "commit", edit: { role: "secondary", field: "CenterY", value: 90 } });
  await settle();
  assert.equal(overlay.cleared, 1);
  assert.deepEqual(notices, ["appearanceSaveFailed"]);
});

test("退出清掉意图处理器与调整模式，非法角色动作被忽略", () => {
  const { editor, overlay, published } = harness();
  editor.handle({ action: "enter", role: "primary" });
  editor.handle({ action: "role", role: "tertiary" });
  assert.equal(editor.role(), "primary");
  editor.handle({ action: "exit" });
  assert.equal(editor.active(), false);
  assert.equal(overlay.mode, null);
  assert.equal(overlay.handler, null);
  assert.deepEqual(plain(published.at(-1)), { active: false, role: "primary" });
});

test("dispose 在调整中会撤掉 overlay 模式与处理器", () => {
  const { editor, overlay } = harness();
  editor.enter("primary");
  editor.dispose();
  assert.equal(overlay.mode, null);
  assert.equal(overlay.handler, null);
  editor.enter("secondary");
  assert.equal(editor.active(), false, "dispose 之后不再进入");
});

test("播放中进入调整即暂停，完成或退出恢复播放", () => {
  const video = new FakeVideo({ paused: false });
  const { editor, overlay } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  assert.equal(video.pauseCalls, 1);
  assert.equal(video.paused, true);
  assert.equal(editor.active(), true);

  editor.exit();
  assert.equal(video.playCalls, 1);
  assert.equal(video.paused, false);
  assert.equal(editor.active(), false);
  assert.equal(overlay.mode, null);
  assert.equal(video.listeners.get("play").length, 0, "退出后不再监听旧视频");
});

test("本来暂停时进入不接管，也不在退出时强行播放", () => {
  const video = new FakeVideo({ paused: true });
  const { editor } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  assert.equal(video.pauseCalls, 0);
  editor.exit();
  assert.equal(video.playCalls, 0);
  assert.equal(video.paused, true);
});

test("已被首句等待暂停时接管恢复权：完成后恢复，且不重复暂停", () => {
  const video = new FakeVideo({ paused: true });
  let adopted = 0;
  const { editor } = harness({
    media: fakeMedia(video),
    adoptWaitPause: () => { adopted += 1; return true; },
  });
  editor.enter("primary");
  assert.equal(adopted, 1);
  assert.equal(video.pauseCalls, 0);
  editor.exit();
  assert.equal(video.playCalls, 1);
});

test("调整中用户主动播放会退出调整并按用户操作继续，不反向恢复", () => {
  const video = new FakeVideo({ paused: false });
  const { editor, overlay } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  assert.equal(video.pauseCalls, 1);
  video.play();
  assert.equal(editor.active(), false);
  assert.equal(overlay.mode, null);
  assert.equal(video.playCalls, 1, "只有用户这次播放");
  editor.exit();
  assert.equal(video.playCalls, 1, "退出不会额外恢复");
});

test("程序化 pause 事件不算用户操作；用户自己的暂停会阻止恢复", () => {
  const video = new FakeVideo({ paused: false });
  const { editor } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  // 进入时的 pause 事件已由内部标志消费，退出仍恢复。
  editor.exit();
  assert.equal(video.playCalls, 1);

  const second = new FakeVideo({ paused: false });
  const harnessed = harness({ media: fakeMedia(second) });
  harnessed.editor.enter("primary");
  second.emit("pause"); // 用户再次按下暂停，尊重用户状态
  harnessed.editor.exit();
  assert.equal(second.playCalls, 0);
});

test("重复 enter 不重复接管；换 video 与卸载都只清理、不恢复", () => {
  const video = new FakeVideo({ paused: false });
  const { editor } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  editor.enter("secondary");
  assert.equal(video.pauseCalls, 1, "已经在调整中，不重复暂停");
  editor.videoChanged();
  assert.equal(editor.active(), false);
  assert.equal(video.playCalls, 0, "换片不恢复旧视频");
  assert.equal(video.listeners.get("play").length, 0);

  const second = new FakeVideo({ paused: false });
  const other = harness({ media: fakeMedia(second) });
  other.editor.enter("primary");
  other.editor.dispose();
  assert.equal(second.playCalls, 0, "卸载不恢复播放");
  assert.equal(second.listeners.get("play").length, 0);
});

test("同页换媒体退出调整且不恢复该片暂停", () => {
  const video = new FakeVideo({ paused: false });
  const { editor, overlay } = harness({ media: fakeMedia(video) });
  editor.enter("primary");
  assert.equal(video.pauseCalls, 1);
  editor.mediaChanged();
  assert.equal(editor.active(), false);
  assert.equal(overlay.mode, null);
  assert.equal(video.playCalls, 0, "换媒体不恢复旧片暂停");
  assert.equal(video.listeners.get("play").length, 0);
});
