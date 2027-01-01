# scripts/safari-native/

L2 · [父级](../AGENTS.md)

- `AppDelegate.swift`　监听共享容器，串行呈现诊断保存面板。
- `DiagnosticsSaveContract.swift`　向宿主与扩展提供交接路径和分片校验。
- `Main.html`　九语单屏教程、可视化示意占位、Safari 运行提示横幅、帮助页与底部导航。
- `SafariWebExtensionHandler.swift`　将经校验的诊断分片交给宿主。
- `Script.js`　九语 4 步直达教程、Safari 运行提示与退出回退、一键复制路径并打开 Safari 设置、菜单映射、可视化示意与用户确认。
- `Style.css`　满窗单步内容、Safari 可视化示意与底部操作的自适应亮暗布局。
- `guideStyles.mjs`　按欢迎页产物顺序合并主题、组件样式与内嵌字体。
- `ViewController.swift`　检查安装位置、签名与 Safari 运行进程，监听启停通知，提供退出或切到 Safari、复制扩展路径与直达 Safari 设置。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
