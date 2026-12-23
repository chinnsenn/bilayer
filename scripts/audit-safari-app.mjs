
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_TEAM_ID = "8QJCGXA7JR";
const DEFAULT_BUNDLE_ID = "com.chinnsenn.bilayer";
const DEFAULT_DEPLOYMENT_TARGET = "13.3";

export function auditSafariApp({
  expectedTeamId = DEFAULT_TEAM_ID,
  expectedBundleId = DEFAULT_BUNDLE_ID,
  expectedAppGroup = `${expectedTeamId}.${expectedBundleId}`,
  readCodeSignature = readCodeSignatureDetails,
  readEntitlements = readCodeEntitlements,
  ...structureOptions
} = {}) {
  const result = auditSafariAppStructure({ ...structureOptions, expectedBundleId });
  for (const target of [result.appPath, result.appexPath]) {
    const signature = readCodeSignature(target);
    if (!/^Authority=Apple Development(?::|$)/m.test(signature)) {
      throw new Error(`${target} is not signed with Apple Development`);
    }
    const team = signature.match(/^TeamIdentifier=(.+)$/m)?.[1];
    assertEqual(team, expectedTeamId, `${basename(target)} TeamIdentifier`);
    // 诊断正文经 App Group 共享容器从 .appex 交给宿主。
    const entitlements = readEntitlements(target);
    if (!entitlements.includes("com.apple.security.application-groups")) {
      throw new Error(`${target} is missing the application-groups entitlement`);
    }
    const groups = entitlements.match(/<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1];
    if (!groups?.includes(`<string>${expectedAppGroup}</string>`)) {
      throw new Error(`${target} does not declare app group ${expectedAppGroup}`);
    }
  }
  return { ...result, teamId: expectedTeamId };
}

function auditSafariAppStructure({
  appPath,
  outputDir,
  expectedVersion = readProjectVersion(),
  expectedBuildNumber,
  expectedBundleId = DEFAULT_BUNDLE_ID,
  expectedDeploymentTarget = DEFAULT_DEPLOYMENT_TARGET,
} = {}) {
  const app = resolveRequiredDirectory(appPath, ".app");
  const output = resolveRequiredDirectory(outputDir, "WXT Safari output");
  const outputManifest = readJson(join(output, "manifest.json"), "WXT manifest");
  if (outputManifest.version !== expectedVersion) {
    throw new Error(`WXT manifest version ${outputManifest.version} does not match expected ${expectedVersion}`);
  }

  const hostInfoPath = join(app, "Contents", "Info.plist");
  const hostInfo = readPlist(hostInfoPath);
  const appex = findSafariExtension(app);
  const appexInfo = readPlist(join(appex, "Contents", "Info.plist"));

  assertEqual(hostInfo.CFBundleShortVersionString, expectedVersion, "host CFBundleShortVersionString");
  assertEqual(appexInfo.CFBundleShortVersionString, expectedVersion, "appex CFBundleShortVersionString");
  assertEqual(hostInfo.CFBundleIdentifier, expectedBundleId, "host bundle identifier");
  assertEqual(hostInfo.SafariExtensionBundleIdentifier, `${expectedBundleId}.Extension`, "host Safari extension identifier");
  assertEqual(appexInfo.CFBundleIdentifier, `${expectedBundleId}.Extension`, "appex bundle identifier");
  if (!hostInfo.CFBundleVersion?.trim() || !appexInfo.CFBundleVersion?.trim()) {
    throw new Error("Safari host and appex must each declare CFBundleVersion");
  }
  assertEqual(hostInfo.CFBundleVersion, appexInfo.CFBundleVersion, "host and appex build number");
  if (expectedBuildNumber !== undefined) {
    assertEqual(hostInfo.CFBundleVersion, expectedBuildNumber, "Safari build number");
  }
  assertDeploymentTarget(hostInfo, expectedDeploymentTarget, "host");
  assertDeploymentTarget(appexInfo, expectedDeploymentTarget, "appex");

  compareResources(join(appex, "Contents", "Resources"), output);
  return {
    appPath: app,
    appexPath: appex,
    bundleId: expectedBundleId,
    extensionBundleId: `${expectedBundleId}.Extension`,
    version: expectedVersion,
    deploymentTarget: expectedDeploymentTarget,
  };
}

function findSafariExtension(appPath) {
  const plugins = join(appPath, "Contents", "PlugIns");
  const entries = readdirSync(plugins, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && extname(entry.name) === ".appex")
    .map((entry) => join(plugins, entry.name));
  if (entries.length !== 1) {
    throw new Error(`${appPath} must contain exactly one Safari .appex; found ${entries.length}`);
  }
  return entries[0];
}

function compareResources(resourceRoot, outputRoot) {
  const packaged = listFiles(resourceRoot);
  const expected = listFiles(outputRoot);
  const packagedSet = new Set(packaged);
  const expectedSet = new Set(expected);
  const missing = expected.filter((path) => !packagedSet.has(path));
  const extra = packaged.filter((path) => !expectedSet.has(path));
  if (missing.length || extra.length) {
    throw new Error(`Safari appex resources differ from WXT output; missing=${missing.join(",") || "none"}; extra=${extra.join(",") || "none"}`);
  }
  for (const path of expected) {
    const expectedPath = join(outputRoot, path);
    const packagedPath = join(resourceRoot, path);
    if (!readFileSync(expectedPath).equals(readFileSync(packagedPath))) {
      throw new Error(`Safari appex resource differs from WXT output: ${path}`);
    }
  }
}

function listFiles(root, prefix = "") {
  const entries = readdirSync(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Safari audit rejects symbolic link: ${path}`);
    if (entry.isDirectory()) files.push(...listFiles(path, relativePath));
    else if (entry.isFile()) files.push(relativePath);
    else throw new Error(`Safari audit found unsupported resource: ${path}`);
  }
  return files.sort();
}

function assertDeploymentTarget(info, expected, label) {
  assertEqual(info.LSMinimumSystemVersion, expected, `${label} deployment target`);
  if (!/^13\./.test(info.LSMinimumSystemVersion ?? "")) {
    throw new Error(`${label} deployment target ${info.LSMinimumSystemVersion} is outside macOS 13.x`);
  }
}

function readProjectVersion() {
  return readJson(join(projectRoot, "package.json"), "package.json").version;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${label} at ${path}: ${error.message}`);
  }
}

function readPlist(path) {
  const raw = readFileSync(path);
  const xml = raw.toString("utf8").startsWith("<?xml")
    ? raw.toString("utf8")
    : execFileSync("plutil", ["-convert", "xml1", "-o", "-", path], { encoding: "utf8" });
  const values = {};
  const pattern = /<key>([^<]+)<\/key>\s*<(string|integer)>([\s\S]*?)<\/\2>/g;
  for (const match of xml.matchAll(pattern)) values[decodeXml(match[1])] = decodeXml(match[3]);
  return values;
}

function readCodeSignatureDetails(target) {
  const result = spawnSync("codesign", ["-d", "--verbose=4", target], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot inspect code signature for ${target}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return `${result.stdout}${result.stderr}`;
}

function readCodeEntitlements(target) {
  const result = spawnSync("codesign", ["-d", "--entitlements", ":-", target], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    throw new Error(`Cannot read entitlements for ${target}: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function resolveRequiredDirectory(path, label) {
  if (!path) throw new Error(`${label} path is required`);
  const resolved = resolve(path);
  const info = lstatSync(resolved, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error(`${label} must be a real directory: ${resolved}`);
  return resolved;
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label} ${String(actual)} does not match expected ${String(expected)}`);
}

function decodeXml(value) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const staging = args[0] === "--staging";
  if (staging) args.shift();
  try {
    if (args.length > 3 || (staging && args.length !== 3) || args.some((arg) => arg.startsWith("--"))) {
      throw new Error("Usage: audit-safari-app.mjs <app> <output> [build number] or audit-safari-app.mjs --staging <app> <output> <build number>");
    }
    const [appPath, outputDir, expectedBuildNumber] = args;
    const options = { appPath, outputDir, expectedBuildNumber };
    if (staging) {
      const result = auditSafariAppStructure(options);
      console.log(`Safari staging audit passed: ${result.appPath} (${result.version}, build=${expectedBuildNumber}, deployment=${result.deploymentTarget})`);
    } else {
      const result = auditSafariApp(options);
      console.log(`Safari app audit passed: ${result.appPath} (${result.version}, TeamIdentifier=${result.teamId}, deployment=${result.deploymentTarget})`);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
