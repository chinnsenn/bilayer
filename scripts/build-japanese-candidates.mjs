
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { collectNoticeEntries, renderNoticeHtml } from "./notice-html.mjs";

const SOURCE_PACKAGE = "mecab-ipadic-seed";
const SOURCE_VERSION = "0.0.2";
const DICTIONARY_VERSION = "mecab-ipadic-2.7.0-20070801";
const SOURCE_ARCHIVE_SHA256 = "64a6cc686b9c0e2a3e96f6894981cbd582cda3f1a17f8db9a50e112bcf757d85";
const SOURCE_CSV_SHA256 = "080197eb0284f6206329ce79c3277ad7245797dc73962ebe23c27f4edc2666f7";
const SOURCE_NOTICE_SHA256 = "4ff4fed409345ed8a6e2f96651b1f0e9d5a1c20f27fa6d4a5d1958a9c131507e";
const SEMANTICS_VERSION = "bilayer-ipadic-hiragana-v2";
const SCHEMA_VERSION = 2;
const SHARD_CODEPOINT_BITS = 6;
const V1_SCHEMA_VERSION = 1;
const V1_SHARD_CODEPOINT_BITS = 3;
const EXPECTED_SOURCE_ROWS = 392126;
const DEFAULT_OUTPUT = new URL("../extension/src/background/japanese_lexicon/", import.meta.url);
const DEFAULT_NOTICE = new URL("../extension/src/settings/third-party-notices.html", import.meta.url);
const HAN_PATTERN = /\p{Script=Han}/u;

const args = parseArguments(process.argv.slice(2));
if (args.help) {
  process.stdout.write(`${usage()}\n`);
  process.exit(0);
}
const inputModes = [args.sourceDir, args.archive, args.repack].filter(Boolean);
if (inputModes.length !== 1) {
  throw new Error("Pass exactly one of --source-dir, --archive, or --repack");
}

const outputDir = resolve(args.outputDir ?? fileURLToPath(DEFAULT_OUTPUT));
const noticeOutput = resolve(args.noticeOutput ?? fileURLToPath(DEFAULT_NOTICE));

if (args.repack) {
  const repackDir = resolve(args.repack);
  if (pathsOverlap(noticeOutput, repackDir)) {
    throw new Error("Notice output must not overlap the repack lexicon directory");
  }
  const generated = repackExistingAssets(repackDir, noticeOutput);
  writeAssets(outputDir, noticeOutput, generated);
  printSummary(generated, outputDir, noticeOutput);
} else {
  const sourceInput = args.sourceDir ? resolve(args.sourceDir) : resolve(args.archive);
  if (pathsOverlap(outputDir, sourceInput) || pathsOverlap(noticeOutput, sourceInput)) {
    throw new Error("Generated assets must not overlap the offline source directory or archive");
  }
  const extracted = args.archive ? extractPinnedArchive(sourceInput) : null;
  const packageDir = extracted?.packageDir ?? sourceInput;
  try {
    const generated = buildAssets(packageDir);
    writeAssets(outputDir, noticeOutput, generated);
    printSummary(generated, outputDir, noticeOutput);
  } finally {
    if (extracted) rmSync(extracted.directory, { recursive: true, force: true });
  }
}

function printSummary(generated, outputDirPath, noticeOutputPath) {
  process.stdout.write(`${JSON.stringify({
    schemaVersion: generated.manifest.schemaVersion,
    encoding: generated.manifest.encoding,
    shardCodePointBits: generated.manifest.shardCodePointBits,
    source: `${SOURCE_PACKAGE}@${SOURCE_VERSION}`,
    sourceArchiveSha256: SOURCE_ARCHIVE_SHA256,
    sourceCsvSha256: SOURCE_CSV_SHA256,
    dictionaryVersion: DICTIONARY_VERSION,
    semanticsVersion: SEMANTICS_VERSION,
    datasetSha256: generated.manifest.datasetSha256,
    dictionaryFingerprint: generated.manifest.dictionaryFingerprint,
    posTable: generated.manifest.posTable,
    entries: generated.manifest.records,
    pages: Object.keys(generated.manifest.pages).length,
    rawBytes: generated.rawBytes,
    outputDir: outputDirPath,
    noticeOutput: noticeOutputPath
  }, null, 2)}\n`);
}

function parseArguments(values) {
  const parsed = {};
  const optionKeys = {
    "--source-dir": "sourceDir",
    "--archive": "archive",
    "--repack": "repack",
    "--output-dir": "outputDir",
    "--notice-output": "noticeOutput"
  };
  for (let index = 0; index < values.length; index += 1) {
    const name = values[index];
    if (name === "--help" || name === "-h") parsed.help = true;
    else if (Object.hasOwn(optionKeys, name)) {
      const value = values[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${name} requires a path`);
      const key = optionKeys[name];
      if (parsed[key]) throw new Error(`${name} may be passed only once`);
      parsed[key] = value;
      index += 1;
    } else throw new Error(`Unknown option: ${name}`);
  }
  return parsed;
}

function usage() {
  return [
    "Usage: node scripts/build-japanese-candidates.mjs (--source-dir <package-dir> | --archive <pinned.tgz> | --repack <lexicon-dir>) [options]",
    "Options:",
    "  --output-dir <dir>       Generated JSON pages and manifest (default: extension/src/background/japanese_lexicon)",
    "  --notice-output <file>   Escaped full IPADIC notice HTML (default: extension/src/settings/third-party-notices.html)",
    "  --help                   Show this help"
  ].join("\n");
}

function extractPinnedArchive(archivePath) {
  const archiveBytes = readFileSync(archivePath);
  const actualHash = sha256(archiveBytes);
  if (actualHash !== SOURCE_ARCHIVE_SHA256) {
    throw new Error(`Source archive SHA-256 mismatch: ${actualHash}`);
  }
  const directory = mkdtempSync(join(tmpdir(), "bilayer-ipadic-build-"));
  const extractedPackage = join(directory, "package");
  mkdirSync(extractedPackage, { recursive: true });
  const result = spawnSync("tar", [
    "-xzf", archivePath, "-C", directory,
    "package/package.json", "package/NOTICE.md", "package/lib/dict"
  ], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    rmSync(directory, { recursive: true, force: true });
    throw new Error(`Could not extract pinned IPADIC source with tar: ${(result.stderr || result.error?.message || "tar failed").trim()}`);
  }
  return { directory, packageDir: extractedPackage };
}

function addRecord(byPage, surface, hiragana, partOfSpeech) {
  const firstCodePoint = surface.codePointAt(0);
  const pageId = (firstCodePoint >>> SHARD_CODEPOINT_BITS).toString(16).padStart(2, "0");
  const initialKey = firstCodePoint.toString(16).padStart(4, "0");
  let page = byPage.get(pageId);
  if (!page) byPage.set(pageId, page = new Map());
  let entries = page.get(initialKey);
  if (!entries) page.set(initialKey, entries = new Map());
  const identity = `${surface}\u0000${hiragana}\u0000${partOfSpeech}`;
  if (!entries.has(identity)) entries.set(identity, [surface, hiragana, partOfSpeech]);
}

function buildAssets(packageDir) {
  const packageMetadata = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  if (packageMetadata.name !== SOURCE_PACKAGE || packageMetadata.version !== SOURCE_VERSION) {
    throw new Error(`Expected ${SOURCE_PACKAGE}@${SOURCE_VERSION}`);
  }
  const notice = readFileSync(join(packageDir, "NOTICE.md"));
  const actualNoticeHash = sha256(notice);
  if (actualNoticeHash !== SOURCE_NOTICE_SHA256) throw new Error(`IPADIC notice SHA-256 mismatch: ${actualNoticeHash}`);

  const dictionaryDir = join(packageDir, "lib", "dict");
  const csvNames = readdirSync(dictionaryDir).filter((name) => name.endsWith(".csv")).sort(compareText);
  if (csvNames.length !== 26) throw new Error(`Expected 26 pinned IPADIC CSV files, found ${csvNames.length}`);
  const csvHash = createHash("sha256");
  const byPage = new Map();
  let sourceRows = 0;
  let hanRows = 0;

  for (const filename of csvNames) {
    const bytes = readFileSync(join(dictionaryDir, filename));
    csvHash.update(Buffer.from(filename, "utf8"));
    csvHash.update(Buffer.from([0]));
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(bytes.byteLength));
    csvHash.update(size);
    csvHash.update(bytes);

    const lines = bytes.toString("utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      sourceRows += 1;
      const fields = line.split(",");
      if (fields.length !== 13) throw new Error(`Unexpected CSV row shape in ${filename}`);
      const surface = fields[0];
      const reading = fields[11];
      const partOfSpeech = fields[4];
      if (!surface || !reading || reading === "*" || !HAN_PATTERN.test(surface)) continue;
      hanRows += 1;
      const hiragana = toHiragana(reading);
      if (!hiragana) continue;
      addRecord(byPage, surface, hiragana, partOfSpeech);
    }
  }

  const actualCsvHash = csvHash.digest("hex");
  if (actualCsvHash !== SOURCE_CSV_SHA256) throw new Error(`IPADIC CSV SHA-256 mismatch: ${actualCsvHash}`);
  if (sourceRows !== EXPECTED_SOURCE_ROWS) throw new Error(`Expected ${EXPECTED_SOURCE_ROWS} IPADIC rows, found ${sourceRows}`);

  return buildV2Assets({
    byPage,
    actualCsvHash,
    actualNoticeHash,
    noticeText: notice.toString("utf8"),
    sourceRows,
    rowsWithHanAndReading: hanRows
  });
}

function repackExistingAssets(repackDir, noticeOutputPath) {
  const manifestPath = existsSync(join(repackDir, "index.json"))
    ? join(repackDir, "index.json")
    : join(repackDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`Missing lexicon manifest: ${manifestPath}`);
  const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isPlainObject(existing)) throw new Error("lexicon manifest is not an object");
  const isV1 = existing.schemaVersion === V1_SCHEMA_VERSION;
  const isV2Gzip = existing.schemaVersion === SCHEMA_VERSION && existing.encoding === "gzip";
  if (!isV1 && !isV2Gzip) {
    throw new Error(`Expected v1 or v2 gzip lexicon manifest, found schemaVersion=${existing.schemaVersion} encoding=${existing.encoding}`);
  }
  const expectedBits = isV1 ? V1_SHARD_CODEPOINT_BITS : SHARD_CODEPOINT_BITS;
  if (existing.shardCodePointBits !== expectedBits) {
    throw new Error(`Expected shardCodePointBits=${expectedBits}, found ${existing.shardCodePointBits}`);
  }
  if (existing.dictionaryVersion !== DICTIONARY_VERSION) throw new Error(`Unexpected dictionaryVersion: ${existing.dictionaryVersion}`);
  if (existing.semanticsVersion !== SEMANTICS_VERSION) throw new Error(`Unexpected semanticsVersion: ${existing.semanticsVersion}`);
  if (existing.sourcePackage !== SOURCE_PACKAGE) throw new Error(`Unexpected sourcePackage: ${existing.sourcePackage}`);
  if (existing.sourcePackageVersion !== SOURCE_VERSION) throw new Error(`Unexpected sourcePackageVersion: ${existing.sourcePackageVersion}`);
  if (existing.sourceArchiveSha256 !== SOURCE_ARCHIVE_SHA256) throw new Error(`sourceArchiveSha256 mismatch: ${existing.sourceArchiveSha256}`);
  if (existing.sourceCsvSha256 !== SOURCE_CSV_SHA256) throw new Error(`sourceCsvSha256 mismatch: ${existing.sourceCsvSha256}`);
  if (existing.sourceNoticeSha256 !== SOURCE_NOTICE_SHA256) throw new Error(`sourceNoticeSha256 mismatch: ${existing.sourceNoticeSha256}`);
  if (existing.sourceRows !== EXPECTED_SOURCE_ROWS) throw new Error(`Expected sourceRows=${EXPECTED_SOURCE_ROWS}, found ${existing.sourceRows}`);
  if (!Number.isSafeInteger(existing.rowsWithHanAndReading) || existing.rowsWithHanAndReading <= 0) {
    throw new Error(`Invalid rowsWithHanAndReading: ${existing.rowsWithHanAndReading}`);
  }
  if (!Number.isSafeInteger(existing.records) || existing.records <= 0) {
    throw new Error(`Invalid records: ${existing.records}`);
  }
  if (!isPlainObject(existing.pages) || Object.keys(existing.pages).length === 0) {
    throw new Error("manifest pages map is empty or invalid");
  }
  const posTable = isV2Gzip ? existing.posTable : null;
  if (isV2Gzip && (!Array.isArray(posTable) || posTable.length === 0 || posTable.some((p) => typeof p !== "string" || !p))) {
    throw new Error("v2 gzip manifest posTable is invalid");
  }

  // 全量在内存中读完并校验所有分片，再写任何输出文件，避免原地 --repack 写坏源目录。
  const sortedPages = Object.entries(existing.pages).sort(([left], [right]) => comparePageId(left, right));
  const existingDatasetDigest = createHash("sha256");
  const byPage = new Map();
  let totalRecords = 0;

  for (const [pageId, descriptor] of sortedPages) {
    const expectedFile = isV1 ? `page-${pageId}.json` : `page-${pageId}.json.gz`;
    if (!/^[0-9a-f]{2,4}$/.test(pageId) || !isPlainObject(descriptor) || descriptor.file !== expectedFile) {
      throw new Error(`Invalid page descriptor for ${pageId}`);
    }
    const pagePath = resolve(repackDir, descriptor.file);
    if (!isSameOrChild(resolve(repackDir), pagePath)) {
      throw new Error(`page path escapes repack directory: ${descriptor.file}`);
    }
    const storedBytes = readFileSync(pagePath);
    if (storedBytes.byteLength !== descriptor.bytes) {
      throw new Error(`page ${pageId} byte length mismatch: expected ${descriptor.bytes}, got ${storedBytes.byteLength}`);
    }
    const actualPageSha = sha256(storedBytes);
    if (actualPageSha !== descriptor.sha256) {
      throw new Error(`page ${pageId} SHA-256 mismatch: expected ${descriptor.sha256}, got ${actualPageSha}`);
    }
    existingDatasetDigest.update(Buffer.from(descriptor.file, "utf8"));
    existingDatasetDigest.update(Buffer.from([0]));
    existingDatasetDigest.update(Buffer.from(descriptor.sha256, "hex"));

    const rawBytes = isV2Gzip ? gunzipSync(storedBytes, { maxOutputLength: descriptor.rawBytes }) : storedBytes;
    if (isV2Gzip && rawBytes.byteLength !== descriptor.rawBytes) {
      throw new Error(`page ${pageId} raw byte length mismatch: expected ${descriptor.rawBytes}, got ${rawBytes.byteLength}`);
    }
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    const expectedSchema = isV1 ? V1_SCHEMA_VERSION : SCHEMA_VERSION;
    if (!isPlainObject(parsed) || parsed.schemaVersion !== expectedSchema || parsed.id !== pageId || !isPlainObject(parsed.entries)) {
      throw new Error(`Invalid page payload shape for ${pageId}`);
    }
    let pageRecords = 0;
    for (const [initial, entries] of Object.entries(parsed.entries)) {
      if (!/^[0-9a-f]{4,6}$/.test(initial)
        || (Number.parseInt(initial, 16) >>> expectedBits) !== Number.parseInt(pageId, 16)
        || !Array.isArray(entries)) {
        throw new Error(`Invalid initial bucket ${initial} in page ${pageId}`);
      }
      for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 3 || typeof entry[0] !== "string" || typeof entry[1] !== "string") {
          throw new Error(`Invalid entry in page ${pageId}/${initial}`);
        }
        const pos = isV1 ? entry[2] : (typeof entry[2] === "number" && Number.isSafeInteger(entry[2]) ? posTable[entry[2]] : null);
        if (typeof pos !== "string" || !pos
          || !entry[0] || !entry[1]
          || entry[0].codePointAt(0).toString(16).padStart(4, "0") !== initial
          || !HAN_PATTERN.test(entry[0])) {
          throw new Error(`Invalid entry in page ${pageId}/${initial}`);
        }
        addRecord(byPage, entry[0], entry[1], pos);
        pageRecords += 1;
      }
    }
    if (pageRecords !== descriptor.records) {
      throw new Error(`page ${pageId} record count mismatch: expected ${descriptor.records}, got ${pageRecords}`);
    }
    totalRecords += pageRecords;
  }

  const existingDatasetSha256 = existingDatasetDigest.digest("hex");
  if (existingDatasetSha256 !== existing.datasetSha256) {
    throw new Error(`datasetSha256 mismatch: expected ${existing.datasetSha256}, got ${existingDatasetSha256}`);
  }
  const fingerprintParts = isV1
    ? [
      `schema=${V1_SCHEMA_VERSION}`,
      `dictionary=${DICTIONARY_VERSION}`,
      `semantics=${SEMANTICS_VERSION}`,
      `source=${SOURCE_CSV_SHA256}`,
      `dataset=${existingDatasetSha256}`
    ]
    : [
      `schema=${SCHEMA_VERSION}`,
      `dictionary=${DICTIONARY_VERSION}`,
      `semantics=${SEMANTICS_VERSION}`,
      `source=${SOURCE_CSV_SHA256}`,
      `shard=${SHARD_CODEPOINT_BITS}`,
      `pos=${posTable.join(",")}`,
      `dataset=${existingDatasetSha256}`
    ];
  const existingFingerprint = sha256(Buffer.from(fingerprintParts.join("\n"), "utf8"));
  if (existingFingerprint !== existing.dictionaryFingerprint) {
    throw new Error(`dictionaryFingerprint mismatch: expected ${existing.dictionaryFingerprint}, got ${existingFingerprint}`);
  }
  if (totalRecords !== existing.records) {
    throw new Error(`total record count mismatch: expected ${existing.records}, got ${totalRecords}`);
  }

  const existingNoticeHtml = readFileSync(noticeOutputPath, "utf8");
  const escapedNotice = existingNoticeHtml.match(/<pre>([\s\S]*?)<\/pre>/)?.[1];
  if (!escapedNotice) {
    throw new Error(`Existing notice HTML missing <pre> block: ${noticeOutputPath}`);
  }
  const noticeText = unescapeNoticeHtml(escapedNotice);
  const actualNoticeHash = sha256(Buffer.from(noticeText, "utf8"));
  if (actualNoticeHash !== SOURCE_NOTICE_SHA256) {
    throw new Error(`Existing notice HTML SHA-256 mismatch: ${actualNoticeHash}`);
  }

  const generated = buildV2Assets({
    byPage,
    actualCsvHash: SOURCE_CSV_SHA256,
    actualNoticeHash,
    noticeText,
    sourceRows: existing.sourceRows,
    rowsWithHanAndReading: existing.rowsWithHanAndReading
  });
  if (generated.manifest.records !== existing.records) {
    throw new Error(`Repack record count mismatch: expected ${existing.records}, got ${generated.manifest.records}`);
  }
  return generated;
}

function buildV2Assets({ byPage, actualCsvHash, actualNoticeHash, noticeText, sourceRows, rowsWithHanAndReading }) {
  const posCounts = new Map();
  for (const initialsMap of byPage.values()) {
    for (const entriesMap of initialsMap.values()) {
      for (const [, , partOfSpeech] of entriesMap.values()) {
        posCounts.set(partOfSpeech, (posCounts.get(partOfSpeech) ?? 0) + 1);
      }
    }
  }
  const posTable = [...posCounts.entries()]
    .sort((left, right) => (right[1] - left[1]) || compareText(left[0], right[0]))
    .map(([pos]) => pos);
  const posIndexByName = new Map(posTable.map((pos, index) => [pos, index]));

  const pageFiles = [];
  let records = 0;
  for (const pageId of [...byPage.keys()].sort(comparePageId)) {
    const entriesByInitial = {};
    const initials = [...byPage.get(pageId).keys()].sort(comparePageId);
    let pageRecords = 0;
    for (const initial of initials) {
      const sortedEntries = [...byPage.get(pageId).get(initial).values()]
        .sort((left, right) => compareText(left[0], right[0]) || compareText(left[1], right[1]) || compareText(left[2], right[2]));
      const encodedEntries = sortedEntries.map(([surface, hiragana, partOfSpeech]) => [
        surface,
        hiragana,
        posIndexByName.get(partOfSpeech)
      ]);
      records += encodedEntries.length;
      pageRecords += encodedEntries.length;
      entriesByInitial[initial] = encodedEntries;
    }
    const rawPayload = Buffer.from(`${JSON.stringify({ schemaVersion: SCHEMA_VERSION, id: pageId, entries: entriesByInitial })}\n`, "utf8");
    pageFiles.push({
      file: `page-${pageId}.json`,
      id: pageId,
      bytes: rawPayload.byteLength,
      records: pageRecords,
      sha256: sha256(rawPayload),
      payload: rawPayload
    });
  }

  const datasetDigest = createHash("sha256");
  for (const page of pageFiles) {
    datasetDigest.update(Buffer.from(page.file, "utf8"));
    datasetDigest.update(Buffer.from([0]));
    datasetDigest.update(Buffer.from(page.sha256, "hex"));
  }
  const datasetSha256 = datasetDigest.digest("hex");
  const fingerprint = sha256(Buffer.from([
    `schema=${SCHEMA_VERSION}`,
    `dictionary=${DICTIONARY_VERSION}`,
    `semantics=${SEMANTICS_VERSION}`,
    `source=${actualCsvHash}`,
    `shard=${SHARD_CODEPOINT_BITS}`,
    `pos=${posTable.join(",")}`,
    `dataset=${datasetSha256}`
  ].join("\n"), "utf8"));
  const rawBytes = pageFiles.reduce((total, page) => total + page.bytes, 0);
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    encoding: "json",
    dictionaryVersion: DICTIONARY_VERSION,
    semanticsVersion: SEMANTICS_VERSION,
    sourcePackage: SOURCE_PACKAGE,
    sourcePackageVersion: SOURCE_VERSION,
    sourceArchiveSha256: SOURCE_ARCHIVE_SHA256,
    sourceCsvSha256: actualCsvHash,
    sourceNoticeSha256: actualNoticeHash,
    sourceRows,
    rowsWithHanAndReading,
    records,
    datasetSha256,
    dictionaryFingerprint: fingerprint,
    readingSystem: "IPADIC katakana readings converted deterministically to hiragana",
    shardCodePointBits: SHARD_CODEPOINT_BITS,
    shardStrategy: "contiguous blocks of 64 Unicode code points; uncompressed JSON with manifest posTable; entries retain the complete first code point",
    posTable,
    rawBytes,
    pages: Object.fromEntries(pageFiles.map(({ id, file, bytes, records: pageRecords, sha256: pageSha256 }) => [id, {
      file, bytes, records: pageRecords, sha256: pageSha256
    }]))
  };
  return {
    manifest,
    pageFiles,
    noticeHtml: renderNoticeHtml({
      dictionaryVersion: DICTIONARY_VERSION,
      dictionaryNotice: noticeText,
      entries: collectNoticeEntries(fileURLToPath(new URL("..", import.meta.url)))
    }),
    rawBytes
  };
}

function unescapeNoticeHtml(escaped) {
  return escaped
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function toHiragana(value) {
  let output = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint >= 0x30a1 && codePoint <= 0x30f6) output += String.fromCodePoint(codePoint - 0x60);
    else if (codePoint === 0x30fd) output += "ゝ";
    else if (codePoint === 0x30fe) output += "ゞ";
    else output += character;
  }
  return output;
}

function writeAssets(outputDir, noticeOutput, generated) {
  mkdirSync(outputDir, { recursive: true });
  const nextIndexPath = join(outputDir, "index.json");
  const legacyManifestPath = join(outputDir, "manifest.json");
  const previousPath = existsSync(nextIndexPath) ? nextIndexPath : legacyManifestPath;
  const previousFiles = [];
  if (existsSync(previousPath)) {
    const previous = JSON.parse(readFileSync(previousPath, "utf8"));
    for (const descriptor of Object.values(previous.pages ?? {})) {
      if (typeof descriptor?.file === "string" && /^page-[0-9a-f]{2,4}\.json(?:\.gz)?$/.test(descriptor.file)) {
        previousFiles.push(descriptor.file);
      }
    }
  }
  const nextFiles = new Set(generated.pageFiles.map((page) => page.file));
  for (const page of generated.pageFiles) writeAtomically(join(outputDir, page.file), page.payload);
  writeAtomically(nextIndexPath, Buffer.from(`${JSON.stringify(generated.manifest, null, 2)}\n`, "utf8"));
  rmSync(legacyManifestPath, { force: true });
  writeAtomically(noticeOutput, Buffer.from(generated.noticeHtml, "utf8"));
  for (const filename of previousFiles) {
    if (nextFiles.has(filename)) continue;
    const oldPath = resolve(outputDir, filename);
    if (relative(resolve(outputDir), oldPath).startsWith(`..${sep}`) || isAbsolute(relative(resolve(outputDir), oldPath))) continue;
    rmSync(oldPath, { force: true });
  }
}

function writeAtomically(path, payload) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp-${process.pid}`;
  writeFileSync(temporaryPath, payload);
  renameSync(temporaryPath, path);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePageId(left, right) {
  return Number.parseInt(left, 16) - Number.parseInt(right, 16);
}

function pathsOverlap(left, right) {
  const a = resolve(left);
  const b = resolve(right);
  return isSameOrChild(a, b) || isSameOrChild(b, a);
}

function isSameOrChild(parent, child) {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
}
