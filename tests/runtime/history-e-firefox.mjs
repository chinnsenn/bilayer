import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isolatedBuild } from "./history-e-build.mjs";
import { packageFirefoxExtension } from "../../scripts/package-firefox.mjs";

const build = isolatedBuild();
let firefox, socket, collector;
async function until(read, check, ms, label) {
  const end = Date.now() + ms;
  let observed;
  do {
    observed = await read();
    if (check(observed)) return observed;
    await delay(200);
  } while (Date.now() < end);
  throw new Error(`${label}: ${JSON.stringify(observed)}`);
}

function marionette(wire) {
  const frames = [], receivers = [];
  let buffer = Buffer.alloc(0), sequence = 0;
  wire.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let colon = buffer.indexOf(58); colon >= 0; colon = buffer.indexOf(58)) {
      const end = colon + 1 + Number(buffer.subarray(0, colon).toString());
      if (buffer.length < end) break;
      const message = JSON.parse(buffer.subarray(colon + 1, end).toString());
      buffer = buffer.subarray(end);
      if (receivers.length) receivers.shift()(message);
      else frames.push(message);
    }
  });
  const read = () => frames.length ? Promise.resolve(frames.shift()) : new Promise((resolve, reject) => {
    const expired = setTimeout(() => reject(new Error("Marionette response deadline")), 8000);
    receivers.push(message => { clearTimeout(expired); resolve(message); });
  });
  return { read, async call(name, params = {}) {
    const id = ++sequence;
    const body = JSON.stringify([0, id, name, params]);
    wire.write(`${Buffer.byteLength(body)}:${body}`);
    const [direction, responseId, error, value] = await read();
    assert.deepEqual([direction, responseId, error], [1, id, null], JSON.stringify(error));
    return value?.value ?? value;
  } };
}

try {
  const output = build.build("firefox");
  const manifest = JSON.parse(await readFile(join(output, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.background.scripts, ["background.js"]);
  assert.notEqual(manifest.background.persistent, true);
  assert.equal(manifest.background.service_worker, undefined);
  const extensionId = manifest.browser_specific_settings.gecko.id;
  const pack = name => packageFirefoxExtension({ sourceDir: output, stagingDir: join(build.root, name),
    archivePath: join(build.root, `${name}.xpi`), env: { BILAYER_BUILD_TIME: "2026-01-01T00:00:00Z" } }).archivePath;
  const stock = pack("stock");
  let collected;
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=", "base64");
  collector = createHttpServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname !== "/history-e-firefox" || !url.searchParams.has("result")) { response.writeHead(404).end(); return; }
    collected = JSON.parse(url.searchParams.get("result"));
    response.writeHead(200, { "Content-Type": "image/png" }).end(pixel);
  }).listen(0, "127.0.0.1");
  await once(collector, "listening");
  // The probe executes as a plain extension page script. Its event page, manifest and permissions are the stock artifact's.
  const reportUrl = `http://127.0.0.1:${collector.address().port}/history-e-firefox`;
  await copyFile(new URL("./history-e-firefox-page.mjs", import.meta.url), join(output, "history-e-firefox-page.mjs"));
  for (const name of ["onboarding.html", "settings.html"]) {
    const path = join(output, name);
    const html = await readFile(path, "utf8");
    await writeFile(path, html.replace("</body>", `<script type="module" src="/history-e-firefox-page.mjs?collector=${encodeURIComponent(reportUrl)}"></script></body>`));
  }
  const instrumented = pack("instrumented");
  const profile = join(build.root, "firefox-profile");
  await mkdir(profile);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const preferences = {
    "marionette.port": port, "browser.shell.checkDefaultBrowser": false,
    "browser.startup.page": 0, "network.proxy.type": 1, "network.proxy.no_proxies_on": "127.0.0.1",
    "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 9,
    "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 9,
  };
  await writeFile(join(profile, "user.js"), Object.entries(preferences).map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join("\n"));
  firefox = spawn(process.env.BILAYER_HISTORY_E_FIREFOX ?? "/Applications/Firefox.app/Contents/MacOS/firefox",
    ["--no-remote", "--headless", "--profile", profile, "--marionette"], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const stream of [firefox.stdout, firefox.stderr]) stream.on("data", text => { log += text; });
  const ready = until(async () => {
    const wire = createConnection(port, "127.0.0.1");
    return once(wire, "connect").then(() => wire, () => { wire.destroy(); return null; });
  }, Boolean, 22_000, "Firefox did not open the Marionette port");
  try { socket = await Promise.race([ready, once(firefox, "exit").then(([code]) => { throw new Error(`Firefox exited ${code}`); })]); }
  catch (error) { throw new Error(`${error.message}: ${log}`, { cause: error }); }
  const driver = marionette(socket);
  assert.equal((await driver.read()).marionetteProtocol, 3);
  const session = await driver.call("WebDriver:NewSession", { capabilities: { alwaysMatch: { browserName: "firefox" } } });
  assert.equal(session.capabilities.browserName, "firefox");
  assert.equal(await driver.call("Addon:Install", { path: stock, temporary: true }), extensionId);
  await until(async () => {
    for (const handle of await driver.call("WebDriver:GetWindowHandles")) {
      await driver.call("WebDriver:SwitchToWindow", { handle });
      const url = await driver.call("WebDriver:GetCurrentURL");
      if (/^moz-extension:\/\/[^/]+\/onboarding\.html/.test(url)) return url;
    }
    return null;
  }, Boolean, 12_000, "temporary extension did not open onboarding");
  console.log(`D159 Firefox ${session.capabilities.browserVersion}: stock XPI loaded temporarily and opened its generated onboarding page.`);
  await driver.call("Addon:Uninstall", { id: extensionId });
  assert.equal(await driver.call("Addon:Install", { path: instrumented, temporary: true }), extensionId);
  const observed = await until(async () => collected, Boolean, 65_000, "extension page did not report the event page lifecycle");
  console.log(JSON.stringify(observed, null, 2));
  assert.equal(observed.error, undefined, observed.stack);
  const { settingsTab } = observed;
  assert.ok(Number.isInteger(settingsTab.id));
  assert.match(settingsTab.url, /^moz-extension:\/\/[^/]+\/settings\.html\?tab=subtitles$/);
  const reply = { ok: true, tabs: [settingsTab] };
  assert.deepEqual(observed, { first: reply, second: reply, settingsTab, initialCount: 1, stoppedCount: 0,
    after: { count: 1, marker: null }, historyEEventPageMarker: "across-idle", noReceiver: { ok: true, state: null } });
  console.log(`D159 Firefox ${session.capabilities.browserVersion}: packaged event page running → stopped → running; real settings reply and storage marker survived.`);
} finally {
  socket?.destroy();
  collector?.close();
  if (firefox?.pid && firefox.exitCode === null) {
    const exited = once(firefox, "exit");
    firefox.kill();
    await exited;
  }
  build.dispose();
}
