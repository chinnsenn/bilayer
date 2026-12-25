# Localized Store Listings (Issue #8)

Copy-paste-ready drafts for Chrome Web Store, Microsoft Edge Add-ons, and Firefox Add-ons (AMO).
Keep brand and technical identifiers unchanged (`Bilayer`, `Netflix`, `YouTube`, `Bilibili`, `TMDB`, `Wikidata`, `AniList`, `TVmaze`, `OpenAI`, `Ollama`, `API`, `JSON`).

> **Note:** On Chrome Web Store and Microsoft Edge Add-ons, localized store listings become selectable only after uploading a package that contains the matching `_locales/<locale>/messages.json`.

---

## 日本語 (`ja`)

### タイトル / Name
`Bilayer`

### 短い説明 / Short description (≤132 chars)
`Netflix・YouTube・Bilibili の動画上に2行目の字幕を表示。既存の公式字幕を優先し、必要に応じてご自身の AI サービスで翻訳できます。`

### 詳細説明 / Full description
```text
Bilayer は、いつもの動画プレーヤー上で2行目の字幕を直接表示するブラウザ拡張機能です。別プレーヤーや新規アカウント、バンドルされた定額プランは不要です。

主な機能
- 既存の字幕を優先：動画に自分の言語の字幕があれば、そのまま表示して API コストを抑えます。
- 任意の AI 翻訳：ご自身の OpenAI 互換サービス（クラウドまたはローカルの Ollama サーバー）を接続すれば、字幕がない動画でも自動翻訳できます。
- プレーヤー内に統合：Netflix・YouTube・Bilibili の字幕メニューやコントロールバーから、字幕の切り替え・上下入れ替え・タイミング微調整ができます。
- 作品ごとの用語集（オフ初期値）：Wikidata・TVmaze・AniList・TMDB（任意）から人名や固有名詞を取得し、訳名のゆれを防ぎます。
- 日本語ルビ（ふりがな）：日本語字幕の漢字の上に読み仮名を表示できます。
- リアルタイム翻訳ステータス：2分先読みバッファや進行中のリクエスト、キャッシュヒットを確認できます。
- プライバシー重視：翻訳用 API キーはお使いの端末内にのみ保存され、開発者のサーバーを経由しません。

対応サイト（デスクトップ版）
- Netflix
- YouTube（/watch）
- Bilibili（通常動画）
```

### スクリーンショット説明 / Screenshot captions
1. `動画プレーヤー内にネイティブ＆AIの2行字幕を直接表示`
2. `字幕メニューやクイックパネルから第1・第2字幕を即座に切り替え`
3. `再生画面のドロワーでフォント・サイズ・背景の見た目をリアルタイム調整`
4. `作品ごとの用語集で固有名詞や登場人物の訳名を統一`

---

## 繁體中文 (`zh_TW`)

### 標題 / Name
`Bilayer`

### 簡短說明 / Short description (≤132 chars)
`在 Netflix、YouTube 與 Bilibili 影片上直接顯示第二行字幕。優先採用平台原生字幕，需要時可連接自己的 AI 服務翻譯。`

### 詳細說明 / Full description
```text
Bilayer 是一款在既有串流播放器內直接顯示雙語字幕的瀏覽器擴充功能。無須切換播放器、註冊新帳號或綁定額外訂閱。

主要功能
- 優先採用原生字幕：只要影片提供你的語言字幕，就會直接使用，節省 API 費用。
- 選用 AI 翻譯：連接你自己的 OpenAI 相容服務（雲端或本機 Ollama 伺服器），在缺少目標語言字幕時自動補上翻譯。
- 融入播放器操作：直接整合至 Netflix、YouTube 與 Bilibili 的控制列與字幕選單，支援切換軌道、上下互換與時間軸微調。
- 作品專用術語表（預設關閉）：授權後可從 Wikidata、TVmaze、AniList 與 TMDB（選用）取得角色與專有名詞，統一譯名。
- 日文注音：可在日文字幕的漢字上方顯示假名讀音。
- 即時翻譯狀態：檢視提前兩分鐘的緩衝進度、進行中的請求與快取命中狀態。
- 本機隱私優先：AI 服務金鑰僅儲存在你的裝置上，請求直接送往你設定的端點，不經由開發者伺服器。

支援網站（桌面版）
- Netflix
- YouTube（/watch）
- Bilibili（一般投稿影片）
```

### 截圖說明 / Screenshot captions
1. `直接在串流播放器中顯示雙語字幕與選用 AI 翻譯`
2. `透過播放器快捷選單與原生選單即時切換第一、第二字幕`
3. `在側欄抽屜內即時調整字幕字體、大小、描邊與背景外觀`
4. `使用作品專用術語表管理人名與專有名詞，保持譯名一致`
