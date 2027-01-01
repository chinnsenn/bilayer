import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { auditDistribution, auditHostPermissions, auditNoExtensionTelemetry } from "../../scripts/check.mjs";
import wxtConfig from "../../wxt.config.ts";

const iconSource = "icons/icon-source.png";
const browsers = ["chrome", "firefox", "safari"];

function buildManifest(browser) {
  return wxtConfig.manifest({ browser, manifestVersion: 3, command: "build", mode: "production" });
}

function createBundle(browser, context) {
  const dir = mkdtempSync(join(tmpdir(), `bilayer-audit-${browser}-`));
  context.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "icons"));
  const icons = Object.fromEntries([16, 32, 48, 96, 128, 256, 512].map((size) => [size, `icons/icon-${size}.png`]));
  if (browser === "safari") icons[1024] = iconSource;
  for (const icon of Object.values(icons)) copyOfficialIcon(dir, icon);

  const manifest = { ...(browser === "chrome" ? { minimum_chrome_version: "111" } : {}), icons };
  if (browser === "firefox") {
    manifest.browser_specific_settings = {
      gecko: {
        id: "bilayer@chinnsenn.com",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
      },
    };
  }
  return { dir, manifest, audit: () => auditDistribution(manifest, { browser, dir }) };
}

function copyOfficialIcon(dir, icon, destination = icon) {
  copyFileSync(new URL(`../../extension/${icon}`, import.meta.url), join(dir, destination));
}

test.for(browsers)("%s accepts the declared distribution metadata and official PNG bytes", (browser, context) => {
  createBundle(browser, context).audit();
});

test.for(browsers)("%s accepts the WXT host permissions and equivalent reordering", (browser) => {
  const manifest = buildManifest(browser);
  auditHostPermissions(manifest, { browser });
  manifest.host_permissions.reverse();
  manifest.optional_host_permissions.reverse();
  manifest.optional_permissions = ["downloads"];
  auditHostPermissions(manifest, { browser });
});

test.for(browsers)("%s rejects missing, expanded, duplicate, and malformed host declarations", (browser) => {
  const manifest = buildManifest(browser);
  for (const field of ["host_permissions", "optional_host_permissions"]) {
    const baseline = manifest[field];
    const invalid = [
      ...baseline.map((_, index) => baseline.filter((_, position) => position !== index)),
      [...baseline, "*://localhost/*"], [...baseline, "<all_urls>"], [...baseline, baseline[0]],
      undefined, null, {}, baseline[0], [], [...baseline, true],
    ];
    for (const values of invalid) {
      assert.throws(() => auditHostPermissions({ ...manifest, [field]: values }, { browser }), {
        name: "Error", message: new RegExp(`^${browser}: ${field}(?:\\b|\\[)`),
      });
    }
  }
});

test.for(browsers)("%s asks for privacy-enhanced YouTube embeds only on demand", (browser) => {
  const manifest = buildManifest(browser);
  const origin = "https://www.youtube-nocookie.com/*";
  assert.equal(manifest.host_permissions.includes(origin), false);
  assert.equal(manifest.optional_host_permissions.includes("https://*/*"), true);
  assert.throws(() => auditHostPermissions({ ...manifest, host_permissions: [...manifest.host_permissions, origin] }, { browser }), {
    message: /host_permissions\[\d+\] has an unapproved value.*youtube-nocookie/,
  });
});

test("keeps the YouTube and broad required-host diagnostics", () => {
  const browser = "firefox";
  const manifest = buildManifest(browser);
  assert.throws(() => auditHostPermissions({ ...manifest,
    host_permissions: manifest.host_permissions.filter((origin) => origin !== "https://www.youtube.com/*"),
  }, { browser }), { message: "firefox: host_permissions must include YouTube" });
  assert.throws(() => auditHostPermissions({ ...manifest,
    host_permissions: [...manifest.host_permissions, "https://*/*"],
  }, { browser }), { message: "firefox: host_permissions must stay scoped, found https://*/*" });
});

test.for(["permissions", "optional_permissions"])("rejects host origins alongside API capabilities in %s", (field) => {
  const browser = "firefox";
  const manifest = buildManifest(browser);
  manifest[field] = [...(manifest[field] ?? []), "https://example.invalid/*"];
  assert.throws(() => auditHostPermissions(manifest, { browser }), {
    message: `firefox: ${field} must declare host origins in the host permission fields: https://example.invalid/*`,
  });
});

test("Firefox enforces the stable Gecko ID and exact minimum", (context) => {
  const { manifest, audit } = createBundle("firefox", context);
  const gecko = manifest.browser_specific_settings.gecko;
  delete manifest.browser_specific_settings;
  assert.throws(audit, /gecko\.id must be/);
  manifest.browser_specific_settings = { gecko };
  gecko.id = "other@chinnsenn.com";
  assert.throws(audit, /gecko\.id must be/);
  gecko.id = "bilayer@chinnsenn.com";
  gecko.strict_min_version = "140";
  assert.throws(audit, /gecko\.strict_min_version must be "140\.0"/);
});

test("Firefox consent accepts either category order and rejects missing, duplicated, or added categories", (context) => {
  const { manifest, audit } = createBundle("firefox", context);
  const gecko = manifest.browser_specific_settings.gecko;
  gecko.data_collection_permissions = { required: ["websiteContent", "authenticationInfo"], optional: [] };
  audit();

  const invalidCategories = [
    undefined,
    ["websiteContent"],
    ["websiteContent", "websiteContent"],
    ["authenticationInfo", "websiteContent", "technicalAndInteraction"],
  ];
  for (const required of invalidCategories) {
    gecko.data_collection_permissions = { required };
    assert.throws(audit, /data_collection_permissions\.required/);
  }

  gecko.data_collection_permissions = {
    required: ["authenticationInfo", "websiteContent"],
    optional: ["technicalAndInteraction"],
  };
  assert.throws(audit, /data_collection_permissions\.optional/);
});

test.for(["chrome", "safari"])("%s rejects current and legacy Gecko declarations", (browser, context) => {
  const { manifest, audit } = createBundle(browser, context);
  manifest.browser_specific_settings = { gecko: {} };
  assert.throws(audit, /browser_specific_settings must omit Gecko settings/);
  delete manifest.browser_specific_settings;
  manifest.applications = { gecko_android: {} };
  assert.throws(audit, /applications must omit Gecko settings/);
});

test("Chrome enforces its packaged manifest minimum", (context) => {
  const { manifest, audit } = createBundle("chrome", context);
  delete manifest.minimum_chrome_version;
  assert.throws(audit, /minimum_chrome_version must be "111"/);
  manifest.minimum_chrome_version = "110";
  assert.throws(audit, /minimum_chrome_version must be "111"/);
});

test.for(["firefox", "safari"])("%s rejects minimum_chrome_version", (browser, context) => {
  const { manifest, audit } = createBundle(browser, context);
  manifest.minimum_chrome_version = "111";
  assert.throws(audit, /minimum_chrome_version must be omitted/);
});

test.each([["safari", "safari18"], ["chrome", "chrome111"]])("%s declares the %s Vite target", async (browser, target) => {
  const vite = await wxtConfig.vite({ browser, manifestVersion: 3, command: "build", mode: "production" });
  const browserTargets = [vite.build?.target].flat().filter((value) => typeof value === "string" && value.startsWith(browser));
  assert.deepEqual(browserTargets, [target]);
});

test.for(browsers)("%s rejects PNG substitution and noncanonical icon paths", (browser, context) => {
  const { dir, manifest, audit } = createBundle(browser, context);
  manifest.icons[128] = "icons/icon-32.png";
  assert.throws(audit, /manifest\.icons\["128"\] must reference icons\/icon-128\.png/);
  manifest.icons[128] = "icons/icon-128.png";
  copyOfficialIcon(dir, "icons/icon-32.png", "icons/icon-128.png");
  assert.throws(audit, /icon-128\.png bytes differ/);
});

test("Safari binds its 1024px icon to the maintained source path and bytes", (context) => {
  const { dir, manifest, audit } = createBundle("safari", context);
  manifest.icons[1024] = "icons/icon-512.png";
  assert.throws(audit, /manifest\.icons\["1024"\] must reference icons\/icon-source\.png/);
  manifest.icons[1024] = iconSource;
  rmSync(join(dir, iconSource));
  assert.throws(audit, /manifest icon 1024 points at a missing file/);
  copyOfficialIcon(dir, "icons/icon-512.png", iconSource);
  assert.throws(audit, /icon-source\.png bytes differ/);
});

test.for(["chrome", "firefox"])("%s rejects both a 1024px manifest entry and an unreferenced Safari source PNG", (browser, context) => {
  const { dir, manifest, audit } = createBundle(browser, context);
  manifest.icons[1024] = iconSource;
  assert.throws(audit, /manifest\.icons\["1024"\] must be omitted/);
  delete manifest.icons[1024];
  copyOfficialIcon(dir, iconSource);
  assert.throws(audit, /icon-source\.png must not be included/);
});

test.for(browsers)("%s rejects a nested manifest.json inside the package", (browser, context) => {
  const { dir, audit } = createBundle(browser, context);
  const nestedDir = join(dir, "src", "background", "japanese_lexicon");
  mkdirSync(nestedDir, { recursive: true });
  writeFileSync(join(nestedDir, "manifest.json"), "{}");
  assert.throws(audit, /nested manifest\.json is not allowed/);
});

test.for(browsers)("%s rejects nested compressed files inside the package", (browser, context) => {
  const { dir, audit } = createBundle(browser, context);
  const nestedDir = join(dir, "src", "background", "japanese_lexicon");
  mkdirSync(nestedDir, { recursive: true });
  for (const name of ["page-138.json.gz", "bundle.zip"]) {
    const file = join(nestedDir, name);
    writeFileSync(file, "data");
    assert.throws(audit, /nested compressed file is not allowed/);
    rmSync(file);
  }
});

test("extension and UI source directories reference no forbidden telemetry hosts", () => {
  auditNoExtensionTelemetry([
    new URL("../../extension", import.meta.url).pathname,
    new URL("../../ui", import.meta.url).pathname,
  ], { label: "extension-source" });
});

test("telemetry audit rejects forbidden hosts and subdomains while ignoring non-text files", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "bilayer-telemetry-audit-"));
  context.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "binary.dat"), "https://vibefriends.com/telemetry/v1.js");
  auditNoExtensionTelemetry([dir], { label: "test-bundle", baseDir: dir });

  writeFileSync(join(dir, "index.html"), '<script src="https://vibefriends.com/telemetry/v1.js"></script>');
  assert.throws(
    () => auditNoExtensionTelemetry([dir], { label: "test-bundle", baseDir: dir }),
    /test-bundle: forbidden telemetry host vibefriends\.com referenced in index\.html/,
  );

  rmSync(join(dir, "index.html"));
  writeFileSync(join(dir, "tracker.ts"), 'export const url = "https://cdn.plausible.io/js/script.js";');
  assert.throws(
    () => auditNoExtensionTelemetry([dir], { label: "test-bundle", baseDir: dir }),
    /test-bundle: forbidden telemetry host plausible\.io referenced in tracker\.ts/,
  );
});
