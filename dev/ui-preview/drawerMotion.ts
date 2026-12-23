export type DrawerMotionInputMode = "keyboard" | "pointer";
export type DrawerMotionPhase = "open" | "closing" | "closed";

export interface DrawerMotionState {
  open: boolean;
  mounted: boolean;
  animate: boolean;
  phase: DrawerMotionPhase;
  generation: number;
}

interface MessageTarget {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

interface DrawerMotionOptions {
  isReducedMotion(): boolean;
  isTrustedCloseMessage(event: MessageEvent): boolean;
  onStateChange(state: DrawerMotionState): void;
}

export function settingsDrawerInputModeFromClick(event: { detail: number }): DrawerMotionInputMode {
  return event.detail === 0 ? "keyboard" : "pointer";
}

export function createDrawerMotionController({
  isReducedMotion,
  isTrustedCloseMessage,
  onStateChange,
}: DrawerMotionOptions) {
  let state: DrawerMotionState = {
    open: true,
    mounted: true,
    animate: !isReducedMotion(),
    phase: "open",
    generation: 0,
  };
  let disposed = false;
  let messageTarget: MessageTarget | null = null;

  function publish(): void {
    onStateChange({ ...state });
  }

  function close(inputMode: DrawerMotionInputMode = "pointer"): void {
    if (disposed || !state.open) return;
    const animate = inputMode !== "keyboard" && !isReducedMotion();
    state = {
      ...state,
      open: false,
      animate,
      phase: animate ? "closing" : "closed",
      generation: state.generation + 1,
    };
    publish();
  }

  function open(inputMode: DrawerMotionInputMode = "pointer"): void {
    if (disposed || state.open) return;
    state = {
      ...state,
      open: true,
      animate: inputMode !== "keyboard" && !isReducedMotion(),
      phase: "open",
      generation: state.generation + 1,
    };
    publish();
  }

  function handleMessage(event: MessageEvent): void {
    if (disposed || !isTrustedCloseMessage(event)) return;
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null || !("type" in data)
      || data.type !== "BILAYER_SETTINGS_DRAWER_CLOSE") return;
    const inputMode = "inputMode" in data && data.inputMode === "keyboard" ? "keyboard" : "pointer";
    close(inputMode);
  }

  function connect(target: MessageTarget): void {
    if (disposed || messageTarget) return;
    messageTarget = target;
    target.addEventListener("message", handleMessage);
  }

  function finishExit(generation: number): boolean {
    if (disposed || state.phase !== "closing" || state.generation !== generation) return false;
    state = { ...state, animate: false, phase: "closed" };
    publish();
    return true;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    messageTarget?.removeEventListener("message", handleMessage);
    messageTarget = null;
    state = {
      ...state,
      open: false,
      mounted: false,
      animate: false,
      phase: "closed",
      generation: state.generation + 1,
    };
    publish();
  }

  return {
    close,
    connect,
    dispose,
    finishExit,
    open,
    get state(): DrawerMotionState {
      return { ...state };
    },
  };
}
