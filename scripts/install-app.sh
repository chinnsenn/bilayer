#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="Bilayer"
PROJECT_DIR="$ROOT_DIR/SafariApp/$APP_NAME"
PROJECT_FILE="$PROJECT_DIR/$APP_NAME.xcodeproj"
BUILD_DIR="$ROOT_DIR/build"
DERIVED_DATA="$BUILD_DIR/DerivedData"
CONFIGURATION="${CONFIGURATION:-Release}"

DEST_APP="/Applications/$APP_NAME.app"
DEST_APPEX="$DEST_APP/Contents/PlugIns/$APP_NAME Extension.appex"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

# 每次先构建 WXT 产物并重新生成工程，保持版本与资源对应当前源码
echo "==> 正在构建扩展并生成 Xcode 工程..."
npm --prefix "$ROOT_DIR" run build:safari
"$ROOT_DIR/scripts/create-safari-project.sh"

source "$ROOT_DIR/scripts/xcode-env.sh"
source "$ROOT_DIR/scripts/safari-registration.sh"

if ! resolve_developer_dir xcodebuild; then
  echo "错误: 未找到 xcodebuild，请确保安装了 Xcode 并设置了 xcode-select。"
  exit 1
fi

echo "==> 1. 正在编译 $CONFIGURATION 版本..."
mkdir -p "$BUILD_DIR"
# 本机安装同样带单调递增的 CFBundleVersion，便于区分同版本号的多次安装
BUILD_NUMBER="$(node "$ROOT_DIR/scripts/build-metadata.mjs" number "$(node "$ROOT_DIR/scripts/build-metadata.mjs" stamp)")"
xcodebuild \
  -project "$PROJECT_FILE" \
  -scheme "$APP_NAME" \
  -configuration "$CONFIGURATION" \
  -derivedDataPath "$DERIVED_DATA" \
  -destination "platform=macOS" \
  -quiet \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  build

BUILT_APP="$DERIVED_DATA/Build/Products/$CONFIGURATION/$APP_NAME.app"
if [[ ! -d "$BUILT_APP" ]]; then
  echo "错误: 编译产物不存在: $BUILT_APP"
  exit 1
fi

echo "==> 2. 撤销构建副本及其他同 ID 副本的 pluginkit / LaunchServices 登记..."
BUILT_APPEX="$BUILT_APP/Contents/PlugIns/$APP_NAME Extension.appex"
EXTENSION_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$BUILT_APPEX/Contents/Info.plist")"
REGISTRATION_OUTPUT="$(/usr/bin/pluginkit -m -v -A -D -i "$EXTENSION_ID")"
REGISTERED_APPEXES="$(node "$ROOT_DIR/scripts/safari-registration.mjs" paths "$EXTENSION_ID" <<< "$REGISTRATION_OUTPUT")"

# Xcode 的 RegisterWithLaunchServices 可能先登记了构建产物；即使查询未列出，也显式撤销。
unregister_safari_copy "$BUILT_APPEX" "$LSREGISTER"
while IFS= read -r stale_appex; do
  [[ -n "$stale_appex" ]] || continue
  [[ "$stale_appex" != "$DEST_APPEX" && "$stale_appex" != "$BUILT_APPEX" ]] || continue
  echo "==> 撤销副本登记: $stale_appex"
  unregister_safari_copy "$stale_appex" "$LSREGISTER"
done <<< "$REGISTERED_APPEXES"

echo "==> 3. 正在覆盖安装到 $DEST_APP..."
rm -rf "$DEST_APP"
/usr/bin/ditto "$BUILT_APP" "$DEST_APP"

echo "==> 4. 签名、清除隔离属性并注册安装副本的宿主与扩展..."
"$ROOT_DIR/scripts/sign-app.sh" "$DEST_APP" --register

echo "==> 5. 激活宿主 App..."
# 覆盖安装后仍在运行的旧宿主会继续服务旧的诊断保存逻辑：先结束它，再启动新二进制。
pkill -f "$DEST_APP/Contents/MacOS/$APP_NAME" 2>/dev/null || true
launched=0
for _ in 1 2 3; do
  # 刚结束旧进程时 LaunchServices 会短暂报 -600（procNotFound）；重试即可，不降级签名。
  if open "$DEST_APP" 2>/dev/null; then launched=1; break; fi
  sleep 1
done
if (( launched == 0 )); then
  echo "错误: 无法启动 $DEST_APP" >&2
  exit 1
fi

echo "==> 6. 检查全部版本与副本的实际登记路径..."
/usr/bin/pluginkit -m -v -A -D -i "$EXTENSION_ID" \
  | node "$ROOT_DIR/scripts/safari-registration.mjs" verify "$EXTENSION_ID" "$DEST_APPEX"

echo "==> 🎉 搞定！最新扩展已成功覆盖至 $DEST_APP"
