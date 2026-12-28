#!/usr/bin/env bash
# [INPUT]: WXT Safari 产物、Xcode 宿主、注册助手、安装说明与可选开发签名。
# [OUTPUT]: 临时签名 DMG 或仅供本机测试的开发签名 DMG。
# [POS]: macOS 磁盘映像构建与暂存审计入口。退出时撤销本次 Xcode 副本登记。
# [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
APP_NAME="Bilayer"
PROJECT_DIR="$ROOT_DIR/SafariApp/$APP_NAME"
PROJECT_FILE="$PROJECT_DIR/$APP_NAME.xcodeproj"
PACKAGE_JSON="$ROOT_DIR/package.json"
BUILD_DIR="$ROOT_DIR/build"
DERIVED_DATA="$BUILD_DIR/DerivedData"
DIST_DIR="$ROOT_DIR/dist"
STAGING_DIR="$BUILD_DIR/dmg-staging"
CONFIGURATION="${CONFIGURATION:-Release}"
case "$CONFIGURATION" in
  Debug|Release) ;;
  *) echo "CONFIGURATION must be Debug or Release." >&2; exit 1 ;;
esac
DMG_FORMAT="${DMG_FORMAT:-UDZO}"
SIGNING_IDENTITY="${CODE_SIGN_IDENTITY:--}"
SUFFIX=".dmg"
if [[ $# == 1 && "$1" == "--local" ]]; then
  STAGING_DIR="$BUILD_DIR/dmg-development"
  DIST_DIR="$DIST_DIR/local"
  SUFFIX="-safari-development.dmg"
  SIGNING_IDENTITY="-"
elif [[ $# != 0 ]]; then
  echo "用法: package-dmg.sh [--local]" >&2
  exit 1
fi

# WXT 是唯一产物来源：先构建 .output/safari-mv3（package.json 的 build:safari 就是 wxt build -b safari）
npm run build:safari

# 每次都重新生成工程：converter 带 --force，确定性重建并重新套用版本号与 MACOSX_DEPLOYMENT_TARGET；
# 只在工程缺失时生成会让已存在的 SafariApp 停留在旧版本号、旧系统下限和旧产物上
"$ROOT_DIR/scripts/create-safari-project.sh"

source "$ROOT_DIR/scripts/xcode-env.sh"
source "$ROOT_DIR/scripts/safari-registration.sh"

if ! resolve_developer_dir xcodebuild; then
  echo "xcodebuild is unavailable. Install full Xcode and select it with xcode-select."
  exit 1
fi

if ! command -v hdiutil >/dev/null 2>&1; then
  echo "hdiutil is unavailable."
  exit 1
fi

# 版本唯一来源是根 package.json
VERSION="$(node -p 'require(process.argv[1]).version' "$PACKAGE_JSON")"
APP_PATH="$DERIVED_DATA/Build/Products/$CONFIGURATION/$APP_NAME.app"
PLUGIN_PATH="Contents/PlugIns/$APP_NAME Extension.appex"
BUILT_APPEX="$APP_PATH/$PLUGIN_PATH"
STAGED_APP="$STAGING_DIR/$APP_NAME.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
# 一次打包只取一次时间；工程里的 CURRENT_PROJECT_VERSION 保持确定性，构建时由命令行覆盖
BUILD_STAMP="$(node "$ROOT_DIR/scripts/build-metadata.mjs" stamp)"
BUILD_NUMBER="$(node "$ROOT_DIR/scripts/build-metadata.mjs" number "$BUILD_STAMP")"
DMG_PATH="$DIST_DIR/$(node "$ROOT_DIR/scripts/build-metadata.mjs" artifact "$VERSION" "$BUILD_STAMP" "$SUFFIX")"

# Xcode 会向系统登记生成的宿主。定位只取本次构建路径，不查询其他安装或工作树。
cleanup_build_copy() {
  if safari_check_output_path "$ROOT_DIR" "$BUILT_APPEX" && [[ -d "$BUILT_APPEX" ]]; then
    unregister_safari_copy "$BUILT_APPEX" "$LSREGISTER"
  fi
}

safari_check_output_path "$ROOT_DIR" "$BUILT_APPEX"
safari_check_output_path "$ROOT_DIR" "$STAGING_DIR"
safari_check_output_path "$ROOT_DIR" "$DMG_PATH"
mkdir -p "$BUILD_DIR" "$DIST_DIR"
trap cleanup_build_copy EXIT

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

safari_check_output_path "$ROOT_DIR" "$BUILT_APPEX"
if [[ ! -d "$APP_PATH" ]]; then
  echo "Built app was not found at: $APP_PATH"
  exit 1
fi

AUDIT_ARGS=("$APP_PATH" "$ROOT_DIR/.output/safari-mv3" "$BUILD_NUMBER")
if [[ "$SIGNING_IDENTITY" == "-" ]]; then
  AUDIT_ARGS=(--staging "${AUDIT_ARGS[@]}")
fi
node "$ROOT_DIR/scripts/audit-safari-app.mjs" "${AUDIT_ARGS[@]}"

safari_check_output_path "$ROOT_DIR" "$STAGING_DIR"
rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR"
/usr/bin/ditto "$APP_PATH" "$STAGED_APP"
if [[ "${1:-}" == "--local" ]]; then
  safari_check_output_path "$ROOT_DIR" "$STAGED_APP/$PLUGIN_PATH"
  "$ROOT_DIR/scripts/sign-app.sh" "$STAGED_APP" --no-register
  codesign --verify --deep --strict "$STAGED_APP"
  node "$ROOT_DIR/scripts/audit-safari-app.mjs" "$STAGED_APP" "$ROOT_DIR/.output/safari-mv3" "$BUILD_NUMBER"
fi
cp "$ROOT_DIR/docs/safari-install.md" "$STAGING_DIR/Start Here.txt"
ln -s /Applications "$STAGING_DIR/Applications"

safari_check_output_path "$ROOT_DIR" "$DMG_PATH"
rm -f "$DMG_PATH"
hdiutil create \
  -volname "$APP_NAME" \
  -srcfolder "$STAGING_DIR" \
  -ov \
  -format "$DMG_FORMAT" \
  "$DMG_PATH"

echo "DMG created at $DMG_PATH"
