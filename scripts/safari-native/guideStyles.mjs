// [INPUT]: Safari 欢迎页编译后的样式、字体及宿主窗口布局。
// [OUTPUT]: 合并为 converter 已登记的离线 Style.css。
// [POS]: WXT 欢迎页与 Safari 安装窗口的主题资源桥。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , extension, output] = process.argv;
const assets = join(extension, "assets");
const names = readdirSync(assets);
const welcome = readFileSync(join(extension, "onboarding.html"), "utf8");

// WXT can split shared styles across chunks. Keep their document order.
const sheets = [];
for (const [tag] of welcome.matchAll(/<link\b[^>]*>/gi)) {
  if (!/\brel=["']stylesheet["']/i.test(tag)) continue;
  const name = tag.match(/\bhref=["'](?:\.?\/)?assets\/([\w.-]+\.css)["']/i)?.[1];
  if (!name) throw new Error("Unexpected welcome stylesheet " + tag);
  sheets.push(readFileSync(join(assets, name), "utf8"));
}
const theme = sheets.join("\n");
for (const key of ["--bl2-canvas:", "--bl2-page-glow:", ".bl2-card", ".bl2-well", ".bl2-button-face", ".bl2-select-face"]) {
  if (!theme.includes(key)) throw new Error("Missing welcome style " + key);
}

function font(family, stem, weight) {
  const matches = names.filter((name) => name.startsWith(stem + "-" + weight + "-") && name.endsWith(".woff2"));
  if (matches.length !== 1) throw new Error("Expected one welcome font for " + family + " " + weight);
  const data = readFileSync(join(assets, matches[0]), "base64");
  return '@font-face{font-family:"' + family + '";font-weight:' + weight +
    ';src:url(data:font/woff2;base64,' + data + ') format("woff2")}';
}

writeFileSync(output, [
  theme,
  font("Bl2 Plus Jakarta Sans", "plus-jakarta-sans", 500),
  font("Bl2 Plus Jakarta Sans", "plus-jakarta-sans", 700),
  font("Bl2 Geist Mono", "geist-mono", 500),
  readFileSync(new URL("Style.css", import.meta.url), "utf8"),
].join("\n"));
