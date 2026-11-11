#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="$ROOT_DIR/easeim-mcp-server"
RELEASE_DIR="${RELEASE_DIR:-$ROOT_DIR/releases}"
VERSION_FILE="$RELEASE_DIR/.version"
HISTORY_FILE="$RELEASE_DIR/.history"
IMAGE_NAME="${IMAGE_NAME:-easeim-mcp-server}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Error: Node.js and npm are required for packaging." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$NODE_MAJOR" -lt 18 ]]; then
  echo "Error: Node.js 18 or newer is required." >&2
  exit 1
fi

if ! [[ "$KEEP_RELEASES" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: KEEP_RELEASES must be a positive integer." >&2
  exit 1
fi

if [[ ! -d "$APP_DIR/node_modules" ]]; then
  echo "Error: dependencies are missing. Run npm run prepare first." >&2
  exit 1
fi

if ! node -e 'const m = require(process.argv[1]); if (m.upstreamOnly !== true) process.exit(1)' "$APP_DIR/data/docs/manifest.json" 2>/dev/null; then
  echo "Error: GitHub document data is missing or outdated. Run npm run docs:daily first." >&2
  exit 1
fi

mkdir -p "$RELEASE_DIR"

if [[ -f "$VERSION_FILE" ]]; then
  CURRENT_VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
else
  CURRENT_VERSION="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' "$APP_DIR/package.json" | head -n 1)"
fi

if ! [[ "$CURRENT_VERSION" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  echo "Error: invalid current version: $CURRENT_VERSION" >&2
  exit 1
fi

NEXT_VERSION="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((10#${BASH_REMATCH[3]} + 1))"
PACKAGE_NAME="${IMAGE_NAME}-v${NEXT_VERSION}"
ARTIFACT_PATH="$RELEASE_DIR/${PACKAGE_NAME}.tar.gz"
STAGE_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/easeim-release.XXXXXX")"
BUNDLE_DIR="$STAGE_ROOT/$PACKAGE_NAME"
RUNTIME_DIR="$BUNDLE_DIR/runtime"

cleanup() {
  rm -rf -- "$STAGE_ROOT"
  rm -f -- "${ARTIFACT_PATH}.tmp"
}
trap cleanup EXIT

echo "Building TypeScript ..."
npm --prefix "$APP_DIR" run build

echo "Collecting runtime files ..."
mkdir -p "$RUNTIME_DIR"
cp -R "$APP_DIR/dist" "$RUNTIME_DIR/dist"
cp -R "$APP_DIR/data" "$RUNTIME_DIR/data"
cp -R "$APP_DIR/node_modules" "$RUNTIME_DIR/node_modules"
cp "$APP_DIR/package.json" "$APP_DIR/package-lock.json" "$RUNTIME_DIR/"

# Work on the staging copy only. This removes TypeScript and other dev packages
# without changing the developer's local node_modules directory.
npm --prefix "$RUNTIME_DIR" prune --omit=dev --ignore-scripts --no-audit --no-fund

# A native addon built on macOS cannot run in a Linux container. The current
# production dependency graph is pure JavaScript; fail early if that changes.
NATIVE_ADDON="$(find "$RUNTIME_DIR/node_modules" -type f -name '*.node' -print -quit)"
if [[ -n "$NATIVE_ADDON" ]]; then
  echo "Error: production dependency contains a platform-specific native addon:" >&2
  echo "  $NATIVE_ADDON" >&2
  echo "Use a Linux build environment before packaging." >&2
  exit 1
fi

cp "$ROOT_DIR/deploy/docker-compose.yml" "$BUNDLE_DIR/docker-compose.yml"
cp "$ROOT_DIR/deploy/Dockerfile.runtime" "$BUNDLE_DIR/Dockerfile"
cp "$ROOT_DIR/deploy/deploy.sh" "$BUNDLE_DIR/deploy.sh"
cp "$ROOT_DIR/deploy/upgrade.sh" "$BUNDLE_DIR/upgrade.sh"
cp "$ROOT_DIR/deploy/uninstall.sh" "$BUNDLE_DIR/uninstall.sh"
cp "$ROOT_DIR/deploy/README.md" "$BUNDLE_DIR/README.md"
cp "$ROOT_DIR/.env.example" "$BUNDLE_DIR/.env.example"
printf '%s\n' "$NEXT_VERSION" > "$BUNDLE_DIR/VERSION"
printf '%s\n' "$IMAGE_NAME" > "$BUNDLE_DIR/IMAGE_NAME"
printf '.env\nlogs\n' > "$BUNDLE_DIR/.dockerignore"
chmod +x "$BUNDLE_DIR/deploy.sh" "$BUNDLE_DIR/upgrade.sh" "$BUNDLE_DIR/uninstall.sh"

echo "Creating $ARTIFACT_PATH ..."
# macOS can encode extended attributes as AppleDouble `._*` files. Strip the
# staging copy and disable metadata emission so Linux extraction stays clean.
if command -v xattr >/dev/null 2>&1; then
  xattr -cr "$BUNDLE_DIR"
fi
COPYFILE_DISABLE=1 tar --no-xattrs -C "$STAGE_ROOT" -czf "${ARTIFACT_PATH}.tmp" "$PACKAGE_NAME"
mv "${ARTIFACT_PATH}.tmp" "$ARTIFACT_PATH"

# Commit version state only after compilation and archive creation succeed.
printf '%s\n' "$NEXT_VERSION" > "$VERSION_FILE"
printf '%s\n' "$(basename -- "$ARTIFACT_PATH")" >> "$HISTORY_FILE"

while [[ "$(wc -l < "$HISTORY_FILE" | tr -d '[:space:]')" -gt "$KEEP_RELEASES" ]]; do
  OLD_ARTIFACT="$(head -n 1 "$HISTORY_FILE")"
  rm -f -- "$RELEASE_DIR/$OLD_ARTIFACT"
  sed '1d' "$HISTORY_FILE" > "${HISTORY_FILE}.tmp"
  mv "${HISTORY_FILE}.tmp" "$HISTORY_FILE"
done

echo
echo "Release ready: $ARTIFACT_PATH"
echo "Version:       $NEXT_VERSION"
echo "Docker was not required on this machine."
echo
echo "Server deployment:"
echo "  tar -xzf $(basename -- "$ARTIFACT_PATH")"
echo "  cd $PACKAGE_NAME"
echo "  cp .env.example .env"
echo "  # Edit .env, then run:"
echo "  ./deploy.sh"
echo
echo "Upgrade from the active release directory:"
echo "  ./upgrade.sh /path/to/$(basename -- "$ARTIFACT_PATH")"
