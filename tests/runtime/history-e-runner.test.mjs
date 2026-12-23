import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "vitest";

const require = createRequire(import.meta.url);
const playwrightPackage = require.resolve("@playwright/test/package.json");
const core = dirname(createRequire(playwrightPackage).resolve("playwright-core/package.json"));
const { yaml } = require(join(core, "lib/utilsBundle.js"));

// Change only the environment observed by the real Playwright CLI. Its dry run never installs packages or browsers.
const bootstrap = `
  const os = require('node:os');
  const fs = require('node:fs');
  const [distribution, arch, platformModule, cli, ...args] = process.argv.slice(1);
  delete process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  os.platform = () => 'linux';
  os.arch = () => arch;
  const read = fs.readFileSync;
  fs.readFileSync = function(path, ...options) {
    return path === '/etc/os-release' ? 'ID=ubuntu\\nVERSION_ID="' + distribution + '"\\n' : read.call(this, path, ...options);
  };
  const { hostPlatform, isOfficiallySupportedPlatform } = require(platformModule);
  console.log(JSON.stringify({ hostPlatform, isOfficiallySupportedPlatform }));
  process.argv = [process.execPath, cli, ...args];
  require(cli);
`;

test("D168 456f6b07 the pinned UI runner resolves an official Chromium and Linux dependency plan", () => {
  const path = new URL("../../.github/workflows/ui-verify.yml", import.meta.url);
  const workflow = yaml.parse(readFileSync(path, "utf8"));
  const job = workflow.jobs["ui-verify"];
  const distribution = job["runs-on"];
  assert.match(distribution, /^ubuntu-\d{2}\.\d{2}$/, "runner selection requires a fixed Ubuntu release");
  const distro = distribution.slice("ubuntu-".length);
  const installer = job.steps.find(({ name }) => name === "Install Chromium Playwright browser");
  const [launcher, command, ...args] = installer.run.trim().split(/\s+/);
  assert.deepEqual([launcher, command], ["npx", "playwright"]);
  assert.ok(args[0] === "install" && args.includes("--with-deps"));
  const cli = join(dirname(playwrightPackage), require(playwrightPackage).bin.playwright);
  const platformModule = join(core, "lib/server/utils/hostPlatform.js");
  const lock = require("../../package-lock.json");
  assert.equal(require(playwrightPackage).version, lock.packages["node_modules/@playwright/test"].version);
  assert.equal(require(join(core, "package.json")).version, lock.packages["node_modules/playwright-core"].version);

  function plan(release, arch) {
    const run = spawnSync(process.execPath, ["-e", bootstrap, release, arch, platformModule, cli, ...args, "--dry-run"],
      { encoding: "utf8", timeout: 5000 });
    assert.ifError(run.error);
    const [platform, ...lines] = run.stdout.trim().split(/\r?\n/);
    return { status: run.status, platform: JSON.parse(platform), lines, errors: run.stderr };
  }
  for (const arch of ["x64", "arm64"]) {
    const actual = plan(distro, arch);
    assert.equal(actual.status, 0, actual.errors);
    assert.deepEqual(actual.platform, { hostPlatform: distribution.replace("ubuntu-", "ubuntu") + `-${arch}`,
      isOfficiallySupportedPlatform: true });
    const dependencyPlan = actual.lines.find((line) => line.includes("apt-get install"));
    assert.ok(dependencyPlan, `${distribution}/${arch} must have a Linux package plan`);
    assert.ok(dependencyPlan.includes("libnss3"));
    assert.ok(actual.lines.some((line) => line.startsWith("browser: chromium version ")), "workflow must select Chromium");
    assert.ok(!actual.lines.some((line) => /^browser: (firefox|webkit)\b/.test(line)));
    const unsupported = plan("99.04", arch);
    assert.equal(unsupported.platform.isOfficiallySupportedPlatform, false);
    assert.ok(!unsupported.lines.some((line) => line.includes("apt-get install")));
    assert.match(unsupported.errors, /does not support|Cannot install dependencies/);
  }
}, 30_000); // 四次 playwright --dry-run 子进程，每次最多 5s，CI runner 上会超过默认 5s
