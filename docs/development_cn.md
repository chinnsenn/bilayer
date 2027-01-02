# Bilayer 开发者指南

[English](development.md) · 简体中文

这份指南收纳原先写在 README 里的技术细节：从源码构建并加载未打包扩展、服务高级选项、完整功能说明、浏览器验收范围、数据与诊断的内部行为，以及开发命令。面向用户的介绍见 [README](../README_cn.md)；贡献规则、版本号与发布流程见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

## 从源码构建并加载

### Chrome（未打包扩展）

常规安装请直接前往 [Chrome Web Store](https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj) 或 [Microsoft Edge 外接程序商店](https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm)。本地开发时，先克隆仓库并按[参与贡献 → 环境设置](../CONTRIBUTING.md#setup)准备环境，再使用下文列出的受支持 Node.js 版本构建：

```sh
npm run package:chrome
```

打开 `chrome://extensions`，启用**开发者模式**，选择**加载已解压的扩展程序**，然后选中 `build/chrome-extension/`。按提示授予站点权限。

### Edge

```sh
npm run package:edge
```

打开 `edge://extensions`，启用**开发人员模式**，选择**加载解压缩的扩展**，然后选中 `build/edge-extension/`。

### Firefox（临时附加组件）

常规安装请直接前往 [Firefox Add-ons（AMO）](https://addons.mozilla.org/firefox/addon/bilayer/)。本地开发时，先克隆仓库并按[参与贡献 → 环境设置](../CONTRIBUTING.md#setup)准备环境。运行下方命令构建未签名包。

```sh
npm run package:firefox
```

打开 `about:debugging#/runtime/this-firefox`，选择**临时载入附加组件**，然后选中 `dist/Bilayer-<version>-build.<YYYYMMDD.HHmm>-firefox.xpi`。Firefox 关闭时会移除临时安装的扩展。站点权限撤销后，可在 `about:addons → Bilayer → 权限` 中恢复。

## 功能详解

1. 所有浏览器共用两步欢迎页。第一步选**界面语言**，立即生效。**我的语言**决定第二字幕和默认 AI 翻译目标。第二步可单独或批量授权 Netflix、YouTube 和 Bilibili。TED 和 Vimeo 需分别点「授权并启用」。站点授权与 AI 配置均可稍后完成。
2. 点击工具栏图标打开四项 popup：Bilayer 总开关、本站开关、当前页状态与可用动作、**设置**。缺少网站权限时提供**授权**。增强隐私模式的 YouTube 嵌入（`www.youtube-nocookie.com`）在**设置 › 字幕**中 YouTube 下方一行单独授权，沿用 YouTube 开关。
3. 设置分为**字幕、外观、AI 翻译、翻译状态、关于**五组。外观可按行编辑。AI 翻译包含来源偏好、提示词、上下文和服务。可以在**关于**备份和恢复设置（`schemaVersion: 2`），备份包含脱敏后的 AI 服务配置（地址、模型与参数），不含 API 密钥、自定义请求头值和 TMDB 密钥。
4. 播放器菜单只改**本次播放**的字幕轨、目标语言、AI 来源、只显示译文、显示开关、上下顺序与时间偏移。“更多”提供重译、清除本片缓存、设置，以及开启高级诊断后的本片诊断。换片恢复默认。Netflix 在原生“音频与字幕”面板加入第二字幕列，“更多…”打开精简菜单。
5. YouTube 的 CC / c 显示或隐藏本片 Bilayer 字幕，保留原生轨、共用默认与译文缓存；阶段五原生齿轮菜单注入已在代码与合成测试落地（实站验收由 Issue #7 跟踪），原生菜单不可用时自动回落。Bilibili 显示开关留在 Bilayer 菜单中，原生字幕菜单仍由站点管理。
6. 授权 Vimeo（`vimeo.com`、`www.vimeo.com`、`player.vimeo.com`）后刷新视频页。`https://vimeo.com/{数字编号}` 详情页及独立/嵌入的 `https://player.vimeo.com/video/{数字编号}` 播放器均需有可读取的文字字幕轨。独立播放支持按需使用 AI 翻译。嵌入播放器只使用平台字幕，无需授权外层网页。

服务对话框的**高级**区包含自定义请求头与 `temperature`、`top_p`、`max_tokens`；留空不发送。规范参数加入缓存身份：改值使用另一份译文缓存，改回时可复用仍保留的旧缓存；请求头不参与身份。Safari 拒绝自定义 `User-Agent`，Chrome 使用精确 DNR 规则，Firefox 使用 fetch。OpenAI 推理/GPT-5 系列模型（`o1`、`o3`、`o4`、`gpt-5`，含 `openai/` 前缀）会自动将 `max_tokens` 映射为 `max_completion_tokens`。

## 浏览器状态与实测范围

| 浏览器 | 当前验证范围与边界 |
| --- | --- |
| Safari | Safari 26 实站（构建 `d618fdc`，2026-10-23）覆盖 YouTube popup 就绪、面板几何、两行字幕不重叠、外部关闭字幕后的恢复卡片；Netflix 原生菜单打开时字幕避让、单一按钮；Bilibili `/ja/` 语言前缀路径 4 条轨道并读取字幕；设置页五组。未验证：扩展交给宿主的 Safari 诊断保存交接（宿主一半已用签名 staging 构建实测）、Netflix AI 第二字幕（缺少原片语言与目标语言不同的样本）、扩展更新后旧页面的节点撤除（仅合成测试）、Safari 18 / Ventura。 |
| Chrome | Chrome 155 使用独立 profile、合成视频页和本机 mock 服务，覆盖扩展页、页面桥、语言加载和后台请求。维护者随后在日常 Chrome 中安装构建 `f51c5e1`（2026-10-23）手动实站检查，反馈功能正常；该检查无逐站记录。随后在构建 `086fc8a`（2026-10-23）上用 Computer Use 确认 YouTube 与 Bilibili 离开播放页再返回后字幕恢复、Bilibili 登录提示只出现一次约 5 秒；无字幕提示由维护者手动确认。自动化实站被站点人机校验拦截（YouTube 播放器报错、Bilibili 要求登录）。 |
| Firefox | Firefox 158 使用独立 profile，覆盖生成的 event page 包、语言加载、后台请求及显式回收 / 唤醒行为。清单最低版本仍为 Firefox 140；自然长时间空闲恢复和实站回归仍未验证。 |

隐身 / 隐私窗口不受支持：后台在该上下文统一拒绝所有消息，播放器只显示一次告知，不读取隐身窗口分离的存储快照。

表中 Safari 行是本轮实站结果，Chrome 行补充维护者手动实站检查，Firefox 行仍是此前的合成验证。
上表未列出的阶段四项仍**待浏览器验收**：两屏欢迎页、播放器提示与引导、YouTube CC / c 接管、
自定义请求头传输、Bilibili 读轨诊断；Firefox 的三站实站回归仍待进行。
最近一轮实站结果见[实站验收记录](live-site-acceptance.md)。

## 隐私与存储细节

翻译和注音会把选中的字幕正文及设定数量的相邻字幕发给你选择的服务商。后台请求会带上保存的密钥和自定义请求头。API 密钥保存在浏览器的扩展存储中，未加密。内容脚本和视频站点无法访问保存的密钥。安全问题请按 [SECURITY.md](../SECURITY.md) 的说明私下报告。

作品术语表默认关闭。开启并授予可选域名权限后，Bilayer 会向已授权的 `www.wikidata.org`、`query.wikidata.org`、`api.tvmaze.com` 和 `graphql.anilist.co` 发送作品或实体标识、标题或搜索词，以及原语言和目标语言代码，不发送字幕正文、API 密钥或账户信息。Wikidata 使用 CC0 1.0，[TVmaze](https://www.tvmaze.com/) 使用 CC BY-SA 4.0，[AniList](https://anilist.co/) 受其 API 条款约束。AI 请求只包含当前字幕块及其上下文中命中的术语，缺少目标语言译名时可能向同一服务商另发名称补译请求并产生费用，本机服务转发到云端时也可能收费。

英文／罗马字名称及演员与角色关系连同来源和实体标识保存，用于跨源对齐和缺名补译。未标明语言的写法不直接作为原名或目标语言译名。

字幕推断另设默认关闭的开关。主动开启后，把必要的原文和桥接名额外发送给已配置的 AI 服务，可能产生输入与输出 token 费用。证据来源、类型、计数、置信等级、媒体与字幕位置只存在本地；候选缓存、后台日志和诊断不保存证据字幕片段。这不改变单独说明的字幕缓存与原始报文记录规则。完整术语表支持接受或拒绝候选，接受后存为作品用户词条，拒绝不改变已有词条。

TMDB 由用户自行提供密钥并单独授权 `api.themoviedb.org`，不内置项目密钥，不配置或不授权时跳过。只有 TMDB 请求使用该密钥；密钥仅留扩展后台的本地存储，未加密，不进入内容脚本、视频页面、设置备份或诊断导出。TMDB 只接收作品元数据，不接收字幕正文或 AI 服务凭证。设置与关于页保留 TVmaze 的 CC BY-SA 4.0 署名与来源链接、Wikidata 的 CC0 声明和 AniList 来源说明。TMDB 须展示标志与固定声明「This product uses the TMDB API but is not endorsed or certified by TMDB.」。TMDB 按非商用条款使用，商用前须取得授权，其他来源遵守各自条款。

剧情背景另设默认关闭的开关。开启后，仅向已配置的 AI 服务发送 Netflix 页面元数据、TMDB 或 TVmaze 提供的作品总简介或上一集简介，最多 600 字符，可能增加输入 token 费用。不取后续集数，获取不到简介不影响翻译，术语表与诊断不展示剧情正文。

作品绑定、自动术语数据、用户修改和模型译名独立于翻译缓存的保留设置存于本地。自动数据按来源缓存 30 天。所有查询均成功且无候选时，自动查询结果缓存 24 小时，手动搜索不受限，启用时在使用该作品术语表时刷新，不定时后台刷新。刷新保留用户修改和模型译名，关闭功能不会删除这些数据。修改只影响之后的新翻译，不会使已经显示或缓存的字幕失效。设置备份包含术语表开关和来源选择，不包含作品绑定、词条或 TMDB 密钥，导入设置不会授予域名权限。

**翻译状态**在本机保留请求摘要，包括状态、耗时和计数。原始报文记录默认关闭。读到已保存的开启设置，或在**高级诊断**中打开**记录完整请求与响应报文**后，才会开始记录。原始记录未加密，可能包含字幕正文、API 密钥、自定义请求头原值及请求和响应正文。

诊断最多保留 1000 条请求，包括进行中的请求，从每次请求开始算起保留七天。清空诊断会保留缓存和设置。清空缓存会保留诊断。数据库版本 7 从版本 5 或 6 原地升级，保留已有记录。低于版本 5 的数据库会重新创建，清除旧诊断、译文和注音缓存及派生元数据。设置、服务、凭证和记录偏好仍保存在扩展存储中。

**导出脱敏排障报告**生成 `shareable` 快照，只含白名单元数据和匿名的 `batchKey`。报告不含凭证、自定义请求头、字幕正文、完整 URL、`mediaId` 和搜索词。要在**高级诊断**中另行导出完整 `raw` 记录，需要先开启原始报文记录，再确认导出。原始文件仅供本机排查。

清理过期记录后，导出会用一次数据库事务冻结快照。之后新增、完成或清空请求都不会改变快照。传输出错、缺少报文、后台重启或空闲满 60 秒都会取消导出。可以重新点击导出按钮。在 Chrome for Testing 150 和 Firefox 158 中，已用合成数据检查 Blob 下载和后台中断时的导出。Safari 网页 App 会请 Bilayer 的保存面板保存 `bilayer-diagnostics-*.json`。面板无法打开时，请用**复制 JSON**。保存面板已用签名的 staging 构建测试，扩展向宿主交接的环节仍待在 Safari 实测。

**AI 翻译**按服务和模型显示本机的今日及前六个自然日的活动统计，包括请求数、已翻译字幕条数、缓存命中数，以及服务商返回的 token 数。实际费用请以服务商账单为准。清空 AI 活动统计会保留译文缓存和诊断记录。

## 开发与项目文件

支持 Node.js 22.x（最低 22.12）、24.x，或 26 及以上。`npm ci` 安装根锁文件并运行 `wxt prepare`，之后可直接运行测试；`npm run typecheck` 检查 TypeScript 与 Vue。Safari App 需要完整 Xcode，浏览器打包需要系统 `zip`。唯一 WXT 工程编译运行时 TypeScript 与 Vue 3 + Tailwind 4 的设置、欢迎、popup 和播放器菜单。[信息架构](ia.md)记录实施阶段与待验收项。

界面文案的唯一编辑源是 `extension/locales/{en,zh_CN}.json`。扩展页、播放器和后台共用 `uiLanguage` 偏好，只加载当前语言的包内文件。WXT 自动生成 manifest 的三条文案，也可独立运行 `npm run locales:generate` 和 `npm run locales:check`。

```sh
npm ci
npm run typecheck
npm run build:chrome
npm run build:firefox
npm run build:safari
npm run check
npm test                 # runtime + ui + preview Vitest projects
npm run benchmark:models -- --offline --output /tmp/bilayer-benchmark
npm run package:chrome
npm run package:edge
npm run package:firefox
npm run safari:project
npm run package:safari      # 仅生成本地 ad-hoc DMG
npm run package:safari:local      # 本机开发签名 DMG，需证书，未公证
npm run package:safari:temporary  # Safari 临时扩展 ZIP
```

离线模型基准使用合成样例生成 JSON 与 Markdown 报告，不会连接服务。报告包含服务返回的 token 用量；只有联网候选配置有效的每百万 token 单价时才会估算费用。联网限制与盲评流程见[基准说明](../CONTRIBUTING.md#model-benchmark)。

设置、欢迎与工具栏 popup 共用 `ui/src/styles/app-soft.css`；播放器 closed ShadowRoot 菜单和提示使用 `ui/src/styles/player-soft.css`。生产入口不扫描开发预览目录。仅开发的组件 gallery 使用独立 Vite 入口 `http://127.0.0.1:5174`，控制条切换语言、主题、真实 iframe 视口和样本状态，不写扩展存储。窄屏错误样本为 `/?language=zh_CN&theme=dark&width=390&state=error`；`fonts=fallback` 显式测试系统字体。

```sh
npm run ui:browsers          # 安装锁定版本的 Chromium、Firefox 和 WebKit
npm run ui:preview           # 本地预览；自动检查前先停止
npm run ui:preview:typecheck
npm run ui:preview:build     # 开发产物：/tmp/bilayer-p3-preview-build
npm run ui:verify            # 三引擎运行组件、可访问性和视觉行为检查
```

`ui:verify` 自行启动服务器，将报告、axe 明细、截图和失败轨迹写入 `/tmp/bilayer-p3-checks/<工作树目录名>/`。它覆盖中英、深浅色、320/390/680/1280px，以及禁用、错误和长文状态，另测对话框与视频尺寸边界。axe 的 `incomplete` 仍需逐项审阅；closed ShadowRoot 键盘检查和同源 open 根审计不能替代 Safari 配合 VoiceOver 的实际听读。原生颜色选择器取消、浏览器实际缩放和三站行为也需人工检查。

原先针对已退役设置页与旧播放器夹具的零像素比较随那些表面一并删除；`ui:verify` 现在是唯一的浏览器检查。CI 已通过 `.github/workflows/ui-verify.yml` 在 `ubuntu-24.04` 自动运行 Chromium 校验；Firefox 与 WebKit 覆盖请在执行 `npm run ui:browsers` 后于本地运行 `npm run ui:verify`。路径与人工验证边界见[检查模块地图](../dev/ui-preview/checks/)，三端商店上架与 Safari 公证清单见[分发与发布指南](distribution.md)。WXT 来源、产物和归档守卫会拒绝开发预览文件。

staging app 可使用 `bash scripts/sign-app.sh <path/to/Bilayer.app> --no-register` 签名，再用 `node scripts/audit-safari-app.mjs <app> .output/safari-mv3` 审计。该路径不会安装 app 或启用扩展。`npm run install:safari` 是维护者专用路径，会在覆盖安装前查询登记，并尝试撤销构建副本及其他同扩展 ID 副本的 pluginkit 与 LaunchServices 登记。撤销失败保留诊断并记录警告，避免原本未登记的副本阻断安装。随后复制到 `/Applications/Bilayer.app`，签名并注册安装目标的宿主和 appex，再激活宿主。最终检查会打印全部版本和副本的实际登记路径，登记缺失、无法解析或存在安装目标 appex 以外的路径时仍以非零状态退出。具体顺序见[安装说明](../CONTRIBUTING.md#safari-staging-verification)。

官方图标源图为 `extension/icons/icon-source.png`；仓库中已有各尺寸 PNG，直接使用，不提供图标生成命令。`package.json` 是所有生成清单的唯一版本源。Safari bundle identifier `com.chinnsenn.bilayer` 关联应用设置和站点权限，不得更改。提交前请阅读 [CONTRIBUTING.md](../CONTRIBUTING.md)。
