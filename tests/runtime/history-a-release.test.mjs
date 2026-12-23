import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const current = JSON.parse(readFileSync(join(root, 'package.json'))).version;
const bundleId = 'com.chinnsenn.bilayer';
const plist = (fields) => '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
  Object.entries(fields).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join('') + '</dict></plist>';

function specimen(folder, fault) {
  const output = join(folder, '.output', 'safari-mv3');
  const app = join(folder, 'Bilayer.app');
  const extension = join(app, 'Contents', 'PlugIns', 'Bilayer Extension.appex', 'Contents');
  const resources = join(extension, 'Resources');
  mkdirSync(resources, { recursive: true });
  mkdirSync(join(output, 'assets'), { recursive: true });
  const manifest = JSON.stringify({ version: fault === 'manifest' ? '0.0.0' : current });
  writeFileSync(join(output, 'manifest.json'), manifest);
  writeFileSync(join(output, 'assets', 'entry.js'), 'const current = 42;');
  cpSync(output, resources, { recursive: true });
  const host = { CFBundleShortVersionString: fault === 'host' ? '0.0.0' : current, CFBundleIdentifier: bundleId,
    SafariExtensionBundleIdentifier: `${bundleId}.Extension`, CFBundleVersion: '100', LSMinimumSystemVersion: '13.3' };
  const appex = { CFBundleShortVersionString: fault === 'appex' ? '0.0.0' : current, CFBundleIdentifier: `${bundleId}.Extension`,
    CFBundleVersion: fault === 'build' ? '99' : '100', LSMinimumSystemVersion: '13.3' };
  writeFileSync(join(app, 'Contents', 'Info.plist'), plist(host));
  writeFileSync(join(extension, 'Info.plist'), plist(appex));
  if (fault === 'payload') writeFileSync(join(resources, 'assets', 'entry.js'), 'const expired = 41;');
  if (fault === 'missing') rmSync(join(resources, 'assets', 'entry.js'));
  if (fault === 'extra') writeFileSync(join(resources, 'stale.js'), 'old');
  if (fault === 'source-link') {
    const file = join(resources, 'assets', 'entry.js');
    rmSync(file);
    symlinkSync(join(output, 'assets', 'entry.js'), file);
  }
  return { output, app };
}

test('D032 031c764a an existing Safari project cannot bypass regeneration after the build step', () => {
  const temp = mkdtempSync(join(tmpdir(), 'bilayer-history-a-safari-'));
  try {
    const scripts = join(temp, 'scripts');
    const bin = join(temp, 'bin');
    const project = join(temp, 'SafariApp', 'Bilayer', 'Bilayer.xcodeproj');
    const projectFile = join(project, 'project.pbxproj');
    for (const folder of [scripts, bin, project]) mkdirSync(folder, { recursive: true });
    for (const name of ['install-app.sh', 'package-dmg.sh', 'create-safari-project.sh', 'xcode-env.sh']) {
      cpSync(join(root, 'scripts', name), join(scripts, name));
    }
    writeFileSync(join(temp, 'package.json'), JSON.stringify({ version: current }));
    writeFileSync(projectFile, 'previous project');
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\nprintf "%s\\n" "$*"\nexit "$FIXTURE_BUILD_EXIT"\n', { mode: 0o755 });
    for (const wrapper of ['install-app.sh', 'package-dmg.sh']) for (const outcome of [0, 37]) {
      const result = spawnSync('bash', [join(scripts, wrapper)], { cwd: temp, encoding: 'utf8', env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_BUILD_EXIT: String(outcome),
      } });
      assert.match(result.stdout, /\brun build:safari\b/);
      assert.equal(result.status, outcome === 0 ? 1 : outcome);
      if (outcome === 0) assert.match(result.stderr, /Safari build output is missing/);
      else assert.doesNotMatch(result.stderr, /Safari build output is missing/);
      assert.equal(readFileSync(projectFile, 'utf8'), 'previous project');
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('D032 031c764a Safari staging gate rejects stale project metadata and nonidentical extension resources', () => {
  const temp = mkdtempSync(join(tmpdir(), 'bilayer-history-a-release-'));
  try {
    for (const [fault, reason] of [['', null], ['manifest', /manifest version/], ['host', /host CFBundleShortVersionString/],
      ['appex', /appex CFBundleShortVersionString/], ['build', /build number/], ['payload', /resource differs/],
      ['missing', /resources differ.*missing=/], ['extra', /resources differ.*extra=/], ['source-link', /rejects symbolic link/]]) {
      const { output, app } = specimen(join(temp, fault || 'valid'), fault);
      const args = [join(root, 'scripts/audit-safari-app.mjs'), '--staging', app, output, '100'];
      if (reason) {
        const verdict = spawnSync(process.execPath, args, { encoding: 'utf8' });
        assert.equal(verdict.status, 1, fault);
        assert.match(verdict.stderr, reason, fault);
      } else {
        const result = execFileSync(process.execPath, args, { encoding: 'utf8' });
        assert.ok(result.includes(current));
      }
      assert.match(readFileSync(join(output, 'assets', 'entry.js'), 'utf8'), /const current = 42/);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
