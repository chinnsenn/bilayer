import { describe, expect, it } from "vitest";
import { stepValue } from "./stepper";
describe("stepValue", () => {
  it("keeps decimal increments reversible without floating point drift", () => {
    const bounds = { min: -1, max: 1, step: .1 };
    let value = 0;
    for (let index = 0; index < 3; index++) value = stepValue(value, 1, bounds);
    expect(value).toBe(.3);
    for (let index = 0; index < 3; index++) value = stepValue(value, -1, bounds);
    expect(value).toBe(0);
  });
  it("clamps both directions including a final partial step", () => {
    const bounds = { min: -.25, max: .25, step: .1 };
    expect(stepValue(.2, 1, bounds)).toBe(.25);
    expect(stepValue(.25, 1, bounds)).toBe(.25);
    expect(stepValue(-.2, -1, bounds)).toBe(-.25);
    expect(stepValue(-.25, -1, bounds)).toBe(-.25);
  });
  it("preserves an off-grid value and scientific decimal steps", () => {
    expect(stepValue(1.05, 1, { min: 0, max: 2, step: .1 })).toBe(1.15);
    expect(stepValue(2e-7, 1, { min: 0, max: 1e-6, step: 1e-7 })).toBe(3e-7);
    expect(stepValue(0, -1, { min: 0, max: 0, step: .1 })).toBe(0);
  });
});
