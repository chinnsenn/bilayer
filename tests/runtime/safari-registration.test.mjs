
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
import { assertInstalledPluginPaths, parsePluginPaths } from "../../scripts/safari-registration.mjs";

const ID = "com.chinnsenn.bilayer.Extension";
const INSTALLED = "/Applications/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
const BUILT = "/Users/developer/Bilayer/build/DerivedData/Build/Products/Release/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
const WORKTREE = "/Users/developer/Bilayer/.worktrees/install fix/build/DerivedData/Build/Products/Release/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
const CLI = fileURLToPath(new URL("../../scripts/safari-registration.mjs", import.meta.url));
const SHELL_HELPER = fileURLToPath(new URL("../../scripts/safari-registration.sh", import.meta.url));

function record(path, { id = ID, tag = "+", version = VERSION, inline = false } = {}) {
  const header = `${tag} ${id}(${version})`;
  return inline ? `${header} UUID ${path}\n` : `${header}\n    ${path}\n`;
}

function verify(input) {
  return spawnSync(process.execPath, [CLI, "verify", ID, INSTALLED], { input, encoding: "utf8" });
}

test("parses every registration state and preserves paths with spaces for the exact ID", () => {
  const input = record("/Applications/Other.app/Contents/PlugIns/Other.appex", { id: `${ID}.Other` })
    + record(BUILT, { tag: "=" })
    + record(WORKTREE, { tag: "-", inline: true })
    + record(INSTALLED, { tag: "!" })
    + record(INSTALLED, { tag: "?", version: "0.8.0" })
    + record(INSTALLED, { tag: "" })
    + "\n5 plug-ins\n";
  assert.deepEqual(parsePluginPaths(input.replaceAll("\n", "\r\n"), ID), [BUILT, WORKTREE, INSTALLED]);
});

test("preserves parentheses in a standalone path instead of treating it as a header", () => {
  const path = "/Users/developer/Bilayer (archive)/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex";
  assert.deepEqual(parsePluginPaths(record(path), ID), [path]);
});

test("rejects a target registration without a path even when another record is valid", () => {
  assert.throws(() => parsePluginPaths(record(INSTALLED) + `= ${ID}(0.8.0)\n`, ID), /无法解析/);
});

test("rejects paths without an enclosing app before they can reach unregistration", () => {
  assert.throws(() => parsePluginPaths(record("/tmp/Standalone.appex"), ID), /不支持/);
});

test("accepts only the exact installed appex and rejects missing or foreign registrations", () => {
  assertInstalledPluginPaths([INSTALLED], INSTALLED);
  for (const paths of [[], [BUILT], [INSTALLED, WORKTREE], [`${INSTALLED}.backup`]]) {
    assert.throws(() => assertInstalledPluginPaths(paths, INSTALLED), /扩展必须仅登记/);
  }
});

test("CLI prints the installed path and succeeds when all versions resolve there", () => {
  const result = verify(record(INSTALLED) + record(INSTALLED, { version: "0.8.0" }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /pluginkit/);
  assert.ok(result.stdout.includes(INSTALLED));
});

test("CLI prints installed, main checkout and worktree paths and fails on duplicate copies", () => {
  const result = verify(record(INSTALLED) + record(BUILT) + record(WORKTREE));
  assert.equal(result.status, 1);
  for (const path of [INSTALLED, BUILT, WORKTREE]) assert.ok(result.stdout.includes(path));
  assert.match(result.stderr, /扩展必须仅登记/);
});

test("CLI fails on empty or unparseable query output", () => {
  for (const input of ["", "unrecognized output\n", `+ ${ID}(${VERSION})\n`]) {
    const result = verify(input);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /扩展必须仅登记|无法解析/);
  }
});

test("paths CLI emits unregistration inputs without diagnostic text", () => {
  const result = spawnSync(process.execPath, [CLI, "paths", ID], {
    input: record(BUILT) + record(WORKTREE), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${BUILT}\n${WORKTREE}\n`);
});

test.each([[0, 0], [1, 1], [1, 0], [0, 1], [2, 42]])(
  "cleanup continues under strict Bash when pluginkit exits %i and lsregister exits %i",
  (pluginStatus, lsStatus) => {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", `
      source "$1"
      PLUGIN_STATUS="$2"
      LS_STATUS="$3"
      pluginkit() {
        if (( PLUGIN_STATUS )); then printf 'remove: no plugin at %s\\n' "$2" >&2; fi
        return "$PLUGIN_STATUS"
      }
      fixture_lsregister() {
        if (( LS_STATUS )); then printf 'lsregister: -10814\\n' >&2; fi
        return "$LS_STATUS"
      }
      unregister_safari_copy '/fixture/Bilayer.app/Contents/PlugIns/Bilayer Extension.appex' fixture_lsregister
      printf 'continued\\n'
    `, "fixture", SHELL_HELPER, String(pluginStatus), String(lsStatus)], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "continued\n");
    if (pluginStatus) {
      assert.match(result.stderr, /remove: no plugin at/);
      assert.ok(result.stderr.includes(`pluginkit -r 退出码 ${pluginStatus}`));
    }
    if (lsStatus) {
      assert.match(result.stderr, /lsregister: -10814/);
      assert.ok(result.stderr.includes(`lsregister -u 退出码 ${lsStatus}`));
    }
    if (!pluginStatus && !lsStatus) assert.equal(result.stderr, "");
  },
);
