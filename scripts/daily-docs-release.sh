#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
export EASEIM_DAILY_CALLER_DIR="$PWD"
cd "$root/easeim-mcp-server"
if ! command -v node >/dev/null 2>&1 || [[ ! -d node_modules/tsx ]]; then
  echo '今日文档任务失败。请让定时任务使用可用的 Node.js，并先在项目根目录运行 npm run prepare。' >&2
  exit 1
fi
exec node --import tsx scripts/daily-docs-release.ts "$@"
