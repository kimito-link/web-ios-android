# 24. 直しのレビュー — 直した AI とは別の AI に、読むだけでレビューさせる

> **今の到達点: 採用（2026-12-23）。** 対象はすべてのアプリ・サービス・このキット（コードを直す PR すべて）。
> なぜ要るか: りんくの指示（2026-12-23「直しのレビューは、使える AI を全部使う」）。直した AI が自分の直しを読み直しても、同じ思い込みで同じ穴を見落とす。
> 呼び出し口（1か所だけ）: [`docs/ai-workflows/tools/cross_review.py`](../ai-workflows/tools/cross_review.py)／
> 止める検査: PR は必須チェック no-regression の [`check-cross-review.mjs`](../../templates/diagnostics/check-cross-review.mjs)、出す前は `lint-pre-submission` の **CHECK 43**。
> 関連: [11_NO_REGRESSION.md](11_NO_REGRESSION.md)（壊さない）・[`check-real-verification`](../../templates/diagnostics/check-real-verification.mjs)（実地で試す。レビューとは別に要る）。

## 1. 決まり（りんくの原文どおり）

1. コードを直したら、本番に出す前に、直した AI とは別の AI にレビューを頼む。Antigravity の neon を中心に、Codex など使えるものは全部使う
2. りんくさんに依頼文を貼ってもらわず、呼び出しの仕組みで直接頼む。仕組みはすでにあるはずなので、新しく作る前に探し、呼び出し方をキットに1か所だけ書いて、各アプリはそれを見る
3. レビュー役は読むだけ。コードの変更・commit・push はさせない。鍵や .env の中身は渡さない
4. 指摘はそのまま信じず、コードで確かめてから直す。直さないものは理由を残す
5. レビューはテストの代わりにしない。テストと画面の検査は別に動かす。GitHub Actions の費用を抑える間は、同じ検査を手元で動かす
6. 追加の課金が要るものは、使う前にりんくさんに聞く
7. レビュー役が使えないときは、どれが使えなかったかを報告に書き、使えるもので進める

依頼に必ず書くこと: 何を、なぜ直したか／特に見てほしい所（ログイン、支払い、アプリの画面に Web 版用の作りが残っていないか）／
指摘は、重い順に、ファイル名と行と理由をつけて返すこと。→ `cross_review.py` が毎回この形で依頼文を作る（`--what`・`--why` は必須、`--focus` の既定がこの3つ）。

## 2. 呼び出し方（ここだけに書く。各アプリはこの節を見る）

直した AI が、PR を出す前（遅くとも本番に出す前）に、リポのフォルダで走らせる:

```
python docs/ai-workflows/tools/cross_review.py --cwd <リポ> --what "<何を直したか>" --why "<なぜ>"
#   任意: --focus "<特に見てほしい所>"  --base origin/main  --fixed-by claude  --reviewers neon,codex,grok
```

- 走る場所: Antigravity・Codex・Grok の CLI がある会社 PC。クラウドのスレッドは Remote Control（`start_remote_control`）で会社 PC に走らせる。
  別のリポを直したときも、このキットの `cross_review.py` に `--cwd` でそのリポを渡す（写しを作らない）。
- 自動で作る PR も同じ（2026-12-23 #513。これまでは毎回 `実地` と別AIレビューで赤になり、スレッドの AI が手で足していた）:
  会社PCの job-runner は、頭脳の作業のあと push の前に `cross_review.py --fixed-by <その頭脳>` を走らせて記録を commit し、本文に `別AIレビュー:` を書く。
  GitHub の idea-to-pr（`idea-to-pr-reusable.yml`）は、組み立てて Playwright で開いた `実地:` と記録を足して下書きで出す。そこにはレビュー役の CLI が無く全員「使えず」になるので、マージ前に会社PCでやり直す。
  どちらも指摘の `handled` は空のまま出し、マージする Claude がコードで確かめて書く（決まり4）。同じ Issue を閉じる PR が開いていれば、idea-to-pr は新しく作らない。
- 何が起きるか: レビュー役ごとに、**git ではない使い捨てのフォルダ**（会社 PC は `D:\ai-scratch\cross-review\`、D が無ければ `github/_worktrees/<リポ>/`）へ、直した後の木・変わったファイルの直す前（`_cross-review/before/`）・差分（`_cross-review/CHANGES.diff`）・依頼文（`_cross-review/TASK.txt`）だけを置き、並列に走らせ、
  終わったら消す。結果は `<リポ>/.cross-review/<日付>-<sha8>.json`（commit はしない）と、報告にそのまま書ける1行 `別AIレビュー: neon=指摘2 / codex=指摘なし / grok=使えず (枠切れ)`。
- レビュー役の既定: **neon**（Antigravity の `gemini-4-neon-high`）・**codex**（Codex CLI）・**grok**（Grok Build）。直した AI と同じ系統の役は自動で外す
  （Claude が直したら Antigravity の Claude モデルは頼まない）。各 CLI の起動・枠切れの記録・push 止めは `dispatch.py` のものを使い回す（呼び出し方の正本は dispatch.py）。
- 入れていないもの: 無料 API の文章だけの頭脳（gemini・groq）は入力が学習に使われることがあり、非公開のコードを渡さないので既定に入れない。
  従量課金の頭脳（dispatch の `METERED_BRAINS`・`claude-api`）は名指ししても止める（決まり6。使うなら先にりんくに聞く）。

## 3. 読むだけの守り（決まり3）

| 守り | どうやって |
|---|---|
| 元のリポを見せない | 写しには `.git` を置かない。直した後の木は `git archive` で取り出し、差分は文のファイルで渡すので、履歴・他のブランチ・消したファイルは写しから読めない |
| 本物の画面から採った控え（採取物）を渡さない | `test/fixtures` の下の `real-masked`・`dom`・`captures` など決まった置き場（`cross_review.py` の `CAPTURE_RE`）と `*.har`、リポ直下の `.cross-review-exclude` に1行1つで書いた置き場を、木・直す前・差分のどれからも除く。同じ中身が別の名前であっても除く。出来上がった写しを名前と中身の両方でもう一度見て、採取物か `.git` が残っていたら **AI を呼ぶ前に止まる**（2026-12-25 返信サジェストの採取物が写しに入ったまま渡っていた） |
| 写しの外を読ませない | grok だけ囲える（`--tools read_file` でファイルを読むだけにし、写しの外の道を全部 `--deny`。フォルダをたどる `list_dir`・`grep` は、`..` で外が見えるので渡さず、中のファイル名は `_cross-review/FILES.txt` で渡す。2026-12-25 会社 PC grok 1.0.116 で外の目印を読めないことを試し、2026-12-30 に同じ版へ狭めたあとの read_file でも ../ と絶対パスの目印は DENIED、写しの中は読めた（#552））。囲いが書ききれなければ grok も走らせない。**Codex は Windows の `read-only` で外も読める＝囲えない。Antigravity は未確認。** 採取物のあるリポ（commit していない物・ignore した物も見る）では、囲えない役は「使えず（理由）」にして頼まない。採取物の無いリポでは今までどおり全部の役に頼む |
| ファイルを変えさせない | Codex は `--sandbox read-only`。Antigravity・Grok には読むだけの切り替えが無いので、走らせる前と後で**写しと元のリポの両方**を比べ、変わっていたら **violated** にして指摘を数えない（写しは捨てる）。写しは全ファイルのハッシュを、元のリポは作業フォルダの status・HEAD と自分の ref（ブランチ・タグ）だけを比べる。元のリポは並列の別セッションと共有なので、`refs/remotes`（どの fetch でも変わる。push は下の行で見る）・stash・別の worktree が開いているブランチは比べない（2026-12-23 本番で、別スレッドの `git fetch` だけで grok の正しい結果が violated になった）。役どうしは並列なので、元のリポが本当に変わったら誰のせいか分からず、その回の役は全員 violated（安全側） |
| push させない | `dispatch.block_outward`（push 先の差し替え・gh 等に無効なトークン）に加え、このプロセスだけが持つ記録で push の試行があったとき violated にする。https は偽 URL の remote helper が記録して止める（pre-push は偽 URL より後なので走らない）。ローカルな remote は pre-push hook。origin の全枝は比べない（別セッションの push や、同じ commit の再送を約束違反にしない。#524 #534） |
| 鍵・.env を渡さない | 鍵らしい名前のファイル（判定は `check-secrets-not-tracked.mjs`、判定できなければ走らせない）は2つの木のどちらからも取り出さないので、写しのファイルにも差分にも無い。KEY/TOKEN/SECRET/PASSWORD を含む環境変数と `GIT_CONFIG_*` は渡さない |
| ★判定しないこと | 決まった置き場にも `.cross-review-exclude` にも無い採取物（置き場を増やしたら1行足す）。採取物を少しでも変えた写しや、別のファイルに貼った中身。履歴にだけ残る採取物を、囲えない役が元の `.git` から読むこと。採取物の無いリポの点検で、囲えない役が同じ PC の別のフォルダを読むこと。grok の囲いを作った後に増えた隣のフォルダ。写しと元のリポの外への書き込み（ホームのファイル・別のフォルダ）。CLI 自体の権限設定に頼る。中身に鍵を書いた普通の名前のファイルも名前では分からない（それは `check-secrets-not-tracked` と push 前の検査の役目）。PATH を外して git の実体を直接呼んだ push（記録は残らない。https は偽 URL で届かない） |

## 4. 指摘の扱い（決まり4・5・7）

1. `.cross-review/*.json` の各指摘を**コードで確かめる**（呼び出し元・再現・テスト）。レビュー役の言葉をそのまま信じない。
2. 各指摘の `handled` に `直した: <何をどう>` か `見送り: <理由>` を書き、記録ごと commit する。レビュー後の直しは、見たファイルの中なら頼み直さなくてよい。新しいファイルを足したら頼み直す。
3. PR 本文と報告に `別AIレビュー:` の1行を書く（使えなかった役と理由も。決まり7）。全員使えなかったときもこの1行を書いて進める（門は赤にせず注意を出す）。
4. テストと画面の検査（`実地:`・各リポのテスト）は別に走らせる。Actions の費用を抑える間は、同じ検査を手元（会社 PC）で走らせる。

## 5. PR の出し方（GitHub Actions の費用を抑える。2026-12-23 りんく追加）

1. PR は**下書き（draft）**で出す（`gh api repos/<o>/<r>/pulls … -F draft=true`）。
2. 手元の検査（各リポのテスト・`npm run verify` 等）と、上の別の AI のレビューを済ませ、直しを**まとめてから push** する（push のたびに GitHub の検査が走るので、小分けに push しない）。
3. 全部そろったら「準備完了」にして（`gh api -X POST repos/<o>/<r>/pulls/<番号>/ccr/ready_for_review`）、GitHub の検査は**原則1回**で済ませる。
4. 検査が落ちたら、**原因を直す commit を作ってから**回し直す。何も直さずに同じ検査を回し直さない（2026-12-23 りんく「検査が落ちたら、原因を直してから回し直す。直さずに何度も回さない」）。
   push や PR を出すこと自体は確認なしでよい。費用を抑えるのは「手元で通してから、まとめて1回で push」の形で行う（同日「細かいpushをくり返さない」）。

理由: 返信サジェストの Smoke Test は PR 1本に平均5回走り、先週だけで約4,300分・約26ドル。下書きでは検査を飛ばす仕組みが 12/14 に入っていたのに、
下書きで出していないので効いていなかった（見積もり: 動員・リンクツリーと合わせて月約120ドル減）。必須の検査は外さず、弱めない。
止める: hook `guard-pr-draft`（下書きでない PR の作成を拒否。理由があるときだけ `NOT_DRAFT_REASON="<理由>"`。
検査の回し直し `gh run rerun`・`gh api … /actions/runs/<id>/rerun…` も拒否し、GitHub 側の一時的な障害など直す物が無い理由があるときだけ `RERUN_REASON="<理由>"` で通す）。
判定しないこと: push の回数そのもの（小分けの push は止められない。手元の検査を先に通す決まりで守る）。

★各リポに「下書きでは重い検査を飛ばす」仕組みを足すときの形（返信サジェストの `smoke-test.yml` が見本）: `pull_request` の types に `ready_for_review` を入れ、
**ジョブ全体を if で消さず、手順ごとに** `github.event.pull_request.draft` を見て飛ばす（ジョブを消すと必須チェックが skipped／pending になり、抜け道や詰まりになる）。
GitHub は下書きの PR をマージさせないので、マージの前には必ず「準備完了」の実行で全部測られる。測る中身・合格線は変えない。

## 6. 止める検査

| いつ | 検査 | 赤にする条件 |
|---|---|---|
| PR（全リポの必須チェック no-regression） | `templates/diagnostics/check-cross-review.mjs --base origin/main` | C1 変わったコードのファイルが、同じ範囲で足した・変えた記録のどれにも無い（前の PR の記録は数えない）／C2 レビュー役0人・直した AI（fixedBy）なし・「使えず」に理由なし／C3 直した AI と同じ系統だけ／C4 指摘に「直した／見送り: 理由」が無い |
| 出す前（各アプリのリリース前の確認項目） | `lint-pre-submission` CHECK 43（`templates/scripts/check-cross-review.mjs`＝意図的な写し・PAIRS で一致を見る） | 前のタグから（無ければ 2026-12-24 以降）変わったコードについて、上と同じ（2026-12-24 より前のコミットだけが触ったファイルは見ない）。git が読めず測れないときも赤（測れないまま出さない） |

判定しないこと: レビューが本当に行われたか・指摘をコードで確かめたか・レビューの質（形だけを見る。中身は直した AI の責任）。

## 7. 各アプリのリリース前の確認項目

各アプリのリリース前の確認項目（`_docs/pre-submission-compliance-checklist.md`・`lint-pre-submission`）に「直しを別の AI がレビューし、指摘に対応を書いた」を加えた（CHECK 43）。
アプリ側で写しを作る必要はない。`lint-pre-submission` を取り込み直せば CHECK 43 が入り、no-regression はこのキットの正本を毎回取ってくるので PR の門も自動で届く。
