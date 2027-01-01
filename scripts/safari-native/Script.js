// [INPUT]: 系统外观、宿主安装快照和本机扩展资源路径。
// [OUTPUT]: 纯净九语单步教程、Safari 可视化示意、上下文操作、帮助页和用户启用确认。
// [POS]: 宿主安装页的导航、语言映射与状态投影，每屏只呈现当前动作。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
"use strict";

const BCP47 = {
  en: "en",
  zh_CN: "zh-CN",
  ja: "ja",
  zh_TW: "zh-TW",
  ko: "ko",
  es: "es",
  pt_BR: "pt-BR",
  fr: "fr",
  de: "de",
};

const copy = {
  en: {
    stages: ["Install the app", "Extension settings", "Website access"],
    progress: (step) => `Step ${step} of 3`,
    image: "Install from the disk image first", translocated: "Bilayer is running from a temporary location",
    outside: "Open Bilayer from Applications", checking: "Checking installation and Safari…",
    installedTitle: "App installed", disabled: "Enable Bilayer in Safari",
    instructionProgress: (index, total) => `Action ${index}/${total}`, nextInstruction: "Next action", backHelp: "Back to setup", helpTitle: "Setup help",
    trustedTest: "Ad hoc test build. Use developer settings only for trusted extension tests.", addHint: "If Bilayer is already listed, continue. Otherwise add it using this action.",
    enabled: "Safari reports an enabled setting. Confirm it in Extensions.", unknown: "Couldn’t confirm the Safari extension status",
    openFailed: "Open Safari settings manually", missing: "Companion extension missing", accessTitle: "Set up website access",
    adhoc: "Ad hoc", development: "Local development", certificate: "Certificate signed", unchecked: "Unknown signature",
    visual: {
      apps: "Applications",
      installed: "Installed",
      safariSettings: "Safari Settings",
      authHint: "Password / Touch ID",
      videoSite: "video site",
      pastePath: "Paste path",
      pickFolder: "Select folder",
    },
    menus: {
      settings: "Settings", advanced: "Advanced", features: "Show features for web developers",
      developer: "Developer", unsigned: "Allow unsigned extensions", temporary: "Add Temporary Extension…",
      extensions: "Extensions", allowSite: "Always Allow on This Website",
    },
    move: "Quit Bilayer first. Safari may not find the extension if you run the app from the disk image.",
    install: ["Copy the app", "Drag the entire Bilayer.app to Applications, then eject the Bilayer disk image."],
    launch: ["Open the installed copy", "In Finder press ⇧⌘A, open Bilayer, then continue Safari setup."],
    replace: "Quit Bilayer and copy the entire app again. Keep the extension inside the app.",
    installed: "Running from Applications. Continue Safari setup to add and enable the extension.",
    manual: "Press ⌘, in Safari, find and enable Bilayer in Extensions, then confirm here.",
    test: "Allowing unsigned extensions does not add them. Allow only trusted tests; Safari resets this on quit.",
    developer: (m) => ["Show developer settings", `Safari → “${m.settings}” → “${m.advanced}” → check “${m.features}”.`],
    unsigned: (m) => ["Allow unsigned extensions", `Open “${m.developer}”, check “${m.unsigned}”, and authenticate.`],
    add: (m) => ["Add Bilayer", `Copy path below. In “${m.developer}” click “${m.temporary}”, press ⇧⌘G, ⌘V, ⏎.`],
    enable: ["Enable and confirm", "Select Bilayer in Safari’s Extensions list, then check the box below."],
    temporary: "Use only if missing under Installed. If both Temporary and Installed appear, press ⌘Q to restart Safari.",
    copyAndOpen: "Copy path & open Safari", copyAndOpened: "Path copied · Safari opened",
    confirm: "I found and enabled Bilayer in Safari’s Extensions list",
    safariRunning: "Safari is running. Quit Safari (⌘Q) first so the extension loads cleanly.",
    quitSafari: "Quit Safari",
    quitSafariManual: "Switched to Safari — press ⌘Q to quit.",
    access: "You confirmed it is enabled in Safari. Allow each video site separately.",
    site: ["Allow the video site", "Click Bilayer in the Safari toolbar, allow the site and reload."],
    sites: ["Choose video sites", "Find Netflix, YouTube, Bilibili, TED and Vimeo in onboarding or Settings → Subtitles."],
    help: "Help",
    fix: "Run only the copy in Applications. Click “Check again”, then reopen Safari settings. For an ad hoc build that is still missing, add it temporarily using this page. Do not select the app, appex or disk image.",
    open: "Open Safari Settings", refresh: "Check again", copy: "Copy extension path", copied: "Path copied",
    copyFailed: "Could not copy the path. Please try again.", back: "Back", nextSafari: "Continue Safari setup", nextAccess: "Continue website setup", done: "Done",
  },
  zh_CN: {
    stages: ["安装应用", "扩展设置", "网站访问权限"],
    progress: (step) => `第 ${step} 步，共 3 步`,
    image: "请先从磁盘映像安装", translocated: "macOS 正在临时位置运行 Bilayer",
    outside: "请从「应用程序」打开 Bilayer", checking: "正在检查安装位置和 Safari 扩展…",
    installedTitle: "应用已安装", disabled: "在 Safari 中启用 Bilayer",
    instructionProgress: (index, total) => `操作 ${index}/${total}`, nextInstruction: "下一项", backHelp: "返回教程", helpTitle: "安装帮助",
    trustedTest: "此包使用临时签名。仅在测试可信扩展时开放开发者设置。", addHint: "列表已有 Bilayer 时可直接进入下一项；没有时按本页添加。",
    enabled: "Safari 报告了启用选项，请以扩展列表为准。", unknown: "暂时无法确认 Safari 扩展状态",
    openFailed: "请手动打开 Safari 设置", missing: "未找到配套扩展", accessTitle: "设置网站访问权限",
    adhoc: "临时签名", development: "本机开发签名", certificate: "证书签名", unchecked: "签名未知",
    visual: {
      apps: "应用程序",
      installed: "已安装",
      safariSettings: "Safari 设置",
      authHint: "密码 / 触控 ID",
      videoSite: "视频网站",
      pastePath: "粘贴路径",
      pickFolder: "选取文件夹",
    },
    menus: {
      settings: "设置", advanced: "高级", features: "显示网页开发者功能",
      developer: "开发者", unsigned: "允许未签名的扩展", temporary: "添加临时扩展…",
      extensions: "扩展", allowSite: "始终在此网站上允许",
    },
    move: "请先退出 Bilayer。直接从 DMG 打开时，Safari 可能找不到扩展。",
    install: ["复制应用", "把整个 Bilayer.app 拖到「应用程序」文件夹，然后推出 Bilayer 磁盘映像。"],
    launch: ["运行已安装的副本", "在访达中按 ⇧⌘A，打开 Bilayer，再继续设置 Safari。"],
    replace: "请退出 Bilayer，重新复制完整的 Bilayer.app。不要单独移动内置扩展。",
    installed: "已从「应用程序」启动。点「继续设置 Safari」，完成添加与启用。",
    manual: "在 Safari 按 ⌘, 打开设置，在扩展列表中找到并勾选 Bilayer，然后回到此页确认。",
    test: "「允许未签名」只是放行，不会添加扩展。仅用于可信测试；退出 Safari 后需重新允许。",
    developer: (m) => ["显示开发者选项", `Safari →「${m.settings}」→「${m.advanced}」→ 勾选「${m.features}」。`],
    unsigned: (m) => ["允许未签名的扩展", `切到「${m.developer}」，勾选「${m.unsigned}」，按系统提示验证身份。`],
    add: (m) => ["添加 Bilayer", `点下方「复制路径并打开 Safari 设置」；在「${m.developer}」点「${m.temporary}」，按 ⇧⌘G → ⌘V → ⏎。`],
    enable: ["启用并确认", "在 Safari 的扩展列表勾选 Bilayer，再勾选下方确认框。"],
    temporary: "仅在「已安装」列表缺失时使用。若出现两个副本，按 ⌘Q 重启 Safari 即可清除临时副本。",
    copyAndOpen: "复制路径并打开 Safari 设置", copyAndOpened: "已复制路径并打开设置",
    confirm: "我已在 Safari 的扩展列表中找到并勾选 Bilayer",
    safariRunning: "Safari 正在运行。请先完全退出（⌘Q），再继续设置扩展。",
    quitSafari: "退出 Safari",
    quitSafariManual: "已切到 Safari，请按 ⌘Q 完全退出。",
    access: "你已确认在 Safari 中启用。选择要使用双语字幕的网站，再逐个允许访问。",
    site: ["允许访问视频页", "打开视频页，点 Safari 工具栏中的 Bilayer，允许此网站并刷新。"],
    sites: ["选择视频网站", "在欢迎页第二步或「设置 → 字幕」选择 Netflix、YouTube、Bilibili、TED 或 Vimeo。"],
    help: "帮助",
    fix: "确认只从「应用程序」运行。点「重新检查」，关闭再打开 Safari 设置。临时签名包仍未出现时，按本页添加临时扩展；不要选择 App、appex 或 DMG。",
    open: "打开 Safari 设置", refresh: "重新检查", copy: "复制扩展路径", copied: "路径已复制",
    copyFailed: "未能复制路径，请重试。", back: "上一步", nextSafari: "继续设置 Safari", nextAccess: "继续网站授权", done: "完成",
  },
  ja: {
    stages: ["アプリのインストール", "機能拡張の設定", "サイトへのアクセス"],
    progress: (step) => `ステップ ${step} / 3`,
    image: "ディスクイメージからインストール", translocated: "一時的な場所から起動しています",
    outside: "「アプリケーション」から開いてください", checking: "インストール場所と Safari を確認中…",
    installedTitle: "インストールを確認しました", disabled: "Safari で Bilayer を有効にする",
    instructionProgress: (index, total) => `手順 ${index}/${total}`, nextInstruction: "次へ", backHelp: "案内に戻る", helpTitle: "設定のヘルプ",
    trustedTest: "テスト用の署名です。信頼できる機能拡張のテスト中だけ使ってください。", addHint: "一覧に Bilayer があれば次へ進みます。なければこの手順で追加します。",
    enabled: "Safari は有効と報告しています。一覧で確認してください。", unknown: "機能拡張の状態を確認できません",
    openFailed: "Safari の設定を手動で開いてください", missing: "機能拡張が見つかりません", accessTitle: "サイトへのアクセスを設定",
    adhoc: "アドホック署名", development: "開発用署名", certificate: "証明書で署名済み", unchecked: "署名不明",
    visual: {
      apps: "アプリケーション",
      installed: "インストール済み",
      safariSettings: "Safari 設定",
      authHint: "パスワード / Touch ID",
      videoSite: "動画サイト",
      pastePath: "パスを貼付",
      pickFolder: "フォルダ選択",
    },
    menus: {
      settings: "設定", advanced: "詳細", features: "Webデベロッパ用の機能を表示",
      developer: "デベロッパ", unsigned: "未署名の機能拡張を許可", temporary: "一時的な機能拡張を追加…",
      extensions: "機能拡張", allowSite: "このWebサイトで常に許可",
    },
    move: "まず Bilayer を終了します。DMG から直接開くと、Safari に表示されない場合があります。",
    install: ["アプリをコピー", "Bilayer.app 全体を「アプリケーション」にドラッグし、ディスクイメージを取り出します。"],
    launch: ["インストールしたアプリを起動", "Finder で ⇧⌘A を押して Bilayer を開き、Safari の設定へ進みます。"],
    replace: "Bilayer を終了し、アプリ全体をコピーし直してください。機能拡張だけを移動しないでください。",
    installed: "「アプリケーション」から起動しました。次へ進み、Safari に追加して有効にします。",
    manual: "Safari で ⌘, を押して設定を開き、一覧で Bilayer を有効にして、この画面で確認します。",
    test: "未署名の許可だけでは追加されません。信頼できるテストに限ってください。終了時にリセットされます。",
    developer: (m) => ["デベロッパ用の機能を表示", `Safari →「${m.settings}」→「${m.advanced}」→「${m.features}」をオン。`],
    unsigned: (m) => ["未署名の機能拡張を許可", `「${m.developer}」で「${m.unsigned}」を選び、認証します。`],
    add: (m) => ["Bilayer を追加", `下の「パスをコピーして設定を開く」を押し、「${m.developer}」→「${m.temporary}」→ ⇧⌘G → ⌘V → ⏎。`],
    enable: ["有効にして確認", "Safari の一覧で Bilayer をオンにし、下の確認欄にチェックします。"],
    temporary: "「インストール済み」にない場合のみ使用。二つ表示されたら ⌘Q で Safari を再起動します。",
    copyAndOpen: "パスをコピーして設定を開く", copyAndOpened: "コピー済み・設定を開きました",
    confirm: "Safari の一覧で Bilayer を見つけて有効にしました",
    safariRunning: "Safari が起動中です。機能拡張の設定前に Safari を終了（⌘Q）してください。",
    quitSafari: "Safari を終了",
    quitSafariManual: "Safari に切り替えました。⌘Q で完全に終了してください。",
    access: "Safari での有効化を確認しました。利用する動画サイトごとにアクセスを許可します。",
    site: ["動画サイトへのアクセスを許可", "ツールバーの Bilayer でサイトを許可し、ページを再読み込みします。"],
    sites: ["動画サイトを選ぶ", "初期設定か「設定 → 字幕」で Netflix、YouTube、Bilibili、TED、Vimeo を選びます。"],
    help: "ヘルプ",
    fix: "「アプリケーション」から起動し、「再確認」を押して Safari の設定を開き直します。アドホック署名でまだ表示されなければ、この画面の手順で一時的に追加します。App、appex、DMG は選びません。",
    open: "Safari の設定を開く", refresh: "再確認", copy: "拡張パスをコピー", copied: "パスをコピーしました",
    copyFailed: "コピーできませんでした。もう一度お試しください。", back: "戻る", nextSafari: "Safari の設定へ", nextAccess: "サイトのアクセスへ", done: "完了",
  },
  zh_TW: {
    stages: ["安裝應用程式", "延伸功能設定", "網站存取權限"],
    progress: (step) => `第 ${step} 步，共 3 步`,
    image: "請先從磁碟映像檔安裝", translocated: "macOS 正在暫存位置執行 Bilayer",
    outside: "請從「應用程式」打開 Bilayer", checking: "正在檢查安裝位置與 Safari 延伸功能…",
    installedTitle: "應用程式已安裝", disabled: "在 Safari 中啟用 Bilayer",
    instructionProgress: (index, total) => `操作 ${index}/${total}`, nextInstruction: "下一項", backHelp: "返回教學", helpTitle: "安裝說明",
    trustedTest: "此套件使用臨時簽署。僅在測試可信延伸功能時開放開發者設定。", addHint: "若列表已有 Bilayer 可直接前往下一項；否則請依本頁新增。",
    enabled: "Safari 回報已啟用選項，請以延伸功能列表為準。", unknown: "暫時無法確認 Safari 延伸功能狀態",
    openFailed: "請手動打開 Safari 設定", missing: "找不到隨附延伸功能", accessTitle: "設定網站存取權限",
    adhoc: "臨時簽署", development: "本機開發簽署", certificate: "憑證簽署", unchecked: "簽署未知",
    visual: {
      apps: "應用程式",
      installed: "已安裝",
      safariSettings: "Safari 設定",
      authHint: "密碼 / Touch ID",
      videoSite: "影片網站",
      pastePath: "貼上路徑",
      pickFolder: "選取檔案夾",
    },
    menus: {
      settings: "設定", advanced: "進階", features: "顯示網頁開發者功能",
      developer: "開發者", unsigned: "允許未簽署的延伸功能", temporary: "加入暫存延伸功能…",
      extensions: "延伸功能", allowSite: "永遠在此網站上允許",
    },
    move: "請先結束 Bilayer。直接從 DMG 開啟時，Safari 可能找不到延伸功能。",
    install: ["複製應用程式", "將整個 Bilayer.app 拖曳至「應用程式」檔案夾，再推出 Bilayer 磁碟映像檔。"],
    launch: ["執行已安裝的副本", "在 Finder 中按 ⇧⌘A，打開 Bilayer，再繼續設定 Safari。"],
    replace: "請結束 Bilayer，重新複製完整的 Bilayer.app。勿單獨移動內建延伸功能。",
    installed: "已從「應用程式」啟動。點選「繼續設定 Safari」，完成加入與啟用。",
    manual: "在 Safari 按 ⌘, 打開設定，在延伸功能列表勾選 Bilayer，再回到此頁確認。",
    test: "「允許未簽署」只會放行，不會加入延伸功能。僅限可信測試；結束 Safari 後需重新允許。",
    developer: (m) => ["顯示開發者選項", `Safari →「${m.settings}」→「${m.advanced}」→ 勾選「${m.features}」。`],
    unsigned: (m) => ["允許未簽署的延伸功能", `切換至「${m.developer}」，勾選「${m.unsigned}」並驗證身分。`],
    add: (m) => ["加入 Bilayer", `點下方「複製路徑並打開 Safari 設定」；在「${m.developer}」點「${m.temporary}」，按 ⇧⌘G → ⌘V → ⏎。`],
    enable: ["啟用並確認", "在 Safari 延伸功能列表勾選 Bilayer，再勾選下方確認框。"],
    temporary: "僅在「已安裝」列表缺少時使用。若出現兩個副本，按 ⌘Q 重啟 Safari 即可清除暫存副本。",
    copyAndOpen: "複製路徑並打開 Safari 設定", copyAndOpened: "已複製路徑並打開設定",
    confirm: "我已在 Safari 的延伸功能列表中找到並勾選 Bilayer",
    safariRunning: "Safari 正在執行。請先完全結束（⌘Q），再繼續設定延伸功能。",
    quitSafari: "結束 Safari",
    quitSafariManual: "已切換至 Safari，請按 ⌘Q 完全結束。",
    access: "你已確認在 Safari 中啟用。請選擇影片網站並逐一允許存取。",
    site: ["允許存取影片頁面", "開啟影片頁，點 Safari 工具列中的 Bilayer，允許此網站並重新整理。"],
    sites: ["選擇影片網站", "在歡迎頁第二步或「設定 → 字幕」選擇 Netflix、YouTube、Bilibili、TED 或 Vimeo。"],
    help: "說明",
    fix: "確認僅從「應用程式」執行。點「重新檢查」，關閉再開啟 Safari 設定。臨時簽署套件仍未出現時，依本頁加入暫存延伸功能；勿選取 App、appex 或 DMG。",
    open: "打開 Safari 設定", refresh: "重新檢查", copy: "複製延伸功能路徑", copied: "路徑已複製",
    copyFailed: "無法複製路徑，請重試。", back: "上一步", nextSafari: "繼續設定 Safari", nextAccess: "繼續網站授權", done: "完成",
  },
  ko: {
    stages: ["앱 설치", "확장 프로그램 설정", "웹사이트 접근 권한"],
    progress: (step) => `3단계 중 ${step}단계`,
    image: "먼저 디스크 이미지에서 설치하세요", translocated: "임시 위치에서 Bilayer가 실행 중입니다",
    outside: "‘응용 프로그램’에서 Bilayer를 여세요", checking: "설치 위치와 Safari 확인 중…",
    installedTitle: "앱 설치됨", disabled: "Safari에서 Bilayer 활성화",
    instructionProgress: (index, total) => `작업 ${index}/${total}`, nextInstruction: "다음 작업", backHelp: "안내로 돌아가기", helpTitle: "설치 도움말",
    trustedTest: "임시 서명 빌드입니다. 신뢰할 수 있는 테스트에만 개발자 설정을 사용하세요.", addHint: "목록에 Bilayer가 있으면 계속하고, 없으면 이 단계에서 추가하세요.",
    enabled: "Safari가 활성화로 표시합니다. 목록에서 직접 확인하세요.", unknown: "Safari 확장 상태를 확인할 수 없습니다",
    openFailed: "Safari 설정을 수동으로 여세요", missing: "함께 제공된 확장 프로그램 없음", accessTitle: "웹사이트 접근 권한 설정",
    adhoc: "임시 서명", development: "로컬 개발 서명", certificate: "인증서 서명", unchecked: "서명 알 수 없음",
    visual: {
      apps: "응용 프로그램",
      installed: "설치됨",
      safariSettings: "Safari 설정",
      authHint: "암호 / Touch ID",
      videoSite: "동영상 사이트",
      pastePath: "경로 붙여넣기",
      pickFolder: "폴더 선택",
    },
    menus: {
      settings: "설정", advanced: "고급", features: "웹 개발자용 기능 보기",
      developer: "개발자", unsigned: "서명되지 않은 확장 프로그램 허용", temporary: "임시 확장 프로그램 추가…",
      extensions: "확장 프로그램", allowSite: "이 웹사이트에서 항상 허용",
    },
    move: "먼저 Bilayer를 종료하세요. DMG에서 직접 열면 Safari가 확장 프로그램을 찾지 못할 수 있습니다.",
    install: ["앱 복사", "Bilayer.app 전체를 ‘응용 프로그램’으로 드래그한 뒤 디스크 이미지를 추출하세요."],
    launch: ["설치된 앱 열기", "Finder에서 ⇧⌘A를 눌러 Bilayer를 열고 Safari 설정을 계속하세요."],
    replace: "Bilayer를 종료하고 앱 전체를 다시 복사하세요. 확장 프로그램만 이동하지 마세요.",
    installed: "‘응용 프로그램’에서 실행 중입니다. Safari 설정을 계속 진행하세요.",
    manual: "Safari에서 ⌘,를 눌러 설정을 열고, 목록에서 Bilayer를 켠 뒤 아래에서 확인하세요.",
    test: "‘서명되지 않은 항목 허용’은 확장을 추가하지 않습니다. Safari 종료 시 초기화됩니다.",
    developer: (m) => ["개발자 옵션 표시", `Safari → ‘${m.settings}’ → ‘${m.advanced}’ → ‘${m.features}’ 선택.`],
    unsigned: (m) => ["서명되지 않은 확장 허용", `‘${m.developer}’에서 ‘${m.unsigned}’을 선택하고 인증하세요.`],
    add: (m) => ["Bilayer 추가", `아래 ‘경로 복사 후 Safari 설정 열기’ 후 ‘${m.developer}’ → ‘${m.temporary}’ → ⇧⌘G → ⌘V → ⏎.`],
    enable: ["활성화 및 확인", "Safari 확장 프로그램 목록에서 Bilayer를 켠 뒤 아래 확인란을 선택하세요."],
    temporary: "‘설치됨’ 목록에 없을 때만 사용하세요. 두 개가 보이면 ⌘Q로 Safari를 다시 시작하세요.",
    copyAndOpen: "경로 복사 후 Safari 설정 열기", copyAndOpened: "경로 복사됨 · 설정 열림",
    confirm: "Safari 확장 프로그램 목록에서 Bilayer를 찾아 켰습니다",
    safariRunning: "Safari가 실행 중입니다. 확장 설정 전에 Safari를 완전히 종료(⌘Q)하세요.",
    quitSafari: "Safari 종료",
    quitSafariManual: "Safari로 전환했습니다. ⌘Q를 눌러 완전히 종료하세요.",
    access: "Safari에서 활성화함을 확인했습니다. 동영상 사이트마다 접근을 허용하세요.",
    site: ["동영상 사이트 허용", "Safari 도구 막대의 Bilayer를 눌러 사이트를 허용하고 새로고침하세요."],
    sites: ["동영상 사이트 선택", "시작 안내 또는 ‘설정 → 자막’에서 Netflix, YouTube, Bilibili, TED, Vimeo를 선택하세요."],
    help: "도움말",
    fix: "‘응용 프로그램’ 복사본만 실행하세요. ‘다시 확인’을 누르고 Safari 설정을 다시 여세요. 임시 서명 빌드가 없으면 이 화면에서 추가하세요. 앱, appex, DMG는 선택하지 마세요.",
    open: "Safari 설정 열기", refresh: "다시 확인", copy: "확장 경로 복사", copied: "경로 복사됨",
    copyFailed: "경로를 복사하지 못했습니다. 다시 시도하세요.", back: "이전", nextSafari: "Safari 설정 계속", nextAccess: "웹사이트 권한 계속", done: "완료",
  },
  es: {
    stages: ["Instalar la app", "Ajustes de extensión", "Acceso a sitios"],
    progress: (step) => `Paso ${step} de 3`,
    image: "Instala desde la imagen de disco", translocated: "Bilayer se ejecuta desde una ruta temporal",
    outside: "Abre Bilayer desde Aplicaciones", checking: "Comprobando instalación y Safari…",
    installedTitle: "App instalada", disabled: "Activa Bilayer en Safari",
    instructionProgress: (index, total) => `Acción ${index}/${total}`, nextInstruction: "Siguiente", backHelp: "Volver", helpTitle: "Ayuda",
    trustedTest: "Compilación de prueba ad hoc. Usa ajustes de desarrollo solo para pruebas de confianza.", addHint: "Si Bilayer ya aparece, sigue. Si no, añádela aquí.",
    enabled: "Safari indica que está activada. Confírmalo en Extensiones.", unknown: "No se pudo confirmar el estado en Safari",
    openFailed: "Abre Ajustes de Safari manualmente", missing: "Falta la extensión integrada", accessTitle: "Permisos de sitios web",
    adhoc: "Ad hoc", development: "Desarrollo local", certificate: "Firmada", unchecked: "Firma desconocida",
    visual: {
      apps: "Aplicaciones",
      installed: "Instalada",
      safariSettings: "Ajustes de Safari",
      authHint: "Contraseña / Touch ID",
      videoSite: "sitio de vídeo",
      pastePath: "Pegar ruta",
      pickFolder: "Elegir carpeta",
    },
    menus: {
      settings: "Ajustes", advanced: "Avanzado", features: "Mostrar prestaciones para desarrolladores web",
      developer: "Desarrollador", unsigned: "Permitir extensiones sin firmar", temporary: "Añadir extensión temporal…",
      extensions: "Extensiones", allowSite: "Permitir siempre en este sitio web",
    },
    move: "Sal de Bilayer primero. Si abres el DMG directamente, Safari puede no encontrarla.",
    install: ["Copia la app", "Arrastra Bilayer.app a Aplicaciones y expulsa la imagen de disco."],
    launch: ["Abre la copia instalada", "Pulsa ⇧⌘A en el Finder, abre Bilayer y continúa."],
    replace: "Sal de Bilayer y copia la app completa de nuevo. No muevas la extensión sola.",
    installed: "Ejecutando desde Aplicaciones. Continúa para añadirla y activarla en Safari.",
    manual: "Pulsa ⌘, en Safari, activa Bilayer en Extensiones y confirma aquí.",
    test: "Permitir sin firmar no añade la extensión. Safari restablece esta opción al salir.",
    developer: (m) => ["Mostrar desarrollo", `Safari → “${m.settings}” → “${m.advanced}” → “${m.features}”.`],
    unsigned: (m) => ["Permitir sin firmar", `En “${m.developer}”, marca “${m.unsigned}” y autentícate.`],
    add: (m) => ["Añadir Bilayer", `Copia la ruta. En “${m.developer}” pulsa “${m.temporary}” y usa ⇧⌘G, ⌘V, ⏎.`],
    enable: ["Activar y confirmar", "Marca Bilayer en Extensiones de Safari y confirma abajo."],
    temporary: "Úsalo solo si falta en Instaladas. Si salen dos copias, pulsa ⌘Q para reiniciar Safari.",
    copyAndOpen: "Copiar ruta y abrir Safari", copyAndOpened: "Ruta copiada · Safari abierto",
    confirm: "Encontré y activé Bilayer en Extensiones de Safari",
    safariRunning: "Safari está abierto. Ciérralo (⌘Q) antes de configurar la extensión.",
    quitSafari: "Salir de Safari",
    quitSafariManual: "Safari en primer plano: pulsa ⌘Q para salir.",
    access: "Confirmado en Safari. Permite cada sitio de vídeo por separado.",
    site: ["Permitir el sitio", "Pulsa Bilayer en la barra de Safari, permite el sitio y recarga."],
    sites: ["Elegir sitios", "En la bienvenida o Ajustes → Subtítulos elige Netflix, YouTube, Bilibili, TED y Vimeo."],
    help: "Ayuda",
    fix: "Usa solo la copia en Aplicaciones. Pulsa “Comprobar” y reabre Ajustes de Safari. Si falta en ad hoc, añádela aquí; no elijas app, appex ni DMG.",
    open: "Ajustes de Safari", refresh: "Comprobar", copy: "Copiar ruta", copied: "Ruta copiada",
    copyFailed: "No se pudo copiar la ruta.", back: "Atrás", nextSafari: "Configurar Safari", nextAccess: "Configurar sitios", done: "Listo",
  },
  pt_BR: {
    stages: ["Instalar o app", "Ajustes da extensão", "Acesso a sites"],
    progress: (step) => `Passo ${step} de 3`,
    image: "Instale pela imagem de disco", translocated: "Bilayer está em um local temporário",
    outside: "Abra o Bilayer em Aplicativos", checking: "Verificando instalação e Safari…",
    installedTitle: "App instalado", disabled: "Ative o Bilayer no Safari",
    instructionProgress: (index, total) => `Ação ${index}/${total}`, nextInstruction: "Próxima", backHelp: "Voltar", helpTitle: "Ajuda",
    trustedTest: "Compilação de teste ad hoc. Use o modo desenvolvedor apenas para testes confiáveis.", addHint: "Se o Bilayer já estiver na lista, avance. Senão, adicione aqui.",
    enabled: "O Safari informa que está ativa. Confirme em Extensões.", unknown: "Não foi possível confirmar o status",
    openFailed: "Abra os Ajustes do Safari manualmente", missing: "Extensão integrada ausente", accessTitle: "Permissões de sites",
    adhoc: "Ad hoc", development: "Desenvolvimento", certificate: "Assinado", unchecked: "Assinatura desconhecida",
    visual: {
      apps: "Aplicativos",
      installed: "Instalado",
      safariSettings: "Ajustes do Safari",
      authHint: "Senha / Touch ID",
      videoSite: "site de vídeo",
      pastePath: "Colar caminho",
      pickFolder: "Escolher pasta",
    },
    menus: {
      settings: "Ajustes", advanced: "Avançado", features: "Mostrar recursos para desenvolvedores web",
      developer: "Desenvolvedor", unsigned: "Permitir extensões não assinadas", temporary: "Adicionar Extensão Temporária…",
      extensions: "Extensões", allowSite: "Sempre Permitir Neste Site",
    },
    move: "Encerre o Bilayer primeiro. Abrir direto do DMG pode impedir o Safari de encontrá-la.",
    install: ["Copiar o app", "Arraste Bilayer.app para Aplicativos e ejete a imagem de disco."],
    launch: ["Abrir a cópia instalada", "No Finder pressione ⇧⌘A, abra o Bilayer e continue."],
    replace: "Encerre o Bilayer e copie o app inteiro novamente. Não mova a extensão sozinha.",
    installed: "Em execução em Aplicativos. Continue para adicionar e ativar no Safari.",
    manual: "Pressione ⌘, no Safari, ative o Bilayer em Extensões e confirme aqui.",
    test: "Permitir não assinadas não adiciona a extensão. O Safari zera isso ao fechar.",
    developer: (m) => ["Mostrar desenvolvedor", `Safari → “${m.settings}” → “${m.advanced}” → “${m.features}”.`],
    unsigned: (m) => ["Permitir não assinadas", `Em “${m.developer}”, marque “${m.unsigned}” e autentique.`],
    add: (m) => ["Adicionar Bilayer", `Copie o caminho. Em “${m.developer}” clique “${m.temporary}” e use ⇧⌘G, ⌘V, ⏎.`],
    enable: ["Ativar e confirmar", "Marque o Bilayer em Extensões do Safari e confirme abaixo."],
    temporary: "Use só se faltar em Instaladas. Se aparecerem duas cópias, use ⌘Q para reiniciar o Safari.",
    copyAndOpen: "Copiar caminho e abrir Safari", copyAndOpened: "Caminho copiado · Safari aberto",
    confirm: "Encontrei e ativei o Bilayer em Extensões do Safari",
    safariRunning: "O Safari está aberto. Encerre-o (⌘Q) antes de configurar a extensão.",
    quitSafari: "Encerrar Safari",
    quitSafariManual: "Safari em foco: pressione ⌘Q para encerrar.",
    access: "Confirmado no Safari. Permita cada site de vídeo separadamente.",
    site: ["Permitir o site", "Clique no Bilayer na barra do Safari, permita o site e recarregue."],
    sites: ["Escolher sites", "No início ou Ajustes → Legendas escolha Netflix, YouTube, Bilibili, TED e Vimeo."],
    help: "Ajuda",
    fix: "Use apenas a cópia em Aplicativos. Clique em “Verificar” e reabra Ajustes do Safari. Em ad hoc, adicione aqui; não escolha app, appex nem DMG.",
    open: "Ajustes do Safari", refresh: "Verificar", copy: "Copiar caminho", copied: "Caminho copiado",
    copyFailed: "Não foi possível copiar o caminho.", back: "Voltar", nextSafari: "Configurar Safari", nextAccess: "Configurar sites", done: "Concluir",
  },
  fr: {
    stages: ["Installer l’app", "Réglages d’extension", "Accès aux sites"],
    progress: (step) => `Étape ${step} sur 3`,
    image: "Installez depuis l’image disque", translocated: "Bilayer s’exécute depuis un dossier temporaire",
    outside: "Ouvrez Bilayer depuis Applications", checking: "Vérification de l’installation et Safari…",
    installedTitle: "App installée", disabled: "Activez Bilayer dans Safari",
    instructionProgress: (index, total) => `Action ${index}/${total}`, nextInstruction: "Suivant", backHelp: "Retour", helpTitle: "Aide",
    trustedTest: "Version de test ad hoc. Réservé aux tests d’extensions de confiance.", addHint: "Si Bilayer est déjà listée, continuez. Sinon ajoutez-la ici.",
    enabled: "Safari signale l’extension activée. Vérifiez dans la liste.", unknown: "Impossible de confirmer l’état dans Safari",
    openFailed: "Ouvrez les réglages Safari manuellement", missing: "Extension intégrée manquante", accessTitle: "Accès aux sites web",
    adhoc: "Ad hoc", development: "Développement", certificate: "Signée", unchecked: "Signature inconnue",
    visual: {
      apps: "Applications",
      installed: "Installée",
      safariSettings: "Réglages Safari",
      authHint: "Mot de passe / Touch ID",
      videoSite: "site vidéo",
      pastePath: "Coller chemin",
      pickFolder: "Choisir dossier",
    },
    menus: {
      settings: "Réglages", advanced: "Avancées", features: "Afficher les fonctionnalités pour les développeurs web",
      developer: "Développement", unsigned: "Autoriser les extensions non signées", temporary: "Ajouter une extension temporaire…",
      extensions: "Extensions", allowSite: "Toujours autoriser sur ce site web",
    },
    move: "Quittez Bilayer d’abord. Lancer le DMG peut empêcher Safari de trouver l’extension.",
    install: ["Copier l’app", "Glissez Bilayer.app dans Applications, puis éjectez l’image disque."],
    launch: ["Ouvrir la copie installée", "Appuyez sur ⇧⌘A dans le Finder, ouvrez Bilayer et continuez."],
    replace: "Quittez Bilayer et recopiez toute l’app. Ne déplacez pas l’extension seule.",
    installed: "Lancée depuis Applications. Continuez pour activer l’extension dans Safari.",
    manual: "Appuyez sur ⌘, dans Safari, cochez Bilayer dans Extensions et confirmez ici.",
    test: "Autoriser les extensions non signées ne les ajoute pas. Réinitialisé à la fermeture.",
    developer: (m) => ["Afficher le mode dev", `Safari → « ${m.settings} » → « ${m.advanced} » → « ${m.features} ».`],
    unsigned: (m) => ["Autoriser non signées", `Dans « ${m.developer} », cochez « ${m.unsigned} » et validez.`],
    add: (m) => ["Ajouter Bilayer", `Copiez le chemin. Dans « ${m.developer} » cliquez « ${m.temporary} » puis ⇧⌘G, ⌘V, ⏎.`],
    enable: ["Activer et confirmer", "Cochez Bilayer dans Extensions de Safari puis confirmez ci-dessous."],
    temporary: "Seulement si absente d’Installées. Si deux copies apparaissent, relancez Safari (⌘Q).",
    copyAndOpen: "Copier et ouvrir Safari", copyAndOpened: "Chemin copié · Safari ouvert",
    confirm: "J’ai trouvé et activé Bilayer dans Extensions de Safari",
    safariRunning: "Safari est ouvert. Quittez-le (⌘Q) avant de configurer l’extension.",
    quitSafari: "Quitter Safari",
    quitSafariManual: "Safari est au premier plan : appuyez sur ⌘Q pour quitter.",
    access: "Confirmé dans Safari. Autorisez chaque site vidéo séparément.",
    site: ["Autoriser le site", "Cliquez Bilayer dans la barre Safari, autorisez et rechargez."],
    sites: ["Choisir les sites", "Dans l’accueil ou Réglages → Sous-titres : Netflix, YouTube, Bilibili, TED et Vimeo."],
    help: "Aide",
    fix: "Lancez uniquement la copie d’Applications. Cliquez « Revérifier » et rouvrez Safari. En ad hoc, ajoutez-la ici sans choisir l’app, l’appex ni le DMG.",
    open: "Réglages Safari", refresh: "Revérifier", copy: "Copier le chemin", copied: "Chemin copié",
    copyFailed: "Échec de la copie du chemin.", back: "Retour", nextSafari: "Configurer Safari", nextAccess: "Configurer les sites", done: "Terminer",
  },
  de: {
    stages: ["App installieren", "Erweiterungen", "Website-Zugriff"],
    progress: (step) => `Schritt ${step} von 3`,
    image: "Zuerst vom Disk-Image installieren", translocated: "Bilayer läuft an einem temporären Ort",
    outside: "Bilayer aus Programme öffnen", checking: "Installation und Safari werden geprüft…",
    installedTitle: "App installiert", disabled: "Bilayer in Safari aktivieren",
    instructionProgress: (index, total) => `Aktion ${index}/${total}`, nextInstruction: "Weiter", backHelp: "Zurück", helpTitle: "Hilfe",
    trustedTest: "Ad-hoc-Testbuild. Entwickleroptionen nur für vertrauenswürdige Tests nutzen.", addHint: "Ist Bilayer bereits gelistet, weiter. Sonst hier hinzufügen.",
    enabled: "Safari meldet aktiv. Bitte in den Erweiterungen bestätigen.", unknown: "Safari-Status nicht bestätigbar",
    openFailed: "Safari-Einstellungen manuell öffnen", missing: "Erweiterung fehlt im Paket", accessTitle: "Website-Zugriff einrichten",
    adhoc: "Ad-hoc", development: "Entwicklung", certificate: "Signiert", unchecked: "Signatur unbekannt",
    visual: {
      apps: "Programme",
      installed: "Installiert",
      safariSettings: "Safari-Einstellungen",
      authHint: "Passwort / Touch ID",
      videoSite: "Videoseite",
      pastePath: "Pfad einfügen",
      pickFolder: "Ordner wählen",
    },
    menus: {
      settings: "Einstellungen", advanced: "Erweitert", features: "Funktionen für Webentwickler anzeigen",
      developer: "Entwickler", unsigned: "Nicht signierte Erweiterungen erlauben", temporary: "Temporäre Erweiterung hinzufügen…",
      extensions: "Erweiterungen", allowSite: "Auf dieser Website immer erlauben",
    },
    move: "Beenden Sie Bilayer zuerst. Vom DMG aus findet Safari die Erweiterung ggf. nicht.",
    install: ["App kopieren", "Bilayer.app in „Programme“ ziehen und das Disk-Image auswerfen."],
    launch: ["Installierte App öffnen", "Im Finder ⇧⌘A drücken, Bilayer öffnen und fortfahren."],
    replace: "Bilayer beenden und die gesamte App erneut kopieren. Erweiterung nicht einzeln bewegen.",
    installed: "Start aus Programme. Weiter, um Bilayer in Safari hinzuzufügen und zu aktivieren.",
    manual: "In Safari ⌘, drücken, Bilayer unter Erweiterungen aktivieren und hier bestätigen.",
    test: "Nicht signierte erlauben fügt nichts hinzu. Wird beim Beenden von Safari zurückgesetzt.",
    developer: (m) => ["Entwickler anzeigen", `Safari → „${m.settings}“ → „${m.advanced}“ → „${m.features}“.`],
    unsigned: (m) => ["Unsignierte erlauben", `Unter „${m.developer}“ „${m.unsigned}“ aktivieren und bestätigen.`],
    add: (m) => ["Bilayer hinzufügen", `Pfad kopieren. Unter „${m.developer}“ „${m.temporary}“ → ⇧⌘G, ⌘V, ⏎.`],
    enable: ["Aktivieren & bestätigen", "Bilayer in Safari-Erweiterungen aktivieren und unten bestätigen."],
    temporary: "Nur nutzen, wenn sie unter Installiert fehlt. Bei zwei Kopien Safari mit ⌘Q neu starten.",
    copyAndOpen: "Pfad kopieren & Safari öffnen", copyAndOpened: "Kopiert · Safari geöffnet",
    confirm: "Ich habe Bilayer in den Safari-Erweiterungen aktiviert",
    safariRunning: "Safari läuft. Beenden Sie Safari (⌘Q) vor dem Einrichten der Erweiterung.",
    quitSafari: "Safari beenden",
    quitSafariManual: "Safari ist im Fokus: Mit ⌘Q vollständig beenden.",
    access: "In Safari bestätigt. Jede Videoseite einzeln freigeben.",
    site: ["Videoseite erlauben", "In Safari auf Bilayer klicken, Website erlauben und neu laden."],
    sites: ["Videoseiten wählen", "Beim Start oder Einstellungen → Untertitel: Netflix, YouTube, Bilibili, TED, Vimeo."],
    help: "Hilfe",
    fix: "Nur die Kopie in Programme starten. „Prüfen“ klicken und Safari-Einstellungen neu öffnen. Bei Ad-hoc hier hinzufügen; keine App, appex oder DMG wählen.",
    open: "Safari-Einstellungen", refresh: "Prüfen", copy: "Pfad kopieren", copied: "Pfad kopiert",
    copyFailed: "Pfad konnte nicht kopiert werden.", back: "Zurück", nextSafari: "Safari einrichten", nextAccess: "Websites einrichten", done: "Fertig",
  },
};

const SHORTCUT_RE = /(⇧⌘G|⇧⌘A|⌘,|⌘V|⌘Q|⏎)/g;

function resolveLocale(tag) {
  const normalized = String(tag || "").trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return "en";
  if (normalized.startsWith("zh-tw") || normalized.startsWith("zh-hk") || normalized.startsWith("zh-mo") || normalized.startsWith("zh-hant")) {
    return "zh_TW";
  }
  if (normalized.startsWith("zh")) return "zh_CN";
  if (normalized.startsWith("pt")) return "pt_BR";
  const prefix = normalized.split("-")[0];
  return Object.hasOwn(copy, prefix) ? prefix : "en";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendShortcuts(parent, text) {
  const parts = String(text || "").split(SHORTCUT_RE);
  for (const part of parts) {
    if (!part) continue;
    if (part === "⇧⌘G" || part === "⇧⌘A" || part === "⌘," || part === "⌘V" || part === "⌘Q" || part === "⏎") {
      parent.append(el("kbd", "keycap", part));
    } else {
      parent.append(part);
    }
  }
}

function appendFormattedText(parent, text, menus) {
  const values = Object.values(menus).filter(Boolean).sort((a, b) => b.length - a.length);
  const escaped = values.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = escaped.length
    ? new RegExp(`([「“„«]\\s?(?:${escaped.join("|")})\\s?[」”«»])`, "g")
    : null;
  if (!pattern) {
    appendShortcuts(parent, text);
    return;
  }
  let cursor = 0;
  for (const match of String(text || "").matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) appendShortcuts(parent, text.slice(cursor, start));
    parent.append(el("mark", "menu-chip", match[0]));
    cursor = start + match[0].length;
  }
  if (cursor < text.length) appendShortcuts(parent, text.slice(cursor));
}

const byId = (id) => document.getElementById(id);
const language = byId("language");
const confirmation = byId("enabledConfirm");
const bridge = () => window.webkit?.messageHandlers?.controller;
language.value = resolveLocale(navigator.language);
let current = { location: "unknown", signature: "unknown", status: "checking" };
let step = 1;
let instruction = 0;
let showingHelp = false;
let pathCopied = false;
let quitSafariFallback = false;

const appearance = window.matchMedia("(prefers-color-scheme: dark)");
function applyAppearance({ matches }) {
  document.body.dataset.bl2Theme = matches ? "dark" : "light";
}
applyAppearance(appearance);
appearance.addEventListener("change", applyAppearance);

function setupInstructions(strings, menus) {
  return current.signature === "adhoc"
    ? [strings.developer(menus), strings.unsigned(menus), strings.add(menus), strings.enable]
    : [strings.enable];
}

function makeWindowFrame(strings, menus, activeTab, bodyNode, extraChip) {
  const frame = el("div", "mock-window");
  const chrome = el("div", "mock-chrome");
  const dots = el("span", "mock-dots");
  dots.append(el("i", "dot-r"), el("i", "dot-y"), el("i", "dot-g"));
  chrome.append(dots, el("span", "mock-title", strings.visual.safariSettings));
  if (extraChip) chrome.append(el("kbd", "keycap keycap-sm", extraChip));
  const tabs = el("div", "mock-tabs");
  for (const [key, label] of [
    ["advanced", menus.advanced],
    ["developer", menus.developer],
    ["extensions", menus.extensions],
  ]) {
    tabs.append(el("span", key === activeTab ? "mock-tab is-active" : "mock-tab", label));
  }
  frame.append(chrome, tabs, bodyNode);
  return frame;
}

function makeCheckRow(label, highlighted, badge) {
  const row = el("div", highlighted ? "mock-row is-target" : "mock-row");
  const box = el("span", highlighted ? "mock-check is-on" : "mock-check", highlighted ? "✓" : "");
  row.append(box, el("span", "mock-label", label));
  if (badge) row.append(el("span", "mock-badge", badge));
  return row;
}

function buildVisual(strings, menus, available, installed, testing, lastInstruction) {
  if (!installed || !available) {
    if (current.status === "checking" || current.signature === "missing") return null;
    const flow = el("div", "mock-flow");
    const app = el("div", "mock-pill is-brand", "Bilayer.app");
    const arrow = el("span", "mock-arrow", "→");
    const apps = el("div", "mock-pill is-target", strings.visual.apps);
    const shortcut = el("kbd", "keycap", "⇧⌘A");
    flow.append(app, arrow, apps, shortcut);
    return flow;
  }
  if (step === 1) {
    const strip = el("div", "mock-checklist");
    strip.append(
      el("span", "mock-step is-done", `✓ ${strings.visual.installed}`),
      el("span", "mock-arrow", "→"),
      el("span", "mock-step is-current", `2. ${strings.stages[1]}`),
      el("span", "mock-arrow", "→"),
      el("span", "mock-step", `3. ${strings.stages[2]}`),
    );
    return strip;
  }
  if (step === 2) {
    const wrapper = el("div", "mock-stack");
    if (testing && instruction === 0) {
      const body = el("div", "mock-body");
      body.append(makeCheckRow(menus.features, true));
      wrapper.append(makeWindowFrame(strings, menus, "advanced", body, "⌘,"));
      return wrapper;
    }
    if (testing && instruction === 1) {
      const body = el("div", "mock-body");
      body.append(makeCheckRow(menus.unsigned, true, `🔒 ${strings.visual.authHint}`));
      wrapper.append(makeWindowFrame(strings, menus, "developer", body));
      return wrapper;
    }
    if (testing && instruction === 2) {
      const tiles = el("div", "mock-tiles");
      const t1 = el("div", pathCopied ? "mock-tile is-done" : "mock-tile is-target");
      t1.append(el("b", "", "1"), el("span", "", pathCopied ? `✓ ${strings.copied}` : strings.copy));
      const t2 = el("div", "mock-tile");
      t2.append(el("b", "", "2"), el("span", "", menus.temporary));
      const t3 = el("div", "mock-tile");
      const keys = el("span", "mock-keys");
      keys.append(el("kbd", "keycap keycap-sm", "⇧⌘G"), el("span", "", "→"), el("kbd", "keycap keycap-sm", "⌘V"), el("span", "", "→"), el("kbd", "keycap keycap-sm", "⏎"));
      t3.append(el("b", "", "3"), keys);
      tiles.append(t1, t2, t3);
      wrapper.append(tiles);
      return wrapper;
    }
    if (lastInstruction) {
      const body = el("div", "mock-body");
      body.append(makeCheckRow("Bilayer", true));
      wrapper.append(makeWindowFrame(strings, menus, "extensions", body));
      return wrapper;
    }
  }
  if (step === 3) {
    const bar = el("div", "mock-stack");
    const toolbar = el("div", "mock-toolbar");
    toolbar.append(
      el("span", "mock-url", strings.visual.videoSite),
      el("span", "mock-ext-btn is-target", "Bilayer"),
    );
    const popover = el("div", "mock-popover");
    popover.append(makeCheckRow(menus.allowSite, true));
    bar.append(toolbar, popover);
    return bar;
  }
  return null;
}

function render() {
  const strings = copy[language.value] ?? copy.en;
  const menus = strings.menus;
  const { location, signature, status, error, build, extensionPath } = current;
  const installed = location === "installed";
  const available = installed && signature !== "missing";
  const state = !installed ? (status === "checking" ? "checking" : location) : signature === "missing" ? "missing" : status;
  const testing = signature === "adhoc";
  const instructions = setupInstructions(strings, menus);
  const lastInstruction = instruction === instructions.length - 1;
  const setup = step === 2 && available && !showingHelp;
  const addAction = setup && testing && instruction === 2;
  document.documentElement.lang = BCP47[language.value] ?? "en";
  document.body.dataset.state = state;
  document.body.dataset.step = String(step);
  byId("stage").textContent = strings.stages[step - 1];
  byId("progress").textContent = strings.progress(step);
  byId("subprogress").hidden = !setup || !testing;
  byId("subprogress").textContent = strings.instructionProgress(instruction + 1, instructions.length);
  const signatureLabel = signature === "unknown" ? strings.unchecked : strings[signature];
  byId("build").textContent = ["Safari", build, signature === "missing" ? "" : signatureLabel].filter(Boolean).join(" · ");
  byId("title").textContent = showingHelp ? strings.helpTitle : !available ? strings[state] : step === 1 ? strings.installedTitle : step === 2 ? instructions[instruction][0] : strings.accessTitle;
  byId("error").hidden = !error;
  byId("error").textContent = error || "";
  const hint = byId("stateHint");
  hint.hidden = !setup || !lastInstruction;
  hint.textContent = strings[status] || "";
  hint.dataset.tone = status === "enabled" ? "enabled" : "";
  let summary = strings.installed;
  let steps = [strings.install, strings.launch];
  if (!installed) {
    summary = status === "checking" ? "" : strings.move;
    if (status === "checking") steps = [];
  } else if (signature === "missing") {
    summary = strings.replace;
    steps = [];
  } else if (showingHelp) {
    summary = strings.fix;
    steps = [];
  } else if (step === 2) {
    summary = !testing || lastInstruction ? strings.manual : instruction === 0 ? strings.trustedTest : instruction === 1 ? strings.test : strings.addHint;
    steps = [instructions[instruction]];
  } else if (step === 3) {
    summary = strings.access;
    steps = [strings.sites, strings.site];
  }
  byId("summary").textContent = summary;

  const visual = byId("visual");
  const visualContent = showingHelp ? null : buildVisual(strings, menus, available, installed, testing, lastInstruction);
  visual.hidden = !visualContent;
  if (visualContent) {
    visual.replaceChildren(visualContent);
  } else {
    visual.replaceChildren();
  }

  byId("steps").hidden = steps.length === 0;
  byId("steps").replaceChildren(...steps.map(([label, text]) => {
    const item = document.createElement("li");
    const block = document.createElement("div");
    if (step !== 2) {
      const title = document.createElement("b");
      title.textContent = label;
      block.append(title);
    }
    const detail = document.createElement("p");
    appendFormattedText(detail, text, menus);
    block.append(detail);
    item.append(block);
    return item;
  }));
  byId("temporary").hidden = !addAction;
  byId("temporary").textContent = strings.temporary;
  const showSafariRunning = step === 1 && available && current.safariRunning === "true" && !showingHelp;
  byId("safariRunning").hidden = !showSafariRunning;
  const safariRunningText = byId("safariRunningText");
  safariRunningText.replaceChildren();
  appendShortcuts(safariRunningText, quitSafariFallback ? strings.quitSafariManual : strings.safariRunning);
  byId("quitSafari").hidden = !bridge();
  byId("quitSafariLabel").textContent = strings.quitSafari;
  byId("confirmation").hidden = !setup || !lastInstruction;
  byId("confirmLabel").textContent = strings.confirm;
  byId("help").hidden = step !== 2 || !available || showingHelp;
  byId("helpLabel").textContent = strings.help;
  byId("nativeActions").hidden = step !== 2 || !available || !bridge();
  byId("copyOpen").hidden = !addAction || !extensionPath;
  byId("copy").hidden = !testing || !extensionPath || !showingHelp;
  byId("refresh").hidden = !showingHelp && !lastInstruction;
  byId("open").hidden = addAction;
  byId("openLabel").textContent = strings.open;
  byId("refreshLabel").textContent = strings.refresh;
  byId("copyLabel").textContent = pathCopied ? strings.copied : strings.copy;
  byId("copyOpenLabel").textContent = pathCopied ? strings.copyAndOpened : strings.copyAndOpen;
  byId("back").hidden = step === 1;
  byId("backLabel").textContent = showingHelp ? strings.backHelp : strings.back;
  byId("next").hidden = showingHelp;
  byId("next").disabled = step !== 3 && (!available || (step === 2 && lastInstruction && !confirmation.checked));
  byId("nextLabel").textContent = step === 1 ? strings.nextSafari : step === 3 ? strings.done : !lastInstruction ? strings.nextInstruction : strings.nextAccess;
}

window.installState = (info) => {
  current = info;
  if (info.safariRunning !== "true") {
    quitSafariFallback = false;
  }
  if (info.location !== "installed" || info.signature === "missing") {
    step = 1;
    instruction = 0;
    showingHelp = false;
    pathCopied = false;
    confirmation.checked = false;
  }
  render();
};

window.safariQuitResult = (terminated) => {
  quitSafariFallback = !terminated;
  render();
};

window.extensionPathCopied = (copied) => {
  const strings = copy[language.value] ?? copy.en;
  if (copied) {
    pathCopied = true;
    render();
  } else {
    byId("error").hidden = false;
    byId("error").textContent = strings.copyFailed;
  }
};

language.addEventListener("change", render);
confirmation.addEventListener("change", render);
byId("next").addEventListener("click", () => {
  if (byId("next").disabled || showingHelp) return;
  if (step === 3) {
    bridge()?.postMessage("close-window");
    return;
  }
  const instructions = setupInstructions(copy[language.value] ?? copy.en, (copy[language.value] ?? copy.en).menus);
  if (step === 2 && instruction < instructions.length - 1) {
    instruction += 1;
  } else {
    step += 1;
    instruction = 0;
  }
  render();
});
byId("back").addEventListener("click", () => {
  if (showingHelp) {
    showingHelp = false;
  } else if (step === 1) {
    return;
  } else if (step === 2 && instruction > 0) {
    instruction -= 1;
  } else {
    step -= 1;
    instruction = step === 2 ? setupInstructions(copy[language.value] ?? copy.en, (copy[language.value] ?? copy.en).menus).length - 1 : 0;
  }
  render();
});
byId("help").addEventListener("click", () => {
  showingHelp = true;
  render();
});
byId("copyOpen").addEventListener("click", () => bridge()?.postMessage("copy-and-open-preferences"));
byId("quitSafari").addEventListener("click", () => bridge()?.postMessage("quit-safari"));
byId("open").addEventListener("click", () => bridge()?.postMessage("open-preferences"));
byId("refresh").addEventListener("click", () => bridge()?.postMessage("refresh"));
byId("copy").addEventListener("click", () => bridge()?.postMessage("copy-extension-path"));
render();
