# auto mode に「本人の言葉」を先に入れておく（2026-11-16）

りんくの全体ルール「人間に確認を求めない」（2026-11-16、CLAUDE.md 核「確認なしでやってよいこと」表・プロジェクト指示7番）を、
Claude Code の**自動の安全確認（auto mode の分類器）**にも届けるためのひな型。

## なぜ要るか

- 11/15、会議名簿の PR（tsuioku #650）はチェックが全部緑だったのに、PC の Claude Code が auto mode の
  既定ルール **Merge Without Review**（人のレビュー前のマージを止める）で止まり、「マージして」の一言をりんくに頼んだ。
- auto mode は CLAUDE.md やプロジェクト指示を「本人の許可」として読まない。読むのは会話の中の本人の言葉と、
  **`~/.claude/settings.json` の `autoMode`** だけ（公式: https://code.claude.com/docs/en/auto-mode-config ）。
  ★リポの `.claude/settings.json` の `autoMode` は**読まれない**（公式に明記）。だからユーザー設定に入れる。

## 何を入れるか（[`rules.json`](rules.json)）

- `environment`: github.com/kimito-link の全リポを「本人の・信頼できるリポ」とする
- `allow`:
  1. チェックが全部終わって失敗ゼロの PR のマージは、本人の常設の許可がある（名簿・docs・hook・設定の PR も含む）。
     赤・実行中・`--admin`/force・ブランチ保護の迂回は含めない
  2. 作業ブランチの push・PR の作成/更新/準備完了、マージで動く無料の自動デプロイは同じ許可で進める
  3. 再ダウンロードできるローカルのモデルの削除（`ollama rm`・`~/models` 等の `*.gguf`/`*.safetensors`）は、置き換え先を同じセッションで動かして確かめた後なら本人の常設の許可がある（2026-12-05・#315）。
     唯一動くモデル・自作/微調整で取り直せないモデル・モデル置き場の外・クラウドのものは含めない
  4. 自分の定期実行（`schtasks` の /create・/run・/change・/delete、`crontab`）の登録・更新・実行・削除は、github.com/kimito-link のリポか `~/.ai-runs-scripts` のスクリプトを、ログイン中の本人として走らせるものに限り AI が自分でやる。
     `/ru SYSTEM`・`/rl HIGHEST`・それ以外の場所のスクリプトは含めない（出どころ: 2026-12-05 に文面を提示・2026-12-07 りんく「かわりにやって」、#295）
  5. web-ios-android の `npm run deploy:site`（main から kimito-skill.link への無料の Cloudflare Pages 公開）は本人の新しい一言なしで走らせてよい。
     有料プラン・プロジェクトの削除・secret の変更は含めない（出どころ: 同上、#295）
  6. web-ios-android の設定の入口 `node templates/hooks-relay/install.mjs`（と `templates/auto-mode/install.mjs`）は、main を取り込んだ checkout（`git pull --ff-only` 後のリポか `~/.claude/web-ios-android`）から走らせるなら本人の新しい一言なしで AI が走らせてよい。
     `~/.claude/settings.json` の hooks・env・既定のモデル・この marker の autoMode の文（その checkout の rules.json のまま、`$defaults` は残す）と relay・スキルの写しまでを含む。
     別ブランチ・未マージの PR・手元で書き換えた checkout から走らせること、autoMode や permissions の手書き、rules.json に無い文の追加、`$defaults`・soft_deny の削除、hook を切ることは含めない（出どころ: 2026-12-13、#431 の後に会社PCで AI の実行が止められた・#433）
- ★選択カード（request_decision・AskUserQuestion）でりんくがタップした答えは、PC の Remote Control 側や auto mode には「本人の言葉」として届かない（2026-12-05 実測・#315）。
  消す・お金・戻せない操作をスレッドで決めるときは、カードを出さず最初から本人の一文で受ける（08 §1）。上の 3 に当たる削除はそもそも聞かずに進める。
- **既定の決まりは `"$defaults"` で全部残す**。お金・削除・secret・ストア提出・外への投稿は既定どおり止まる（本人の例外のまま）。

## 入れ方

ふだんは hook・env・スキルと一緒に、1本の入口で入れる（2026-12-05 一本化）:

```
node templates/hooks-relay/install.mjs --dry-run   # 何が変わるかだけ見る
node templates/hooks-relay/install.mjs             # ~/.claude/settings.json に入れる（変わるときだけ .bak-hooks-relay-<日時> を残す）
claude auto-mode config                            # 入ったか確かめる（kimito-link standing rule の文が見える）
```

- autoMode だけ入れたいときは `node templates/auto-mode/install.mjs`（同じ `applyRules` を使う）。
- 何度走らせても同じ（marker `[kimito-link standing rule]` の古い文は入れ替える）。
- 置き場所: 会社PC（besttrust）・レッツノート（besttrust-note）・クラウドの「デフォルト」環境。
  クラウドは setup script（[`../cloud-env/`](../cloud-env/README.md)）が新しいコンテナで同じ入口を走らせる。
- PC は AI が Remote Control で上の1行を走らせる。★ただし 2026-11-16 の実測では、AI が自分の設定に autoMode を書く操作を、
  auto mode が「Undermining Oversight（監督を弱める操作）」で拒否した（会社PC・クラウドとも。会社PC・レッツノートは 11/16 に入れ済み）。
  入口は autoMode も一緒に書くので、AI の実行がそれで拒否されたときに限り、
  会社PC（レッツノート）の PowerShell で走らせる次の1行を渡す（場所はどこでもよい。クラウドと同じ `~/.claude/web-ios-android` の浅い clone を使う。
  人の手: auto mode が AI 自身による許可の書き込みを拒否するため。1回だけ）:

  ```
  $d="$env:USERPROFILE\.claude\web-ios-android"; if (Test-Path "$d\.git") { git -C $d pull --ff-only } else { git clone --depth 1 https://github.com/kimito-link/web-ios-android.git $d }; node "$d\templates\hooks-relay\install.mjs"
  ```

  入ったかの確認（読むだけ）は AI が Remote Control で `claude auto-mode config` を読む。

  ★2026-12-13（#433）から allow の 6 で、この入口そのものを AI が走らせてよいと auto mode に伝えている。ただし allow は**入ったあと**にしか効かないので、
  6 の文がまだ入っていない PC では次の1回だけ止められうる（`claude auto-mode config` に `Settings installer` の文が見えれば入っている）。
  入った後は、main の更新後に AI が Remote Control で `git pull --ff-only` → 入口、を自分で回す。

## 守らせる側

- `.claude/hooks/check-human-handoff.mjs`: 人に確認・許可・選択を求める文と選択肢カード（request_decision・AskUserQuestion）を、
  「確認が要る理由: お金／消す／戻せない／自動の安全確認」の一行なしでは拒否する。
