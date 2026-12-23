export const systemClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (callback: () => void, milliseconds: number): number => globalThis.setTimeout(callback, milliseconds) as unknown as number,
  clearTimeout: (handle: number | undefined): void => { globalThis.clearTimeout(handle); },
});
