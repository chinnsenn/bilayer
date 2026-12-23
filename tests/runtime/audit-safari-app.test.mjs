
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { auditSafariApp } from "../../scripts/audit-safari-app.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const TEAM_ID = "8QJCGXA7JR";
const BUNDLE_ID = "com.chinnsenn.bilayer";
const BUILD_NUMBER = "202610201230";

function createFixture(root, { appPath = join(root, "Bilayer.app"), buildNumber = { CFBundleVersion: BUILD_NUMBER } } = {}) {
  const outputDir = join(root, ".output/safari-mv3");
  const appexPath = join(appPath, "Contents/PlugIns/Bilayer Extension.appex");
  const resources = join(appexPath, "Contents/Resources");
  mkdirSync(join(outputDir, "assets"), { recursive: true });
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(outputDir, "manifest.json"), JSON.stringify({ manifest_version: 3, version: VERSION }));
  writeFileSync(join(outputDir, "background.js"), "(() => {})();\n");
  writeFileSync(join(outputDir, "assets/data.txt"), "fixture resource\n");
  mkdirSync(join(resources, "assets"), { recursive: true });
  writeFileSync(join(resources, "manifest.json"), readFileSync(join(outputDir, "manifest.json")));
  writeFileSync(join(resources, "background.js"), readFileSync(join(outputDir, "background.js")));
  writeFileSync(join(resources, "assets/data.txt"), readFileSync(join(outputDir, "assets/data.txt")));
  writeFileSync(join(appPath, "Contents/Info.plist"), plist({
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleShortVersionString: VERSION,
    ...buildNumber,
    LSMinimumSystemVersion: "13.3",
    SafariExtensionBundleIdentifier: `${BUNDLE_ID}.Extension`,
  }));
  writeFileSync(join(appexPath, "Contents/Info.plist"), plist({
    CFBundleIdentifier: `${BUNDLE_ID}.Extension`,
    CFBundleShortVersionString: VERSION,
    ...buildNumber,
    LSMinimumSystemVersion: "13.3",
  }));
  return { appPath, outputDir, appexPath, resources };
}

function plist(values) {
  const entries = Object.entries(values).map(([key, value]) => `\t<key>${key}</key>\n\t<string>${value}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${entries}\n</dict>\n</plist>\n`;
}

function signatureDetails(teamId = TEAM_ID) {
  return `Authority=Apple Development: Fixture\nTeamIdentifier=${teamId}\n`;
}

function entitlements(group = `${TEAM_ID}.${BUNDLE_ID}`) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>com.apple.security.app-sandbox</key><true/>
${group ? `<key>com.apple.security.application-groups</key><array><string>${group}</string></array>` : ""}
</dict></plist>`;
}

function audit(fixture, teamId = TEAM_ID, group = `${TEAM_ID}.${BUNDLE_ID}`) {
  return auditSafariApp({
    appPath: fixture.appPath,
    outputDir: fixture.outputDir,
    expectedVersion: VERSION,
    expectedTeamId: TEAM_ID,
    expectedBundleId: BUNDLE_ID,
    expectedDeploymentTarget: "13.3",
    readCodeSignature: () => signatureDetails(teamId),
    readEntitlements: () => entitlements(group),
  });
}

test("Safari app audit accepts matching app, appex, resources, identity, team, and deployment target", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = createFixture(root);
  const result = audit(fixture);
  assert.equal(result.bundleId, BUNDLE_ID);
  assert.equal(result.extensionBundleId, `${BUNDLE_ID}.Extension`);
  assert.equal(result.teamId, TEAM_ID);
  assert.equal(result.deploymentTarget, "13.3");
});

test("Safari app audit rejects matching but missing build numbers", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-build-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => audit(createFixture(root, { buildNumber: {} })), /must each declare CFBundleVersion/);
});

test("Safari app audit rejects a tampered appex resource", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-resource-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = createFixture(root);
  writeFileSync(join(fixture.resources, "assets/data.txt"), "tampered resource\n");
  assert.throws(() => audit(fixture), /resource differs/);
});

test("Safari app audit rejects a missing or mismatched App Group", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-group-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = createFixture(root);
  assert.throws(() => audit(fixture, TEAM_ID, ""), /application-groups entitlement/);
  assert.throws(() => audit(fixture, TEAM_ID, `group.${BUNDLE_ID}`), /does not declare app group/);
  assert.throws(() => audit(fixture, TEAM_ID, `${TEAM_ID}.${BUNDLE_ID}.other`), /does not declare app group/);
  assert.throws(() => auditSafariApp({
    ...fixture,
    readCodeSignature: () => signatureDetails(),
    readEntitlements: (target) => target === fixture.appexPath ? entitlements("") : entitlements(),
  }), /\.appex is missing the application-groups entitlement/);
});

test("Safari app audit rejects the wrong signing team", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-team-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = createFixture(root);
  assert.throws(() => audit(fixture, "WRONGTEAM12"), /TeamIdentifier/);
});

test("Safari app audit rejects a deployment target outside the configured macOS 13.3 target", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-audit-target-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = createFixture(root);
  writeFileSync(join(fixture.appexPath, "Contents/Info.plist"), plist({
    CFBundleIdentifier: `${BUNDLE_ID}.Extension`,
    CFBundleShortVersionString: VERSION,
    CFBundleVersion: BUILD_NUMBER,
    LSMinimumSystemVersion: "14.0",
  }));
  assert.throws(() => audit(fixture), /appex deployment target/);
});

function createPackagingFixture(context) {
  const root = mkdtempSync(join(tmpdir(), "bilayer-safari-dmg-"));
  context.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const bin = join(root, "bin");
  mkdirSync(scripts);
  mkdirSync(bin);
  for (const script of ["audit-safari-app.mjs", "build-metadata.mjs", "package-dmg.sh", "xcode-env.sh"]) {
    copyFileSync(new URL(`../../scripts/${script}`, import.meta.url), join(scripts, script));
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: VERSION }));

  const appPath = join(root, "build/DerivedData/Build/Products/Release/Bilayer.app");
  const fixture = createFixture(root, { appPath });
  const stagingDir = join(root, "build/dmg-staging");
  const priorStaging = join(stagingDir, "prior-staging");
  mkdirSync(stagingDir);
  writeFileSync(priorStaging, "leave prior staging intact if audit fails\n");

  const commandLog = join(root, "commands.log");
  writeFileSync(commandLog, "");
  const mockCommand = (path, body) => writeFileSync(path, `#!/bin/bash\nset -euo pipefail\n${body}\n`, { mode: 0o755 });
  symlinkSync(process.execPath, join(bin, "node"));
  mockCommand(join(bin, "npm"), '[[ "$*" == "run build:safari" ]]');
  mockCommand(join(scripts, "create-safari-project.sh"), ":");
  mockCommand(join(bin, "xcrun"), `[[ "$*" == "--find xcodebuild" ]]
printf '%s\\n' '/synthetic/Xcode.app/Contents/Developer/usr/bin/xcodebuild'`);
  mockCommand(join(bin, "xcodebuild"), `printf '%s\\n' xcodebuild >> "$COMMAND_LOG"
[[ " $* " == *" CURRENT_PROJECT_VERSION=${BUILD_NUMBER} "* ]]
[[ " $* " == *" CODE_SIGN_IDENTITY=\${CODE_SIGN_IDENTITY:--} "* ]]`);
  mockCommand(join(bin, "codesign"), `printf '%s\\n' codesign >> "$COMMAND_LOG"
printf '%s\\n' 'Signature=adhoc' 'TeamIdentifier=not set' >&2`);
  mockCommand(join(bin, "hdiutil"), `printf '%s\\n' hdiutil >> "$COMMAND_LOG"
[[ "$1" == create && "$4" == -srcfolder ]]
[[ -f "$5/Bilayer.app/Contents/Info.plist" && -L "$5/Applications" ]]
touch "$9"`);

  const env = { PATH: `${bin}:/usr/bin:/bin`, BILAYER_BUILD_TIME: "2026-10-20T12:30:00Z", COMMAND_LOG: commandLog };
  return {
    ...fixture,
    priorStaging,
    dmgPath: join(root, `dist/Bilayer-${VERSION}-build.20261020.1230.dmg`),
    commands: () => readFileSync(commandLog, "utf8").trim().split("\n").filter(Boolean),
    packageDmg: (extraEnv) => spawnSync("/bin/bash", [join(scripts, "package-dmg.sh")], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    }),
    auditCli: (...args) => spawnSync(process.execPath, [join(scripts, "audit-safari-app.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
      env,
    }),
  };
}

function replacePlistValue(bundle, key, value) {
  const path = join(bundle, "Contents/Info.plist");
  const before = readFileSync(path, "utf8");
  const after = before.replace(new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*`), (_match, prefix) => `${prefix}${value}`);
  assert.notEqual(after, before);
  writeFileSync(path, after);
}

test.skipIf(process.platform !== "darwin")("DMG packaging audits the ad-hoc app before copying it and creating the image", (context) => {
  const fixture = createPackagingFixture(context);
  const result = fixture.packageDmg();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Safari staging audit passed/);
  assert.deepEqual(fixture.commands(), ["xcodebuild", "hdiutil"]);
  assert.ok(existsSync(fixture.dmgPath));
  assert.ok(!existsSync(fixture.priorStaging));
});

test.for([
  ["host bundle ID", ({ appPath }) => replacePlistValue(appPath, "CFBundleIdentifier", "com.example.other"), /host bundle identifier/],
  ["host extension reference", ({ appPath }) => replacePlistValue(appPath, "SafariExtensionBundleIdentifier", "com.example.other"), /host Safari extension identifier/],
  ["appex bundle ID", ({ appexPath }) => replacePlistValue(appexPath, "CFBundleIdentifier", "com.example.other"), /appex bundle identifier/],
  ["deployment target", ({ appPath }) => replacePlistValue(appPath, "LSMinimumSystemVersion", "14.0"), /host deployment target/],
  ["marketing version", ({ appexPath }) => replacePlistValue(appexPath, "CFBundleShortVersionString", "0.0.0"), /appex CFBundleShortVersionString/],
  ["WXT version", ({ outputDir }) => writeFileSync(join(outputDir, "manifest.json"), '{"version":"0.0.0"}'), /WXT manifest version/],
  ["mismatched build numbers", ({ appexPath }) => replacePlistValue(appexPath, "CFBundleVersion", "202610201229"), /host and appex build number/],
  ["stale matching build numbers", ({ appPath, appexPath }) => {
    replacePlistValue(appPath, "CFBundleVersion", "202610201229");
    replacePlistValue(appexPath, "CFBundleVersion", "202610201229");
  }, /Safari build number/],
  ["missing resource", ({ resources }) => rmSync(join(resources, "background.js")), /missing=background\.js/],
  ["extra resource", ({ resources }) => writeFileSync(join(resources, "extra.js"), "extra\n"), /extra=extra\.js/],
  ["changed resource bytes", ({ resources }) => writeFileSync(join(resources, "assets/data.txt"), "changed\n"), /resource differs.*assets\/data\.txt/],
])("DMG packaging stops before staging on invalid %s", ([_label, corrupt, expected], context) => {
  const fixture = createPackagingFixture(context);
  corrupt(fixture);
  const result = fixture.packageDmg();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, expected);
  assert.deepEqual(fixture.commands(), ["xcodebuild"]);
  assert.ok(existsSync(fixture.priorStaging));
});

test("DMG packaging with a signing identity requires the signed audit", (context) => {
  const fixture = createPackagingFixture(context);
  const result = fixture.packageDmg({ CODE_SIGN_IDENTITY: "Fixture Identity" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /is not signed with Apple Development/);
  assert.deepEqual(fixture.commands(), ["xcodebuild", "codesign"]);
  assert.ok(existsSync(fixture.priorStaging));
});

test("the signed CLI rejects ad-hoc apps and accepts staging only as a separate invocation", (context) => {
  const fixture = createPackagingFixture(context);
  const paths = [fixture.appPath, fixture.outputDir];
  const signed = fixture.auditCli(...paths);
  assert.equal(signed.status, 1, signed.stderr);
  assert.match(signed.stderr, /is not signed with Apple Development/);

  for (const args of [[...paths, "--staging"], ["--staging", ...paths]]) {
    const invalid = fixture.auditCli(...args);
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /Usage:/);
  }

  const staging = fixture.auditCli("--staging", ...paths, BUILD_NUMBER);
  assert.equal(staging.status, 0, staging.stderr);
  assert.match(staging.stdout, /Safari staging audit passed/);
  assert.deepEqual(fixture.commands(), ["codesign"]);
});
