# Bilayer for Safari · macOS

## 简体中文

### 第一次安装或更新

1. 退出正在运行的 Bilayer。打开 DMG，把整个 Bilayer.app 拖进「应用程序」。更新时确认替换，然后推出磁盘映像。
2. 在访达按 ⇧⌘A，从「应用程序」打开 Bilayer。安装引导从第 1 步开始；确认安装位置后，点「继续设置 Safari」。macOS 会在启动已安装副本时登记应用。
3. 第 2 步把临时签名包的 Safari 设置拆成四个单屏动作：开发者选项、未签名许可、添加 Bilayer、启用确认。用「下一项」和「上一步」导航，底部按钮始终可见。若扩展列表已有 Bilayer 可直接跳过「添加 Bilayer」；没有时点一颗按钮「复制路径并打开 Safari 设置」直达操作。必须在 Safari 扩展列表中找到并勾选 Bilayer，再回引导页确认。
4. 点「继续网站授权」。在欢迎页选择界面语言、字幕语言和使用的网站；可点「授权所有网站」一次授权，也可对 Netflix、YouTube、Bilibili、TED、Vimeo 逐站授权。在视频页点工具栏的 Bilayer，只允许需要的网站并刷新。

### 对外分发临时签名包的三个门槛

即使没有公共开发者证书，临时签名（ad hoc）DMG 也可以在其他 Mac 上正常启用；但分发给其他用户时，存在以下三道真实门槛：

1. **首次打开（Gatekeeper 拦截）**：包未经 Apple 公证，首次双击会被系统阻止。核实来源后，前往「系统设置 → 隐私与安全性 → 仍要打开」放行一次即可。
2. **重启 Safari 需重新勾「允许未签名」（无需重装 App）**：只要扩展位于 Safari 扩展列表的「已安装」分组中，退出 Safari 后**不需要重装** Bilayer.app，网站权限与设置也会保留；只需重开 Safari 后去「开发者」重新勾选一次「允许未签名的扩展」，扩展即自动恢复。
3. **避免依赖「添加临时扩展」导致重复或过期**：通过「添加临时扩展…」加载的「临时」副本会在退出 Safari 或 24 小时后移除，且不支持原生通信与诊断保存。仅在「已安装」列表确实缺失时作为兜底使用；若同时看到「临时」与「已安装」两个副本，按 ⌘Q 彻底退出并重开 Safari 即可清除临时副本。

> 若希望外部用户零门槛安装（免 Gatekeeper、免开开发者模式、重启 Safari 永不掉线），需使用 Developer ID 签名并完成 Apple 公证，或通过 Mac App Store 分发。

### 临时签名包与未签名设置

「允许未签名」只是解除 Safari 的拦截，不会执行添加扩展。安装页支持全部 9 种应用语言，全部标题、示意图与 Safari 菜单名均跟随所选语言显示。

1. Safari → 设置 → 高级，勾选「显示网页开发者功能」。日文 Safari 对应「設定 → 詳細 → Webデベロッパ用の機能を表示」。
2. 切到「开发者」，勾选「允许未签名的扩展」，按提示验证身份。日文对应「デベロッパ → 未署名の機能拡張を許可」。完全退出 Safari 后，此选项会重置。
3. 若扩展列表已有 Bilayer，点「下一项」跳过本页并勾选。若没有，点「复制路径并打开 Safari 设置」，在 Safari → 设置 → 开发者 → 添加临时扩展的文件窗口按 ⇧⌘G → ⌘V → ⏎ 选取文件夹。
4. 回 Safari 的「扩展」列表确认并启用 Bilayer，再回安装引导勾选确认框。

引导复制的路径指向已安装应用中、根目录含 manifest.json 的 Safari 扩展资源。不要选择 DMG、App 或 appex。也可选择文件名以 -safari-temporary.zip 结尾的独立临时包。本机开发签名包与正式签名包使用正常扩展启用流程，不需要未签名设置。

### 仍然没有 Bilayer

点教程底部的「帮助」进入独立帮助页，再用「返回教程」回到原动作。确认只运行「应用程序」里的副本，在启用确认页点「重新检查」。无法确认状态时，记录错误码和构建号。

若 macOS 阻止启动，先核实来源；无法确认时停止安装。参阅 [Apple 安装说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) 和 [故障排查](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension)。

## 日本語

### インストールと更新

1. Bilayer を終了します。DMG の Bilayer.app 全体を「アプリケーション」にドラッグし、更新時は置き換えてディスクイメージを取り出します。
2. Finder で ⇧⌘A を押し、「アプリケーション」から Bilayer を開きます。案内は手順 1 から始まります。インストール場所を確認して「Safari の設定へ」を押します。macOS はインストール済みアプリの起動時に登録します。
3. 手順 2 のアドホック署名設定は 4 画面です：デベロッパ設定、未署名の許可、Bilayer を追加、有効化確認。「次へ」と「戻る」で移動し、ボタンは常に画面内に収まります。一覧に既にあれば「Bilayer を追加」はスキップできます。なければ「パスをコピーして設定を開く」を 1 回押して操作し、Safari の一覧で Bilayer をオンにしてから確認欄にチェックします。
4. 「サイトのアクセスへ」を押し、表示言語、字幕の言語、利用するサイトを選びます。「すべてのサイトを許可」で一括許可するか、Netflix、YouTube、Bilibili、TED、Vimeo を個別に許可します。動画ページではツールバーの Bilayer から必要なサイトを許可して再読み込みします。

### アドホック署名 DMG を配布する際の 3 つの制約

公開証明書がなくても他の Mac で利用できますが、配布時は次の 3 点の制約があります。

1. **初回起動（Gatekeeper）**：Apple の公証がないため、初回はブロックされます。配布元を確認した上で「システム設定 → プライバシーとセキュリティ → このまま開く」で 1 回許可します。
2. **Safari 再起動時は未署名の許可をオンに戻す（再インストール不要）**：「インストール済み」にある Bilayer は、Safari を終了してもアプリの再インストールは不要で、設定とサイト権限も保持されます。再起動後に「デベロッパ → 未署名の機能拡張を許可」をもう一度オンにするだけで復帰します。
3. **「一時的な機能拡張を追加」による重複・失効に注意**：「一時的」コピーは Safari 終了時または 24 時間後に削除され、アプリ連携とネイティブ診断保存は利用できません。「インストール済み」に表示されない場合のみ使用してください。両方が表示されたら ⌘Q で Safari を完全終了して開き直すと「一時的」が消去されます。

> 外部ユーザーに開発者モードなし・再起動後も有効な体験を提供するには、Developer ID 署名＋公証、または Mac App Store 配布が必要です。

### アドホック署名と未署名の許可

未署名の許可だけでは機能拡張は追加されません。案内画面はアプリの全 9 言語に対応し、見出し・図解・Safari メニュー名はすべて選択した言語で表示されます。

1. Safari → 設定 → 詳細で「Webデベロッパ用の機能を表示」をオンにします。
2. 「デベロッパ」で「未署名の機能拡張を許可」を選び、認証します。Safari を終了すると許可はリセットされます。
3. 一覧に Bilayer があれば「次へ」でスキップします。なければ「パスをコピーして設定を開く」を押し、Safari → 設定 → デベロッパ → 一時的な機能拡張を追加… で ⇧⌘G → ⌘V → ⏎ を押してフォルダを選びます。
4. Safari の「機能拡張」で Bilayer を有効にし、案内の確認欄にチェックします。

コピーされるパスは、インストール済みアプリ内の manifest.json を含むフォルダです。DMG、App、appex は選びません。末尾が -safari-temporary.zip の独立したパッケージも使えます。開発用署名・正式署名の場合は通常の有効化手順を使い、未署名の許可は不要です。

### まだ表示されない場合

「ヘルプ」で独立した画面を開き、「案内に戻る」で元の手順へ戻ります。「アプリケーション」のコピーだけを起動し、有効化画面で「再確認」を押します。状態が不明ならエラーコードとビルド番号を控えます。

提供元を確認できないアプリのインストールは中止してください。[Apple の手順](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) と [トラブルシューティング](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension) を参照してください。

## English

### Install or update

1. Quit Bilayer. Drag the entire Bilayer.app from the DMG to Applications, confirm replacement if updating, then eject the disk image.
2. In Finder press ⇧⌘A and open Bilayer from Applications. The guide starts at step 1. Confirm the location and click “Continue Safari setup”. macOS registers the installed copy when it launches.
3. For ad hoc builds, step 2 uses four focused screens: developer settings, unsigned permission, Add Bilayer, and enablement confirmation. Use Next action and Back; controls stay visible without scrolling. If Bilayer is already listed, skip Add Bilayer; otherwise click “Copy path & open Safari” to complete both steps in one click. Enable Bilayer in Safari’s Extensions list before checking the confirmation.
4. Click “Continue website setup”. Choose interface and subtitle languages, then click “Allow all sites” or authorize Netflix, YouTube, Bilibili, TED, and Vimeo individually. On a video page, allow the site from Bilayer’s Safari toolbar menu and reload.

### Three thresholds when distributing an ad hoc DMG

Even without a public developer certificate, an ad hoc signed DMG works on another Mac, with three practical thresholds:

1. **First launch (Gatekeeper)**: Because the app is not notarized by Apple, macOS blocks the first open. Verify the source, then allow it once in System Settings → Privacy & Security → Open Anyway.
2. **Re-checking unsigned permission after Safari restarts (no reinstall needed)**: While Bilayer is under **Installed**, quitting Safari does **not** require reinstalling Bilayer.app, and site permissions and settings remain intact. After reopening Safari, simply re-check “Allow unsigned extensions” under Safari → Developer.
3. **Avoid duplicate or expiring temporary copies**: Extensions loaded via “Add Temporary Extension…” expire when Safari quits or after 24 hours, and cannot use native app communication or diagnostics saving. Use this path only if Bilayer is missing under Installed. If both Temporary and Installed appear, quit Safari (`⌘Q`) and reopen to clear the temporary copy.

> Zero-friction distribution (no Gatekeeper prompt, no developer mode, persistent enablement across Safari restarts) requires Developer ID signing with Apple notarization, or Mac App Store distribution.

### Ad hoc builds and unsigned extensions

Allowing unsigned extensions does not add them. The guide supports all 9 app languages, and all headings, mockups, and Safari menu names follow the selected language.

1. Choose Safari → Settings → Advanced and select “Show features for web developers”.
2. Under Developer, select “Allow unsigned extensions” and authenticate if prompted. This option resets when Safari quits.
3. If Bilayer is already listed, click Next action to skip. Otherwise click “Copy path & open Safari”, then under Safari → Settings → Developer → Add Temporary Extension… press ⇧⌘G → ⌘V → ⏎ to select the folder.
4. Enable Bilayer in Safari’s Extensions list, then check the confirmation in the guide.

The copied path points to the installed app’s Safari resource folder with manifest.json at its root. Do not select the disk image, app or appex. You may also use the independent file ending in -safari-temporary.zip. Development-signed and release-signed builds use the normal enablement flow and need no unsigned option.

### Still missing

Help opens its own screen; Back to setup returns to the same action. Run only the copy in Applications and use Check again on the enablement screen. If lookup fails, record the error code and build number.

Stop installation if you cannot verify the app’s source. See [Apple’s installation guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) and [troubleshooting](https://developer.apple.com/documentation/safariservices/troubleshooting-your-safari-web-extension).
