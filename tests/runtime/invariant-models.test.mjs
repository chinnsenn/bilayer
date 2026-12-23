import { test } from "vitest";
import { modelChecks } from "./invariant-models.mjs";

for (const [id, name, check] of modelChecks) test(`${id} ${name}`, check);
