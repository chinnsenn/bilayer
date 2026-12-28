# scripts/safari-native/

L2 · [父级](../AGENTS.md)

- `AppDelegate.swift`　监听共享容器，串行呈现诊断保存面板。
- `DiagnosticsSaveContract.swift`　向宿主与扩展提供交接路径和分片校验。
- `Main.html`　离线安装页的状态、步骤和操作入口。
- `SafariWebExtensionHandler.swift`　将经校验的诊断分片交给宿主。
- `Script.js`　把安装状态映射成中日英步骤和操作。
- `Style.css`　安装页的自适应布局与亮暗配色。
- `guideStyles.mjs`　按欢迎页产物顺序合并主题、组件样式与内嵌字体。
- `ViewController.swift`　检查位置与签名，在主执行器更新 Safari 状态并响应设置跳转。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
