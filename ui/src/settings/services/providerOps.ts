import { normalizeStoredProvider } from "../../../../extension/src/providerHeaders";
import type { Provider, ProviderMutation, ProviderPendingSecrets } from "../../../../extension/src/settingsTypes";
import { mutateProvider } from "@/lib/runtime";

export const addProvider = (provider: Provider): ProviderMutation => ({ kind: "add", provider });
export const patchProvider = (
  id: string,
  patch: Partial<Omit<Provider, "id" | "pendingSecrets">> & { pendingSecrets?: ProviderPendingSecrets | null },
): ProviderMutation => ({ kind: "patch", id, patch });
export const removeProvider = (id: string): ProviderMutation => ({ kind: "remove", id });

/** 只等待后台成功提交，不在页面读改写列表或决定初选。 */
export async function commitProviders(operation: ProviderMutation): Promise<Provider[]> {
  const result = await mutateProvider(operation);
  if (!result.ok) throw new Error(result.errorCode);
  return result.providers;
}

/** 界面显示用：逐条规范化存储读入值，空列表直接展示添加入口。 */
export function visibleProviders(stored: readonly Provider[]): Provider[] {
  return stored.map(normalizeStoredProvider);
}

/** 当前选中的服务；与列表同一读入边界，费用判定不读未解析字段 */
export function selectedProvider(stored: readonly Provider[], id: string): Provider | null {
  return visibleProviders(stored).find((item) => item.id === id) ?? null;
}


/** 与后台 MODEL_PATTERN 一致：1–120 个字符，不含空白与控制字符 */
export const isValidModel = (value: string): boolean => /^[^\s\x00-\x1f]{1,120}$/.test(value);
