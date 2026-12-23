// [INPUT]: Read-only Safari WXT build, production converter script and native Swift files.
// [OUTPUT]: Unsigned native build/resource audit and direct Safari handler validation.
// [POS]: Explicit macOS probe. Run with node --test tests/runtime/history-a-safari-probe.mjs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const source = resolve(process.env.BILAYER_HISTORY_A_SAFARI_BUILD ?? '.output/safari-mv3');
const settings = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const sourceContract = join(root, 'scripts/safari-native/DiagnosticsSaveContract.swift');
const sourceHandler = join(root, 'scripts/safari-native/SafariWebExtensionHandler.swift');

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'bilayer-history-a-safari-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

async function hashes(dir) {
  const result = {};
  for (const path of (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name)).sort()) {
    result[relative(dir, path)] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return result;
}

function disjoint(a, b) {
  const inside = (from, to) => {
    const rel = relative(from, to);
    return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
  };
  return !inside(a, b) && !inside(b, a);
}

test('D032 regenerates the stale converter project and audits actual unsigned Safari output', { timeout: 100_000 }, async (t) => {
  const folder = await tempFolder(t);
  const build = join(folder, '.output/safari-mv3');
  const before = await hashes(source);
  const sourceScripts = join(root, 'scripts');
  const scripts = join(folder, 'scripts');
  const bin = join(folder, 'bin');
  await mkdir(dirname(build), { recursive: true });
  await mkdir(scripts);
  await mkdir(bin);
  await cp(source, build, { recursive: true });
  await cp(join(root, 'package.json'), join(folder, 'package.json'));
  await symlink(join(root, 'node_modules'), join(folder, 'node_modules'));
  for (const name of ['create-safari-project.sh', 'xcode-env.sh', 'safari-app-icon.swift', 'safari-native']) {
    await cp(join(sourceScripts, name), join(scripts, name), { recursive: true });
  }
  const output = join(folder, 'SafariApp/Bilayer/Bilayer.xcodeproj');
  await mkdir(output, { recursive: true });
  const stale = join(output, 'project.pbxproj');
  await writeFile(stale, 'previous-version-project');
  // The production script invokes the real converter. These flags keep the probe
  // noninteractive and stop the converter from opening Xcode in the user's session.
  await writeFile(join(bin, 'xcrun'), `#!/bin/sh
if [ "$1" = safari-web-extension-converter ]; then
  exec /usr/bin/xcrun "$@" --no-open --no-prompt
fi
exec /usr/bin/xcrun "$@"
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const originalCopy = await hashes(build);
  const generated = await run('bash', [join(scripts, 'create-safari-project.sh')], { cwd: folder, env, timeout: 45_000 });
  assert.match(generated.stdout, /Safari project generated at/);
  assert.deepEqual(await hashes(build), originalCopy);
  assert.deepEqual(await hashes(source), before);
  assert.ok(disjoint(await realpath(build), await realpath(output)));
  assert.ok(disjoint(await realpath(source), await realpath(output)));
  const projectFiles = (await readdir(output)).filter((file) => file === 'project.pbxproj' || file === 'project.xcproj');
  assert.equal(projectFiles.length, 1);
  assert.notEqual(await readFile(join(output, projectFiles[0]), 'utf8'), 'previous-version-project');
  const derived = join(folder, 'derived');
  await run('/usr/bin/xcodebuild', ['-project', output, '-scheme', 'Bilayer', '-configuration', 'Release',
    '-derivedDataPath', derived, '-destination', 'platform=macOS', '-quiet', 'CODE_SIGNING_ALLOWED=NO', 'build'],
  { cwd: folder, env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  const app = join(derived, 'Build/Products/Release/Bilayer.app');
  assert.ok(disjoint(await realpath(build), await realpath(app)));
  assert.ok(disjoint(await realpath(source), await realpath(app)));
  const version = settings.version.split('.').map(Number);
  const buildNumber = String(10000 * version[0] + 100 * version[1] + version[2]);
  const audited = await run(process.execPath, [join(root, 'scripts/audit-safari-app.mjs'), '--staging', app, build, buildNumber]);
  assert.ok(audited.stdout.includes(settings.version), audited.stdout);
  assert.deepEqual(await hashes(build), originalCopy);
  assert.deepEqual(await hashes(source), before);
  t.diagnostic(`Converter, unsigned Xcode build and production staging audit passed for ${settings.version} (${buildNumber}).`);
});

test('D012 actual Safari native request handler rejects invalid handoff messages before opening storage', { timeout: 30_000 }, async (t) => {
  const folder = await tempFolder(t);
  const main = join(folder, 'main.swift');
  const executable = join(folder, 'native-contract');
  await writeFile(main, `import Foundation
import SafariServices

final class ProbeContext: NSExtensionContext, @unchecked Sendable {
    private let items: [Any]
    var reply: [String: Any]?

    init(_ message: [String: Any]?) {
        if let message {
            let item = NSExtensionItem()
            item.userInfo = [SFExtensionMessageKey: message]
            items = [item]
        } else {
            items = []
        }
        super.init()
    }

    override var inputItems: [Any] { items }
    override func completeRequest(returningItems items: [Any]?, completionHandler: ((Bool) -> Void)? = nil) {
        reply = (items?.first as? NSExtensionItem)?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        completionHandler?(true)
    }
}

let date = "2026-12-17-12-34-56"
let handler = SafariWebExtensionHandler()
for mode in ["", "shareable-", "raw-"] {
    precondition(DiagnosticsSaveContract.isAcceptedFilename("bilayer-diagnostics-" + mode + date + ".json"))
}
let base = ["action": "saveDiagnostics", "op": "begin", "filename": "bilayer-diagnostics-shareable-" + date + ".json"]
let invalid: [[String: Any]?] = [nil, [:], base.merging(["action": "unknown"], uniquingKeysWith: { _, new in new }),
    base.merging(["op": "unknown"], uniquingKeysWith: { _, new in new })]
    + ["../", ".partial", "/other.json", "\\\\other.json", "", "bilayer-diagnostics-raw-2026-12-17-12-34.json"].map { filename in
        base.merging(["filename": filename], uniquingKeysWith: { _, new in new })
    }
for message in invalid {
    let context = ProbeContext(message)
    handler.beginRequest(with: context)
    precondition(context.reply?["ok"] as? Bool == false)
    precondition(context.reply?["errorCode"] as? String == "invalid_message")
    precondition(context.reply?["status"] == nil)
}
print("\\(invalid.count) invalid Safari handoffs rejected through beginRequest")
`);
  await run('/usr/bin/xcrun', ['swiftc', sourceContract, sourceHandler, main, '-o', executable], { timeout: 24_000 });
  const result = await run(executable, { timeout: 4000 });
  assert.equal(result.stdout.trim(), '10 invalid Safari handoffs rejected through beginRequest');
  t.diagnostic(result.stdout.trim());
});
