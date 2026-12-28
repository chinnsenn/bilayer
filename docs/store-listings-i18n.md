# Localized Store Listings (Issue #8)

Copy-paste-ready drafts for Chrome Web Store, Microsoft Edge Add-ons, and Firefox Add-ons (AMO).
Keep brand and technical identifiers unchanged (`Bilayer`, `Netflix`, `YouTube`, `Bilibili`, `TED`, `TMDB`, `Wikidata`, `AniList`, `TVmaze`, `OpenAI`, `Ollama`, `API`, `JSON`).

> **Note:** On Chrome Web Store and Microsoft Edge Add-ons, localized store listings become selectable only after uploading a package that contains the matching `_locales/<locale>/messages.json`.

---

## 日本語 (`ja`)

### タイトル / Name
`Bilayer`

### 短い説明 / Short description (≤132 chars)
`Netflix・YouTube・Bilibili に第2字幕を表示。TED は任意で有効にできます。サイトの字幕を優先し、足りない翻訳は自分の AI で補えます。`

### 詳細説明 / Full description
```text
Bilayer は、いつもの動画プレーヤー上で2行目の字幕を直接表示するブラウザ拡張機能です。別プレーヤーや新規アカウント、バンドルされた定額プランは不要です。

主な機能
- 既存の字幕を優先：動画に自分の言語の字幕があれば、そのまま表示して API コストを抑えます。
- 任意の AI 翻訳：ご自身の OpenAI 互換サービス（クラウドまたはローカルの Ollama サーバー）を接続すれば、希望する言語の字幕がないときに、既存の字幕を翻訳できます。
- プレーヤー内に統合：Netflix・YouTube・Bilibili の字幕メニューやコントロールバーから、字幕の切り替え・上下入れ替え・タイミング微調整ができます。
- 作品ごとの用語集（オフ初期値）：Wikidata・TVmaze・AniList・TMDB（任意）から人名や固有名詞を取得し、訳名のゆれを防ぎます。
- 日本語ルビ（ふりがな）：日本語字幕の漢字の上に読み仮名を表示できます。
- リアルタイム翻訳ステータス：2分先読みバッファや進行中のリクエスト、キャッシュヒットを確認できます。
- プライバシー重視：翻訳用 API キーはお使いの端末内にのみ保存され、開発者のサーバーを経由しません。

対応サイト（デスクトップ版）
- Netflix
- YouTube（/watch）
- Bilibili（通常動画）
- TED（個別にアクセスを許可した講演ページ）

読み取れるテキスト字幕が必要です。音声の文字起こしは行いません。YouTube の埋め込み動画は通常モードでもプライバシー強化モードでもサイト字幕のみを使い、AI 翻訳は行いません。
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
`在 Netflix、YouTube 與 Bilibili 顯示雙語字幕，另可授權啟用 TED。優先使用平台字幕，缺少譯文時可用自己的 AI 翻譯。`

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
- TED（須另外授權的演講頁面）

影片須有可讀取的文字字幕，不支援語音轉錄。YouTube 的一般及隱私權強化模式嵌入播放器只使用平台字幕，不會呼叫 AI。
```

### 截圖說明 / Screenshot captions
1. `直接在串流播放器中顯示雙語字幕與選用 AI 翻譯`
2. `透過播放器快捷選單與原生選單即時切換第一、第二字幕`
3. `在側欄抽屜內即時調整字幕字體、大小、描邊與背景外觀`
4. `使用作品專用術語表管理人名與專有名詞，保持譯名一致`

---

## 한국어 (`ko`)

### 이름 / Name
`Bilayer`

### 간단한 설명 / Short description (≤132 chars)
`Netflix, YouTube, Bilibili에서 이중 자막을 사용하세요. TED도 선택할 수 있습니다. 기존 자막을 우선 사용하고 필요할 때 AI로 번역합니다.`

### 자세한 설명 / Full description
```text
Bilayer는 기존 스트리밍 플레이어 안에 두 번째 자막 줄을 바로 표시하는 브라우저 확장 프로그램입니다. 별도 플레이어나 새 계정, 번들 구독이 필요하지 않습니다.

주요 기능
- 기존 자막 우선: 동영상에 내 언어 자막이 있으면 그대로 표시해 API 비용을 줄입니다.
- 선택적 AI 번역: OpenAI 호환 서비스(클라우드 또는 로컬 Ollama 서버)를 직접 연결해 원하는 언어의 자막이 없을 때 기존 자막을 번역합니다.
- 플레이어 통합: Netflix, YouTube, Bilibili의 컨트롤 바와 자막 메뉴에서 트랙 전환, 위치 바꾸기, 싱크 미세 조정이 가능합니다.
- 작품별 용어집(기본 꺼짐): Wikidata, TVmaze, AniList, TMDB(선택)에서 인물 및 고유명사를 가져와 번역명을 일관되게 유지합니다.
- 일본어 루비(후리가나): 일본어 자막의 한자 위에 읽기를 표시할 수 있습니다.
- 로컬 개인정보 보호: API 키는 기기 내부에만 저장되며 개발자 서버를 거치지 않습니다.

TED 강연은 별도로 사이트 접근을 허용한 뒤 켤 수 있습니다. 읽을 수 있는 텍스트 자막이 필요하며 음성은 받아쓰지 않습니다. 일반 모드와 개인정보 보호 강화 모드의 YouTube 삽입 플레이어에서는 AI 없이 플랫폼 자막만 사용합니다.
```

---

## Español (`es`)

### Nombre / Name
`Bilayer`

### Descripción corta / Short description (≤132 chars)
`Subtítulos dobles en Netflix, YouTube y Bilibili. Activa TED si quieres. Usa las pistas del sitio o tu propia IA.`

### Descripción completa / Full description
```text
Bilayer añade una segunda línea de subtítulos directamente en tu reproductor habitual. Sin reproductores aparte, sin cuenta nueva ni suscripción incluida.

Funciones principales
- Subtítulos nativos primero: si el vídeo ya incluye subtítulos en tu idioma, se usan directamente sin coste de API.
- Traducción IA opcional: conecta tu propio servicio compatible con OpenAI (en la nube o un servidor Ollama local) cuando falten subtítulos en tu idioma.
- Integrado en el reproductor: cambia pistas, intercambia líneas y ajusta el desfase desde el menú de subtítulos de Netflix, YouTube y Bilibili.
- Glosario por obra (desactivado por defecto): obtiene nombres y términos de Wikidata, TVmaze, AniList y TMDB (opcional) para mantener traducciones coherentes.
- Lecturas en japonés (furigana): muestra la pronunciación sobre los kanji.
- Privacidad local: tu clave API se guarda solo en tu dispositivo y nunca pasa por servidores del desarrollador.

Puedes activar las charlas de TED con un permiso específico. Se necesitan subtítulos de texto legibles. Bilayer no transcribe audio. Los vídeos de YouTube insertados en modo normal o de privacidad mejorada solo usan subtítulos de la plataforma, sin IA.
```

---

## Português (Brasil) (`pt_BR`)

### Nome / Name
`Bilayer`

### Descrição curta / Short description (≤132 chars)
`Legendas duplas na Netflix, no YouTube e no Bilibili. Ative o TED se quiser. Use as legendas do site ou sua IA.`

### Descrição completa / Full description
```text
O Bilayer adiciona uma segunda linha de legendas diretamente no player que você já usa. Sem player separado, sem nova conta e sem assinatura embutida.

Principais recursos
- Legendas nativas primeiro: quando o vídeo já tem legendas no seu idioma, elas são usadas sem custo de API.
- Tradução por IA opcional: conecte seu próprio serviço compatível com OpenAI (na nuvem ou servidor Ollama local) para traduzir as legendas disponíveis quando o seu idioma estiver ausente.
- Integrado ao player: alterne faixas, inverta linhas e ajuste o tempo pelo menu de legendas do Netflix, YouTube e Bilibili.
- Glossário por obra (desativado por padrão): busca nomes e termos no Wikidata, TVmaze, AniList e TMDB (opcional) para manter consistência.
- Leituras em japonês (furigana): exibe a pronúncia acima dos kanji.
- Privacidade local: sua chave de API fica somente no seu dispositivo e nunca passa por servidores do desenvolvedor.

Você pode ativar as palestras do TED com uma permissão separada. É preciso ter legendas de texto legíveis. O Bilayer não transcreve áudio. Os vídeos incorporados do YouTube, no modo padrão ou de privacidade avançada, usam apenas legendas da plataforma, sem IA.
```

---

## Français (`fr`)

### Nom / Name
`Bilayer`

### Description courte / Short description (≤132 chars)
`Double sous-titrage sur Netflix, YouTube et Bilibili. TED en option. Utilisez les sous-titres du site ou votre IA.`

### Description complète / Full description
```text
Bilayer ajoute une seconde ligne de sous-titres directement dans votre lecteur habituel. Sans lecteur séparé, sans nouveau compte ni abonnement intégré.

Fonctionnalités principales
- Sous-titres natifs d'abord : si la vidéo propose déjà votre langue, ils sont affichés sans frais d'API.
- Traduction IA facultative : connectez votre propre service compatible OpenAI (cloud ou serveur Ollama local) quand votre langue manque.
- Intégré au lecteur : changez de piste, inversez les lignes et ajustez le décalage depuis le menu de Netflix, YouTube et Bilibili.
- Glossaire par œuvre (désactivé par défaut) : récupère noms propres et personnages via Wikidata, TVmaze, AniList et TMDB (optionnel).
- Lectures japonaises (furigana) : affiche la prononciation au-dessus des kanji.
- Confidentialité locale : votre clé API reste uniquement sur votre appareil et ne transite jamais par nos serveurs.

Vous pouvez activer TED en autorisant séparément l’accès au site. Des sous-titres au format texte sont nécessaires. Bilayer ne transcrit pas le son. Les lecteurs YouTube intégrés, en mode standard ou de confidentialité avancée, utilisent uniquement les sous-titres de la plateforme, sans IA.
```

---

## Deutsch (`de`)

### Name
`Bilayer`

### Kurzbeschreibung / Short description (≤132 chars)
`Zwei Untertitelzeilen auf Netflix, YouTube und Bilibili. TED optional. Nutze vorhandene Untertitel oder deine eigene KI.`

### Vollständige Beschreibung / Full description
```text
Bilayer fügt eine zweite Untertitelzeile direkt in deinen gewohnten Videoplayer ein. Ohne separaten Player, ohne neues Konto und ohne gebündeltes Abo.

Wichtigste Funktionen
- Native Untertitel zuerst: Wenn deine Sprache vorhanden ist, wird sie direkt genutzt – ohne API-Kosten.
- Optionale KI-Übersetzung: Verbinde deinen eigenen OpenAI-kompatiblen Dienst (Cloud oder lokaler Ollama-Server) für fehlende Sprachen.
- Direkt im Player integriert: Spuren wechseln, Zeilen tauschen und Timing-Versatz direkt im Menü von Netflix, YouTube und Bilibili anpassen.
- Werkbezogenes Glossar (standardmäßig aus): Lädt Namen und Begriffe aus Wikidata, TVmaze, AniList und TMDB (optional) für einheitliche Übersetzungen.
- Japanische Lesehilfe (Furigana): Zeigt Aussprachen über Kanji an.
- Lokaler Datenschutz: Dein API-Schlüssel bleibt ausschließlich auf deinem Gerät und läuft nie über Entwickler-Server.

Für TED-Vorträge kannst du den Zugriff separat erlauben. Bilayer benötigt lesbare Textuntertitel und transkribiert keinen Ton. Eingebettete YouTube-Player verwenden im normalen und im erweiterten Datenschutzmodus nur Plattformuntertitel, ohne KI.
```
