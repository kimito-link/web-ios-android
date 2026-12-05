# 20. 開いたままの PR を片づける（pr-sweep、2026-12-05・Issue #355）

## なぜ

2026-12-05 に数えたら、組織で開いている PR が245本・うち下書き32本だった。「確認待ち」「りんくの確認後にマージ」と書いたまま
2〜8週間たったものがある（reviewcheck.jp #44、malwarecheck.site #240、linebot #32・#227・#202、web-health-check-app #190 など）。
今の決まりは「緑なら尋ねずマージ」（CLAUDE.md 核の表）と「確かめも人に頼まない」（08 §2 の4）なので、待つ理由がもう無いものが多い。

## 決まり

1. **AI が1本ずつ目で見ない。まず `pr-sweep.mjs` で分ける。**

   ```
   node templates/scripts/pr-sweep.mjs --json sweep.json --md sweep.md
   ```

   開いた PR を全部読み、次のどれかに入れて表にする（分け方の正本は [`templates/scripts/lib/pr-sweep-core.mjs`](../../templates/scripts/lib/pr-sweep-core.mjs)）。
   上から順に当てはめる。

   | 分け | 当たる PR | すること |
   |---|---|---|
   | りんくの一言待ち | マージするとストア提出・課金・削除が走る（提出の workflow・`fastlane/`・`eas.json`・消す migration・そういうラベル・本文の「確認が要る理由:」）／人が作った PR | 触らない。一覧に出すだけ |
   | 古くなった | リポがアーカイブ済み／PR の commit が全部 main にもう入っている／60日動きなし | 理由をコメントに書いて閉じる。**ブランチは消さない** |
   | 直す | チェックが赤／main と衝突／GitHub がマージを止めている（必須チェックの結果が無い・main に遅れ） | 直す（止められているだけなら main を取り込む）。ほかの AI の PR は書き換えず、直す PR を別に出す |
   | 待つ | チェック実行中／衝突の判定がまだ | 次の回で分け直す |
   | 確かめてから入れる | 本文が「見た目・実機・画面」の確認待ち／チェックが1本も無い | Playwright・Appium・`npm run verify:extension` で AI が確かめ、証拠を PR に貼ってから入れる |
   | 入れる | AI の PR（ほかの AI の下書きを含む）で、チェックが緑・main と衝突なし | マージする（下書きは準備完了にしてから）。ほかの AI の PR は書き換えず、マージだけ |

   AI の PR かどうかは、作者がボットか・ブランチ名（`claude/`・`codex/`・`cursor/`・`agy/` など）か・AI が push に使うアカウント（`kimito-link`）かで見る。
   足すときは環境変数 `PR_SWEEP_AI_ACCOUNTS`。

2. **依存の更新 PR はリポごとに1本へまとめる。** 金型 [`templates/dependabot/dependabot.yml`](../../templates/dependabot/dependabot.yml)（`groups`）を
   そのリポの `.github/dependabot.yml` に写す。`pr-sweep` が「依存ボットの PR が2本以上あるリポ」を表の最後に出すので、そこから順に写す。
   PR が減るほど Vercel のプレビュー代と Actions の分数も減る（[`16_VERCEL_BUILD_COST.md`](16_VERCEL_BUILD_COST.md)）。

3. **「状態: 確認待ち」と書けるのは、お金・消す・戻せないのときだけ。** そのときは本文に「確認が要る理由: <お金／消す／戻せない のどれか・何を>」を書く。
   タグの見方は `check-human-handoff` hook と同じ（正本は `.claude/hooks/check-human-handoff.mjs` の `CONFIRM_REASON_RE` を import している）。
   タグの無い「状態: 確認待ち」は `pr-sweep` が赤にする。

## 担当

- 道具の手直しは合否が機械で出るので `dispatch.py --brain auto --verify "npx --yes vitest@5.1.2 run templates/scripts/lib/pr-sweep-core.test.mjs"`。
- 分けた後のマージと確かめは、対象リポを付けたスレッドの Claude Opus 5.5。

## 止める検査

- 週1の見回り [`pr-sweep-watch.yml`](../../templates/pr-sweep/pr-sweep-watch.yml) が表を Issue #355 にコメントし、
  「30日より古い開いた PR」の本数が前の回より増えた、または理由なしの「確認待ち」があれば赤にする。
  ★いまは `templates/pr-sweep/` に置いてあるだけ。Issue から動く Actions のトークンは workflow ファイルを書けない（`workflows` 権限が無い）ので、
  `workflows` 権限のある AI のセッション（りんくの PC の Claude など）が `git mv templates/pr-sweep/pr-sweep-watch.yml .github/workflows/` して PR にする。
  移したら `decisions.json` の `pr-sweep` の `enforcedBy` をその workflow に替える。
- 分け方の単体テスト [`pr-sweep-core.test.mjs`](../../templates/scripts/lib/pr-sweep-core.test.mjs)（緑・赤・衝突・提出が走る の4つの例ほか。CI の vitest が走らせる）。

## 判定しないこと

- 中身が正しいか・本当に要る変更か（マージする Claude が差分を見て決める）。
- スカッシュで別の PR として入った同じ直し（commit が違うので「main にもう入っている」にならない。60日の目安で拾う）。
- マージで何が走るかは、変わるファイルの名前・ラベル・本文の言い回しで見るだけ（workflow の中身は読まない）。
- 見えるのはトークンが読めるリポだけ。Actions の `github.token` では公開リポだけ。組織の非公開リポまで見るには、PR を読める読み取り専用のトークンを
  secret `PR_SWEEP_TOKEN` に入れる（secret の設定は戻せない操作なので、入れるのはりんくの OK の後。入っていなくても公開リポの分は回る）。
