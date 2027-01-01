#!/usr/bin/env bash
# [INPUT]: 暂存应用、诊断共享组和钥匙串开发身份。
# [OUTPUT]: 具备同团队及共享组权限的宿主与内置扩展。
# [POS]: 本机开发签署入口，按显式选项登记。
# [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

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

if [[ -z "$APP_PATH" || ! -d "$APP_PATH" || $# -gt 2 ]]; then
  echo "用法: $(basename "$0") <path/to/App.app> [--no-register|--register]" >&2
  exit 1
fi

shopt -s nullglob
APPEX_PATHS=("$APP_PATH/Contents/PlugIns/"*.appex)
if (( ${#APPEX_PATHS[@]} != 1 )); then
  echo "错误: $APP_PATH/Contents/PlugIns/ 应有且仅有一个 .appex" >&2
  exit 1
fi
for component in "$APP_PATH" "$APP_PATH/Contents" "$APP_PATH/Contents/PlugIns" "${APPEX_PATHS[@]}"; do
  if [[ -L "$component" || ! -d "$component" ]]; then
    echo "错误: 签名目标必须为实际目录 $component" >&2
    exit 1
  fi
done

if ! command -v codesign >/dev/null 2>&1; then
  echo "错误: 未找到 codesign，请安装 Xcode 命令行工具。" >&2
  exit 1
fi

# 同名证书可跨团队或已续签。只把当前有效且匹配团队的身份指纹交给 codesign。
SIGNING_HASH="$(node --input-type=module - "$EXPECTED_TEAM_ID" "${CERT_NAME:-}" <<'NODE'
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
const [team, requested] = process.argv.slice(2);
const security = (...args) => {
  const result = spawnSync("/usr/bin/security", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout : "";
};
const identities = security("find-identity", "-v", "-p", "codesigning");
const valid = new Set(Array.from(identities.matchAll(/^\s*\d+\)\s+([\dA-F]{40})\s+/gmi), match => match[1].toUpperCase()));
if (!valid.size) process.exit(0);
const chain = security("find-certificate", "-a", "-c", "Apple Development:", "-p");
for (const pem of chain.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) ?? []) {
  const cert = new X509Certificate(pem);
  const fields = cert.subject.split("\n");
  const name = fields.find(field => field.startsWith("CN="))?.slice(3);
  const fingerprint = cert.fingerprint.replaceAll(":", "");
  if (!valid.has(fingerprint) || !fields.includes("OU=" + team)) continue;
  if (!name?.startsWith("Apple Development:") || (requested && name !== requested)) continue;
  console.log(fingerprint);
  break;
}
NODE
)"
if [[ -z "$SIGNING_HASH" ]]; then
  echo "未找到团队匹配的有效 Apple Development 身份，已停止签名。" >&2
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

echo "==> 使用匹配团队的 Apple Development 身份签名"

find "$APP_PATH" -type f -name "*.dylib" -exec codesign -f -s "$SIGNING_HASH" {} +

for appex in "${APPEX_PATHS[@]}"; do
  codesign -f -s "$SIGNING_HASH" --entitlements "$TMP_DIR/appex.entitlements" "$appex"
done

codesign -f -s "$SIGNING_HASH" --entitlements "$TMP_DIR/app.entitlements" "$APP_PATH"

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
