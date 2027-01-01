/**
 * [INPUT]: Provider catalog requests and diagnostics projections.
 * [OUTPUT]: Models, catalog completeness and request state.
 * [POS]: Ignores superseded model discovery results.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { ref } from "vue";
import { listModels, type ListModelsRequest } from "@/lib/runtime";
import { describeModelsFailure, failureTraceFrom, modelsFromResult, type FailureTrace } from "./diagnostics";

export function useModelDiscovery() {
  const models = ref<string[]>([]);
  const fetching = ref(false);
  /** 最近一次获取成功；空结果据此区别于“尚未获取” */
  const completed = ref(false);
  const partial = ref(false);
  /** 最近一次失败的原因键；成功或重置后为空 */
  const failureKey = ref("");
  /** 最近一次失败的服务端 trace；没有 HTTP 回包（授权/配置）时为空 */
  const failureTrace = ref<FailureTrace | null>(null);
  let generation = 0;

  function reset(): void {
    generation++;
    models.value = [];
    fetching.value = false;
    completed.value = false;
    partial.value = false;
    failureKey.value = "";
    failureTrace.value = null;
  }

  /** 返回是否成功；被后来者取代的调用返回 false 且不改状态 */
  async function run(request: ListModelsRequest): Promise<boolean> {
    const mine = ++generation;
    fetching.value = true;
    completed.value = false;
    partial.value = false;
    failureKey.value = "";
    failureTrace.value = null;
    const result = await listModels(request);
    if (mine !== generation) return false;
    fetching.value = false;
    if (!result.ok) {
      failureKey.value = describeModelsFailure(result.errorCode);
      failureTrace.value = failureTraceFrom(result, "unavailable") ?? null;
      return false;
    }
    models.value = modelsFromResult(result);
    completed.value = true;
    partial.value = result.partial === true;
    return true;
  }

  return { models, fetching, completed, partial, failureKey, failureTrace, reset, run };
}
