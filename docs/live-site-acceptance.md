# 实站验收记录

## 2026-12-11 · Issue #2 与 #7

环境为 macOS 26.6.2 arm64。实站样本用的是基于 `b0cee72` 加本轮菜单及预览修复的工作树构建 `0.2.0+20261211.1441.b0cee72`。禁用按钮样式修复后重建三端，Chrome 构建名为 `0.2.0+20261211.1455.b0cee72`。两个构建使用相同的原生菜单实现。

### 自动化门禁

用 Chrome 158.0.8127.109 跑完整 UI Verify，57 项通过。结果覆盖中英暗色对比度、引导卡 K1 至 K5 和浅深主题禁用按钮外观。此次本地运行复用同一工作树的预览服务。三端 WXT 构建与 `npm run check` 通过。定向运行时 99 项通过，覆盖原生菜单、CC 回退、双块预取与 429 取消同批请求。主题对比度 72 项通过。

### S6 与原生入口实测

- **Chrome 158.0.8127.109 · YouTube。** 分别用英文、简中和日语独立配置打开 `jNQXAC9IVRw`。三种界面都能从齿轮进入字幕面板，各显示一个 Bilayer 入口并隐藏原生 Off。鼠标打开时焦点落在返回按钮。用 Enter 打开，用 Space 选中第二字幕 Off，`aria-checked` 从 `false` 变为 `true`。返回按钮及 Esc 都将焦点交还入口。CC 位按 Space 后 `aria-pressed` 从 `true` 变为 `false`。 [样片](https://www.youtube.com/watch?v=jNQXAC9IVRw)
- **Chrome 158.0.8127.109 · Bilibili。** 同一浏览器配置在装载扩展前后打开 `BV1Gf4y1y7wc`。原生菜单的 263 个元素在标签、类和遍历顺序上相同，轨道文案一致。装载扩展后悬停可见原生菜单。用 Enter 打开 glyph 精简面板，用 Esc 关闭并回到 glyph，`aria-expanded` 从 `true` 变为 `false`。 [样片](https://www.bilibili.com/video/BV1Gf4y1y7wc/)
- **Firefox 161.0。** 临装当前构建后，两站均出现 Bilayer 播放器控件。YouTube 日语根菜单有原生字幕行，点击后只观测到无标题、无菜单项的空面板结构，未能验证注入。Bilibili 仅确认 glyph 可见。
- **Safari 26.6.2。** 已安装的签名构建 `0.2.0+20261210.0917.b0cee72` 可在日语 YouTube 播放页显示 Bilayer CC 控件的可访问性节点。当前构建仍待装载并验收。

本机截图在 `/tmp/bilayer-d1-d2-evidence/`。Chrome 三语子菜单截图为 `chrome-youtube-en-submenu.png`、`chrome-youtube-zh-CN-submenu.png`、`chrome-youtube-ja-submenu.png`。Bilibili 原生面板截图为 `chrome-bilibili-native.png`。Firefox 未完成样本为 `firefox-youtube-ja.png`。

### 其余验收

- **S1、S5。** Chrome 独立配置访问 Netflix 时未进入播放页。Netflix 冷恢复和签名 Safari 的原生诊断保存交接待实测。
- **S2 至 S4。** AI 注音、真实 IndexedDB 缓存、后台回收、凭证轮换和撤权待实测。双块在途时的 seek、换片及 429 应纳入 S2 或 S3。Firefox 优先复核 S3 和 S4。
- **S6。** VoiceOver 播报、隐私窗口零写入、200% 浏览器缩放及实站 glyph 回退待实测。Chrome 独立隐私上下文未观测到 Bilayer 隐私告知，本轮未验证隐私隔离。

## 2026-12-12 · Issue #2 的 Chrome S2 至 S4 补验

macOS 26.6.2 arm64，Chrome 158.0.8127.109，`dev` 提交 `6b38b9a`，扩展构建 `0.2.0+20261211.2335.6b38b9a`。用独立 Chrome 配置加载生产扩展，仅授权 `127.0.0.1`。回环 Provider 使用假凭证，可控制流式分片、401、429 和响应时序。可控页面提供合成日语字幕与原生播放器接口，生产扩展负责读轨、派发、渲染、持久化与撤权。Safari 沿用已安装版本。

- **S2 · 注音。** 两个翻译块占用共享槽约 32.9 秒后，注音继续请求并渲染 `<ruby>`。401 与 429 的注音诊断分别记录 `auth` 与 `rate_limit`，两次均可见原字幕。纯假名与无配置服务样本未访问上游。修正假 Key、切换模型、清本片及清全部后均观测到新注音。旧模型在途请求中止，停止正在请求的 worker 后重载恢复注音。同页换片中止旧请求，新片未显示旧注音。另一次整页导航中的旧 HTTP 请求自行完成，新页仍未显示旧注音。
- **S3 · 缓存。** `session` 模式原生 IndexedDB 的 `cues` 为 0 行，停止 worker 后重开会重新请求。`local` 模式写入 121 行，停止 worker 后重开恢复译文，未发上游请求。同为日语的人工轨与 ASR 轨各用独立译文，切回人工轨复用原结果，新增上游请求为 0。初次清本片测试发现清理通知未到播放器；修复后的复验见下文。
- **S4 · 调度与权限。** 两个可控播放标签下，第一标签占满后台派发槽，第二标签的待发请求零上游。轮换假 Key 与自定义头并换片后，新增请求使用新值，旧片和旧凭证请求均为 0。Chrome DNR 仅在目标端点收到测试 User-Agent，同源 `/health` 保留浏览器 User-Agent。`Retry-After: 3` 下同页另一块被取消，约 3.02 秒后重新派发。双块在途时 seek 中止两块，随后渲染新播放位置的译文。撤回 `127.0.0.1` 权限后，探测返回 `permission_denied`，新播放请求为 0。
- **实站边界。** 隔离 Chrome 播放了 YouTube 样片 `jNQXAC9IVRw`、`8KkKuTCFvzI`、`UF8uR6Z6KLc`。三片共观测到四次 `timedtext` XHR，均为 HTTP 200、正文 0 字节，扩展报 `body_unreadable`。Bilibili 样片 `BV1Gf4y1y7wc` 可播放，扩展显示没有可用字幕。两站样片均未进入 mock 翻译链路，YouTube 与 Bilibili 实站双标签并发仍待核验。

### S3 清本片复验

Chrome 158.0.8127.109，基于 `6b38b9a` 加清理通知修复的工作树构建 `0.2.0+20261212.0000.6b38b9a`。两条流式请求在途且旧译文已写入时，经设置页的清库与后台转发路径执行清本片。播放器应答成功，mock Provider 观测到两条旧 HTTP 流均中止。IndexedDB 中旧译文为 0 行，新请求写入 90 行，新译文重新上屏。

[Issue #2 冒烟清单](https://github.com/chinnsenn/bilayer/issues/2#issuecomment-7449668105) · [Issue #7 原生菜单](https://github.com/chinnsenn/bilayer/issues/7)

## 2026-12-12 · Issue #2 的 Chrome 隐私与诊断导出补验

macOS 26.6.2 arm64，Chrome 158.0.8127.109，扩展构建 `0.2.0+20261212.0124.6b38b9a`。独立临时配置使用合成字幕页与本机 mock Provider；密钥、请求头和字幕均为合成值。

- **S6 · 隐私窗口。** 普通标签返回站点授权成功；隐私标签返回 `private_window`。以创建隐私标签前的 storage 快照为基线，探测后变更键为空，扩展存储未被隐私操作修改。
- **诊断导出。** 默认文件标记 `shareable`；合成 API Key、自定义头与字幕哨兵均未出现，批次标识为匿名摘要。原始导出先显示确认对话框，文件标记 `raw` 且包含合成诊断正文；两种导出文件名不同。关闭新诊断采集后，原有记录仍可导出。

本验收仅覆盖 Chrome 隔离配置与 mock 服务；不代表 Safari 原生保存面板或公开真实站点字幕链路已验证。

## 2026-12-12 · Issue #32 的当前播放状态

独立 Chrome 158.0.8127.109 使用合成 YouTube 字幕页和回环 Provider。流式请求等待期间，「当前播放」显示 AI 翻译、当前字幕等待和 1 个在途块，Provider 收到 1 次请求。Provider 返回 HTTP 429 与 `Retry-After: 5` 后，构建 `0.2.0+20261212.0335.284d665` 显示 0 个在途块、本地化限流原因和恢复倒计时。无活动播放的 405px 抽屉无横向溢出，请求历史初始收起。

## 2026-12-12 · Issue #7 Firefox 日语菜单复验

Firefox 162.0，macOS 26.6.2 arm64；临时加载当前 `.output/firefox-mv3`（dev 构建 `284d665`）。YouTube 样片 `jNQXAC9IVRw` 使用 `hl=ja`。

- 未加载 Bilayer 时，原生根菜单有「字幕」行；选中后子面板标题为「字幕」，包含 Off、德语、英语和自动翻译。
- 加载 Bilayer 后，原生行仍在，Bilayer 第二字幕入口注入在原生「自动翻译」后。激活入口后 DOM 中出现可见的 `Bilayer second subtitle` 子面板，含 Off、Auto、Native、AI、服务连接、匹配轨道和返回项；焦点在返回按钮。
- GeckoDriver 的 headless 截图没有呈现菜单覆盖层；根菜单与字幕面板由页面 DOM 点击打开。进入 Bilayer 子菜单后，Tab 将焦点从返回按钮移到 Off，Enter 选中 Off 且 `aria-checked` 变为 `true`。这只证明浏览器 DOM / 键盘事件，不代表真实鼠标或 VoiceOver 通过。旧 Firefox 161 空面板截图仍缺打开后的 DOM。

有界面的 Firefox 162 同样在该日语样片注入入口。WebDriver 指针坐标点击打开 Bilayer 子菜单并选中 Off，`aria-checked` 变为 `true`。另一次打开时，Bilayer 入口底边超出 YouTube 面板底边约 46 px，元素点击未能将它滚入可点击范围。尚未确认该裁切情形能用滚轮恢复。

### 入口裁切与回退复验

Firefox 162.0 的同一日语样片通过鼠标打开齿轮、字幕和 Bilayer 子菜单。Tab 到 Off，Enter 选中，Escape 返回入口。

- 在隔离标签加样式将原生字幕面板限高到 165 px。基线 `6f21db9` 的入口底部被裁掉约 51 px。修复包滚动字幕面板约 51 px，露出整行，鼠标打开子菜单成功。
- 在另一次普通实站流程中移除宿主菜单的类名，模拟 DOM 改版。控制栏按钮从显示开关切换为「Open Bilayer subtitle settings」。鼠标打开精简菜单，Escape 关闭并归焦。重载后恢复显示开关。

回退证据来自主动触发的结构变化。自然触发回退、三站读屏验收和 Safari 当前构建仍待核验。
