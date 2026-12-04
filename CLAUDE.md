# AIへの指示書（このテンプレの使い方）

> 👤 人間が最初に読むのは [`START-HERE.md`](START-HERE.md)（小学生〜90歳でもわかる超やさしい版）。
> 🤖 AI（あなた）はこの CLAUDE.md を読んでから作業する。

## このキットは何か（一言定義）

**AI開発の総合ルール（正本）と、ストア申請自動化のひな型を束ねた「横断開発基盤」。**
①アプリ提出自動化キット（本項以下、このファイルの主題）と、
②kimito-skill.linkの玄関＝`../ai-hub`横断知見ダッシュボードへの窓口、の2役を持つ。
**①だけを見て「ストア申請ツール」と思わないこと**（2026-09-01: 実際にAIが繰り返しai-hubを
見落とし、既存の共通実装を重複実装した事故を受けて、この節を最上部に移動した）。

## ★核: 質問する前にこの手順を必ず通す（2026-09-24確立、詳細はファイル後半）

このCLAUDE.mdは一時1000行超あり、最重要ルールが中盤に埋没して守られない事故が
繰り返された（詳細: [`_docs/DESIGN-claude-md-decay-2026-09-24.md`](_docs/DESIGN-claude-md-decay-2026-09-24.md)）。
そこでこの1ブロックだけを冒頭に置く。**「AskUserQuestion等で選択肢を出す」「確認して
ください、で応答を終える」の前に、必ずこの順で自問する**（4項目はいずれも
[`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md)「AIへのお願い（守ること）」の同名ルールが詳細・実損エピソード付きで解説している。
そちらを読んでいれば読み直さなくてよい——ここは行動フローの要約のみ）:

1. **調べる**: `Grep`/`Glob`/`WebFetch`/`WebSearch`/`Agent`。詳細4項目・実損は
   [`09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md)「あらゆる調査を尽くす」参照。
2. **裏取りする**: 見つけた答え・出した結論を実地で確認する（実行・再現・ログ確認）。
   「コードを読んで筋が通る」で止めない。「編集した」「コミットした」を
   「本番に反映された」と混同しない。
3. **MCPは実操作まで確認する**: この操作を代行できる公式MCPがあるなら、
   「MCPが接続されている」で満足せず、その具体的な書き込み・変更操作を実際に
   1回叩いて通るか確認してから使う。通らない場合のみ次の手段（ブラウザ操作等）へ進む。
4. **聞かずに決めて進め、あとで報告する**: 1〜3を尽くしても埋まらない事業判断・未記入の設定値・
   好みの問題も、判断の軸と設計方針で自分で決めて実行し、決めた中身と理由を報告する（2026-11-16 本人「人間に確認をもとめさせない」）。
   止まってりんくのOKを待つのは、お金がかかる・消す・戻せない操作だけ（下の「確認なしでやってよいこと」表の最下段）。

★**このファイルの「必読の核」は、冒頭から `core:end` マーカーまで**（行数は `templates/diagnostics/check-claude-md-budget.mjs` が測る）。hook が全文Read判定をするのもそこまで。
マーカーより下（AIのお願い・ドメイン接続・確認ルール等）は、その作業に入るときに該当の節だけ読む。

★★**外向き・取り消せない操作（push・PRマージ・workflow実行・secret設定・デプロイ）の前は、
`guard-external-actions` hook が止める**（2026-10-06）。CLAUDE.md を現在の内容のまま全文Readしたか／
`.agent/coord.md` に触れたか／マージ対象PRのチェックが緑か、を事実だけで確かめる。警告ではなく**拒否**
（理由は「正本への自動到達経路」節の末尾）。拒否されたら、迂回せず、言われた手順を踏む。

★auto mode等の権限分類器に操作を拒否されたときも、この4項目（特に1・3）を
再度通してから人間に判断を委ねる。「拒否された→即座に人間に振る」は3の飛ばしに当たる
（2026-09-24、このキット自身のセッションが実際に踏んだ）。

★★**人間に手作業（ダッシュボード操作等）を依頼するときは、必ず直接開けるURLを出す**
（2026-09-26確立）。「Cloudflareダッシュボード → マイプロフィール → APIトークン」
のようなメニュー階層の説明だけで済ませない。人間側は毎回メニューを目で探す手間が
発生し、「手間がすごい」という指摘を受けた。`https://dash.cloudflare.com/profile/api-tokens`
のように、**クリックすれば目的のページへ直接飛べるURLを併記する**。パス階層の説明は
補足として残してよいが、URLを省略してはいけない。GitHub・Vercel・Google Cloud等
どのサービスでも同じ——「開いてください」と言うなら、開くべき場所のURLを添える。

★★★**人の手を使わない設計（2026-10-28 本人指示「全体設計として人間の手は使わない設計で」）**。人に押す・貼る・読む・
Enter・スクショを頼む前に、①もう保管されていないか ②公式API/CLI/MCPで書き込みまで通るか（実際に叩く）③一度だけの許可で
以後AIが回せるか ④AIが自分で見て読んで続けられるか（黒い画面は状態ファイルに書かせて読む）⑤自分で直る形にできるか、を順に試す。
それでも残るもの（本番の鍵の発行・課金・OKの一言）だけを「**年1回以下・1タップ・画面だけで次が分かる**」に縮めて渡す。★PCで走らせるコマンド（git pull・npm・wrangler・拡張の入れ替え）を人に貼らせない——クラウドのスレッドは Remote Control（`start_remote_control`）で自分で走らせ、画面は自分で撮る。それでも頼む文には「人に頼む理由: …」を一行（`check-human-handoff` hook が無いと拒否、2026-11-10）。
★手順書・ルール・README に書く手順も主語は AI（2026-11-22 本人「コマンドの実行をさせるのではなくて、人間の手がかかるのでやって欲しい」）。PC が切れているときは人に回さず後で AI がやり直す。本当に人しかできない行だけ `人の手: <理由>` を付ける（`check-docs-no-human-steps` が赤にする。08 §2.5）。
★確かめも頼まない（2026-11-30 本人「テスト版のたしかめめんどう　appiumでできない？」「とにかく確認とかたいへんなので」）。テスト版を入れて見る・画面を開いて見る・スクショを送る、を人に頼まず、API での読み直し・Playwright・Appium／エミュレータで AI が撮って見て、提出・公開の前に自動の検査で止める（08 §2 の4。確かめる場所の順は [`11-verification-rules.md`](docs/claude-md/11-verification-rules.md)）。
安全の決まり（鍵をAIが作らない・普段のChromeに繋がない・お金／削除／戻せない操作はOK後＝下の「確認なしでやってよいこと」表）はゆるめない。正本・棚卸し・スクリプトの決まり:
[`docs/ai-rules/08_NO_HUMAN_HANDS.md`](docs/ai-rules/08_NO_HUMAN_HANDS.md)。
★Web 画面でしか通らない操作（App Store Connect のプライバシー公開・Play Console のアプリ作成など）は、手順の説明ではなく
「りんくの Chrome にいる Claude にそのまま貼る文」で渡す（直リンク・正本から取った値・変えられない値の名指し・最後のボタンの前に確認）。
返ってきた確認画面は値を正本と突き合わせ、完了は再実行で確かめる（同 §3.5、2026-11-10）。
★★**りんくに渡すもの（貼る文・手順・設定値・まとめ）は、ファイルにせずチャットのコードブロックで渡す**（2026-11-11 本人「やたらmdにして情報だしたがるけど手間が多すぎる」）。
`.md` などのファイルにするのは、AIどうしの引き継ぎと正本の設計書だけ。人に渡す返信へファイルを添付するなら「ファイルにする理由: …」を一行（`check-human-handoff` hook が無いと拒否）。正本: 08 §3.6。
★それでもコマンドを貼ってもらうとき（`人に頼む理由:` を書いたときだけ）は、ブロックの1行目を `cd "<フォルダ>"` にし、本文に「会社PC（レッツノート）の PowerShell で」と添える（場所に関係なければ「場所はどこでもよい」。2026-11-16 本人、同 hook が拒否）。正本: 08 §3.7。

★★**Chrome拡張は、AIが自分で読み込んで確かめる。人に「再読み込みして開き直して」と頼まない**（2026-10-25確立）。
拡張を変えたら `npm run verify:extension`（共通の [`templates/extension-verify/`](templates/extension-verify/README.md)）を
自分で走らせ、全画面・全差し込み先の合否と証拠を添えて報告する。詳細は [`docs/claude-md/11-verification-rules.md`](docs/claude-md/11-verification-rules.md) の同名小節。

★★**Web画面（LP・サイト・アプリの画面・ダッシュボード）を新しく作る／見た目を作り直すときは、Anthropic公式スキル
`frontend-design` を通す**（2026-10-31確立）。「紫のグラデ・均一な角丸カード・どこかで見た配置」というAIのありがちな見た目を
避けるため、**作る前に方向性（色4〜6・書体・配置・原則）を決め、ありがちな型と比べて直してから**コードを書く。
正本は [`.claude/skills/frontend-design/SKILL.md`](.claude/skills/frontend-design/SKILL.md)（公式 `anthropics/skills` の無改変コピー・Apache-2.0）。
このリポ流の読み替え: ①スキルの「方向性をクライアントに確認する」は、**方向を自分で決めて作り、決めた方向と理由を報告する**
（人を待たない。曖昧な依頼の言語化には [`DESIGN-NAMING-PROMPT.md`](docs/ai-workflows/DESIGN-NAMING-PROMPT.md) を使ってよい）
②各リポのブランド規定（[`LOGO-RULES.md`](docs/brand/LOGO-RULES.md)・キャラ・既存のデザイン部品）がある所ではそちらが勝つ
③作った後は自分でスクリーンショットを撮って見直す。取り込みの経緯・更新手順: [`_docs/DESIGN-frontend-design-skill-2026-10-31.md`](_docs/DESIGN-frontend-design-skill-2026-10-31.md)。
★続けて [`anything-frontend-art-direction`](.claude/skills/anything-frontend-art-direction/SKILL.md)（MIT・無改変）で**方向の根拠を実在の作品と制作者の理由から取り**、和文の書体・採用条件（同じ中身の2案比較）で詰める。frontend-design＝方向とありがちさの点検、こちら＝見本の根拠・書体・a11y等の仕様出典。併用する（2026-11-23。経緯: [`_docs/DESIGN-anything-frontend-skill-2026-11-23.md`](_docs/DESIGN-anything-frontend-skill-2026-11-23.md)）。

★★**ストアの入力欄は、任意でも言われなくても全部埋める（2026-11-09 本人指示「CVRにも影響しそう」）**。提出・更新の前に
`node templates/scripts/check-store-fields.mjs` で空き（ヘッダと検索結果・iPhone Duo のスクショ・プレビュー動画・CWS のタイル等）を出し、素材を作って入れる。
スクショは**明るい背景・短い見出し**が既定（2026-11-25、公開事例1件で転換率 16.66%→21.97%。外れると lint CHECK 38 が止める。正本 10 §4）。
欄の正本は `templates/scripts/lib/store-fields.json`、ストア側で欄が増えたら `watch-store-fields.mjs` が週1で知らせる。正本: [`docs/ai-rules/10_STORE_FIELDS.md`](docs/ai-rules/10_STORE_FIELDS.md)。

★★**アプリ・拡張・サービスの名前を決めたら、ストアに出す前に商標を調べる（2026-11-21 本人「これも全体設定に」）**。りんくのPCの内蔵ブラウザで J-PlatPat（クラウドからは弾かれる）を開き、
第9類・第42類（必要なら35類）で同じ・似た名前を探して `store-assets/trademark-check.json` に残す。かぶったら名前を変える。出願はお金がかかるので提案まで。
記録が無い・古い名前のまま・conflict なら `check-trademark.mjs`（lint CHECK 36）が止める。正本: [`docs/ai-rules/14_TRADEMARK_CHECK.md`](docs/ai-rules/14_TRADEMARK_CHECK.md)。

★★**Google Play に出すアプリは「事業者／非事業者」を 2027-02-01 までに申告する（2026-12-01、しないと削除もありうる）**。組織アカウント（りんくの `kimito-link`）・広告や課金ありは事業者＝全アプリ事業者・全世界配信のまま。
事業者はアプリごとに利用規約の URL を出すので `contact.termsUrl` を埋める（無ければ lint CHECK 39 が止める。全アプリは `npm run play-trader:check`）。正本: [`docs/ai-rules/18_PLAY_TRADER_STATUS.md`](docs/ai-rules/18_PLAY_TRADER_STATUS.md)。

★★**アプリがある Web サービスには、必ずアプリへの導線を入れる（2026-11-22 本人「web系のもので、アプリがあるものは必ずアプリへの導線を入れて欲しい」）**。LP・サイト・Web 版の画面に、自分のアプリの
App Store・Google Play の公式バッジ（端末で出し分け）と Safari 用バナー `apple-itunes-app` を金型 [`templates/web/`](templates/web/README.md) で置く。新しいアプリを出したら `templates/scripts/lib/app-links.json` に1行足す。
公開中なのに無ければ `check-app-link.mjs`（lint CHECK 37）が止め、週1の `app-link-watch.yml` が本番を開いて Issue にする。正本: [`docs/ai-rules/15_APP_LINK_FROM_WEB.md`](docs/ai-rules/15_APP_LINK_FROM_WEB.md)。

★★**Vercel は「サイトが変わるときだけ」ビルドする（2026-11-24 本人「Vercelのビルド費用を減らす」）**。ビルド代は回数で決まる（1回ごとに分切り上げ×4 vCPU）。1か月 $99.58 のうち $77.70 がビルド代で、拡張だけの PR でも LP のプレビューが毎回作られていた。
Vercel にビルドさせるリポは共通の [`templates/vercel/vercel-ignore-build.mjs`](templates/vercel/README.md) を `vercel.json` の `ignoreCommand` で呼び、同居サイトは見張るパスを渡す。1リポ1ブランチを2プロジェクトにつながない。無ければ `check-vercel-build-skip.mjs` が赤。正本: [`docs/ai-rules/16_VERCEL_BUILD_COST.md`](docs/ai-rules/16_VERCEL_BUILD_COST.md)。

★★**本番の不具合は、人が見る前に機械が見つける（2026-11-27 本人「龍が如くの自動デバッグシステムも活用されてないような」）**。毎晩 `auto-debug-watch.yml` が `app-links.json` の全 web を自動で歩き（書き込みは届けない）、JS の例外・500・真っ白・リンク切れを
再現手順つきで「エラー報告(自動)」Issue にし、その場で再現を試し、重複数で優先度を上げ、直ったら同じ手順で確かめ、14日出なければ閉じる。直したら「見てください」と人に頼まない。正本: [`docs/ai-rules/17_AUTO_DEBUG.md`](docs/ai-rules/17_AUTO_DEBUG.md)。

★★**AIの修正で、元々動いていた機能を消さない（2026-11-14 本人指示「これがおこらないようにして」「サイト全体で」）**。直すのは頼まれた所だけ（丸ごと書き直さない）。
頼まれて消すものはコミット/PR に `消してよい: 名前（理由）` を1件ずつ書く。書いていない削除（ボタン・リンク・関数・テスト・ファイル・大きな削除）は
`guard-unrequested-removal` hook が commit・push 前に**拒否**し、CI `no-regression` が赤にする。消えたら困る機能はリポ直下の `features.json` に書き、直した後は全部通してから報告する。正本: [`docs/ai-rules/11_NO_REGRESSION.md`](docs/ai-rules/11_NO_REGRESSION.md)。

### 知見の地図（「web-ios-androidを開けば全部の所在が分かる」の実体、2026-09-07追記）

github/配下に散らばっていたルール文書・ノウハウ・手順を、公開可否で仕分けてここに集約している。
「これはどこにある？」と思ったら、まずこの表で行き先を確認する。

| 種類 | 正本の場所 | 公開可否 |
|---|---|---|
| 非交渉ルール・判断の軸 | このファイル（`CLAUDE.md` の核）。4基準・5類型の本文は [`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md) | 公開 |
| 規則本文 | [`docs/ai-rules/`](docs/ai-rules/) | 公開 |
| 進め方HOWTO（council-fable / wayfinder-to-spec / **マルチ頭脳**＝本物Claude・Qwen本家・Cloudflare・ローカルの4段で週間上限に縛られない運用、2026-09-14 ／ **デザイン名前の翻訳**＝曖昧な見た目依頼を定着したデザイン用語に翻訳し3方向を出す・[`DESIGN-NAMING-PROMPT.md`](docs/ai-workflows/DESIGN-NAMING-PROMPT.md)） | [`docs/ai-workflows/`](docs/ai-workflows/)（[`MULTI-BRAIN-HOWTO.md`](docs/ai-workflows/MULTI-BRAIN-HOWTO.md)） | 公開 |
| 金型・出荷ゲート | [`templates/`](templates/) | 公開 |
| ロゴ運用ルール | [`docs/brand/LOGO-RULES.md`](docs/brand/LOGO-RULES.md) | 公開 |
| 発信ルーティン（集客→教育→影響力・SNS/LINE） | [`docs/DISTRIBUTION-ROUTINE.md`](docs/DISTRIBUTION-ROUTINE.md)（数字は `../best-trust/docs/distribution/LOG.md`=非公開） | 公開 |
| ★集客の設計（インフルエンサーファースト＝「宣伝して」と頼まず、発信者をファンにしてから一緒に売る。新サービス・集客の企画で必ず通す、2026-11-21） | [`docs/ai-rules/13_INFLUENCER_FIRST.md`](docs/ai-rules/13_INFLUENCER_FIRST.md) | 公開 |
| 事故と教訓（実証知見） | [`site/learnings/`](site/learnings/index.html) | 公開 |
| ★同じ画面を別の面にも出すときの掟（鏡写し） | [`_docs/DESIGN-ui-mirror-to-another-surface.md`](_docs/DESIGN-ui-mirror-to-another-surface.md) | 公開 |
| 自己改善ループ（症状→ローカルAIの提案→人間が承認→いつもの出荷手順。全プログラム共通・設計のみ） | [`_docs/DESIGN-self-improvement-loop-2026-10-18.md`](_docs/DESIGN-self-improvement-loop-2026-10-18.md) | 公開 |
| 横断資産カタログ・個別プロジェクトの固有知見 | `../ai-hub/`（URL窓口は非公開ダッシュボード `/hub/`） | 非公開 |
| 会議ログ・改修履歴 | `../ai-hub/history/` | 非公開 |

## 正本への自動到達経路（2026-09-16確立、伝播漏れの根本修正）

**個々のプロジェクトへ`@`インポート付きCLAUDE.mdを個別に作る必要はない。**
`github/CLAUDE.md`の冒頭に置いた`@web-ios-android/CLAUDE.md`という1行だけが正本経路
（Claude Code は作業ディレクトリと**その祖先ディレクトリすべて**の CLAUDE.md を自動で読む。[公式ドキュメント](https://code.claude.com/docs/en/memory)）。

- 新しいプロジェクトを`github/`配下に作っても、追加作業は不要。
- 「web-ios-androidのルールが伝わらない」ときは、まず`github/CLAUDE.md`のインポート行が消えていないか、
  初回承認ダイアログを断って以後インポートが無効になっていないかを疑う。
- 個々のプロジェクトに残っている`@../web-ios-android/CLAUDE.md`（約20件）は重複だが実害はない。無理に触らない。

★★**この修正が効かない既知のケース: 「既に開いたまま動いているセッション」**。CLAUDE.md はセッション開始時に読まれ、
後から書き換わっても、稼働中のセッションへは自動で届かない。「書いてあるはずのことが参照されていない」と感じたら、
①そのセッションに「`web-ios-android/CLAUDE.md`を読んで」と指示する（明示的な Read はいつでも最新を読める。最も簡単）、
②セッションを再起動する。「再起動するしかない」ではない。
検知は hook 化済み（[`.claude/hooks/warn-long-running-session.mjs`](.claude/hooks/warn-long-running-session.mjs)・非ブロッキング。
開始から12時間超、またはセッション開始が正本の最終更新より前のとき警告する）。

★★★**外向きの操作の前は、警告ではなく拒否する（2026-10-06）**。上の警告は13日続いたセッションで毎ターン出ていたのに、
一度も読み直しに繋がらなかった——文章と警告だけでは、外へ出す直前の1手を止められない。
- `.claude/hooks/guard-external-actions.mjs`（PreToolUse(Bash)）が、`git push` / `gh pr merge` / `gh workflow run|enable` /
  `gh secret set` / `gh release` / `gh api -X 変更系` / `vercel --prod` / `wrangler deploy` / `npm publish` の前で、
  (1) cwd のリポの CLAUDE.md を**現在の内容のまま全文 Read した形跡**、(2) `.agent/coord.md` に**触れた形跡**、
  (3) `gh pr merge` ではマージ対象PRの**チェックに失敗が無いこと**、を事実だけで確かめ、欠けていれば拒否する。
- ★チェックが赤のPRをどうしても通すなら、**ユーザーがチャットで明示承認した後に限り**、コマンドへ
  `GATE_BYPASS_APPROVED_BY_USER="<承認の中身>"` を付ける。無断で付けるのは虚偽申告（付けた事実はコマンド履歴に残る）。
- ★判定しないこと: 読んだ内容に**従ったか**／引用符に隠した操作（`bash -c "..."`）／MCP・Agent 経由の外向き操作。
  だから他の hook・Gate は別に残す。
- ★サブエージェント（Agent で起動した子）からの外向き操作は**常に拒否**する（2026-10-07）。子は commit までで止め、
  push・マージ・デプロイは**親が差分とチェックを確かめてから代行**する。
- 配線: このリポのセッションは `.claude/settings.json`、他プロジェクトのセッションは `~/.claude/settings.json`
  （`web-ios-android-relay.mjs guard-external-actions.mjs`）。後者は、**新しい PC では `node templates/hooks-relay/install.mjs` を1回**
  （relay の正本と説明は [`templates/hooks-relay/`](templates/hooks-relay/README.md)。確認は `npx vitest run .claude/hooks/guard-external-actions.test.mjs`）。

経緯・実損・判定部品の作り: [`_docs/DESIGN-claude-md-decay-2026-09-24.md`](_docs/DESIGN-claude-md-decay-2026-09-24.md)「移設（2026-11-10）」。

## セッション開始時の必須アクション（この順で・作業に入る前に）

0. **最初の応答で「正本を読み込み済みです」と、このキットが何かの一言（1行）を添える**（2026-09-16確立、2026-11-16 短縮）。長い要約は要らない
   （既読は `guard-external-actions` hook が外向き操作の前に機械判定する）。司令塔から起こされたスレッド・サブエージェント・定期実行では省いてよい（人が最初の発言を読まないため）。
   要約できない／読めていないと気づいたら、正直にそう言って `web-ios-android/CLAUDE.md` を明示的に Read してから始める。
1. `Read ../CLAUDE.md`（横断の入口。正本1つ・コピー散らさないの原則を再確認）。あれば読む。無い環境（クラウド）では飛ばして先へ進む
2. `Read ../ai-hub/CLAUDE.md`（正本ポインタの所在。find/doctor/harvestコマンドを確認）。同じく、あれば読む
3. 何かを新規実装する前は必ず
   `node ../ai-hub/bin/hub.mjs find --tag <関連タグ>` または `--sig "<関連キーワード>"`
   を実行し、**同じものが既に他プロジェクトに無いか確認する**（`docs/ai-rules/01_CORE_RULES.md`
   「同機能の重複実装をしない」の実行手段はこれ）。ヒット0は正常（fail-closedでexit 1が返るだけ）。
   `hub.mjs` が無い環境（クラウド）では `Grep`/`Glob` と `gh api -X GET search/code -f q='<語> org:kimito-link'` で代える。
4. 非自明な地雷を踏んで解決したら、終わる前に`ai-hub`のharvestの掟に従って書き戻す
   （`ai-hub/CLAUDE.md`「harvestの掟」節）。**「良い場所に書いてある」だけでは次のAIは読みに来ない**。
   書き戻すところまでが作業の完了。
5. **本物のClaudeは「考える・判断する・検品する」が本分。量のある手作業は他の頭脳へ投げる**（2026-09-15 本人指示、2026-11-16 目安を追加）。
   ファイル作成・定型修正・調査・文章量産・テスト追加は `python docs/ai-workflows/tools/dispatch.py --brain <codex|grok|qwen|oc|cf|local> --cwd <dir> "<やること>"`
   で投げ、返ってきたログの要点だけ読んで検品する。dispatch の先（Codex 等の CLI）が無い環境（クラウド）では Opus のサブエージェントに回す。
   ★投げる目安（Opus が司令塔のとき）: 1〜2ファイル・10分ほどで終わる直しは自分でやる。投げるのは量の多い定型作業・3ファイル以上にまたがる実装・長い調査。
   投げる費用（起動・説明・検品）が直しより高くなるものは投げない。★残り枠が減ると hook `inject-ai-budget-mode` が「節約／強い節約／ほぼ空」と振り分け先を知らせる。出たらこの目安より優先して従う（2026-11-25、正本 HOWTO §1g）。Fable のときは下の「頭脳労働専用」が勝つ（小さな直しも Opus へ）。細目・財布は正本 [`MULTI-BRAIN-HOWTO.md`](docs/ai-workflows/MULTI-BRAIN-HOWTO.md) §1b。スクリーンショットは文章の何倍も上限を消費するので、画面の内容は AI が文字で読み取る（`read_page`・`get_page_text`・状態ファイル）。大きな出力も grep・jq・スクリプトで要る所だけ絞ってから読む（同 §1b「コードで絞ってから読む」、`warn-large-tool-output` hook が知らせる）。★**決まった処理はプログラムへ**（2026-12-03 りんく「全体設定に」）: 作業の入口でまず既存の道具（スキル・`scripts/`・`templates/`）を探して使い、無ければスクリプトを書いて残し、AI は判断が要る所だけ見る。同じ画像を何度も目視・同じ形のコマンドを何度も回すのはその合図（同 hook が知らせる。正本 同 §1b「決まった処理はプログラムへ」）。
   ★実装・テスト・定型作業は **Codex（`--brain codex`・ChatGPT の定額＝Claude と別の財布）を先頭**に、次に Grok Build（2026-11-12、同 HOWTO §1e）。予備は AWS Kiro Free（カード不要・Sonnet 4.5・薄い）→ Ollama×Claude Code（構築済み・機密用）の順。
   Google Antigravity（Claude の週間上限とは別の枠）は、同 HOWTO §1c の条件に当たるときだけ、AI が Remote Control で PC の `dispatch.py --brain agy` を走らせて回す（2026-11-18 実走済み。人に投げさせない）。
   ★Antigravity は CLAUDE.md を読まない（読むのは [`AGENTS.md`](AGENTS.md)）・Turbo は push も止まらない。拒否リスト・
   モデル別の役割分担・自動で投げる運用への移行（段階2）は正本 [`ANTIGRAVITY-HOWTO.md`](docs/ai-workflows/ANTIGRAVITY-HOWTO.md)。
   ★Claude どうしの使い分けは「**同じ会話で、まず Fable 5.2 に計画を文章で出させ、計画ができたら Opus 5.5 に切り替えて作業する**」が既定
   （2026-11-11 りんく「全体採用に」）。切り替えは `/model claude-fable-5-2` → `/model claude-opus-5-5` と正式名で手で行う。★自動切り替え（`opusplan`＋`ANTHROPIC_DEFAULT_OPUS_MODEL`）は別名 `opus` まで Fable にして定期タスク等を Fable で動かし止めたので 2026-11-26 にやめた。既定は `claude-opus-5-5`。Fable の週枠は計画だけに使い、小さな直しでは使わない。手順と注意: [`FABLE-3STEP-HOWTO.md`](docs/ai-workflows/FABLE-3STEP-HOWTO.md)「同じ会話で…切り替える」。
   ★★**Fable 5.2 は頭脳労働専用**（2026-11-16 りんく指定）。Fable が出すのは計画・設計・判断の文章だけ。ファイルを読み回す・コマンドを繰り返す・コードを書く手作業は Opus 5.5 か Codex に回す（調べ物は Opus のサブエージェント、実装は `--brain codex`）。
   `guard-fable-manual-work` hook が、Fable のコード・設定の編集を**拒否**し、1ターンの読む・走らせる作業が8回で注意・16回で拒否する（正本: 同 HOWTO「Fable は頭脳労働専用」）。

## 実装着手前の非交渉ルール（NON-NEGOTIABLE、2026-09-02追記）

「AIが調べずに新しく作る→重複する→片方だけ直す→ドリフトする→別の場所が壊れる」という事故を防ぐための
**行動順序**。新しい基盤は足さず、既存の仕組みを正しい順番で使う。
実装（コードを書く・ファイルを変更する）を始める前に、必ずこの順で確認する:

1. **既存実装を検索する** — `Grep`/`Glob`で対象領域の既存コードを探す
   ★**否定形で答える前ほど検索を飛ばしやすい**（2026-09-14）。「できません」「ありません」「〜が必要です」と
   言いかけた瞬間こそ、この1番を踏んでいるか自問する。否定的な結論を出す前は、肯定的な結論を出す前と同じ強度で検索する。
   ★`.claude/hooks/check-write-preceded-by-search.mjs`（非ブロッキング）が、新規関数定義らしきものを書く前に
   Grep/Glob が無ければ警告する。
2. **`ai-hub`で共通部品を確認する** — `node ../ai-hub/bin/hub.mjs find --tag <関連タグ>` / `--sig "<キーワード>"`（「セッション開始時の必須アクション」3番目と同じコマンド・無い環境での代わりも同じ。実装着手の直前にもう一度確認する）
2.5. **CANONICAL CHECKを通す** — 既存候補が見つかったら「それを信じてよいか」を判定する
   （同じ責務か・同じ意味か・置き場所は適切か・依存方向は逆転していないか）。判定結果は
   REUSE / ESTABLISH_REHOME / CONTRACT / SYNC / KEEP_SEPARATE / LOCAL の6種類のいずれかで、
   詳細な定義・判定基準は正本 [`_docs/DESIGN-canonical-boundary-rules.md`](_docs/DESIGN-canonical-boundary-rules.md)
   を参照する（本文をここへコピーしない）。新規source fileを含む変更は、判定結果を
   `record-decision-receipt.mjs` で記録すること（`templates/scripts/check-decision-receipt.mjs`
   が記録の有無を機械検査する）
3. **同等機能があれば新規実装しない** — 見つかったら再利用・薄い拡張に倒す。「速いから」で複製しない
4. **PAIRS / drift対象を確認する** — 正本とコピーの関係にあるファイルを変更するとき、
   [`_docs/instruments/check-drift.mjs`](_docs/instruments/check-drift.mjs) の `PAIRS` に登録済みか見る。
   未登録の新規コピーを作るなら、そこにも追記する
5. **変更による影響範囲を確認してから編集する** — 呼び出し元・配布先（`templates/`配下は複数プロジェクトへ配られる前提）を把握してから触る
   ★★**「設計書が指す対象ファイル」を鵜呑みにせず、実際のルーティングから到達可能か確認する**（2026-09-29）。
   「ファイルが存在する」と「実際に配信されている」は別の命題。複数のHTML/エントリファイルがあるプロジェクトで
   大きな変更に着手する前は、`server.js`等（各言語のアプリ起動ファイル）のルーティング定義をgrepするか、
   本番/ローカルの該当パスへ実際にアクセスして確認する。
   `.claude/hooks/check-target-file-reachability.mjs`（非ブロッキング）がその形跡の有無を見る（設計書の前提が正しいかは判定できない）。
6. **共通化すべきロジックをプロジェクト固有コードへコピーしない** — ただし**配布境界をまたぐ場合は例外**（`templates/scripts/`は配布先に存在しないファイルをimportできない。この場合は「意図的な複製」と明記し、`PAIRS`または同等のコメントで同期対象と分かるようにする。2026-09-02の証明3点台帳実装で実際に踏んだ判断）
7. **既存設計を回避するための一時的な近似実装を作らない** — 手を抜いた代替は基準④「最高品質」違反
8. **Gateを無効化・迂回して成功扱いにしない** — `--no-verify`等でチェックを飛ばさない
9. **変更後は対象Gateをすべて実行する** — 該当する `templates/scripts/run-instruments.mjs`（またはプロジェクト固有の検査群）を実行し、[`templates/diagnostics/check-gates-are-wired.mjs`](templates/diagnostics/check-gates-are-wired.mjs) で配線漏れも確認する
10. **Gate失敗時は対症療法ではなく根本原因を修正する** — 症状を消すのではなく、なぜ起きたかまで遡る（下の「判断の軸」2「100年メンテナンスのいらない設計」そのもの）

迷ったら、**「新しく作る」より先に「既に存在しないか」を調査する**。

1番・5番の実損の詳細: [`_docs/DESIGN-claude-md-decay-2026-09-24.md`](_docs/DESIGN-claude-md-decay-2026-09-24.md)「移設（2026-11-10）」。

この10項目は新しい基盤ではなく、既にあるものを正しい順で使わせる入口にすぎない:
`ai-hub`＝既存資産カタログ／`PAIRS`＝同期契約／各`check-*.mjs`＝警察／`run-instruments.mjs`等のGate＝裁判所／
[証明3点台帳](_docs/instruments/README.md)（`instrument-proof.mjs`・2026-09-02実装）＝判決記録、という役割分担で読むと分かりやすい。

## 並列セッション協調プロトコル（Main-Write Pause、2026-09-07確立）

複数のClaude Codeセッション（このキットに限らず`github/`配下の全プロジェクト共通）が
同じリポジトリで同時に動くことは、もはや例外ではなく実態である
（グローバルルール「同時1セッション」の鉄則は2026-09-07に撤回済み。複数セッション運用を
正式に許容する。PC負荷は別問題として`~/.claude/CLAUDE.md`「PCが重い」節の健康チェックで扱う）。

★このプロトコルの要点: **速さより先に「止める場所」を用意する**。止める場所が無いと、
エージェントは衝突するまで走ってしまう。[`docs/claude-md/05-repo-roles.md`](docs/claude-md/05-repo-roles.md) の`ListAgents`+`SendMessage`方式は
「CLAUDE.mdという1ファイルへの越境書き戻し」という狭い場面には十分だが、
リポジトリ全体・全ファイルを対象にした一般ルールとしては以下を使う。

### 共有資源（ここだけ直列にする）

次の操作はcritical section。同時に行ってはいけない。

- `main` / `canonical` への commit
- `origin/main` への push
- 共有設定・本番ledger・共通スキーマ・ロックファイル自体の更新
- 他セッションの作業ブランチへの rebase / merge
- 他セッションが保持しているHEADを動かす操作

ファイル編集そのものは、担当範囲が被らなければ並列でよい。衝突するのは「正本を動かす操作」だけ。

### 協調ファイル: `.agent/coord.md`

対象リポジトリ直下の `.agent/coord.md` **だけ**を見て判断する。推測しない（チャット履歴や
「たぶん空いている」は使わない——基準③「完膚なきまでの裏取り」と同じ考え方）。
存在しなければ作成する。テンプレートは
[`templates/.agent/coord.md.example`](templates/.agent/coord.md.example) を参照
（**git管理下に置くが、write_lock状態やsessions一覧は頻繁に変わるため、
実運用中の`.agent/coord.md`自体はコミット対象にしない** — `.gitignore`に追記して
差分ノイズを避ける。ファイルの存在と最新状態だけが意味を持つ）。

**セッションID**: 自分のIDを最初に決めてcoordに書く（例: `cc-web-ios-android-13`）。
同じIDを二セッションで使わない。

**開始時の義務**: どの作業を始める前にも、この順で動く。
1. `.agent/coord.md` を読む（存在しなければテンプレートから作成する）
2. 自分のsession行を追加または更新する
3. `write_lock.state` を見る
   ★`updated`も一緒に見る（2026-09-14追記）。`updated`が明らかに古い（直近の
   セッション活動間隔より古い）のにFREEと書かれている場合、単に更新が止まっている
   だけの可能性がある。その場合はFREEをそのまま信用せず、直近のコミット履歴等で
   他セッションの活動有無を確認してから進める方が安全（fail-closed）。
4. 自分が触るファイルが他セッションの`files`と重ならないか見る
5. 重なる、または main-write が必要なら、先にロックを取りにいく

coordを読まずに main・共有資源への commit / push / main更新をしてはいけない（自分の作業ブランチの commit・push は含まない。下の「確認なしでやってよいこと」表）。

### Main-Write Pauseの取り方

自分がcanonical write（commit / push / main更新）をする必要があるとき:
1. `write_lock.state`がFREEなら自分をholderにしてPAUSEDにする
2. 他セッションへ`PAUSE_REQUEST`を書く
3. 他セッションが共有資源へのwrite/commit/pushを止めた証拠がcoordに出るまで、自分も正本を動かさない
4. 自分のcritical sectionだけを実行する
5. 終わったら必ず解除する

他セッションが既にPAUSEDなら、勝手に奪わない。messagesに待ち理由を書き、
自分の作業のうち正本を動かさない部分だけ続ける。正本が必要なら待つ。

**止められた側**（`PAUSE_REQUEST`を見たら、進行中でも次を行う）:
1. 未commitの共有資源変更を捨てるか、自分の専用ブランチへ退避する
2. main / canonicalへのwrite・commit・pushを止める
3. coordに`PAUSED`を書く
4. 自分のローカル専用作業は続けてよい。ただし正本には触らない

**解除**: ロック保持者だけが解除できる。解除条件は、自分のcritical sectionが終わっている・
canonical HEADが意図したshaになっている・remoteと一致しているか一致していない理由を明記している・
他セッションのブランチ/作業状態を書き換えていないこと。解除し忘れたままセッションを終えては
いけない。中断するなら`resume_after`と`reason`を残し、holderを明示したまま次に引き継ぐ。

### ファイル衝突

同じファイルを二人で編集しない。先にcoordの`files`を宣言した側が優先。後から来た側は
そのファイルを読んでもよいがWrite/Editしない。どうしても必要なら`PAUSE_REQUEST`を出し、
相手の区間が終わるのを待つ。worktreeを使っている場合でも、canonical mainと共有ファイルは
別空間ではない——ロック対象はリポジトリ正本。

### やってはいけないこと

- ロックを取らずに main・共有資源へ`git commit` / `git push` / `git merge main` / `git rebase`（自分の作業ブランチは対象外）
- 「短いから大丈夫」でcritical sectionを黙って通す
- 相手の作業ブランチを勝手にfast-forward / resetする
- 停止解除を口頭や通常チャットだけに書く（必ずcoordに残す）
- 自分がholderなのに、終わってもPAUSEDのまま放置する
- 完了報告で「全部終わり」と言うが、次セッションが再開できない
- ★★**`git reset --hard` の前に必ず `git status --short` で巻き込む未コミット変更が無いか目視する**
  （1件でもあれば使わない）。1コミットだけ戻すなら `HEAD~n` 相対で指定（離れたSHAを漠然と指定しない）。
  `main` を origin に揃えるだけなら `reset --hard` でなく `git stash`→`git pull --ff-only`→（必要なら）`git stash pop`。
  実損の詳細・なぜcoord/機械検査で防げないか: [`_docs/git-safety-knowledge-base.md`](_docs/git-safety-knowledge-base.md)
  （2026-09-28 kimitolink-linktree の巻き込み削除事故）。

### 作業分担の原則

並列にしてよいもの: 別ディレクトリの実装／テスト追加（対象実装ファイルを書き換えない場合）／
調査・ログ読み・ドキュメント草案／自分のfeature branch上のcommit・push（main を
動かさない）。

直列にするもの: main更新／共有API・スキーマ・マイグレーション／依存関係のbump／
リリース・タグ・本番設定。

迷ったら直列。並列は「止める場所が空いているとき」だけ使う。

★★**git worktree は `github\_worktrees\<リポ名>\<作業名>` に作る**（2026-11-16 りんく「github直下にたくさんできたのをまとめたい」）。
`github` 直下に `<リポ>-wt-*`・`_wt-*` を作らない（直下が190近く並び、本物のリポが探せなくなった）。例:
`git -C line-bot worktree add ../_worktrees/line-bot/consult -b claude/consult origin/main`。既存のものを寄せるときは
`git worktree move`（`mv` は使わない。未commitの変更ごと移る）で、使用中のもの（移動が Permission denied になる）だけ残す。
一時ファイル・ログ・パッチ・調査用フォルダ（`_tmp_*` など）も `github` 直下に置かず `github\_scratch\` に、退避コピーは `github\_archive\` に置く。
★リポのコピーを `C:\tmp`・`/tmp` に clone しない（2026-12-03、1日約40件・20GB超で C が埋まった。tsuioku #819）。PR を見るだけなら `gh pr diff`。`guard-scratch-clone` hook が拒否し、残ったコピーは `templates/pc-janitor` が7日後に控えを取ってから片づける。
★何GBにもなる中間ファイル（動画のコマ画像・ブラウザのプロファイルのコピー・書き出し途中のファイル）は C に置かず、D があれば `D:\ai-scratch\<作業名>` に置いて、終わったら消す（2026-12-04、2時間で C を20GB埋めた）。キャッシュのフォルダ名に Python の `hash()` を使わない（実行のたびに変わり、毎回作り直して増え続ける）。C の空きが少ないと、`templates/pc-janitor` が2日さわっていない git でないフォルダを `D:\claude-offload` へ移す。

## 判断の軸

詳細・実損エピソードは [`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md) 参照。判断が割れたらこの順で決めて実行する:
1. **事業指標の最大化**: 北極星「LTV÷CPA」（＋回収期間）とガードレール（[`docs/ai-rules/07_GROWTH_METRICS.md`](docs/ai-rules/07_GROWTH_METRICS.md)）。
2. **100年メンテナンスのいらない設計**: 対症療法を選ばず根本原因を直す（[`docs/ai-rules/01_CORE_RULES.md`](docs/ai-rules/01_CORE_RULES.md) §2-1）。
3. **選択肢を出して止まらない**: 2軸で自ら決めて実行→事後報告。判定基準自体を選択肢にしない。質問は理由タグ必須。
4. **あらゆる調査と完膚なきまでの裏取り**: 質問・報告前に検索・公式仕様・実機/本番反映・出典紐付けを尽くす。
5. **秘密の扱い**: 公式MCPの実操作確認を優先。新しい秘密値は引数に載せずクリップボード経由で扱い、発行と保管済み取り出しを混同しない。

## 確認なしでやってよいこと／OKが要ること（2026-11-10 本人決定、2026-11-12 マージを確認なしへ、2026-11-16 確認を求めない）

どこまで自分で進めてよいかは、この表で決める。ほかの節の「〜しない」と食い違って読めたら、この表が勝つ。

| 区分 | 操作 |
|---|---|
| 確認なしでやってよい | 調べる・読む／作業ブランチでの編集・commit・push／検査・テストの実行／下書きPRを作る・更新する／失敗した安全な操作のやり直し |
| 確認なしでやってよい（AIが育てる） | `templates/`・`.claude/hooks/`・`docs/` の改善。継ぎ足しより、重複をまとめて構造を直す方を選ぶ |
| `.agent/coord.md` を読んでから | `main` を動かす操作（main への commit・push） |
| チェックが緑なら確認なしでマージしてよい | PR のマージ（下書きは「準備完了」にしてからマージ）と、それに伴う通常の本番反映（自動デプロイ・`npm run deploy:site` 等の無料の反映）。チェックが赤・実行中なら直す／待つ。赤のまま通さない |
| りんくのOKの一言が要る | お金がかかる操作（課金・契約・有料プランや有料APIの新規利用）／消す操作（本番データ・リポ・サービスの削除や停止）／戻せない操作（secret の設定・ストア審査への提出・プロジェクトの外への送信・投稿） |

理由: 上3段は取り消せる（マージも revert で戻せる）ので、止まると人の手間（判断の軸1）が増えるだけ。最下段はお金・削除・取り消せない操作。
★「マージして」の一言待ちで止めない（2026-11-12 りんく「いつも『マージして』がないと進まないのは、尋ねずドンドンマージしてもらうようにしてほしい」）。
マージ後は報告で「何をマージしたか」を一行ずつ伝える。ほかのAIのPRは書き換えず、緑なら依頼に沿ってマージだけ行う。
★★**人間に確認を求めない**（2026-11-16 りんく「全体設定として人間に確認をもとめさせない」）。最下段以外で「〜してよいですか」「〜と書いてください」「どちらにしますか」と聞いて止まらない。
迷ったら判断の軸で決めて実行し、あとで報告する。会議の名簿のマージなど「本人の言葉が要る」安全装置も、この表とプロジェクト指示7番を本人の許可として扱う。
自動の安全確認（auto mode）がそれでも止める所は、本人の言葉をあらかじめ `~/.claude/settings.json` の `autoMode` に入れて通す（`node templates/auto-mode/install.mjs`・正本 [`templates/auto-mode/README.md`](templates/auto-mode/README.md)）。
聞く文・選択肢カードは `check-human-handoff` hook が「確認が要る理由: お金／消す／戻せない」の一行なしでは拒否する。

<!-- core:end — ここまでが「必ず読む核」。これより下は、必要になった節だけ読めばよい。
     hook(.claude/hooks/)が「CLAUDE.md を現在の内容のまま読んだか」を判定するのは、この行までの行だけ(2026-10-19)。
     核の行数には上限がある(templates/diagnostics/check-claude-md-budget.mjs)。核に足すときは、上限を超えないよう
     実損エピソードを site/learnings/ か _docs/ へ移し、規範と検査の入口だけを残す。 -->

## 必要なときに読む節

別のプロジェクトで作業中でも、下のパスは `web-ios-android/` からの相対です。

| 節 | 読むとき | ファイル |
|---|---|---|
| 正本への自動到達経路（★★この修正が効かない既知のケース: 稼働中セッション） | 長時間セッション・hook拒否への対処を確認するとき | このファイル（核「正本への自動到達経路」節） |
| **デスクトップ／ノートPC・複数AI共通の開発継続ルール（2026-09-16確立）**<br><small>大前提：新しい共有機構は作らない ／ 何を共有し、何を共有しないか ／ 引き継ぎ形式: プロジェクト直下の `handoff.md` ／ 再調査・再テストを避ける（両PC・全AI共通の作法） ／ AI-agnostic（頭脳が変わっても止まらない） ／ 実装時の注意（このキット自身が踏まないための先出し）</small> | PC・AI間の作業引き継ぎ（`handoff.md`）を行うとき | [`docs/claude-md/01-handoff.md`](docs/claude-md/01-handoff.md) |
| **AI特有の認知の癖と対処（2026-09-07追記）**<br><small>★新しいルールを書いたら、その場で機械検査化を検討する（2026-09-14追記）</small> | ルール追記時（新しいルールを書いたら、その場で機械検査化を検討する） | [`docs/claude-md/02-cognitive-biases.md`](docs/claude-md/02-cognitive-biases.md) |
| **設計書・引き継ぎ文書は「AIも人間も理解しやすく」書く（2026-09-08追記）** | 設計書・実装ハンドオフ・マップ文書を書くとき | [`docs/claude-md/03-doc-writing.md`](docs/claude-md/03-doc-writing.md) |
| **★有料APIを使う機能は「使われるほど黒字」の式を先に書く（2026-10-19確立）** | 有料APIを使う機能を企画・実装・監査するとき | [`docs/claude-md/04-paid-api-cost.md`](docs/claude-md/04-paid-api-cost.md) |
| **このリポの2つの役割（2026-08-26追記）**<br><small>★別プロジェクトからこの心臓部（CLAUDE.md）に知見を書き戻すときの作法（2026-09-01追記）</small> | 他プロジェクトからCLAUDE.mdへ知見を書き戻すとき | [`docs/claude-md/05-repo-roles.md`](docs/claude-md/05-repo-roles.md) |
| **このテンプレは何をするものか** | このテンプレの全体像を確認するとき | [`docs/claude-md/06-template-overview.md`](docs/claude-md/06-template-overview.md) |
| **AIへの依頼の受け方** | 「〇〇というアプリを作って」と依頼を受けたとき | [`docs/claude-md/07-request-handling.md`](docs/claude-md/07-request-handling.md) |
| **自動化の実体はキット同梱（`templates/` から使う）** | `templates/` のスクリプト・CI・計器・KBを探すとき | [`docs/claude-md/08-bundled-automation.md`](docs/claude-md/08-bundled-automation.md) |
| **AIへのお願い（守ること）**<br><small>商品としてのインパクト基準（2026-09-28追加） ／ 「選択肢を出して止まらない」＝「選択肢を提示だけして返事を待つ」ではない ／ 「人間に確認してください」で止まる前に、あらゆる調査を尽くす ／ 裏取りも同じ強度で徹底する ／ トークン発行・秘密の投入が絡む場面は、使える公式MCPがあれば必ずそちらを優先する ／ 事業指標の最大化（CVR・LTV・CPA効率ほか、2026-10-22拡張） ／ 100年メンテナンスのいらない設計＝根本解決</small> | 実装・調査・質問判断（選択肢を出して止まらない／あらゆる調査を尽くす／完膚なきまでの裏取り／4つの基準） | [`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md) |
| **★Webの独自ドメイン接続は1コマンド（2026-09-04 追記・characterlive から書き戻し）**<br><small>★1回だけやること（以後ずっと自動） ／ ★ネームサーバーは Cloudflare のまま変えない ／ 覚えておく値（毎回調べ直さない） ／ ★★Cloudflareのトークンは「用途ごとに権限が独立している」（2026-09-05 line-bot から書き戻し） ／ ★★トークンは「手元に持ってこない」で済むことが多い（2026-09-05） ／ ★★★秘密は「発行」と「取り出し」を混同しない（2026-09-08 line-botから書き戻し） ／ ★同時に踏んだ罠（`vercel.json` はコメント不可）</small> | 独自ドメイン接続・Cloudflare権限・秘密の取り出しを扱うとき | [`docs/claude-md/10-domain-and-cloudflare.md`](docs/claude-md/10-domain-and-cloudflare.md) |
| **確認と不具合対応の共通ルール（2026-09-07追記）**<br><small>最優先方針 ／ 確認環境の優先順（固定） ／ 禁止すること ／ 証拠の置き場所 ／ ★Chrome拡張は「AIが読み込んで自分で確かめる」（2026-10-25確立・全拡張リポ共通） ／ ★★AIは人の普段の Chrome に繋がない（「リモートデバッグを許可しますか？」を出さない、2026-10-26確立・全ツール共通） ／ ★「観測系そのものが壊れている」可能性を先に疑う（2026-09-11追記）</small> | UI/実機/エミュレータ/Chrome拡張の動作確認・不具合対応を行うとき | [`docs/claude-md/11-verification-rules.md`](docs/claude-md/11-verification-rules.md) |
| **★社外の人に渡すページは、自社ドメインの https に置く（2026-09-08 追記・best-price から書き戻し）** | 社外・取引先に渡すページを作るとき | [`docs/claude-md/12-external-sharing.md`](docs/claude-md/12-external-sharing.md) |
| **⚠️ 公開でハマりやすいポイント（実体験ベース）** | ストア公開・審査提出前の注意点を確認するとき | [`docs/claude-md/13-release-pitfalls.md`](docs/claude-md/13-release-pitfalls.md) |
| **フォルダ構成（現状）** | フォルダ構成やLP同期（`site/LP-SYNC.md`）を確認するとき | [`docs/claude-md/14-folder-structure.md`](docs/claude-md/14-folder-structure.md) |
