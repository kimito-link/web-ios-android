# 11_NO_REGRESSION — AI の修正で、元々動いていた機能を消さない（全プロジェクト共通）

> **今の到達点: 採用（2026-11-14）。CLAUDE.md 冒頭「★★AIの修正で元々動いていた機能を消さない」の正本。**
> 役割: 「バグを直して」と頼まれた AI が、関係ない機能（ログイン・検索・設定など）を落としたまま出すのを、**人が気づく前に機械で止める**。
> なぜ要るか: 本人指示（2026-11-14 りんく「これがおこらないようにして」「サイト全体で」）。
> 「AI にバグを直してと頼んだら、自信満々で出したコードで、元々動いていた別の機能が3つ消えた（ログイン・検索・設定）」という事故が広く共有された。
> AI は直す対象のファイルを丸ごと書き直しがちで、そのとき関係ない部分を落とす。本人は「直った」の報告しか見ないので、消えたことに気づくのは利用者が先になる。
> 関連: [01_CORE_RULES.md](01_CORE_RULES.md) §2-1（根本原因を直す）／[04_SELF_VERIFICATION.md](04_SELF_VERIFICATION.md)（動かして確かめてから報告）／
> [08_NO_HUMAN_HANDS.md](08_NO_HUMAN_HANDS.md)（人に「動くか見て」と頼まない＝機械が見る）。

## 0. 一言でいうと

**直すのは頼まれた所だけ。消すなら名前を書く。消えたら困る機能は一覧にして、毎回ぜんぶ機械で確かめる。**
文章のルールだけでは、書き直す瞬間の AI には読まれない。だから3か所（書く前・出す前・main に入る前）で機械が止める。

## 1. 決まり（AI がやること）

1. **直す前に、消えたら困る機能を一覧にする。** リポ直下の `features.json`（§3）に、ログイン・検索・設定・決済などの入口を書く。
   無いリポで作業するときは、最初の修正の PR で作る（そのリポの主な画面とボタンを、コードと本番を見て自分で拾う。人に聞かない）。
2. **直す範囲を最小にする。** 頼まれた所だけを変える。ファイルを丸ごと書き直さない。整理・改名・ついでの直しは別の PR に分ける。
3. **消すなら名前を書く。** 頼まれて消すものは、コミットメッセージか PR 本文に1件ずつ書く:
   ```
   消してよい: LoginButton（理由: 新しいログイン画面に置き換えたため）
   ```
   `消してよい:` / `削除OK:` / `Removes:` のどれでもよい。まとめて全部を通す書き方は無い（抜け道になるため）。
4. **テストを消さない・止めない。** 落ちるテストを `.skip` / `.only` / `xit` で黙らせたり消したりしない。テストが正しくて実装が違うなら実装を直す。
   テストの方が古いなら、何が変わったかを PR に書いて、3 と同じく名前を宣言する。
5. **新しい機能を作ったら一覧に足す。** 次の AI がそれを守れるように、`features.json` に入口を足すところまでが作業。
6. **直した後は、一覧とテストを全部通してから報告する。** 「直した所が動いた」だけで「直りました」と言わない。
   `node templates/diagnostics/check-features-alive.mjs .`（本番・プレビューがあれば `--smoke <URL>`）と、そのリポのテスト・E2E を走らせ、結果を報告に書く。

## 2. 機械が止める4か所

| いつ | 何が | 何を見るか | 止め方 |
|---|---|---|---|
| commit・push・PR 作成の直前 | hook [`guard-unrequested-removal.mjs`](../../.claude/hooks/guard-unrequested-removal.mjs)（PreToolUse(Bash)） | 差分から「消えたもの」（下の表）を拾い、コマンドの中のメッセージ・PR 本文と、これまでのコミットメッセージに宣言があるか | **拒否**。消えたものの一覧と直し方を返す |
| PR を開いた・更新した・本文を直した | CI [`no-regression.yml`](../../.github/workflows/no-regression.yml)（他リポへは [`templates/workflows/no-regression.yml`](../../templates/workflows/no-regression.yml)） | 同じ判定を PR 全体に＋`features.json` の目印が全部残っているか | **赤**（チェックが赤の PR はマージしない＝CLAUDE.md の表） |
| PR を開いた・更新した（2026-12-05・#329） | 同じ CI の [`check-gate-bypass.mjs --base`](../../templates/diagnostics/check-gate-bypass.mjs) | 検査を弱める変更: workflow から検査の run を外す・`continue-on-error: true`／`if: false`／検査に `\|\| true` を足す・検査の run をコメントアウト・workflow や check-*/verify-*/テストのファイルを消す・package.json の test/verify/lint/check の script を消す | **赤**（`消してよい: <ファイル名か外した中身>（理由）` で通る。人の承認ラベルは使わない） |
| 週1・手動・本番公開の直後（Vercel など deployment を報告するもの） | 同じ CI | `features.json` の smoke のページが本番で開けるか | **赤**（通知が飛ぶ） |
| PR を開いた・更新した（触った機能だけ）／週1（全部） | 同じ CI の [`check-behavior-kept.mjs`](../../templates/diagnostics/check-behavior-kept.mjs)（§2.5） | `features.json` の `behavior` の probe を直す前と後の木で走らせ、出力が同じか | **赤**（わざとなら `変えてよい: 機能名（理由）`） |
| Web を公開する直前・直後 | [`templates/deploy-guard/`](../../templates/deploy-guard/README.md)・`deploy-cloudflare-pages.mjs` | 直前: 本番の全ページと比べ、ページが無い・中身が大きく減った・「未収集」が出た・id/リンクが消えた。直後: 全ページが成果物と一致し smoke が通るか | **公開しない**／外れたら**直前の本番へ自動で戻す** |

「消えたもの」とみなすもの（[`check-unrequested-removal.mjs`](../../templates/diagnostics/check-unrequested-removal.mjs)）:

| 種類 | 例 |
|---|---|
| コード・画面・テストのファイルが消えた（名前の変更は除く） | `app/settings/page.tsx` |
| テストが消えた／`.skip`・`.only`・`xit` で止めた | `it('ログインできる')` |
| 公開している関数・部品が消え、差分のどこにも出直していない（別ファイルへ移しただけなら通る） | `export function search` |
| 画面の目印が消え、出直していない | `data-testid="login"`・`id="search"`・`href="/settings"`・`path: '/settings'` |
| 大きな削除（1ファイルで80行以上消し、足した行の3倍より多い） | 丸ごと書き直して半分以下になった |
| `features.json` の目印の文字列を含む行が消えた | 何でも |

このリポの過去200件のコミットに当てた実測（2026-11-14）: 引っかかったのは3件で、3件とも本当に消していた（生成物の追跡停止・関数の削除・hook の書き直し）。
ふつうの修正・文書の変更・名前の変更では出ない。

## 2.5 書き換えて壊したものを止める（動きの前後比べ、2026-12-07）

りんく「元から動いていたものを壊すというるーるもやぶっている」。§2 の4か所は「消したか」と「入口の文字が残っているか」しか見ておらず、
§5 の「書き換えて壊したもの」は「テストの仕事」と書いただけで止める物が無かった。

- 実例: 返信サジェストの #647〜#653（2026-11-30、6時間で7件）。どれもチェックは緑のまま、統合チャットと会話一覧が全サービスで壊れ、#656 で丸ごと戻した。
  #762（12/4）も緑のまま 300 件の区切りで発言が消え、#789 で直した。テストは書いた人が思いついた所しか見ないので、思いつかなかった壊れは通る。
- 仕組み: 機能ごとに「決まった入力で動かし、見えたものを JSON で標準出力に出す」probe を `features.json` の `behavior` に書く。
  PR が `covers` のファイルを触ったら、**同じ probe**（後の木のもの）を直す前の木（分かれ目）と後の木で走らせ、出力を比べる。
  - 後で probe が失敗 → 赤。前と出力が違う → 赤（違いの行を出す）。わざと変えたなら PR 本文かコミットに `変えてよい: 機能名（理由）`。
  - 後を2回走らせて出力が揺れたら赤（時刻・乱数・順番を probe の中で固定する）。前の木で走らない probe は比べず、後が動けば緑。
  - 週1は全部の probe を後の木だけで走らせ、動かないものがあれば赤。
  - 新しく足した機能は `behavior` か `smoke` か `"noBehavior": "理由"` のどれかが要る（無いと赤）。
- 試した証拠: 壊れる前（#646 のマージ `ae44c09f`）と壊れた後（#653 のマージ `9637f847`）の木で、会話一覧の試作 probe を同じ入力で走らせると、
  一覧の6行すべてで顔が画像から頭文字に変わり、LINE の行に「要返信」が付いた差が出た（テストは両方とも緑）。
- probe の書き方: 本物の部品を動かす（拡張なら本物を Chromium に読み込む・Web ならページを開く）。入力は probe の中に固定で持つ。
  出力は人が見て意味の分かる物（一覧の行の文字・件数・開いた会話の発言）にする。内部の値の写しにしない（変わるたびに宣言が要って形だけになる）。
- 検査の入口は1本: 各リポの `no-regression.yml` は [`no-regression-all.mjs`](../../templates/diagnostics/no-regression-all.mjs) を呼ぶ1段だけ。
  何を走らせるかはその表が正本で、web-ios-android から毎回取ってくる。12/6〜7 に足した検査（AIスロップ・実地:）は、段を写しに並べていたため
  他のリポに1つも届いていなかった（返信サジェスト・linebot の写しで確かめた）。古い写しは `check-features-alive` が赤にする。

## 3. `features.json` の形

```json
{
  "behaviorSetup": "npm ci",
  "features": [
    {
      "name": "ログイン",
      "anchors": [ { "file": "src/components/Header.tsx", "contains": "data-testid=\"login\"" } ],
      "smoke":   [ { "path": "/login", "contains": "ログイン" } ],
      "behavior": { "run": "node test/probes/login.mjs \"$BEHAVIOR_ROOT\"", "covers": ["src/auth/**", "src/components/Header.tsx"] }
    }
  ]
}
```

- `anchors` … そのファイルがあり、その文字列を含むこと（コードの中に入口が残っているか）。消えにくく、機能に固有の文字列を選ぶ（`data-testid`・ルート・関数名）。
- `behavior` … §2.5。`run` は後の木で動き、`$BEHAVIOR_ROOT`（前か後の木）を動かして見えたものを出す。`covers` を触った PR だけ走る。`behaviorSetup` は後の木で1回走る準備（probe は後の木から走る）。前の木にもビルド等が要るときだけ `behaviorSetupBase`。
- `smoke` … `--smoke <URL>` を付けたときだけ、そのページが 200 で返り、その文字列を含むこと（本番・プレビューで開けるか）。`notContains` に書いた文字（「未収集」など）が出たら赤。
- 例: このリポの [`features.json`](../../features.json)。

## 4. 入れ方（各リポ・全サービス）

1. AI のセッション（PC・クラウド）: hook と判定スクリプトを同じフォルダ（`~/.claude/hooks/`）に置き、`~/.claude/settings.json` の
   PreToolUse(Bash) に `node ~/.claude/hooks/guard-unrequested-removal.mjs` を足す。これで**どのリポで作業しても** commit・push の前に効く。
2. 各リポの CI: [`templates/workflows/no-regression.yml`](../../templates/workflows/no-regression.yml) を `.github/workflows/` に置き、`features.json` を作る。
   判定スクリプトは web-ios-android（公開リポ）から毎回取ってくる（各リポに写さない＝割れない）。
3. 各リポの診断キット（`templates/diagnostics/run.mjs`）にも2本とも入っている。

## 4.5 決めたこと台帳（`decisions.json`、2026-12-05）

本人が決めたことは、文章（CLAUDE.md・メモリ）に書くだけでは別のセッションの AI に破られる（注意だけの hook は 13 日出続けても効かなかった）。
そこでリポ直下の [`decisions.json`](../../decisions.json) に1件ずつ `{ id, date, quote, rule, source, enforcedBy:[{kind,path,mode}] }` を書き、
**実際に拒否する hook（`mode: deny`）か赤にする検査（`mode: gate`）に結び付ける**。止める検査が作れない決定だけ `unenforced` に理由を書く（嘘の enforcedBy を書かない）。
- [`check-decisions-enforced.mjs`](../../templates/diagnostics/check-decisions-enforced.mjs)（診断キット・CI `no-regression`）が赤にする: 止める検査も理由も無い／配線されていない・注意だけの hook／`unenforced` が比較元より増えた／宣言なしで件を消した（`消してよい: <id>（理由）`）／核の日付つき本人決定を指す件が無い／核の「作業別の決まり」の表の行の正本を `source` にする件が無い（本人印の無い行も拾う。2026-12-05）。
- 核に日付つきの本人決定を足すときは**先に台帳へ足す**。足していないと `check-new-rule-has-machine-check` hook が CLAUDE.md の編集を拒否する。
- 結び方: `date` が同じで `quote` が核の引用の頭6字を含む。引用の無い決定は `marker` に核の文字を日付から書く。

**忘れを止める2つの仕組み（2026-12-24、りんく「なんかわすれっぽいので調査して会議して改善して」）**。会社PCの会話記録（14日＋届いた発言779件）で本人が忘れを指摘した24件は、
11件が「どこにも書いていなかった」、13件が「書いてあったのに、その作業のときに目の前に無かった」。
- **書かずに終えない**: 本人の発言に決まり・忘れの指摘の言い回し（全体設定・今後は・毎回・二度と・ルールに・忘れ・何度も…）があるターンは、
  `decisions.json`・memory・CLAUDE.md・AGENTS.md・`docs/ai-rules/` のどれかに書くまで、Stop hook [`guard-decision-recorded`](../../.claude/hooks/guard-decision-recorded.mjs) が返事を終わらせない。
  書かないときは返事に `記録不要: <理由>`（一度きりの依頼・すでに書いてある）か `記録済み: <場所>` を1行。言葉で拾って台帳へ自動で書くことはしない（同じ言葉の発言の約85%は忘れの指摘ではなく、台帳が埋まる）。
- **作業のときに出す**: 各件に `triggers: { prompt: [正規表現], path: [正規表現], command: [正規表現] }`（本人の発言・触るファイル・Bash のコマンド）を付け、
  当たった件の1行だけを hook [`inject-decisions-for-task`](../../.claude/hooks/inject-decisions-for-task.mjs) が差し込む（同じセッションで同じ件は1回・1回に3件まで・要約（compact）の後はもう一度）。
  返事の形の決まりのように拒否する hook がその場で中身を出すものは `triggersNone: <理由>`。どちらも無い件は `check-decisions-enforced` が赤にする。
- 忘れの指摘を受けたら、忘れた決まりが台帳にあるかを確かめ、無ければ足し、あったのに出てこなかったならその件の `triggers` を足す。

## 5. 判定しないこと（機械の限界）

- **消さずに中身を書き換えて壊したもの**は、`behavior` の probe が見ている所だけ拾う（§2.5）。probe の無い機能・probe が出力に入れていない所は拾えない。
  Web の公開に限っては、中身が空・大きく減った公開を deploy-guard が本番との比較で止める（量と目印まで。正しさは見ない）。
- `features.json` に**書いていない機能**は、コードの差分では見ない（Web は公開前に本番そのものと比べるので、本番にあれば守られる）。
- 名前の一致しか見ない。別名で出直したものは「消えた」と出る（宣言すれば通る）。
- 宣言の理由が本当かは見ない。書いた事実がコミット・PR に残る＝後から検査できる、までが限界。
- 判定スクリプトの自己検査: `node templates/diagnostics/check-unrequested-removal.mjs --selftest`・`check-features-alive.mjs --selftest`（`npm run verify` が毎回走らせる）。
