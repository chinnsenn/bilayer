# Bilayer for Safari · macOS

## 简体中文

### 第一次安装或更新

1. 退出正在运行的 Bilayer。打开 DMG，把整个 Bilayer.app 拖进「应用程序」。更新时确认替换，然后推出磁盘映像。
2. 在访达按 ⇧⌘A，从「应用程序」打开 Bilayer。安装引导从第 1 步开始；确认安装位置后，点「继续设置 Safari」。macOS 会在启动已安装副本时登记应用。
3. 第 2 步把 Safari 设置拆成四个单屏动作：开发者选项、未签名许可、添加扩展、启用确认。用「下一项」和「上一步」导航，底部按钮始终可见。必须在 Safari 扩展列表中找到并勾选 Bilayer，再回引导页确认。
4. 点「继续网站授权」。在欢迎页选择界面语言、字幕语言和使用的网站。TED 与 Vimeo 各自点「授权并启用」，也可稍后在「设置 → 字幕」授权。Vimeo 只需授权 `player.vimeo.com`。在视频页点工具栏的 Bilayer，只允许需要的网站并刷新。

### 临时签名包与未签名设置

临时签名包仅用于可信的开发测试。「允许未签名」只是解除 Safari 的拦截，不会执行添加扩展。安装页中的 Safari 菜单名按系统语言显示；如 Safari 单独设置了语言，以实际菜单为准。

1. Safari → 设置 → 高级，勾选「显示网页开发者功能」。日文 Safari 对应「設定 → 詳細 → Webデベロッパ用の機能を表示」。
2. 切到「开发者」，勾选「允许未签名的扩展」，按提示验证身份。日文对应「デベロッパ → 未署名の機能拡張を許可」。完全退出 Safari 后，此选项会重置。
3. 若扩展列表已有 Bilayer，进入下一项并勾选。若没有，在「添加 Bilayer」页点「复制扩展路径」，再到 Safari → 设置 → 开发者 → 添加临时扩展。文件窗口按 ⇧⌘G，粘贴路径，选取文件夹。
4. 回 Safari 的「扩展」列表确认并启用 Bilayer，再回安装引导勾选确认框。不要同时启用原生副本与临时副本。

引导复制的路径指向已安装应用中、根目录含 manifest.json 的 Safari 扩展资源。不要选择 DMG、App 或 appex。也可选择文件名以 -safari-temporary.zip 结尾的独立临时包。

通过「添加临时扩展」加载的副本在退出 Safari 或 24 小时后移除，且不能测试宿主通信和原生诊断保存。开发签名包使用正常扩展启用流程，不需要未签名设置。

### 仍然没有 Bilayer

点教程底部的「帮助」进入独立帮助页，再用「返回教程」回到原动作。确认只运行「应用程序」里的副本，在启用确认页点「重新检查」。临时签名包按上面的添加流程操作；退出 Safari 会清除临时加载和未签名许可。无法确认状态时，记录错误码和构建号。

若 macOS 阻止启动，先核实来源；无法确认时停止安装。参阅 [Apple 安装说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) 和 [故障排查](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension)。

## 日本語

### インストールと更新

1. Bilayer を終了します。DMG の Bilayer.app 全体を「アプリケーション」にドラッグし、更新時は置き換えてディスクイメージを取り出します。
2. Finder で ⇧⌘A を押し、「アプリケーション」から Bilayer を開きます。案内は手順 1 から始まります。インストール場所を確認して「Safari の設定へ」を押します。macOS はインストール済みアプリの起動時に登録します。
3. 手順 2 は四つの画面です。デベロッパ設定、未署名の許可、追加、有効化を一つずつ進めます。「次へ」と「戻る」で移動し、操作ボタンは常に画面内にあります。Safari の一覧で Bilayer をオンにしてから確認欄にチェックします。
4. 「サイトのアクセスへ」を押し、表示言語、字幕の言語、利用するサイトを選びます。TED と Vimeo は各行の「許可して有効にする」から個別に許可します。Vimeo は `player.vimeo.com` のみ許可し、動画ページを再読み込みします。

### アドホック署名と未署名の許可

信頼できるテストに限って許可してください。未署名の許可だけでは機能拡張は追加されません。案内の Safari メニュー名はシステム言語に従います。

1. Safari → 設定 → 詳細で「Webデベロッパ用の機能を表示」をオンにします。
2. 「デベロッパ」で「未署名の機能拡張を許可」を選び、認証します。Safari を終了すると許可はリセットされます。
3. 一覧に Bilayer があればオンにします。なければ案内で「拡張パスをコピー」を押し、Safari → 設定 → デベロッパ → 一時的な機能拡張を追加… を選びます。ファイル画面で ⇧⌘G を押してパスを貼り付け、そのフォルダを選びます。
4. Safari の「機能拡張」で有効にし、案内の確認欄にチェックします。原生版と一時版を同時に有効にしないでください。

コピーされるパスは、インストール済みアプリ内の manifest.json を含むフォルダです。DMG、App、appex は選びません。末尾が -safari-temporary.zip の独立したパッケージも使えます。

一時版は Safari 終了時または 24 時間後に削除されます。アプリとの通信とネイティブ診断保存はテストできません。開発用署名の場合、通常の有効化手順を使い、未署名の許可は不要です。

### まだ表示されない場合

「ヘルプ」で独立した画面を開き、「案内に戻る」で元の手順へ戻ります。「アプリケーション」のコピーだけを起動し、有効化画面で「再確認」を押します。アドホック署名は上の追加手順を使います。Safari を終了すると許可と一時版が削除されます。状態が不明ならエラーコードとビルド番号を控えます。

提供元を確認できないアプリのインストールは中止してください。[Apple の手順](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) と [トラブルシューティング](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension) を参照してください。

## English

### Install or update

1. Quit Bilayer. Drag the entire Bilayer.app from the DMG to Applications, confirm replacement if updating, then eject the disk image.
2. In Finder press ⇧⌘A and open Bilayer from Applications. The guide starts at step 1. Confirm the location and click “Continue Safari setup”. macOS registers the installed copy when it launches.
3. Step 2 shows four separate screens: developer settings, unsigned permission, adding the extension, and enablement confirmation. Use Next action and Back; the controls stay visible without scrolling. Find and enable Bilayer in Safari’s Extensions list before checking the confirmation.
4. Click “Continue website setup”. Choose interface and subtitle languages and the video sites you use. Authorize TED and Vimeo separately. Vimeo only needs `player.vimeo.com`. Allow the sites you use from Bilayer’s Safari toolbar menu and reload the video page.

### Ad hoc builds and unsigned extensions

Allow only trusted development tests. Allowing unsigned extensions does not add them. Safari menu names in the guide follow the system language; use the actual menus if Safari has its own language override.

1. Choose Safari → Settings → Advanced and select “Show features for web developers”.
2. Under Developer, select “Allow unsigned extensions” and authenticate if prompted. This option resets when Safari quits.
3. If Bilayer is already in Extensions, enable it. Otherwise click “Copy extension path” in the guide, then choose Safari → Settings → Developer → Add Temporary Extension…. In the file picker press ⇧⌘G, paste the path and select the folder.
4. Enable Bilayer in Safari’s Extensions list, then check the confirmation in the guide. Do not enable native and temporary copies together.

The copied path points to the installed app’s Safari resource folder with manifest.json at its root. Do not select the disk image, app or appex. You may also use the independent file ending in -safari-temporary.zip.

Safari removes a temporarily added extension when it quits or after 24 hours. Native app communication and diagnostics saving are unavailable in this mode. A development-signed build uses the normal enablement flow and needs no unsigned option.

### Still missing

Help opens its own screen; Back to setup returns to the same action. Run only the copy in Applications and use Check again on the enablement screen. For ad hoc builds, use the temporary addition steps above. Quitting Safari resets the permission and removes the temporary copy. If lookup fails, record the error code and build number.

Stop installation if you cannot verify the app’s source. See [Apple’s installation guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) and [troubleshooting](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension).
