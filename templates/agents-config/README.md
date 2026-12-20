# agents-config — Claude 以外の AI ツールに AGENTS.md を読ませ、外向きの操作を止める設定を配る

Codex・Antigravity・OpenCode・Gemini CLI は `CLAUDE.md` と `.claude/hooks/` を読まない（2026-12-05 監査）。
決まりが届く道は `AGENTS.md`（地図と決めたこと台帳は自動生成）、`dispatch.py` の前置き、CI、そして**各ツールの設定ファイル**だけ。
この金型は、その設定ファイルを対象リポの直下に置く。

## 置くもの

| ファイル | 読むツール | 中身 | 確かめた公式の説明（2026-12-05） |
|---|---|---|---|
| `GEMINI.md` | Gemini CLI・Antigravity | `@AGENTS.md` の1行（本文は写さない） | Gemini CLI は既定で `GEMINI.md` を読み、`@file.md` で別のファイルを取り込む（[gemini-md](https://geminicli.com/docs/cli/gemini-md/)）。Antigravity は `AGENTS.md` と `GEMINI.md` の両方を足し合わせて読み、`@filename` は場所を示すだけで取り込まない＝二重に読まない。1ファイル 24,000 バイトまで（[rules](https://antigravity.google/docs/rules/)） |
| `opencode.json` | OpenCode | `permission.bash` の拒否（`git push`・`gh`・デプロイ・止め外し・`/tmp` への clone・`_worktrees` 外の worktree） | リポ直下の `opencode.json` を読み、全体の設定と混ぜる。`AGENTS.md` も自分で読む（[config](https://opencode.ai/docs/config/)）。最後に合う規則が勝ち、複合コマンドは1つずつ判定（[permissions](https://opencode.ai/docs/permissions/)） |

`opencode.json` の正本は [`dispatch.py`](../../docs/ai-workflows/tools/dispatch.py) の `OPENCODE_BASH_DENY`・`OPENCODE_WORKTREE_RULES`。
ここにあるのは書き出した写しで、手で直さない。型を変えたら AI が書き直す:

```bash
python docs/ai-workflows/tools/dispatch.py --print-opencode-permission > templates/agents-config/opencode.json
```

写しがずれると `docs/ai-workflows/tools/test_dispatch_outward_guard.py`（CI の verify.yml が走らせる）が赤になる。
配布する方には `"*": "allow"` を入れない（決めていない形は OpenCode の既定のまま。全部通すのは dispatch の中だけ）。
★`"*git config*"` も拒否するので、OpenCode からは `git config user.email` を打てない。作者の設定は Claude Code が先に済ませる。

## 全プロジェクトの無料リソース案内（明示指定時のみ）

AI がキットの安定した配置先から `node templates/agents-config/install.mjs --resources-global --dry-run` で対象を確認し、
`node templates/agents-config/install.mjs --resources-global` で [共通入口](../../docs/ai-workflows/FREE-RESOURCES-HOWTO.md) への案内を配る。
対象は Codex、Claude Code、Gemini CLI と Antigravity 共用、OpenCode、Grok CLI のユーザー指示 Markdown。
[OpenCode](https://opencode.ai/docs/instructions) は専用指示がなく Claude 連携が有効なら `via-claude` と表示し、既存の継承を保つ。
既存の本文を保ち、区切りで囲んだ案内だけ更新する。キット移動後は同じコマンドで参照先を更新する。
ブランチ変更で入口が消える環境では `github/_worktrees/web-ios-android/free-resources-runtime` 等に検証済みコミットの専用 worktree を置き、そこから配布する。
AI は更新時に検証済みの新しい版から再配布し、別の作業場所で在庫表示と `--check` を確認する。参照中の作業ツリーは片付けの対象にしない。
通常のリポ単位の install では変更しない。設定 JSON、権限、鍵、モデル、課金設定は触らない。

## 作らないもの（理由）

- **Codex・Antigravity**: `AGENTS.md` を自分で読む。足す設定ファイルは無い。
- **Cursor**: `https://cursor.com/docs/context/rules` は 2026-12-05 に Grok Build の説明（[docs.grok.com](https://docs.grok.com/build/agents-window/rules)）へ転送され、
  そこには「リポ直下の `AGENTS.md` を読む」「`.cursor/rules` は `.mdc`」とある。Cursor 本体の今の仕様は確かめられなかった（**未確認**）ので
  `.cursor/rules/` は作らない。`AGENTS.md` を読む前提で足りる。
- **PC 全体の設定**（`~/.config/opencode/opencode.json`・`~/.gemini/settings.json` の `context.fileName`）: 置き場所は公式で確かめたが、
  OpenCode の説明は新しい書式（V2: `permissions` 配列・`shell`）を載せ、dispatch が使って PC で動いている書式（V1: `permission.bash`）が
  全体の設定でも通るかは書かれていない（**未確認**）。Gemini CLI の全体設定に `AGENTS.md` を足すと、リポの `GEMINI.md` と二重に読む。
  なので `templates/hooks-relay/install.mjs`（PC 全体の入口）からは呼ばず、リポごとに置く。

## 使い方

AI がリポ直下で走らせる（何度走らせても同じ結果）。既にあるファイルは上書きせず、足りない所を `★既にあるが違う` で知らせる:

```bash
node templates/agents-config/install.mjs <対象リポ> --dry-run   # 何を置くかだけ
node templates/agents-config/install.mjs <対象リポ>
```

このキット自身の直下の `GEMINI.md`・`opencode.json` もこれで置いた。テスト: `install.test.mjs`（vitest）。
