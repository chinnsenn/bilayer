/**
 * [INPUT]: 服务消息、设置导入白名单与 WebExtension 本地存储。
 * [OUTPUT]: 串行提交授权的服务操作与设置导入。
 * [POS]: 后台服务列表、导入服务选择与站点偏好合并共用的写入队列。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { normalizeModelParameters, normalizePendingSecrets, normalizeProviderHeaders, normalizeStoredProvider } from "../providerHeaders";
import { planSettingsImport, validateSettingsImportPatch, type ExportedProvider, type SettingsImportCommitResult, type SettingsImportPatch } from "../settingsTransfer";
import { DEFAULT_GUIDANCE } from "../settingsDefaults";
import type { Provider, ProviderMutation, ProviderMutationResult, ProviderPendingSecrets, StoredSettings } from "../settingsTypes";
import type { Sender } from "./sender_context";
import { isRecord, type JsonObject } from "./types";

type Mutation = ProviderMutation | { kind: "importSettings"; schemaVersion?: 1 | 2; settings: SettingsImportPatch; providers?: ExportedProvider[] };
type MutationResult = ProviderMutationResult | SettingsImportCommitResult;

export interface ProviderMutationEvent {
  kind: Mutation["kind"];
  id?: string;
  providers?: readonly Provider[];
}

export interface ProviderMutations {
  handle(message: JsonObject, sender: Sender): Promise<MutationResult>;
}
const PROVIDER_ID = /^[\w-]{1,48}$/;
const CONFIGURATION_KEYS: Readonly<Record<string, true>> = {
  name: true, templateId: true, endpoint: true, apiKind: true, streamMode: true,
  credential: true, model: true, headers: true, modelParameters: true, pendingSecrets: true,
};
const configurationFailure = () => ({ ok: false, errorCode: "configuration" } as const);

/** 消息边界只接受服务字段；列表与当前选择始终由后台最新状态派生。 */
function parseProvider(raw: unknown): Provider | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !PROVIDER_ID.test(raw.id)
    || typeof raw.name !== "string" || typeof raw.endpoint !== "string" || typeof raw.model !== "string"
    || typeof raw.credential !== "string" || (raw.templateId !== undefined && typeof raw.templateId !== "string")
    || (raw.apiKind !== "chat_completions" && raw.apiKind !== "responses")
    || (raw.streamMode !== "auto" && raw.streamMode !== "always" && raw.streamMode !== "never")) return null;
  const headers = normalizeProviderHeaders(raw.headers);
  const parameters = normalizeModelParameters(raw.modelParameters);
  if (!headers.ok || !parameters.ok) return null;
  const pendingSecrets = normalizePendingSecrets(raw.pendingSecrets);
  return {
    id: raw.id, name: raw.name, endpoint: raw.endpoint, model: raw.model, credential: raw.credential,
    apiKind: raw.apiKind, streamMode: raw.streamMode,
    ...(raw.templateId === undefined ? {} : { templateId: raw.templateId }),
    headers: headers.headers, modelParameters: parameters.parameters,
    ...(pendingSecrets ? { pendingSecrets } : {}),
  };
}
function mergePendingSecrets(
  current: ProviderPendingSecrets | undefined,
  patch: JsonObject,
): ProviderPendingSecrets | undefined {
  if (Object.hasOwn(patch, "pendingSecrets")) {
    if (patch.pendingSecrets === null || patch.pendingSecrets === undefined) return undefined;
    return normalizePendingSecrets(patch.pendingSecrets);
  }
  if (!current) return undefined;
  const next: ProviderPendingSecrets = { ...current };
  if (typeof patch.credential === "string" && patch.credential.trim().length > 0) delete next.credential;
  if (Array.isArray(patch.headers) && patch.headers.length > 0) delete next.headers;
  return next.credential || next.headers ? next : undefined;
}
function parseOperation(raw: unknown): Mutation | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "importSettings") {
    if (Object.keys(raw).some((key) => key !== "kind" && key !== "settings" && key !== "providers" && key !== "schemaVersion")) return null;
    if (raw.providers !== undefined && !Array.isArray(raw.providers)) return null;
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1 && raw.schemaVersion !== 2) return null;
    const settingsInput = raw.providers !== undefined && isRecord(raw.settings) && !Object.hasOwn(raw.settings, "providers")
      ? { ...raw.settings, providers: raw.providers }
      : raw.settings;
    const inferredVersion: 1 | 2 = raw.schemaVersion === 1 || raw.schemaVersion === 2
      ? raw.schemaVersion
      : raw.providers !== undefined || (isRecord(raw.settings) && Object.hasOwn(raw.settings, "providers")) ? 2 : 1;
    const checked = validateSettingsImportPatch(settingsInput, inferredVersion);
    return checked.ok ? { kind: "importSettings", schemaVersion: inferredVersion, settings: checked.settings, providers: checked.providers } : null;
  }
  if (raw.kind === "add") {
    const provider = parseProvider(raw.provider);
    return provider ? { kind: "add", provider } : null;
  }
  if (typeof raw.id !== "string" || !PROVIDER_ID.test(raw.id)) return null;
  if (raw.kind === "remove" || raw.kind === "select") return { kind: raw.kind, id: raw.id };
  if (raw.kind !== "patch" || !isRecord(raw.patch)
    || Object.keys(raw.patch).some((key) => !Object.hasOwn(CONFIGURATION_KEYS, key))) return null;
  // patch 字段的完整形状在队列内与最新服务合并后校验；id 不可通过 patch 改写。
  return { kind: "patch", id: raw.id, patch: raw.patch };
}

export function createProviderMutations({ runtime, isAllowedSender, onMutated }: {
  runtime: typeof chrome;
  isAllowedSender: (sender: Sender) => boolean;
  onMutated?: (event: ProviderMutationEvent) => void;
}): ProviderMutations {
  let queue: Promise<unknown> = Promise.resolve();
  // Chrome 111 尚无 Promise.withResolvers，回调式存储沿用执行器。
  function read(defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      runtime.storage.local.get(defaults, (stored) => {
        if (runtime.runtime.lastError) reject(new Error("storage_unavailable"));
        else resolve(stored);
      });
    });
  }
  function write(state: Partial<StoredSettings>): Promise<void> {
    return new Promise((resolve, reject) => {
      runtime.storage.local.set(state, () => {
        if (runtime.runtime.lastError) reject(new Error("storage_unavailable"));
        else resolve();
      });
    });
  }
  async function apply(operation: Mutation): Promise<MutationResult> {
    if (operation.kind === "importSettings") {
      const { schemaVersion, settings, providers } = operation;
      const needsProviderState = Boolean(settings.aiProviderId || (providers && providers.length > 0));
      const needsCacheMode = schemaVersion === 1 && settings.aiCacheMode === "session";
      const existing = needsProviderState || settings.sites || settings.guidance || needsCacheMode ? await read({
        ...(needsProviderState ? { providers: [], aiProviderId: "" } : {}),
        ...(settings.sites ? { sites: {} } : {}),
        ...(settings.guidance ? { guidance: DEFAULT_GUIDANCE } : {}),
        ...(needsCacheMode ? { aiCacheMode: "local" } : {}),
      }) : {};
      const currentProviders = Array.isArray(existing.providers)
        ? existing.providers.map(normalizeStoredProvider)
        : [];
      const currentAiProviderId = typeof existing.aiProviderId === "string" ? existing.aiProviderId : "";
      const currentAiCacheMode = existing.aiCacheMode === "session" ? "session" : "local";
      const plan = planSettingsImport({ schemaVersion, settings, providers }, currentProviders, currentAiProviderId, existing.sites, currentAiCacheMode, existing.guidance);
      const writePayload: Partial<StoredSettings> = { ...plan.settingsPatch };
      if (plan.providersToAdd.length > 0) {
        writePayload.providers = [...currentProviders, ...plan.providersToAdd];
      }
      if (Object.keys(writePayload).length) {
        await write(writePayload);
        onMutated?.({
          kind: "importSettings",
          ...(plan.providersToAdd.length > 0 ? { providers: writePayload.providers } : {}),
        });
      }
      const pendingSecretProviders = plan.providersToAdd.filter(
        (item) => Boolean(item.pendingSecrets?.credential || item.pendingSecrets?.headers),
      ).length;
      return {
        ok: true,
        update: plan.settingsPatch,
        skippedProviderId: plan.skippedProviderId,
        addedProviders: plan.providersToAdd.length,
        skippedProviders: plan.providersSkipped.length,
        pendingSecretProviders,
        keptCurrentProvider: plan.keptCurrentProvider,
      };
    }

    const current = await read({ providers: [], aiProviderId: "" });
    let providers = Array.isArray(current.providers) ? current.providers.map(normalizeStoredProvider) : [];
    let aiProviderId = typeof current.aiProviderId === "string" ? current.aiProviderId : "";
    switch (operation.kind) {
      case "add":
        if (providers.some((item) => item.id === operation.provider.id)) return configurationFailure();
        if (!aiProviderId || !providers.some((item) => item.id === aiProviderId)) aiProviderId = operation.provider.id;
        providers = [...providers, operation.provider];
        break;
      case "patch": {
        const index = providers.findIndex((item) => item.id === operation.id);
        if (index < 0) return configurationFailure();
        const nextPending = mergePendingSecrets(providers[index]!.pendingSecrets, operation.patch as JsonObject);
        const provider = parseProvider({
          ...providers[index],
          ...operation.patch,
          pendingSecrets: nextPending,
        });
        if (!provider) return configurationFailure();
        providers[index] = provider;
        break;
      }
      case "remove":
        providers = providers.filter((item) => item.id !== operation.id);
        if (!providers.some((item) => item.id === aiProviderId)) aiProviderId = providers[0]?.id ?? "";
        break;
      case "select":
        if (!providers.some((item) => item.id === operation.id)) return configurationFailure();
        aiProviderId = operation.id;
        break;
    }
    await write({ providers, aiProviderId });
    onMutated?.({
      kind: operation.kind,
      id: operation.kind === "add" ? operation.provider.id : operation.id,
      providers,
    });
    return { ok: true, providers, aiProviderId };
  }
  async function handle(message: JsonObject, sender: Sender): Promise<MutationResult> {
    if (!isAllowedSender(sender)) return configurationFailure();
    const operation = parseOperation(message.operation);
    if (!operation) return configurationFailure();
    const run = queue.then(() => apply(operation));
    // 失败只影响本次提交，后续页面操作仍可继续；router 将原失败回报给调用方。
    queue = run.catch(() => undefined);
    return run;
  }
  return { handle };
}
