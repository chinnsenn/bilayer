#!/usr/bin/env bash

set -euo pipefail

APP_PATH="${1:-}"
REGISTER=0
if [[ "${2:-}" == "--register" ]]; then
  REGISTER=1
elif [[ "${2:-}" == "--no-register" || -z "${2:-}" ]]; then
  REGISTER=0
else
  echo "用法: $(basename "$0") <path/to/App.app> [--no-register|--register]" >&2
  exit 1
fi

EXPECTED_TEAM_ID="${EXPECTED_TEAM_ID:-8QJCGXA7JR}"
# 诊断正文经 App Group 共享容器从 .appex 交给宿主；两侧必须声明同一个组。
# 组 id 从共享合同读出（create-safari-project.sh 用同一处来源），脚本不另抄一份。
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_GROUP_ID="$(sed -n 's/.*appGroupIdentifier = "\([^"]*\)".*/\1/p' "$ROOT_DIR/scripts/safari-native/DiagnosticsSaveContract.swift")"
if [[ "$APP_GROUP_ID" != "$EXPECTED_TEAM_ID".?* ]]; then
  echo "错误: DiagnosticsSaveContract.swift 的 appGroupIdentifier 必须以签名团队 $EXPECTED_TEAM_ID 开头" >&2
  exit 1
fi

if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "用法: $(basename "$0") <path/to/App.app> [--no-register|--register]" >&2
  exit 1
fi

if ! command -v codesign >/dev/null 2>&1; then
  echo "错误: 未找到 codesign，请安装 Xcode 命令行工具。" >&2
  exit 1
fi

# 开发验收禁止无签名或 ad-hoc 回退；证书必须是已有的 Apple Development 身份。
if [[ -z "${CERT_NAME:-}" ]]; then
  CERT_NAME="$(security find-identity -v -p codesigning 2>/dev/null \
    | grep -o 'Apple Development: [^\"]*' | head -n 1 || true)"
fi
if [[ "$CERT_NAME" != Apple\ Development:* ]]; then
  echo "错误: 需要钥匙串中的 Apple Development 证书，未找到可用身份；不会回退到 ad-hoc。" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat << EOF > "$TMP_DIR/appex.entitlements"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.app-sandbox</key>
    <true/>
    <key>com.apple.security.files.user-selected.read-only</key>
    <true/>
    <key>com.apple.security.application-groups</key>
    <array>
        <string>$APP_GROUP_ID</string>
    </array>
</dict>
</plist>
EOF

cat << EOF > "$TMP_DIR/app.entitlements"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.app-sandbox</key>
    <true/>
    <key>com.apple.security.files.user-selected.read-write</key>
    <true/>
    <key>com.apple.security.network.client</key>
    <true/>
    <key>com.apple.security.application-groups</key>
    <array>
        <string>$APP_GROUP_ID</string>
    </array>
</dict>
</plist>
EOF

echo "==> 签名身份: $CERT_NAME (TeamIdentifier=$EXPECTED_TEAM_ID, AppGroup=$APP_GROUP_ID)"

find "$APP_PATH" -name "*.dylib" -exec codesign -f -s "$CERT_NAME" {} + 2>/dev/null || true

shopt -s nullglob
APPEX_PATHS=("$APP_PATH/Contents/PlugIns/"*.appex)
if (( ${#APPEX_PATHS[@]} == 0 )); then
  echo "错误: 未在 $APP_PATH/Contents/PlugIns/ 下找到 .appex" >&2
  exit 1
fi

for appex in "${APPEX_PATHS[@]}"; do
  codesign -f -s "$CERT_NAME" --entitlements "$TMP_DIR/appex.entitlements" "$appex"
done

codesign -f -s "$CERT_NAME" --entitlements "$TMP_DIR/app.entitlements" "$APP_PATH"

for signed_target in "$APP_PATH" "${APPEX_PATHS[@]}"; do
  details="$(codesign -d --verbose=4 "$signed_target" 2>&1)"
  if ! grep -q '^TeamIdentifier=' <<< "$details" || ! grep -q "^TeamIdentifier=$EXPECTED_TEAM_ID$" <<< "$details"; then
    echo "错误: $signed_target 的 TeamIdentifier 不是 $EXPECTED_TEAM_ID" >&2
    exit 1
  fi
  if ! grep -q '^Authority=Apple Development' <<< "$details"; then
    echo "错误: $signed_target 不是 Apple Development 签名" >&2
    exit 1
  fi
done

xattr -cr "$APP_PATH"
if (( REGISTER )); then
  echo "==> 登记 LaunchServices 宿主并刷新 pluginkit 注册..."
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_PATH"
  for appex in "${APPEX_PATHS[@]}"; do
    pluginkit -r "$appex" 2>/dev/null || true
    pluginkit -a "$appex"
  done
else
  echo "==> staging 模式：跳过 pluginkit 注册。"
fi
