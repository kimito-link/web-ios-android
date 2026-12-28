# AI汎用ルール Developer Pack

開発者向けに再整理した、**人間にも AI にも読みやすい運用パッケージ**です。  
既存の各ルールの思想を維持しつつ、導入順・責務・チェック観点を明確化しています。

## 目的

- 実装品質のブレを減らす
- 重複実装と手戻りを減らす
- レビューとデプロイの再現性を上げる
- URL/SEO の基本方針をチームで固定する

## 推奨フォルダ配置（導入先プロジェクト）

```text
project-root/
  DESIGN_PRINCIPLES.md
  docs/
    AI_INSTRUCTIONS.md
    COMPONENT_REGISTRY.md
    COMMON_MISTAKES.md
```

## 運用ルール（要点）

1. 実装前に `AI_INSTRUCTIONS.md` と `DESIGN_PRINCIPLES.md` を読む  
2. 新規コンポーネント追加時は `COMPONENT_REGISTRY.md` を更新  
3. 発生したミスは `COMMON_MISTAKES.md` に即時追記  
4. PR 前に `03_REVIEW_CHECKLIST.md` を全項目確認
5. ★**自動化を途中で人に渡すとき**（画像認証・ログイン・決済・本人確認）は
   `05_HANDING_SCREEN_TO_HUMAN.md` のチェックリストを通す。
   「開きました」と言う前に、ウィンドウが**実際に見えているか座標で確認する**
6. ★**どちらの案にするか迷ったら**、`07_GROWTH_METRICS.md` の物差し（北極星＝LTV÷CPA、
   壊してはいけないガードレール、判断の順番）で自分で決める。物差しそのものを人への質問にしない
7. ★**人に押す・貼る・読む・Enter を頼む前に**、`08_NO_HUMAN_HANDS.md` の5段（保管済みか→公式API/MCP→一度だけの許可→
   AIが自分で見て読む→自分で直る形）を試す。残るもの（本番の鍵の発行・課金・OKの一言）だけを「年1回以下・1タップ・画面だけで次が分かる」で渡す
8. ★**ストアに出すときは**、`10_STORE_FIELDS.md` に従い、任意の欄（ヘッダと検索結果・iPhone Duo のスクショ・プレビュー動画・CWS のタイル等）も
   言われなくても素材を作って入れる。空きは `check-store-fields.mjs`、ストア側で欄が増えたら `watch-store-fields.mjs` が知らせる。
   スクショは明るい背景・短い見出し（1行13字・2行まで）が既定（同 §4、点検は `check-screenshot-style.mjs`＝lint CHECK 38）
9. ★**AI ツールの内蔵ブラウザ・知らないリポ**は `09_AI_TOOL_BROWSER_SAFETY.md`。内蔵ブラウザでローカルの HTML（`file://`）を開かない／
   知らないリポを README の通りに丸投げしない（先に読むだけ）／鍵は使い回さず、漏れたら1本だけすぐ止められる形にする
10. ★**AI が何かを直すときは** `11_NO_REGRESSION.md`。直すのは頼まれた所だけ／消すならコミット・PR に `消してよい: 名前（理由）`／
   消えたら困る機能は `features.json` に書いて毎回ぜんぶ確かめる。書いていない削除は hook（commit・push 前）と CI が止める
11. ★**LINE Bot の挙動を確かめるときは** `12_LINE_SIMULATION.md`。人に「スマホで押して確かめて」と頼む前に、偽の利用者で本番の webhook に
   署名して送り、返事を記録から読む（部品は `templates/line-bot/e2e/`）
12. ★**新サービス・集客を設計するときは** `13_INFLUENCER_FIRST.md`。消す面倒くささを1行で書き、広告より先に「誰の信頼を借りるか」を考える。
   発信者に「宣伝して」と頼まず、まず使ってもらい、気に入った人とだけ専用ページ・専用コードで数えながら長く組む（候補はフォロワー数でなく信頼密度で選ぶ）
13. ★**アプリ・拡張・サービスの名前を決めたら** `14_TRADEMARK_CHECK.md`。ストアに出す前に J-PlatPat で第9類・第42類（必要なら35類）の
   同じ・似た名前を調べて `store-assets/trademark-check.json` に残す。かぶったら名前を変える。出願は提案まで（費用がかかる）。点検は `check-trademark.mjs`
14. ★**アプリがある Web サービスには** `15_APP_LINK_FROM_WEB.md`。自分のアプリの App Store・Google Play の公式バッジ（端末で出し分け）と
   Safari 用バナーを金型 `templates/web/` で置く。新しいアプリは `templates/scripts/lib/app-links.json` に足す。点検は `check-app-link.mjs`（lint CHECK 37・週1の本番見張り）
15. ★**Vercel にビルドさせるリポは** `16_VERCEL_BUILD_COST.md`。ビルド代は回数で決まるので、共通の `templates/vercel/vercel-ignore-build.mjs` を
   `vercel.json` の `ignoreCommand` で呼び、サイトに関係ない変更・docs・dependabot・古いブランチではビルドしない。点検は `check-vercel-build-skip.mjs`
16. ★**本番の不具合は人が見る前に機械が見つける** `17_AUTO_DEBUG.md`。毎晩 `app-links.json` の全 web を自動で歩き、見つけたら再現手順つきで
   「エラー報告(自動)」Issue にし、直ったかも同じ手順で確かめる。部品は `templates/auto-debug/`
17. ★**Google Play に出すアプリは** `18_PLAY_TRADER_STATUS.md`。2027/2/1 までに「事業者／非事業者」を申告する（しないと削除もありうる）。
   組織アカウント・広告や課金ありは事業者。アプリごとに利用規約の URL を出す。点検は `check-play-trader.mjs`（lint CHECK 39・`--registry` で全アプリ）
18. ★**EU に出すアプリ・サービスは** `19_EU_PRODUCT_LIABILITY.md`。2026-12-09 より後に出すソフトは無過失責任（データ消失も損害・規約の免責は効かない・安全の更新を出さないと免責されない）。
   依存の自動更新・データを無料で取り戻せる道・規約の「法令で外せない責任は残す」をそろえる。点検は `check-eu-pld.mjs`（lint CHECK 40・`--registry --online` で全サービスの規約）
19. ★**開いたままの PR は** `20_PR_SWEEP.md`。AI が1本ずつ目で見ず、`templates/scripts/pr-sweep.mjs` で「入れる／確かめてから入れる／直す／古くなった／りんくの一言待ち」に分けてから進める。
   「状態: 確認待ち」は「確認が要る理由:」があるときだけ。依存の更新 PR は `templates/dependabot/` でリポごとに1本へ。週1の `pr-sweep-watch.yml`（`templates/pr-sweep/`・`.github/workflows/` へ移す）が30日超の本数を記録し、増えたら赤
20. ★**画面・LP・SEO ページ・ストア文言・SNS 文は** `21_NO_AI_SLOP.md`。紫のグラデ・角丸＋片側線・絵文字の乱発・ポエム調・「〜を、〜。」・同じ文の繰り返し・古い CSS/HTML/JS を足さない。
   PR の足した行は `check-ai-slop.mjs`（no-regression）が赤にし、まだファイルでない文は `--stdin` で出す前に通す
21. ★**iOS・Android・Chrome 拡張のアプリは** `22_APP_UPDATE_PROMPT.md`。新しい版がストアで入手できるようになったら、古い版の人にアプリ内で「何が良くなったか」の一言つきで更新を案内する（審査中は出さない・「あとで」で閉じられる・必須は動かない／安全でないときだけ・失敗しても使える）。
   金型は `templates/app-update/`、点検は `check-app-update.mjs`（lint CHECK 41）。まだ無いアプリは次に出す版に入れる
22. ★**ログインして使うアプリは** `23_NOTICE_ENTRY.md`。お知らせの一覧があるなら上のバーの右にベル（未読だけ赤い印・1回で一覧・読み上げ「お知らせ、未読N件」）。対応が要るものがあれば「やること」を件数つきで並べる。呼び名は「お知らせ」。
   通知のスイッチをオンにしたら本体の許可をその場で聞き、断られていたら設定へ。金型は `templates/notice-bell/`、点検は `check-notice-entry.mjs`（lint CHECK 42）。機能が無いアプリには作らない
23. ★**コードを直したら、本番に出す前に** `24_CROSS_AI_REVIEW.md`。直した AI とは別の AI（Antigravity の neon を中心に Codex・Grok）に読むだけでレビューさせる。
   呼び出しは `docs/ai-workflows/tools/cross_review.py` の1本（依頼文を人に貼らせない・鍵や .env は渡さない・従量課金は聞いてから）。指摘はコードで確かめて直し、直さないものは理由を `.cross-review/*.json` に残す。点検は `check-cross-review.mjs`（no-regression・lint CHECK 43）
24. ★**人を出すアプリは** `25_PERSON_DISPLAY.md`。人の札はアイコン・名前・@ID・フォロワー数をセットで出し、押すと kimito.link のプロフィールページ（X へはそこから）。見本の人はゆっくり3人に【デモ】。
   X の URL は各リポの決まった部品1か所（`person-link: canonical`）だけで組む。金型は `templates/person-chip/`、点検は `check-person-display.mjs`（lint CHECK 44）
25. ★**Web とアプリ（Expo・Capacitor・TWA）の両方で出すサービスは** `26_WEB_APP_PARITY.md`。ログイン中かはサーバーの「自分は誰？」1本で決め、`Platform.OS === 'web'`・`document.cookie`・`localStorage`・`window.Clerk` で決めない。分からないときはゲスト扱いにしない。 アプリのログインはサービスのログイン画面ごと本物のブラウザで開き（Google を隠して逃げない）、審査用に X を通らないデモアカウントを用意する（12-25 追加）。
   アプリのログインは OS のログイン画面で行い戻りの印をアプリに入れる。金型は `templates/auth-state/`、点検は `check-auth-parity.mjs`（lint CHECK 45）と `check-review-demo.mjs`（同 CHECK 46・デモアカウント）
26. ★**不具合・検査の赤・「なおってない」を直すときは** `27_ROOT_CAUSE_ONLY.md`。原因を突き止めてから直し、報告に「原因:」「再発防止:」。応急の案を人に選ばせない。一時対応は本番が止まっているときだけで根本の Issue を同時に。
27. ★**新しい機能・画面を作ったとき・ストアに出す前・ユーザーから指摘が来たときは** `28_USER_WALKTHROUGH.md`。初めて使う人になりきり、3つの立場（初めて／中心／2回目）とスマホ・PC の幅で通しで使う。PR 本文に `ユーザー目線:`（`check-real-verification` R6）。使い方が変わる直しだけ、おすすめを付けて聞く。
28. ★**AI が UI を作るときは** [29_DESIGN_SYSTEM.md](29_DESIGN_SYSTEM.md) に従い、主軸にする公式デザインシステムを1つ選ぶ。余白・文字・グリッド・階層を仕様書で揃え、実装後に全ページと部品を見比べる。
29. ★**不具合を直すたびに** `30_SHIFT_LEFT.md`。「本人が気づく前に何があれば見つけられたか」の検査を同じ PR に足し、直しを外すと赤になるのを見てから、`検出:`・`直す前は赤:` を書く。必須チェック no-regression の `check-shift-left.mjs` が直しを外した木で実際に走らせて確かめる。

## 固定のWebルール

- **レスポンシブ前提**: 主要ブレークポイントで崩れない設計にする
- **URL設計**: `/price/` 形式を採用し、`index.html` は公開しない
- **ホスト統一**: `www` の有無を1つに統一（推奨: 非 `www`）
- **プロトコル統一**: `http` は必ず `https` へ 301 転送

## 注意

- 本パックは「運用テンプレート」です。プロジェクト固有の値は `templates/` から展開して埋めてください。
- ルールは短く保ち、例は具体的に書くと AI の再現率が上がります。
