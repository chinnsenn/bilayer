
## Summary / 改动摘要

What changed and why? Where it makes sense, describe the user-visible behavior.
改了什么、为什么?尽量从用户可见行为描述。

## Verification / 验证

Focused checks you ran for the touched behavior, and their results — no need for the
full suite. 运行过的聚焦检查与结果,不需要全量 suite。

```
<!-- e.g. npm test -- --project runtime tests/runtime/notice-html.test.mjs -->
```

- [ ] Focused checks covering the changed behavior pass. 覆盖改动行为的聚焦检查已通过。

## Assets & dependency licensing / 素材与依赖许可

- [ ] No new third-party assets (icons, fonts, dictionary data, vendored code) are added,
  **or** their complete license texts are wired into `scripts/notice-html.mjs` and the
  shipped notices page is regenerated.
  未新增第三方素材(图标/字体/词典/移植代码),或已将完整许可原文接入 `scripts/notice-html.mjs` 并重新生成随包许可页。
- [ ] Everything added in this PR (code, text, images, prompts, test data) is mine to
  redistribute under this project's MIT license, or is properly attributed and licensed.
  本 PR 新增内容可按项目 MIT 再分发,或已正确归属并持有效许可。

## Diagnostics hygiene / 诊断卫生

- [ ] No raw diagnostics, API keys, custom request-header values, subtitle text or other
  private data appear in this PR or its screenshots.
  本 PR 与截图中不含原始诊断、API 密钥、自定义请求头、字幕正文或其他私密数据。
