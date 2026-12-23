// [INPUT]: Playwright and a locally installed Chrome channel.
// [OUTPUT]: Explicit C-group browser probes with temporary output.
// [POS]: Browser tests outside default Vitest discovery.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.', testMatch: 'history-c-browser.spec.mjs', workers: 1, timeout: 30_000,
  reporter: 'list', outputDir: join(tmpdir(), `bilayer-history-c-results-${randomUUID()}`),
  use: {channel:'chrome', locale:'en-US', reducedMotion:'reduce', viewport:{width:1100,height:660},
    launchOptions:{args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']}},
});
