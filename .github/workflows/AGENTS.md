# .github/workflows/

L2 · [父级](../../AGENTS.md)

- `ci.yml`　执行扩展检查、测试和构建。
- `pages.yml`　定时查询商店状态，构建官网并部署到 GitHub Pages。
- `release-prepare.yml`　在 dev 填写发布日期，开出合进 main 的发布 PR。
- `release.yml`　校验发布条件，生成分发包与 Release，提交三家商店，再把 dev 接到 main 后面并开始下一个版本。
- `ui-verify.yml`　用 Chromium 验证扩展界面与 Safari 引导。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
