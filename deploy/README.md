# 环信 MCP Server 部署与升级

本说明适用于通过 `npm run release:package` 生成的发布包。发布包包含编译后的服务、生产依赖和文档索引。Linux 服务器需要 Docker、Docker Compose v2 和 `curl`。部署时在服务器上构建运行镜像，服务器无需安装 Node.js、npm 或克隆源码。

## 在开发机打新包

在仓库根目录执行。开发机需要 Node.js 和 npm，建议使用与运行镜像一致的 Node.js 22。

```bash
# 首次构建或依赖有变更时执行
npm run prepare

# 首次克隆或更新文档时，生成文档分片并打包
npm run --silent docs:daily
```

每日脚本会输出待部署包路径。如果文档已生成，而本次只发布代码变更，执行 `npm run release:package`，以命令输出中的 `Release ready` 路径为准。发布包位于 `releases/`，补丁版本自动递增，默认保留最近三个包。将对应的 `.tar.gz` 文件上传到服务器，再按首次部署或升级步骤操作。

## 在本机连接和验证 MCP

在仓库根目录编译服务。首次运行前先按上文安装依赖并生成文档分片。

```bash
npm --prefix easeim-mcp-server run build
```

### 通过 stdio 连接

适合由 IDE 或 MCP 客户端直接启动服务。支持 `mcpServers` 配置格式的客户端可使用以下配置，将脚本路径替换为当前仓库中的绝对路径。客户端会启动 Node.js 进程。

```json
{
  "mcpServers": {
    "easeim-local": {
      "command": "node",
      "args": ["/绝对路径/imdev-mcp-server/easeim-mcp-server/dist/index.js"],
      "env": { "MCP_TRANSPORT": "stdio" }
    }
  }
}
```

### 通过 Streamable HTTP 连接

在一个终端从仓库根目录启动服务。示例端口和令牌用于本机验证。

```bash
HOST=127.0.0.1 PORT=3100 MCP_AUTH_TOKEN=local-dev-token \
  npm --prefix easeim-mcp-server run start:http
```

在客户端选择 **Streamable HTTP**，地址填写 `http://127.0.0.1:3100/mcp`，请求头填写 `Authorization: Bearer local-dev-token`。例如：

```json
{
  "mcpServers": {
    "easeim-local-http": {
      "url": "http://127.0.0.1:3100/mcp",
      "headers": { "Authorization": "Bearer local-dev-token" }
    }
  }
}
```

### 验证实际工具调用

连接后在客户端刷新工具列表，调用 `search_api` 并传入以下参数。预期返回 Android 5.x SDK 的消息发送文档。可继续调用结果中 `readTool` 指定的工具读取原文。

```json
{
  "query": "发送文本消息",
  "platform": "android",
  "sdkVersion": "5.x",
  "layer": "sdk",
  "limit": 3
}
```

也可在另一个终端从仓库根目录执行下面的验证。先检查 HTTP 监听，再通过 MCP SDK 完成握手、列出工具并执行查询。验证部署后的服务时，将 URL 和令牌替换为部署配置。

```bash
curl -fsS http://127.0.0.1:3100/health
cd easeim-mcp-server
MCP_URL=http://127.0.0.1:3100/mcp MCP_AUTH_TOKEN=local-dev-token \
  node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const client = new Client({ name: 'easeim-smoke-test', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL(process.env.MCP_URL), {
  requestInit: { headers: { Authorization: 'Bearer ' + process.env.MCP_AUTH_TOKEN } },
});

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'search_api'), '未发现 search_api');

  const result = await client.callTool({
    name: 'search_api',
    arguments: { query: '发送文本消息', platform: 'android', sdkVersion: '5.x', layer: 'sdk', limit: 3 },
  });
  const hits = result.structuredContent?.results;
  assert.ok(!result.isError && hits?.length, JSON.stringify(result.content));
  assert.ok(hits.every(hit => hit.platform === 'android' && hit.sdkVersion === '5.x'));
  const document = await client.callTool(hits[0].readTool);
  assert.ok(!document.isError && document.structuredContent?.document_name, JSON.stringify(document.content));
  console.log('验证通过，已读取文档：' + document.structuredContent.document_name);
} finally {
  await client.close();
}
JS
```

## 首次部署

将发布包上传到服务器，在计划存放各版本的目录中执行：

```bash
tar -xzf easeim-mcp-server-v1.0.2.tar.gz
cd easeim-mcp-server-v1.0.2
cp .env.example .env
```

编辑 `.env`，将 `MCP_AUTH_TOKEN` 替换为随机长令牌。若默认端口 `3000` 已被占用，同时修改 `PORT`。

```bash
./deploy.sh
# 若修改了 PORT，请替换下面的 3000
curl -fsS http://127.0.0.1:3000/health
```

脚本会构建镜像、启动服务，并验证容器健康状态和宿主机上的 `/health`。健康检查响应中的 `transport` 应为 `streamable-http`。首次部署完成后，直接进入解压后的版本目录执行后续管理命令。

### 完全离线的服务器

构建使用 `node:22-alpine` 作为基础镜像。若服务器无法访问镜像仓库，在可联网且 Docker 目标平台与服务器一致的机器上导出镜像：

```bash
docker pull node:22-alpine
docker image save -o node-22-alpine.tar node:22-alpine
```

将镜像归档和发布包一起上传，在服务器执行 `docker image load -i node-22-alpine.tar` 后再部署。运行时使用发布包内的文档索引，部署服务器无需访问 GitHub 同步文档。

### 配置 Nginx

发布包的 Compose 使用 Linux host 网络，服务仅监听 `127.0.0.1` 上的 `PORT`。在同一台服务器上用 Nginx 终止 HTTPS 并代理 `/mcp`。以下示例使用默认端口，修改 `PORT` 后同步修改 `proxy_pass`：

```nginx
location = /mcp {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Authorization $http_authorization;
}
```

客户端连接 `https://你的域名/mcp`，请求头携带 `Authorization: Bearer <MCP_AUTH_TOKEN>`。

## 升级与回滚

将新发布包上传到服务器，从当前生效的版本目录执行：

```bash
./upgrade.sh /path/to/easeim-mcp-server-v1.0.3.tar.gz
```

脚本把新版本解压到同级目录，复制当前版本的 `.env`，复用原有绝对日志路径，并通过固定的 Compose 项目 `easeim-mcp-server` 替换服务。升级成功后更新同级的 `current` 软链接，之后可以通过该链接进入当前版本目录。新旧版本共用一个宿主机端口，容器替换时连接可能短暂中断。

新容器启动失败或健康检查超时后，脚本会尝试恢复原先运行的版本，并再次检查其健康状态。新版本的构建在替换容器前完成，构建失败时旧容器可继续运行。失败的发布目录会保留供排查，`current` 保持在上次成功升级的版本。新版本验收前请保留旧版本目录及 Docker 镜像，以便回滚。重试同一版本前，确认旧版本已恢复，并将失败目录改名后再升级。

历史发布包的迁移方式如下。

- **已有固定 Compose 项目名，缺少 `upgrade.sh`**。解压新包，从新版本目录执行 `./deploy.sh`，脚本会读取当前容器的发布目录并复用配置。
- **尚未使用固定 Compose 项目名**。把旧版本的 `.env` 复制到新目录，在旧目录执行一次 `docker compose down`，然后从新目录执行 `./deploy.sh`。

## 状态、日志与卸载

在当前生效的版本目录运行：

```bash
docker compose --env-file .env ps
docker compose --env-file .env logs -f --tail=200 easeim-mcp
./uninstall.sh
# 如需保留当前镜像，改用下面的命令
./uninstall.sh --keep-image
```

卸载默认停止并移除服务容器、Compose 管理的网络及当前发布镜像，并保留 `.env`、日志和解压后的发布文件。存在其他版本的活动容器时，旧版本的卸载脚本会拒绝停止服务。应用日志实际写入 `.env` 中的 `EASEIM_LOG_DIR`，该目录通常由部署脚本自动设置。

## 常用配置

| 配置项 | 用途 |
| --- | --- |
| `PORT` | 本机服务端口，默认 `3000`。反向代理应使用相同端口。 |
| `MCP_AUTH_TOKEN` | 发布包部署必填，用于 MCP 请求的 Bearer 鉴权。 |
| `MCP_JSON_RESPONSE` | 默认 `false`，使用流式响应。客户端明确要求 JSON 响应时可设为 `true`。 |
| `DOC_SHARD_CACHE_SIZE` | 每个 Node.js 进程共享的版本／平台文档分片缓存上限，默认 `16`，取值 `1–64`。分片按需加载，产品和增值服务索引独立共享。 |
| `CORS_ALLOWED_ORIGINS` | 浏览器客户端需要跨域时填写允许的 Origin，多项用英文逗号分隔。使用前替换 `.env.example` 里的示例域名。 |
| `EASEIM_LOG_DIR` | 应用日志目录。首次部署可留空，脚本会写入绝对路径并在升级时复用。 |

修改 `.env` 后，用 `docker compose --env-file .env up -d` 应用配置。切换端口时也要更新 Nginx 的代理配置。
