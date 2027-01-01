// [INPUT]: 同一已核验作品的分源实体、名字和出演关系。
// [OUTPUT]: 保留已落库实体键的有证据跨源对齐。
// [POS]: 自动术语落库的实体识别边界；字幕候选不会参与。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { GlossaryEntry, GlossaryLinks, GlossarySource } from "../glossary";
import type { AutomaticLanguage } from "./glossary_store_shared";

type Entry = AutomaticLanguage["entries"][number];
type Credit = NonNullable<GlossaryEntry["actors"]>[number];
type Entity = Pick<Entry, "kind"> & {
  id: string; source: GlossarySource; refs: GlossaryLinks; names: Set<string>; credits: Credit[];
};

const sourceOf = (row: AutomaticLanguage): GlossarySource => row.source ?? "wikidata";
const key = (source: GlossarySource, id: string) => JSON.stringify([source, id]);
function refsFor(entry: Entry, source: GlossarySource): GlossaryLinks {
  if (source === "tmdb") return entry.externalRefs ?? {};
  const id = (entry.originId ?? entry.entityId).replace(/^(?:wikidata:|(?:anilist|tvmaze):[cp]:)/, "");
  return { [source]: id, ...entry.externalRefs };
}
const conflicts = (left: GlossaryLinks, right: GlossaryLinks) => Object.entries(left)
  .some(([source, id]) => right[source as keyof GlossaryLinks] && right[source as keyof GlossaryLinks] !== id);

function nameKey(value: string): string | undefined {
  const normalized = value.normalize("NFKC").toLowerCase().trim().replace(/[\p{Zs}・]+/gu, " ");
  // 单名和泛称不能单独验证演员，同一作品里也可能重名。
  if (/^\p{Script=Han}{3,}$/u.test(normalized) || /^[\p{L}\p{M}]+(?:[ '-][\p{L}\p{M}]+)+$/u.test(normalized)) return normalized;
  return undefined;
}
function add<K, V>(index: Map<K, Set<V>>, key: K, value: V): void {
  const values = index.get(key);
  if (values) values.add(value); else index.set(key, new Set([value]));
}

export function alignAutomaticEntities(existing: AutomaticLanguage[], incoming: AutomaticLanguage[]): AutomaticLanguage[] {
  const stable = new Map<string, Entry>();
  const cachedRefs = new Map<string, Set<string>>(), canonicalRefs = new Map<string, GlossaryLinks>();
  for (const row of existing) for (const entry of row.entries) {
    const source = sourceOf(row), refs = refsFor(entry, source);
    stable.set(key(source, entry.originId ?? entry.entityId), entry);
    canonicalRefs.set(entry.entityId, { ...canonicalRefs.get(entry.entityId), ...refs });
    for (const [provider, id] of Object.entries(refs)) add(cachedRefs, JSON.stringify([entry.kind, provider, id]), entry.entityId);
  }
  const replaced = new Set(incoming.map(row => key(sourceOf(row), row.language)));
  const entities = new Map<string, Entity>();
  for (const row of [...existing.filter(row => !replaced.has(key(sourceOf(row), row.language))), ...incoming]) for (const entry of row.entries) {
    const source = sourceOf(row), id = entry.originId ?? entry.entityId, entityKey = key(source, id);
    const entity = entities.get(entityKey) ?? { id, source, kind: entry.kind, refs: {}, names: new Set<string>(), credits: [] };
    entity.refs = { ...entity.refs, ...refsFor(entry, source) };
    for (const value of [entry.name?.label, ...(entry.name?.aliases ?? []), ...(entry.bridgeNames ?? []).map(name => name.text)]) {
      const normalized = value && (entry.kind === "person" ? nameKey(value) : value.normalize("NFKC").toLowerCase().trim());
      if (normalized && [...normalized].length > 1) entity.names.add(normalized);
    }
    for (const credit of entry.actors ?? []) if (!entity.credits.some(other => other.entityId === credit.entityId && other.kind === credit.kind)) entity.credits.push(credit);
    entities.set(entityKey, entity);
  }
  const names = new Map<string, Set<Entity>>(), roles = new Map<string, Set<Entity>>();
  for (const entity of entities.values()) {
    if (entity.kind === "person") for (const value of entity.names) add(names, value, entity);
    if (entity.kind === "character") for (const actor of entity.credits) add(roles, JSON.stringify([actor.source, actor.kind, actor.entityId]), entity);
  }
  const alignment = new Map<Entity, NonNullable<Entry["alignment"]> & { entityId: string }>();
  const canonical = (entity: Entity) => alignment.get(entity)?.entityId ?? entity.id;
  const entityCount = (candidates: Set<Entity>, source: GlossarySource) => [...candidates].filter(candidate => candidate.source === source).length;
  // 先登记既有身份，演员对齐后才读取出演关系；新资料不改写既有实体键。
  for (const entity of entities.values()) {
    const previous = stable.get(key(entity.source, entity.id));
    if (previous) alignment.set(entity, { entityId: previous.entityId, evidence: previous.alignment?.evidence ?? "source" });
  }
  const priority = { person: 0, character: 1, place: 2, org: 2, term: 2 };
  for (const entity of [...entities.values()].sort((a, b) => priority[a.kind] - priority[b.kind])) {
    if (alignment.has(entity)) continue;
    const candidates = new Set<string>();
    for (const [provider, id] of Object.entries(entity.refs))
      for (const candidate of cachedRefs.get(JSON.stringify([entity.kind, provider, id])) ?? []) candidates.add(candidate);
    let evidence: NonNullable<Entry["alignment"]>["evidence"] = "external_id";
    if (!candidates.size && entity.kind === "person") {
      evidence = "name";
      for (const value of entity.names) {
        const matches = names.get(value)!;
        if (entityCount(matches, entity.source) !== 1) continue;
        for (const other of matches) if (other.source !== entity.source && entityCount(matches, other.source) === 1 && alignment.has(other)) {
          const conflictsInIncomingSource = [...other.names].some(name => [...(names.get(name) ?? [])]
            .some(match => match.source === entity.source && match !== entity));
          if (!conflictsInIncomingSource) candidates.add(canonical(other));
        }
      }
    } else if (!candidates.size && entity.kind === "character" && entity.credits.length === 1) {
      evidence = "cast";
      const actor = entity.credits[0]!;
      const performer = entities.get(key(actor.source, actor.entityId));
      const ownRoles = roles.get(JSON.stringify([actor.source, actor.kind, actor.entityId]));
      if (performer && ownRoles?.size === 1) for (const other of entities.values()) {
        if (other.kind !== "character" || other.source === entity.source || other.credits.length !== 1 || !alignment.has(other)) continue;
        const otherActor = other.credits[0]!;
        const otherPerformer = entities.get(key(otherActor.source, otherActor.entityId));
        if (!otherPerformer || actor.kind !== otherActor.kind || canonical(performer) !== canonical(otherPerformer) ||
          roles.get(JSON.stringify([otherActor.source, otherActor.kind, otherActor.entityId]))?.size !== 1 ||
          ![...entity.names].some(value => other.names.has(value))) continue;
        candidates.add(canonical(other));
      }
    }
    const candidate = candidates.size === 1 ? candidates.values().next().value : undefined;
    const entityId = candidate && !conflicts(entity.refs, canonicalRefs.get(candidate) ?? {}) ? candidate : entity.id;
    alignment.set(entity, { entityId, evidence: entityId === entity.id ? "source" : evidence });
    const refs = { ...canonicalRefs.get(entityId), ...entity.refs };
    canonicalRefs.set(entityId, refs);
    for (const [provider, id] of Object.entries(refs)) add(cachedRefs, JSON.stringify([entity.kind, provider, id]), entityId);
  }
  return incoming.map(row => ({ ...row, source: sourceOf(row), entries: row.entries.map(entry => {
    const originId = entry.originId ?? entry.entityId;
    const { entityId, evidence } = alignment.get(entities.get(key(sourceOf(row), originId))!)!;
    return { ...entry, originId, entityId, alignment: { evidence }, externalRefs: canonicalRefs.get(entityId) };
  }) }));
}
