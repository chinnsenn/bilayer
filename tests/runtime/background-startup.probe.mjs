// [INPUT]: 依赖三端真实构建目录、清单与 startPackagedBackground。
// [OUTPUT]: 导出 probeBackgroundStartup，检查安装、重启首条消息和更新后的设置。
// [POS]: scripts/check.mjs 构建后门禁。复用真实入口，脱离源码测试替身。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as afterTurn } from "node:timers/promises";
import { startPackagedBackground } from "../../scripts/background-startup.mjs";

async function firstMessage(host, expected) {
  const replies = [];
  const reply = Promise.withResolvers();
  const pending = host.message.map(listener =>
    listener({ type: "BILAYER_GET_CONTENT_LOCALE", locale: "en" }, { id: host.id }, value => {
      replies.push(value);
      reply.resolve();
    }));
  assert.ok(pending.includes(true), "first locale message lost its async response channel");
  await reply.promise;
  await afterTurn();
  assert.equal(replies.length, 1, "cold start must deliver exactly one locale response");
  assert.deepEqual(structuredClone(replies[0]), { ok: true, bundle: expected });
}

async function run({ dir, browser }) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const expected = JSON.parse(readFileSync(join(dir, "locales/content/en.json"), "utf8"));
  const stored = {};
  for (const phase of ["install", "startup", "update"]) {
    const host = startPackagedBackground({ dir, browser, manifest }, stored);
    for (const name of ["installed", "startup", "message", "added", "removed"]) {
      assert.ok(host[name].length, phase + ": no synchronous background listener for " + name);
    }
    const events = phase === "startup" ? host.startup : host.installed;
    const jobs = events.map(listener => phase === "startup" ? listener() : listener({ reason: phase }));
    await Promise.all([firstMessage(host, expected), ...jobs]);
    await afterTurn();
    assert.deepEqual(host.unexpected, [], phase + ": unexpected request or ungranted content script registration");
    if (phase === "install") {
      assert.deepEqual(host.opened, [host.getURL("onboarding.html")]);
      assert.equal(stored.onboardingCompleted, false);
      assert.equal(stored.enabled, true);
      Object.assign(stored, { onboardingCompleted: true, enabled: false, myLanguage: "ja" });
    } else {
      assert.deepEqual(host.opened, [], phase + ": must not relaunch onboarding");
      assert.equal(stored.onboardingCompleted, true);
      assert.equal(stored.enabled, false);
      assert.equal(stored.myLanguage, "ja");
    }
  }
}

export async function probeBackgroundStartup(target) {
  let timeout;
  try {
    await Promise.race([
      run(target),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("startup timed out")), 15000); }),
    ]);
  } catch (error) {
    throw new Error(target.browser + " packaged background: " + error.message, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}
