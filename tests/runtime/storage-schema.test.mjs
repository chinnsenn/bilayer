import assert from "node:assert/strict";
import { test } from "vitest";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
const { modules: { schema, settings } } = await loadModuleGraph({ modules: {
  schema: new URL("../../extension/src/background/storage_schema.ts", import.meta.url),
  settings: new URL("../../extension/src/background/background_settings.ts", import.meta.url),
} });
const { migrateStorage, STORAGE_SCHEMA_KEY, STORAGE_SCHEMA_VERSION, MIGRATIONS } = schema;
function fixture(version) {
  const values = { [STORAGE_SCHEMA_KEY]: version, untouched: "keep" };
  const writes = [];
  const storage = {
    async get(keys) { return Object.fromEntries(keys.filter((key) => Object.hasOwn(values, key)).map((key) => [key, values[key]])); },
    async set(patch) { writes.push({ ...patch }); Object.assign(values, patch); },
  };
  const order = [];
  const migrations = [1, 2, 3].map((step) => async (port) => {
    assert.equal(port, storage);
    order.push(step);
  });
  return { values, writes, storage, order, migrations };
}
test("current schema is the base plus one version per migration", () => {
  assert.equal(STORAGE_SCHEMA_VERSION, MIGRATIONS.length + 1);
  assert.equal(STORAGE_SCHEMA_VERSION, 3);
});
test("stored 2 to target 4 runs only migrations 2 and 3 and commits after each", async () => {
  const f = fixture(2);
  await migrateStorage({ ...f, target: 4 });
  assert.deepEqual(f.order, [2, 3]);
  assert.deepEqual(f.writes, [{ [STORAGE_SCHEMA_KEY]: 3 }, { [STORAGE_SCHEMA_KEY]: 4 }]);
  assert.equal(f.values.untouched, "keep");
});
test("a failed second upgrade leaves version 3 and retries only the unfinished migration", async () => {
  const f = fixture(2);
  f.migrations[2] = async () => { f.order.push(3); throw new Error("migration failed"); };
  await assert.rejects(migrateStorage({ ...f, target: 4 }), /migration failed/);
  assert.deepEqual(f.order, [2, 3]);
  assert.deepEqual(f.writes, [{ [STORAGE_SCHEMA_KEY]: 3 }]);
  assert.equal(f.values[STORAGE_SCHEMA_KEY], 3);
  f.migrations[2] = async () => { f.order.push(3); };
  await migrateStorage({ ...f, target: 4 });
  assert.deepEqual(f.order, [2, 3, 3]);
  assert.deepEqual(f.writes, [{ [STORAGE_SCHEMA_KEY]: 3 }, { [STORAGE_SCHEMA_KEY]: 4 }]);
});
test.each([undefined, null, 0, -1, 1.5, "2", NaN, Infinity])("missing or invalid schema %s initializes without migrations", async (version) => {
  const f = fixture(version);
  await migrateStorage({ ...f, target: 4 });
  assert.deepEqual(f.order, []);
  assert.deepEqual(f.writes, [{ [STORAGE_SCHEMA_KEY]: 4 }]);
});
test.each([4, 5])("stored schema %s at or above target has no writes or migrations", async (version) => {
  const f = fixture(version);
  await migrateStorage({ ...f, target: 4 });
  assert.deepEqual(f.order, []);
  assert.deepEqual(f.writes, []);
  assert.equal(f.values[STORAGE_SCHEMA_KEY], version);
});
test("installation waits for schema persistence before reading and filling defaults", async () => {
  const events = [];
  let finishSchema;
  const runtime = {
    runtime: { getURL: (path) => path },
    i18n: { getUILanguage: () => "en" },
    tabs: { create: () => events.push("onboarding") },
    storage: { local: {
      get(keys, callback) { events.push(keys.includes(STORAGE_SCHEMA_KEY) ? "schema-read" : keys.length === 1 && keys[0] === "secondSubtitle" ? "cleanup-read" : "defaults-read"); callback({}); },
      set(patch, callback) {
        if (STORAGE_SCHEMA_KEY in patch) { events.push("schema-write"); finishSchema = callback; }
        else { events.push("defaults-write"); callback?.(); }
      },
    } },
  };
  const pending = settings.createBackgroundSettings({ runtime }).onInstalled({ reason: "install" });
  await new Promise(setImmediate);
  assert.deepEqual(events, ["schema-read", "cleanup-read", "schema-write"]);
  finishSchema();
  await pending;
  assert.deepEqual(events, ["schema-read", "cleanup-read", "schema-write", "defaults-read", "defaults-write", "onboarding"]);
});

test.each([1, undefined, null, "invalid"])("approved second modes: schema cleanup removes former native fields with marker %s and preserves user data", async (version) => {
  const f = fixture(version);
  f.values.secondSubtitle = { kind: "native", language: "zh-Hant", preference: '["zh-hant","traditional","human"]' };
  f.values.myLanguage = "zh-Hans";
  f.values.providers = [{ id: "saved", credential: "synthetic-secret" }];
  await migrateStorage({ storage: f.storage });
  assert.deepEqual(JSON.parse(JSON.stringify(f.values.secondSubtitle)), { kind: "native" });
  assert.equal(f.values.myLanguage, "zh-Hans");
  assert.deepEqual(f.values.providers, [{ id: "saved", credential: "synthetic-secret" }]);
  const writes = f.writes.length;
  await migrateStorage({ storage: f.storage });
  assert.equal(f.writes.length, writes, "completed cleanup is not repeated");
});

test.each([3, 4])("current or future schema %s never cleans stored data", async (version) => {
  const f = fixture(version);
  const legacy = { kind: "native", language: "fr", preference: null };
  f.values.secondSubtitle = legacy;
  await migrateStorage({ storage: f.storage });
  assert.equal(f.values.secondSubtitle, legacy);
  assert.deepEqual(f.writes, []);
});

test("schema 2 to 3 removes aiCacheRetentionDays, prompts legacy session users with providers, and upgrades empty-provider users", async () => {
  const removed = [];
  const withProviders = fixture(2);
  withProviders.storage.remove = async (keys) => {
    removed.push(...keys);
    for (const key of keys) delete withProviders.values[key];
  };
  withProviders.values.providers = [{ id: "saved" }];
  withProviders.values.aiCacheMode = "session";
  withProviders.values.aiCacheRetentionDays = 30;
  await migrateStorage({ storage: withProviders.storage });
  assert.deepEqual(removed, ["aiCacheRetentionDays"]);
  assert.equal(withProviders.values.aiCacheMode, "session");
  assert.equal(withProviders.values.guidance.localCachePromptPending, true);
  assert.equal(withProviders.values[STORAGE_SCHEMA_KEY], 3);

  const withoutProviders = fixture(2);
  withoutProviders.values.providers = [];
  withoutProviders.values.aiCacheMode = "session";
  await migrateStorage({ storage: withoutProviders.storage });
  assert.equal(withoutProviders.values.aiCacheMode, "local");
  assert.equal(withoutProviders.values.guidance, undefined);
  assert.equal(withoutProviders.values[STORAGE_SCHEMA_KEY], 3);
});

test.each([1, undefined])("failed native cleanup with marker %s preserves data and retries before committing version", async (version) => {
  const f = fixture(version);
  f.values.secondSubtitle = { kind: "native", language: "fr", preference: null };
  const set = f.storage.set;
  f.storage.set = async (patch) => {
    if (Object.hasOwn(patch, "secondSubtitle")) throw new Error("cleanup failed");
    await set(patch);
  };
  await assert.rejects(migrateStorage({ storage: f.storage }), /cleanup failed/);
  assert.equal(f.values[STORAGE_SCHEMA_KEY], version);
  assert.deepEqual(f.values.secondSubtitle, { kind: "native", language: "fr", preference: null });
  assert.deepEqual(f.writes, []);
  f.storage.set = set;
  await migrateStorage({ storage: f.storage });
  assert.deepEqual(JSON.parse(JSON.stringify(f.writes)), version === 1 ? [
    { secondSubtitle: { kind: "native" } },
    { [STORAGE_SCHEMA_KEY]: 2 },
    { [STORAGE_SCHEMA_KEY]: 3 },
  ] : [
    { secondSubtitle: { kind: "native" } },
    { [STORAGE_SCHEMA_KEY]: 3 },
  ]);
});
