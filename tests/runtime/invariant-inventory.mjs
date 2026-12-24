import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const catalog = readFileSync(new URL("invariant-catalog.md", import.meta.url), "utf8");
const baseline = catalog.match(/基线 `([0-9a-f]{40})`/)?.[1];
assert.ok(baseline, "catalog must identify its audited commit");
const args = process.argv.slice(2);
assert.ok(args.every((arg) => ["--paths", "--index"].includes(arg)), "use --paths or --index");
const files = execFileSync("git", args.includes("--index")
  ? ["ls-files", "-z"]
  : ["ls-tree", "-rz", "--name-only", baseline], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const rows = [...catalog.matchAll(/^### (M\d{2}) (.+)\nfiles (.+)$/gm)].map(([, id, name, text]) => ({
  id, name, patterns: text.split(/\s+/), files: [],
}));
const evidence = new Map([["existing_tests", 0], ["test_helpers", 0], ["dictionary_shards", 0]]);
assert.equal(rows.length, new Set(rows.map(({ id }) => id)).size);

function expand(pattern) {
  const match = /^(.*)\{([^{}]+)\}(.*)$/.exec(pattern);
  return match ? match[2].split(",").map((part) => `${match[1]}${part}${match[3]}`) : [pattern];
}

function matches(path, pattern) {
  return expand(pattern).some((value) => value.endsWith("/**") ? path.startsWith(value.slice(0, -2)) : path === value);
}

for (const path of files) {
  if (/^tests\/runtime\/invariant-/.test(path)) continue;
  const testFile = /\.(?:test|spec)\.[^.]+$/.test(path);
  const helper = path.startsWith("tests/runtime/helpers/");
  if (testFile) evidence.set("existing_tests", evidence.get("existing_tests") + 1);
  if (helper) evidence.set("test_helpers", evidence.get("test_helpers") + 1);
  if (/\/japanese_lexicon\/page-.*\.json(?:\.gz)?$/.test(path)) evidence.set("dictionary_shards", evidence.get("dictionary_shards") + 1);
  const hits = testFile || helper ? rows.filter(({ id }) => id === "M27")
    : rows.filter(({ patterns }) => patterns.some((pattern) => matches(path, pattern)));
  assert.equal(hits.length, 1, `${path} covered by ${hits.map(({ id }) => id).join(", ") || "no modules"}`);
  hits[0].files.push(path);
}

const total = rows.reduce((sum, row) => sum + row.files.length, 0);
if (!args.includes("--index")) assert.equal(total, 953);
for (const { id, name, files: paths } of rows) {
  assert.ok(paths.length > 0, `${id} has no tracked files`);
  console.log(`${id}\t${paths.length}\t${name}`);
  if (args.includes("--paths")) for (const path of paths) console.log(`\t${path}`);
}
console.log(`${total} tracked paths; ${rows.length} modules; ${[...evidence].map(([kind, count]) => `${kind}=${count}`).join("; ")}`);
