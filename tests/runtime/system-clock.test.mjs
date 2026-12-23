import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const timerNames = "(?:setTimeout|clearTimeout|setInterval|clearInterval)";
const shorthandTimer = new RegExp(`(?:\\{|,)\\s*${timerNames}\\s*(?:,|})`);
const explicitTimer = new RegExp(`(?:\\{|,)\\s*(${timerNames})\\s*:\\s*\\1\\s*(?:,|})`);

function sourceFiles(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

test("production source does not pass timer methods as unbound object values", () => {
  const roots = [join(projectRoot, "extension/src"), join(projectRoot, "entrypoints")];
  const violations = roots.flatMap((root) => sourceFiles(root)).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return shorthandTimer.test(source) || explicitTimer.test(source) ? [path] : [];
  });
  assert.deepEqual(violations, [], `unbound timer object values found:\n${violations.join("\n")}`);
});

test("systemClock invokes global timers with globalThis as receiver", async () => {
  const calls = [];
  const { modules } = await loadModuleGraph({
    modules: { clock: new URL("../../extension/src/systemClock.ts", import.meta.url) },
    globals: {
      setTimeout: function (callback, milliseconds) {
        if (this !== this.globalThis) throw new Error("setTimeout receiver mismatch");
        calls.push(["set", milliseconds]);
        return 7;
      },
      clearTimeout: function (handle) {
        if (this !== this.globalThis) throw new Error("clearTimeout receiver mismatch");
        calls.push(["clear", handle]);
      },
    },
  });
  const handle = modules.clock.systemClock.setTimeout(() => {}, 123);
  modules.clock.systemClock.clearTimeout(handle);
  assert.deepEqual(calls, [["set", 123], ["clear", 7]]);
});
