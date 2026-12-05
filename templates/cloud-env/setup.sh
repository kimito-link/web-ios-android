#!/usr/bin/env bash
# クラウド環境（claude.ai のクラウドのスレッド・司令塔）に、PC と同じ hook・env・auto mode の許可・スキルを入れる。
#
# なぜこの形か:
#   2026-11-27 まで、環境の setup script に hook を1本ずつ直書きしていた（足すたびに環境の編集が要り、残り枠の知らせが配線されなかった）。
#   11-27 にこのファイルへ移したが、中身はまだ手書きの5本の一覧で、PC の入口（templates/hooks-relay/install.mjs・18本）とずれていた。
#   さらに web-ios-android 自身を開くと、その5本がユーザー設定とプロジェクト設定で二重に走っていた（2026-12-05）。
#   ⟹ ここでは一覧を持たない。リポを ~/.claude/web-ios-android へ浅く clone（あれば最新にそろえ）、PC と同じ入口を呼ぶだけにする。
#      hook を足すときはプロジェクトの .claude/settings.json に配線するだけで、PC にもクラウドにも届く。
#      二重実行は relay（templates/hooks-relay/web-ios-android-relay.mjs）が、プロジェクト側が同じ hook を走らせるときに黙って抜けて防ぐ。
#
# 使い方（環境の setup script。この1行のまま変えない）:
#   curl -fsSL https://raw.githubusercontent.com/kimito-link/web-ios-android/main/templates/cloud-env/setup.sh | bash || true
# 何度走らせても同じ結果になる。どこかで失敗してもセッションの起動は止めない（exit 0）。
# テスト用: CLOUD_ENV_CHECKOUT=<既存の checkout> を渡すと clone せずにそこの入口を呼ぶ（setup.test.mjs）。
set -u
REPO="${CLOUD_ENV_REPO:-https://github.com/kimito-link/web-ios-android.git}"
REF="${CLOUD_ENV_REF:-main}"
D="${CLOUD_ENV_CHECKOUT:-$HOME/.claude/web-ios-android}"

if [ -z "${CLOUD_ENV_CHECKOUT:-}" ]; then
  mkdir -p "$(dirname "$D")"
  if [ -d "$D/.git" ]; then
    # hook 専用の clone（人も AI も中で編集しない）なので、取った main にそのままそろえる。
    { git -C "$D" fetch -q --depth 1 origin "$REF" && git -C "$D" checkout -q -f --detach FETCH_HEAD; } \
      || echo "cloud-env: $D を最新にできなかった（前の版のまま入れる）" >&2
  elif [ -e "$D" ]; then
    echo "cloud-env: $D が git の clone でないので触らない（中身を確かめてから消すと次の起動で clone し直す）" >&2
  else
    git clone -q --depth 1 --branch "$REF" "$REPO" "$D" || echo "cloud-env: $REPO を clone できなかった" >&2
  fi
fi

if [ -f "$D/templates/hooks-relay/install.mjs" ]; then
  node "$D/templates/hooks-relay/install.mjs" || echo "cloud-env: install.mjs が失敗した" >&2
else
  echo "cloud-env: $D/templates/hooks-relay/install.mjs が無い（hook は入っていない）" >&2
fi
exit 0
