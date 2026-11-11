# 环信 MCP 上游文档同步与检索设计

当前运行时数据全部从 GitHub 生成，原有本地补充文档和路径别名已退出索引。以下保留首轮方案和试算记录。现行同步命令见 [文档维护说明](VERSIONED_DOCS.md#生成索引)。

## 上游快照

对 [`easemob/easemob-doc` 的 `doc-v2` 快照](https://github.com/easemob/easemob-doc/tree/99385ba1e28cac058065e6a9930295d9d85e332b/docs) 逐文件扫描了 1,825 篇站点 Markdown，并核对了 Git blob 哈希。下表是路径映射试算结果，计数包含跳转页和导航页。

| 上游目录 | 文件数 | 文档归属 |
| --- | ---: | --- |
| `docs/v4/<platform>/` | 485 | SDK V4 文档系列。小程序 `applet` 独立于 Web 和 UniApp。 |
| `docs/document/<platform>/` | 793 | SDK V5 六端、服务端 REST、Unity、Windows、Electron、Linux。按平台显式分配。 |
| `docs/uikit/<product>/<platform>/` | 284 | ChatUIKit 和 ChatroomUIKit。各自有平台覆盖和产品版本。 |
| `docs/callkit/<platform>/` | 56 | CallKit。上游入口将 Android、iOS 归为 V4，将 Web 归为 V2。 |
| `docs/product/` | 104 | 产品、控制台、计费和方案。 |
| `docs/value-added/` | 74 | 推送、审核、翻译、语音转文字、消息搜索。 |

SDK V5 六端为 Android、iOS、Web、HarmonyOS、Flutter、React Native。Unity 和 Windows 从官网 SDK V4 入口进入 `docs/document/`。Electron、Linux 首版沿用现有 4.x 查询入口，并单独记录覆盖。REST 使用独立范围，旧接口的 `4.x/server-side` 作为兼容入口。官网版本入口可作为映射依据，构建时由仓库内显式规则判定。 [SDK V4](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/sdk/v4.md) · [SDK V5](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/sdk/v5.md)

1,796 条试算路径没有碰撞。其中 1,319 条和现有路径重合，862 篇原文字节一致，457 篇有更新。另有 477 个新增路径和 80 个本地独有路径。80 个里面有 27 个能按相同版本、产品、平台及唯一相同 blob 找到迁移目标，可以生成旧路径别名。其余 53 个需在首次切换时确认改名、替换或作为本地补充保留。典型情况是 Android 推送文档从扁平目录移入 `push/`。这些统计基于当时工作区及上游快照。

## 路径与版本

- 每篇文档记录上游提交、原仓库路径、内容哈希、站点路由及 MCP 公开路径。正文按内容哈希存储。同内容出现在不同目录时各自保留路由、归属和相对链接语义。目录规则输出统一的 `platform`、`product`、`edition`、`productVersion` 和可核实的适用条件。SDK 版本、产品版本和官网文档系列各自表达。
- 现有 SDK 路径沿用 `4.x/chatsdk/<platform>/…` 和 `5.x/chatsdk/<platform>/…`，继续接受 `rn`、`harmony` 等既有名称及其别名。新文档可使用 `uikit/<product>/<platform>/…`、`callkit/<platform>/…`、`rest/…`，并为已发布的旧路径生成别名。工具在构造 `readTool` 时根据入口选择兼容路径及参数。
- 站点路由解析单独维护。试算中有 169 篇使用带花括号的 `pageUri` frontmatter，目标均能在快照中解析。将这类页面写入跳转关系表，检索时保留页面标题及来源范围。跳到其他平台、版本或产品时，返回目标的真实范围和读取入口。例子包括 Android 群组概述跳转到产品文档，以及小程序错误码跳转到 Web。另有 12 篇标记为导航入口，保留用于查找入口及跟随链接，常规技术问答降低其权重。 [群组概述](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/document/android/group_overview.md) · [小程序错误码](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/v4/applet/error.md)

## 生成与分片

1. **同步。** 解析分支得到 commit SHA，支持直接指定 SHA 重建。上游 Git 工作副本置于缓存，构建只读取允许的 Markdown 路径和必要的静态元数据。Git 树约 215 MB，其中 Markdown 约 13.5 MB，适合按需拉取。首次支持差异预览，报告新增、更新、移动、覆盖变化和待确认路径。手工补充材料以独立清单声明范围和来源。
2. **解析。** 使用能返回源行号的 Markdown 解析。搜索文本可去掉 BOM、frontmatter、`<Toc />` 等展示标记，保留提示内容、表格和完整代码块。长章节按自然段和代码围栏拆分。每段保存原文起止行和标题层级，摘要、接口符号、HTTP 方法与路由单独提取。标题依次取可核实的页面标题、正文标题和已知的导航标题。相对 `.html` 链接按上游页面位置解析，跨范围链接保留目标范围。原文存储保持字节不变。
3. **产物。** 生成一个小型 manifest，记录提交、格式版本、规则版本、覆盖、分片大小和校验值。文档元数据及路径别名单独生成，供 `read_doc` 和平台覆盖查询直接使用。正文检索按 SDK 文档系列和平台分片，UIKit 与 CallKit 按产品和平台分片，REST、产品、增值服务各自独立。错误码、迁移指南、精确 API 符号各有轻量查找表。候选结果按原文行号读取证据。可从同一构建生成现有格式以支持并行验证。
4. **发布。** 在临时目录完成构建，校验路径、作用域、别名、原文行号及分片完整性后发布整套产物。发布记录指向一个完整版本，回滚时切回上一套。工具在一次请求内使用同一版本的索引和正文。生产运行时读取发布包中的产物，保持现有离线检索方式。

首版沿用现有 BM25，先把覆盖读取从完整的 `index.json` 迁移到 manifest。当前完整文档索引约 24 MiB，版本化分片合计约 20 MiB，REST 单片约 3.69 MiB。用固定查询集比较冷启动、热查询延时、加载分片数和峰值 RSS，再决定是否预生成倒排表，以及是否把 REST 按资源拆成子分片。跨分片结果先各自排序，再按名次合并并按文档与章节去重，避免直接比较各片的 BM25 原始分数。

## 查询规则

| 请求 | 查询与证据规则 |
| --- | --- |
| SDK API 或接入 | 先解析平台、SDK 系列和产品，再进入对应分片。精确符号、标题及功能短语优先，正文与同义词补召回。保留当前普通咨询的 iOS／4.x 兜底并标明来源。显式平台和版本缺资料时报告具体缺口。 |
| SDK 补丁版本 | 保存原文明确写出的限制及行号。例如 Android 复合消息要求 5.2.1 起，指定 5.0 时应显示该限制。仅给出 5.x 时可以返回，并同时标注最低适用版本。 [Android 发送消息](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/document/android/message_send.md) |
| UIKit、CallKit | 根据产品和平台查找，产品版本单独解释。已有工具中的 `sdkVersion` 保持兼容，产品与 SDK 的实际依赖关系以页面声明为准。 |
| REST | 优先匹配 HTTP 方法及路由模板，其次是资源和操作名称。REST 范围独立于客户端版本，HTTP 状态码和业务错误码分别索引。 |
| 数值错误码 | 按错误码类型、平台和版本精确查找。Flutter 和 React Native 的 5.x 错误码页面提供原生端链接，可在结果中给出来源明确的转查入口。 |
| 版本迁移 | 按产品、平台、来源版本和目标版本查专用表。4.x → 5.0.0 有 Android、iOS、Web、Flutter、React Native。HarmonyOS 入口是 1.x → 5.0.0。React Native 指南标题写 4.x，正文还提及旧的 1.x 版本序列，保留原文说明，单独核验 1.x 的适用范围。 [Flutter](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/document/flutter/migration_guide.md) · [HarmonyOS](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/document/harmonyos/migration_guide.md) · [React Native](https://github.com/easemob/easemob-doc/blob/99385ba1e28cac058065e6a9930295d9d85e332b/docs/document/react-native/migration_guide.md) |
| 产品和增值服务 | “价格、套餐、开通、控制台”优先走通用索引。“某平台如何接入推送”优先走 SDK 和对应服务文档。通用文档里明确的适用限制随证据返回。 |

## 切换顺序和验收

1. 新增独立的同步和差异预览入口，先解决 53 个待确认旧路径。上游同一提交、相同映射规则和补充文档应得到相同文档 ID、行范围与内容哈希。
2. 用新旧索引跑同一组回归。覆盖已有 `search_api`、`get_guide`、`read_doc`、`lookup_error`、`smart_assist` 和通用文档工具。重点验证旧路径别名、跳转目标作用域、SDK 4.x／5.x 隔离、不同产品同名页、0 和负数错误码、按源行号读取及上游新增迁移平台。
3. 对照查询质量和资源占用后切换。过渡发布同时保留旧格式读取能力和上一套产物，使用新 manifest 作为平台、产品和版本覆盖的数据源。
