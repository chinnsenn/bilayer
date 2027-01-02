<div align="center">

<img src="extension/icons/icon-128.png" width="76" height="76" alt="Bilayer 图标" />

<h1>Bilayer</h1>

<p><strong>在你原本的播放器里，多一行字幕。</strong></p>

<p>
  优先使用站点自带字幕，缺少译文时才接入你的 AI 服务或本地 Ollama。<br />
  免费、MIT 开源、零遥测。支持 Netflix、YouTube、Bilibili、TED 和 Vimeo。
</p>

<p>
  <a href="https://github.com/chinnsenn/bilayer/releases"><img src="https://img.shields.io/badge/version-0.4.0%20beta-c24322?style=flat-square" alt="v0.4.0 Beta" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1e2b3c?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/browsers-Safari%2018%2B%20%C2%B7%20Chrome%20111%2B%20%C2%B7%20Edge%20111%2B%20%C2%B7%20Firefox%20140%2B-334457?style=flat-square" alt="Safari 18+, Chrome 111+, Edge 111+, Firefox 140+" />
  <img src="https://img.shields.io/badge/telemetry-none-16653d?style=flat-square" alt="零遥测" />
</p>

<p>
  <a href="README.md">English</a> · <strong>简体中文</strong>
  &nbsp;|&nbsp;
  <a href="https://bilayer.chinnsenn.com/">官网</a> ·
  <a href="https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj">Chrome 商店</a> ·
  <a href="https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm">Edge 商店</a> ·
  <a href="https://addons.mozilla.org/firefox/addon/bilayer/">Firefox 商店</a> ·
  <a href="https://github.com/chinnsenn/bilayer/releases">发布页</a> ·
  <a href="PRIVACY.md">隐私政策</a> ·
  <a href="docs/architecture.md">架构文档</a> ·
  <a href="#已知限制">已知限制</a>
</p>

<br />

<img src="site/public/demos/demo-player-menu.webp" width="100%" alt="Bilayer 播放器菜单实录动图：演示互换上下行字幕、微调时间偏移与切换字幕轨" />

<p><sub><em>直接录制自 Bilayer v0.4.0 真实生产界面，使用合成播放数据。</em></sub></p>

</div>

---

Bilayer 直接在你常用的流媒体播放器内添加第二行字幕——无需更换播放器、无需注册账号，也没有内置订阅。适合正在观看外语剧集或视频的观众：优先展示免费的原站字幕，仅在缺少译文时，才按需接入你自己的云端 AI 服务或本机 Ollama。

Bilayer 目前处于 beta（0.x）阶段，详见[已知限制](#已知限制)。

## 工作原理

在**自动**模式下，Bilayer 会先按顺序匹配免费的原站字幕，不会白白消耗 token：

| 步骤 | 来源 | 成本 | 说明 |
| :---: | :--- | :--- | :--- |
| **01** | **站点人工字幕** | `0 token` | 优先显示匹配目标语言的原站人工字幕轨。 |
| **02** | **自动生成字幕** | `0 token` | 没有人工轨时，回退到平台提供的自动识别字幕。 |
| **03** | **站点自带翻译** | `0 token` | 继续尝试播放器自带的翻译轨，仍不调用外部 AI。 |
| **04** | **你的 AI 服务** | `自备密钥` | 通过 Chat Completions 或 Responses API 翻译现有文本字幕。 |

也可以显式切换为**仅原生字幕**（绝不调用 AI）或**AI** 模式（直接使用你配置的翻译服务）。

- **内置服务预设：** OpenAI、DeepSeek、OpenRouter、Groq、SiliconFlow、本机 Ollama，以及任意 OpenAI 兼容的**自定义**端点。
- **13 种目标语言：** 简体中文、繁体中文、日语、韩语、英语、西班牙语、法语、德语、意大利语、葡萄牙语（巴西）、俄语、阿拉伯语和印地语。
- **多语言界面：** 支持英文、简体中文、繁体中文、日语、韩语、西班牙语、葡萄牙语（巴西）、法语与德语（后 5 种已标明机器翻译，欢迎校对），提供浅色与深色 Frosted Slate 主题，按 WCAG 2.2 AA 目标设计（键盘路径已测，实机读屏验收待完成，详见 [BETA_cn.md](BETA_cn.md)）。

## 核心功能实录

以下 4 段动图均直接从 Bilayer v0.4.0 生产组件配合合成数据录制，展示真实的界面交互与状态变化。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-player-menu.webp" width="100%" alt="Bilayer 播放器菜单实录动图：演示互换上下行字幕、微调时间偏移与打开字幕轨选择" />
      <p><strong>播放器菜单</strong> — 不离开视频即可互换上下行顺序、按 <code>0.1s</code> 步进微调时间偏移并切换字幕轨；窄屏播放器自动切换显示密度。</p>
    </td>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-appearance-drawer.webp" width="100%" alt="在暂停的视频画面上预览 Bilayer 两行字幕的样式变化" />
      <p><strong>外观面板</strong> — 非全屏时，设置从浏览器窗口侧边打开。可分别调节两行字幕的位置、字号、最大宽度、颜色与描边，在视频上实时预览。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-glossary.webp" width="100%" alt="Bilayer 作品术语表实录动图：展示 The Glass Harbor 词条、未出场折叠项与 AI 候选审核" />
      <p><strong>作品术语表</strong> — 从公开数据源对齐角色与演职员译名，未出场自动项默认折叠防剧透，可选字幕推断仅生成待审核建议，用户修改永远优先。</p>
    </td>
    <td width="50%" valign="top">
      <img src="site/public/demos/demo-live-translation.webp" width="100%" alt="Bilayer 翻译实况卡片实录动图：演示 60s 补译阈值、+120s 缓冲、缓存复用与漏句补译" />
      <p><strong>翻译实况</strong> — 沿着 <code>60s</code> 补译阈值与 <code>+120s</code> 前方缓冲窗口实时展示进度，区分新增 AI 译文与缓存复用，仅对缺失行发起有界补译。</p>
    </td>
  </tr>
</table>

## 支持范围

| 站点 | 播放器集成方式 | 范围 |
| :--- | :--- | :--- |
| **Netflix** | 第二字幕选项融入原生**音频与字幕**面板；打开原生面板时自动避让隐藏。 | 电影与剧集（剧集自动共享同一份术语表绑定）。 |
| **YouTube** | 宽屏并列显示，窄屏收进 **Bilayer 第二字幕**子菜单；按 `CC` 或 `c` 键同步开关。 | 桌面端 `/watch` 与 `/live/{id}` 页面（按单视频绑定）。 |
| **YouTube 嵌入播放器** | 与 YouTube 共用开关。只显示平台字幕，不调用 AI，无需授权嵌入视频的外层网页。 | `www.youtube.com/embed/…`。增强隐私模式的 `www.youtube-nocookie.com/embed/…` 需先在**设置 › 字幕**单独授权。 |
| **Bilibili** | 在播放器栏放置轻量 Bilayer 按钮并校验视频与分 P 身份；右键字幕可复制或加入术语表。 | 普通 BV/av 投稿（按单视频绑定）。 |
| **TED** | Bilayer 图标替换原生字幕按钮，点击即可在精简面板选轨或关闭字幕。加载时保留 TED 字幕，就绪后隐藏。停用 Bilayer 后恢复原生按钮和字幕。 | `www.ted.com/talks/{slug}` 演讲页，需单独授权。 |
| **Vimeo** | 打开 `vimeo.com/{数字编号}` 或独立 `player.vimeo.com/video/{数字编号}` 可按需使用 AI 翻译。嵌入播放器可选用平台文字字幕轨或关闭字幕。 | 单独授权 Vimeo（`vimeo.com`、`www.vimeo.com`、`player.vimeo.com`）；嵌入无需授权外层网页。 |

**支持浏览器：** macOS Ventura 13.3 及以上的 Safari 18 及以上、Chrome 111 及以上、Microsoft Edge 111 及以上、Firefox 140 及以上。

**不支持：** 直播、Bilibili 番剧及剧集、移动端、隐私或无痕窗口，以及没有可读取文本字幕的视频。Bilayer 不做语音转写，也不识别烧录在画面里的字幕。

## 安装

### Safari（Mac）

DMG 需要 macOS Ventura 13.3 及以上和 Safari 18 及以上。测试版采用 ad-hoc 签名，**未经 Apple 公证**。详见 DMG 内的中日英三语指南 `Start Here.txt`或 [Safari 安装指南](docs/safari-install.md)。

1. 从 [Bilayer 发布页](https://github.com/chinnsenn/bilayer/releases)下载并打开 DMG。把 `Bilayer.app` 拖到「应用程序」，然后**推出磁盘映像**。
2. 从「应用程序」打开一次 **Bilayer**。如 macOS 阻止打开，确认来源可信后，按 [Apple 的说明](https://support.apple.com/zh-cn/102445#openanyway)选择「仍要打开」。
3. 在 **Safari › 设置 › 高级**勾选「显示网页开发者功能」，再到「开发者」勾选「允许未签名的扩展」。[每次完全退出 Safari 后都需要重新勾选。](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)
4. 回到**设置 › 扩展**，勾选 Bilayer，允许访问要使用的网站，再刷新视频页。

如果旧版的 Safari App 标识不同，升级后需要重新启用扩展并填写 AI 服务凭证。

### Chrome / Edge

在 Chrome / Edge 111 及以上（或其他基于 Chromium 的浏览器）可直接前往 [Chrome Web Store](https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj) 或 [Microsoft Edge 外接程序商店](https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm) 一键安装。如需从源码构建 Chrome 或 Edge 扩展，详见[从源码编译](#从源码编译)。

### Firefox

在 Firefox 140 及以上可直接前往 [Firefox Add-ons（AMO）](https://addons.mozilla.org/firefox/addon/bilayer/) 一键安装。如需本地编译并临时载入未签名构建，详见[从源码编译](#从源码编译)。

## 开始使用

1. **欢迎页。** 先选**界面语言**，再用**我的语言**设置第二字幕和默认 AI 翻译目标。第二步在站点列表中选择要使用的网站。使用 TED 或 Vimeo 时，在对应行点「授权并启用」，然后刷新视频页。AI 服务可稍后连接。
2. **观看。** 在支持的站点打开视频，照常打开字幕，再从播放器中的 Bilayer 选项选择第二字幕。
3. **工具栏。** 点击工具栏的 Bilayer 图标，可以开关 Bilayer、在当前站点关闭它、查看当前页面状态，或打开设置。
4. **设置。** 在**设置 › 字幕**逐站管理开关。TED 和 Vimeo 默认关闭，停用后保留授权，也可逐站撤销权限。要在增强隐私模式的 YouTube 嵌入视频中使用，在 YouTube 下方一行点「授权」，再刷新网页。导入设置不会自动授予浏览器权限。

在 YouTube 上，**CC** 按钮或 **c** 键可显示或隐藏当前视频的 Bilayer 字幕。**字幕 › 标注读音**内置 IPADIC 候选词典并由 AI 按单句上下文消歧读音，假名只落在汉字词干上方。在字幕行上点右键，可复制第一行、第二行或两行。

## 设置 AI 翻译

AI 是可选的。不接入 AI 时，只要站点有你的语言的字幕，Bilayer 仍会显示。

1. 打开**设置 › AI 翻译**，添加服务。
2. 选择预设（**OpenAI、DeepSeek、OpenRouter、Groq、SiliconFlow**，或在本机运行的 **Ollama**），也可以选**自定义**，接入兼容 OpenAI Chat Completions 或 Responses API 的服务。
3. 如果服务需要 API 密钥，先填入密钥。选择模型，运行连接测试，然后保存。

Bilayer 没有付费方案，也没有自己的服务器。你使用的 AI 服务可能按用量收费，设置里提供公开的模型价格对比链接。自定义请求头和模型参数在**高级**里，具体行为见[开发者指南](docs/development_cn.md#功能详解)。

## 统一本片译名

开关在 AI 翻译共用默认中。**管理术语表**打开作品库；完整编辑页由设置页和播放页抽屉共用。

1. 在**设置 › AI 翻译**开启**按作品启用专有名词术语表**，分别授权所选来源。关闭后保留已保存词条；开启时撤销数据源权限，只暂停自动查询，已保存词条仍用于翻译。
2. 播放器状态行显示作品、条数或待确认候选。快速视图最多显示五条最近命中的词条；**编辑**、**新增词条**和**打开完整术语表**进入抽屉。最窄面板直接打开抽屉。
3. 搜索作品后，在标题、年份与简介对应的候选行点击**选择**，一步绑定。也可指定 QID 或创建本地术语表。YouTube、Bilibili 与 TED 每个视频单独绑定，Netflix 剧集按整部剧绑定，电影按单片绑定。
4. 完整编辑页支持语言对、搜索、类型与来源筛选、读音、逗号分隔别名及恢复自动值。未出现的自动名称默认折叠，自己添加的词条始终显示。删除后可在八秒内**撤销**；悬停或聚焦提示时暂停倒计时，提示消失后仍可从已删除组恢复。
5. 字幕右键选择**加入术语表…**可预填原文。编辑时暂停正在播放的视频；结束后，仅在用户未接管播放时恢复。换片与卸载不恢复旧视频。

用户修改始终优先，只影响之后的新翻译，不会自动付费重译已经显示或缓存的字幕。英文／罗马字名称帮助跨来源对齐演员与角色。在完整术语表里，可以接受或拒绝从字幕推断出的名称。接受后存为作品用户词条，拒绝不改变已有词条。

## 外观

![外观设置与字幕预览](docs/screenshots/appearance-zh.png)

*外观设置页面，支持独立预览与微调两行字幕位置。*

打开**设置 › 外观**，或将鼠标悬停在字幕上点击铅笔按钮。拖动调整位置，四角调整字号，侧边调整宽度。松开鼠标后，新的样式会应用到所有支持的站点。点击**完成**或按 `Escape` 退出，同样支持键盘微调与可撤销重置。

## 隐私

Bilayer 扩展本体没有自有后台、账户系统或遥测。高开销与外部数据源功能全部默认关闭。

| 项目 | 默认行为 | 外发边界 |
| :--- | :--- | :--- |
| **API 密钥与请求头** | 存于 `browser.storage.local`（未加密），后台独占读取 | 仅发给你配置的 AI 服务；内容脚本与视频页面无法访问。 |
| **译文缓存策略** | 默认本机 IndexedDB（未加密，256 MiB LRU，可随时切回会话内存） | 译文仅留本机，按作品与字幕文本哈希内容寻址；不按天数过期，随时可按视频或全部清除。 |
| **术语表与剧情背景** | 默认关闭，需单独授予域名权限 | 公共数据源仅接收作品标识、标题与语言代码，不收字幕正文或 AI 密钥。 |
| **诊断与排障导出** | 完整报文记录默认关闭 | 默认导出仅含白名单脱敏元数据；原始导出需二次确认且仅供本机排查。 |
| **隐私与无痕窗口** | 不支持，fail-closed | 仅展示一次提示，不读取存储、不发请求、不写缓存或诊断。 |

完整隐私说明：

- 授权并启用 TED 后，Bilayer 从 `hls.ted.com` 获取播放清单和字幕片段；从站内其他页面进入演讲时，还会从 `www.ted.com` 读取这场演讲的公开页面。请求均不带凭据且拒绝重定向。
- YouTube 和 Vimeo 嵌入播放器均无需授权外层网页。Bilayer 不会把 Vimeo 或 YouTube 嵌入播放器的字幕发送到 AI 服务，包含 YouTube 增强隐私模式。
- Bilayer 将选中的字幕及设置指定的相邻字幕发给你配置的 AI 服务。开启术语表后，翻译请求还会包含当前字幕块及其上下文中命中的术语。后台会向该服务发送保存的 API 密钥和自定义请求头。API 密钥保存在本机，**未加密**。Bilayer 不收集遥测数据，也没有账户后台。
- 按作品专有名词术语表**默认关闭**。开启并授予可选域名权限后，Bilayer 向已授权的 `www.wikidata.org`、`query.wikidata.org`、`api.tvmaze.com` 和 `graphql.anilist.co` 发送作品或实体标识、标题或搜索词，以及原语言和目标语言代码，不向这些站点发送字幕正文、API 密钥或账户信息。
- **TMDB 可选：** 由用户自行提供密钥并单独授权 `api.themoviedb.org`，不配置或不授权时跳过。只有 TMDB 请求使用该密钥。密钥仅留扩展后台的本地存储，未加密，不进入内容脚本、视频页面、设置备份或诊断导出。TMDB 只接收作品元数据，不接收字幕正文或 AI 服务凭证。
- **字幕推断默认关闭。** 主动开启后，会把必要的原文和桥接名额外发送给已配置的 AI 服务，可能产生输入与输出 token 费用。证据类型、计数、置信等级、媒体与字幕位置只存在本地；候选缓存、后台日志和诊断不保存证据字幕片段。这不改变下文单独说明的字幕缓存与原始报文记录规则。
- **剧情背景另设默认关闭的开关。** 开启后，把 Netflix 页面元数据、TMDB 或 TVmaze 提供的作品总简介或上一集简介，最多 600 字符，仅发送给已配置的 AI 服务，可能增加输入 token 费用。不取后续集数，获取不到简介不影响翻译，术语表与诊断不展示剧情正文。
- 翻译请求、连接测试和日语注音可能收费。缺少目标语言译名时，可能向同一 AI 服务另发名称补译请求，也可能产生费用。本机服务转发到云端时同样可能收费，实际费用请以服务商账单为准。
- **译文**默认以**未加密方式**保存在当前浏览器的 IndexedDB 中，重看时无需重新翻译。译文按作品和字幕内容寻址（文本哈希 + 出现序号），仅按容量 LRU 淘汰（默认 256 MiB，`0` 表示不限）。连接首个服务时可关闭此开关，也可随时切回当前会话或按视频／全部清除。
- **术语表数据**独立于翻译缓存的保留设置存于本地。所有查询均成功且无候选时，自动查询结果缓存 24 小时，手动搜索不受限。自动数据按来源缓存 30 天，过期后在启用功能并使用该作品术语表时刷新，不定时后台刷新。刷新保留用户修改和已保存的模型译名，关闭功能不会清除词条。修改仅影响之后的新翻译，已经显示或缓存的字幕保持不变。
- **翻译状态**在本机保留最多七天的请求摘要。完整报文记录默认关闭，只有在**高级诊断**中主动开启后才会记录。原始记录未加密，可能包含字幕正文、API 密钥和自定义请求头。分享时请选择**导出脱敏排障报告**，导出完整记录需要确认，仅供本机排查。
- **AI 翻译**按服务和模型保留近七天的本机活动统计。服务返回 token 用量时，统计中也会显示。这些是用量统计，不是账单。
- 可以在**关于**备份设置。备份包含 AI 服务地址、模型与参数，不含 API 密钥、自定义请求头值和 TMDB 密钥。术语表只备份开关和来源选择，不包含作品绑定和词条。导入备份不会覆盖本机已有服务，也不会授予域名权限；原本使用密钥的服务会标为「待填密钥」，补填并保存时再申请权限。
- **项目官网统计：** 独立于零遥测的扩展本体，项目官网（https://bilayer.chinnsenn.com/）加载 VibeFriends 脚本用于基础页面访问统计；浏览器扩展本身永不加载或连接该服务。

存储细节、信任边界与私密漏洞报告方式见 [PRIVACY.md](PRIVACY.md)、[安全政策](SECURITY.md)、[架构文档](docs/architecture.md)和[开发者指南](docs/development_cn.md#隐私与存储细节)。

## 已知限制

Bilayer 仍是 beta 版。目前实站测试以 Safari 最完整，Chrome 经过维护者手动检查，Firefox 主要用合成页面测试。已修复问题和尚未实站验证的项目见 [BETA_cn.md](BETA_cn.md)，测试结果见[实站验收记录](docs/live-site-acceptance.md)和[浏览器状态表](docs/development_cn.md#浏览器状态与实测范围)。

## 从源码编译

需要准备：

- Node.js 22.x（最低 22.12）、24.x，或 26 及以上
- 系统 `zip`，用于打包 Chrome、Edge 与 Firefox 版
- 装有完整 Xcode 的 Mac，用于构建 Safari App

```sh
git clone https://github.com/chinnsenn/bilayer.git
cd bilayer
npm ci
```

### Chrome

```sh
npm run package:chrome
```

打开 `chrome://extensions`，启用**开发者模式**，选择**加载已解压的扩展程序**，然后选中 `build/chrome-extension/`。

### Edge

```sh
npm run package:edge
```

打开 `edge://extensions`，启用**开发人员模式**，选择**加载解压缩的扩展**，然后选中 `build/edge-extension/`。

### Firefox

```sh
npm run package:firefox
```

打开 `about:debugging#/runtime/this-firefox`，选择**临时载入附加组件**，然后选中 `dist/Bilayer-<version>-build.<YYYYMMDD.HHmm>-firefox.xpi`。Firefox 关闭时会移除临时安装的扩展。

### Safari

```sh
npm run package:safari
```

这会在 `dist/` 生成 ad-hoc 签名的 DMG，不会自动挂载或安装。打开 DMG，把 Bilayer 拖进「应用程序」，再按 [Safari 安装步骤](#safarimac)操作。

### 官网预览（可选）

```sh
npm run site:dev    # 本地预览 http://127.0.0.1:5175/
npm run site:build  # 产出构建包至 site/dist/
```

提交 PR 前请运行 `npm run typecheck && npm run check && npm test`。完整命令、UI 预览检查、Safari 签名与验收细节见[开发者指南](docs/development_cn.md)。

## 帮助与参与

- **问题与缺陷反馈：** 在本仓库[提交 issue](https://github.com/chinnsenn/bilayer/issues)，附上浏览器与 Bilayer 版本和复现步骤。提交前请先看[已知限制](#已知限制)。如需分享诊断，请只附脱敏排障报告。
- **讨论与交流：** 使用技巧、模型配置与功能建议欢迎前往 [GitHub Discussions](https://github.com/chinnsenn/bilayer/discussions)。
- **安全问题：** 请按 [SECURITY.md](SECURITY.md) 的说明私下报告。
- **开发文档：** [开发者指南](docs/development_cn.md)、[架构文档](docs/architecture.md)、[CONTRIBUTING.md](CONTRIBUTING.md)、[分发指南](docs/distribution.md)和[更新记录](CHANGELOG.md)。
- 项目空间遵循[行为准则](CODE_OF_CONDUCT.md)。

## 许可与致谢

项目采用 [MIT 许可](LICENSE)。署名详情见 [NOTICE](NOTICE) 与[第三方许可说明](docs/third-party-licenses_cn.md)。

作品术语表使用 [TVmaze](https://www.tvmaze.com/) 演职员数据及其改编名称（[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)）、受 API 条款约束的 [AniList](https://anilist.co/) 和使用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 的 [Wikidata](https://www.wikidata.org/)。使用可选的 [TMDB](https://www.themoviedb.org/) 时，须展示标志与固定声明「This product uses the TMDB API but is not endorsed or certified by TMDB.」。TMDB 按非商用条款使用，商用前须取得授权。设置与关于页按来源署名，各数据源仍遵守自己的条款。包括 IPADIC 派生词典在内的随包组件，其许可说明可在**关于 › 第三方软件许可说明**或[随包声明源文件](extension/src/settings/third-party-notices.html)查看。

字幕翻译约束参考 Immersive Translate，诊断页 JSON 查看器的交互参考了「fx」。二者是设计参考，不含代码拷贝。
