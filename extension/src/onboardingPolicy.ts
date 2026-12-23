import type { GuidanceState, GuidancePromptCount } from "./settingsTypes";

export type GuidanceMark = "entrySeen" | "settingsSeen" | "panelSeen" | "aiCostAcknowledged";
export interface AiPromptContext {
  eligiblePlayback: boolean;
  hasHumanSubtitleInMyLanguage: boolean;
  providerConnected: boolean;
  shownThisPlayback: boolean;
}
export interface AiPromptClaim { allowed: boolean; guidance: GuidanceState }
export const AI_DEMAND_PROMPT_LIMIT = 3;

export function shouldShowGuidance(guidance: GuidanceState, mark: GuidanceMark): boolean {
  return !guidance[mark];
}
export function markGuidanceSeen(guidance: GuidanceState, mark: GuidanceMark): GuidanceState {
  return guidance[mark] ? guidance : { ...guidance, [mark]: true };
}
export function aiDemandPromptEligible(guidance: GuidanceState, context: AiPromptContext): boolean {
  return context.eligiblePlayback && !context.hasHumanSubtitleInMyLanguage && !context.providerConnected
    && !context.shownThisPlayback && !guidance.aiPromptDismissed && guidance.aiPromptCount < AI_DEMAND_PROMPT_LIMIT;
}
/** 纯策略计算一次曝光后的计数，后台预约只读取资格。 */
export function claimAiDemandPrompt(guidance: GuidanceState, context: AiPromptContext): AiPromptClaim {
  if (!aiDemandPromptEligible(guidance, context)) return { allowed: false, guidance };
  return { allowed: true, guidance: { ...guidance, aiPromptCount: (guidance.aiPromptCount + 1) as GuidancePromptCount } };
}
export function dismissAiDemandPrompts(guidance: GuidanceState): GuidanceState {
  return guidance.aiPromptDismissed ? guidance : { ...guidance, aiPromptDismissed: true };
}
