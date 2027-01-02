# 隐式不变量的证明与重放

模块分母见 `invariant-catalog.md`。P 为附带前提的源码证明，E 为固定有限域的真实导出验证，S 为固定种子抽样。B01–B05 保留原始反例输入，但在当前生产路径成为默认回归规约；B06 保留已修复注音回归。CLI 和 Vitest 共用重放与独立判据，不执行或伪造历史基线。IndexedDB、WebExtension、Vue host、播放器 DOM 与 HTTP 字节流各有独立环境边界。

## 通用证明

**P01 字幕索引、保守剪枝与窗口复用。** 假定时间线稠密，端点和查询为有限 `Number`，所用时长差有限，二分范围（含补齐）小于 `2³²`。`snapshotTimeline` 复制并冻结 cue 和新数组，同源对象复用同一副本。`subtitleStore.load` 的直接 cue 与下载解析分支均交付登记快照，缓存命中保留身份。Bilibili 人工入口在快照之前按起点稳定排序，不改边界、正文和同起点次序；B01 经真实解析、归一化、加载和 overlay 验证该入口，而不是修改原始报文。

1. **首匹配。** `startBound` 要求 start 非降，返回对应下/上界。结束树各节点保存 max end，乱序起止树另保存 min start；无匹配的索引段和子树被排除，左侧先搜索，叶内保持原序。`firstCueAt` 短轨和未登记输入线性读取当前 cue；长乱序快照使用起止树，有序但 end 非单调时先截去未来起点，再寻找首个合格 end。起止都非降时二分 end 后核验 start。开放端点缓存仅在前进且旧 cue 尚未结束时复用。结果为 `start≤t≤end` 或 `start≤t<end` 的首个原序号。E29 覆盖短/长、开/闭和乱序路径。
2. **完整有序窗口。** 记 `D=max(0,fl(end−start))`、`F=fl(t−D)`、`S=max(|t|,D,MIN_VALUE/EPSILON)`。实际起点剪枝为 `L=fl(F−4·EPSILON·S)`。两次差值的舍入误差由该操作数尺度的余量覆盖；subnormal 最小尺度也有余量。`L` 比未经放宽的 `F` 保守，最终仍按实际 start/end 判定；不以放宽后的下界代替闭区间判据。有序轨的线性分支和结束树均枚举 `start≤U ∧ end≥t`，其中活动 `U=t`，前瞻 `U=t+lead` 沿用 JS 计算值。B05 保留 `[0.3,1]` 的旧下界 `0.30000000000000004` 作为诊断值，但不再把它当合法拒绝条件；精确对照 `[0.25,1]` 与冷/热查询均显示 `current`。E36 无条件比较所有分数边界的线性 oracle。

   未登记数组仍分别在活动/前瞻首次查询捕获 starts 与 D，随后读取当前 cue。原地修改不更新捕获的边界，因此不满足上述不可变有序轨的完备性前提。绕过人工归一化入口的乱序渲染仍不在完整窗口证明内，不把这种直接数组调用等同于已修复 B01。E38 保留首次捕获与重新交付新数组的不同语义。
3. **活动窗复用。** 首帧仅在登记快照且全轨起点非降时收集实际闭区间成员、下一起点 N 与成员最早结束点 E。窗口从 q 复用到 `q≤t<N ∧ t≤E`，入选行尚未结束；未入选行已经结束或仍未开始。无浮点时长反推守卫，因此精确结束等号可复用，抵达新起点或回看必须重查。空窗也按相同起点界限复用。重新查询使用步骤 2 的保守剪枝。E01/E08/E36 分别核验有限域、树叶边界和 10,935 个历史节点；B05 另经生产解析与注音前瞻验证。
4. **已接受译文与注音。** 语境裁剪仍要求登记快照 `bounds.sorted && bounds.exactTimes`，端点与查询整数且绝对值不超过 `2⁵¹`。源窗口两端各保留指定数量的已接受语境，间隙只提供相邻注音行所需正文；其余输入投影完整的选定索引段。分数例保留已过期中间译文，使派生轨仍有正确前瞻与注音结果。译文缓存按来源数组、序号、版本和正文复用。E37 核验整数裁剪及重译/回看；B06 核验两个分数活动行送达注音，B05 核验单行分数在冷/热显示与注音上的闭区间边界。

**P02 块接受集是预期集合的单调子集。** `translationBlockContract.ts` 的 `createBlockState` 与 `reduceBlockState`。固定不可变 fence 和互异 ID 序列 `E`。初始 `A=[]`、`M=E`。不等 fence 的非活动事件、活动事件和失败分支均保持集合；接受分支只将 `E` 内且尚不在 `A` 的单个 ID 追加；终态完成与中断逐个按同一条件合并。每个修改分支重新以 `E.filter(id ∉ A)` 构造 `M`。对任意长度事件序列归纳得 `A⊆E`、`A` 无重且只增、`M=E\A` 且保留原序。终态吸收依赖调度器删除 flight。活动事件在 reducer 维持状态，在调度器校验 fence。E02 在有限事件字母表达到闭包。

**P03 选择 revision 在单次会话内严格单调。** `playbackSession.ts` 的 `reducePlaybackSession`。前提 revision 为有序的有限数、初始和输入 snapshot 在交付后不可变。空状态仅接受 `enter` 建会话，选轨事件无效。同 context 的 `selection` 仅在 revision 大于当前值时替换快照，其余分支不改快照。`enter` 同片同 context 保持对象，同片新 context 将 revision 重置为 `−1` 并清空 pending Off，换片从默认创建；`leave` 清除状态。归纳可得当前 epoch 内旧选轨无法覆盖新选轨，结论依赖生产者区分重新使用的 context/epoch。

**P04 清缓存后旧字幕 load 无法重新填充缓存或清除新 owner。** `subtitleStore.ts` 的 `createSubtitleStore`。前提 `generation` 自增仍精确区分旧值；清空后新 load 生成不同的 request 对象；adapter 依合同异步返回。清空使 `epoch!==generation`，同时 abort 旧 controller。两个写路径都要求同 epoch 且未 abort。旧请求 `finally` 只有当前 Map 项正是旧 request 才删除；新 request 的对象身份不同。两种旧/新完成顺序都保持性质。旧调用 Promise 仍可能返回正文，UI 层另由 `subtitleLoading.refresh` 的 load token/disposed 守卫约束。

**P05 单实例迁移发布版本之前完成数据迁移。** `storage_schema.ts:migrateStorage`。前提每个 `storage.set` 成功返回对应写入已提交，单迁移执行者，版本表覆盖输入至 target。无版本分支先 `await cleanupNativeDefault` 再写 target；已知版本分支第 `k` 轮先等待 `migrations[k−1]`，再写 `k+1`。若前一个 await 拒绝，后一个写入不可达；循环归纳给出前缀已完成。清理只在 `kind=native` 且非单字段对象时改写为 `{kind:"native"}`，再次执行无新增修改。读取、启动态默认值填充与另一个页面修改的事务性不在这个模型内。

**P06 顶层凭据隔离与导入 schema 闭合。** `settingsDefaults.ts:createContentSettings` 先从自产 defaults 析出 `providers`，随后仅用余下键读 `stored`。`settingsTransfer.ts:exportNonSecretSettings` 仅沿冻结白名单投影非秘密设置，并以 `exportSanitizedProvider` 将 `settings.providers` 严格投影为不含 `credential` 与自定义头值的脱敏元数据（仅附 `credentialRedacted` / `hadCustomHeaders` 布尔标记）；顶层仍不出现 `providers`，确保旧版扩展优先报告 `unsupported_version`。`parseAndValidateSettingsImport` 先深度递归拦截任何层级的机密字段，再按白名单与 `validateField` 校验；`sites` 容错跳过未知站点，`guidance` 缺失字段按默认值补全；任一核心校验失败提前返回无 settings 的错误对象。E04 运行内容脚本隔离、v2 脱敏投影及拒绝矩阵。这个结论约束数据路径；自由文案、越合同的嵌套普通字段和本地导入实际持久化分开处理，后者见 B02。

**P07 Dispatch lease 有界且至多释放一次。** `translation_dispatch_capacity.ts:createTranslationDispatchCapacity`。前提槽数归一后有限，`isCurrent` 为纯谓词，resolve 的用户回调在下一微任务，整数更新可精确表示。初始 `inUse=0`。唯一增量发生在 `inUse<slots` 且取到 waiter 之后；每个增量分配私有 `released=false`。唯一下降由该 lease 首次 `release` 带来，重复调用早返。`dispose` 令 `disposed=true` 并结算等待者为 null，随后无法增量。归纳得 `0≤inUse≤slots`，等于未释放 lease 数；处于 demand 状态时新 annotation 不能越过 gate。E03 穷举固定操作序列，对照独立队列 oracle。尚未证明一直 current 的 annotation 最终取得 lease。

**P08 SSE 有效前缀、注释次序与终态。** 完整合法 UTF-8 的流式 `TextDecoder` 保留未完成码点，拼接输出等于一次性解码。行状态 `(line,data,event,skipLf)` 按字符递推，CR 和后继 LF 合并为一次分界，帧在空行派发；BOM 仅在流首去除。E05 穷举合法样本分区。

畸形 chunk 的 fatal decode 失败时，解码器用保留的未完成 UTF-8 字节恢复逐个完整行，只递交首个坏行之前完成的行，不把后缀当正常 EOF 补帧。注释记录本批帧位置，`readStreamEvents` 在相应帧之前/之后派发 activity，再处理解码错误。已递交的完整帧不会因后续非法字节撤回，先出现的 `[DONE]` 等协议终态仍先结算。B03 保留原始 FF 字节后缀，覆盖每个单分割点、逐字节、多字节/BOM、三种换行、注释、截断 EOF 和坏字节后的伪有效帧。另经真实 block executor 与 local cache 确认 `bonjour` 已持久化，终态 `decode_failed` 保留缺失 ID，已接受消息与缓存行仍保留。结论限于已完成的有效前缀，不接受损坏行或断言所有畸形协议格式都等价。

**P09 逐行接受只接受一次且属于预期。** `translation_line_contract.ts:LineAccumulator`。前提 expected ID 互异，调用串行且 `getState()` 不提供内部 Map 写入口。唯一 `accepted.set` 由解析成功、期待集命中、未接受过、非空且未触发质量过滤五项 gate 支配。其他转移只累加拒绝计数。每次接受对 `Map` 添加一个新键，并将 `counts.accepted` 增一；扫描 expected 得到有序接受序列与缺失补集。对任意行数归纳成立。翻译语义与 JSON/文本的所有非正常输入分别待判定。

**P10 清空事务的发布与失败保留。** 假定同一 worker、同库 `META` 冲突事务按创建次序排他执行、generation 增量精确、`isCurrent` 不重入。Local cue 比较/写入同属 readwrite；session cue 的 readonly META 回调同步比较世代并写 Map。clear 在 readwrite 中删持久行并推进 META，`await complete` 成功后才 `forgetSessionCues`。宿主在完成事件后的 Promise 微任务先于后续冲突事务的请求回调，故先完成的 clear 在旧提交读世代前完成 Map 删除；先创建的提交则先写，随后 clear 删除。E31 固定两个创建次序、两个模式和三个清空范围，不把 API 调用次序等同于事务创建次序。

clear 在 META 写时 abort，持久行/世代由事务回滚，成功后的 Map 删除不可达。B04 在两个模式和三个范围注入实际 abort，检查本片、异片正文和两片世代，并以成功 clear、旧 lease 拒绝和失败后重写作对照。因此 clear 的失败保留在此模型内成立。该证明不声称 session cue 写入本身在 readonly 事务 abort 时回滚，也不推出无锁 session 读取的全历史线性化。真实 IndexedDB 调度与 worker 重启仍是宿主义务。

**P11 来源时间线在符号零商域上的 SHA 前编码可逆。** `translationCacheKey.ts:translationSourceTimelineKey`。前提有序稠密 cue 序列，起止值为安全整数，正文为 JS 字符串。定义两个时间点 `===` 才等价，正文逐 UTF-16 码元等价，数组逐项等价，另忽略 cue 的附加字段。因 JSON 将 `-0` 写成 `0`，先以 `x===0 ? 0 : x` 选正规代表。JSON 数字在其余整数上 round-trip，JSON 字符串反转义恢复全部码元，数组保序且分隔符可逆。相同序列化 ⇒ 解码回相同正规代表 ⇒ 原输入按所定义关系等价。反向来自正规代表的确定性序列化。E30 穷举有符号零及整数边界对照，S01 采样核验单点改动。`Object.is` 会区分这两个零，SHA-256 是压缩映射，这两项均超出上述可逆声明。

**P12 普通 JSON 诊断记录的总字节预算。** `translation_block_record.ts:boundBlockRecord`。前提记录值为无自定义序列化的普通稠密 JSON 树，遍历深度在 JS 栈范围内。已在界内直接返回。其余记录将 `truncated` 设为 true；令 `B₀=limit−size(将所有值字符串改成空串)`，若为负则抛出。每个叶字符串选择一个 JSON 编码成本 `c=size(prefix)−2≤B` 的前缀，然后将预算 `B←B−c`。选择函数从空前缀可行点出发，仅在实际成本检查成功后更新 `low`，结束对高代理的归整与检查一致。字符串的贡献与其结构和别的叶值独立，重建时总成本 `limit−B₀+Σc≤limit`，归纳覆盖任意叶数量。证明约束上界，不主张字节预算使用最大化，也不覆盖诊断内容脱敏。

**P13 模型发现的迟到正常回包不更新当前草稿。** `ui/src/settings/services/useModelDiscovery.ts:run/reset`。前提每次 generation 增量可精确区分，`listModels` 返回结果或仍悬挂。发起 `run` 先截取加一后的 generation；`reset` 和任何其他 `run` 再加一。await 的续体仅在捕获的 token 等于当前 generation 时修改状态，所以任意次重置或新请求后的旧正常回包无副作用。reject 与取消网络的活性不由此性质保证。

**P14 下一页不拼入另一诊断版本。** `ui/src/settings/usage/paging.ts:applyQueryOutcome`。前提结果 generation/version 由后台正确提供。若 `nextPage` 且成功结果与当前值任一不等，第一分支立即返回 stale 与清空分页；普通错误保持原状态。只有成功且未被拒绝才执行 `[...state.summaries,...records]`，因此执行拼接蕴含双方 generation/version 均相等。轻量刷新分页连续性、后端快照保留是另外的性质。

**P15 确认导入的单次提交与 UI 发布。** 前提单次 `storage.local.set` 的成功回调对应整份 patch 已持久化，失败回调 `lastError` 对应未提交，且外部更新按独立 storage 事件交付。后台将 `importSettings` 与服务操作放在同一队列；在执行时读取本机 providers、剔除不存在/空服务 ID，并只将服务选择与普通字段合为一次 set。前置校验拒绝整份非法 patch，空的有效 update 无写入。失败回调令 handler 拒绝，真实 router 回报 `storage_unavailable`；UI store 不乐观发布导入值，只合并成功结果中未被外部事件替代的字段。真实卡片失败时保留 pendingImport、确认框与重试入口，成功后清除。B02 在实际 worker set 的首个回调注入 lastError，校验失败命中、持久全量与 store 不变、确认框错误/可重试，再以同一输入成功重试作对照；独立服务选择另核验 `unsaved→saved`。并发外部事件和宿主中断仍不由这一有限重放证明。

## 有限域与取样

- **E01** 真实 renderer。时间点 `−1..5`，全部长 0..3、起点非降的序列，cue 起点 `0..3`、终点最大 `4` 且大于起点。等起点的排列不去重。使用线性 oracle。
- **E02** 真实块 reducer。两个期待 ID、一个未知 ID，五组 fence，单行接受/心跳/失败及长度 `0..2` 的所有接受列表（允许重复和未知）。从初态求可达闭包。模型忽略终态后的转移，因为生产 scheduler 结束时移除 owner。
- **E03** 真实 dispatch。槽 1 和 2；事件 T 翻译入队、A 注音入队、R 首个活动 lease 双 release、D 设置 demand、F 取消 demand、I 作废已有请求并唤醒、X dispose。列举所有长度 4 的序列并与参考队列比较。
- **E04** 内容投影与设置传输。6 个浏览器语言默认对象的 round trip，2 个作用层 × 4 个禁止字段，验证拒绝时没有可提交字段。以读 getter 即抛异常验证未访问 provider 源字段。
- **E05** `data:界\r\n\r\n` 全部原始字节边界分割，覆盖中文码点内的分割和 CR/LF 分开；比较 frame 序列。
- **E06** 三站路由和轨道投影。五个 active host 的浏览/播放各一例，Netflix 单候选四个排除标志各双值，YouTube 一条基础轨的当前性/可翻译/目标语三因素，Bilibili 三种 language key。各子域量词独立，生产页面与任意 payload 仍在范围外。
- **E07** 发行元数据。两组相等构建时刻，每组四种环境变量表示，检查 UTC stamp、Safari build number、展示版本和 ZIP/XPI/DMG 命名。另对三个 heading 日期、两个版本、是否要求 release date 的全组合运行 `assertChangelogVersion`。无归档或签名操作。
- **E08** 渲染索引边界。长度 31/32/33/63/64/65，终点单调或交错两种序列，各遍历 11 个固定播放时点，比较线性 oracle。该域覆盖最终实现的叶节点宽度边界。
- **E36** 首帧与活动窗。5 组登记时间线、9 个含分数临界值的时刻、全部长 3 历史，共 3,645 条历史和 10,935 个节点。每节点无条件比较热查询、冷快照查询与独立闭区间线性 oracle，默认测试拒绝 B05 回退。
- **E37** 已接受译文窗口。共享来源或独立来源，4 种语境数，5 步前进、原地重译、新版本和回看，共 40 个渲染帧。使用未裁剪参考比较显示文本、源序号、注音及双侧语境。两例零语境整数查询直接观察到只读取源窗口成员，跳过窗口内部五条过期行。
- **E38** 六类入口行为。实测库内快照、可变来源、未登记的冻结输入、重新加载，以及可变活动与前瞻的首次边界。先渲染活动窗，再改时长与起点并首次查询前瞻窗，观察两个不同的起点表和最大时长。再次改端点后，当前 cue 的首匹配、原数组的基线渲染和新数组重算三者分别核对。
- **S01** 512 个固定种子 `0xc0ffee` 的时间线，长度 1..8，正文样本含代理对、孤立代理、转义字符和 CJK；每个样本取一个 cue 改末端时间或正文，检查有序序列解码与序列化身份是否改变。采样不证明其他运行性质。

## 原五项见证的当前正规约

历史输入不变。以下是当前源码的独立判据，不执行历史版本，也不从两个相同的错误结果推导正确。每项 CLI 必须显式输出 `violated:false`、实际值与对照；同一实现由 `invariant-replay.test.mjs` 默认发现。

- **B01 人工乱序字幕。** 原 `later[2000,3000]`、`now[0,1000]` 报文与反序对照在 500ms 均显示 `now`。真实 parser→人工稳定排序→store 快照→overlay，时间线与独立原输入排序 oracle 对照。另覆盖 1/2/31/32/33/65 行、重叠、等起点、精确端点、间隙及嵌套 body，共 36 个边界观测。未重写原始报文，未用排序后的生产结果制造 oracle。
- **B02 确认导入失败。** 原合法两键文件 `{aiProviderId:"b",enabled:false}` 由真实卡片确认，经真实 store、router、worker 共享存储。故障从旧第二次前端 set 移到实际单次 worker set 的回调 lastError，首写只命中一次且不修改存储。`saved:false`、`storage_unavailable`、持久 before/after 和全量 store 相等，确认框显示失败且保留重试，成功重试一次写入两键。缺失/空/无服务、仅服务、无有效 update 另有六组边界；独立服务选择也注入首写失败，验证回滚与重试。Vue host 使用真实卡片模板，只替换展示 primitive、翻译与下载端口；未验证焦点或浏览器 CSS。
- **B03 SSE 畸形后缀。** 原完整 `0\tbonjour\n` delta 后跟 `FF`，分开/合并 chunk 均交付 delta、再 `failed:decode_failed`；合法前缀对照终态为 `unexpected_eof`。每个单分割点、逐字节及多字节/BOM/注释/三种换行/截断 EOF/非法后缀的后续帧均有显式 oracle。两种原分块另经真实 executor 与 local cache，接受和持久行都为 `{id:"0",text:"bonjour"}`，已接受消息为 ID `0`，失败终态含 `missingIds:["1"]`。不发出 HTTP 网络请求。
- **B04 失败 clear。** 原 session 本片清空在 META put 后 abort，故障实际命中且 clear 拒绝，`current subtitle` 与原世代均保持。另覆盖 local/session × 全局/本片/异片共六组；比较两片正文与世代，成功清空、旧 lease、新写作为对照。只将事务与宿主存储作为可控端口，未改变生产回调或伪造 Map 回滚。
- **B05 分数闭区间。** 原解析输入 `[0.3,1]` 和精确对照 `[0.25,1]` 在 1ms 都显示/注音 `current`，仍记录旧单 cue 下界 `0.30000000000000004`。七组补充时间域各经历起点、终点、终点后、回看终点和回看起点，比较原快照热查询、新快照冷查询与独立端点判据。包含 subnormal、负时间、较大操作数与常见毫秒分数，不通过旧剪枝条件放宽断言。

## 已修复的回归

- **B06 已显示译文漏送注音。** 第二轮性能版本在 `t=1`、零语境时，从 `[0,2]`（未译）、`[0.01,0.9]`（已译）、`[0.3,1]`（已译）中删掉过期的中间译文，派生轨重新计算下界后漏向注音提交 `今`。同一场景的基线渲染器正确提交。#6 的整数门槛使分数时间线保留完整索引段，恢复注音行。Vitest 自动发现的 B06 通过生产 `subtitleStore.load` 解析、冻结并渲染，断言两个起点 `0.25/0.3` 均显示 `今`，中间译文均被读取，注音端口均收到活动行 `second:native>ja:2`。

## 实跑记录

- 通用源码证明 **15 条**，各有前提。E02/E14/E21 共 **975 条转移**，状态数分别为 20、8、8；这些既有数字不扩张 B 项的环境范围。
- E29 检查 480 个查询组合，每个执行快照与普通数组路径，另有 3 个索引场景。E36 无条件检查 10,935 个节点，E37 检查 40 帧，E38 保留六类所有权/首次边界行为。
- 当前定向测试核验 **2,206 个 locale 字段、328 个字典分片、266,967 条字典记录及 1 个 locale 负对照**；固定种子抽样 **512 例**。Swift 字符串域和 V01–V04 属于前轮证据，不声称本轮重跑。
- 本轮定向门禁为五份 `invariant-*.test.mjs`、42 个用例，包含 B01–B05 原见证及边界。B01/B02/B03/B04/B05 另有 36/6/84/5/7 组边界；B04 加上原见证共六种模式/范围，B02 还单列独立服务选择。独立 CLI 使用同一判据输出实际结果，不执行历史基线或推导全局正确性。

## 复核命令

```sh
node tests/runtime/invariant-inventory.mjs
node tests/runtime/invariant-inventory.mjs --paths
npm test -- --project runtime 'tests/runtime/invariant-' --silent=false
npm test -- --project runtime tests/runtime/content-resource-release.test.mjs tests/runtime/diagnostics-export-redaction.test.mjs tests/runtime/netflix-adapter.test.mjs tests/runtime/provider-headers-transport.test.mjs -t 'non-persisted pagehide|default and explicit shareable export|late subscribers receive canonical metadata|same endpoint serializes'
node tests/runtime/invariant-models.mjs
node tests/runtime/invariant-replay.mjs
npm test -- --project runtime 'tests/runtime/invariant-models.test.mjs' -t B06
cat scripts/safari-native/DiagnosticsSaveContract.swift tests/runtime/invariant-native.swift.inc | swift -
```

`invariant-replay.mjs B01` 支持单项运行，五项均断言真实故障/输入路径、独立 oracle 与对照，且默认要求 `violated:false`。五份 runtime 测试由 Vitest 自动发现；删除或屏蔽独立 CLI 不会移除默认门禁。B 项在当前树运行，不借助 Git 历史或编造基线。Swift 探针仅执行原生文件名合同。

