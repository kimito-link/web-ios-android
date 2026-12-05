# cloud-env — クラウドのセッションに全体の hook を配線する

claude.ai のクラウドのスレッド・司令塔は `/home/user` から始まり、リポの `.claude/settings.json` を読まない。
そのため全体の決まり（人に確認を求めない・頼まれていない削除を止める・外向きの操作を止める・Fable の手作業を止める・残り枠の知らせ など）は、
クラウド環境の setup script で `~/.claude/settings.json` に入れる。

- 環境「デフォルト」の setup script は次の1行だけにする（中身を変えるときはこのフォルダの `setup.sh` を PR で直す。環境の編集は要らない）:

```bash
curl -fsSL https://raw.githubusercontent.com/kimito-link/web-ios-android/main/templates/cloud-env/setup.sh | bash || true
```

- `setup.sh` は hook の一覧を持たない。リポを `~/.claude/web-ios-android` へ浅く clone（あれば main にそろえ）し、
  PC と同じ入口 [`../hooks-relay/install.mjs`](../hooks-relay/README.md) を呼ぶだけ（2026-12-05 一本化）。
  プロジェクトの `.claude/settings.json` に配線した hook が全部（relay 経由で）入り、env・auto mode の許可・スキルもそろう。
- `~/.claude/web-ios-android` は relay が checkout を探す場所の1つ（hook 専用の浅い clone）。人も AI も中で編集しない。
- web-ios-android 自身を開いたときに同じ hook が2回走らないよう、relay はプロジェクト側が同じ hook を配線していれば黙って抜ける。
- 何度走らせても同じ結果になる。clone や入口が失敗してもセッションの起動は止めない（exit 0、stderr に1行）。
- 古い setup.sh が書いた直書きの行（`/root/.claude/hooks/<名前>.mjs`）は、入口が relay 行に置き換える。
- `setup.test.mjs` が一時 HOME で実際に走らせ、全 hook・auto mode が入ること、2回目に何も変わらないこと、古い行が置き換わることを確かめる。
- 経緯: 2026-11-27、残り枠の知らせ `inject-ai-budget-mode` がクラウドで一度も動いていなかった（docs/ai-workflows/MULTI-BRAIN-HOWTO.md §1g）。
  2026-12-05、手書きの5本と PC の18本がずれ、web-ios-android ではその5本が二重に走っていた。
