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
   「コードを読んで筋が通る」で止めない。「編集した」「コミットした」「テストが緑」を「本番で動いた」と混同しない。完了と言う前に実際の場所で動かし、
   人が使って分かりやすいかまで見る（2026-12-07 本人「ちゃんとやったら裏どりしてできているかかくにんして」。PR 本文の `実地:`・報告前の hook。[`11`](docs/claude-md/11-verification-rules.md)「完了の前に実地で試す」）。
3. **MCPは実操作まで確認する**: この操作を代行できる公式MCPがあるなら、
   「MCPが接続されている」で満足せず、その具体的な書き込み・変更操作を実際に
   1回叩いて通るか確認してから使う。通らない場合のみ次の手段（ブラウザ操作等）へ進む。
4. **聞かずに決めて進め、あとで報告する**: 1〜3を尽くしても埋まらない事業判断・未記入の設定値・
   好みの問題も、判断の軸と設計方針で自分で決めて実行し、決めた中身と理由を報告する（2026-11-16 本人「人間に確認をもとめさせない」）。
   止まってりんくのOKを待つのは、お金がかかる・消す・戻せない操作だけ（下の「確認なしでやってよいこと」表の最下段）。

★**このファイルの「必読の核」は、冒頭から `core:end` マーカーまで**（行数は `templates/diagnostics/check-claude-md-budget.mjs` が測る）。hook が全文Read判定をするのもそこまで。
マーカーより下（AIのお願い・ドメイン接続・確認ルール等）は、その作業に入るときに該当の節だけ読む。核に足すときは、同じ量を正本へ移して上限内に収める（上限は `check-claude-md-budget` が決める）。★本人の決定は文章だけにせず、先に [`decisions.json`](decisions.json) へ止める検査と一緒に足す（無いと `check-decisions-enforced` が赤・hook が拒否。11 §4.5）。

★★**外向き・取り消せない操作（push・PRマージ・workflow実行・secret設定・デプロイ）の前は、`guard-external-actions` hook が拒否する**（2026-10-06）。
拒否されたら迂回せず、言われた手順を踏む。何を確かめるか・サブエージェントの扱い・配線は「正本への自動到達経路」節。

★auto mode等の権限分類器に操作を拒否されたときも、この4項目（特に1・3）を
再度通してから人間に判断を委ねる。「拒否された→即座に人間に振る」は3の飛ばしに当たる
（2026-09-24、このキット自身のセッションが実際に踏んだ）。

★★**人間に手作業（ダッシュボード操作等）を依頼するときは、必ず直接開けるURLを出す**（2026-09-26確立）。
メニュー階層の説明だけで済ませず、`https://dash.cloudflare.com/profile/api-tokens` のように**クリックすれば目的のページへ直接飛べるURLを併記する**
（階層の説明は補足として残してよい）。GitHub・Vercel・Google Cloud等どのサービスでも同じ。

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
`frontend-design` を通す**（2026-10-31確立）。**作る前に方向性（色4〜6・書体・配置・原則）を決め、AIのありがちな型と比べて直してから**コードを書く。
正本 [`.claude/skills/frontend-design/SKILL.md`](.claude/skills/frontend-design/SKILL.md)（公式の無改変コピー）。このリポ流の読み替え: ①「方向性をクライアントに確認する」は、
**方向を自分で決めて作り、決めた方向と理由を報告する**（言語化には [`DESIGN-NAMING-PROMPT.md`](docs/ai-workflows/DESIGN-NAMING-PROMPT.md)）②ブランド規定（[`LOGO-RULES.md`](docs/brand/LOGO-RULES.md)・キャラ・既存部品）がある所ではそちらが勝つ
③作った後は自分でスクリーンショットを撮って見直す。★続けて [`anything-frontend-art-direction`](.claude/skills/anything-frontend-art-direction/SKILL.md) で**方向の根拠を実在の作品と制作者の理由から取り**、和文の書体・採用条件（同じ中身の2案比較）で詰める（併用、2026-11-23。経緯は 21 番から辿る）。

### 作業別の決まり（その作業に入るとき正本を読む。検査が止める）

| いつ | 決まり | 正本 | 止める検査 |
|---|---|---|---|
| ストアへ提出・更新する前（2026-11-09 本人「CVRにも影響しそう」） | 任意の欄も言われなくても全部埋める（空きを検査で出し、素材を作って入れる）。スクショは明るい背景・短い見出しが既定（2026-11-25） | [`10_STORE_FIELDS.md`](docs/ai-rules/10_STORE_FIELDS.md) | `templates/scripts/check-store-fields.mjs`・lint CHECK 38・週1の `watch-store-fields.mjs` |
| アプリ・拡張・サービスの名前を決めたら（2026-11-21 本人「これも全体設定に」） | ストアに出す前に J-PlatPat（りんくの PC の内蔵ブラウザで。クラウドからは弾かれる）で第9類・第42類の商標を調べて `store-assets/trademark-check.json` に残す。かぶったら名前を変える（出願はお金がかかるので提案まで） | [`14_TRADEMARK_CHECK.md`](docs/ai-rules/14_TRADEMARK_CHECK.md) | `check-trademark.mjs`（lint CHECK 36） |
| ストア・EU に出すアプリの法令（2026-12-01・12-05） | Play の「事業者」申告を 2027-02-01 までに（組織アカウントは全アプリ事業者・全世界配信のまま、アプリごとに `contact.termsUrl`）。EU の改正製造物責任指令（2026-12-09〜、無過失・データ消失も損害・規約の免責は効かない）には依存の自動更新・データを無料で取り戻す道・`productLiability`・規約の「法令で外せない責任は残す」で備える | [`18_PLAY_TRADER_STATUS.md`](docs/ai-rules/18_PLAY_TRADER_STATUS.md)・[`19_EU_PRODUCT_LIABILITY.md`](docs/ai-rules/19_EU_PRODUCT_LIABILITY.md) | lint CHECK 39・40・`npm run play-trader:check`・`npm run eu-pld:check` |
| アプリがある Web サービス（2026-11-22 本人「アプリがあるものは必ずアプリへの導線を入れて欲しい」） | LP・サイト・Web 版に公式バッジと `apple-itunes-app` を金型 [`templates/web/`](templates/web/README.md) で置く。新しいアプリは `templates/scripts/lib/app-links.json` に1行足す | [`15_APP_LINK_FROM_WEB.md`](docs/ai-rules/15_APP_LINK_FROM_WEB.md) | `check-app-link.mjs`（lint CHECK 37）・週1の `app-link-watch.yml` |
| Vercel にビルドさせるリポ（2026-11-24 本人「Vercelのビルド費用を減らす」） | サイトが変わるときだけビルドする。[`vercel-ignore-build.mjs`](templates/vercel/README.md) を `ignoreCommand` で呼び、1リポ1ブランチを2プロジェクトにつながない | [`16_VERCEL_BUILD_COST.md`](docs/ai-rules/16_VERCEL_BUILD_COST.md) | `check-vercel-build-skip.mjs` |
| 本番の不具合（2026-11-27 本人「自動デバッグシステムも活用されてないような」） | 人が見る前に機械が見つける。毎晩 `auto-debug-watch.yml` が全 web を歩いて Issue にし、直ったら同じ手順で確かめる。直した後「見てください」と人に頼まない | [`17_AUTO_DEBUG.md`](docs/ai-rules/17_AUTO_DEBUG.md) | `auto-debug-watch.yml` |
| iOS・Android・Chrome 拡張の新しい版を出すとき（2026-12-22 本人「新しい版が出たら更新を促す」） | ストアで入手できるようになったら古い版の人にアプリ内で一言つきの更新案内を出す（審査中は出さない・「あとで」・必須は動かない／安全でないときだけ）。無いアプリは次の版に入れる | [`22_APP_UPDATE_PROMPT.md`](docs/ai-rules/22_APP_UPDATE_PROMPT.md)（金型 `templates/app-update/`） | `check-app-update.mjs`（lint CHECK 41） |
| お知らせ・通知のあるアプリ（2026-12-22 本人「お知らせの入口を全アプリで同じ形に」） | ログイン後の上のバーの右にベル（未読だけ赤い印・1回で一覧）。対応が要るものは「やること」に件数。呼び名は「お知らせ」。スイッチをオンで本体の許可、断られていたら設定へ。機能が無いアプリには作らない | [`23_NOTICE_ENTRY.md`](docs/ai-rules/23_NOTICE_ENTRY.md)（金型 `templates/notice-bell/`） | `check-notice-entry.mjs`（lint CHECK 42） |
| コードを直して本番に出す前（2026-12-23 本人「直しのレビューは、使える AI を全部使う」） | 直した AI とは別の AI（neon 中心・Codex・Grok）に読むだけでレビューさせる。呼び出しは `cross_review.py` の1本（人に貼らせない・鍵は渡さない・課金は聞く）。指摘はコードで確かめ、直さないものは理由を残す。テストの代わりにしない | [`24_CROSS_AI_REVIEW.md`](docs/ai-rules/24_CROSS_AI_REVIEW.md) | `check-cross-review.mjs`（no-regression・lint CHECK 43） |
| 人を出す画面（2026-12-23 夕 本人「押すと、その人の kimito.link のプロフィールページを開く…いきなり X へは飛ばさない」） | アイコン・名前・@ID・フォロワー数をセットで出し、札を押すと kimito.link のページ（無い人はアプリ内のプロフィール）。フォロワー未取得・ゲストは押せない。見本は【デモ】のゆっくり3人だけ | [`25_PERSON_DISPLAY.md`](docs/ai-rules/25_PERSON_DISPLAY.md)（金型 `templates/person-chip/`） | `check-person-display.mjs`（lint CHECK 44） |
| Web とアプリの両方で出すサービス（2026-12-23 本人「アプリの画面なのに、ログインの確認が Web 版用の作りになっていた」「全体設定に」） | ログイン中かはサーバーの「自分は誰？」1本で決める。`Platform.OS === 'web'`・Cookie・`window.Clerk` で決めず、分からないときはゲストにしない。アプリのログインはサービスのログイン画面ごと本物のブラウザ（iOS ログインシート／Android Chrome タブ）で開き、Google を隠して逃げない。審査用に X を通らない ID＋パスワードのデモアカウントを置く（12-25）。直したら Web・iOS・Android の3面で AI が見る | [`26_WEB_APP_PARITY.md`](docs/ai-rules/26_WEB_APP_PARITY.md)（金型 `templates/auth-state/`） | `check-auth-parity.mjs`（lint CHECK 45）・`check-review-demo.mjs`（CHECK 46） |
| 画面・アプリを作り直すとき（2026-12-24 本人「作った人の目ではなく、初めて使う人になりきって、始めから終わりまで通しで使う」） | 新しい機能・画面・ストアに出す前・指摘が来たときに、3つの立場（初めて／中心／2回目）とスマホ・PC の幅で通しで使い、面倒・分からないも問題にする。困る順に並べ同じ問題を全画面でまとめて直す。使い方が変わる直しだけおすすめ付きで聞く | [`28_USER_WALKTHROUGH.md`](docs/ai-rules/28_USER_WALKTHROUGH.md) | `check-real-verification` R6（PR 本文の `ユーザー目線:`） |
| 画面・LP・SEO ページ・ストア文言・SNS 文を作るとき（2026-12-06 本人「全体設計としてこれにならないようにして」） | AIスロップ（紫のグラデ・角丸＋片側線・絵文字の乱発・ポエム調・「〜を、〜。」・同じ文の繰り返し・古い CSS/HTML/JS）を足さない。型を避けて終わらせず方向は上のスキルで決める。まだファイルでない文は `--stdin` で出す前に通す | [`21_NO_AI_SLOP.md`](docs/ai-rules/21_NO_AI_SLOP.md) | `check-ai-slop.mjs`（no-regression） |

★★**AIの修正で、元々動いていた機能を消さない（2026-11-14 本人指示「これがおこらないようにして」「サイト全体で」）**。直すのは頼まれた所だけ（丸ごと書き直さない）。
頼まれて消すものはコミット/PR に `消してよい: 名前（理由）` を1件ずつ書く。書いていない削除（ボタン・リンク・関数・テスト・ファイル・大きな削除）は
`guard-unrequested-removal` hook が commit・push 前に**拒否**し、CI `no-regression` が赤にする。消えたら困る機能はリポ直下の `features.json` に書き、直した後は全部通してから報告する。★消さずに書き換えて壊すのも止める（2026-12-07 本人「元から動いていたものを壊すというるーるもやぶっている」）: 機能に `behavior`（決まった入力で動かして見えたものを出す probe）を付け、PR が触った機能は直す前と後で比べて違えば赤、わざとなら `変えてよい: 機能名（理由）`（`check-behavior-kept`。同 §2.5）。正本: [`docs/ai-rules/11_NO_REGRESSION.md`](docs/ai-rules/11_NO_REGRESSION.md)。

### 知見の地図（「web-ios-androidを開けば全部の所在が分かる」の実体、2026-09-07追記）

github/配下に散らばっていたルール文書・ノウハウ・手順を、公開可否で仕分けてここに集約している。
「これはどこにある？」と思ったら、まずこの表で行き先を確認する。

| 種類 | 正本の場所 | 公開可否 |
|---|---|---|
| 非交渉ルール・判断の軸 | このファイル（`CLAUDE.md` の核）。4基準・5類型の本文は [`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md) | 公開 |
| 規則本文（00〜19。核から直接指していない 00・02〜06・09・12＝入口・進め方・レビュー・自己検証・画面の渡し方・ブラウザの安全・LINE の試し方もここから引く） | [`docs/ai-rules/README.md`](docs/ai-rules/README.md)（ファイル一覧は [`docs/ai-rules/`](docs/ai-rules/)） | 公開 |
| 進め方HOWTO（council-fable / wayfinder-to-spec / **マルチ頭脳**＝手を動かす仕事を `dispatch.py --brain auto` で定額・無料枠の頭脳から順に回し、Claude の週間上限に縛られない運用（順番の正本は `AUTO_CHAIN`） ／ **デザイン名前の翻訳**＝曖昧な見た目依頼を定着したデザイン用語に翻訳し3方向を出す・[`DESIGN-NAMING-PROMPT.md`](docs/ai-workflows/DESIGN-NAMING-PROMPT.md)） | [`docs/ai-workflows/`](docs/ai-workflows/)（[`MULTI-BRAIN-HOWTO.md`](docs/ai-workflows/MULTI-BRAIN-HOWTO.md)） | 公開 |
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
  (1) cwd のリポの CLAUDE.md を**現在の内容のまま全文 Read した形跡**、(2) （main・正本を動かす操作のとき）`.agent/coord.md` に**触れた形跡**、
  (3) `gh pr merge` ではマージ対象PRの**チェックに失敗が無いこと**、を事実だけで確かめ、欠けていれば拒否する。
- ★チェックが赤のPRをどうしても通すなら、**ユーザーがチャットで明示承認した後に限り**、コマンドへ
  `GATE_BYPASS_APPROVED_BY_USER="<承認の中身>"` を付ける。無断で付けるのは虚偽申告（付けた事実はコマンド履歴に残る）。
- ★判定しないこと: 読んだ内容に**従ったか**／引用符に隠した操作（`bash -c "..."`）／MCP・Agent 経由の外向き操作。
  だから他の hook・Gate は別に残す。
- ★サブエージェント（Agent で起動した子）からの外向き操作は**常に拒否**する（2026-10-07）。子は commit までで止め、
  push・マージ・デプロイは**親が差分とチェックを確かめてから代行**する。
- 配線: このリポのセッションは `.claude/settings.json`、他プロジェクトのセッションは `~/.claude/settings.json`
  （`web-ios-android-relay.mjs guard-external-actions.mjs`）。後者は、**新しい PC・クラウドとも入口は `node templates/hooks-relay/install.mjs` の1本**（hook・env・autoMode・スキルをまとめて入れる。PC は AI が Remote Control で1回、クラウドは `templates/cloud-env/setup.sh` が浅く clone して同じ入口を呼ぶ）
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
5. **本物のClaudeは「考える・判断する・検品する」が本分。量のある手作業は他の頭脳へ投げる**（2026-09-15 本人指示、2026-11-16 目安を追加）。細目・財布は正本 [`MULTI-BRAIN-HOWTO.md`](docs/ai-workflows/MULTI-BRAIN-HOWTO.md)。
   - API・LLM・GPU を選ぶ前に全AI共通の [無料枠と契約特典](docs/ai-workflows/FREE-RESOURCES-HOWTO.md) を読む。キットの `node scripts/free-resources.mjs` と `route-task.mjs --free-only` で端末内から探す。外部送信は許可済み公開文だけ。dispatch の auto は従量課金の頭脳を飛ばす（名指しのときだけ払う）。
   - **投げ方**: 機械で合否を判定できる仕事は `python docs/ai-workflows/tools/dispatch.py --brain auto --cwd <dir> --verify "<検査コマンド>" "<やること>"` で投げ、ログの要点だけ読んで検品する。
     順番の正本は `dispatch.py` の `AUTO_CHAIN`（HOWTO に同じ表）。核には順番を写さない（`check-brain-chain-doc` が赤にする）。dispatch の先が無い環境（クラウド）では Opus のサブエージェントに回す。
   - **目安**（Opus が司令塔のとき）: 1〜2ファイル・10分ほどの直しは自分でやる。投げるのは量の多い定型作業・3ファイル以上にまたがる実装・長い調査。投げる費用（起動・説明・検品）が直しより高いものは投げない。
     ★残り枠が減ると hook `inject-ai-budget-mode` が「節約／強い節約／ほぼ空」と振り分け先を知らせる。出たらこの目安より優先して従う（2026-11-25、HOWTO §1g）。
   - ★**決まった処理はプログラムへ**（2026-12-03 りんく「全体設定に」）: 作業の入口でまず既存の道具（スキル・`scripts/`・`templates/`）を探して使い、無ければスクリプトを書いて残し、AI は判断が要る所だけ見る。
     同じ画像を何度も目視・同じ形のコマンドを何度も回すのはその合図。スクリーンショットは上限を何倍も食うので画面は文字で読み（`read_page`・`get_page_text`・状態ファイル）、大きな出力も grep・jq・スクリプトで絞ってから読む（`warn-large-tool-output` hook が知らせる。HOWTO §1b）。
   - Google Antigravity（Claude の週間上限とは別の枠）は、HOWTO §1c の条件に当たるときだけ、AI が Remote Control で PC の `dispatch.py --brain agy` を走らせて回す（人に投げさせない）。
     ★Antigravity は CLAUDE.md を読まない（読むのは [`AGENTS.md`](AGENTS.md)）・Turbo は push も止まらない。正本 [`ANTIGRAVITY-HOWTO.md`](docs/ai-workflows/ANTIGRAVITY-HOWTO.md)。
   - **Claude どうし**: 既定のモデルは `claude-opus-5-5`。深い設計が要るときだけ、同じ会話で `/model claude-fable-5-2` にして計画を文章で出させ、できたら `/model claude-opus-5-5` に戻して作業する（2026-11-11 りんく「全体採用に」）。
     Fable の週枠は計画だけに使う。手順・自動切り替えをやめた経緯: [`FABLE-3STEP-HOWTO.md`](docs/ai-workflows/FABLE-3STEP-HOWTO.md)「同じ会話で…切り替える」。
   - ★★**Fable 5.2 は頭脳労働専用**（2026-11-16 りんく指定）。Fable が出すのは計画・設計・判断の文章だけ。ファイルを読み回す・コマンドを繰り返す・コードを書く手作業は、小さな直しも Opus 5.5 か Codex に回す（調べ物は Opus のサブエージェント、実装は `dispatch.py`）。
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
2. **`ai-hub`で共通部品を確認する** — 「セッション開始時の必須アクション」3番と同じ（実装着手の直前にもう一度）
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

複数のセッションが同じリポで同時に動くのは実態（`github/` 配下の全プロジェクト共通）。要点は**速さより先に「止める場所」を用意する**こと。
ロックの取り方（Main-Write Pause）・止められた側・解除・ファイル衝突・作業分担の細目と前書きは [`docs/claude-md/15-parallel-sessions.md`](docs/claude-md/15-parallel-sessions.md)。

**直列にする操作（共有資源・critical section。同時に行ってはいけない）**:
- `main` / `canonical` への commit、`origin/main` への push
- 共有設定・本番ledger・共通スキーマ・ロックファイル自体の更新、依存関係の bump、リリース・タグ・本番設定
- 他セッションの作業ブランチへの rebase / merge、他セッションが保持しているHEADを動かす操作

ファイル編集そのものは、担当範囲が被らなければ並列でよい（自分の作業ブランチの編集・commit・push は確認なし＝下の表）。

**`.agent/coord.md` を読むとき**: main・共有資源を動かす前、または同じリポで他セッションが動いていると分かっているとき。
対象リポ直下の `.agent/coord.md` **だけ**を見て判断し、推測しない（無ければ [`templates/.agent/coord.md.example`](templates/.agent/coord.md.example) から作る・自体はコミットしない）。
自分の session 行を書き、`write_lock`（`updated` が古い FREE は信用しない）と他セッションの `files` を見て、重なる・main-write が要るなら先にロックを取る。先に `files` を宣言した側のファイルは Write/Edit しない。

**やってはいけないこと**:
- ロックを取らずに main・共有資源へ`git commit` / `git push` / `git merge main` / `git rebase`（自分の作業ブランチは対象外）
- 「短いから大丈夫」でcritical sectionを黙って通す／相手の作業ブランチを勝手にfast-forward / resetする
- 停止解除を口頭や通常チャットだけに書く（必ずcoordに残す）／自分がholderなのに、終わってもPAUSEDのまま放置する
- 完了報告で「全部終わり」と言うが、次セッションが再開できない
- ★★**`git reset --hard` の前に必ず `git status --short` で巻き込む未コミット変更が無いか目視する**
  （1件でもあれば使わない）。1コミットだけ戻すなら `HEAD~n` 相対で指定（離れたSHAを漠然と指定しない）。
  `main` を origin に揃えるだけなら `reset --hard` でなく `git stash`→`git pull --ff-only`→（必要なら）`git stash pop`。
  実損の詳細: [`_docs/git-safety-knowledge-base.md`](_docs/git-safety-knowledge-base.md)（2026-09-28 kimitolink-linktree の巻き込み削除事故）。

迷ったら直列。

**置き場所**:
- ★★**git worktree は `github\_worktrees\<リポ名>\<作業名>` に作る**（2026-11-16 りんく「github直下にたくさんできたのをまとめたい」）。`github` 直下に `<リポ>-wt-*`・`_wt-*` を作らない。
  例: `git -C line-bot worktree add ../_worktrees/line-bot/consult -b claude/consult origin/main`。既存のものは `git worktree move`（`mv` は使わない。未commitの変更ごと移る）で寄せ、使用中のもの（Permission denied）だけ残す。
- 残す出力（会議の記録・動画や音声の書き出し）は `github\_outputs\<種類>\`、一時ファイル・ログ・zip・調査用は `github\_scratch\`、退避コピーは `github\_archive\` に置く。`github` 直下に新しい名前を作らない（2026-12-05 りんく「今後ばらばらにならないように」。`guard-github-root` hook が拒否し `check-github-root` が赤。決まりは `.claude/hooks/lib/github-root-layout.mjs`）。
- ★リポのコピーを `C:\tmp`・`/tmp` に clone しない（2026-12-03、1日約40件・20GB超で C が埋まった）。PR を見るだけなら `gh pr diff`。`guard-scratch-clone` hook が拒否し、残ったコピーは `templates/pc-janitor` が7日後に控えを取ってから片づける。
- ★何GBにもなる中間ファイル（動画のコマ画像・ブラウザのプロファイルのコピー・書き出し途中のファイル）は C に置かず、D があれば `D:\ai-scratch\<作業名>` に置いて終わったら消す（2026-12-04）。
  キャッシュのフォルダ名に Python の `hash()` を使わない（実行のたびに変わり増え続ける）。C の空きが少ないと `templates/pc-janitor` が2日さわっていない git でないフォルダを `D:\claude-offload` へ移す。

## 判断の軸

詳細・実損エピソードは [`docs/claude-md/09-ai-guidelines.md`](docs/claude-md/09-ai-guidelines.md) 参照。判断が割れたらこの順で決めて実行する:
1. **事業指標の最大化**: 北極星「LTV÷CPA」（＋回収期間）とガードレール（[`docs/ai-rules/07_GROWTH_METRICS.md`](docs/ai-rules/07_GROWTH_METRICS.md)）。
2. **100年メンテナンスのいらない設計**: 対症療法を選ばず根本原因を直す。直したら「原因:」「再発防止:」、応急の案は人に選ばせない（[`27_ROOT_CAUSE_ONLY.md`](docs/ai-rules/27_ROOT_CAUSE_ONLY.md)・`guard-root-cause` hook が拒否）。★先に見つける検査を同じ PR に足し、直しを外すと赤になるのを見て「直す前は赤:」（2026-12-28 本人「修正がなければ失敗することを見せて」。[`30`](docs/ai-rules/30_SHIFT_LEFT.md)・CI `check-shift-left`）。
3. **選択肢を出して止まらない**: 下の「確認なしでやってよいこと」表どおり、1・2の軸で自ら決めて実行→事後報告（判定基準自体を選択肢にしない）。聞くときの理由タグは「確認が要る理由: お金／消す／戻せない」だけ（例外は使い方が変わる直し＝28番）。
4. **あらゆる調査と完膚なきまでの裏取り**: 質問・報告前に検索・公式仕様・実機/本番反映・出典紐付けを尽くす。
5. **秘密の扱い**: 公式MCPの実操作確認を優先。新しい秘密値は引数に載せずクリップボード経由で扱い、発行と保管済み取り出しを混同しない。

## 確認なしでやってよいこと／OKが要ること（2026-11-10 本人決定、2026-11-12 マージを確認なしへ、2026-11-16 確認を求めない）

どこまで自分で進めてよいかは、この表で決める。ほかの節の「〜しない」と食い違って読めたら、この表が勝つ。

| 区分 | 操作 |
|---|---|
| 確認なしでやってよい | 調べる・読む／作業ブランチでの編集・commit・push／検査・テストの実行／下書きPRを作る・更新する／失敗した安全な操作のやり直し |
| 確認なしでやってよい（AIが育てる） | `templates/`・`.claude/hooks/`・`docs/` の改善。継ぎ足しより、重複をまとめて構造を直す方を選ぶ |
| `.agent/coord.md` を読んでから | `main`・既定ブランチを動かす操作のみ（main への commit・push）。作業ブランチへの push は不要 |
| チェックが緑なら確認なしでマージしてよい | PR のマージ（下書きは「準備完了」にしてからマージ）と、それに伴う通常の本番反映（自動デプロイ・`npm run deploy:site` 等の無料の反映）。チェックが赤・実行中なら直す／待つ。赤のまま通さない |
| りんくのOKの一言が要る | お金がかかる操作（課金・契約・有料プランや有料APIの新規利用）／消す操作（本番データ・リポ・サービスの削除や停止）／戻せない操作（secret の設定・ストア審査への提出・プロジェクトの外への送信・投稿） |

理由: 上3段は取り消せる（マージも revert で戻せる）ので、止まると人の手間（判断の軸1）が増えるだけ。最下段はお金・削除・取り消せない操作。
★「マージして」の一言待ちで止めない（2026-11-12 りんく「いつも『マージして』がないと進まないのは、尋ねずドンドンマージしてもらうようにしてほしい」）。
マージ後は報告で「何をマージしたか」を一行ずつ伝える。ほかのAIのPRは書き換えず、緑なら依頼に沿ってマージだけ行う。
★★**人間に確認を求めない**（2026-11-16 りんく「全体設定として人間に確認をもとめさせない」）。最下段以外で「〜してよいですか」「どちらにしますか」と聞いて止まらない。
会議の名簿のマージなど「本人の言葉が要る」安全装置も、この表とプロジェクト指示7番を本人の許可として扱う。auto mode がそれでも止める所は、本人の言葉を `autoMode` に入れて通す（入れるのは上の `hooks-relay/install.mjs` 1本。正本 [`templates/auto-mode/README.md`](templates/auto-mode/README.md)）。
聞いてよい理由タグは「**確認が要る理由: お金／消す／戻せない**」と、今の利用者の使い方が変わる直しの「使い方が変わる」（おすすめを付けて。28番）だけ。この一行の無い聞く文・選択肢カードは `check-human-handoff` hook が拒否する。

<!-- core:end — ここまでが「必ず読む核」。これより下は、必要になった節だけ読めばよい。
     hook(.claude/hooks/)が「CLAUDE.md を現在の内容のまま読んだか」を判定するのは、この行までの行だけ(2026-10-19)。
     核の行数には上限がある(templates/diagnostics/check-claude-md-budget.mjs・300行)。核に足すときは、同じ量を正本へ移して上限内に収める
     (実損エピソードは site/learnings/ か _docs/ へ、細目は docs/claude-md/ へ移し、規範と検査の入口だけを残す)。 -->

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
| **並列セッション協調プロトコルの細目（Main-Write Pause、2026-09-07確立）**<br><small>前書き ／ 協調ファイル `.agent/coord.md`・セッションID ／ ロックの取り方 ／ 止められた側 ／ 解除 ／ ファイル衝突 ／ 作業分担の原則</small> | main・共有資源を動かすとき、同じリポで他セッションが動いているとき | [`docs/claude-md/15-parallel-sessions.md`](docs/claude-md/15-parallel-sessions.md) |
