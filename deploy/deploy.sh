#!/usr/bin/env bash
set -Eeuo pipefail

DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$DEPLOY_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed or not available in PATH." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required for the host-side health check." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: docker compose v2 is required." >&2
  exit 1
fi

if [[ ! -f VERSION || ! -f IMAGE_NAME || ! -f Dockerfile || ! -d runtime ]]; then
  echo "Error: the deployment bundle is incomplete." >&2
  exit 1
fi

COMPOSE_PROJECT_NAME='easeim-mcp-server'
COMPOSE_SERVICE_NAME='easeim-mcp'
HEALTH_CHECK_RETRIES="${EASEIM_HEALTH_CHECK_RETRIES:-30}"
HEALTH_CHECK_INTERVAL="${EASEIM_HEALTH_CHECK_INTERVAL:-1}"
if ! [[ "$HEALTH_CHECK_RETRIES" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: EASEIM_HEALTH_CHECK_RETRIES must be a positive integer." >&2
  exit 1
fi
if ! [[ "$HEALTH_CHECK_INTERVAL" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "Error: EASEIM_HEALTH_CHECK_INTERVAL must be a non-negative number." >&2
  exit 1
fi
PREVIOUS_CONTAINER_ID="$(docker ps -aq \
  --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
  --filter "label=com.docker.compose.service=$COMPOSE_SERVICE_NAME" \
  | sed -n '1p')"
PREVIOUS_RELEASE_DIR="${EASEIM_PREVIOUS_RELEASE_DIR:-}"
PREVIOUS_IMAGE=''
PREVIOUS_WAS_RUNNING=false
PREVIOUS_LOG_DIR=''

if [[ -n "$PREVIOUS_CONTAINER_ID" ]]; then
  PREVIOUS_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$PREVIOUS_CONTAINER_ID" 2>/dev/null || true)"
  container_release_dir="$(docker inspect \
    --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' \
    "$PREVIOUS_CONTAINER_ID" 2>/dev/null || true)"
  if [[ -n "$container_release_dir" && "$container_release_dir" != '<no value>' ]]; then
    PREVIOUS_RELEASE_DIR="$container_release_dir"
  fi
  if [[ "$(docker inspect --format '{{.State.Running}}' "$PREVIOUS_CONTAINER_ID" 2>/dev/null || true)" == 'true' ]]; then
    PREVIOUS_WAS_RUNNING=true
  fi
  PREVIOUS_LOG_DIR="$(docker inspect \
    --format '{{range .Mounts}}{{if eq .Destination "/app/logs"}}{{.Source}}{{end}}{{end}}' \
    "$PREVIOUS_CONTAINER_ID" 2>/dev/null || true)"
fi
if [[ "$PREVIOUS_RELEASE_DIR" == '<no value>' ]]; then
  PREVIOUS_RELEASE_DIR=''
fi
if [[ -d "$PREVIOUS_RELEASE_DIR" ]]; then
  PREVIOUS_RELEASE_DIR="$(cd -- "$PREVIOUS_RELEASE_DIR" && pwd -P)"
fi
if [[ -z "$PREVIOUS_LOG_DIR" && -n "$PREVIOUS_RELEASE_DIR" && -d "$PREVIOUS_RELEASE_DIR/logs" ]]; then
  PREVIOUS_LOG_DIR="$(cd "$PREVIOUS_RELEASE_DIR/logs" && pwd -P)"
fi

if [[ ! -f .env ]]; then
  if [[ -n "$PREVIOUS_RELEASE_DIR" && -f "$PREVIOUS_RELEASE_DIR/.env" ]]; then
    cp -p "$PREVIOUS_RELEASE_DIR/.env" .env
    echo "Reused configuration from $PREVIOUS_RELEASE_DIR/.env"
  else
    cp .env.example .env
    echo "Created $DEPLOY_DIR/.env" >&2
    echo "Set MCP_AUTH_TOKEN in .env, then run ./deploy.sh again." >&2
    exit 1
  fi
fi

if ! grep -Eq '^MCP_AUTH_TOKEN=.+$' .env || grep -q '^MCP_AUTH_TOKEN=replace-with-a-long-random-token$' .env; then
  echo "Error: set a real MCP_AUTH_TOKEN in $DEPLOY_DIR/.env." >&2
  exit 1
fi

IMAGE_VERSION="$(tr -d '[:space:]' < VERSION)"
IMAGE_NAME="$(tr -d '[:space:]' < IMAGE_NAME)"
export IMAGE_VERSION IMAGE_NAME

# Persist release coordinates so later `docker compose --env-file .env ...`
# commands work in a fresh shell as documented.
persist_env_value() {
  local key="$1"
  local value="$2"
  local temp_file
  temp_file="$(mktemp "${TMPDIR:-/tmp}/easeim-env.XXXXXX")"
  awk -v key="$key" -v value="$value" '
    BEGIN { replaced = 0 }
    index($0, key "=") == 1 {
      if (!replaced) print key "=" value
      replaced = 1
      next
    }
    { print }
    END { if (!replaced) print key "=" value }
  ' .env > "$temp_file"
  mv "$temp_file" .env
}

persist_env_value IMAGE_NAME "$IMAGE_NAME"
persist_env_value IMAGE_VERSION "$IMAGE_VERSION"

LOG_DIR="$(sed -nE 's/^EASEIM_LOG_DIR=(.*)$/\1/p' .env | tail -n 1)"
LOG_DIR="${LOG_DIR:-$PREVIOUS_LOG_DIR}"
LOG_DIR="${LOG_DIR:-$DEPLOY_DIR/logs}"
if [[ "$LOG_DIR" != /* ]]; then
  LOG_DIR="$DEPLOY_DIR/$LOG_DIR"
fi
mkdir -p "$LOG_DIR"
LOG_DIR="$(cd "$LOG_DIR" && pwd -P)"
persist_env_value EASEIM_LOG_DIR "$LOG_DIR"

rollback_previous_release() {
  if [[ "$PREVIOUS_WAS_RUNNING" != true ]]; then
    echo "No previously running managed release is available for rollback." >&2
    return 1
  fi
  if [[ -z "$PREVIOUS_RELEASE_DIR" || "$PREVIOUS_RELEASE_DIR" == "$DEPLOY_DIR" ]]; then
    echo "Previous release directory is unavailable; automatic rollback cannot continue." >&2
    return 1
  fi
  if [[ ! -f "$PREVIOUS_RELEASE_DIR/docker-compose.yml" || ! -f "$PREVIOUS_RELEASE_DIR/.env" ]]; then
    echo "Previous release files are incomplete: $PREVIOUS_RELEASE_DIR" >&2
    return 1
  fi

  echo "Rolling back to ${PREVIOUS_IMAGE:-the previous release} ..." >&2
  if ! (
    cd "$PREVIOUS_RELEASE_DIR"
    # The new release exports these variables for its own Compose invocation.
    # Remove them so the previous release reads its image coordinates from its
    # own .env file instead of accidentally starting the failed new image.
    unset IMAGE_NAME IMAGE_VERSION
    docker compose --env-file .env up -d --remove-orphans
  ); then
    echo "Automatic rollback failed. Previous release: $PREVIOUS_RELEASE_DIR" >&2
    return 1
  fi

  local rollback_port rollback_container rollback_health rollback_response
  rollback_port="$(sed -nE 's/^PORT=(.*)$/\1/p' "$PREVIOUS_RELEASE_DIR/.env" | tail -n 1)"
  rollback_port="${rollback_port:-3000}"
  for _ in $(seq 1 "$HEALTH_CHECK_RETRIES"); do
    rollback_container="$(
      cd "$PREVIOUS_RELEASE_DIR"
      unset IMAGE_NAME IMAGE_VERSION
      docker compose --env-file .env ps -a -q easeim-mcp
    )"
    rollback_health="$(docker inspect \
      --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
      "$rollback_container" 2>/dev/null || true)"
    if [[ "$rollback_health" == 'healthy' ]] \
      && rollback_response="$(curl --fail --silent --show-error --max-time 2 "http://127.0.0.1:${rollback_port}/health" 2>/dev/null)" \
      && [[ "$rollback_response" == *'"transport":"streamable-http"'* ]]; then
      echo "Rollback completed and healthy: ${PREVIOUS_IMAGE:-$PREVIOUS_RELEASE_DIR}" >&2
      return 0
    fi
    sleep "$HEALTH_CHECK_INTERVAL"
  done
  echo "Previous release was started but did not become healthy." >&2
  return 1
}

docker build \
  --build-arg "APP_VERSION=$IMAGE_VERSION" \
  -t "${IMAGE_NAME}:${IMAGE_VERSION}" \
  .
docker run --rm \
  --user root \
  --entrypoint chown \
  -v "$LOG_DIR:/app/logs" \
  "${IMAGE_NAME}:${IMAGE_VERSION}" \
  -R node:node /app/logs
if ! docker compose --env-file .env up -d --remove-orphans; then
  echo "Error: failed to start ${IMAGE_NAME}:${IMAGE_VERSION}." >&2
  rollback_previous_release || true
  exit 1
fi

HOST_PORT="${PORT:-$(sed -nE 's/^PORT=(.*)$/\1/p' .env | tail -n 1)}"
HOST_PORT="${HOST_PORT:-3000}"
HEALTH_URL="http://127.0.0.1:${HOST_PORT}/health"

echo "Waiting for $HEALTH_URL ..."
healthy=false
health_response=''
for _ in $(seq 1 "$HEALTH_CHECK_RETRIES"); do
  container_id="$(docker compose --env-file .env ps -a -q easeim-mcp)"
  container_health="$(docker inspect \
    --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
    "$container_id" 2>/dev/null || true)"
  if [[ "$container_health" == 'healthy' ]] \
    && health_response="$(curl --fail --silent --show-error --max-time 2 "$HEALTH_URL" 2>/dev/null)" \
    && [[ "$health_response" == *'"transport":"streamable-http"'* ]]; then
    healthy=true
    break
  fi
  sleep "$HEALTH_CHECK_INTERVAL"
done

if [[ "$healthy" != true ]]; then
  echo "Error: service is not reachable from the host at $HEALTH_URL" >&2
  docker compose --env-file .env ps >&2 || true
  docker compose --env-file .env logs --tail=100 easeim-mcp >&2 || true
  rollback_previous_release || true
  exit 1
fi

if [[ -n "$PREVIOUS_RELEASE_DIR" && "$PREVIOUS_RELEASE_DIR" != "$DEPLOY_DIR" ]]; then
  printf '%s\n' "$PREVIOUS_RELEASE_DIR" > PREVIOUS_RELEASE
fi

echo "Deployed ${IMAGE_NAME}:${IMAGE_VERSION}"
echo "Health check: $HEALTH_URL"
echo "Configuration: $DEPLOY_DIR/.env"
echo "Logs: $LOG_DIR"
