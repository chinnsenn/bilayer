export function createTranslationRenderModel() {
  let context: string | null = null;
  const accepted = new Map<string, string | null>();
  function accept(contextKey: string, cueId: string, text: string): { changed: boolean } {
    if (contextKey !== context || typeof accepted.get(cueId) === "string") return { changed: false };
    accepted.set(cueId, text);
    return { changed: true };
  }
  return {
    setContext(contextKey: string) {
      if (contextKey === context) return;
      context = contextKey; accepted.clear();
    },
    accept,
    hydrate(contextKey: string, rows: readonly { id: string; text: string }[]) {
      for (const row of rows) accept(contextKey, row.id, row.text);
    },
    markFailed(contextKey: string, cueIds: readonly string[]) {
      // 失败仅表示缺口；已接受正文不可回滚，未接受行本来就为空。
      if (contextKey !== context) return { changed: false };
      let changed = false;
      for (const id of cueIds) if (!accepted.has(id)) { accepted.set(id, null); changed = true; }
      return { changed };
    },
    secondLine(cueId: string): string { return accepted.get(cueId) ?? ""; },
    /** 失败过的 cue 明确留空：渲染不得回退原文或站点机翻。 */
    isFailed(cueId: string): boolean { return accepted.get(cueId) === null; },
  };
}
