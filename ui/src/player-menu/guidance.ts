import { shouldShowGuidance, type GuidanceMark } from "../../../extension/src/onboardingPolicy";
import type { GuidanceState } from "../../../extension/src/settingsTypes";
export interface GuidancePort {
  read(): Promise<GuidanceState>;
  mark(mark: GuidanceMark): Promise<{ ok: boolean }>;
  dismissAi(): Promise<{ ok: boolean }>;
}

export function coachProgress(step: number, count: number) {
  const total = Math.min(count, 3);
  const index = Math.max(0, Math.min(step, Math.max(0, total - 1)));
  return { index, total, last: index + 1 >= total };
}
export function createPlaybackGuidance(port: GuidancePort) {
  const marks = new Set<GuidanceMark>();
  return {
    async showOnce(mark: GuidanceMark): Promise<boolean> {
      if (marks.has(mark)) return false;
      marks.add(mark);
      try {
        const current = await port.read();
        if (!shouldShowGuidance(current, mark)) return false;
        const result = await port.mark(mark);
        if (!result.ok) {
          marks.delete(mark);
          return false;
        }
        return true;
      } catch {
        marks.delete(mark);
        return false;
      }
    },
    dismissAi: () => port.dismissAi(),
  };
}
