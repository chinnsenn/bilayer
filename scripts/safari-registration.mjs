
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function parsePluginPaths(output, extensionId) {
  const paths = [];
  let record = null;
  const finishRecord = () => {
    if (record?.id === extensionId) {
      if (!record.path) throw new Error(`无法解析 ${extensionId} 的 pluginkit 路径：${record.header}`);
      paths.push(record.path);
    }
  };

  for (const line of output.split(/\r?\n/)) {
    const header = line.match(/^\s*[+\-!=?]?\s*([A-Za-z0-9][A-Za-z0-9.-]*)\s*\([^)]*\)/);
    if (header) {
      finishRecord();
      record = { id: header[1], header: line, path: null };
    }
    if (record?.id !== extensionId) continue;
    // -v 的路径可能跟在记录头后或独占缩进行；保留路径内的空格。
    const path = line.match(/(?:^|\s)(\/.*\.appex)\s*$/)?.[1];
    if (!path) continue;
    if (!/^\/.*\.app\/Contents\/PlugIns\/[^/]+\.appex$/.test(path) || /[\r\n]/.test(path)) {
      throw new Error(`不支持的 pluginkit 扩展路径：${path}`);
    }
    if (record.path) throw new Error(`同一 pluginkit 记录出现多个路径：${record.header}`);
    record.path = path;
  }
  finishRecord();
  return [...new Set(paths)];
}

export function assertInstalledPluginPaths(paths, expectedPath) {
  if (paths.length !== 1 || paths[0] !== expectedPath) {
    throw new Error(`扩展必须仅登记在 ${expectedPath}；实际路径：${paths.join("，") || "（无）"}`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, extensionId, expectedPath, ...extra] = process.argv.slice(2);
    if (!extensionId || extra.length || !["paths", "verify"].includes(command)
        || (command === "verify" ? !expectedPath : expectedPath !== undefined)) {
      throw new Error("用法: safari-registration.mjs paths <extension-id> | verify <extension-id> <installed-appex>");
    }
    const paths = parsePluginPaths(readFileSync(0, "utf8"), extensionId);
    if (command === "paths") {
      for (const path of paths) console.log(path);
    } else {
      console.log(`==> pluginkit 中 ${extensionId} 的实际路径：`);
      console.log(paths.join("\n") || "（无）");
      assertInstalledPluginPaths(paths, expectedPath);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
