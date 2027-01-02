// [INPUT]: 播放器模拟环境与真实的后台健康注册表。
// [OUTPUT]: 验证服务停用后，换服务、换密钥与重试能让已打开的播放页恢复翻译。
// [POS]: 服务健康从后台到播放页的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { createProviderHealthStore } from "../../extension/src/background/provider_health_store";
import { DEFAULT_GUIDANCE } from "../../extension/src/settingsDefaults";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const background = { id: "self", url: "chrome-extension://self/background.js" };
const identityOf = (providerId) => ({ providerId, model: "actual", modelParametersKey: "{}" });

/** 服务 a 的首块因密钥错误失败，后台记录并广播；之后由用例决定用户怎么修。 */
async function blockedPage({ recorded = true } = {}) {
  const health = createProviderHealthStore({ bootId: "boot" });
  let active = "a";
  const fingerprints = { a: "a-1", b: "b-1" };
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { ...DEFAULT_GUIDANCE, aiCostAcknowledged: true }, deferReadiness: true });
  const broadcast = (snapshot = health.snapshot()) =>
    p.events.message({ type: "BILAYER_PROVIDER_HEALTH_CHANGED", snapshot }, background, () => {});
  /** 与 provider_service.aiReadinessSnapshot 一致：健康项按配置指纹过滤，修订取全局值。 */
  const readiness = () => {
    const { bootId, revision } = health.snapshot();
    return { cacheIdentity: identityOf(active), health: health.entryOf(active, fingerprints[active]),
      healthBootId: bootId, healthRevision: revision };
  };
  const answer = async (reply = readiness()) => {
    await waitFor(() => p.readiness.some((entry) => !entry.answered), "没有待回答的就绪请求");
    for (const entry of p.readiness) if (!entry.answered) entry.respond(reply);
    await flush();
  };
  p.hold();
  p.report([english]);
  await answer();
  await waitFor(() => p.translations.length === 1, "服务 a 的首块未开出");
  if (recorded) health.recordFailure("a", "a-1", { classification: "user_action", reason: "auth", batchId: p.translations[0].message.blockId });
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  if (recorded) broadcast();
  await flush();
  assert.equal(p.prompt()?.variant, "pill", "密钥错误应显示失败提示");
  assert.equal(p.translations.length, 1);
  return {
    p, health, broadcast, readiness, answer,
    /** 设置页改完后，内容脚本只会看到存储变化。 */
    select(id) { active = id; p.storageChange({ aiProviderId: id }); },
    rekey() { fingerprints.a = "a-2"; p.storageChange({ providers: [] }); },
    async expectResumed(providerId) {
      await waitFor(() => p.translations.length === 2, `换成可用服务后没有为 ${providerId} 开块`);
      assert.equal(p.translations[1].message.identity.providerId, providerId);
      p.translations[1].respond({ items: [{ id: "0", text: "你好" }] });
      await waitFor(() => p.frame().secondaryCues[0]?.text === "你好", "恢复后没有显示译文");
      assert.equal(p.prompt(), null);
    },
  };
}

test("choosing another service resumes a page that the previous service had stopped", async () => {
  const s = await blockedPage();
  s.select("b");
  await s.answer();
  await s.expectResumed("b");
});

test("a previously used healthy service also resumes even though its record is older than the block", async () => {
  const s = await blockedPage();
  // b 的记录早于 a 的失败时，条目修订小于全局修订。
  const reply = { ...s.readiness(), cacheIdentity: identityOf("b"), health: {
    providerId: "b", fingerprint: "b-1", status: "healthy", reason: null, retryAt: null, batchId: null, updatedAt: 1, revision: 0 } };
  s.select("b");
  await s.answer(reply);
  await s.expectResumed("b");
});

test("switching back to a service that is still stopped stays stopped", async () => {
  const s = await blockedPage();
  s.select("b");
  await s.answer();
  await waitFor(() => s.p.translations.length === 2, "服务 b 未开块");
  s.select("a");
  await s.answer();
  await flush();
  assert.equal(s.p.translations.length, 2, "仍被停用的服务不应再派发");
  assert.equal(s.p.prompt()?.variant, "pill");
});

test.each(["before the page sees the change", "while readiness is in flight", "after readiness, which was read too early", "after readiness"])(
  "a new key resumes the page when the health reset arrives %s", async (moment) => {
    const s = await blockedPage();
    if (moment.startsWith("before")) {
      s.health.reset("a");
      s.broadcast();
      await waitFor(() => s.p.translations.length === 2, "重置后未重新开块");
      // 这一块仍属旧配置，随后的存储变化会撤销它；只看换密钥之后的块。
      s.p.translations.pop();
    }
    const early = s.readiness();
    s.rekey();
    if (moment.startsWith("while")) {
      // 就绪响应在重置之前读出，却在广播之后才到。
      s.health.reset("a");
      s.broadcast();
      await s.answer({ ...early, health: null });
    } else if (moment.includes("too early")) {
      await s.answer(early);
      assert.equal(s.p.translations.length, 1);
      s.health.reset("a");
      s.broadcast();
    } else if (moment === "after readiness") {
      await s.answer();
      s.health.reset("a");
      s.broadcast();
    } else await s.answer();
    await s.expectResumed("a");
  });

test("retry lifts a failure that the background never recorded, and polling alone does not", async () => {
  const s = await blockedPage({ recorded: false });
  // 设置页打开时会反复读取状态，每次都带出一次就绪度读取：不能因此自动重试。
  for (let round = 0; round < 3; round++) { s.p.state(); await s.answer(); }
  assert.equal(s.p.translations.length, 1);
  assert.equal(s.p.prompt()?.variant, "pill");

  s.health.onChange((snapshot) => s.broadcast(snapshot));
  s.health.retry("a");
  await flush();
  await s.expectResumed("a");
});
