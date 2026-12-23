import { isRecord, type JsonObject } from "./types";

export const STORAGE_SCHEMA_KEY = "storageSchemaVersion";
export const STORAGE_SCHEMA_VERSION = 2;

interface Storage {
  get(keys: string[]): Promise<JsonObject>;
  set(values: JsonObject): Promise<void>;
}
export type StorageMigration = (storage: Storage) => Promise<void>;
/** 只替换第二字幕对象，不读取或改写语言、服务与其他用户设置。 */
async function cleanupNativeDefault(storage: Storage): Promise<void> {
  const choice = (await storage.get(["secondSubtitle"])).secondSubtitle;
  if (isRecord(choice) && choice.kind === "native" && Object.keys(choice).length !== 1) {
    await storage.set({ secondSubtitle: { kind: "native" } });
  }
}
/** MIGRATIONS[i] 把 schema i+1 升到 i+2，成功后再提交版本。 */
export const MIGRATIONS: readonly StorageMigration[] = [cleanupNativeDefault];

export async function migrateStorage({ storage, migrations = MIGRATIONS, target = STORAGE_SCHEMA_VERSION }: {
  storage: Storage;
  migrations?: readonly StorageMigration[];
  target?: number;
}): Promise<void> {
  const stored = (await storage.get([STORAGE_SCHEMA_KEY]))[STORAGE_SCHEMA_KEY];
  if (typeof stored !== "number" || !Number.isInteger(stored) || stored < 1) {
    await cleanupNativeDefault(storage);
    await storage.set({ [STORAGE_SCHEMA_KEY]: target });
    return;
  }
  for (let version = stored; version < target; version += 1) {
    await migrations[version - 1](storage);
    await storage.set({ [STORAGE_SCHEMA_KEY]: version + 1 });
  }
}
