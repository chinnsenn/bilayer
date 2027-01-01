// [INPUT]: 无外部依赖。
// [OUTPUT]: 导出 SelectionContext、NativeSelectionSnapshot 与 NativeSelectionEvent。
// [POS]: extension/src 的原生选轨快照叶子合同，打破 settingsTypes 与 runtimeTypes 的循环依赖。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export interface SelectionContext {
  contextKey: string;
  /** 同一 context 内单调递增，下载临时切换不得发布成逻辑选择。 */
  revision: number;
  audioLanguage: string | null;
  recommendedTrackKey: string | null;
  siteLanguage: string;
}

export type NativeSelectionSnapshot = SelectionContext & (
  | { state: "unknown" | "off"; trackKey: null }
  | { state: "selected"; trackKey: string }
);

/** extension 按操作 ID / 事务所有权判定；外部用户更晚选择必须中止取轨事务。 */
export interface NativeSelectionEvent {
  snapshot: NativeSelectionSnapshot;
  cause: "external" | "extension";
}
