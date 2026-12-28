# Bilayer for Safari · macOS

## 简体中文

### 第一次安装或更新

1. 退出正在运行的 Bilayer。打开 DMG，把整个 Bilayer.app 拖进「应用程序」。更新时确认替换，然后推出磁盘映像。
2. 在访达按 ⇧⌘A，从「应用程序」打开 Bilayer 至少一次。不要运行磁盘映像中的副本。先看窗口里的签名和状态。
3. 点「打开 Safari 扩展设置」，也可在 Safari 按 ⌘, → 扩展。找到 Bilayer 后勾选它。使用多个个人资料时，也在「个人资料」里检查当前资料的扩展。
4. 欢迎页第一步选择界面语言和字幕语言。第二步选择要使用的网站。使用 TED 或 Vimeo 时，在对应行点「授权并启用」，稍后也能在 Bilayer 设置 → 字幕 逐站授权。Vimeo 只需授权 `player.vimeo.com`。打开视频页，点工具栏的 Bilayer，只允许需要的网站，再刷新页面。

### 列表里没有 Bilayer

本机开发签名包仅用于开发测试，未经过公证。普通测试包带临时签名。若 macOS 阻止启动，先核实来源，无法确认时停止安装。

1. 确认所有 Bilayer 映像都已推出。从「应用程序」重新打开 Bilayer，再关闭并重开 Safari 设置。
2. 仅在测试可信的未签名或临时签名扩展时，打开 Safari → 设置 → 高级 → 显示网页开发者功能。切到「开发者」，勾选「允许未签名的扩展」并按提示验证身份。此设置对整个 Safari 生效，完全退出后重置。
3. 回「扩展」勾选 Bilayer。仍然没有时可退出并重开 Safari，临时签名包需要重新勾选上一步。回 Bilayer 点「重新检查」。查不到状态时，记录窗口显示的错误码和构建号。

### 临时测试网页功能

在 Safari → 设置 → 开发者 → 添加临时扩展中选择文件名以 -safari-temporary.zip 结尾的文件，或选择根目录含 manifest.json 的 Safari 扩展文件夹。不要选择 DMG、App 或 appex。按提示验证，在「扩展」中确认启用。避免同时启用两个副本。

临时扩展在退出 Safari 或 24 小时后移除，无法测试宿主通信。参阅 [Apple 安装说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) 和 [故障排查](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension)。

## 日本語

### インストールと更新

1. 起動中の Bilayer を終了します。DMG を開き、Bilayer.app を「アプリケーション」にドラッグします。更新時は置き換えて、ディスクイメージを取り出します。
2. Finder で ⇧⌘A を押し、「アプリケーション」から Bilayer を一度起動します。DMG 内からは起動しません。ウインドウで署名と状態を確認します。
3. 「Safari の機能拡張設定を開く」を押すか、Safari → 設定 → 機能拡張で Bilayer をオンにします。プロファイルを使っている場合は「プロファイル」で使用中のプロファイルの機能拡張も確認します。
4. 初期設定で表示言語と字幕の言語を選びます。次の画面で利用するサイトを選びます。TED と Vimeo は各行の「許可して有効にする」から個別に許可します。後から Bilayer の設定 → 字幕でも許可できます。Vimeo は `player.vimeo.com` のみ許可してください。動画ページでツールバーの Bilayer を選び、必要なサイトだけを許可して再読み込みします。

### 一覧に Bilayer がない場合

開発用署名の DMG はこの Mac でのテスト用で、公証は受けていません。通常のテスト版はアドホック署名です。macOS が起動をブロックした場合、提供元が確認できなければ中止してください。

1. Bilayer のディスクイメージをすべて取り出します。「アプリケーション」から起動し直し、Safari の設定を開き直します。
2. 信頼できる未署名またはアドホック署名の機能拡張をテストする場合のみ、Safari → 設定 → 詳細で「Webデベロッパ用の機能を表示」をオンにします。「デベロッパ」で「未署名の機能拡張を許可」を選び、認証します。Safari 全体に適用され、終了時にリセットされます。
3. 「機能拡張」に戻り、Bilayer をオンにします。表示されなければ Safari を再起動します。アドホック署名の場合は手順 2 の許可を再度オンにします。Bilayer で「再確認」を押します。状態が不明な場合はエラーコードとビルド番号を控えてください。

### 一時的にテストする

Safari → 設定 → デベロッパ → 一時的な機能拡張を追加… で、末尾が -safari-temporary.zip のファイルか、直下に manifest.json がある Safari 用フォルダを選びます。DMG、App、appex は選びません。認証後に「機能拡張」で有効にします。両方のコピーを同時に有効にしないでください。

一時版は Safari 終了時または 24 時間後に削除されます。アプリとの通信はテストできません。[Apple の手順](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) と [トラブルシューティング](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension) を参照してください。

## English

### Install or update

1. Quit Bilayer. Open the DMG and drag the entire Bilayer.app to Applications. Confirm replacement if updating, then eject the disk image.
2. In Finder press ⇧⌘A. Open Bilayer from Applications at least once. Avoid running the copy on the disk image. Check the signature and status in the window.
3. Click “Open Safari Extension Settings” or go to Safari → Settings → Extensions. Select Bilayer. If you use profiles, check the extension under your active profile in Profiles too.
4. Choose interface and subtitle languages on the first welcome screen. Choose the sites you use on the next screen. For TED or Vimeo, select “Authorize and enable” in its row or grant access later in Bilayer Settings → Subtitles. Vimeo only needs access to `player.vimeo.com`. On a video page, click Bilayer in the toolbar, allow just the websites you use and reload.

### Bilayer is missing from Extensions

The local development build is for testing on this Mac and is unnotarized. The standard test build is signed ad hoc. If macOS blocks the app, stop unless you can verify its source.

1. Eject all Bilayer disk images. Relaunch the copy in Applications and reopen Safari settings.
2. Only for trusted unsigned or ad hoc tests, go to Safari → Settings → Advanced and turn on “Show features for web developers”. Under Developer, select “Allow unsigned extensions” and authenticate if prompted. This affects all of Safari and resets when you quit.
3. Return to Extensions and enable Bilayer. If still missing, restart Safari. For ad hoc builds, repeat the permission in step 2. Click “Check again” in Bilayer. If the result is unknown, note any error code and build number shown.

### Test temporarily

In Safari → Settings → Developer → Add Temporary Extension…, choose the file ending in -safari-temporary.zip or the Safari extension folder containing manifest.json at its root. Avoid selecting the DMG, app or appex. Authenticate when prompted and check Extensions. Only enable one copy at a time.

Safari removes the temporary extension after 24 hours or when you quit. App messaging is unavailable in this mode. See [Apple’s installation guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) and [troubleshooting](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension).
