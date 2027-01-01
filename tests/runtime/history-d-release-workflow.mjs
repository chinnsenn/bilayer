import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const core = dirname(require.resolve("playwright-core/package.json"));
const { yaml } = require(join(core, "lib/utilsBundle.js"));
const workflow = yaml.parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"));
const [release] = Object.values(workflow.jobs);

function namedStep(name) {
  const matches = release.steps.filter((step) => step.name === name);
  assert.equal(matches.length, 1, `expected one release step named ${name}`);
  return matches[0];
}

export const preconditions = namedStep("Assert release preconditions and extract changelog section").run;
export const publishCondition = namedStep("Create or update the GitHub Release").if;
export const artifactCondition = namedStep("Upload the ad-hoc DMG as a workflow artifact (manual dry run)").if;
export const releaseCondition = release.if;
export const checkoutDepth = release.steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"];
export const releaseEvents = workflow.on;
export const nextVersionStep = workflow.jobs["next-version"].steps.find((step) => step.run).run;
