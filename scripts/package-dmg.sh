#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="Bilayer"
PROJECT_DIR="$ROOT_DIR/SafariApp/$APP_NAME"
PROJECT_FILE="$PROJECT_DIR/$APP_NAME.xcodeproj"
PACKAGE_JSON="$ROOT_DIR/package.json"
BUILD_DIR="$ROOT_DIR/build"
DERIVED_DATA="$BUILD_DIR/DerivedData"
DIST_DIR="$ROOT_DIR/dist"
STAGING_DIR="$BUILD_DIR/dmg-staging"
CONFIGURATION="${CONFIGURATION:-Release}"
DMG_FORMAT="${DMG_FORMAT:-UDZO}"
SIGNING_IDENTITY="${CODE_SIGN_IDENTITY:--}"

# WXT 是唯一产物来源：先构建 .output/safari-mv3（package.json 的 build:safari 就是 wxt build -b safari）
npm run build:safari

# 每次都重新生成工程：converter 带 --force，确定性重建并重新套用版本号与 MACOSX_DEPLOYMENT_TARGET；
# 只在工程缺失时生成会让已存在的 SafariApp 停留在旧版本号、旧系统下限和旧产物上
"$ROOT_DIR/scripts/create-safari-project.sh"

source "$ROOT_DIR/scripts/xcode-env.sh"

if ! resolve_developer_dir xcodebuild; then
  echo "xcodebuild is unavailable. Install full Xcode and select it with xcode-select."
  exit 1
fi

if ! command -v hdiutil >/dev/null 2>&1; then
  echo "hdiutil is unavailable."
  exit 1
fi

# 版本唯一来源是根 package.json
VERSION="$(node -p "require('$PACKAGE_JSON').version")"
APP_PATH="$DERIVED_DATA/Build/Products/$CONFIGURATION/$APP_NAME.app"
# 一次打包只取一次时间；工程里的 CURRENT_PROJECT_VERSION 保持确定性，构建时由命令行覆盖
BUILD_STAMP="$(node "$ROOT_DIR/scripts/build-metadata.mjs" stamp)"
BUILD_NUMBER="$(node "$ROOT_DIR/scripts/build-metadata.mjs" number "$BUILD_STAMP")"
DMG_PATH="$DIST_DIR/$(node "$ROOT_DIR/scripts/build-metadata.mjs" artifact "$VERSION" "$BUILD_STAMP" .dmg)"

mkdir -p "$BUILD_DIR" "$DIST_DIR"

xcodebuild \
  -project "$PROJECT_FILE" \
  -scheme "$APP_NAME" \
  -configuration "$CONFIGURATION" \
  -derivedDataPath "$DERIVED_DATA" \
  -destination "platform=macOS" \
  -quiet \
  CODE_SIGN_IDENTITY="$SIGNING_IDENTITY" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  build

if [[ ! -d "$APP_PATH" ]]; then
  echo "Built app was not found at: $APP_PATH"
  exit 1
fi

AUDIT_ARGS=("$APP_PATH" "$ROOT_DIR/.output/safari-mv3" "$BUILD_NUMBER")
if [[ "$SIGNING_IDENTITY" == "-" ]]; then
  AUDIT_ARGS=(--staging "${AUDIT_ARGS[@]}")
fi
node "$ROOT_DIR/scripts/audit-safari-app.mjs" "${AUDIT_ARGS[@]}"

rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR"
/usr/bin/ditto "$APP_PATH" "$STAGING_DIR/$APP_NAME.app"
ln -s /Applications "$STAGING_DIR/Applications"

rm -f "$DMG_PATH"
hdiutil create \
  -volname "$APP_NAME" \
  -srcfolder "$STAGING_DIR" \
  -ov \
  -format "$DMG_FORMAT" \
  "$DMG_PATH"

echo "DMG created at $DMG_PATH"
