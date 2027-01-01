// [INPUT]: 无外部模块依赖，接收标准 URL 对象。
// [OUTPUT]: 导出 hasUrlCredentials 与 isCredentialFreeHttpsUrl 安全校验函数。
// [POS]: extension/src/ 的共享 URL 凭证与协议安全校验单一真相，供后台、内容脚本、主世界桥与设置 UI 复用。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

/** 判断 URL 是否携带内嵌凭证段（username/password）。 */
export function hasUrlCredentials(url: URL): boolean {
  return Boolean(url.username || url.password); // ggignore
}

/** 判断 URL 是否为标准 HTTPS 且无内嵌凭证、无自定义端口。 */
export function isCredentialFreeHttpsUrl(url: URL): boolean {
  return url.protocol === "https:" && !hasUrlCredentials(url) && !url.port;
}
