# 4.x / 5.x 文档维护与检索

## 目录约定

同步脚本读取 `easemob/easemob-doc` 的 `doc-v2` 分支，将 Markdown 按版本、产品和平台写入运行时目录，保留上游的嵌套层级。

```text
data/docs/<sdkVersion>/<product>/<platform>/
├── quickstart.md
├── message_send.md
└── error.md
```

例如：

```text
data/docs/5.x/chatsdk/android/message_send.md
data/docs/4.x/chatuikit/ios/quickstart.md
data/docs/4.x/calluikit/web/quickstart.md
```

- 上游 `docs/callkit/v4/<platform>/`、`v5/<platform>/` 分别映射到 `4.x/calluikit/`、`5.x/calluikit/`。
- 上游 `docs/uikit/chatuikit/v4/<platform>/`、`v5/<platform>/` 分别映射到对应版本的 `chatuikit/`。聊天室 UIKit 的现有平铺目录映射到 4.x。旧快照中的平铺 CallKit 和 ChatUIKit 目录仍可生成。
- `productVersion` 记录上游显式的产品版本，官网链接保留原始的 `v4/`、`v5/` 路径。`pageUri` 指向其他版本时，读取工具会提供目标文档的实际范围及入口。
- 顶层 `4.x`、`5.x` 表示适用的 IM SDK 主版本。
- `chatsdk`（别名 `sdk`）映射到 SDK；`chatuikit`（别名 `uikit`）映射到
  EaseChatUIKit；`calluikit`（别名 `callkit`）映射到 EaseCallUIKit。
- 平台支持 android、ios、web、flutter、harmonyos、react-native、uniapp、
  windows、unity、electron、linux、server-side。索引中 harmonyos 规范化为 harmony，
  react-native 规范化为 rn；工具也接受原始别名。
- 普通 Markdown 默认归入指南，接口参考和错误码归入 API 文档。
  `search_api` 检索两类文档全文，`get_guide` 检索指南；产品通过 layer/component 过滤。
- `error.md`、`errors.md`、`error_code.md`、`error_codes.md` 会提取 SDK 数值错误码；
  服务端文档提取 HTTP 状态码概述。同一 HTTP 状态下的不同业务错误仍可全文检索。
  只有跳转链接的错误码文档不会借用其他版本或平台的数值表。
- 调用 `read_doc` 时使用当前搜索结果里的路径。遇到上游文件改名，重新搜索即可获得新路径。

## 生成索引

首次克隆后，在仓库根目录运行：

```bash
npm run prepare
npm run --silent docs:daily
```

只需要预览或生成文档产物时，可执行：

```bash
npm run sync:docs -- --preview
npm run sync:docs
```

命令从 `easemob/easemob-doc` 的 `doc-v2` 解析提交，支持用 `--commit <SHA>`
固定版本。已有该提交的 GitHub tar.gz 时可加 `--archive <文件>` 离线构建。
用 `--output <目录>` 可以把验证后的产物写入独立目录。

来源记录在 `data/docs/upstream.json`。索引通过 MCP 验收后替换整套 `data/docs`，上一套保存在 `easeim-mcp-server/.docs-previous`。`raw-materials/docs/` 和 `easeim-mcp-server/data/docs/` 均已加入 Git 忽略规则。运行中的 MCP 需要重启以加载新索引，上线使用发布包流程。

### 用 Hermes 每日同步并打包

先在仓库根目录运行 `npm run prepare` 安装构建依赖。然后可手动运行一次：

```bash
npm run --silent docs:daily
```

任务检查 GitHub `doc-v2`。有新提交时通过 Git 稀疏检出 Markdown，再比较已映射文档与当前索引。文档变化或本地索引、原文、分片缺失时会重新生成并验收。发布包缺失或包内文档提交不符时会重新打包。文档产物和发布包均通过检查且无待处理变化时，任务只输出「今日无需操作」。失败返回非零状态并提供日志路径，打包失败后下次可沿用已验收的分片继续打包。

同一工作区同时运行时，后启动的任务会报告锁被占用。脚本会回收当前主机上已经退出的进程留下的每日任务锁。

状态、详细日志和 Git 缓存默认位于 `releases/.docs-daily.json`、`releases/.docs-daily-*.log` 和 `releases/.docs-upstream/`。发布包由部署人员上传并升级。可通过 `RELEASE_DIR` 指定输出目录。手工验证指定提交时可传 `--commit <SHA>`，已有归档时同时传 `--archive <路径>`。

如果使用 Hermes Agent 的脚本定时任务，在 `~/.hermes/scripts/easeim-docs-daily.sh` 保存以下入口，并将项目路径改成 Hermes 所在机器上的绝对路径：

```bash
#!/usr/bin/env bash
exec bash "/绝对路径/imdev-mcp-server/scripts/daily-docs-release.sh"
```

例如每天 08:00 执行：

```bash
hermes cron create "0 8 * * *" --no-agent --script easeim-docs-daily.sh --name "环信文档每日同步"
```

Hermes 需要能访问项目目录和 GitHub，且其运行环境的 `PATH` 能找到 Node.js、npm、Git 和 tar。脚本的标准输出就是成功消息；如需发到指定渠道，在 Hermes 创建任务时选择对应的投递目标。 [Hermes 脚本定时任务说明](https://hermes-agent.nousresearch.com/docs/guides/cron-script-only)

生成后可运行以下回归检查。

```bash
cd easeim-mcp-server
npm run test-versioned-docs
npm run test-general-docs
node --import tsx tests/test-upstream-path-mapping.ts
```

生成内容包括：

- `data/docs/index.json`：完整构建产物，`schemaVersion` 表示索引结构版本；
- `data/docs/manifest.json`：可用 SDK 版本、平台及分片清单；
- `data/docs/shards/<sdkVersion>/<platform>.json`：运行时按需加载的正文分块；
- `data/docs/quality-report.json`：空标题、重复 ID 和重复错误码等质量问题；
- `data/docs/<sdkVersion>/<product>/<platform>/**/*.md`：供 `read_doc` 读取的原文。
- `data/docs/general-index.json`：产品介绍与增值服务的独立文档清单、正文分块。
- `data/docs/product/`、`data/docs/value-added/`：供 `read_general_doc` 读取的原文。

文档路径及 ID 包含产品，跨产品同名文件不会覆盖。未知目录、重复路径或空正文索引
会使生成器报错，在这些校验通过前不会清理已有版本产物。质量报告记录缺少一级标题、
没有数值表格的错误码文档等问题。

`get_guide` 的通用主题优先匹配 SDK 指南。查询 UIKit 或 CallKit 指南时，使用 `search_api` 的 `component` 参数定位产品，再按结果的 `readTool` 读取。

## MCP 调用

### 查询官网链接

`get_doc_url` 支持精确路径和关键词两种方式。传搜索结果中的 MCP 路径或 GitHub 原始路径可以精确查找。

```json
{
  "name": "get_doc_url",
  "arguments": { "path": "docs/document/android/message_send.md" }
}
```

按知识点查询 SDK 文档时，同时提供平台和 SDK 版本。产品介绍和增值服务可按 `module` 筛选。

```json
{
  "name": "get_doc_url",
  "arguments": { "query": "发送消息", "platform": "android", "sdkVersion": "5.x", "limit": 3 }
}
```

`search_api`、`get_guide`、`read_doc`、`search_general_docs`、`read_general_doc`、`lookup_error` 和 `smart_assist` 的文档证据会带上 `officialUrl`。普通命中链接到官网页面，跳转页解析到目标页面并保留上游提供的锚点。链接使用 GitHub 原始路径。

### 进程内共享文档缓存

同一个 Node.js 进程内，所有 MCP 会话及无状态请求复用文档分片清单、倒排索引和
由公开文档生成的纠错词典。产品介绍/增值服务的 general-index 及其倒排索引也只加载一次。
对话历史、查询参数、智能助手的会话版本选择仍由各会话独立保存。

默认按需缓存最多 16 个版本/平台分片，可在部署 `.env` 中设置：

```dotenv
DOC_SHARD_CACHE_SIZE=16
```

取值范围 1–64。未设置时使用 16，非法值会报错；首次创建检索实例时读取配置，
修改后需重启进程。总分片数见 `data/docs/manifest.json`。查询按需加载，超过容量时按 LRU 淘汰。
产品介绍/增值服务的独立索引不占上述分片名额。

LRU 按同进程所有会话的访问顺序淘汰，会话断开不会清空公共缓存。
`DocSearch.getCacheStats()` 返回进程级容量、已缓存分片、成功加载数和命中数；
`GeneralDocSearch.getCacheStats()` 返回共享索引的加载/构建次数。
`DocSearch.clearCache()` 是进程级操作，会清理所有会话共享的分片，不能用作会话清理。

更新生成产物后应重启服务，以同时刷新清单、分片和词典，不支持运行中覆盖索引热更新。
共享范围仅限同一 Node.js 进程；多个 worker、容器或服务器仍各自保留缓存。
源码/配置检索缓存不在本次共享范围内。

验证命令：`npm run test-shared-doc-cache`。

### 版本化文档调用

版本化 SDK 文档工具必须传 `sdkVersion`：

```json
{
  "name": "search_api",
  "arguments": {
    "query": "发送文本消息",
    "platform": "android",
    "sdkVersion": "5.x"
  }
}
```

`4`、`v4`、`sdk4` 参数会规范化为 `4.x`；5.x 同理。`smart_assist` 可以从问题中的 `5.x`、`v5` 或 `5.1` 推断主版本；普通咨询使用下述默认范围规则，迁移方向不明确时仍会澄清。

搜索结果会返回带版本的完整 `docPath`、命中章节和行号。调用 `read_doc` 时必须使用搜索结果里的路径，并传相同的平台和版本。

### 普通咨询默认范围

普通 `smart_assist` 查询按“问题或参数明确指定 → 同一会话已确认信息 → 默认值”确定范围。
缺平台默认 `ios`，缺版本默认 `4.x`。以下示例均假设没有已确认的会话信息：

| 问题 | 查询范围 |
| --- | --- |
| 如何发送消息 | iOS / 4.x |
| Android 如何发送消息 | Android / 4.x |
| 5.x 如何发送消息 | iOS / 5.x |
| Android 5.x 如何发送消息 | Android / 5.x |
| 如何登录、创建群组、查询错误码、修改气泡 | 同样按缺失条件补齐 iOS / 4.x |

回复开头标明最终平台、版本及来源（问题指定、参数指定、沿用会话、默认兜底），
同时提供 `structuredContent.queryScope`。默认值只是一种假设，不作为用户确认的配置保存。
会话范围独立于共享文档缓存，最多保留 100 个会话，闲置 30 分钟过期；切换平台时不沿用旧平台的版本。
问题与参数冲突时仍需澄清；指定的范围未收录时明确提示，不跨端或跨版本替代。

普通 SDK 功能/API/集成及未知意图先检索当前范围文档，返回原文摘录、行号及 `read_doc` 参数，
避免被无关 UI 模板抢先匹配。错误码保留专用查询；明确使用 5.x 时不会落入未版本化的 4.x 代码模板。
这些默认规则由 `smart_assist` 应用，底层 `search_api`、`read_doc` 等工具仍要求明确参数。
产品与增值服务继续使用独立的通用文档工具，不自动附加 SDK 适用性。

验证：`npm run test-assist-defaults`。

### 跨平台迁移查询

`smart_assist` 只要求 `query`；不要为满足参数要求猜测平台。

```json
{"query":"IM 4.x 如何升级到 5.x，需要做哪些迁移？","session_id":"upgrade-project-a"}
```

- 来源和目标版本分别识别，不使用第一个版本作为迁移目标；`sdkVersion` 参数不用于推断迁移方向。
- 未指定平台时，枚举目标版本索引中所有适用产品的迁移指南，并核对指南标题中的迁移方向。
  当前 SDK 4.x → 5.x 可返回 Android、iOS、Web、Flutter 和 React Native。HarmonyOS 指南的来源版本为 1.x。
  各端独立展示原文摘要、章节和 `read_doc` 调用参数。
- 不仅凭文件处于 `5.x` 目录就认定适用于所有来源版本。没有明确方向的标题不会纳入结果；
  维护指南时建议命名为“环信 IM Android SDK 4.x 到 5.0.0 迁移指南”。主版本匹配后仍需阅读原文中的补丁版本限制。
- 指定平台时严格限定该端；没有对应资料返回 `no_documents`，不静默借用其他平台、产品或版本。
- 缺少来源或目标版本返回 `needs_clarification` 与 `missing`，客户端应向用户追问。
  相同 `session_id` 可回复“从 4.x 到 5.x”，或在汇总后回复“Android”缩小平台范围。
- 返回 Markdown 内容和 `structuredContent`（含 `status`、`resolved`、`guides`）；客户端可按指南的 `readTool` 继续读取全文。
- 迁移上下文仅保存在当前服务实例，同一实例最多保留 100 个迁移会话，闲置 30 分钟过期；换话题后清除。
  新的完整迁移问题不沿用上一问题的平台。重连到新实例或服务重启后应重新提供条件。
- 迁移查询不使用普通咨询的 iOS / 4.x 默认值；缺少迁移来源/目标版本仍需追问。底层工具的必填约束保持不变。

验证：`npm run test-migration-assist`。

## 产品介绍与增值服务

这两类文档来自上游的 `docs/product/` 和 `docs/value-added/`，生成时与版本目录并列。

```text
data/docs/
├── product/
│   ├── pricing_policy.md
│   └── console/
└── value-added/
    ├── moderation/
    ├── push/
    ├── search/
    ├── stt/
    └── translation/
```

运行 `docs:daily` 会一起更新这两类文档。
它们通过独立工具检索，不会被自动标记为 4.x 或 5.x，也不混入版本化 SDK 搜索结果。
“未按版本分类”不表示兼容所有版本：例如语音转文字 Android 文档声明从 SDK 4.21.0
开始支持，使用接口前需阅读正文的平台和版本限制。

```json
{
  "name": "search_general_docs",
  "arguments": {
    "query": "Android 语音转文字",
    "module": "value-added",
    "limit": 5
  }
}
```

`module` 可选 `product` 或 `value-added`，省略则搜索两类；`limit` 为 1–20 的整数。
搜索返回路径、命中章节、正文、行号，可按返回结果调用：

```json
{
  "name": "read_general_doc",
  "arguments": {
    "path": "value-added/stt/voice_to_text_android.md",
    "startLine": 1,
    "endLine": 30
  }
}
```

两个工具均不要求 `sdkVersion` 或 `platform`；如需平台线索，将平台名称写入 query，
这属于关键词检索而非严格的平台过滤。`read_general_doc` 仅允许读取该知识库索引内的路径。
