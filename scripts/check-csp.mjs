
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const defaultTargets = ["chrome-mv3", "firefox-mv3", "safari-mv3"].map((name) => join(projectRoot, ".output", name));
// 只有这些全局对象上的 eval 一定落到宿主全局 eval；任意对象的 .eval 可能是自定义方法
const globalObjects = new Set(["globalThis", "window", "self", "global"]);

/**
 * 返回源码中真实调用 eval/Function 的位置。
 * 解析失败（非 JS 载荷或语法超出 acorn）抛错，由调用方决定是否视为失败。
 */
export function findDynamicCodeCalls(source, fileName = "<source>") {
  const ast = parseSource(source, fileName);
  const calls = [];

  walk(ast, (node) => {
    if (node.type === "CallExpression") {
      const name = dynamicCalleeName(node.callee);
      if (name) calls.push({ name, line: node.loc.start.line, column: node.loc.start.column });
    }
    // new Function(...) 与调用等价，同样被 CSP 拦截
    if (node.type === "NewExpression" && node.callee.type === "Identifier" && node.callee.name === "Function") {
      calls.push({ name: "Function", line: node.loc.start.line, column: node.loc.start.column });
    }
  });

  return calls;
}

function parseSource(source, fileName) {
  const options = { ecmaVersion: "latest", locations: true, allowHashBang: true };
  try {
    return parse(source, { ...options, sourceType: "module" });
  } catch (moduleError) {
    try {
      return parse(source, { ...options, sourceType: "script" });
    } catch {
      throw new Error(`${fileName}: cannot be parsed as JavaScript (${moduleError.message})`);
    }
  }
}

// 直接调用 `(0, eval)(...)` 与 `window.eval(...)` 都落到宿主全局 eval
function dynamicCalleeName(callee) {
  const target = callee.type === "SequenceExpression" && callee.expressions.length > 0
    ? callee.expressions[callee.expressions.length - 1]
    : callee;
  return isGlobalOrBare(target) ? calleeName(target) : null;
}

function isGlobalOrBare(target) {
  if (target.type === "Identifier") return true;
  if (target.type !== "MemberExpression" || target.computed) return false;
  return target.object.type === "Identifier" && globalObjects.has(target.object.name);
}

function calleeName(target) {
  if (target.type === "Identifier" && (target.name === "eval" || target.name === "Function")) return target.name;
  if (target.type === "MemberExpression" && !target.computed && target.property.type === "Identifier") {
    return target.property.name === "eval" || target.property.name === "Function" ? target.property.name : null;
  }
  return null;
}

function walk(node, visit) {
  if (node === null || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else if (value && typeof value === "object" && typeof value.type === "string") {
      walk(value, visit);
    }
  }
}

function listJavaScriptFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listJavaScriptFiles(path));
    else if (entry.isFile() && /\.(?:m?js|cjs)$/.test(entry.name)) files.push(path);
  }
  return files;
}

function scan(paths) {
  const failures = [];
  let scanned = 0;

  for (const target of paths) {
    const info = statSync(target, { throwIfNoEntry: false });
    if (!info) throw new Error(`CSP scan target is missing: ${target}; run the matching wxt build first`);
    const files = info.isDirectory() ? listJavaScriptFiles(target) : [target];
    for (const file of files) {
      scanned += 1;
      for (const call of findDynamicCodeCalls(readFileSync(file, "utf8"), file)) {
        failures.push(`${file}:${call.line}:${call.column + 1} calls ${call.name}()`);
      }
    }
  }

  return { scanned, failures };
}

// 正负样本：注释、字符串与自定义同名方法都不得误报，直接/间接调用必须命中
const selfTestSamples = [
  { expect: true, name: "direct eval", source: "eval('1 + 1');" },
  { expect: true, name: "indirect eval", source: "(0, eval)('1 + 1');" },
  { expect: true, name: "window.eval", source: "window.eval('1 + 1');" },
  { expect: true, name: "new Function", source: "new Function('return 1')();" },
  { expect: false, name: "comment", source: "// eval('1 + 1')\n/* new Function('return 1') */" },
  { expect: false, name: "string", source: "const text = \"eval('1 + 1')\";" },
  { expect: false, name: "custom method", source: "parser.eval('1 + 1');" },
  { expect: false, name: "no call", source: "const evalLater = 1; const FunctionRef = 2;" },
];

function selfTest() {
  const failures = [];
  for (const sample of selfTestSamples) {
    const found = findDynamicCodeCalls(sample.source, sample.name).length > 0;
    if (found !== sample.expect) {
      failures.push(`${sample.name}: expected ${sample.expect ? "a finding" : "no finding"}, got ${found}`);
    }
  }
  if (failures.length > 0) {
    return 1;
  }
  console.log(`CSP scanner self-test passed (${selfTestSamples.length} samples).`);
  return 0;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--self-test") {
      process.exit(selfTest());
    }
    const targets = args.length > 0 ? args.map((arg) => resolve(arg)) : defaultTargets;
    const { scanned, failures } = scan(targets);
    if (failures.length > 0) {
      for (const failure of failures) console.error(failure);
      console.error(`CSP scan failed: ${failures.length} dynamic code call(s) in ${scanned} file(s).`);
      process.exit(1);
    }
    console.log(`CSP scan passed (${scanned} JavaScript files, no eval/Function calls).`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
