import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { chinese, cues, defer, disposeAll, english, flush, page } from "./helpers/contentHarness.mjs";

afterEach(disposeAll);

/** 500ms 路由轮询触发一次引导评估，10ms 让 IF 回包落地。 */
async function settle(p, ms = 500) {
  await p.advance(ms);
  await flush();
}

function demandGrant() {
  const now = Date.now();
  return { ok: true, allowed: true, reservation: { id: "test-demand", displayUntil: now + 50_000, expiresAt: now + 60_000 } };
}

// ---------------------------------------------------------------------------
// 入口提示
// ---------------------------------------------------------------------------

test("first playback shows the entry prompt once and marks entrySeen after real save", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english]);
  await settle(p);
  const prompt = p.prompt();
  assert.equal(prompt.title, "promptEntry");
  assert.equal(prompt.variant, "first-run");
  const marks = p.guidance().filter((message) => message.type === "BILAYER_MARK_GUIDANCE");
  assert.deepEqual(marks.map((message) => message.mark), ["entrySeen"]);
  prompt.close();
  await settle(p);
  assert.equal(p.prompt(), null, "关闭后不再重开");
  const again = p.guidance().filter((message) => message.type === "BILAYER_MARK_GUIDANCE").length;
  assert.equal(again, 1, "同一安装只标记一次");
});

test("entry guidance from an already-seen install never renders and never writes", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null);
  assert.equal(
    p.guidance().filter((message) => message.type === "BILAYER_MARK_GUIDANCE").length,
    0,
    "已看过就不写第二次",
  );
});

test("a failed entry write is not recorded and the next evaluation retries", async () => {
  let allow = false;
  const p = await page({
    secondSubtitle: { kind: "off" },
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_MARK_GUIDANCE" && !allow) return callback({ ok: false });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null, "保存失败不得显示已记住的提示");
  allow = true;
  await settle(p);
  assert.equal(p.prompt()?.title, "promptEntry", "下一次显式评估重试");
});

test("read failure keeps the guidance unshown instead of faking defaults", async () => {
  const p = await page({
    secondSubtitle: { kind: "off" },
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: false });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null);
});

test("YouTube entry prompt explains CC instead of claiming it configures subtitles", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } }, "youtube");
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.title, "promptEntry");
  assert.equal(p.prompt()?.message, "promptHintYouTube");
});

test.each([false, true])("second-missing waits for the entry card and rechecks the current choice: resolved=%s", async (resolved) => {
  const p = await page({
    secondSubtitle: { kind: "off" },
    configured: false,
  });
  p.report([chinese]);
  await flush();
  await p.menuAction({ type: "secondSubtitle", value: { kind: "native" } });
  await flush();
  await settle(p);
  const entry = p.prompt();
  assert.equal(entry?.title, "promptEntry");
  const pending = defer();
  p.queueLoad(english.key, pending.promise);
  p.report([english]);
  await flush();
  assert.equal(p.prompt()?.key, entry.key, "读取在途保留入口卡");
  pending.resolve(cues);
  await flush();
  assert.equal(p.prompt()?.key, entry.key, "读取结算不得覆盖入口卡");
  if (resolved) {
    await p.menuAction({ type: "secondSubtitle", value: { kind: "off" } });
    await flush();
  }
  entry.close();
  await settle(p);
  if (resolved) {
    assert.equal(p.prompt(), null, "条件已消失不再补弹");
  } else {
    assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langZhHans", "关闭后补弹仍缺失的第二字幕");
    p.prompt().close();
    await flush();
    assert.equal(p.pageState().resolved.second.source.kind, "none", "关闭卡片不改变缺失字幕选择");
    await settle(p);
    assert.equal(p.prompt(), null, "本片不重复曝光");
  }
});

// ---------------------------------------------------------------------------
// AI 需求卡
// ---------------------------------------------------------------------------

test("AI cost notice does not consume the later disconnected-service demand card", async () => {
  const p = await page({
    secondSubtitle: { kind: "auto" },
    guidance: { entrySeen: true, aiCostAcknowledged: false },
  });
  p.answerReadiness({ configured: true, billing: { kind: "local", pricingUrl: "https://unexpected.example/?endpoint=private" } });
  p.report([english]);
  await flush();
  const cost = p.prompt();
  assert.equal(cost?.title, "playbackAiCostTitle");
  assert.equal(cost?.message, "aiCostLocal");
  assert.deepEqual({ ...cost?.link }, { href: "https://modelpricing.ai/compare", label: "aiCostPricing" });
  assert.equal(p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"), false);
  p.answerReadiness({ configured: false, cacheIdentity: null });
  await flush();
  assert.equal(p.prompt()?.key, cost.key, "断连不覆盖费用提示");
  cost.close();
  await settle(p);
  await settle(p);
  assert.equal(p.prompt()?.title, "promptAiDemand", "费用卡关闭后仍可提示连接服务");
  const demand = p.prompt();
  assert.equal(demand.secondary, undefined, "未连接 AI 时不展示无意义的查看原因");
  assert.equal(p.prompt().key, demand.key);
  const claims = p.guidance().filter((message) => message.type === "BILAYER_CLAIM_AI_PROMPT");
  assert.equal(claims.length, 1, "只有真实需求卡领取曝光");
  assert.equal(claims[0].context.providerConnected, false);
  p.prompt().close();
  await settle(p);
  assert.equal(p.prompt(), null, "真实需求卡本片只展示一次");
});

test("auto mode without configured AI stays silent after guidance dismissal instead of escalating to error pill", async () => {
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.report([english]);
  p.answerReadiness({ configured: false, notice: "Connect an AI service." });
  await settle(p);
  await settle(p);
  assert.equal(p.prompt()?.title, "promptAiDemand");
  assert.equal(p.prompt()?.secondary, undefined, "未连接 AI 时不展示查看原因");
  p.prompt().close();
  await settle(p);
  assert.equal(p.prompt(), null);
  p.video.emit("timeupdate");
  p.video.emit("seeked");
  await flush();
  assert.equal(p.prompt(), null, "自动模式未配 AI 关闭引导后不得弹出红色状态胶囊");
});

test("AI demand is claimed once for this playback with the real media identity", async () => {
  const p = await page({ secondSubtitle: { kind: "auto" }, configured: false });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const claim = p.guidance().find((message) => message.type === "BILAYER_CLAIM_AI_PROMPT");
  assert.ok(claim, "必须走后台领取而不是本地计数");
  assert.equal(claim.mediaId, "netflix:42");
  assert.equal(claim.contextKey, "netflix:42");
  assert.equal(claim.context.providerConnected, false);
  assert.equal(claim.context.hasHumanSubtitleInMyLanguage, false);
  assert.equal(p.prompt()?.title ?? "promptAiDemand", "promptAiDemand");
});

test("a human subtitle in my language stops the AI demand prompt", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, configured: false });
  p.report([english, chinese]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  assert.equal(p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"), false);
  assert.equal(p.pageState().resolved.second.source.kind, "ai", "显式 AI 不因人工轨存在而被替换");
  assert.equal(p.pageState().resolved.second.reason, "providerMissing");
  assert.notEqual(p.prompt()?.key.startsWith("aiDemand"), true, "缺服务不等于缺少原生目标字幕");
});

test("unconfigured strict Native never claims an AI demand prompt", async () => {
  const p = await page({ secondSubtitle: { kind: "native" }, configured: false });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"),
    false,
  );
});
test.each(["native", "ai"])("a late AI demand claim rechecks matching human tracks with second=%s", async (second) => {
  let release;
  const p = await page({
    myLanguage: "zh-Hans", secondSubtitle: { kind: "auto" }, configured: false,
    guidance: { entrySeen: true },
    guidanceHandler(message, callback, guidance) {
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance });
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") {
        release = () => callback(demandGrant());
        return;
      }
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(typeof release, "function");
  const identity = p.pageState().session;
  p.report([english, chinese]);
  await flush();
  if (second === "native") {
    await p.menuAction({ type: "secondSubtitle", value: { kind: "native" } });
  }
  else await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  release();
  await settle(p);
  const current = p.pageState();
  assert.equal(current.session.mediaId, identity.mediaId);
  assert.equal(current.session.contextKey, identity.contextKey);
  if (second === "native") {
    assert.equal(current.resolved.second.source.kind, "track");
    assert.equal(current.resolved.second.source.key, chinese.key);
    assert.equal(current.resolved.second.source.language, chinese.language);
  } else {
    assert.equal(current.resolved.second.source.kind, "ai", "保留仍有效的显式 AI 意愿");
    assert.equal(current.resolved.second.reason, "providerMissing");
  }
  assert.notEqual(p.prompt()?.key.startsWith("aiDemand"), true, "迟到许可不能把已存在的目标人工轨说成缺失");
});

test("an irrelevant AI claim leaves a later valid demand claim available", async () => {
  const pending = [];
  const p = await page({
    secondSubtitle: { kind: "auto" }, configured: false, guidance: { entrySeen: true },
    guidanceHandler(message, callback, guidance) {
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance });
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") {
        pending.push(() => callback(demandGrant()));
        return;
      }
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(pending.length, 1);
  await p.menuAction({ type: "secondSubtitle", value: { kind: "off" } });
  pending[0]();
  await settle(p);
  assert.equal(p.pageState().resolved.second.source.kind, "none");
  assert.equal(p.prompt(), null, "已关闭第二字幕时不展示旧 AI 需求");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "auto" } });
  await settle(p);
  assert.equal(pending.length, 2, "未展示的过时许可不封死本片后来的有效需求");
  pending[1]();
  await settle(p);
  assert.equal(p.prompt()?.title, "promptAiDemand");
});

test("an intervening AI cost card survives a late AI demand claim", async () => {
  const pending = [];
  const p = await page({
    secondSubtitle: { kind: "auto" }, configured: false, guidance: { entrySeen: true },
    guidanceHandler(message, callback, guidance) {
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance });
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") {
        pending.push(() => callback(demandGrant()));
        return;
      }
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(pending.length, 1);
  p.answerReadiness({ configured: true });
  await flush();
  const card = p.prompt();
  assert.equal(card?.title, "playbackAiCostTitle");
  pending[0]();
  await settle(p);
  assert.equal(p.prompt()?.key, card.key, "仍有效的费用卡不得被旧许可替换或清除");
  assert.equal(p.pageState().providerReadiness.configured, true);
  card.close();
  p.answerReadiness({ configured: false, cacheIdentity: null });
  await settle(p);
  assert.equal(pending.length, 2, "费用卡关闭且服务断连后可再次领取有效需求");
  pending[1]();
  await settle(p);
  assert.equal(p.prompt()?.title, "promptAiDemand");
});

test("a visible Auto demand card closes when target human tracks arrive without blocking a later explicit AI choice", async () => {
  const p = await page({ secondSubtitle: { kind: "auto" }, configured: false, guidance: { entrySeen: true } });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(p.prompt()?.title, "promptAiDemand");
  p.report([english, chinese]);
  await settle(p);
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  assert.equal(p.pageState().resolved.second.source.kind, "ai");
  assert.equal(p.pageState().resolved.second.reason, "providerMissing");
  assert.equal(p.prompt(), null, "只撤销不再真实的缺原生字幕卡，不更改显式 AI 选择");
});

test("a visible second-missing card closes when the preferred native track arrives", async () => {
  const p = await page({
    secondSubtitle: { kind: "native" },
    configured: false, guidance: { entrySeen: true },
  });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langZhHans");
  p.report([english, chinese]);
  await settle(p);
  const second = p.pageState().resolved.second.source;
  assert.equal(second.kind, "track");
  assert.equal(second.key, chinese.key);
  assert.equal(second.language, chinese.language);
  assert.equal(p.prompt(), null, "原生偏好已恢复时撤下缺失卡");
});

test.each(["auto", "ai"])("traditional human tracks do not silently satisfy a simplified target with second=%s", async (kind) => {
  const traditional = { ...chinese, key: "traditional", language: "zh-Hant" };
  const p = await page({ myLanguage: "zh-Hans", secondSubtitle: { kind }, configured: false, guidance: { entrySeen: true } });
  p.report([english, traditional]);
  await settle(p);
  await settle(p);
  assert.equal(p.pageState().settings.myLanguage, "zh-Hans");
  assert.equal(p.pageState().resolved.second.source.kind, "ai");
  if (kind === "auto") assert.equal(p.prompt()?.title, "promptAiDemand");
  else assert.notEqual(p.prompt()?.title, "promptAiDemand", "显式 AI 缺服务不冒充缺原生字幕需求");
});


test("a failed claim stays retryable instead of pretending this playback was prompted", async () => {
  let fail = true;
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_CLAIM_AI_PROMPT" && fail) return callback({ ok: false });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") return callback(demandGrant());
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  assert.equal(p.prompt(), null, "领取失败不得展示");
  fail = false;
  await settle(p);
  assert.equal(p.prompt()?.key.startsWith("aiDemand"), true);
});

test("dismissing the AI demand writes the permanent opt-out and keeps the AI option available", async () => {
  const p = await page({ secondSubtitle: { kind: "auto" }, configured: false });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const prompt = p.prompt();
  assert.equal(prompt.title, "promptAiDemand");
  prompt.dismiss.run();
  await flush();
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_DISMISS_AI_PROMPT"),
    true,
  );
  assert.equal(p.prompt(), null);
  await settle(p);
  assert.equal(p.prompt(), null, "永久拒绝后不再自动弹出");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  assert.equal(p.pageState().resolved.secondChoice.kind, "ai", "拒绝需求提示不移除显式 AI 选择");
  assert.equal(p.pageState().settings.secondSubtitle.kind, "auto", "本片选择不改默认");
});

test("changing media resets the per-playback claim; a late allowed answer never shows", async () => {
  let release;
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") {
        release = () => callback(demandGrant());
        return;
      }
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  assert.equal(typeof release, "function");
  p.next();
  await settle(p);
  p.report([english]);
  await flush();
  release();
  await settle(p);
  assert.notEqual(p.prompt()?.key.startsWith("aiDemand"), true, "旧片许可不得跨片展示");
});

// ---------------------------------------------------------------------------
// 面板 coach
// ---------------------------------------------------------------------------

test("panel coach marks panelSeen once and uses the measured row geometry", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const onPanelCoach = p.result.context.menu.onPanelCoach;
  assert.equal(typeof onPanelCoach, "function", "面板必须回传实测几何");
  onPanelCoach([
    { id: "second", rect: { x: 40, y: 300, width: 200, height: 40 } },
    { id: "ai", rect: { x: 40, y: 360, width: 200, height: 40 } },
    { id: "options", rect: { x: 40, y: 420, width: 200, height: 32 } },
  ]);
  await flush();
  const steps = p.coach();
  assert.equal(steps.length, 3, "三站各三步：本片字幕 → AI 目标 → 显示 / 时间");
  assert.equal(steps[0].message, "promptTourPanel");
  assert.equal(steps[1].message, "promptTourAi");
  assert.equal(steps[2].message, "promptTourOptions");
  assert.deepEqual(steps[0].target, { x: 40, y: 300, width: 200, height: 40 });
  assert.deepEqual(steps[2].target, { x: 40, y: 420, width: 200, height: 32 }, "第三步指向外观开关或时间轴行");
  assert.equal(
    p.guidance().filter((message) => message.type === "BILAYER_MARK_GUIDANCE")
      .some((message) => message.mark === "panelSeen"),
    true,
  );
  onPanelCoach(null);
  await flush();
  assert.equal(Array.from(p.coach()).length, 0, "关闭面板收起 coach");
  onPanelCoach([{ id: "second", rect: { x: 1, y: 2, width: 3, height: 4 } }]);
  await flush();
  assert.equal(Array.from(p.coach()).length, 0, "panelSeen 已记过就不再重播");
});

test("panel coach without a real target never fabricates a full-screen ring", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english]);
  await settle(p);
  p.result.context.menu.onPanelCoach([]);
  await flush();
  assert.equal(Array.from(p.coach()).length, 0);
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_MARK_GUIDANCE" && message.mark === "panelSeen"),
    false,
    "没有目标就不算看过",
  );
});

test("a failed panelSeen save leaves the coach available for the next open", async () => {
  let allow = false;
  const p = await page({
    secondSubtitle: { kind: "off" },
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_MARK_GUIDANCE" && message.mark === "panelSeen" && !allow)
        return callback({ ok: false });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const onPanelCoach = p.result.context.menu.onPanelCoach;
  onPanelCoach([{ id: "second", rect: { x: 10, y: 20, width: 30, height: 40 } }]);
  await flush();
  assert.equal(Array.from(p.coach()).length, 0);
  allow = true;
  onPanelCoach(null);
  onPanelCoach([{ id: "second", rect: { x: 10, y: 20, width: 30, height: 40 } }]);
  await flush();
  assert.equal(p.coach().length, 1, "保存失败后可重试");
});

test("a page that is not in takeover state never claims a guidance prompt", async () => {
  const p = await page({ enabled: false });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null);
  assert.equal(p.guidance().length, 0, "未接管不读写引导");
});

test("an install that already saw the entry prompt still claims the AI demand card", async () => {
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidance: { entrySeen: true },
  });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_MARK_GUIDANCE"),
    false,
    "入口已看过就不再写",
  );
  const claim = p.guidance().find((message) => message.type === "BILAYER_CLAIM_AI_PROMPT");
  assert.ok(claim, "入口已看过不阻断 AI 需求领取");
  assert.equal(p.prompt()?.key.startsWith("aiDemand"), true);
});

test("an entry read failure does not fake seen and still allows a later AI claim", async () => {
  let readFails = true;
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_READ_GUIDANCE" && readFails) return callback({ ok: false });
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") return callback(demandGrant());
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt(), null, "读失败不显示也不记已看");
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"),
    false,
    "入口在途时不抢 AI 卡片",
  );
  readFails = false;
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  assert.equal(
    p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"),
    true,
    "入口落地后仍能领取 AI",
  );
});

test("closing the panel before panelSeen resolves never shows a late coach", async () => {
  let release;
  const p = await page({
    secondSubtitle: { kind: "off" },
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_MARK_GUIDANCE" && message.mark === "panelSeen") {
        release = () => callback({ ok: true });
        return;
      }
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const onPanelCoach = p.result.context.menu.onPanelCoach;
  onPanelCoach([{ id: "second", rect: { x: 10, y: 20, width: 30, height: 40 } }]);
  await flush();
  assert.equal(typeof release, "function");
  onPanelCoach(null);
  release();
  await flush();
  assert.equal(Array.from(p.coach()).length, 0, "面板已关闭不得晚显示 coach");
});

test("a late AI claim from A is rejected after leaving and returning to A", async () => {
  const pending = [];
  const p = await page({
    secondSubtitle: { kind: "auto" },
    configured: false,
    guidanceHandler(message, callback) {
      if (message.type === "BILAYER_CLAIM_AI_PROMPT") {
        pending.push(() => callback(demandGrant()));
        return;
      }
      if (message.type === "BILAYER_READ_GUIDANCE") return callback({ ok: true, guidance: {} });
      return callback({ ok: true });
    },
  });
  p.report([english]);
  await settle(p);
  p.prompt()?.close();
  await settle(p);
  const first = pending.at(-1);
  assert.equal(typeof first, "function");
  p.next();
  await settle(p);
  p.go("https://www.netflix.com/watch/42");
  await settle(p);
  p.report([english]);
  await flush();
  const before = pending.length;
  first();
  await flush();
  assert.notEqual(
    p.prompt()?.key.startsWith("aiDemand"),
    true,
    "A→B→A 的旧许可不得跨代展示",
  );
  assert.ok(before >= 1);
});

test("approved second modes: explicit AI missing a provider never claims native-absence guidance", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, configured: false, guidance: { entrySeen: true } });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(p.pageState().resolved.second.reason, "providerMissing");
  assert.equal(p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"), false);
  assert.notEqual(p.prompt()?.title, "promptAiDemand");
});

test("approved second modes: Auto without matching platform captions offers connection guidance", async () => {
  const p = await page({ secondSubtitle: { kind: "auto" }, configured: false, guidance: { entrySeen: true } });
  p.report([english]);
  await settle(p);
  await settle(p);
  assert.equal(p.guidance().some((message) => message.type === "BILAYER_CLAIM_AI_PROMPT"), true);
  assert.equal(p.prompt()?.title, "promptAiDemand");
});

test("a visible missing card refreshes its target and lost-pin title without recounting exposure", async () => {
  const p = await page({ secondSubtitle: { kind: "native" }, configured: false, guidance: { entrySeen: true } });
  p.report([english]);
  await settle(p);
  const key = p.prompt()?.key;
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langZhHans");
  assert.equal(p.prompt()?.message, "playbackChooseSubtitleBody");
  assert.equal(p.prompt()?.secondary.label, "playbackTranslateToLanguage:langZhHans");
  await p.menuAction({ type: "targetLanguage", language: "de" });
  await settle(p);
  assert.equal(p.prompt()?.key, key);
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langDe");
  assert.equal(p.prompt()?.secondary.label, "playbackTranslateToLanguage:langDe");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "gone" } });
  await settle(p);
  assert.equal(p.prompt()?.key, key, "刷新仍是同一张缺失卡");
  assert.equal(p.prompt()?.title, "playbackTrackMissingTitle");
  assert.equal(p.prompt()?.message, "playbackChooseSubtitleBody");
  assert.equal(p.prompt()?.secondary.label, "playbackTranslateToLanguage:langDe");
  assert.equal(p.pageState().resolved.second.reason, "secondMissing");
  p.prompt().close();
  await settle(p);
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "another-gone" } });
  await settle(p);
  assert.equal(p.prompt(), null, "刷新不能重计曝光或在关闭后重新弹出");
  assert.equal(p.translations.length, 0);
  assert.equal(p.writes.length, 0);
});

test.each(["native", "track"])("a queued missing card refreshes its target and %s title without changing the entry card", async (kind) => {
  const p = await page({ secondSubtitle: { kind: "off" }, configured: false });
  p.report([chinese]);
  await flush();
  await p.menuAction({ type: "secondSubtitle", value: { kind: "native" } });
  await settle(p);
  const entry = p.prompt();
  assert.equal(entry?.title, "promptEntry");
  p.report([english]);
  await flush();
  await p.menuAction({ type: "targetLanguage", language: "de" });
  if (kind === "track") await p.menuAction({ type: "secondSubtitle", value: { kind, trackKey: "gone" } });
  await settle(p);
  assert.equal(p.prompt()?.key, entry.key);
  assert.equal(p.prompt()?.message, entry.message);
  entry.close();
  await settle(p);
  assert.equal(p.prompt()?.title, kind === "native" ? "playbackNativeMissingTitle:langDe" : "playbackTrackMissingTitle");
  assert.equal(p.prompt()?.message, "playbackChooseSubtitleBody");
  assert.equal(p.prompt()?.secondary.label, "playbackTranslateToLanguage:langDe");
  assert.equal(p.writes.length, 0);
});

test("missing-card AI action dismisses only the old card and preserves the new cost notice", async () => {
  const p = await page({ secondSubtitle: { kind: "native" }, guidance: { entrySeen: true, aiCostAcknowledged: false } });
  p.report([english]);
  await settle(p);
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langZhHans");
  assert.equal(p.translations.length, 0);
  p.prompt().secondary.run();
  await flush();
  assert.equal(p.prompt()?.title, "playbackAiCostTitle");
  assert.equal(p.pageState().resolved.secondChoice.kind, "ai");
  assert.equal(p.pageState().settings.secondSubtitle.kind, "native");
  assert.equal(p.writes.length, 0);
});

test("panel coach flips left inside non-fullscreen player bounds instead of overflowing into the window", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true, panelSeen: false } });
  p.result.context.adapter.geometry.getFrame = () => ({
    playerBounds: { left: 24, top: 56, width: 960, height: 540 },
    controlsBounds: { left: 24, top: 540, width: 960, height: 56 },
    controlsVisible: true,
  });
  p.report([english]);
  await settle(p);
  p.result.context.menu.onPanelCoach([
    { id: "second", rect: { x: 640, y: 260, width: 296, height: 84 } },
  ]);
  await flush();
  const [step] = p.coach();
  assert.ok(step, "expected panel coach step");
  assert.ok(step.tip.x >= 24 + 16, `expected tip.x >= 40, got ${step.tip.x}`);
  assert.ok(step.tip.x + 310 <= 24 + 960 - 16, `expected tip right edge inside player, got ${step.tip.x + 310}`);
  assert.ok(step.tip.x < 640, `expected tip flipped to the left of menu, got ${step.tip.x}`);
  assert.ok(step.tip.y >= 56 + 16 && step.tip.y + 156 <= 56 + 540 - 16, `expected tip.y inside player, got ${step.tip.y}`);
});

test("panel coach clamps horizontally and stacks above the target inside a narrow player", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true, panelSeen: false } });
  p.result.context.adapter.geometry.getFrame = () => ({
    playerBounds: { left: 20, top: 40, width: 420, height: 360 },
    controlsBounds: { left: 20, top: 352, width: 420, height: 48 },
    controlsVisible: true,
  });
  p.report([english]);
  await settle(p);
  p.result.context.menu.onPanelCoach([
    { id: "second", rect: { x: 110, y: 230, width: 290, height: 80 } },
  ]);
  await flush();
  const [step] = p.coach();
  assert.ok(step, "expected panel coach step");
  const tipWidth = Math.min(310, 420 - 32);
  assert.ok(step.tip.x >= 36 && step.tip.x + tipWidth <= 424, `expected tip.x clamped within [36, ${424 - tipWidth}], got ${step.tip.x}`);
  assert.ok(step.tip.y >= 56 && step.tip.y + 156 <= 400 - 16, `expected tip.y within [56, 228], got ${step.tip.y}`);
  assert.ok(step.tip.y + 156 <= 230, `expected tip stacked above target, got ${step.tip.y}`);
});
