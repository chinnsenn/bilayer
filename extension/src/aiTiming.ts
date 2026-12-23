
/** 首句等待上限：AI 字幕在第一句出现前最多暂停播放这么久。 */
export const AI_FIRST_CUE_WAIT_MS = 3000;

/** 服务测试按真实首行窗口分级：10 秒内适合，20 秒内仍可完成，超过 20 秒实际块会失败。 */
export const PROVIDER_FIRST_LINE_SUITABLE_MS = 10000;
export const PROVIDER_FIRST_LINE_LIMIT_MS = 20000;

export type ProviderLatencyTier = "suitable" | "slow" | "too_slow";

export function providerLatencyTier(firstLineMs: number): ProviderLatencyTier {
  if (firstLineMs <= PROVIDER_FIRST_LINE_SUITABLE_MS) return "suitable";
  if (firstLineMs <= PROVIDER_FIRST_LINE_LIMIT_MS) return "slow";
  return "too_slow";
}
