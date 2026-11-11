#!/usr/bin/env bash
set -Eeuo pipefail

DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
INSTALL_ROOT="${EASEIM_INSTALL_ROOT:-$(dirname -- "$DEPLOY_DIR")}"

usage() {
  cat <<'EOF'
Usage: ./upgrade.sh <easeim-mcp-server-vX.Y.Z.tar.gz>

Extracts a new release beside the current release, reuses the current .env and
log directory, deploys it, and leaves deploy.sh to roll back automatically if
the new release fails to start or become healthy.
EOF
}

if [[ $# -ne 1 || "$1" == '-h' || "$1" == '--help' ]]; then
  usage
  [[ $# -eq 1 ]] && exit 0 || exit 2
fi

if [[ ! -d "$(dirname -- "$1")" ]]; then
  echo "Error: release archive directory not found: $(dirname -- "$1")" >&2
  exit 1
fi
ARCHIVE_DIR="$(cd -- "$(dirname -- "$1")" && pwd)"
ARCHIVE="$ARCHIVE_DIR/$(basename -- "$1")"
if [[ ! -f "$ARCHIVE" ]]; then
  echo "Error: release archive not found: $ARCHIVE" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Error: Docker with the Compose v2 plugin is required." >&2
  exit 1
fi

active_container="$(docker ps -aq \
  --filter 'label=com.docker.compose.project=easeim-mcp-server' \
  --filter 'label=com.docker.compose.service=easeim-mcp' \
  | sed -n '1p')"
if [[ -n "$active_container" ]]; then
  active_dir="$(docker inspect \
    --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' \
    "$active_container")"
  if [[ -n "$active_dir" && "$active_dir" != '<no value>' ]]; then
    active_dir="$(cd -- "$active_dir" && pwd -P)"
    if [[ "$active_dir" != "$DEPLOY_DIR" ]]; then
      echo "Error: run upgrade.sh from the active release directory: $active_dir" >&2
      exit 1
    fi
  fi
fi

mkdir -p "$INSTALL_ROOT"
INSTALL_ROOT="$(cd "$INSTALL_ROOT" && pwd -P)"
STAGE_DIR="$(mktemp -d "$INSTALL_ROOT/.easeim-upgrade.XXXXXX")"
cleanup() {
  rm -rf -- "$STAGE_DIR"
}
trap cleanup EXIT

archive_entry=''
top_level=''
while IFS= read -r archive_entry; do
  if [[ -z "$archive_entry" || "$archive_entry" == /* || "$archive_entry" == ../* || "$archive_entry" == *'/../'* ]]; then
    echo "Error: unsafe archive entry: $archive_entry" >&2
    exit 1
  fi
  entry_top="${archive_entry%%/*}"
  if [[ -z "$top_level" ]]; then
    top_level="$entry_top"
  elif [[ "$top_level" != "$entry_top" ]]; then
    echo "Error: archive must contain exactly one top-level release directory." >&2
    exit 1
  fi
done < <(tar -tzf "$ARCHIVE")

if [[ ! "$top_level" =~ ^easeim-mcp-server-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Error: unexpected release directory: $top_level" >&2
  exit 1
fi

TARGET_DIR="$INSTALL_ROOT/$top_level"
if [[ -e "$TARGET_DIR" ]]; then
  echo "Error: target release already exists: $TARGET_DIR" >&2
  exit 1
fi

echo "Extracting $(basename -- "$ARCHIVE") ..."
tar -xzf "$ARCHIVE" -C "$STAGE_DIR"
if [[ ! -x "$STAGE_DIR/$top_level/deploy.sh" ]]; then
  echo "Error: release bundle does not contain an executable deploy.sh." >&2
  exit 1
fi
mv "$STAGE_DIR/$top_level" "$TARGET_DIR"

if [[ -f "$DEPLOY_DIR/.env" && ! -f "$TARGET_DIR/.env" ]]; then
  cp -p "$DEPLOY_DIR/.env" "$TARGET_DIR/.env"
fi

echo "Upgrading to $top_level ..."
if ! (cd "$TARGET_DIR" && EASEIM_PREVIOUS_RELEASE_DIR="$DEPLOY_DIR" ./deploy.sh); then
  echo "Upgrade failed. The previous release rollback was attempted automatically." >&2
  echo "Failed release files were preserved at $TARGET_DIR for diagnostics." >&2
  exit 1
fi

CURRENT_LINK="$INSTALL_ROOT/current"
if [[ ! -e "$CURRENT_LINK" || -L "$CURRENT_LINK" ]]; then
  ln -sfn "$top_level" "$CURRENT_LINK"
else
  echo "Warning: $CURRENT_LINK is not a symlink; it was not changed." >&2
fi

echo "Upgrade completed: $TARGET_DIR"
echo "Current release: $CURRENT_LINK"
