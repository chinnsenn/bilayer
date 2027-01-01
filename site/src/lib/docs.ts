// [INPUT]: 依赖仓库 Markdown、许可证文本与官网语言标识。
// [OUTPUT]: 提供文档索引、本地化章节、链接解析与安全渲染。
// [POS]: 官网阅读器的数据边界，连接仓库文件和文档导航。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Locale } from "../content/copy";
import licenseRaw from "../../../LICENSE?raw";
import changelogRaw from "../../../CHANGELOG.md?raw";
import privacyRaw from "../../../PRIVACY.md?raw";
import securityRaw from "../../../SECURITY.md?raw";
import noticesRaw from "../../../docs/third-party-licenses.md?raw";
import noticesZhRaw from "../../../docs/third-party-licenses_cn.md?raw";
import betaRaw from "../../../BETA.md?raw";
import betaZhRaw from "../../../BETA_cn.md?raw";
import readmeRaw from "../../../README.md?raw";
import readmeZhRaw from "../../../README_cn.md?raw";
import safariInstallRaw from "../../../docs/safari-install.md?raw";

export type DocKey = "license" | "changelog" | "privacy" | "security" | "notices" | "beta" | "readme" | "readme-zh" | "safari-install";

export interface DocMeta {
  key: DocKey;
  filePath: string;
  githubUrl: string;
  isPlainText: boolean;
  isReadme: boolean;
  load: () => Promise<string>;
}

const REPO_BLOB_BASE = "https://github.com/chinnsenn/bilayer/blob/main";

const DOC_CONTENT: Record<DocKey, string> = {
  license: licenseRaw,
  changelog: changelogRaw,
  privacy: privacyRaw,
  security: securityRaw,
  notices: noticesRaw,
  beta: betaRaw,
  readme: readmeRaw,
  "readme-zh": readmeZhRaw,
  "safari-install": safariInstallRaw,
};

/** 长文档只有中英文，安装指南另有日文。繁体中文读者看简体版，其余语言看英文版。 */
function readsChinese(locale: Locale): boolean {
  return locale === "zh_CN" || locale === "zh_TW";
}

const DOC_CONTENT_ZH: Partial<Record<DocKey, string>> = {
  notices: noticesZhRaw,
  beta: betaZhRaw,
};

const BUNDLED_FILENAME_TO_KEY: Record<string, DocKey> = {
  "LICENSE": "license",
  "CHANGELOG.md": "changelog",
  "PRIVACY.md": "privacy",
  "SECURITY.md": "security",
  "BETA.md": "beta",
  "BETA_cn.md": "beta",
  "third-party-licenses.md": "notices",
  "third-party-licenses_cn.md": "notices",
  "README.md": "readme",
  "README_cn.md": "readme-zh",
  "safari-install.md": "safari-install",
};

export function isDocKey(value: string): value is DocKey {
  return Object.prototype.hasOwnProperty.call(DOC_CONTENT, value);
}

function safariGuide(locale: Locale): string {
  const heading = readsChinese(locale) ? "简体中文" : locale === "ja" ? "日本語" : "English";
  const sections = safariInstallRaw.split(/^## (简体中文|日本語|English)\s*$/m);
  const index = sections.indexOf(heading);
  return (index > 0 && sections[index + 1]?.trim()) || safariInstallRaw;
}

export function resolveDocMeta(key: DocKey, locale: Locale): DocMeta {
  let filePath = "LICENSE";
  if (key === "changelog") filePath = "CHANGELOG.md";
  else if (key === "privacy") filePath = "PRIVACY.md";
  else if (key === "security") filePath = "SECURITY.md";
  else if (key === "safari-install") filePath = "docs/safari-install.md";
  else if (key === "notices") {
    filePath = readsChinese(locale) ? "docs/third-party-licenses_cn.md" : "docs/third-party-licenses.md";
  } else if (key === "beta") {
    filePath = readsChinese(locale) ? "BETA_cn.md" : "BETA.md";
  } else if (key === "readme") {
    filePath = "README.md";
  } else if (key === "readme-zh") {
    filePath = "README_cn.md";
  }

  const content = key === "safari-install"
    ? safariGuide(locale)
    : (readsChinese(locale) ? DOC_CONTENT_ZH[key] : undefined) ?? DOC_CONTENT[key];
  return {
    key,
    filePath,
    githubUrl: `${REPO_BLOB_BASE}/${filePath}`,
    isPlainText: key === "license",
    isReadme: key === "readme" || key === "readme-zh",
    load: async () => content,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveDocLink(rawHref: string, baseDir: string): string | null {
  const pathPart = rawHref.split("#")[0]?.split("?")[0]?.trim() ?? "";
  if (!pathPart) return null;
  const segments = pathPart.split("/");
  const fileName = segments[segments.length - 1] ?? "";
  if (Object.prototype.hasOwnProperty.call(BUNDLED_FILENAME_TO_KEY, fileName)) {
    return BUNDLED_FILENAME_TO_KEY[fileName]!;
  }
  const combined = baseDir && !pathPart.startsWith("/") ? `${baseDir}/${pathPart}` : pathPart;
  const parts = combined.split("/");
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") normalized.pop();
    else normalized.push(part);
  }
  const rel = normalized.join("/");
  return Object.prototype.hasOwnProperty.call(BUNDLED_FILENAME_TO_KEY, rel)
    ? BUNDLED_FILENAME_TO_KEY[rel]!
    : null;
}

function resolveRepoUrl(rawHref: string, baseDir: string): string {
  const combined = baseDir && !rawHref.startsWith("/") ? `${baseDir}/${rawHref}` : rawHref;
  const parts = combined.split("/");
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") normalized.pop();
    else normalized.push(part);
  }
  return `${REPO_BLOB_BASE}/${normalized.join("/")}`;
}

function renderInline(rawText: string, baseDir: string): string {
  const codeTokens: string[] = [];
  const withPlaceholders = rawText.replace(/`([^`]+)`/g, (_match, code: string) => {
    const idx = codeTokens.push(`<code>${escapeHtml(code)}</code>`) - 1;
    return `\u0000CODE_${idx}\u0000`;
  });

  let html = escapeHtml(withPlaceholders);

  // Links: [label](url)
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, escapedUrl: string) => {
    const url = escapedUrl
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    if (/^https?:\/\//i.test(url)) {
      return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    if (url.startsWith("#")) {
      return label;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      return label;
    }
    const targetDoc = resolveDocLink(url, baseDir);
    if (targetDoc) {
      const hashIdx = url.indexOf("#");
      let anchor = "";
      if (hashIdx >= 0) {
        const rawFrag = url.slice(hashIdx + 1);
        try { anchor = decodeURIComponent(rawFrag); } catch { anchor = rawFrag; }
      }
      const anchorAttr = anchor ? ` data-doc-anchor="${escapeHtml(anchor)}"` : "";
      return `<a href="#doc=${targetDoc}" data-doc-link="${targetDoc}"${anchorAttr}>${label}</a>`;
    }
    const repoUrl = resolveRepoUrl(url, baseDir);
    return `<a href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // Bold & italic
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");

  // Restore inline code tokens
  return html.replace(/\u0000CODE_(\d+)\u0000/g, (_match, index: string) => codeTokens[Number(index)] ?? "");
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed);
}

function normalizeReadmeForModal(source: string): string {
  let text = source.replace(/<div align="center">[\s\S]*?<\/div>\s*(?:---+\s*)?/, "# Bilayer\n\n");
  text = text.replace(/<table>[\s\S]*?<\/table>/g, (table) => {
    const items: string[] = [];
    for (const match of table.matchAll(/<p>([\s\S]*?)<\/p>/g)) {
      const cleaned = match[1]!
        .replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
        .replace(/<code>([\s\S]*?)<\/code>/g, "`$1`")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned) items.push(`- ${cleaned}`);
    }
    return items.join("\n");
  });
  text = text.replace(/^[ \t]*!\[[^\]]*\]\(docs\/screenshots\/[^)]+\)[ \t]*\n?/gm, "");
  return text;
}

export function renderSafeMarkdown(
  source: string,
  options: { isPlainText?: boolean; isReadme?: boolean; filePath?: string } = {},
): string {
  let normalized = source.replace(/\r\n?/g, "\n");
  if (options.isPlainText) {
    return `<pre class="doc-pre panel-well"><code>${escapeHtml(normalized)}</code></pre>`;
  }
  if (options.isReadme) {
    normalized = normalizeReadmeForModal(normalized);
  }

  const slashIdx = options.filePath ? options.filePath.lastIndexOf("/") : -1;
  const baseDir = slashIdx >= 0 ? options.filePath!.slice(0, slashIdx) : "";
  const lines = normalized.split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre class="doc-pre panel-well"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const headingText = headingMatch[2]!.trim();
      out.push(`<h${level} data-heading="${escapeHtml(headingText)}">${renderInline(headingText, baseDir)}</h${level}>`);
      i++;
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|")) {
        bodyRows.push(splitTableRow(lines[i]!));
        i++;
      }
      const headHtml = headers.map((cell) => `<th>${renderInline(cell, baseDir)}</th>`).join("");
      const bodyHtml = bodyRows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell, baseDir)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="doc-table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${renderInline(quoteLines.join(" "), baseDir)}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
        items.push(`<li>${renderInline(lines[i]!.trim().replace(/^[-*]\s+/, ""), baseDir)}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(`<li>${renderInline(lines[i]!.trim().replace(/^\d+\.\s+/, ""), baseDir)}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const next = lines[i]!.trim();
      if (
        !next
        || next.startsWith("```")
        || next.startsWith(">")
        || /^(#{1,4})\s+/.test(next)
        || /^[-*]\s+/.test(next)
        || /^\d+\.\s+/.test(next)
        || /^(?:---+|\*\*\*+|___+)$/.test(next)
        || (lines[i]!.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    out.push(`<p>${renderInline(paraLines.join(" "), baseDir)}</p>`);
  }

  return out.join("\n");
}
