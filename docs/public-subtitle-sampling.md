# 公开字幕取样与扩站判断

2026-12-28，日本时间。对应 [#7](https://github.com/chinnsenn/bilayer/issues/7) 的公开内容调查。本次使用匿名请求，不带会员凭证。样本只代表本次访问条件。

## B 站番剧

[番剧索引](https://api.bilibili.com/pgc/season/index/result?season_type=1&pagesize=30&page=1&order=2&sort=0&type=1) 结果的前 20 季各取一集。按表内季号重放时，先读 `/pgc/view/web/season?season_id=…`，取首条同时有 aid 和 cid 的分集，再查 `/x/player/v2?aid=…&cid=…`。两个接口的主机均为 `api.bilibili.com`。动态榜单会变，复核以表内分集 ID 为准。

**20 次播放器接口请求均返回 HTTP 200、业务码 0，字幕列表全部为空。** 18 季有非零地区限制字段。另两季的目录标有大会员，所选分集无会员标记。两者均不足以确认正常播放后有无字幕。没有逐帧核验画面，硬字幕均为未知。

| 作品 | 季号 | 分集 ID | area_limit | 目录 / 分集标记 | 文本轨 | 硬字幕 |
|---|---:|---:|---:|---|---:|---|
| [全职猎人](https://www.bilibili.com/bangumi/play/ss877) | 877 | 15660 | 316 | — / — | 0 | 未知 |
| [乌龙派出所](https://www.bilibili.com/bangumi/play/ss2299) | 2299 | 51558 | 316 | — / — | 0 | 未知 |
| [越狱兔 第1季](https://www.bilibili.com/bangumi/play/ss2033) | 2033 | 416533 | 316 | — / — | 0 | 未知 |
| [我们仍未知道那天所看见的花的名字。](https://www.bilibili.com/bangumi/play/ss835) | 835 | 15014 | 0 | 大会员 / — | 0 | 未知 |
| [邻座的怪同学](https://www.bilibili.com/bangumi/play/ss688) | 688 | 12514 | 316 | — / — | 0 | 未知 |
| [关于完全听不懂老公在说什么的事 第一季](https://www.bilibili.com/bangumi/play/ss1530) | 1530 | 28675 | 316 | — / — | 0 | 未知 |
| [Re：从零开始休息时间](https://www.bilibili.com/bangumi/play/ss4026) | 4026 | 88268 | 316 | — / — | 0 | 未知 |
| [笨蛋，测验，召唤兽](https://www.bilibili.com/bangumi/play/ss842) | 842 | 15150 | 316 | — / — | 0 | 未知 |
| [鬼灯的冷彻](https://www.bilibili.com/bangumi/play/ss3440) | 3440 | 85156 | 0 | 大会员 / — | 0 | 未知 |
| [OVERLORD Ⅲ SP](https://www.bilibili.com/bangumi/play/ss25131) | 25131 | 237166 | 316 | — / — | 0 | 未知 |
| [笨蛋，测验，召唤兽2](https://www.bilibili.com/bangumi/play/ss843) | 843 | 15162 | 316 | — / — | 0 | 未知 |
| [野良神 ARAGOTO OAD](https://www.bilibili.com/bangumi/play/ss3420) | 3420 | 84998 | 316 | — / — | 0 | 未知 |
| [零之使魔F](https://www.bilibili.com/bangumi/play/ss821) | 821 | 14809 | 316 | — / — | 0 | 未知 |
| [零之使魔](https://www.bilibili.com/bangumi/play/ss818) | 818 | 14754 | 316 | — / — | 0 | 未知 |
| [Charlotte SP](https://www.bilibili.com/bangumi/play/ss3429) | 3429 | 85063 | 316 | — / — | 0 | 未知 |
| [次元发电机](https://www.bilibili.com/bangumi/play/ss26390) | 26390 | 261421 | 316 | 独家 / — | 0 | 未知 |
| [干物妹！小埋 OVA](https://www.bilibili.com/bangumi/play/ss3421) | 3421 | 84999 | 316 | — / — | 0 | 未知 |
| [零之使魔 双月骑士](https://www.bilibili.com/bangumi/play/ss819) | 819 | 14767 | 316 | — / — | 0 | 未知 |
| [第一神拳](https://www.bilibili.com/bangumi/play/ss500) | 500 | 9385 | 316 | — / — | 0 | 未知 |
| [麻辣教师GTO](https://www.bilibili.com/bangumi/play/ss2238) | 2238 | 49887 | 316 | — / — | 0 | 未知 |

暂缓把番剧写入支持列表。下次用能正常播放的分集，分别记录原生字幕菜单、播放器文本轨、画面内文字。若播放受限，单列受限原因，不纳入可播放样本的覆盖率。

## 课程和其他播放器

| 样本 | 观察 | 下一步 |
|---|---|---|
| [MIT OCW 线性代数](https://ocw.mit.edu/courses/18-06sc-linear-algebra-fall-2011/resources/the-geometry-of-linear-equations/) | 页面包含 YouTube 嵌入 J7DzL2_Na80 和独立的[英文 VTT](https://ocw.mit.edu/courses/18-06sc-linear-algebra-fall-2011/97f5a4d9abaf503493b295487f5d1e99_J7DzL2_Na80.vtt)，638 个时间区间 | 父页轨道与跨域播放器分开验收。只授权 YouTube 帧时不可假定能读父页 |
| [Vimeo 146022717](https://player.vimeo.com/video/146022717) | 独立播放器与跨站嵌入播放器均能启播。跳至 54.3 秒后，分别在 54.47 秒与 55.54 秒看到英语自动字幕。两处均能点击 Bilayer 打开精简面板 | 两处停用站点后均移除 Bilayer 按钮和字幕层，恢复原生 CC 控件。此片只有英语轨 |
| [Vimeo 672902045](https://player.vimeo.com/video/672902045) | 第二位发布者的影片能启播，有英语轨。Bilayer 接管时隐藏原生字幕，停用后恢复 | 已复核跨发布者的控件交接，双轨同屏另验 |
| [Vimeo 76979871](https://player.vimeo.com/video/76979871) | Chromium、Firefox、WebKit 均可离屏读取英、德、西、法四轨，原播放器轨道保持关闭。每轨 14 个 WebVTT 时间区间，5.237 至 50.646 秒 | 播放器提示 Rights issue，无扩展时同样受限。嵌入页报错时 Bilayer 已让出控件，不计入双轨播放验收 |
| [Vimeo 22439234](https://player.vimeo.com/video/22439234/config) | 配置返回 403 | 访问受限，字幕未知 |
| [Coursera 课程目录](https://www.coursera.org/learn/machine-learning) | 目录 200，[机器学习](https://www.coursera.org/learn/machine-learning/lecture/RKFpn/welcome-to-machine-learning)和[学习方法](https://www.coursera.org/learn/learning-how-to-learn/lecture/75EsD/introduction-to-the-course)两个课时 URL 均为 404 | 更换当前能播放的课时入口，不能从 404 推断订阅门槛 |
| [Udemy Python](https://www.udemy.com/course/pythonforbeginners/) | 课程入口返回 403 | 未进入播放器，字幕未知 |

## 证据口径

- Vimeo 完整扩展仅在隔离的 Chrome for Testing 中验证。测试副本预授予 `player.vimeo.com` 权限，未授权嵌入播放器的外层网页。正式包仍按需授权。
- 三内核对照只覆盖字幕读取。浏览器授权弹窗、安装后的 Safari 扩展、付费 AI 服务及私密影片均未实测。
- 有效文本轨需要读到字幕正文并解析出非空时间区间。只有语言列表或网页可达时，单列为待验证。
- 同一媒体 ID 只计一次。播放器内置轨、父页字幕与视频内文字分别统计。
- 公开取样只保留固定样本入口与统计。字幕正文、临时签名链接和账号信息不入库。
