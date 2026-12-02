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
`VERCEL_PROJECT_ID`（無ければ `VERCEL_PROJECT_PRODUCTION_URL`）がどれとも違うプロジェクトは、本番もプレビューも省く（理由 `duplicate project`）。どちらも取れなければ判断せず作る。

★ブランチの最初のデプロイでは Vercel が前回の SHA を渡さない（docs: "It's empty on a branch's first deployment"）。
そのときは本番ブランチ（`main`/`master`。浅い clone で無ければ `git fetch --depth=1` で先頭だけ取る）との差分で決める。
Vercel の clone には本番ブランチが無く fetch も通らないことが多い。そのときは HEAD から1本目の親をたどり、
**本番に入ったとわかる最初の commit**（committer が `noreply@github.com` で、件名が `… (#123)` か `Merge pull request #123 …`）との差分で決める。
それも無いときだけ、浅い clone の一番古い commit と比べる（本番側の他人の変更まで入るので作る側に倒れやすい。Issue #270）。
2026-10-25〜11-24 の実測でプレビューの3〜6割がブランチの最初のデプロイだったため、ここを比べないと省けない。
ログの `[...]` に何と比べたかが出る（`first deploy of branch, vs origin/main (fetched) merge-base`・`vs last merged commit abc1234 (1 branch commits above it)` など）。

## 何を省くか

| 場合 | 本番 | プレビュー |
|---|---|---|
| 見張るパス（引数）が1つも変わっていない | 省く | 省く |
| 引数なしで、変わったのが docs だけ（直下の `*.md`・`docs/`・`_docs/`・`.github/`・`.claude/`・`.agent/`） | 省く | 省く |
| `dependabot/`・`renovate/` のブランチ | 作る | 省く |
| 最後のコミットが14日より古いブランチ | 作る | 省く |
| `vercel.json` か、この判定そのものが変わった | 作る | 作る |
| ブランチの最初のデプロイ（前回の SHA が空） | — | 本番ブランチとの差分で上の行と同じに決める |
| 比べる相手が見つからない・git が使えない | 作る | 作る |

「省く」は Vercel 上で `Canceled (Ignored Build Step)` と出るだけで、前の本番はそのまま残る。

## 確かめ方

```
node templates/vercel/vercel-ignore-build.mjs --selftest          # 判定の自己点検
node templates/diagnostics/check-vercel-build-skip.mjs <リポ>      # vercel.json に入っているか（diagnostics/run.mjs からも走る）
VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=claude/x VERCEL_GIT_PREVIOUS_SHA=<前のSHA> node scripts/vercel-ignore-build.mjs site/
```
