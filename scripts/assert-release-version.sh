#!/usr/bin/env bash

set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" == true && ( "${GITHUB_EVENT_NAME:-}" != push || "${GITHUB_REF_TYPE:-}" != tag ) ]]; then
  echo "::error::GitHub Actions 仅允许 tag push 事件执行发布版本校验" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACKAGE_JSON="$ROOT_DIR/package.json"
TAG="${1:-}"

if [[ -z "$TAG" ]]; then
  echo "用法: $(basename "$0") <tag，例如 v0.3.0>" >&2
  exit 1
fi

# 与 package-chrome/firefox 打包器同一读取方式（Node 解析 JSON），避免再引入额外依赖
PACKAGE_VERSION="$(node -p "require('$PACKAGE_JSON').version")"
if ! node "$ROOT_DIR/scripts/versioning.mjs" "$ROOT_DIR/CHANGELOG.md" "$PACKAGE_VERSION" --require-release-date; then
  echo "::error::CHANGELOG.md 首个版本标题必须匹配 package.json $PACKAGE_VERSION 并包含有效发布日期" >&2
  exit 1
fi

if [[ "$TAG" != "v$PACKAGE_VERSION" ]]; then
  echo "::error::tag $TAG 必须匹配 package.json 版本对应的 v$PACKAGE_VERSION" >&2
  exit 1
fi

echo "版本一致: tag $TAG == package.json $PACKAGE_VERSION"
