import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactName, formatBuildStamp, resolveBuildTime } from "./build-metadata.mjs";
import { readProjectVersion } from "./package-chrome.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const FORBIDDEN_PREFIXES = [".git/", "node_modules/", ".output/", "dist/"];

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function listArchiveEntries(archivePath) {
  const out = execFileSync("unzip", ["-Z1", archivePath], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.replace(/^\.\//, ""))
    .filter((line) => line.length > 0 && !line.endsWith("/"));
}

function listTreeFiles(rootDir, currentDir = rootDir) {
  const files = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listTreeFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      files.push(relative(rootDir, fullPath).split(sep).join("/"));
    }
  }
  return files.sort();
}

export function packageAmoSource({
  ref = "HEAD",
  archivePath,
  cwd = projectRoot,
  env = process.env,
} = {}) {
  const version = readProjectVersion(cwd);
  const buildStamp = formatBuildStamp(resolveBuildTime({ env }));
  const targetPath = resolve(
    archivePath ?? join(cwd, "dist", artifactName(version, buildStamp, "-source.zip")),
  );

  rmSync(targetPath, { force: true });
  mkdirSync(dirname(targetPath), { recursive: true });
  execFileSync("git", ["archive", "--format=zip", `--output=${targetPath}`, ref], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const entries = listArchiveEntries(targetPath);
  if (!entries.includes("package.json") || !entries.includes("package-lock.json")) {
    throw new Error("AMO source archive must include package.json and package-lock.json at its root");
  }
  const forbidden = entries.find((entry) =>
    FORBIDDEN_PREFIXES.some((prefix) => entry.startsWith(prefix)),
  );
  if (forbidden) {
    throw new Error(`AMO source archive contains forbidden path: ${forbidden}`);
  }

  return {
    archivePath: targetPath,
    ref,
    version,
    buildStamp,
    fileCount: entries.length,
    sizeBytes: statSync(targetPath).size,
    sha256: sha256File(targetPath),
  };
}

export function verifyAmoSourceReproducibility({
  sourceArchivePath,
  candidateXpiPath,
  env = process.env,
} = {}) {
  if (!sourceArchivePath || !candidateXpiPath) {
    throw new Error("sourceArchivePath and candidateXpiPath are required");
  }
  const sourceArchive = resolve(sourceArchivePath);
  const candidateXpi = resolve(candidateXpiPath);
  const workDir = mkdtempSync(join(tmpdir(), "bilayer-amo-verify-"));
  try {
    const srcDir = join(workDir, "source");
    const candidateDir = join(workDir, "candidate");
    const rebuiltDir = join(workDir, "rebuilt");
    mkdirSync(srcDir, { recursive: true });
    mkdirSync(candidateDir, { recursive: true });
    mkdirSync(rebuiltDir, { recursive: true });

    execFileSync("unzip", ["-q", sourceArchive, "-d", srcDir], { stdio: "pipe" });
    execFileSync("npm", ["ci", "--prefer-offline"], {
      cwd: srcDir,
      env: { ...process.env, ...env },
      stdio: "pipe",
      maxBuffer: 50 * 1024 * 1024,
    });
    execFileSync("npm", ["run", "package:firefox"], {
      cwd: srcDir,
      env: { ...process.env, ...env },
      stdio: "pipe",
      maxBuffer: 50 * 1024 * 1024,
    });

    const distDir = join(srcDir, "dist");
    const xpis = readdirSync(distDir).filter((name) => name.endsWith(".xpi"));
    if (xpis.length !== 1) {
      throw new Error(`Expected exactly 1 rebuilt XPI in ${distDir}, found ${xpis.length}: ${xpis.join(", ")}`);
    }
    const rebuiltXpi = join(distDir, xpis[0]);

    execFileSync("unzip", ["-q", candidateXpi, "-d", candidateDir], { stdio: "pipe" });
    execFileSync("unzip", ["-q", rebuiltXpi, "-d", rebuiltDir], { stdio: "pipe" });

    const candidateFiles = listTreeFiles(candidateDir);
    const rebuiltFiles = listTreeFiles(rebuiltDir);
    const candidateSet = new Set(candidateFiles);
    const rebuiltSet = new Set(rebuiltFiles);

    const missing = candidateFiles.filter((file) => !rebuiltSet.has(file));
    const added = rebuiltFiles.filter((file) => !candidateSet.has(file));
    const mismatched = [];
    for (const file of candidateFiles) {
      if (!rebuiltSet.has(file)) continue;
      if (sha256File(join(candidateDir, file)) !== sha256File(join(rebuiltDir, file))) {
        mismatched.push(file);
      }
    }

    if (missing.length > 0 || added.length > 0 || mismatched.length > 0) {
      throw new Error(
        `AMO reproducibility mismatch: missing=[${missing.join(", ")}], added=[${added.join(", ")}], mismatched=[${mismatched.join(", ")}]`,
      );
    }

    return {
      verified: true,
      fileCount: candidateFiles.length,
      candidateSha256: sha256File(candidateXpi),
      rebuiltSha256: sha256File(rebuiltXpi),
      rebuiltName: xpis[0],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = { ref: "HEAD", archivePath: undefined, verifyPath: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--ref" && argv[i + 1]) {
      options.ref = argv[++i];
    } else if (arg === "--out" && argv[i + 1]) {
      options.archivePath = argv[++i];
    } else if (arg === "--verify" && argv[i + 1]) {
      options.verifyPath = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return options;
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const archived = packageAmoSource({ ref: options.ref, archivePath: options.archivePath });
    const summary = { ...archived };
    if (options.verifyPath) {
      summary.reproducibility = verifyAmoSourceReproducibility({
        sourceArchivePath: archived.archivePath,
        candidateXpiPath: options.verifyPath,
      });
    }
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    console.error(error?.message || String(error));
    process.exit(1);
  }
}
