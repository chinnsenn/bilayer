import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { disposeAll, english, flush, page } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const permissionQueries = (p) => p.sends.filter((message) => message.type === "BILAYER_GET_CONTENT_SITE_ACCESS");

test.each(["netflix", "youtube", "bilibili"])("%s starts without permissions API and restores the host on revoke", async (siteId) => {
  const p = await page({}, { siteId });
  assert.equal("permissions" in p.runtime, false);
  if (siteId === "bilibili") p.announceBilibili(99887766, [english]);
  else p.report([english]);
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.hidden.at(-1), true);
  p.revoke();
  await flush();
  assert.equal(p.hidden.at(-1), false);
  assert.deepEqual(Object.keys(p.frame()), []);
  p.notifyPermission(true);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
});

test.each([
  { ok: false, errorCode: "permission_unavailable" },
  { ok: true, granted: false },
  { ok: true, granted: "true" },
  null,
])("an unavailable or invalid permission fact leaves host rendering intact: %j", async (response) => {
  const p = await page({}, { permissionHandler: (_message, callback) => callback(response) });
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), false);
  assert.deepEqual(Object.keys(p.frame()), []);
  assert.equal(p.translations.length, 0);
});

test("a failed message transport leaves the host intact and later grants can restore takeover", async () => {
  let unavailable = true;
  const p = await page({}, {
    permissionHandler: (_message, callback) => {
      if (unavailable) throw new Error("background disconnected");
      callback({ ok: true, granted: true });
    },
  });
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), false);
  unavailable = false;
  p.notifyPermission(true);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
});

test("foreign extensions and content tabs cannot forge background permission notifications", async () => {
  const p = await page();
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  const before = permissionQueries(p).length;
  p.notifyPermission(false, { id: "foreign" });
  p.notifyPermission(false, { id: "self", tab: { url: "https://www.netflix.com/watch/42" } });
  await flush();
  assert.equal(permissionQueries(p).length, before);
  assert.equal(p.hidden.at(-1), true);
  p.revoke();
  await flush();
  assert.equal(p.hidden.at(-1), false);
});

test("a stale granted reply cannot overwrite a newer revoked permission fact", async () => {
  const pending = [];
  let initial = true;
  const p = await page({}, {
    permissionHandler: (_message, callback) => {
      if (initial) callback({ ok: true, granted: true });
      else pending.push(callback);
    },
  });
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  initial = false;
  p.notifyPermission(true);
  p.revoke();
  assert.equal(pending.length, 2);
  pending[1]({ ok: true, granted: false });
  await flush();
  assert.equal(p.hidden.at(-1), false);
  pending[0]({ ok: true, granted: true });
  await flush();
  assert.equal(p.hidden.at(-1), false);
  assert.deepEqual(Object.keys(p.frame()), []);
});

test("BFCache restoration rechecks permissions even if the frozen page missed the notification", async () => {
  const p = await page();
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  p.fireWindow("pagehide", { persisted: true });
  p.setGranted(false);
  p.fireWindow("pageshow", { persisted: true });
  await flush();
  assert.equal(p.hidden.at(-1), false);
  p.notifyPermission(true);
  await flush();
  assert.equal(p.hidden.at(-1), true);
});

test("disposing during the initial permission query prevents late playback observers from installing", async () => {
  let reply;
  const p = await page({}, { permissionHandler: (_message, callback) => { reply = callback; } });
  p.dispose();
  const before = permissionQueries(p).length;
  reply({ ok: true, granted: true });
  p.notifyPermission(true);
  await flush();
  assert.equal(p.video.__handlers, null);
  assert.equal(p.trackRequests.length, 0);
  assert.equal(p.state(), undefined);
  assert.equal(p.hidden.at(-1), false);
  assert.equal(permissionQueries(p).length, before, "卸载后移除消息监听，不再查询许可");
});
