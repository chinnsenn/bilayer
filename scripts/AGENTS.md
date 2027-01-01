# scripts/

L2 · [父级](../AGENTS.md)

- `align-dev.mjs`　发布后把 dev 接到 main 后面，保留合并之后的提交。
- `assert-release-version.sh`　核对发行版本。
- `audit-safari-app.mjs`　审计 Safari 应用暂存目录。
- `background-startup.mjs`　在隔离 VM 装载构建后的后台入口。
- `build-japanese-candidates.mjs`　生成日语注音候选。
- `build-metadata.mjs`　计算构建标识与时间。
- `check-architecture.mjs`　检查模块依赖与架构不变量。
- `check-csp.mjs`　静态检查脚本执行策略。
- `check-locales.mjs`　校验翻译键、占位符与双哈希。
- `check-preview.mjs`　检查预览模块边界。
- `check.mjs`　聚合构建、启动与语言审计。
- `create-safari-project.sh`　生成 Safari 工程并注入安装向导和原生诊断。
- `generate-locales.mjs`　生成扩展与播放页语言包。
- `i18next-vue-plugin.mjs`　提取 Vue 模板翻译键。
- `install-app.sh`　安装本地 Safari 宿主。
- `model-benchmark.mjs`　运行模型基准样例。
- `notice-html.mjs`　生成许可声明 HTML。
- `package-amo-source.mjs`　归档 Firefox 审查源码。
- `package-chrome.mjs`　独立暂存 Chrome 与 Edge，提供通用归档器。
- `package-dmg.sh`　暂存并审计通用或开发签名 DMG，撤销构建副本登记。
- `package-firefox.mjs`　归档 Firefox XPI。
- `package-safari-temporary.mjs`　归档独立于原生宿主的 Safari 临时扩展 ZIP。
- `release-notes.mjs`　提取版本说明。
- `release-version.mjs`　填写发布日期，发布后换到下一个补丁版本。
- `safari-app-icon.swift`　绘制 macOS 应用图标。
- `safari-native/`　Safari 安装导航、位置检测、临时扩展路径、主题资源与原生诊断文件。
- `safari-registration.mjs`　解析应用注册信息与路径。
- `safari-registration.sh`　校验构建路径，撤销指定 Safari 副本登记。
- `sign-app.sh`　按团队与开发证书指纹签署应用和扩展，按选项登记。
- `store-status.mjs`　查询三家商店的可安装与审核中版本，写入官网状态文件。
- `stores.mjs`　三家商店的公开标识、密钥名与令牌签发。
- `submit-store.mjs`　用 wxt submit 提交一家商店，缺密钥时跳过。
- `versioning.mjs`　读取与校验项目版本。
- `xcode-env.sh`　选择 Xcode 工具环境。

[PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
