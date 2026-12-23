import { isRecord } from "./types";

export interface CandidateCueInput {
  id: unknown;
  bodyVersion: unknown;
  text: unknown;
}
interface PreparedCue {
  id: string;
  bodyVersion: string;
  text: string;
}
type PreparedCues =
  | { ok: true; cues: PreparedCue[]; totalCodeUnits: number }
  | { ok: false; reason: string };
interface PageDescriptor {
  file: string;
  bytes: number;
  rawBytes: number;
  records: number;
  sha256: string;
}
interface Manifest {
  schemaVersion: number;
  encoding: "gzip";
  shardCodePointBits: number;
  posTable: readonly string[];
  semanticsVersion: string;
  dictionaryVersion: string;
  sourcePackage: string;
  sourcePackageVersion: string;
  sourceArchiveSha256: string;
  sourceCsvSha256: string;
  dictionaryFingerprint: string;
  datasetSha256: string;
  pages: Record<string, PageDescriptor>;
}
type DictionaryEntry = [string, string, string];
interface DictionaryRecord {
  entry: DictionaryEntry;
  id: string;
}
interface InitialBucket {
  oneCodePoint: readonly DictionaryRecord[];
  bySecondCodePoint: Map<string, DictionaryRecord[]>;
}
interface DictionaryPage {
  id: string;
  byInitial: Map<string, InitialBucket>;
  byteLength: number;
}
export interface CandidateReading {
  id: string;
  reading: string;
  partOfSpeech: string[];
}
export interface CandidateSpan {
  occurrenceId: string;
  start: number;
  end: number;
  surface: string;
  candidates: CandidateReading[];
}
export interface CandidateRow {
  id: string;
  bodyVersion: string;
  body: string;
  bodyCodeUnits: number;
  status: string;
  reason: string | null;
  spans: CandidateSpan[];
}
export interface DictionaryIdentity {
  version: string;
  semanticsVersion: string;
  fingerprint: string;
}
export interface CandidateBatch {
  ok: boolean;
  status: string;
  reason: string | null;
  dictionary: DictionaryIdentity | null;
  rows: CandidateRow[];
}
type ScanResult = { ok: true; row: CandidateRow } | { ok: false; reason: string };
interface RuntimeUrlSource {
  runtime?: { getURL?: (path: string) => string };
}
export interface CreateOptions {
  runtime?: RuntimeUrlSource;
  fetchImpl?: typeof fetch;
  cryptoImpl?: Pick<Crypto, "subtle">;
  maxResidentPages?: number;
  maxResidentDictionaryBytes?: number;
}
interface BatchJob {
  prepared: Extract<PreparedCues, { ok: true }>;
  resolve: (batch: CandidateBatch) => void;
}

const SCHEMA_VERSION = 2;
const SEMANTICS_VERSION = "bilayer-ipadic-hiragana-v2";
const MANIFEST_PATH = "src/background/japanese_lexicon/manifest.json";
const HAN_PATTERN = /\p{Script=Han}/u;
const HIRAGANA_READING = /^[\u3041-\u3096\u309d\u309eー]+$/;
const LIMITS = Object.freeze({
  activeBatches: 1,
  queuedBatches: 8,
  pageLoadsPerBatch: 4,
  batchCues: 20,
  cueCodeUnits: 2000,
  batchCodeUnits: 12000,
  pagesPerBatch: 128,
  dictionaryBytesPerBatch: 8 * 1024 * 1024,
  compressedPageBytes: 192 * 1024,
  pageBytes: 512 * 1024,
  residentPages: 128,
  residentDictionaryBytes: 6 * 1024 * 1024,
  spansPerCue: 256,
  spansPerBatch: 512,
  readingsPerSpan: 16,
  candidatePayloadBytes: 32000,
  candidateSnapshotBytes: 512 * 1024,
  scansPerCue: 200000
});

function create(options: CreateOptions = {}) {
  const runtime: RuntimeUrlSource | undefined = options.runtime ?? (globalThis as { browser?: RuntimeUrlSource; chrome?: RuntimeUrlSource }).browser ?? (globalThis as { chrome?: RuntimeUrlSource }).chrome;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const cryptoImpl = options.cryptoImpl ?? globalThis.crypto;
  const residentLimit = typeof options.maxResidentPages === "number" && Number.isSafeInteger(options.maxResidentPages) && options.maxResidentPages > 0
    ? options.maxResidentPages
    : LIMITS.residentPages;
  const residentByteLimit = typeof options.maxResidentDictionaryBytes === "number" && Number.isSafeInteger(options.maxResidentDictionaryBytes) && options.maxResidentDictionaryBytes > 0
    ? options.maxResidentDictionaryBytes
    : LIMITS.residentDictionaryBytes;
  let manifestValue: Manifest | null = null;
  let manifestPromise: Promise<Manifest> | null = null;
  let residentPageBytes = 0;
  let batchActive = false;
  const pendingBatches: BatchJob[] = [];
  const pageCache = new Map<string, DictionaryPage>();
  const pageFlights = new Map<string, Promise<DictionaryPage>>();

  function getCandidateBatch(cues: unknown): Promise<CandidateBatch> {
    const prepared = validateCues(cues);
    if (!prepared.ok) return Promise.resolve(abstainBatch(cues, prepared.reason));
    if (prepared.totalCodeUnits > LIMITS.batchCodeUnits) return Promise.resolve(abstainPreparedBatch(prepared.cues, "batch_text_limit"));
    return new Promise<CandidateBatch>((resolve) => {
      const job: BatchJob = { prepared, resolve };
      if (!batchActive) startBatch(job);
      else if (pendingBatches.length >= LIMITS.queuedBatches) resolve(abstainPreparedBatch(prepared.cues, "candidate_queue_limit"));
      else pendingBatches.push(job);
    });
  }

  function startBatch(job: BatchJob): void {
    batchActive = true;
    executeCandidateBatch(job.prepared).then(job.resolve, () => {
      job.resolve(abstainPreparedBatch(job.prepared.cues, "candidate_unavailable", manifestValue));
    }).finally(() => {
      const next = pendingBatches.shift();
      if (next) startBatch(next);
      else batchActive = false;
    });
  }

  async function executeCandidateBatch(prepared: BatchJob["prepared"]): Promise<CandidateBatch> {
    const cues = prepared.cues;

    let manifest: Manifest;
    try {
      manifest = await loadManifest();
    } catch {
      return abstainPreparedBatch(cues, "dictionary_unavailable");
    }

    const pageIds = new Set<string>();
    for (const cue of prepared.cues) {
      if (cue.text.length > LIMITS.cueCodeUnits) continue;
      for (let offset = 0; offset < cue.text.length;) {
        const codePoint = cue.text.codePointAt(offset) as number;
        const pageId = (codePoint >>> manifest.shardCodePointBits).toString(16).padStart(2, "0");
        if (manifest.pages[pageId]) pageIds.add(pageId);
        offset += codePoint > 0xffff ? 2 : 1;
      }
    }
    const orderedPageIds = [...pageIds].sort(comparePageId);
    if (orderedPageIds.length > LIMITS.pagesPerBatch) return abstainPreparedBatch(cues, "batch_page_limit", manifest);
    const dictionaryBytes = orderedPageIds.reduce((total, pageId) => total + manifest.pages[pageId].rawBytes, 0);
    if (dictionaryBytes > LIMITS.dictionaryBytesPerBatch) return abstainPreparedBatch(cues, "batch_dictionary_size_limit", manifest);

    const selectionPages = new Map<string, DictionaryPage>();
    try {
      let nextPage = 0;
      let failure: unknown = null;
      const loadWorker = async () => {
        while (!failure) {
          const pageId = orderedPageIds[nextPage++];
          if (pageId === undefined) return;
          try {
            selectionPages.set(pageId, await loadPage(pageId, manifest.pages[pageId], manifest));
          } catch (error) {
            failure = error;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(LIMITS.pageLoadsPerBatch, orderedPageIds.length) }, loadWorker));
      if (failure) throw failure;
    } catch {
      return abstainPreparedBatch(cues, "dictionary_unavailable", manifest);
    }

    const rows: CandidateRow[] = [];
    let batchSpanCount = 0;
    for (const cue of prepared.cues) {
      if (cue.text.length > LIMITS.cueCodeUnits) {
        rows.push(abstainCue(cue, "cue_text_limit"));
        continue;
      }
      const scanned = scanCue(cue, selectionPages, manifest.shardCodePointBits);
      // 单 cue 的扫描量 / span / 读音上限只弃答该 cue，不能把同批已可用的候选一起作废。
      if (!scanned.ok) {
        rows.push(abstainCue(cue, scanned.reason));
        continue;
      }
      if (scanned.row.spans.length === 0) {
        rows.push(abstainCue(cue, "no_candidates"));
        continue;
      }
      // 批次 span 预算同样只弃答越界的 cue；已收集的候选与后续更小的 cue 仍可用。
      if (batchSpanCount + scanned.row.spans.length > LIMITS.spansPerBatch) {
        rows.push(abstainCue(cue, "batch_span_limit"));
        continue;
      }
      batchSpanCount += scanned.row.spans.length;
      rows.push(scanned.row);
    }

    const result: CandidateBatch = {
      ok: true,
      status: "ready",
      reason: null,
      dictionary: dictionaryIdentity(manifest),
      rows
    };
    if (utf8Length(JSON.stringify(result)) > LIMITS.candidateSnapshotBytes) {
      return abstainPreparedBatch(cues, "candidate_snapshot_limit", manifest);
    }
    return deepFreeze(result);
  }

  async function loadManifest(): Promise<Manifest> {
    if (manifestValue) return manifestValue;
    if (!manifestPromise) {
      const promise = fetchAsset(MANIFEST_PATH, 512 * 1024).then(validateManifest);
      const wrapped = promise.catch((error) => {
        if (manifestPromise === wrapped) manifestPromise = null;
        throw error;
      });
      manifestPromise = wrapped;
    }
    return manifestPromise;
  }

  async function fetchAsset(relativePath: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
    const getURL = runtime?.runtime?.getURL;
    if (typeof fetchImpl !== "function" || !getURL || !cryptoImpl?.subtle) {
      throw new Error("dictionary_unavailable");
    }
    const response = await fetchImpl(getURL.call(runtime?.runtime, relativePath), {
      method: "GET",
      credentials: "omit",
      redirect: "error"
    });
    if (!response?.ok || typeof response.arrayBuffer !== "function") throw new Error("dictionary_unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error("dictionary_size_limit");
    return bytes;
  }

  async function loadPage(pageId: string, descriptor: PageDescriptor, manifest: Manifest): Promise<DictionaryPage> {
    const cached = pageCache.get(pageId);
    if (cached) {
      pageCache.delete(pageId);
      pageCache.set(pageId, cached);
      return cached;
    }
    const flight = pageFlights.get(pageId);
    if (flight) return flight;
    const promise = (async () => {
      if (descriptor.bytes > LIMITS.compressedPageBytes || descriptor.rawBytes > LIMITS.pageBytes) {
        throw new Error("dictionary_size_limit");
      }
      const bytes = await fetchAsset(`src/background/japanese_lexicon/${descriptor.file}`, LIMITS.compressedPageBytes);
      if (bytes.byteLength !== descriptor.bytes || await sha256(bytes) !== descriptor.sha256) {
        throw new Error("dictionary_hash_mismatch");
      }
      const decompressed = await decompressGzipBounded(bytes, LIMITS.pageBytes);
      if (decompressed.byteLength !== descriptor.rawBytes) {
        throw new Error("dictionary_size_mismatch");
      }
      const source = new TextDecoder("utf-8", { fatal: true }).decode(decompressed);
      const parsed = validatePage(JSON.parse(source), pageId, decompressed.byteLength, manifest.shardCodePointBits, manifest.posTable);
      pageCache.set(pageId, parsed);
      residentPageBytes += parsed.byteLength;
      trimPageCache();
      return parsed;
    })();
    pageFlights.set(pageId, promise);
    try {
      return await promise;
    } finally {
      if (pageFlights.get(pageId) === promise) pageFlights.delete(pageId);
    }
  }

  function trimPageCache() {
    while (pageCache.size > residentLimit || residentPageBytes > residentByteLimit) {
      const oldest = pageCache.keys().next().value;
      if (oldest === undefined) break;
      residentPageBytes -= pageCache.get(oldest)?.byteLength ?? 0;
      pageCache.delete(oldest);
    }
  }

  async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = new Uint8Array(await (cryptoImpl as Pick<Crypto, "subtle">).subtle.digest("SHA-256", bytes));
    let hex = "";
    for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
    return hex;
  }

  return Object.freeze({
    getCandidateBatch,
    getStats: () => Object.freeze({
      manifestLoaded: Boolean(manifestValue),
      residentPages: pageCache.size,
      residentDictionaryBytes: residentPageBytes,
      inFlightPages: pageFlights.size,
      residentPageLimit: residentLimit,
      queuedBatches: pendingBatches.length,
      batchActive
    })
  });

  async function validateManifest(bytes: Uint8Array<ArrayBuffer>): Promise<Manifest> {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(text);
    const manifest = readManifest(parsed);
    if (!manifest) throw new Error("dictionary_manifest_invalid");
    const pageIds = Object.keys(manifest.pages);
    const parts = [];
    for (const pageId of pageIds.sort(comparePageId)) {
      const descriptor = manifest.pages[pageId];
      parts.push(new TextEncoder().encode(descriptor.file), new Uint8Array([0]), hexBytes(descriptor.sha256));
    }
    if (await sha256(concatBytes(parts)) !== manifest.datasetSha256) throw new Error("dictionary_manifest_hash_mismatch");
    const fingerprintSource = [
      `schema=${SCHEMA_VERSION}`,
      `dictionary=${manifest.dictionaryVersion}`,
      `semantics=${manifest.semanticsVersion}`,
      `source=${manifest.sourceCsvSha256}`,
      `shard=${manifest.shardCodePointBits}`,
      `pos=${manifest.posTable.join(",")}`,
      `dataset=${manifest.datasetSha256}`
    ].join("\n");
    if (await sha256(new TextEncoder().encode(fingerprintSource)) !== manifest.dictionaryFingerprint) {
      throw new Error("dictionary_manifest_fingerprint_mismatch");
    }
    manifestValue = deepFreeze(manifest);
    return manifestValue;
  }
}

async function decompressGzipBounded(
  compressed: Uint8Array<ArrayBuffer>,
  maxBytes: number
): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream !== "function") {
    throw new Error("dictionary_unavailable");
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let writeError: unknown = null;
  const writePromise = writer.write(compressed)
    .then(() => writer.close())
    .catch((error) => { writeError = error; });
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => { /* 取消超限流，错误由 dictionary_size_limit 抛出。 */ });
        await writer.abort().catch(() => { /* 终止超限写入，避免背压挂起。 */ });
        throw new Error("dictionary_size_limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    await writer.abort().catch(() => { /* 读取异常后终止写入，失败原因由外层保留。 */ });
    throw error;
  } finally {
    await writePromise;
  }
  if (writeError) throw writeError;
  return concatBytes(chunks);
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** 结构、字段类型、posTable 与分页描述符校验合一；任何一处不符都视为清单无效 */
function readManifest(value: unknown): Manifest | null {
  if (!isRecord(value) || value.schemaVersion !== SCHEMA_VERSION || value.encoding !== "gzip"
    || value.semanticsVersion !== SEMANTICS_VERSION
    || typeof value.shardCodePointBits !== "number" || !Number.isSafeInteger(value.shardCodePointBits)
    || value.shardCodePointBits < 1 || value.shardCodePointBits > 16
    || !Array.isArray(value.posTable) || value.posTable.length === 0 || value.posTable.length > 64
    || typeof value.dictionaryVersion !== "string" || typeof value.sourcePackage !== "string"
    || typeof value.sourcePackageVersion !== "string"
    || !isSha256Hex(value.sourceArchiveSha256) || !isSha256Hex(value.sourceCsvSha256)
    || !isSha256Hex(value.dictionaryFingerprint) || !isSha256Hex(value.datasetSha256)
    || !isRecord(value.pages) || Array.isArray(value.pages)) return null;
  const posTable: string[] = [];
  const seenPos = new Set<string>();
  for (const pos of value.posTable) {
    if (typeof pos !== "string" || pos.length === 0 || seenPos.has(pos)) return null;
    seenPos.add(pos);
    posTable.push(pos);
  }
  const pageIds = Object.keys(value.pages);
  if (pageIds.length > 0x2200) return null;
  const pages: Record<string, PageDescriptor> = {};
  for (const pageId of pageIds) {
    const descriptor = value.pages[pageId];
    if (!/^[0-9a-f]{2,4}$/.test(pageId) || !isRecord(descriptor) || descriptor.file !== `page-${pageId}.json.gz`
      || typeof descriptor.bytes !== "number" || !Number.isSafeInteger(descriptor.bytes) || descriptor.bytes < 0 || descriptor.bytes > LIMITS.compressedPageBytes
      || typeof descriptor.rawBytes !== "number" || !Number.isSafeInteger(descriptor.rawBytes) || descriptor.rawBytes < 0 || descriptor.rawBytes > LIMITS.pageBytes
      || typeof descriptor.records !== "number" || !Number.isSafeInteger(descriptor.records) || descriptor.records < 0
      || !isSha256Hex(descriptor.sha256)) return null;
    pages[pageId] = {
      file: descriptor.file,
      bytes: descriptor.bytes,
      rawBytes: descriptor.rawBytes,
      records: descriptor.records,
      sha256: descriptor.sha256
    };
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    encoding: "gzip",
    shardCodePointBits: value.shardCodePointBits,
    posTable,
    semanticsVersion: SEMANTICS_VERSION,
    dictionaryVersion: value.dictionaryVersion,
    sourcePackage: value.sourcePackage,
    sourcePackageVersion: value.sourcePackageVersion,
    sourceArchiveSha256: value.sourceArchiveSha256,
    sourceCsvSha256: value.sourceCsvSha256,
    dictionaryFingerprint: value.dictionaryFingerprint,
    datasetSha256: value.datasetSha256,
    pages
  };
}

function validateCues(cues: unknown): PreparedCues {
  if (!Array.isArray(cues) || cues.length === 0 || cues.length > LIMITS.batchCues) return { ok: false, reason: "batch_cue_limit" };
  const ids = new Set<string>();
  const prepared: PreparedCue[] = [];
  let totalCodeUnits = 0;
  for (const cue of cues) {
    if (!isRecord(cue) || !isIdentity(cue.id) || !isIdentity(cue.bodyVersion) || typeof cue.text !== "string") {
      return { ok: false, reason: "invalid_cue_identity" };
    }
    const id = String(cue.id);
    if (ids.has(id)) return { ok: false, reason: "duplicate_cue_id" };
    ids.add(id);
    totalCodeUnits += cue.text.length;
    prepared.push({ id, bodyVersion: String(cue.bodyVersion), text: cue.text });
  }
  return { ok: true, cues: prepared, totalCodeUnits };
}

function validatePage(
  page: unknown,
  expectedId: string,
  byteLength: number,
  shardCodePointBits: number,
  posTable: readonly string[]
): DictionaryPage {
  if (!isRecord(page) || page.schemaVersion !== SCHEMA_VERSION || page.id !== expectedId
    || !isRecord(page.entries) || Array.isArray(page.entries)) {
    throw new Error("dictionary_page_invalid");
  }
  const byInitial = new Map<string, InitialBucket>();
  for (const [initial, entries] of Object.entries(page.entries)) {
    if (!/^[0-9a-f]{4,6}$/.test(initial) || (Number.parseInt(initial, 16) >>> shardCodePointBits) !== Number.parseInt(expectedId, 16)
      || !Array.isArray(entries)) throw new Error("dictionary_page_invalid");
    const oneCodePoint: DictionaryRecord[] = [];
    const bySecondCodePoint = new Map<string, DictionaryRecord[]>();
    for (let index = 0; index < entries.length; index += 1) {
      const raw: unknown = entries[index];
      if (!Array.isArray(raw) || raw.length !== 3
        || typeof raw[0] !== "string" || typeof raw[1] !== "string"
        || typeof raw[2] !== "number" || !Number.isSafeInteger(raw[2]) || raw[2] < 0 || raw[2] >= posTable.length) {
        throw new Error("dictionary_entry_invalid");
      }
      const entry: DictionaryEntry = [raw[0], raw[1], posTable[raw[2]]];
      if (!entry[0] || !entry[1] || (entry[0].codePointAt(0) as number).toString(16).padStart(4, "0") !== initial
        || !HAN_PATTERN.test(entry[0])) throw new Error("dictionary_entry_invalid");
      // 不符合注音输出字符集的候选不进入快照；原始索引仍用于 ID，保持跨加载稳定。
      if (!HIRAGANA_READING.test(entry[1])) continue;
      const record = Object.freeze({ entry, id: `ipadic:${expectedId}:${initial}:${index.toString(36)}` });
      const surface = entry[0];
      const firstWidth = codePointWidthAt(surface, 0);
      const second = surface.codePointAt(firstWidth);
      if (second === undefined) oneCodePoint.push(record);
      else {
        const secondKey = second.toString(16).padStart(4, "0");
        let bucket = bySecondCodePoint.get(secondKey);
        if (!bucket) bySecondCodePoint.set(secondKey, bucket = []);
        bucket.push(record);
      }
    }
    byInitial.set(initial, Object.freeze({
      oneCodePoint: Object.freeze(oneCodePoint),
      bySecondCodePoint
    }));
  }
  return Object.freeze({ id: expectedId, byInitial, byteLength });
}

function scanCue(cue: PreparedCue, pages: Map<string, DictionaryPage>, shardCodePointBits: number): ScanResult {
  const spans: CandidateSpan[] = [];
  let scannedEntries = 0;
  for (let start = 0; start < cue.text.length;) {
    const codePoint = cue.text.codePointAt(start) as number;
    const pageId = (codePoint >>> shardCodePointBits).toString(16).padStart(2, "0");
    const page = pages.get(pageId);
    if (page) {
      const firstKey = codePoint.toString(16).padStart(4, "0");
      const initial = page.byInitial.get(firstKey);
      if (initial) {
        const firstWidth = codePoint > 0xffff ? 2 : 1;
        const second = cue.text.codePointAt(start + firstWidth);
        const secondKey = second === undefined ? "" : second.toString(16).padStart(4, "0");
        const entries = initial.bySecondCodePoint.get(secondKey) ?? [];
        scannedEntries += entries.length + initial.oneCodePoint.length;
        if (scannedEntries > LIMITS.scansPerCue) return { ok: false, reason: "cue_scan_limit" };
        const matches = new Map<string, MatchGroup>();
        for (const record of initial.oneCodePoint) {
          if (cue.text.startsWith(record.entry[0], start)) addMatch(matches, record);
        }
        for (const record of entries) {
          if (cue.text.startsWith(record.entry[0], start)) addMatch(matches, record);
        }
        for (const match of matches.values()) {
          const end = start + match.surface.length;
          if (!isCodePointBoundary(cue.text, end)) return { ok: false, reason: "invalid_utf16_boundary" };
          const candidates = [...match.readings.values()]
            .sort((left, right) => compareText(left.reading, right.reading))
            .map((candidate) => ({
              id: candidate.id,
              reading: candidate.reading,
              partOfSpeech: [...candidate.partOfSpeech].sort(compareText)
            }));
          if (candidates.length > LIMITS.readingsPerSpan) return { ok: false, reason: "span_reading_limit" };
          spans.push({
            occurrenceId: occurrenceId(cue.id, cue.bodyVersion, start, end),
            start,
            end,
            surface: match.surface,
            candidates
          });
          if (spans.length > LIMITS.spansPerCue) return { ok: false, reason: "cue_span_limit" };
        }
      }
    }
    start += codePoint > 0xffff ? 2 : 1;
  }
  spans.sort((left, right) => left.start - right.start || left.end - right.end || compareText(left.surface, right.surface));
  return {
    ok: true,
    row: {
      id: cue.id,
      bodyVersion: cue.bodyVersion,
      body: cue.text,
      bodyCodeUnits: cue.text.length,
      status: spans.length ? "ready" : "abstain",
      reason: spans.length ? null : "no_candidates",
      spans
    }
  };
}

interface MatchGroup {
  surface: string;
  readings: Map<string, { id: string; reading: string; partOfSpeech: Set<string> }>;
}

function addMatch(matches: Map<string, MatchGroup>, record: DictionaryRecord): void {
  const [surface, reading, partOfSpeech] = record.entry;
  let match = matches.get(surface);
  if (!match) matches.set(surface, match = { surface, readings: new Map() });
  let candidate = match.readings.get(reading);
  if (!candidate) {
    candidate = { id: record.id, reading, partOfSpeech: new Set() };
    match.readings.set(reading, candidate);
  }
  candidate.partOfSpeech.add(partOfSpeech);
}

function abstainBatch(cues: unknown, reason: string, manifest: Manifest | null = null): CandidateBatch {
  const rows: CandidateRow[] = Array.isArray(cues) ? cues.map((cue: unknown, index): CandidateRow => {
    const source = isRecord(cue) ? cue : {};
    const text = typeof source.text === "string" ? source.text : "";
    return {
    id: isIdentity(source.id) ? String(source.id) : `invalid-${index}`,
    bodyVersion: isIdentity(source.bodyVersion) ? String(source.bodyVersion) : "",
    body: text,
    bodyCodeUnits: text.length,
    status: "abstain",
    reason,
    spans: []
    };
  }) : [];
  return deepFreeze({
    ok: false,
    status: "abstain",
    reason,
    dictionary: manifest ? dictionaryIdentity(manifest) : null,
    rows
  });
}

function abstainPreparedBatch(cues: unknown, reason: string, manifest: Manifest | null = null): CandidateBatch {
  return abstainBatch(cues, reason, manifest);
}

function abstainCue(cue: PreparedCue, reason: string): CandidateRow {
  return {
    id: cue.id,
    bodyVersion: cue.bodyVersion,
    body: cue.text,
    bodyCodeUnits: cue.text.length,
    status: "abstain",
    reason,
    spans: []
  };
}

function dictionaryIdentity(manifest: Manifest): DictionaryIdentity {
  return {
    version: manifest.dictionaryVersion,
    semanticsVersion: manifest.semanticsVersion,
    fingerprint: manifest.dictionaryFingerprint
  };
}

function occurrenceId(id: string, bodyVersion: string, start: number, end: number): string {
  return `occ:${encodeURIComponent(id)}:${encodeURIComponent(bodyVersion)}:${start}-${end}`;
}

function codePointWidthAt(text: string, offset: number): number {
  return (text.codePointAt(offset) as number) > 0xffff ? 2 : 1;
}

function isCodePointBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return !(previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}

function isIdentity(value: unknown): value is string | number {
  return (typeof value === "string" && value.length > 0 && value.length <= 160)
    || (typeof value === "number" && Number.isSafeInteger(value));
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePageId(left: string, right: string): number {
  return Number.parseInt(left, 16) - Number.parseInt(right, 16);
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

export { create, LIMITS as limits };
