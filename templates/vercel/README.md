# templates/vercel — Vercel のビルド代を「要るビルドだけ」にする金型

正本のルール: [`docs/ai-rules/16_VERCEL_BUILD_COST.md`](../../docs/ai-rules/16_VERCEL_BUILD_COST.md)

## 入れ方（AI がやる。各リポ 2 手）

1. このフォルダの `vercel-ignore-build.mjs` を、そのリポの `scripts/vercel-ignore-build.mjs` に写す（中身は変えない。直すときはこの正本を直して写し直す）。
2. `vercel.json` に `ignoreCommand` を足す。

| リポの形 | `ignoreCommand` |
|---|---|
| サイトだけのリポ | `node scripts/vercel-ignore-build.mjs` |
| 拡張・アプリと LP が同居（LP は `site/` など） | `node scripts/vercel-ignore-build.mjs site/ package.json` ← サイトに効くパスを並べる |
| Vercel の Root Directory を `site` などにしている | `node ../scripts/vercel-ignore-build.mjs`（引数を省くと Root Directory を見張る） |

`vercel.json` を Root Directory の中に置いている場合、スクリプトのパスはそこからの相対になる（`../scripts/...`）。
見張るパス（引数）は**いつもリポ直下から**書く（`git diff --name-only` がリポ直下からのパスを返すため）。
本番ブランチが `main`・`master` 以外なら `--base=<ブランチ名>` を足す（ブランチの最初のデプロイで比べる相手）。
同じリポ・同じブランチが2つ以上の Vercel プロジェクトにつながっているなら `--only-project=<正本の prj_ID>`（カンマ区切り・本番ドメインも可）を足す。
見張るパスの中でも「版上げで書き換わるだけの生成物」「サイトに入らないソース」のように、変わってもサイトが変わらないファイルがあるリポは
`--filter=scripts/<リポ固有>.mjs` を足す。そのモジュールの `filterChanged(changed, { env, ref, base, git })` が残すファイルの配列を返す
（`vercel.json` とこの判定は外しても戻る。読み込めない・投げたときはフィルタを使わず多めに作る）。金型そのものはリポごとに変えない。
プレビューは既定で**頼まれたときだけ**作る（2026-12-05 から既定。それまでは `--preview=on-request` を足したリポだけで、足していない古い写しがプレビューを毎回作りビルド代の大半になっていた。古い写しは `check-vercel-build-skip.mjs` が赤にする）。毎回プレビューが要るリポだけ `--preview=always` を足す（`--preview=on-request` は既定と同じ）。頼む方法は（コミットメッセージに `[preview]`／ブランチ名が `preview/` で始まる／`vercel.json` かこの判定が変わった）。本番は今までどおり見張るパスで決める（2026-12-02: 11/24〜12/2 のプレビュー約790回の大半が AI の作業ブランチで、ビルド代の主因だった）。
`VERCEL_PROJECT_ID`（無ければ `VERCEL_PROJECT_PRODUCTION_URL`）がどれとも違うプロジェクトは、本番もプレビューも省く（理由 `duplicate project`）。どちらも取れなければ判断せず作る。

★ブランチの最初のデプロイでは Vercel が前回の SHA を渡さない（docs: "It's empty on a branch's first deployment"）。
そのときは本番ブランチ（`main`/`master`。浅い clone で無ければ `git fetch --depth=1` で先頭だけ取る）との差分で決める。
2026-10-25〜11-24 の実測でプレビューの3〜6割がブランチの最初のデプロイだったため、ここを比べないと省けない。
ログの `[...]` に何と比べたかが出る（`first deploy of branch, vs origin/main (fetched) merge-base` など）。
本番ブランチが取れないとき（Vercel の clone は origin が無く fetch が失敗することがある）は、浅い clone の中を HEAD から first-parent でさかのぼり、
GitHub でマージされた PR の commit（committer が `noreply@github.com`・件名の末尾が `(#123)`）を比べる相手にする（ログは `last merged PR commit in shallow clone`）。
それも無いときだけ一番古い commit と比べる（多めに作る側）。2026-12-02 に一番古い commit と比べていたため、追憶 i5pp のブランチ最初のビルド 46 件中 15 件が作らなくてよいビルドだった。
実リポのブランチで確かめた結果: 追憶 34 本・返信サジェスト 58 本で、選んだ commit は全部本番の祖先（merge-base と同じか、それより古い＝省きすぎない側）。

## 何を省くか

| 場合 | 本番 | プレビュー |
|---|---|---|
| 見張るパス（引数）が1つも変わっていない | 省く | 省く |
| 引数なしで、変わったのが docs だけ（直下の `*.md`・`docs/`・`_docs/`・`.github/`・`.claude/`・`.agent/`） | 省く | 省く |
| `dependabot/`・`renovate/` のブランチ | 作る | 省く |
| 最後のコミットが14日より古いブランチ | 作る | 省く |
| `vercel.json` か、この判定そのものが変わった | 作る | 作る |
| ブランチの最初のデプロイ（前回の SHA が空） | — | 本番ブランチとの差分で上の行と同じに決める |
| 前回の SHA は来たが、浅い clone の中に無い | 作る | 作る |
| 比べる相手が見つからない・git が使えない | 作る | 作る |

「省く」は Vercel 上で `Canceled (Ignored Build Step)` と出るだけで、前の本番はそのまま残る。

★「作る」に倒れたとき、ログの理由は3つに分かれる（2026-11-24、#196）:
`no previous deploy sha`（Vercel が渡していない）／`previous deploy sha <7桁> is not in the clone`（渡されたが深さ10の clone の外。
本番を省いた後や merge commit で大きく進んだ後に起きる。origin が無いので取りにも行けない）／`git diff ... failed`。
続く `[vercel-ignore-build] facts: ...` 行（`previous_sha`・`commits_in_clone`・`head_parents` 等）で原因を追う。
以前は2つ目も1つ目と同じ文で出ていたので、古いログの「no previous deploy sha」は「来ていない」とは限らない。

## 確かめ方

```
node templates/vercel/vercel-ignore-build.mjs --selftest          # 判定の自己点検
node templates/diagnostics/check-vercel-build-skip.mjs <リポ>      # vercel.json に入っているか（diagnostics/run.mjs からも走る）
VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=claude/x VERCEL_GIT_PREVIOUS_SHA=<前のSHA> node scripts/vercel-ignore-build.mjs site/
```
