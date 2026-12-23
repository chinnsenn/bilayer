// [INPUT]: glossary_store_shared 的事务工具、作用域预算与经复核的字幕推断提案。
// [OUTPUT]: 提供推断配额预留、候选落库、待审筛选、采纳/拒绝与原子撤销。
// [POS]: 术语表推断存储子模块；与主表通过 glossary_store_shared 单向衔接。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { openBackgroundDb } from "./background_db";
import type { GlossaryInferenceCandidate } from "../glossary";
import { GLOSSARY_INFERENCE_LIMITS, inferenceScopeKey, type InferenceProposal, type InferenceScope } from "./glossary_inference_evidence";
import {
  INFERENCE_STORE,
  done,
  ensurePair,
  entityKey,
  inPair,
  pairKey,
  readBinding,
  result,
  type AutomaticLanguage,
  type GlossaryWork,
  type ModelName,
  type Override,
  type Pair,
} from "./glossary_store_shared";

export type InferenceCandidate = GlossaryInferenceCandidate & { decision?: "accepted" | "rejected"; decisionToken?: string; witnesses?: string[] };
export type InferenceRow = Pair & { workId: string; scopeKey: string; expiresAt: number; digests: string[]; batches: number; candidates: InferenceCandidate[] };
export type InferenceBudget = Pair & { workId: string; scopeKey: "budget"; expiresAt: number; batches: number; nextAt: number };
export type InferenceUndo = {
  workId: string; scopeKey: `undo:${string}`; expiresAt: number; generation?: string;
  sourceLanguage: string; targetLanguage: string; override?: { entityId: string; previous?: Override; createdTerm: boolean };
};
export type InferenceRecord = InferenceRow | InferenceBudget | InferenceUndo;

const INFERENCE_UNDO_MS = 15 * 60 * 1000;
const MAX_INFERENCE_UNDO_PER_WORK = 16;

function inferenceCandidateKey(candidate: Pick<GlossaryInferenceCandidate, "sourceLanguage" | "targetLanguage" | "entityId" | "kind" | "source">): string {
  return JSON.stringify([candidate.sourceLanguage, candidate.targetLanguage, candidate.entityId, candidate.kind,
    candidate.source.normalize("NFKC").toLowerCase()]);
}

/** 一次事务先校验绑定与代次，再扣除预算和预留正文摘要；失败的模型请求不会被重复发送。 */
export async function reserveInferenceBatch(workId: string, generation: string | undefined, scope: InferenceScope,
  digests: string[], now: number, isCurrent: () => boolean, minimum = 1): Promise<string[]> {
  await ensurePair(workId, scope.sourceLanguage, scope.targetLanguage);
  const { sourceLanguage, targetLanguage } = scope;
  const db = await openBackgroundDb(), tx = db.transaction([INFERENCE_STORE, "glossaryWorks", "glossaryBindings"], "readwrite"), completion = done(tx);
  const storage = tx.objectStore(INFERENCE_STORE), scopeKey = inferenceScopeKey(scope), limits = GLOSSARY_INFERENCE_LIMITS;
  const expired = storage.index("expiresAt").openCursor(IDBKeyRange.upperBound(now));
  expired.onsuccess = () => { const cursor = expired.result; if (cursor) { cursor.delete(); cursor.continue(); } };
  let fresh: string[] = [];
  readBinding(tx, scope.mediaId, undefined, chosen => {
    if (chosen?.workId !== workId) return;
    const metadata = tx.objectStore("glossaryWorks").get(workId), scopeRow = storage.get([...pairKey(workId, sourceLanguage, targetLanguage), scopeKey]);
    const budgetRow = storage.get([...pairKey(workId, sourceLanguage, targetLanguage), "budget"]), total = storage.count(), workTotal = storage.index("workId").count(workId);
    let pending = 5;
    const reserve = () => {
      if (--pending || !isCurrent() || !metadata.result || metadata.result.generation !== generation) return;
      const budget = budgetRow.result as InferenceBudget | undefined;
      const existing = scopeRow.result as InferenceRow | undefined;
      const row = existing && existing.expiresAt > now ? existing : undefined;
      const active = budget && budget.expiresAt > now ? budget : undefined;
      if (active && (active.batches >= limits.workDaily || active.nextAt > now) ||
        row && row.batches >= limits.scopeBatches || !row && (total.result >= limits.scopesGlobal || workTotal.result >= limits.workScopes)) return;
      const sampled = new Set(row?.digests);
      const candidates = [...new Set(digests)].filter(digest => !sampled.has(digest)).slice(0, limits.cues);
      if (candidates.length < minimum) return;
      fresh = candidates;
      storage.put({ workId, sourceLanguage, targetLanguage, scopeKey, expiresAt: now + limits.retentionMs, digests: [...sampled, ...fresh].slice(-limits.digests),
        batches: (row?.batches ?? 0) + 1, candidates: row?.candidates ?? [] } satisfies InferenceRow);
      storage.put({ workId, sourceLanguage, targetLanguage, scopeKey: "budget", expiresAt: active?.expiresAt ?? now + 86400000,
        batches: (active?.batches ?? 0) + 1, nextAt: now + limits.cooldownMs } satisfies InferenceBudget);
    };
    for (const request of [metadata, scopeRow, budgetRow, total, workTotal]) request.onsuccess = reserve;
  });
  await completion;
  return fresh;
}

export async function saveInferenceBatch(workId: string, generation: string | undefined, scope: InferenceScope,
  proposals: InferenceProposal[], now: number,
  isCurrent: () => boolean, signal?: AbortSignal): Promise<void> {
  if (!proposals.length || !isCurrent()) return;
  await ensurePair(workId, scope.sourceLanguage, scope.targetLanguage);
  const { sourceLanguage, targetLanguage } = scope;
  const db = await openBackgroundDb(), tx = db.transaction([INFERENCE_STORE, "glossaryWorks", "glossaryBindings", "glossaryAutomatic", "glossaryPairOverrides"], "readwrite"), completion = done(tx);
  const storage = tx.objectStore(INFERENCE_STORE);
  const cancel = () => { try { tx.abort(); } catch { /* 事务可能已经提交。 */ } };
  if (signal?.aborted) { cancel(); return; }
  signal?.addEventListener("abort", cancel, { once: true });
  readBinding(tx, scope.mediaId, undefined, chosen => {
    if (chosen?.workId !== workId) return;
    const metadata = tx.objectStore("glossaryWorks").get(workId), scopeKey = inferenceScopeKey(scope);
    const records = storage.index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage));
    const automatic = tx.objectStore("glossaryAutomatic").index("workId").getAll(workId), overrides = tx.objectStore("glossaryPairOverrides").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage));
    let pending = 4;
    const save = () => {
      if (--pending || !isCurrent() || !metadata.result || metadata.result.generation !== generation) return;
      const rows = (records.result as InferenceRecord[]).filter((record): record is InferenceRow => "candidates" in record && record.expiresAt > now);
      const row = rows.find(record => record.scopeKey === scopeKey);
      if (!row) return;
      const decided = new Set<string>();
      for (const record of rows) for (const candidate of record.candidates) if (candidate.decision) decided.add(inferenceCandidateKey(candidate));
      const changed = new Map((overrides.result as Override[]).map(entry => [entry.entityId, entry]));
      const roles = new Map<string, boolean>();
      for (const automaticRow of automatic.result as AutomaticLanguage[]) for (const entry of automaticRow.entries) {
        if (entry.kind !== "character") continue;
        const direct = automaticRow.language === scope.sourceLanguage && !!(entry.name?.label || entry.name?.aliases?.length);
        roles.set(entry.entityId, direct || roles.get(entry.entityId) === true);
      }
      for (const proposal of proposals) {
        const id = proposal.entityId;
        const override = id ? changed.get(id) : undefined;
        if (id && (!roles.has(id) || roles.get(id) || override?.deleted || override?.names[scope.sourceLanguage])) continue;
        const draft: InferenceCandidate = { ...proposal, candidateId: "", sourceLanguage,
          targetLanguage, generation };
        const key = inferenceCandidateKey(draft);
        if (decided.has(key)) continue;
        const previous = row.candidates.find(candidate => inferenceCandidateKey(candidate) === key);
        if (previous) {
          if (proposal.witnesses?.length) {
            previous.witnesses = [...new Set([...(previous.witnesses ?? []), ...proposal.witnesses])].slice(0, GLOSSARY_INFERENCE_LIMITS.cues);
          }
          previous.occurrences = Math.max(previous.occurrences, proposal.occurrences, previous.witnesses?.length ?? 0);
          if (proposal.confidence === "verified") { previous.confidence = "verified"; previous.evidence = "speaker"; }
        } else if (row.candidates.length < GLOSSARY_INFERENCE_LIMITS.candidates) {
          row.candidates.push({ ...draft, candidateId: crypto.randomUUID() });
        }
      }
      storage.put(row);
    };
    for (const request of [metadata, records, automatic, overrides]) request.onsuccess = save;
  });
  try { await completion; } finally { signal?.removeEventListener("abort", cancel); }
}

export function pendingInference(inference: InferenceRecord[], automatic: AutomaticLanguage[], overrides: Override[],
  models: ModelName[], now: number, generation: string | undefined, language?: string, targetLanguage?: string): Map<string, InferenceCandidate> {
  const pending = new Map<string, InferenceCandidate>();
  if (!inference.length) return pending;
  const roles = new Set<string>(), named = new Set<string>(), deleted = new Set<string>();
  for (const row of automatic) for (const entry of row.entries) if (entry.kind === "character") {
    roles.add(entry.entityId);
    if (entry.name?.label || entry.name?.aliases?.length) named.add(JSON.stringify([entry.entityId, row.language]));
  }
  for (const row of overrides) {
    if (row.deleted) deleted.add(JSON.stringify([row.sourceLanguage, row.targetLanguage, row.entityId]));
    for (const [tag, name] of Object.entries(row.names)) if (name.label || name.aliases?.length)
      named.add(JSON.stringify([row.sourceLanguage, row.targetLanguage, row.entityId, tag]));
  }
  for (const model of models) if (model.label)
    named.add(JSON.stringify([model.sourceLanguage, model.targetLanguage, model.entityId, model.language]));
  for (const row of inference) if ("candidates" in row && row.expiresAt > now) for (const candidate of row.candidates) {
    const { entityId, sourceLanguage } = candidate;
    if (candidate.generation !== generation || candidate.decision || language && language !== sourceLanguage || targetLanguage && targetLanguage !== candidate.targetLanguage ||
      !inPair(candidate, row.sourceLanguage, row.targetLanguage) || (entityId
      ? !roles.has(entityId) || deleted.has(JSON.stringify([sourceLanguage, candidate.targetLanguage, entityId])) ||
        named.has(JSON.stringify([entityId, sourceLanguage])) ||
        named.has(JSON.stringify([sourceLanguage, candidate.targetLanguage, entityId, sourceLanguage]))
      : candidate.occurrences < 2)) continue;
    const key = inferenceCandidateKey(candidate);
    const previous = pending.get(key);
    if (!previous || previous.confidence !== "verified" && candidate.confidence === "verified" ||
      previous.confidence === candidate.confidence && previous.occurrences < candidate.occurrences) pending.set(key, candidate);
  }
  return pending;
}

export async function listInferenceCandidates(workId: string, sourceLanguage: string, targetLanguage: string, now: number): Promise<GlossaryInferenceCandidate[]> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb();
  const tx = db.transaction([INFERENCE_STORE, "glossaryWorks", "glossaryAutomatic", "glossaryPairOverrides", "glossaryPairModels"], "readonly"), completion = done(tx);
  const [inference, automatic, overrides, models, metadata] = await Promise.all([
    result<InferenceRecord[]>(tx.objectStore(INFERENCE_STORE).index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<AutomaticLanguage[]>(tx.objectStore("glossaryAutomatic").index("workId").getAll(workId)),
    result<Override[]>(tx.objectStore("glossaryPairOverrides").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<ModelName[]>(tx.objectStore("glossaryPairModels").index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage))),
    result<GlossaryWork | undefined>(tx.objectStore("glossaryWorks").get(workId)),
  ]);
  await completion;
  if (!metadata) return [];
  return [...pendingInference(inference, automatic, overrides, models, now, metadata.generation, sourceLanguage, targetLanguage).values()]
    .sort((a, b) => Number(b.confidence === "verified") - Number(a.confidence === "verified") || b.occurrences - a.occurrences)
    .slice(0, GLOSSARY_INFERENCE_LIMITS.candidates)
    .map(({ decision: _decision, decisionToken: _token, witnesses: _witnesses, ...candidate }) => candidate);
}

export async function decideInferenceCandidate(workId: string, candidateId: string, sourceLanguage: string, targetLanguage: string,
  accept: boolean, target: string | undefined, now: number): Promise<string | undefined> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb(), tx = db.transaction([INFERENCE_STORE, "glossaryWorks", "glossaryPairOverrides", "glossaryAutomatic"], "readwrite"), completion = done(tx);
  const storage = tx.objectStore(INFERENCE_STORE), metadata = tx.objectStore("glossaryWorks").get(workId);
  const rows = storage.index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage)), automatic = tx.objectStore("glossaryAutomatic").index("workId").getAll(workId);
  let decisionToken: string | undefined, pending = 3;
  const decide = () => {
    if (--pending) return;
    const work = metadata.result as GlossaryWork | undefined;
    if (!work) return;
    const records = rows.result as InferenceRecord[];
    const active = records.filter((row): row is InferenceRow => "candidates" in row && row.expiresAt > now);
    const candidate = active.flatMap(row => row.candidates).find(item => item.candidateId === candidateId && item.sourceLanguage === sourceLanguage &&
      item.targetLanguage === targetLanguage && item.generation === work.generation && !item.decision && (item.entityId || item.occurrences >= 2));
    if (!candidate) return;
    const token = crypto.randomUUID();
    const decideMatching = (override?: InferenceUndo["override"]) => {
      const key = inferenceCandidateKey(candidate);
      for (const row of active) {
        let modified = false;
        for (const item of row.candidates) if (!item.decision && inferenceCandidateKey(item) === key) {
          item.decision = accept ? "accepted" : "rejected";
          item.decisionToken = token;
          modified = true;
        }
        if (modified) storage.put(row);
      }
      const receipts = records.filter((record): record is InferenceUndo => "override" in record || record.scopeKey.startsWith("undo:"))
        .sort((a, b) => a.expiresAt - b.expiresAt);
      for (const [index, receipt] of receipts.entries()) if (receipt.expiresAt <= now || index <= receipts.length - MAX_INFERENCE_UNDO_PER_WORK)
        storage.delete([...pairKey(workId, sourceLanguage, targetLanguage), receipt.scopeKey]);
      storage.put({ workId, scopeKey: `undo:${token}`, generation: work.generation, expiresAt: now + INFERENCE_UNDO_MS,
        sourceLanguage, targetLanguage, ...(override ? { override } : {}) } satisfies InferenceUndo);
      decisionToken = token;
    };
    if (!accept) { decideMatching(); return; }
    if (candidate.entityId) {
      const roles = (automatic.result as AutomaticLanguage[]).flatMap(row => row.entries
        .filter(entry => entry.kind === "character" && entry.entityId === candidate.entityId).map(entry => ({ entry, language: row.language })));
      if (!roles.length || roles.some(({ entry, language }) => language === sourceLanguage && (entry.name?.label || entry.name?.aliases?.length))) return;
    }
    const entityId = candidate.entityId ?? `user:${candidateId}`;
    const overrides = tx.objectStore("glossaryPairOverrides"), existing = overrides.get(entityKey(workId, sourceLanguage, targetLanguage, entityId));
    existing.onsuccess = () => {
      const previous = existing.result as Override | undefined;
      if (previous?.deleted || !candidate.entityId && previous) return;
      const source = previous?.names[sourceLanguage];
      if (source?.label || source?.aliases?.length) return;
      const names: Override["names"] = { ...previous?.names, [sourceLanguage]: { ...source, label: candidate.source, source: "user" } };
      if (target && targetLanguage !== sourceLanguage) names[targetLanguage] = { ...names[targetLanguage], label: target, source: "user" };
      overrides.put({ workId, entityId, sourceLanguage, targetLanguage, kind: candidate.kind, custom: !candidate.entityId, ...previous, names, inferenceRevision: token } satisfies Override);
      decideMatching({ entityId, previous, createdTerm: !candidate.entityId });
    };
  };
  metadata.onsuccess = decide; rows.onsuccess = decide; automatic.onsuccess = decide;
  await completion;
  return decisionToken;
}

/** 一笔事务同时撤销候选决定与本次新增的用户写入。期间的词条修改使撤销失效。 */
export async function undoInferenceDecision(workId: string, token: string, sourceLanguage: string, targetLanguage: string, now: number): Promise<boolean> {
  await ensurePair(workId, sourceLanguage, targetLanguage);
  const db = await openBackgroundDb();
  const stores = [INFERENCE_STORE, "glossaryWorks", "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen"];
  const tx = db.transaction(stores, "readwrite"), completion = done(tx);
  const storage = tx.objectStore(INFERENCE_STORE), metadata = tx.objectStore("glossaryWorks").get(workId);
  const key = [...pairKey(workId, sourceLanguage, targetLanguage), `undo:${token}`];
  const receiptRequest = storage.get(key), records = storage.index("pair").getAll(pairKey(workId, sourceLanguage, targetLanguage));
  let pending = 3, changed = false;
  const undo = () => {
    if (--pending) return;
    const work = metadata.result as GlossaryWork | undefined, receipt = receiptRequest.result as InferenceUndo | undefined;
    if (!work || !receipt || receipt.expiresAt <= now || receipt.generation !== work.generation ||
      receipt.sourceLanguage !== sourceLanguage || receipt.targetLanguage !== targetLanguage) return;
    const affected = (records.result as InferenceRecord[]).filter((row): row is InferenceRow => "candidates" in row && row.expiresAt > now &&
      row.candidates.some(candidate => candidate.decisionToken === token));
    if (!affected.length) return;
    const reopen = () => {
      for (const row of affected) {
        for (const candidate of row.candidates) if (candidate.decisionToken === token) {
          delete candidate.decision;
          delete candidate.decisionToken;
        }
        storage.put(row);
      }
      storage.delete(key);
      changed = true;
    };
    const patch = receipt.override;
    if (!patch) { reopen(); return; }
    const overrides = tx.objectStore("glossaryPairOverrides"), existing = overrides.get(entityKey(workId, sourceLanguage, targetLanguage, patch.entityId));
    existing.onsuccess = () => {
      const current = existing.result as Override | undefined;
      if (!current || current.inferenceRevision !== token || current.deleted) return;
      if (patch.previous) overrides.put(patch.previous);
      else overrides.delete(entityKey(workId, sourceLanguage, targetLanguage, patch.entityId));
      if (patch.createdTerm) {
        const models = tx.objectStore("glossaryPairModels");
        const request = models.index("pair").openCursor(pairKey(workId, sourceLanguage, targetLanguage));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if ((cursor.value as ModelName).entityId === patch.entityId) cursor.delete();
          cursor.continue();
        };
        tx.objectStore("glossaryPairSeen").delete(entityKey(workId, sourceLanguage, targetLanguage, patch.entityId));
      }
      reopen();
    };
  };
  metadata.onsuccess = undo; receiptRequest.onsuccess = undo; records.onsuccess = undo;
  await completion;
  return changed;
}
