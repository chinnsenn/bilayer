export interface StepBounds { min: number; max: number; step: number }
function decimalPlaces(value: number): number {
  const [coefficient = "", exponent = "0"] = String(value).split("e");
  return Math.max(0, (coefficient.split(".")[1]?.length || 0) - Number(exponent));
}
export function stepValue(value: number, direction: -1 | 1, { min, max, step }: StepBounds): number {
  const precision = Math.min(100, Math.max(decimalPlaces(value), decimalPlaces(step)));
  const candidate = Number((value + direction * step).toFixed(precision));
  return Math.min(max, Math.max(min, candidate));
}
