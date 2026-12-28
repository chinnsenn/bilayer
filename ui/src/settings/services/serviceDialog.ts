/**
 * [INPUT]: 依赖 Vue、服务校验、授权与后台服务操作。
 * [OUTPUT]: 提供新增与编辑服务共用的草稿状态机。
 * [POS]: 服务表单的测试、发现与保存事务边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { computed, ref, shallowRef, type Ref } from "vue";
import { DEFAULT_MODEL_PARAMETERS } from "../../../../extension/src/settingsDefaults";
import { endpointMatchesApiKind } from "../../../../extension/src/providerProtocol";
import {
  normalizeModelParameters, normalizeProviderHeaders, type HeaderValidation, type ModelParameterValidation,
} from "../../../../extension/src/providerHeaders";
import type {
  ApiKind, StreamMode, ModelParameters, Provider, ProviderConfiguration, ProviderHeader,
} from "../../../../extension/src/settingsTypes";
import { testProvider } from "@/lib/runtime";
import { inspectEndpointInput, type EndpointIssue } from "./endpoint";
import { isKeylessEndpoint } from "./presets";
import { requestEndpointPermission } from "./permissions";
import { addProvider, patchProvider, commitProviders, isValidModel } from "./providerOps";
import { draftFromTemplate, type TemplateEntry } from "./presets";
import { useModelDiscovery } from "./useModelDiscovery";

import { describeConnectionTest, type ConnectionTestCopy } from "./diagnostics";

export type ParameterInputs = Record<keyof ModelParameters, string>;
export interface ServiceDraft {
  id: string;
  apiKind: ApiKind;
  streamMode: StreamMode;
  name: string;
  endpoint: string;
  credential: string;
  model: string;
  templateId?: string;
  headers: ProviderHeader[];
  parameters: ParameterInputs;
}
/** 新增对话框的步骤序号；页内编辑也停在 3，让共用表单显示测试区 */
export type ServiceStep = 1 | 2 | 3;
export interface ServiceFormState {
  draft: Ref<ServiceDraft>;
  step: Ref<ServiceStep>;
  busy: Ref<boolean>;
  testing: Ref<boolean>;
  /** 最近一次编辑后是否已有通过的测试；保存按钮与引导共用。 */
  tested: Readonly<Ref<boolean>>;
  errorKey: Ref<string>;
  saveError: Ref<string>;
  result: Ref<ConnectionTestCopy | null>;
  headerValidation: Readonly<Ref<HeaderValidation>>;
  parameterValidation: Readonly<Ref<ModelParameterValidation>>;
  endpoint: Readonly<Ref<string | null>>;
  endpointIssue: Readonly<Ref<EndpointIssue | null>>;
  apiKindMismatch: Readonly<Ref<boolean>>;
  credentialMissing: Readonly<Ref<boolean>>;
  safariUaRow: Readonly<Ref<number>>;
  discovery: Pick<ReturnType<typeof useModelDiscovery>, "models" | "fetching" | "completed" | "partial" | "failureKey" | "failureTrace">;
  catalogMissingSavedModel: Readonly<Ref<boolean>>;
  update: <K extends keyof ServiceDraft>(key: K, value: ServiceDraft[K]) => void;
  discover: () => Promise<boolean>;
  goTo: (step: ServiceStep) => void;
}
function parameterInputs(parameters: ModelParameters): ParameterInputs {
  return {
    temperature: parameters.temperature === null ? "" : String(parameters.temperature),
    top_p: parameters.top_p === null ? "" : String(parameters.top_p),
    max_tokens: parameters.max_tokens === null ? "" : String(parameters.max_tokens),
  };
}
function emptyDraft(): ServiceDraft {
  return {
    id: "", name: "", endpoint: "", credential: "", model: "", headers: [],
    apiKind: "chat_completions", streamMode: "auto",
    parameters: parameterInputs(DEFAULT_MODEL_PARAMETERS),
  };
}

export function useServiceDialog(browser: () => "safari" | "other") {
  const draft = shallowRef<ServiceDraft>(emptyDraft());
  const step = ref<ServiceStep>(1);
  const busy = ref(false);
  const testing = ref(false);
  const saving = ref(false);
  const tested = ref(false);
  const result = shallowRef<ConnectionTestCopy | null>(null);
  const errorKey = ref("");
  const saveError = ref("");
  const savedModel = ref<string | null>(null);
  const modelDiscovery = useModelDiscovery();
  const discovery = { ...modelDiscovery, fetching: ref(false) };
  const catalogMissingSavedModel = computed(() => savedModel.value !== null && draft.value.model === savedModel.value
    && !discovery.fetching.value && discovery.completed.value && !discovery.partial.value
    && !discovery.models.value.includes(savedModel.value));
  const headerValidation = computed(() => normalizeProviderHeaders(draft.value.headers));
  const parameterValidation = computed(() => normalizeModelParameters(draft.value.parameters));
  const endpointCheck = computed(() => inspectEndpointInput(draft.value.endpoint, draft.value.apiKind));
  const endpoint = computed(() => endpointCheck.value.endpoint);
  const endpointIssue = computed(() => endpointCheck.value.issue);
  // 空端点表示使用 apiKind 推导的官方默认端点，因此不参与匹配；显式端点必须与所选协议后缀一致
  const apiKindMismatch = computed(() => {
    const value = endpoint.value;
    return value !== null && value !== "" && !endpointMatchesApiKind(value, draft.value.apiKind);
  });
  // 与后台 providerIsConfigured 同口径：只有本机 Ollama 精确端点免密钥，其余必须有密钥
  const credentialMissing = computed(() => draft.value.credential.trim() === "" && !isKeylessEndpoint(endpoint.value ?? ""));
  const safariUaRow = computed(() => browser() === "safari"
    ? draft.value.headers.findIndex((header) => header.name.toLowerCase() === "user-agent") : -1);
  const valid = computed(() => headerValidation.value.ok && parameterValidation.value.ok && !credentialMissing.value
    && endpoint.value !== null && !apiKindMismatch.value && isValidModel(draft.value.model) && safariUaRow.value === -1);
  let generation = 0;
  let active = false;
  let editing = false;
  let discoveryAttempt = 0;
  let discoveryPromise: Promise<boolean> | null = null;
  let discoverySnapshot: { models: string[]; completed: boolean; partial: boolean; failureKey: string; failureTrace: typeof modelDiscovery.failureTrace.value } | null = null;

  function cancelDiscovery(keepDiscovery: boolean): void {
    const pending = discoveryPromise !== null;
    discoveryAttempt++;
    if (keepDiscovery && pending) discardPendingDiscoveryResult();
    discoveryPromise = null;
    discovery.fetching.value = false;
    if (!keepDiscovery) {
      modelDiscovery.reset();
      discoverySnapshot = null;
      return;
    }
    if (pending) discoverySnapshot = null;
  }
  function discardPendingDiscoveryResult(): void {
    if (!discoveryPromise) return;
    const snapshot = discoverySnapshot;
    modelDiscovery.reset();
    if (snapshot) {
      modelDiscovery.models.value = snapshot.models;
      modelDiscovery.completed.value = snapshot.completed;
      modelDiscovery.partial.value = snapshot.partial;
      modelDiscovery.failureKey.value = snapshot.failureKey;
      modelDiscovery.failureTrace.value = snapshot.failureTrace;
    }
  }

  function invalidate(keepDiscovery = false): void {
    generation++;
    busy.value = false;
    testing.value = false;
    tested.value = false;
    result.value = null;
    errorKey.value = "";
    saveError.value = "";
    cancelDiscovery(keepDiscovery);
  }
  function open(provider?: Provider): void {
    invalidate();
    active = true;
    editing = provider !== undefined;
    savedModel.value = provider?.model ?? null;
    draft.value = provider ? {
      id: provider.id,
      apiKind: provider.apiKind,
      streamMode: provider.streamMode,
      name: provider.name,
      endpoint: provider.endpoint,
      credential: provider.credential,
      model: provider.model,
      templateId: provider.templateId,
      headers: provider.headers.map((header) => ({ ...header })),
      parameters: parameterInputs(provider.modelParameters),
    } : emptyDraft();
    tested.value = provider !== undefined;
    step.value = provider ? 3 : 1;
  }
  function close(): void {
    active = false;
    savedModel.value = null;
    invalidate();
    draft.value = emptyDraft();
    step.value = 1;
  }
  function goTo(value: ServiceStep): void {
    step.value = value;
  }
  function pickTemplate(entry: TemplateEntry): void {
    if (draft.value.templateId !== entry.id) {
      invalidate();
      draft.value = { ...emptyDraft(), ...draftFromTemplate(entry), id: crypto.randomUUID() };
    }
    step.value = 2;
  }
  function update<K extends keyof ServiceDraft>(key: K, value: ServiceDraft[K]): void {
    if (editing && key === "name") {
      draft.value = { ...draft.value, [key]: value };
      saveError.value = "";
      return;
    }
    // 名称、模型、流式模式与参数不影响 /models 列表结果，修改时保留已获取的候选模型
    invalidate(key === "model" || key === "name" || key === "streamMode" || key === "parameters");
    draft.value = { ...draft.value, [key]: value };
  }
  function configuration(requireModel = true): ProviderConfiguration | null {
    const headers = headerValidation.value;
    const parameters = parameterValidation.value;
    if (!headers.ok || !parameters.ok || credentialMissing.value || endpoint.value === null
      || apiKindMismatch.value || safariUaRow.value !== -1) return null;
    if (requireModel && !isValidModel(draft.value.model)) return null;
    return {
      name: draft.value.name,
      apiKind: draft.value.apiKind,
      streamMode: draft.value.streamMode,
      endpoint: endpoint.value,
      credential: draft.value.credential,
      model: draft.value.model,
      templateId: draft.value.templateId,
      headers: headers.headers,
      modelParameters: parameters.parameters,
    };
  }
  async function authorize(provider: ProviderConfiguration): Promise<boolean> {
    if (provider.endpoint === "") return true;
    return await requestEndpointPermission(provider.endpoint) === "granted";
  }
  async function runTest(): Promise<void> {
    if (busy.value) return;
    const provider = configuration();
    if (!provider) return;
    const mine = ++generation;
    busy.value = true;
    testing.value = true;
    tested.value = false;
    result.value = null;
    errorKey.value = "";
    saveError.value = "";
    try {
      const allowed = await authorize(provider);
      if (!active || mine !== generation) return;
      if (!allowed) {
        errorKey.value = "providerErrorPermissionDenied";
        return;
      }
      const response = await testProvider({ kind: "draft", provider });
      if (!active || mine !== generation) return;
      const copy = describeConnectionTest(response);
      result.value = copy;
      tested.value = copy.passed;
    } finally {
      if (mine === generation) {
        busy.value = false;
        testing.value = false;
      }
    }
  }
  function discover(): Promise<boolean> {
    if (discoveryPromise) return discoveryPromise;
    if (busy.value) return Promise.resolve(false);
    const provider = configuration(false);
    if (!provider) return Promise.resolve(false);
    const mine = generation;
    const attempt = ++discoveryAttempt;
    // 新一轮发现会重新申请授权：上一次被拒绝的提示不能留到成功结果旁边。
    if (errorKey.value === "providerErrorPermissionDenied") errorKey.value = "";
    discoverySnapshot = {
      models: modelDiscovery.models.value,
      completed: modelDiscovery.completed.value,
      partial: modelDiscovery.partial.value,
      failureKey: modelDiscovery.failureKey.value,
      failureTrace: modelDiscovery.failureTrace.value,
    };
    discovery.fetching.value = true;
    const pending = (async (): Promise<boolean> => {
      try {
        const allowed = await authorize(provider);
        if (!active || mine !== generation || attempt !== discoveryAttempt) return false;
        if (!allowed) {
          modelDiscovery.reset();
          errorKey.value = "providerErrorPermissionDenied";
          return false;
        }
        const succeeded = await modelDiscovery.run({ target: { kind: "draft", provider } });
        return active && mine === generation && attempt === discoveryAttempt && succeeded;
      } finally {
        if (attempt === discoveryAttempt) {
          discovery.fetching.value = false;
          discoveryPromise = null;
          discoverySnapshot = null;
        }
      }
    })();
    discoveryPromise = pending;
    return pending;
  }
  async function save(modelOnly = false): Promise<boolean> {
    if (busy.value || !tested.value) return false;
    const configurationValue = configuration();
    if (!configurationValue) return false;
    const provider: Provider = { ...configurationValue, id: draft.value.id };
    const mine = ++generation;
    discardPendingDiscoveryResult();
    saving.value = true;
    busy.value = true;
    saveError.value = "";
    try {
      await commitProviders(editing
        ? patchProvider(provider.id, modelOnly ? { model: provider.model } : configurationValue)
        : addProvider(provider));
      return active && mine === generation;
    } catch {
      if (active && mine === generation) saveError.value = "providerWriteFailed";
      return false;
    } finally {
      saving.value = false;
      if (mine === generation) busy.value = false;
    }
  }
  return {
    draft, step, busy, testing, saving, tested, result, errorKey, saveError, discovery, catalogMissingSavedModel, headerValidation, parameterValidation,
    endpoint, endpointIssue, apiKindMismatch, credentialMissing, safariUaRow, valid, open, close, goTo, pickTemplate, update,
    runTest, discover, save,
  };
}
