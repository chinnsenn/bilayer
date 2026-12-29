# scripts/safari-native/

L2 · [父级](../AGENTS.md)

- `AppDelegate.swift`　监听共享容器，串行呈现诊断保存面板。
- `DiagnosticsSaveContract.swift`　向宿主与扩展提供交接路径和分片校验。
- `Main.html`　九语单屏教程、可视化示意占位、帮助页与底部导航。
- `SafariWebExtensionHandler.swift`　将经校验的诊断分片交给宿主。
- `Script.js`　九语 3 步教程、临时扩展兜底页、Safari 菜单映射、可视化示意与用户确认。
- `Style.css`　满窗单步内容、Safari 可视化示意与底部操作的自适应亮暗布局。
- `guideStyles.mjs`　按欢迎页产物顺序合并主题、组件样式与内嵌字体。
- `ViewController.swift`　检查安装位置与签名，在主执行器发布 Safari 回执并复制扩展路径。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
