import { describe, expect, it } from "vitest";
import { buildTree, defaultExpanded, expandToDepth, findMatches, revealPaths, treeKeyNav, visibleRows } from "./jsonTree";

const sample = { a: { b: { c: [1, { "x-y": "deep" }] } }, list: ["one", "two"], flag: true };
const tree = () => buildTree(sample);
const paths = (rows: { path: string }[]) => rows.map((r) => r.path);

describe("buildTree / 展开", () => {
  it("路径：标识符用点，非标识符用方括号，数组用下标", () => {
    const root = tree();
    const all = visibleRows(root, expandToDepth(root, Infinity));
    expect(paths(all)).toContain("$.a.b.c[1][\"x-y\"]");
    expect(paths(all)).toContain("$.list[0]");
  });
  it("默认只展开 depth < 2 的分支", () => {
    const root = tree();
    const open = defaultExpanded(root);
    expect([...open].sort()).toEqual(["$", "$.a", "$.list"].sort());
    expect(paths(visibleRows(root, open))).toEqual(["$", "$.a", "$.a.b", "$.list", "$.list[0]", "$.list[1]", "$.flag"]);
  });
  it("收起到根：只剩根行；全部展开包含所有节点", () => {
    const root = tree();
    expect(paths(visibleRows(root, new Set()))).toEqual(["$"]);
    expect(visibleRows(root, expandToDepth(root, Infinity))).toHaveLength(11);
  });
});

describe("findMatches / revealPaths", () => {
  it("按键或值匹配（不区分大小写），折叠节点也参与", () => {
    const root = tree();
    expect(paths(findMatches(root, "DEEP"))).toEqual(["$.a.b.c[1][\"x-y\"]"]);
    expect(findMatches(root, "  ")).toEqual([]);
  });
  it("以 $ 开头时按路径匹配", () => {
    const root = tree();
    expect(paths(findMatches(root, "$.list"))).toEqual(["$.list", "$.list[0]", "$.list[1]"]);
  });
  it("revealPaths 补齐所有祖先", () => {
    const root = tree();
    const [match] = findMatches(root, "deep");
    const open = revealPaths(defaultExpanded(root), match);
    expect(paths(visibleRows(root, open))).toContain(match.path);
  });
});

describe("treeKeyNav", () => {
  const root = tree();
  const open = defaultExpanded(root);

  it("上下键走可见行，边界停住", () => {
    expect(treeKeyNav(root, open, "$", "ArrowDown").focusPath).toBe("$.a");
    expect(treeKeyNav(root, open, "$", "ArrowUp").focusPath).toBe("$");
    expect(treeKeyNav(root, open, "$.flag", "ArrowDown").focusPath).toBe("$.flag");
  });
  it("Home / End", () => {
    expect(treeKeyNav(root, open, "$.list", "Home").focusPath).toBe("$");
    expect(treeKeyNav(root, open, "$", "End").focusPath).toBe("$.flag");
  });
  it("右键：折叠分支先展开，已展开则进入首子行，叶子不动", () => {
    const collapsed = treeKeyNav(root, open, "$.a.b", "ArrowRight");
    expect(collapsed.focusPath).toBe("$.a.b");
    expect(collapsed.expanded.has("$.a.b")).toBe(true);
    expect(treeKeyNav(root, open, "$.a", "ArrowRight").focusPath).toBe("$.a.b");
    expect(treeKeyNav(root, open, "$.flag", "ArrowRight").focusPath).toBe("$.flag");
  });
  it("左键：已展开分支先收起，已收起或叶子回到父行，根停住", () => {
    const closed = treeKeyNav(root, open, "$.a", "ArrowLeft");
    expect(closed.expanded.has("$.a")).toBe(false);
    expect(closed.focusPath).toBe("$.a");
    expect(treeKeyNav(root, new Set(), "$.a", "ArrowLeft").focusPath).toBe("$");
    expect(treeKeyNav(root, open, "$.list[1]", "ArrowLeft").focusPath).toBe("$.list");
    expect(treeKeyNav(root, new Set(), "$", "ArrowLeft").focusPath).toBe("$");
  });
  it("不修改传入的展开集合", () => {
    const before = new Set(open);
    treeKeyNav(root, open, "$.a", "ArrowLeft");
    expect(open).toEqual(before);
  });
});
