import { describe, expect, it } from "vitest";
import {
  createDrawerMotionController,
  settingsDrawerInputModeFromClick,
  type DrawerMotionState,
} from "./drawerMotion";

const CLOSE = "BILAYER_SETTINGS_DRAWER_CLOSE";
const EXPECTED_ORIGIN = "https://preview.example";

function createHarness(reducedMotion = false) {
  let prefersReducedMotion = reducedMotion;
  let state: DrawerMotionState;
  const frameWindow = {};
  const listeners = new Set<(event: MessageEvent) => void>();
  const target = {
    addEventListener(_type: "message", listener: (event: MessageEvent) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: "message", listener: (event: MessageEvent) => void) {
      listeners.delete(listener);
    },
  };
  const controller = createDrawerMotionController({
    isReducedMotion: () => prefersReducedMotion,
    isTrustedCloseMessage: (event) => event.source === frameWindow && event.origin === EXPECTED_ORIGIN,
    onStateChange: (next) => { state = next; },
  });
  state = controller.state;
  controller.connect(target);

  return {
    controller,
    get state() { return state; },
    listeners,
    frameWindow,
    setReducedMotion(value: boolean) { prefersReducedMotion = value; },
    post(data: unknown, overrides: { source?: unknown; origin?: string } = {}) {
      const event = {
        source: frameWindow,
        origin: EXPECTED_ORIGIN,
        data,
        ...overrides,
      } as MessageEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

describe("drawerMotion preview consumer", () => {
  it("keeps the iframe mounted through pointer exit and ignores an interrupted stale leave", () => {
    const harness = createHarness();
    harness.controller.close("pointer");
    const interruptedGeneration = harness.state.generation;

    expect(harness.state).toMatchObject({ open: false, mounted: true, animate: true, phase: "closing" });
    harness.controller.open();
    expect(harness.state).toMatchObject({ open: true, mounted: true, phase: "open" });
    expect(harness.controller.finishExit(interruptedGeneration)).toBe(false);
    expect(harness.state).toMatchObject({ open: true, mounted: true, phase: "open" });

    harness.controller.close("pointer");
    const activeGeneration = harness.state.generation;
    expect(harness.controller.finishExit(activeGeneration)).toBe(true);
    expect(harness.state).toMatchObject({ open: false, mounted: true, animate: false, phase: "closed" });
    harness.controller.open();
    expect(harness.state).toMatchObject({ open: true, mounted: true, phase: "open" });
  });

  it("handles source/origin-validated CLOSE, keyboard activation and reduced motion immediately", () => {
    const harness = createHarness();
    harness.post({ type: CLOSE, inputMode: "pointer" }, { source: {}, origin: EXPECTED_ORIGIN });
    expect(harness.state.open).toBe(true);
    harness.post({ type: CLOSE, inputMode: "pointer" }, { source: harness.frameWindow, origin: "https://attacker.example" });
    expect(harness.state.open).toBe(true);

    harness.post({ type: CLOSE, inputMode: "pointer" });
    expect(harness.state).toMatchObject({ open: false, mounted: true, animate: true, phase: "closing" });
    harness.controller.open();
    harness.post({ type: CLOSE, inputMode: "keyboard" });
    expect(harness.state).toMatchObject({ open: false, mounted: true, animate: false, phase: "closed" });

    harness.controller.open("keyboard");
    expect(harness.state).toMatchObject({ open: true, mounted: true, animate: false, phase: "open" });
    harness.controller.close("keyboard");

    harness.controller.open();
    harness.setReducedMotion(true);
    harness.post({ type: CLOSE, inputMode: "pointer" });
    expect(harness.state).toMatchObject({ open: false, mounted: true, animate: false, phase: "closed" });
    harness.controller.open("pointer");
    expect(harness.state).toMatchObject({ open: true, mounted: true, animate: false, phase: "open" });
  });

  it("routes keyboard and pointer bar activations correctly and releases its listener on unmount", () => {
    const harness = createHarness();
    expect(settingsDrawerInputModeFromClick({ detail: 0 })).toBe("keyboard");
    expect(settingsDrawerInputModeFromClick({ detail: 1 })).toBe("pointer");

    harness.controller.close(settingsDrawerInputModeFromClick({ detail: 0 }));
    expect(harness.state).toMatchObject({ open: false, animate: false, phase: "closed" });
    const generation = harness.state.generation;
    harness.controller.dispose();

    expect(harness.listeners.size).toBe(0);
    expect(harness.state).toMatchObject({ open: false, mounted: false, phase: "closed" });
    expect(harness.controller.finishExit(generation)).toBe(false);
    harness.post({ type: CLOSE, inputMode: "pointer" });
    expect(harness.state).toMatchObject({ open: false, mounted: false, phase: "closed" });
  });
});
