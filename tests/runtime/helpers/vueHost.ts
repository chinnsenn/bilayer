import { readFileSync } from "node:fs";
import { compileScript, parse } from "vue/compiler-sfc";
import { createRenderer } from "vue";
import ts from "typescript";

export class Host {
  props: Record<string, unknown> = {};
  children: Host[] = [];
  parent: Host | null = null;
  text = "";
  constructor(public tag: string) {}
}

interface RenderNode<Node> {
  props: Record<string, unknown>;
  children: Node[];
  parent: Node | null;
  text: string;
}

export function createHostRenderer<Node extends RenderNode<Node>>(HostNode: new (tag: string) => Node) {
  return createRenderer<Node, Node>({
    createElement: (tag) => new HostNode(tag),
    createText: (text) => Object.assign(new HostNode("#text"), { text }),
    createComment: () => new HostNode("#comment"),
    setText(node, text) { node.text = text; },
    setElementText(node, text) { node.text = text; node.children = []; },
    parentNode: (node) => node.parent,
    nextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
    patchProp(node, key, _previous, value) { node.props[key] = value; },
    insert(node, parent, anchor) {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = parent;
      const index = anchor ? parent.children.indexOf(anchor) : -1;
      if (index === -1) parent.children.push(node);
      else parent.children.splice(index, 0, node);
    },
    remove(node) {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = null;
    },
  });
}

export function compileSfc(filename: string): string {
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const compiled = compileScript(descriptor, { id: filename, inlineTemplate: true });
  return ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}
