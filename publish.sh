#!/usr/bin/env bash
# Publish this package to npm using a token. Nothing is committed or pushed.
#
#   NPM_TOKEN=npm_xxx ./publish.sh              publish the version in package.json
#   NPM_TOKEN=npm_xxx BUMP=patch ./publish.sh   bump first (patch|minor|major)
#   DRY_RUN=1 ./publish.sh                      run checks + `npm publish --dry-run`
#
# The token goes into a temporary npm userconfig outside the repo that is
# deleted on exit (success or failure), so it never lands in the synced tree.
set -euo pipefail
cd "$(dirname "$0")"

PKG_NAME=$(node -p "require('./package.json').name")

if [ -z "${DRY_RUN:-}" ] && [ -z "${NPM_TOKEN:-}" ]; then
  echo "Error: NPM_TOKEN is not set. Usage: NPM_TOKEN=... ./publish.sh" >&2
  exit 1
fi

if [ -n "${BUMP:-}" ]; then
  case "$BUMP" in patch|minor|major) ;; *) echo "Error: BUMP must be patch, minor or major" >&2; exit 1 ;; esac
  npm version "$BUMP" --no-git-tag-version >/dev/null
fi
VERSION=$(node -p "require('./package.json').version")
echo "Publishing ${PKG_NAME}@${VERSION}"

if npm view "${PKG_NAME}@${VERSION}" version >/dev/null 2>&1; then
  echo "Error: ${PKG_NAME}@${VERSION} is already on npm. Bump the version (or use BUMP=patch)." >&2
  exit 1
fi

echo "Installing, testing and building..."
npm ci --no-audit --no-fund
npm test
npm run typecheck
npm run build

if [ -n "${DRY_RUN:-}" ]; then
  npm publish --access public --dry-run
  exit 0
fi

NPMRC=$(mktemp "${TMPDIR:-/tmp}/npmrc.XXXXXX")
trap 'rm -f "$NPMRC"' EXIT
chmod 600 "$NPMRC"
printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$NPMRC"

NPM_CONFIG_USERCONFIG="$NPMRC" npm publish --access public
echo "Published ${PKG_NAME}@${VERSION}: https://www.npmjs.com/package/${PKG_NAME}/v/${VERSION}"
