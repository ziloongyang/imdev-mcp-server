# 环信 IM SDK MCP Server

面向环信 IM SDK 开发场景的 MCP 服务，提供官方文档检索、UIKit 源码搜索、配置查询、错误诊断和智能辅助能力。支持本地 stdio 与远程 Streamable HTTP 两种接入方式。

- 服务实现与开发说明：[`easeim-mcp-server/README.md`](easeim-mcp-server/README.md)
- 4.x / 5.x 文档维护：[`easeim-mcp-server/docs/VERSIONED_DOCS.md`](easeim-mcp-server/docs/VERSIONED_DOCS.md)
- 4.x / 5.x 源码维护：[`easeim-mcp-server/docs/VERSIONED_SOURCES.md`](easeim-mcp-server/docs/VERSIONED_SOURCES.md)
- 版本修改记录：[`CHANGELOG.md`](CHANGELOG.md)

## 安装与部署

首次克隆后，在仓库根目录运行 `npm run prepare` 和 `npm run --silent docs:daily`。每日脚本从 GitHub 生成并验收文档索引，首次成功时同时产出部署包。

## Docker 部署（Streamable HTTP）

服务保留原有 stdio 模式，同时支持 MCP 推荐的 Streamable HTTP 远程传输。HTTP 端点默认为 `http://服务器:3000/mcp`，健康检查为 `/health`。

```bash
cp .env.example .env
# 编辑 .env，务必替换为高强度随机 MCP_AUTH_TOKEN
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

### 打包产物部署（本地无需 Docker，服务器无需源码）

完整操作见 [发布包部署与升级指南](deploy/README.md)。

文档索引已生成时，可在开发机单独打包当前代码：

```bash
npm run release:package
```

打包过程只需要本地安装 Node.js 和 npm，不需要 Docker。脚本编译 TypeScript、裁剪
开发依赖，版本号从包内 `package.json` 的版本开始自动递增。产物输出到 `releases/`，
并只保留最近 3 个本地产物。

将生成的单个 `.tar.gz` 文件上传到服务器，然后执行：

```bash
tar -xzf easeim-mcp-server-v<版本>.tar.gz
cd easeim-mcp-server-v<版本>
cp .env.example .env
# 编辑 .env，设置 MCP_AUTH_TOKEN
./deploy.sh
```

后续升级不需要先停止或卸载旧服务。在当前生效的发布目录中执行一条命令：

```bash
./upgrade.sh /上传路径/easeim-mcp-server-v<新版本>.tar.gz
```

升级脚本会把新版本解压到当前目录的同级目录，自动复制现有 `.env`、继续使用同一个
绝对日志目录，然后用固定的 Compose 项目覆盖当前服务。新服务启动失败或在健康检查
期限内不可用时，会自动重新部署并检查旧版本；升级失败的目录会保留用于排查，
`current` 软链接只会在升级成功后更新。为了能够自动回滚，在新版本验收前不要删除
旧版本目录和旧 Docker 镜像。

由于新旧版本使用同一个宿主机端口，Compose 替换容器时可能有短暂连接中断，这属于
自动覆盖升级，不是双实例蓝绿零停机。首次从没有固定 Compose 项目名的历史发布升级时，
需先把旧 `.env` 复制到新发布目录，并在旧目录执行一次 `docker compose down`，再从
新目录运行 `./deploy.sh`；之后即可使用上述一键升级。

部署包中包含编译后的运行文件、生产依赖和 Compose 文件。服务器使用包内的
运行时 Dockerfile 构建镜像，仅需安装 Docker 与 Docker Compose v2，不需要安装
Node.js、npm 或保留项目源码。第一次部署时 Docker 可能需要下载 `node:22-alpine`。
需要停止并删除当前版本时运行 `./uninstall.sh`，它默认删除容器、Compose 网络和
当前版本 Docker 镜像。需要保留镜像以便快速回滚时，运行 `./uninstall.sh --keep-image`。
卸载脚本始终保留 `.env`、`logs/` 和解压后的发布文件。

客户端连接示例：

```json
{
  "mcpServers": {
    "easeim": {
      "url": "https://mcp.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

公网部署建议在容器前使用 Nginx、Caddy 或云负载均衡终止 HTTPS，并将请求反向代理到
`.env` 中 `PORT` 指定的本机端口。SSE 流式响应需要关闭代理缓冲并延长读取超时，例如
`PORT=3000` 时的 Nginx location：

打包产物的 Compose 配置在 Linux 服务器上使用 host 网络，并仅监听
`127.0.0.1:${PORT}`，避免 Docker NAT 规则异常导致宿主机端口不可达。
Nginx `proxy_pass` 的端口必须与 `.env` 中的 `PORT` 一致。

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

可用环境变量：

| 变量                   | 默认值             | 说明                                                                |
| ---------------------- | ------------------ | ------------------------------------------------------------------- |
| `MCP_TRANSPORT`        | `stdio`            | 设为`http` 或 `streamable-http` 开启远程服务                        |
| `HOST` / `PORT`        | `0.0.0.0` / `3000` | HTTP 监听地址和端口                                                 |
| `MCP_PATH`             | `/mcp`             | MCP HTTP 路径                                                       |
| `MCP_AUTH_TOKEN`       | 空                 | 可选 Bearer Token；公网部署必须配置或由网关鉴权                     |
| `MCP_JSON_RESPONSE`    | `false`            | 默认使用 SSE 流式响应；设为`true` 时 HTTP POST 直接返回 JSON        |
| `DOC_SHARD_CACHE_SIZE` | `16`               | 每个 Node.js 进程共享的文档分片容量，1–64；按需加载，修改后重启生效 |
| `CORS_ALLOWED_ORIGINS` | 空                 | 浏览器允许的 Origin，逗号分隔                                       |
| `HTTP_BODY_LIMIT`      | `2mb`              | JSON 请求体大小上限                                                 |
| `EASEIM_LOG_DIR`       | 自动生成           | 发布部署的绝对日志目录；升级时自动复用                              |

不使用 Docker 时，可运行：

```bash
npm run prepare
npm run --silent docs:daily
MCP_TRANSPORT=http MCP_AUTH_TOKEN=YOUR_TOKEN npm --prefix easeim-mcp-server start
```

## 从 GitHub 克隆并配置本机 MCP

```bash
git clone https://github.com/easemob/imdev-mcp-server
cd imdev-mcp-server
npm run prepare
npm run --silent docs:daily
```

## 配置 Claude（使用绝对路径）

```Json
{
  "mcpServers": {
    "easeim":{
      "command": "node",
      "args": ["/Path/imdev-mcp-server/easeim-mcp-server/dist/index.js"],
      "env": {
          "EASEIM_TRACE_LOG": "true",
          "EASEIM_TRACE_LOG_PATH": "/Path/imdev-mcp-server/easeim-mcp-server/tmp/easeim-mcp-server.log",
          "EASEIM_SMART_ASSIST_LOG": "1",
          "EASEIM_SMART_ASSIST_LOG_PATH": "/Path/imdev-mcp-server/easeim-mcp-server/tmp/smart_assist.log",
          "EASEIM_TOOL_LOG": "1",
          "EASEIM_TOOL_LOG_PATH": "/Path/imdev-mcp-server/easeim-mcp-server/tmp/tool.log"
        }
    }
  }
}
```

## 2026-09 文档检索与版本化升级

- 文档统一来自 `easemob/easemob-doc` 的 `doc-v2` 分支，按版本、产品和平台写入 `easeim-mcp-server/data/docs/`。
- 产品介绍和增值服务通过
  `search_general_docs`、`read_general_doc` 检索和读取，不要求 SDK 版本或平台。
- 文档按“SDK 主版本 + 平台”分片并按需加载，避免跨版本混用。
- `search_api`、`lookup_error`、`get_guide`、`diagnose`、`read_doc` 要求传入 `sdkVersion`。
- Markdown 正文按章节建立 BM25 索引，结果包含章节锚点和行号。
- 错误码按 SDK 版本和平台隔离。
- `read_doc` 支持行范围读取并限制在文档目录内。

上游文档更新后，在仓库根目录执行：

```bash
npm run --silent docs:daily
```

调用示例：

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

当前仓库已生成 4.x 与 5.x 文档索引。5.x 已覆盖 Android、iOS、Web，运行时按
`sdkVersion + platform` 加载对应分片，不会回退或混入 4.x 内容。

## 2026-03 关键优化（全平台与证据链）

本仓库的核心实现位于 `easeim-mcp-server/`，本次优化已同步到对应文档：

- 全平台分片刷新命令：`npm --prefix "easeim-mcp-server" run generate-all-platform-shards`
- 新增平台覆盖：`flutter`、`harmony`（含平台别名归一）
- 查询纠缠证据链分析：支持回放日志并自动输出归因报告
- 平台能力约束回答：对“当前无内容”场景直接说明并附证据

详细说明见：

- `easeim-mcp-server/README.md`
- `easeim-mcp-server/docs/TECHNICAL_OVERVIEW.md`
- `easeim-mcp-server/docs/RAW_MATERIALS_REQUIREMENTS.md`
- `easeim-mcp-server/docs/QUERY_FRICTION_ANALYSIS.md`

## 功能概览

```
┌─────────────────────────────────────────────────────────────────┐
│                    easeim-mcp-server                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐ │
│  │   搜索引擎层    │  │   智能化层      │  │   诊断层        │ │
│  │                 │  │                 │  │                 │ │
│  │ • 文档搜索      │  │ • 意图分类      │  │ • 集成检查      │ │
│  │ • 源码搜索      │  │ • 实体提取      │  │ • 错误诊断      │ │
│  │ • 配置搜索      │  │ • 查询扩展      │  │ • Podfile 检查  │ │
│  │ • 分片搜索      │  │ • 代码生成      │  │ • 检查清单      │ │
│  └─────────────────┘  └─────────────────┘  └─────────────────┘ │
│                              │                                  │
│  ┌───────────────────────────────────────────────────────────┐ │
│  │                    核心算法层                              │ │
│  │                                                           │ │
│  │  BM25 评分 • 倒排索引 • LRU 缓存 • 歧义检测 • 上下文感知   │ │
│  └───────────────────────────────────────────────────────────┘ │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

## MCP 工具列表（19 个）

### 基础工具（10 个）

| 工具                   | 描述                                                            |
| ---------------------- | --------------------------------------------------------------- |
| `search_general_docs`  | 检索产品介绍、套餐及增值服务文档，可按 product/value-added 过滤 |
| `read_general_doc`     | 读取产品或增值服务原文及指定行范围，适用版本以正文为准          |
| `lookup_error`         | 按 SDK 版本和平台查询错误码含义、原因和解决方案                 |
| `search_api`           | 搜索文档标题、章节、代码符号和正文，支持版本/平台/层级/组件过滤 |
| `search_source`        | 搜索 UIKit 源码，支持组件过滤                                   |
| `get_guide`            | 按版本和平台获取集成指南和最佳实践                              |
| `diagnose`             | 在指定版本和平台内根据症状诊断错误原因                          |
| `read_doc`             | 安全读取完整文档或指定行范围                                    |
| `read_source`          | 读取源码文件（支持行范围）                                      |
| `list_config_options`  | 列出 Appearance 配置项                                          |
| `get_extension_points` | 获取可继承类和协议                                              |
| `get_config_usage`     | 查询配置项的使用详情                                            |

### 智能化工具（4 个）

| 工具             | 描述                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `smart_assist`   | 🧠 普通咨询缺平台默认 iOS、缺版本默认 4.x，并标注范围；迁移查询未指定平台时汇总已有各端指南 |
| `generate_code`  | 📝 代码生成器，生成完整代码模板                                                             |
| `explain_class`  | 📖 类解释器，说明继承关系和用法                                                             |
| `list_scenarios` | 📋 列出所有支持的开发场景                                                                   |

### 集成诊断工具（5 个）

| 工具                        | 描述                             |
| --------------------------- | -------------------------------- |
| `check_integration`         | 🔍 检查 Podfile 配置是否符合要求 |
| `diagnose_build_error`      | 🛠️ 诊断 Xcode 构建错误           |
| `get_podfile_template`      | 📄 获取推荐的 Podfile 模板       |
| `get_integration_checklist` | ✅ 获取完整集成检查清单          |
| `get_platform_requirements` | 📋 查询平台版本要求              |

---

## 精准度保障

- 最小相关性阈值：低于阈值直接视为未命中
- 歧义强制澄清：平台/层级/组件歧义不直接输出结果
- 证据绑定输出：API 文档路径、源码行号或错误码索引可追溯
- 版本强制隔离：文档类工具明确指定 `4.x` 或 `5.x`，不跨版本回退
- 正文级召回：Markdown 章节、代码符号和正文均参与 BM25 评分
