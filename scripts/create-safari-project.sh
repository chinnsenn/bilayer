#!/usr/bin/env bash
# [INPUT]: WXT Safari 扩展与欢迎页资源、宿主模板和 converter。
# [OUTPUT]: 写入版本、扩展标识及原生资源的 Xcode 工程。
# [POS]: Safari 宿主工程的确定性生成入口。
# [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# WXT 的唯一产物目录；先跑 npm run build:safari，本脚本不再自行构建
EXTENSION_DIR="$ROOT_DIR/.output/safari-mv3"
PROJECT_DIR="$ROOT_DIR/SafariApp"
APP_NAME="Bilayer"
BUNDLE_ID="${BUNDLE_ID:-com.chinnsenn.bilayer}"
DEBUG_BUNDLE_ID="${DEBUG_BUNDLE_ID:-$BUNDLE_ID.dev}"
PBXPROJ="$PROJECT_DIR/$APP_NAME/$APP_NAME.xcodeproj/project.pbxproj"
JSON_PROJECT="$PROJECT_DIR/$APP_NAME/$APP_NAME.xcodeproj/project.xcproj"
APP_INFO_PLIST="$PROJECT_DIR/$APP_NAME/$APP_NAME/Info.plist"
VERSION="$(node -p "require('$ROOT_DIR/package.json').version")"
IFS=. read -r VERSION_MAJOR VERSION_MINOR VERSION_PATCH <<< "$VERSION"
BUILD_VERSION="$((10#$VERSION_MAJOR * 10000 + 10#$VERSION_MINOR * 100 + 10#$VERSION_PATCH))"

# converter 把构建机的 SDK 版本写进工程级 MACOSX_DEPLOYMENT_TARGET（随构建机 SDK 变化），宿主 App 继承后
# LSMinimumSystemVersion 就等于该 SDK 版本：产物只能在构建机同版本 macOS 上安装，且跨机器不可复现。
# 这里显式钉住 Safari 18 所需的 macOS 13.3 下限；改这个值前先核对 wxt.config.ts 的 Safari 18 build.target。
MACOS_MIN_VERSION="13.3"

source "$ROOT_DIR/scripts/xcode-env.sh"

if [[ ! -f "$EXTENSION_DIR/manifest.json" ]]; then
  echo "Safari build output is missing: $EXTENSION_DIR/manifest.json" >&2
  echo "Run: npm run build:safari" >&2
  exit 1
fi

if ! resolve_developer_dir safari-web-extension-converter; then
  echo "safari-web-extension-converter is unavailable."
  echo "Install full Xcode, then run:"
  echo "  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer"
  echo "Or set DEVELOPER_DIR to an installed Xcode:"
  echo "  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer"
  exit 1
fi

xcrun safari-web-extension-converter "$EXTENSION_DIR" \
  --project-location "$PROJECT_DIR" \
  --app-name "$APP_NAME" \
  --bundle-identifier "$BUNDLE_ID" \
  --macos-only \
  --force

# converter 会把扩展图标垫在自带白色圆角底板上，Tahoe Dock 因此露出一圈白边。
# 用官方源图按 macOS 824² 图标网格重写 appiconset：深靛蓝渐变填满 squircle，透明外缘交给系统。
APPICON_SET="$PROJECT_DIR/$APP_NAME/$APP_NAME/Assets.xcassets/AppIcon.appiconset"
ICON_SOURCE="$EXTENSION_DIR/icons/icon-source.png"
if [[ ! -d "$APPICON_SET" || ! -f "$ICON_SOURCE" ]]; then
  echo "Safari app icon inputs are missing: $APPICON_SET / $ICON_SOURCE" >&2
  exit 1
fi
xcrun swift "$ROOT_DIR/scripts/safari-app-icon.swift" "$ICON_SOURCE" "$APPICON_SET"

export BUNDLE_ID DEBUG_BUNDLE_ID VERSION BUILD_VERSION MACOS_MIN_VERSION
if [[ -f "$PBXPROJ" ]]; then
  /usr/bin/perl -0pi -e '
    s/MARKETING_VERSION = [^;]+;/MARKETING_VERSION = $ENV{VERSION};/g;
    s/CURRENT_PROJECT_VERSION = [^;]+;/CURRENT_PROJECT_VERSION = $ENV{BUILD_VERSION};/g;
    s/MACOSX_DEPLOYMENT_TARGET = [^;]+;/MACOSX_DEPLOYMENT_TARGET = $ENV{MACOS_MIN_VERSION};/g;
  ' "$PBXPROJ"
  /usr/bin/perl -0pi -e '
    sub fallback { defined $_[0] ? $_[0] : $_[1] }
    my @bundle_ids = (
      "$ENV{DEBUG_BUNDLE_ID}.Extension",
      "$ENV{BUNDLE_ID}.Extension",
      $ENV{DEBUG_BUNDLE_ID},
      $ENV{BUNDLE_ID},
    );
    my $bundle_id_index = 0;
    # converter 仅在含空格/连字符时才给值加引号；必须匹配可选的引号形式，
    # 否则单词型 App 名会让宿主 bundle id 逃过重写，破坏 Extension 前缀约束。
    s/PRODUCT_BUNDLE_IDENTIFIER = "?[^";]+"?;/"PRODUCT_BUNDLE_IDENTIFIER = \"" . fallback($bundle_ids[$bundle_id_index++], $ENV{BUNDLE_ID}) . "\";"/ge;
  ' "$PBXPROJ"
  /usr/bin/perl -0pi -e '
    sub fallback { defined $_[0] ? $_[0] : $_[1] }
    s/\n\s+SAFARI_EXTENSION_BUNDLE_IDENTIFIER = "[^"]+";//g;
    my @extension_ids = (
      "$ENV{DEBUG_BUNDLE_ID}.Extension",
      "$ENV{BUNDLE_ID}.Extension",
    );
    my $extension_id_index = 0;
    s/(PRODUCT_NAME = "\$\(TARGET_NAME\)";\n\s+REGISTER_APP_GROUPS = YES;\n)/$1 . "\t\t\t\tSAFARI_EXTENSION_BUNDLE_IDENTIFIER = \"" . fallback($extension_ids[$extension_id_index++], "$ENV{BUNDLE_ID}.Extension") . "\";\n"/ge;
  ' "$PBXPROJ"
elif [[ -f "$JSON_PROJECT" ]]; then
  # 新 converter 改用 JSONC 工程；按目标角色写设置，不再依赖旧 pbxproj 的字段顺序。
  node --input-type=module - "$JSON_PROJECT" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
const path = process.argv[2];
const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
const project = parsed.config;
const host = project.targets.find((target) => target["product-type"] === "application");
const extension = project.targets.find((target) => target["product-type"] === "app-extension");
if (!host || !extension) throw new Error("converter 未生成宿主与扩展目标");
project["build-settings"].MACOSX_DEPLOYMENT_TARGET = process.env.MACOS_MIN_VERSION;
for (const target of [host, extension]) {
  const settings = target["build-settings"];
  settings.MARKETING_VERSION = process.env.VERSION;
  settings.CURRENT_PROJECT_VERSION = process.env.BUILD_VERSION;
  settings.MACOSX_DEPLOYMENT_TARGET = process.env.MACOS_MIN_VERSION;
  const suffix = target === extension ? ".Extension" : "";
  settings.PRODUCT_BUNDLE_IDENTIFIER = process.env.BUNDLE_ID + suffix;
  settings["PRODUCT_BUNDLE_IDENTIFIER[config=Debug]"] = process.env.DEBUG_BUNDLE_ID + suffix;
}
host["build-settings"].SAFARI_EXTENSION_BUNDLE_IDENTIFIER = process.env.BUNDLE_ID + ".Extension";
host["build-settings"]["SAFARI_EXTENSION_BUNDLE_IDENTIFIER[config=Debug]"] = process.env.DEBUG_BUNDLE_ID + ".Extension";
writeFileSync(path, JSON.stringify(project, null, 2) + "\n");
NODE
else
  echo "converter 未生成可识别的 Xcode 工程" >&2
  exit 1
fi

if [[ -f "$APP_INFO_PLIST" ]] && ! /usr/libexec/PlistBuddy -c "Print :SafariExtensionBundleIdentifier" "$APP_INFO_PLIST" >/dev/null 2>&1; then
  /usr/libexec/PlistBuddy -c "Add :SafariExtensionBundleIdentifier string \$(SAFARI_EXTENSION_BUNDLE_IDENTIFIER)" "$APP_INFO_PLIST"
fi

# 原生诊断保存：converter 只登记三个 Swift 编译单元，共享合同在生成时前置拼接，
# 不按随机 pbxproj UUID 追加文件；宿主与 .appex 各得一份合同副本。
NATIVE_DIR="$ROOT_DIR/scripts/safari-native"
# 覆盖 converter 已登记的编译单元与资源，保留工程本身的引用。
for relative in ViewController.swift Resources/Base.lproj/Main.html Resources/Script.js Resources/Style.css; do
  target="$PROJECT_DIR/$APP_NAME/$APP_NAME/$relative"
  if [[ ! -f "$target" ]]; then
    echo "converter 缺少宿主安装页文件 $relative" >&2
    exit 1
  fi
  if [[ "$relative" == "Resources/Style.css" ]]; then
    node "$NATIVE_DIR/guideStyles.mjs" "$EXTENSION_DIR" "$target"
  else
    cp "$NATIVE_DIR/${relative##*/}" "$target"
  fi
done

NATIVE_APP_DELEGATE="$PROJECT_DIR/$APP_NAME/$APP_NAME/AppDelegate.swift"
NATIVE_HANDLER="$PROJECT_DIR/$APP_NAME/$APP_NAME Extension/SafariWebExtensionHandler.swift"
for template in \
  "$NATIVE_DIR/DiagnosticsSaveContract.swift" \
  "$NATIVE_DIR/AppDelegate.swift" \
  "$NATIVE_DIR/SafariWebExtensionHandler.swift"; do
  if [[ ! -f "$template" ]]; then
    echo "原生诊断保存模板缺失: $template" >&2
    exit 1
  fi
done
for target in "$NATIVE_APP_DELEGATE" "$NATIVE_HANDLER"; do
  if [[ ! -f "$target" ]]; then
    echo "converter 未生成预期的 Swift 文件: $target" >&2
    exit 1
  fi
done
cat "$NATIVE_DIR/DiagnosticsSaveContract.swift" "$NATIVE_DIR/AppDelegate.swift" > "$NATIVE_APP_DELEGATE"
cat "$NATIVE_DIR/DiagnosticsSaveContract.swift" "$NATIVE_DIR/SafariWebExtensionHandler.swift" > "$NATIVE_HANDLER"

# 诊断正文只在 App Group 共享容器里交接：宿主与 .appex 必须声明同一个组。
# 组 id 从共享合同里读出，脚本不另抄一份；签名时由 sign-app.sh 注入两侧 entitlements。
# 刻意不把 App Group 写进 pbxproj 的 CODE_SIGN_ENTITLEMENTS：Xcode 的自动签名会要求
# 开发者门户里已为该组签发的描述文件，命令行构建会在登录门户之前就失败；本仓库的
# 正式路径是 sign-app.sh 用 Apple Development 身份显式注入，macOS 会按组 id 建容器。
APP_GROUP_ID="$(sed -n 's/.*appGroupIdentifier = "\([^"]*\)".*/\1/p' "$NATIVE_DIR/DiagnosticsSaveContract.swift")"
if [[ -z "$APP_GROUP_ID" ]]; then
  echo "DiagnosticsSaveContract.swift 缺少 appGroupIdentifier" >&2
  exit 1
fi
echo "App Group: $APP_GROUP_ID"

echo "Safari project generated at $PROJECT_DIR"
