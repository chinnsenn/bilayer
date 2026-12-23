export type TreeKind = "object" | "array" | "scalar";
export interface TreeNode {
  path: string;
  label: string;
  depth: number;
  kind: TreeKind;
  value: unknown;
  parent: TreeNode | null;
  children: TreeNode[];
  /** 小写，键 + 标量值；用于搜索 */
  searchText: string;
}

const IDENT = /^[a-zA-Z_$][\w$]*$/;

function make(value: unknown, label: string, path: string, depth: number, parent: TreeNode | null): TreeNode {
  const collection = value !== null && typeof value === "object";
  const node: TreeNode = {
    path, label, depth, value, parent, children: [],
    kind: !collection ? "scalar" : Array.isArray(value) ? "array" : "object",
    searchText: `${label} ${collection ? "" : JSON.stringify(value)}`.toLowerCase(),
  };
  if (collection) {
    const entries: Array<[string | number, unknown]> = Array.isArray(value)
      ? value.map((child, index) => [index, child]) : Object.entries(value as Record<string, unknown>);
    for (const [name, child] of entries) {
      const indexed = typeof name === "number";
      const childPath = indexed ? `${path}[${name}]` : `${path}${IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`}`;
      node.children.push(make(child, indexed ? `[${name}]` : JSON.stringify(name), childPath, depth + 1, node));
    }
  }
  return node;
}

export const buildTree = (value: unknown): TreeNode => make(value, "$", "$", 0, null);

const isBranch = (node: TreeNode): boolean => node.kind !== "scalar";

function walk(node: TreeNode, visit: (node: TreeNode) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

/** 展开所有 depth < limit 的分支；Infinity 即全部展开。旧默认与“收起”按钮都是 limit=2 */
export function expandToDepth(root: TreeNode, limit: number): Set<string> {
  const open = new Set<string>();
  walk(root, (node) => { if (isBranch(node) && node.depth < limit) open.add(node.path); });
  return open;
}
export const defaultExpanded = (root: TreeNode): Set<string> => expandToDepth(root, 2);

export function visibleRows(root: TreeNode, expanded: ReadonlySet<string>): TreeNode[] {
  const rows: TreeNode[] = [];
  const visit = (node: TreeNode): void => {
    rows.push(node);
    if (isBranch(node) && expanded.has(node.path)) node.children.forEach(visit);
  };
  visit(root);
  return rows;
}

/** 以 $ 开头按路径匹配，否则按键/值文本匹配；折叠的节点同样参与 */
export function findMatches(root: TreeNode, query: string): TreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found: TreeNode[] = [];
  walk(root, (node) => {
    if (q.startsWith("$") ? node.path.toLowerCase().includes(q) : node.searchText.includes(q)) found.push(node);
  });
  return found;
}

/** 返回在 expanded 基础上补齐目标节点所有祖先后的新集合 */
export function revealPaths(expanded: ReadonlySet<string>, node: TreeNode): Set<string> {
  const next = new Set(expanded);
  for (let p = node.parent; p; p = p.parent) next.add(p.path);
  return next;
}

export type TreeKey = "ArrowDown" | "ArrowUp" | "ArrowLeft" | "ArrowRight" | "Home" | "End";
export const TREE_KEYS: readonly string[] = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"];

export interface NavResult { focusPath: string; expanded: Set<string> }

/** 当前行 + 按键 -> 下一个焦点路径与展开集合；到边界时停在原地 */
export function treeKeyNav(root: TreeNode, expanded: ReadonlySet<string>, currentPath: string, key: TreeKey): NavResult {
  const rows = visibleRows(root, expanded);
  const open = new Set(expanded);
  const index = rows.findIndex((row) => row.path === currentPath);
  const current = index >= 0 ? rows[index] : null;
  let focus = current ?? rows[0];
  switch (key) {
    case "ArrowDown": focus = rows[Math.min(index + 1, rows.length - 1)]; break;
    case "ArrowUp": focus = rows[Math.max(index - 1, 0)]; break;
    case "Home": focus = rows[0]; break;
    case "End": focus = rows[rows.length - 1]; break;
    case "ArrowRight":
      if (current && isBranch(current)) {
        if (!open.has(current.path)) open.add(current.path);
        else if (current.children[0]) focus = current.children[0];
      }
      break;
    case "ArrowLeft":
      if (current) {
        if (isBranch(current) && open.has(current.path)) open.delete(current.path);
        else if (current.parent) focus = current.parent;
      }
      break;
  }
  return { focusPath: focus.path, expanded: open };
}
