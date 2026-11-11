#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_SOURCE="$(cd -- "$TEST_DIR/.." && pwd)"
TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/easeim-deploy-test.XXXXXX")"
TEST_ROOT="$(cd "$TEST_ROOT" && pwd -P)"
trap 'rm -rf -- "$TEST_ROOT"' EXIT

FAKE_BIN="$TEST_ROOT/bin"
INSTALL_ROOT="$TEST_ROOT/install"
BUNDLE_ROOT="$TEST_ROOT/bundles"
OLD_RELEASE="$INSTALL_ROOT/easeim-mcp-server-v1.0.0"
SUCCESS_BUNDLE="$BUNDLE_ROOT/easeim-mcp-server-v1.0.1"
SUCCESS_RELEASE="$INSTALL_ROOT/easeim-mcp-server-v1.0.1"
FAILED_BUNDLE="$BUNDLE_ROOT/easeim-mcp-server-v1.0.2"
FAILED_RELEASE="$INSTALL_ROOT/easeim-mcp-server-v1.0.2"
SHARED_LOG_DIR="$TEST_ROOT/shared-logs"
DOCKER_LOG="$TEST_ROOT/docker.log"
SUCCESS_ARCHIVE="$TEST_ROOT/easeim-mcp-server-v1.0.1.tar.gz"
FAILED_ARCHIVE="$TEST_ROOT/easeim-mcp-server-v1.0.2.tar.gz"
mkdir -p "$FAKE_BIN" "$OLD_RELEASE" "$BUNDLE_ROOT" "$SHARED_LOG_DIR"
cp "$TEST_DIR/fixtures/docker" "$FAKE_BIN/docker"
cp "$TEST_DIR/fixtures/curl" "$FAKE_BIN/curl"
chmod +x "$FAKE_BIN/docker" "$FAKE_BIN/curl"

prepare_release() {
  local release_dir="$1"
  local version="$2"
  mkdir -p "$release_dir/runtime"
  cp "$DEPLOY_SOURCE/deploy.sh" "$release_dir/deploy.sh"
  cp "$DEPLOY_SOURCE/upgrade.sh" "$release_dir/upgrade.sh"
  cp "$DEPLOY_SOURCE/docker-compose.yml" "$release_dir/docker-compose.yml"
  cp "$DEPLOY_SOURCE/../.env.example" "$release_dir/.env.example"
  touch "$release_dir/Dockerfile"
  printf '%s\n' 'easeim-mcp-server' > "$release_dir/IMAGE_NAME"
  printf '%s\n' "$version" > "$release_dir/VERSION"
  chmod +x "$release_dir/deploy.sh" "$release_dir/upgrade.sh"
}

prepare_release "$OLD_RELEASE" '1.0.0'
prepare_release "$SUCCESS_BUNDLE" '1.0.1'
prepare_release "$FAILED_BUNDLE" '1.0.2'
tar -C "$BUNDLE_ROOT" -czf "$SUCCESS_ARCHIVE" "$(basename -- "$SUCCESS_BUNDLE")"
tar -C "$BUNDLE_ROOT" -czf "$FAILED_ARCHIVE" "$(basename -- "$FAILED_BUNDLE")"
cat > "$OLD_RELEASE/.env" <<EOF
PORT=3100
MCP_AUTH_TOKEN=existing-secret
MCP_JSON_RESPONSE=false
EASEIM_LOG_DIR=$SHARED_LOG_DIR
IMAGE_NAME=easeim-mcp-server
IMAGE_VERSION=1.0.0
EOF

run_upgrade() {
  local active_release="$1"
  local archive="$2"
  local health="$3"
  local previous_image="$4"
  local container_release="${5:-$active_release}"
  (
    cd "$active_release"
    PATH="$FAKE_BIN:$PATH" \
      FAKE_DOCKER_LOG="$DOCKER_LOG" \
      FAKE_OLD_RELEASE="$container_release" \
      FAKE_PREVIOUS_IMAGE="$previous_image" \
      FAKE_SHARED_LOG_DIR="$SHARED_LOG_DIR" \
      FAKE_NEW_HEALTH="$health" \
      EASEIM_INSTALL_ROOT="$INSTALL_ROOT" \
      EASEIM_HEALTH_CHECK_RETRIES=1 \
      EASEIM_HEALTH_CHECK_INTERVAL=0 \
      ./upgrade.sh "$archive"
  )
}

run_upgrade "$OLD_RELEASE" "$SUCCESS_ARCHIVE" 'healthy' 'easeim-mcp-server:1.0.0'
grep -qx 'MCP_AUTH_TOKEN=existing-secret' "$SUCCESS_RELEASE/.env"
grep -qx 'IMAGE_VERSION=1.0.1' "$SUCCESS_RELEASE/.env"
grep -qx "EASEIM_LOG_DIR=$SHARED_LOG_DIR" "$SUCCESS_RELEASE/.env"
[[ "$(readlink "$INSTALL_ROOT/current")" == 'easeim-mcp-server-v1.0.1' ]]

: > "$DOCKER_LOG"
# An older directory must not supply the new release's configuration or rollback target.
if run_upgrade "$OLD_RELEASE" "$FAILED_ARCHIVE" 'healthy' 'easeim-mcp-server:1.0.1' "$SUCCESS_RELEASE"; then
  echo 'Expected upgrade from a stale release to fail.' >&2
  exit 1
fi
[[ ! -e "$FAILED_RELEASE" ]]
! grep -q 'docker build' "$DOCKER_LOG"

# Starting through current must resolve to the actual active release.
if run_upgrade "$INSTALL_ROOT/current" "$FAILED_ARCHIVE" 'fail' 'easeim-mcp-server:1.0.1' "$SUCCESS_RELEASE"; then
  echo 'Expected the unhealthy deployment to fail.' >&2
  exit 1
fi
grep -qx 'rollback' "$DOCKER_LOG"
grep -qx 'MCP_AUTH_TOKEN=existing-secret' "$FAILED_RELEASE/.env"
grep -qx "EASEIM_LOG_DIR=$SHARED_LOG_DIR" "$FAILED_RELEASE/.env"
[[ "$(readlink "$INSTALL_ROOT/current")" == 'easeim-mcp-server-v1.0.1' ]]

echo 'One-command upgrade, configuration reuse, stale-release rejection, symlink invocation, and automatic rollback tests passed.'
