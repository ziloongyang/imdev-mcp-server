#!/usr/bin/env bash
set -Eeuo pipefail

DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$DEPLOY_DIR"

usage() {
  cat <<'EOF'
Usage: ./uninstall.sh [--keep-image]

Stops and removes the EaseIM MCP container, its Compose network, and the image
version referenced by this release. The .env file, logs, and release directory
are preserved.

Options:
  --keep-image  Preserve the image for a quick rollback.
  -h, --help    Show this help.
EOF
}

remove_image=true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep-image)
      remove_image=false
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed or not available in PATH." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: docker compose v2 is required." >&2
  exit 1
fi

if [[ ! -f VERSION || ! -f IMAGE_NAME || ! -f docker-compose.yml ]]; then
  echo "Error: run this script from a complete EaseIM MCP release bundle." >&2
  exit 1
fi

IMAGE_VERSION="$(tr -d '[:space:]' < VERSION)"
IMAGE_NAME="$(tr -d '[:space:]' < IMAGE_NAME)"
export IMAGE_VERSION IMAGE_NAME

managed_container="$(docker ps -aq \
  --filter 'label=com.docker.compose.project=easeim-mcp-server' \
  --filter 'label=com.docker.compose.service=easeim-mcp' \
  | sed -n '1p')"
if [[ -n "$managed_container" ]]; then
  running_image="$(docker inspect --format '{{.Config.Image}}' "$managed_container" 2>/dev/null || true)"
  expected_image="${IMAGE_NAME}:${IMAGE_VERSION}"
  if [[ -n "$running_image" && "$running_image" != "$expected_image" ]]; then
    echo "Error: this release is not the active release." >&2
    echo "Active image: $running_image" >&2
    echo "This release: $expected_image" >&2
    echo "Run uninstall.sh from the active release directory." >&2
    exit 1
  fi
fi

compose_args=(--env-file .env)
if [[ ! -f .env ]]; then
  compose_args=()
  # Compose still interpolates required service variables for `down`.
  # Authentication is not used while removing resources.
  export MCP_AUTH_TOKEN=uninstall-only
fi

echo "Stopping ${IMAGE_NAME}:${IMAGE_VERSION} ..."
docker compose "${compose_args[@]}" down --remove-orphans

if [[ "$remove_image" == true ]]; then
  echo "Removing image ${IMAGE_NAME}:${IMAGE_VERSION} ..."
  docker image rm "${IMAGE_NAME}:${IMAGE_VERSION}"
else
  echo "Preserved image ${IMAGE_NAME}:${IMAGE_VERSION}"
fi

echo "Uninstalled ${IMAGE_NAME}:${IMAGE_VERSION}"
echo "Preserved: $DEPLOY_DIR/.env, $DEPLOY_DIR/logs, and the release files"
