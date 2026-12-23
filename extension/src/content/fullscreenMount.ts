
import type {
  DocumentWithWebkitFullscreen,
  FullscreenTargetPredicate,
  MountHost,
  MountTargetResolver
} from "./types";

function pickMountTarget(
  defaultTargetResolver?: MountTargetResolver,
  fullscreenTargetPredicate?: FullscreenTargetPredicate
): Element | null {
  try {
    // Safari 只在 document 上暴露 webkit 前缀的全屏元素，标准 lib.dom 未声明该成员。
    const fromWebkit = (document as DocumentWithWebkitFullscreen).webkitFullscreenElement ?? null;
    if (fromWebkit && (!fullscreenTargetPredicate || fullscreenTargetPredicate(fromWebkit))) return fromWebkit;
    const fromStandard = document.fullscreenElement ?? null;
    if (fromStandard && (!fullscreenTargetPredicate || fullscreenTargetPredicate(fromStandard))) return fromStandard;
  } catch {
    // Some embedder contexts throw on document.fullscreenElement access; fall through.
  }
  if (typeof defaultTargetResolver === "function") {
    try { return defaultTargetResolver() ?? null; } catch { return null; }
  }
  return document.documentElement;
}

function reparentHost(host: MountHost | null, target: Element | null): void {
  if (!host || !target) return;
  if (host.parentNode === target) return;
  target.append(host);
}

function reparentHostToTarget(host: MountHost | null, resolver: MountTargetResolver): void {
  if (!host) return;
  if (!host.isConnected && host.parentNode === null) {
    // Host was detached externally; skip until caller remounts.
    return;
  }
  const target = resolver();
  if (!target) return;
  if (host.__bilayer_mountedKey === target) return;
  reparentHost(host, target);
  host.__bilayer_mountedKey = target;
}

function installFullscreenHostManagement(
  host: MountHost | null,
  defaultTargetResolver?: MountTargetResolver,
  fullscreenTargetPredicate?: FullscreenTargetPredicate
): void {
  if (!host) return;
  if (host.__fullscreenInstalled) return;
  host.__fullscreenInstalled = true;

  const handler = (): void => {
    // Run before site handlers; normal playback returns to the adapter root,
    // while fullscreen remains scoped to the browser's active fullscreen element.
    reparentHostToTarget(host, () => pickMountTarget(defaultTargetResolver, fullscreenTargetPredicate));
  };

  document.addEventListener("fullscreenchange", handler, { capture: true });
}

function bindFullscreenChange(doc: DocumentWithWebkitFullscreen, onChange?: () => void): () => void {
  if (!onChange) return () => {};
  const activeElement = () => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  let current = activeElement();
  const handler = (): void => {
    const next = activeElement();
    if (next === current) return;
    current = next;
    onChange();
  };
  doc.addEventListener("fullscreenchange", handler, true);
  doc.addEventListener("webkitfullscreenchange", handler, true);
  return () => {
    doc.removeEventListener("fullscreenchange", handler, true);
    doc.removeEventListener("webkitfullscreenchange", handler, true);
  };
}

export { pickMountTarget, installFullscreenHostManagement, bindFullscreenChange };
