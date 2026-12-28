// [INPUT]: 系统外观、ViewController 传入的安装位置、签名和 Safari 状态。
// [OUTPUT]: 三语安装阶段、欢迎页主题和用户触发的刷新及设置请求。
// [POS]: 宿主安装页的只读状态投影。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
"use strict";
const copy = {
  zh: {
    stages: ["安装应用", "扩展设置", "网站访问权限"],
    progress: (step) => `第 ${step} 步，共 3 步`,
    image: "请先从磁盘映像安装",
    translocated: "macOS 正在临时位置运行 Bilayer",
    outside: "请从「应用程序」打开 Bilayer",
    checking: "正在检查 Safari 扩展…",
    disabled: "在 Safari 中启用 Bilayer",
    enabled: "Bilayer 已在 Safari 中启用",
    unknown: "暂时无法确认扩展状态",
    openFailed: "请手动打开 Safari 设置",
    missing: "未找到配套扩展",
    adhoc: "临时签名", development: "本机开发签名", certificate: "证书签名", unchecked: "签名未知",
    move: "请先退出 Bilayer。直接从 DMG 打开时，Safari 可能找不到扩展。",
    install: ["复制应用", "把 Bilayer.app 拖到「应用程序」文件夹，然后推出 Bilayer 磁盘映像。"],
    launch: ["运行已安装的副本", "在访达中按 ⇧⌘A，打开 Bilayer，再按这里的提示设置。"],
    replace: "请退出 Bilayer，重新复制完整的 Bilayer.app。不要单独移动内置扩展。",
    installed: "已从「应用程序」启动。打开 Safari 设置，选择「扩展」。",
    manual: "在 Safari 按 ⌘, 打开设置。看不到 Bilayer 时，按下方步骤检查。",
    test: "此测试版使用临时签名。仅在测试可信扩展时开启下方选项，完全退出 Safari 后需要重新勾选。",
    developer: ["显示开发者选项", "Safari → 设置 → 高级 → 勾选「显示网页开发者功能」。"],
    unsigned: ["允许未签名的扩展", "切到「开发者」，勾选「允许未签名的扩展」，按系统提示验证身份。"],
    enable: ["启用扩展", "在「扩展」中勾选 Bilayer，然后回到此窗口。"],
    access: "选择要使用双语字幕的网站，再逐个允许 Safari 访问。",
    site: ["允许访问视频页", "打开视频页，点 Safari 工具栏中的 Bilayer，允许此网站并刷新。"],
    sites: ["选择视频网站", "在欢迎页第二步或「设置 → 字幕」选择 Netflix、YouTube、Bilibili、TED 或 Vimeo。需要授权时，点「授权并启用」。"],
    help: "扩展列表里仍然没有 Bilayer？",
    fix: "退出 Bilayer，推出所有 Bilayer 磁盘映像，确认只从「应用程序」打开。关闭再打开 Safari 设置。若重启 Safari，临时签名包需再次允许未签名扩展。仍未显示时，按 DMG 中的 Start Here.txt 添加临时扩展。",
    open: "打开 Safari 扩展设置", refresh: "重新检查",
  },
  ja: {
    stages: ["アプリのインストール", "機能拡張の設定", "サイトへのアクセス"],
    progress: (step) => `ステップ ${step} / 3`,
    image: "ディスクイメージからインストール",
    translocated: "一時的な場所から起動しています",
    outside: "「アプリケーション」から開いてください",
    checking: "Safari 機能拡張を確認中…",
    disabled: "Safari で Bilayer を有効にする",
    enabled: "Safari で Bilayer は有効です",
    unknown: "機能拡張の状態を確認できません",
    openFailed: "Safari の設定を手動で開いてください",
    missing: "機能拡張が見つかりません",
    adhoc: "アドホック署名", development: "開発用署名", certificate: "証明書で署名済み", unchecked: "署名不明",
    move: "まず Bilayer を終了します。DMG から直接開くと、Safari に機能拡張が表示されない場合があります。",
    install: ["アプリをコピー", "Bilayer.app を「アプリケーション」にドラッグし、ディスクイメージを取り出します。"],
    launch: ["インストールしたアプリを起動", "Finder で ⇧⌘A を押し、Bilayer を開いて案内に従います。"],
    replace: "Bilayer を終了し、Bilayer.app 全体をコピーし直してください。機能拡張だけを移動しないでください。",
    installed: "「アプリケーション」から起動しました。Safari の設定で「機能拡張」を確認します。",
    manual: "Safari で ⌘, を押して設定を開きます。Bilayer が見つからない場合は以下を確認してください。",
    test: "テスト用の署名です。信頼できる機能拡張のテスト中だけ許可してください。Safari を終了すると設定はリセットされます。",
    developer: ["デベロッパ用の機能を表示", "「詳細」で「Webデベロッパ用の機能を表示」をオンにします。"],
    unsigned: ["未署名の機能拡張を許可", "「デベロッパ」で「未署名の機能拡張を許可」を選び、認証します。"],
    enable: ["機能拡張を有効にする", "「機能拡張」で Bilayer をオンにして、この画面に戻ります。"],
    access: "Safari で有効になっています。Web サイトごとにアクセス許可を確認してください。",
    site: ["動画ページでアクセスを許可", "ツールバーの Bilayer でサイトを許可し、ページを再読み込みします。"],
    sites: ["動画サイトを選ぶ", "初期設定の手順 2 か「設定 → 字幕」で Netflix、YouTube、Bilibili、TED、Vimeo を選択。必要なら「許可して有効にする」を押します。"],
    help: "一覧に Bilayer が表示されない場合",
    fix: "Bilayer を終了し、ディスクイメージを取り出します。「アプリケーション」から起動し直し、Safari の設定を開き直してください。Safari 再起動後、アドホック署名の場合は再度許可します。表示されなければ DMG の Start Here.txt にある一時版の手順をお試しください。",
    open: "Safari の機能拡張設定を開く", refresh: "再確認",
  },
  en: {
    stages: ["Install the app", "Extension settings", "Website access"],
    progress: (step) => `Step ${step} of 3`,
    image: "Install from the disk image first",
    translocated: "Bilayer is running from a temporary location",
    outside: "Open Bilayer from Applications",
    checking: "Checking the Safari extension…",
    disabled: "Turn on Bilayer in Safari",
    enabled: "Bilayer is on in Safari",
    unknown: "Couldn’t confirm the extension status",
    openFailed: "Open Safari settings manually",
    missing: "Companion extension missing",
    adhoc: "Ad hoc", development: "Local development", certificate: "Certificate signed", unchecked: "Unknown signature",
    move: "Quit Bilayer first. Safari may not find the extension if you run the app directly from the disk image.",
    install: ["Copy the app", "Drag Bilayer.app to Applications, then eject the Bilayer disk image."],
    launch: ["Open the installed copy", "In Finder, press ⇧⌘A and open Bilayer. Continue setup there."],
    replace: "Quit Bilayer and copy the entire app again. Keep the extension inside the app.",
    installed: "Running from Applications. Check the Extensions tab in Safari settings.",
    manual: "Press ⌘, in Safari to open Settings. If Bilayer is missing, follow these steps.",
    test: "This is an ad hoc build. Allow unsigned extensions only for trusted tests. Safari resets this option when you quit.",
    developer: ["Show developer settings", "In Advanced, select “Show features for web developers”."],
    unsigned: ["Allow unsigned extensions", "In Developer, turn on this option and authenticate if asked."],
    enable: ["Turn on the extension", "In Extensions, select Bilayer and return to this window."],
    access: "Safari confirms the extension is on. Check access for each website separately.",
    site: ["Allow the video site", "Open a video, click Bilayer in the Safari toolbar, allow this site and reload."],
    sites: ["Choose video sites", "Find Netflix, YouTube, Bilibili, TED and Vimeo in setup step 2 or Settings → Subtitles. Click “Authorize and enable” where needed."],
    help: "Still missing from Extensions?",
    fix: "Quit Bilayer, eject all Bilayer disk images, then launch only the copy in Applications. Reopen Safari settings. After restarting Safari, allow unsigned extensions again for ad hoc builds only. If still missing, see Start Here.txt on the disk image for the temporary option.",
    open: "Open Safari Extension Settings", refresh: "Check again",
  },
};

const byId = (id) => document.getElementById(id);
const language = byId("language");
const bridge = () => window.webkit?.messageHandlers?.controller;
const initial = navigator.language.split("-")[0];
language.value = Object.hasOwn(copy, initial) ? initial : "en";
let current = { location: "installed", signature: "unknown", status: "checking" };

const appearance = window.matchMedia("(prefers-color-scheme: dark)");
function applyAppearance({ matches }) {
  document.body.dataset.bl2Theme = matches ? "dark" : "light";
}
applyAppearance(appearance);
appearance.addEventListener("change", applyAppearance);

function render() {
  const strings = copy[language.value];
  const { location, signature, status, error, build } = current;
  const installed = location === "installed";
  const state = !installed ? location : signature === "missing" ? "missing" : status;
  const testing = signature === "adhoc";
  const ready = state === "enabled";
  const actions = installed && state !== "missing" && state !== "checking";
  const step = !installed || state === "missing" ? 1 : ready ? 3 : 2;
  document.documentElement.lang = language.value === "zh" ? "zh-Hans" : language.value;
  document.body.dataset.state = state;
  document.body.dataset.step = String(step);
  byId("stage").textContent = strings.stages[step - 1];
  byId("progress").textContent = strings.progress(step);
  const signatureLabel = signature === "unknown" ? strings.unchecked : strings[signature];
  byId("build").textContent = ["Safari", build, signature === "missing" ? "" : signatureLabel].filter(Boolean).join(" · ");
  byId("title").textContent = strings[state];
  byId("error").hidden = !error;
  byId("error").textContent = error || "";
  let summary = strings.installed;
  let steps = [strings.enable];
  if (!installed) {
    summary = strings.move;
    steps = [strings.install, strings.launch];
  } else if (state === "missing" || state === "checking") {
    summary = state === "missing" ? strings.replace : "";
    steps = [];
  } else if (ready) {
    summary = strings.access;
    steps = [strings.sites, strings.site];
  } else if (testing) {
    summary = state === "openFailed" ? strings.manual : strings.test;
    steps = [strings.developer, strings.unsigned, strings.enable];
  } else if (state !== "disabled") {
    summary = strings.manual;
  }
  byId("summary").textContent = summary;
  byId("steps").hidden = steps.length === 0;
  byId("steps").replaceChildren(...steps.map(([label, text]) => {
    const item = document.createElement("li");
    const block = document.createElement("div");
    const title = document.createElement("b");
    title.textContent = label;
    const detail = document.createElement("p");
    detail.textContent = text;
    block.append(title, detail);
    item.append(block);
    return item;
  }));
  byId("help").textContent = strings.help;
  byId("troubleshoot").textContent = strings.fix;
  document.querySelector("details").hidden = !actions || ready;
  document.querySelector("footer").hidden = !actions || !bridge();
  byId("openLabel").textContent = strings.open;
  byId("refreshLabel").textContent = strings.refresh;
}
window.installState = (info) => { current = info; render(); };
language.addEventListener("change", render);
byId("open").addEventListener("click", () => bridge()?.postMessage("open-preferences"));
byId("refresh").addEventListener("click", () => bridge()?.postMessage("refresh"));
render();
