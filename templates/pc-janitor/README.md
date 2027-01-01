# pc-janitor — Cドライブを AI の作業の残りで一杯にしない

## なぜ要るか（2026-11-28 実測）

会社PC（besttrust）の C ドライブは、11/18 に 98GB まで空けたのに、10日で 8.6GB まで減った。
増えたのは、AI のセッションが作って消さない作業用コピーだった。

| 増えた所 | 大きさ | 中身 |
|---|---|---|
| `github\_worktrees\<リポ>\<作業名>` | 55GB | git worktree。1つずつ node_modules を持つ（約240件） |
| `C:\tmp` | 47GB | 検証用の clone・worktree（約220件） |
| `%TEMP%` | 14GB | Playwright のプロフィール、比較の出力、インストーラ |

一度手で消しても、作る側（AI のセッション）は毎日作り続けるので、また一杯になる。
だから「消す」を手作業でなく毎日の自動の仕事にする。

## 何を消すか（失うものが無いものだけ）

`disk-janitor.ps1` は、作業用コピーを次の4つが全部そろったときだけ消す。

1. `git status` がきれい（書きかけ・新しいファイルが無い）
2. そこにあるコミットが全部どこかのリモートにある（`rev-list --not --remotes` が 0）
3. stash が無い（clone のとき）
4. 3日以上さわっていない（C の空きが 30GB を切っているときは 3 時間。12/3 に 3〜12 時間前のコピーだけで 70件・25.7GB あったため）

ひとつでも欠けたら残して、理由をレポートに書く。git でない `C:\tmp` のフォルダは消さずに報告だけする。
node_modules がジャンクション（本体へのリンク）のときは、中身をたどらずにリンクだけ外す（2026-10-05 に本体が消えた事故の再発防止）。
ほかに、2日より古い `%TEMP%`、`%TEMP%\claude` の中で2日書き込みの無いセッションのフォルダ、npm・pnpm のキャッシュ（取り直せる）を片づける。

### 「書きかけ」に見えるだけのもの（2026-12-02）

12/2 は朝 29GB あった空きが夜には 8.8GB になった。その日だけで AI のセッションが作業用コピーを約40件（17GB）作り、
しかも古いコピーの約100件（33GB）は「書きかけあり」と判定されて、何日たっても消せていなかった。中身を見ると本当の書きかけではなかった。

- `.loop/`: ブロッキング hook の記録（`.claude/hooks/lib/record-outcome.mjs`）。hook は全リポで動くのに、`.loop/` を無視する設定は web-ios-android にしかなかった。
  いまは記録を書くときに `.loop/.gitignore`（中身は `*`）も置くので、どのリポでもコピーを汚さない。掃除の側も `?? .loop/` は書きかけと数えない。
- LFS の設定ずれ: ファイルはそのまま commit されているのに `.gitattributes` が `filter=lfs` を指していると、git は毎回「変更あり」と言う。
  掃除は、フィルタと改行変換を外してもう一度 `git status` を取り、ディスク上の中身が HEAD と同じなら（失うものが無いので）消してよいと判断する。本当に書き換えたファイルは、ここでも変更として残る。
- 消しかけのコピー: 前に消そうとして途中で止まったコピーは、ファイルが「削除（` D`）」と出る。HEAD に中身があるので失うものは無く、消してよい扱いにする（commit 待ちの `D ` は残す）。

### 空きが少ないときは前倒しで動く

`runaway-guard.ps1`（15分ごと）が C の空きを見て、30GB を切っていて、前回の掃除から2時間たっていれば、`ClaudeDiskJanitor` をその場で動かす。
朝 4:30 の1日1回だけでは、1日に 20GB 作られる日に間に合わなかったため。

### 書きかけ・未送信のまま放置されたコピーは、控えを取ってから片づける（2026-12-03）

12/3 には、書きかけ（約110件・30GB）や未送信のコミット（約50件・15GB）を抱えたまま、誰も戻ってこないコピーがたまっていた。
「失うものがあるから残す」だけでは、いつまでも消えない。そこで、7日（`-RescueAfterDays`）さわっていないコピーは、先に控えを取る。

- 控えの場所: `%USERPROFILE%\claude-ops\rescued\<リポ>--<コピー名>--<日時>\`
  - `meta.txt`: 元の場所・リモート・ブランチ・HEAD・`git status`
  - `commits.bundle`: リモートに無いコミット（`git bundle verify` で確かめる）
  - `changes.patch`: commit していない変更（バイナリ込み。元のコピーに逆向きで当たるかを `git apply --check -R` で確かめる）
  - `untracked.zip`: 新しく作ったファイルと、無視されている `.env*`（中のファイル数を数えて確かめる）
- 確かめが1つでも通らなければ、控えのフォルダ名に `.FAILED` を付けて、コピーは残す。
- 新しいファイルの合計が 300MB（`-RescueMaxMB`）を超えるコピーは、ビルド結果などを抱えている見込みが高いので、控えを取らずに残す。
- どこにも push しない。控えは鍵を含むことがあるので、この PC の中だけに置く。

戻し方（AI がやる）:

```powershell
$d = "$env:USERPROFILE\claude-ops\rescued\<控えのフォルダ>"
git clone <meta.txt の remote> restored; cd restored
git fetch "$d\commits.bundle" <meta.txt の head>   # commits.bundle があるときだけ
git checkout <meta.txt の head>
git apply --binary "$d\changes.patch"              # changes.patch があるときだけ
Expand-Archive "$d\untracked.zip" -DestinationPath .  # untracked.zip があるときだけ
```

### 作業用コピーの置き場所（作る側を直す、2026-12-03）

掃除だけでは、作る側が毎日作り続ける。12/3 は tsuioku のセッションが `C:\tmp` に1日約40件 clone していた（tsuioku #819）。
決まりは「`github\_worktrees\<リポ名>\<作業名>` に worktree で作る」（CLAUDE.md・AGENTS.md）。文章だけでは守られなかったので、
`.claude/hooks/guard-scratch-clone.mjs` が `C:\tmp`・`/tmp` への `git clone` / `git worktree add` を拒否する（hooks-relay で全プロジェクトに届く）。
Codex など Claude の hook が効かない頭脳は AGENTS.md の同じ1行で受ける。それでも残ったものは、この掃除が拾う。
### git でないフォルダは D へ移す（消さない、2026-12-04）

12/4 は C の空きが2時間で 21.9GB → 2.4GB になった。C は約930GB が長く置くデータで、ふだんの空きが約20GBしかない。
そこへ1つの作業が20GB書くと埋まる。原因は2つ: 動画の書き出し（ouenmovie）が同じ素材を毎回別フォルダへ画像に展開していた
（Python の `hash()` は実行ごとに変わる。38フォルダ・17GB）、Codex の測定が実行ごとにブラウザのプロファイル（1.2GB）を `C:\tmp` に残していた（14GB）。
掃除はこれまで git でないフォルダを「報告だけ」していたので、何も減らなかった。

- 掃除の対象の場所（`C:\tmp`・`github\_worktrees`）にある git でないフォルダで、中のどのファイルも `-OffloadAfterDays`（既定2日）書かれていないものは、
  `-OffloadRoot`（既定 `D:\claude-offload`）へ **移す**（robocopy /MOVE。写し終えたファイルだけ元から消える）。
- 移した先に `_MOVED-FROM.txt`（元の場所・戻し方・外したジャンクション）、`claude-ops\offloaded.log` に1行残す。
  戻すとき: `robocopy "<移した先>" "<元の場所>" /E /MOVE`。
- D が無い・D の空きが `-OffloadKeepFreeGB`（既定100GB）を切る・使用中で一部残った、のときは移さず残して報告する。
- 移し先の名前は「親--名前--元の場所のハッシュ--日時」。同じ名前の別フォルダや、同じフォルダの2回目が、前の移し先と控えを上書きしない（既にある名前は使わず -2 を付ける。#305 の版は上書きしたので 12/4 に止めて直した）。控え（rescue）の置き場所も同じ決め方。
- 確かめ方: `pwsh -NoProfile -File templates/pc-janitor/disk-janitor.test.ps1`（先にブラウザのプロファイルの段を一時フォルダで試し（D が無くても走る）、続けて D に架空のフォルダを作り、重なり・控えが変わらないこと・戻すと元と1バイトも違わないことを見る。D が無ければ SKIPPED で失敗扱い）。
- 作る側の決まり（CLAUDE.md・AGENTS.md）: 何GBにもなる中間ファイルは `D:\ai-scratch\<作業名>` に置き、終わったら消す。キャッシュ名に `hash()` を使わない。
- 長く置く大きなデータ（iPhone のバックアップ 48GB）は 12/4 に `D:\claude-offload\persistent\` へ移し、元の場所にジャンクションを置いた（アプリからは同じ場所に見える）。
### %TEMP% 直下のブラウザのプロファイル（2026-12-31）

12/31 は C の空きが 0.35GB になった。テストの道具が `%TEMP%` 直下に作ったプロファイル28個（約20GB）が、2日たっていないため残っていた。
C の空きが少ないときは、`%TEMP%` 直下のプロファイルも下と同じ条件（3時間書き込みが無く、使っているプロセスが無い）で片づける。

### 動いているセッションの中のブラウザのプロファイル（2026-12-24、#522）

12/24 は C の空きが数時間で 18GB → 2GB になった。食っていたのは `%TEMP%\claude\<プロジェクト>\<セッション>\scratchpad` に
測定のたびに作られたブラウザのプロファイル（約35GB）。セッションが生きているあいだは中身ごと「使用中」に見え、
`-OffloadAfterDays`（2日）にも届かないので、これまでの段はどれも触れなかった。

- C の空きが `-ProfileSweepBelowGB`（既定は `-LowSpaceGB` と同じ30GB）を切るときだけ、`-SessionTempRoot`（既定 `%TEMP%\claude`）の下を
  4段までたどり、`Local State` か `Default` を持つフォルダ（＝ブラウザのプロファイル）を探す。プロファイルの中はたどらない。ジャンクションもたどらない。
- 消すのは、中のどのファイルも `-ProfileIdleHours`（既定3時間）書かれておらず、**そのパスを引数に持つプロセスが1つも無い**ものだけ。
  プロセスの一覧が読めなければ1つも消さない。消せなかった（使用中だった）ものは残す。どちらも `disk-janitor.last.json` の `profilesRemoved`・`profilesKept` に理由つきで残す。
- プロファイルでないフォルダ（メモ・書き出し途中のファイル）は触らない。
- 作る側の決まりは変わらない: 測定のプロファイルは `D:\ai-scratch\<作業名>` に作り、終わったら自分で消す。この段は消し忘れの受け皿。

### 空きが足りないままなら、PC の Claude に毎回知らせる（2026-12-24、#522）

12/24 まで、掃除の後も空きが足りないときは `alerts.log` に1行書くだけで、だれも読んでいなかった。

- 掃除は毎回 `%USERPROFILE%\claude-ops\disk-status.json`（時刻・空き・境目・足りないか・残った大きなもの上位5件）を書く。
- hook `.claude/hooks/inject-pc-disk-low.mjs`（UserPromptSubmit）が、その場で C の空きを測り、30GB を切っていれば、
  その PC で動くすべての Claude のセッションに空きと残った大きなものを渡す（同じセッションでは空きが5GB下がるたびに1回）。
  `templates/hooks-relay/install.mjs` が PC 全体の設定に入れるので、ほかのプロジェクトのセッションにも届く。画面のダイアログは出さない（下の「知らせ方」）。
- 残ったものを消すのは「消す」操作なので、書きかけ・未送信のものはりんくの OK を取ってから（確認が要る理由: 消す）。

## 使い方（AI が走らせる）

```powershell
pwsh -NoProfile -File templates/pc-janitor/disk-janitor.ps1          # 試運転（消さずに一覧だけ）
pwsh -NoProfile -File templates/pc-janitor/disk-janitor.ps1 -Apply   # 消す
pwsh -NoProfile -File templates/pc-janitor/register-disk-janitor.ps1 # 毎日 4:30 の自動実行を登録
```

結果は `%USERPROFILE%\claude-ops\disk-janitor.last.json`。片づけた後も C の空きが 40GB を切っていたら、`claude-ops\alerts.log` に1行書く（画面のダイアログは出さない。下の「知らせ方」）。

★大きさを測るのはこの掃除の仕事だけにする。15分ごとの見張り役（`claude-ops\claude-health-check.ps1`、PC固有）が
C:\tmp を毎回ぜんぶ数えていたら、1回20分以上かかって次の回と重なり、PC全体が重くなった（2026-11-28）。
見張り役は `disk-janitor.last.json` を読むだけにした（11秒で終わる）。

## 固まったAIの外部処理を止める（runaway-guard、2026-12-01）

掃除が毎朝動いていても、12/1 に C の空きがまた 7GB になった。原因はファイルではなくメモリだった。
AIのセッションが外部のAIに頼んだ1回きりの処理（`gemini -p "PR #636 をレビューして"`）が 11/29 から2日間固まり、
メモリを40GB抱え込んだ。Windows はあふれたメモリを `C:\pagefile.sys` に逃がすので、このファイルが 11.5GB から 37GB に膨らんだ。
gemini-cli は自分でメモリの上限を「RAMの半分」（ここでは40GB）に設定する。それまでの見張りは claude.exe しか見ていなかった。

`runaway-guard.ps1` は15分ごとに動く。止めるのは、人がつながっていない1回きりのAI処理（`gemini -p`・`codex exec`・`claude -p`・`qwen -p`）のうち、
3時間を超えたものか、12GBを超えたものだけ。止めるときは、その下で動いている処理もまとめて止める。それ以外で12GBを超えたプロセスや、
メモリの予約が85%を超えたときは、止めずに `claude-ops\alerts.log` に書く。記録は `claude-ops\runaway-guard.log` で、頼んだ文が残らないよう名前・番号・時間・メモリ量だけを書く。軽い親の下で子だけが重いときも、木全体のメモリで判定する。止める直前に番号と起動時刻を確かめ直し、止まったかも読み直す。`-SelfTest` で判定の見本12件を試せる。
膨らんだ pagefile.sys は、メモリが空いても再起動するまで小さくならない。

★グラボに収まらないローカルAIは、メモリが足りないときに外す（2026-12-29、`ollama-memory-guard.ps1`）。会社PCで qwen4:35b-a3b（34GB、グラボに入るのは8GB）が約26GBをメインメモリに置き、メモリの予約が94%になってタスクバーが反応しなくなった。読み込ませていたのはノートPCの `dispatch --brain local`（Tailscale 経由）で、ノートPC側の heavy_slot では止められない。そこで Ollama を動かしている PC 側で、runaway-guard が15分ごとに `/api/ps` を見て、グラボからあふれた分が4GB以上のモデルを、予約が85%以上か空きメモリが16GB未満のときだけ `keep_alive: 0` で外す。グラボに収まるモデルと、メモリに余裕があるときは触らない。記録は `runaway-guard.log` の `UNLOAD-LLM`。`-SelfTest` で判定の見本5件を試せる。

★置き去りの自動ブラウザも止める（2026-12-05）。AI のセッションやスクリプトが Playwright・Puppeteer・headless で開いたブラウザは、開いた側が先に終わると残り続けて CPU を食う（12/5 は chrome.exe が43本あり、自動のものが CPU 上位に入っていた）。
止めるのは、起動の印（`--headless`・`--remote-debugging-pipe`・一時フォルダや ms-playwright のプロフィール）があって、親のプロセスがもう無く、30分（`-OrphanBrowserMinutes`）を超えたものだけ。
りんくの普段の Chrome（こうした印が無い）と、AI 専用の `.chrome-devtools-live` は止めない。判定の見本は `-SelfTest` に入っている。

## 重い処理を入力中の作業より後回しにする（heavy-priority、2026-12-05）

12/5 20時40分ごろ、PC の CPU は 99〜100% に張りついていた。全体の4割ほどを使っていたのは Ollama の `llama-server` だった。
動かしていたのは qwen4:35b-a3b（36GB）で、ビデオカードに入りきらず4分の3を CPU で計算していた。しかも優先度は「通常より上」だった。
`heavy_slot.py`（#383）が優先度を下げられるのは、自分で起動したものだけだ。`llama-server` は Ollama のサービスが起動するので、heavy_slot からは手が届かない。
WinGet 版の ffmpeg も、heavy_slot を通らずに「通常」で動いていた。

そこで、誰が起動しても同じになるよう、実行ファイルの名前で OS に決めさせる。

- `heavy-priority.ps1 -Install`: レジストリの Image File Execution Options に `CpuPriorityClass=5`（通常より下）を書く。`llama-server.exe`・`ollama_llama_server.exe`・`ffmpeg.exe` は、どこから起動しても最初から「通常より下」になる。HKLM に書くので、管理者で動かしたときだけ効く。`register-disk-janitor.ps1` が呼ぶ。
- 引数なし: すでに動いているもののうち、優先度が「通常より下」より高いものを下げる。`runaway-guard.ps1` が15分ごとに呼ぶので、管理者で入れられない PC でもこれは効く。
- `-Check`: 設定が入っているかと、動いているものの優先度を見る。どれか高ければ終了コード 1 を返す。`-Uninstall` で元に戻す。

優先度を下げても、空いている CPU はこれまでどおり使う。違いは、人が打ち込んでいる Claude やアプリが先に動くことだけだ。
VOICEVOX の読み上げエンジンは実行ファイル名が `run.exe` とありふれているので、名前ではなく入っている場所（`\vvpp-engines\`・`\voicevox_engine\`・`\VOICEVOX\vv-engine\`。画面の VOICEVOX.exe は対象外）で見分け、15分ごとの見回りだけで下げる（12/5、動画の読み上げで約11コアを使っていた）。
chrome・node・python はりんくのブラウザや Claude 本体と名前が同じなので、ここでは下げない（heavy_slot が自分で起動したものだけを下げる）。

## 消さないもの（判断が要る）

- WSL（Ubuntu 10.7GB・Kali 17.8GB の `ext4.vhdx`）: 中身はりんくのもの。11/18 に「Kali は残す」と決めている。
- Ollama のモデル（約25GB）: 会議・機密用に使っている。
- 書きかけ・未送信のある作業コピー: 7日以内はそのまま残す。7日さわっていなければ控えを取ってから片づける（上の節）。

## 知らせ方（画面のダイアログは出さない、2026-12-03）

前は空きが足りないと、閉じるまで消えないダイアログを出していた。12/2 23:04 に出たダイアログは、りんくが 12/3 3:56 に閉じるまで残った。
そのあいだ掃除の処理は終わらず「実行中」のままだったので、runaway-guard も次の掃除を始められなかった。作業の手も止めていた。

いまは知らせを `%USERPROFILE%\claude-ops\alerts.log` に1行ずつ書くだけにしている。読むのは AI の側で、15分ごとの見張り役 `claude-health-check.ps1` が最後の行を表示する。
自動で直せるもの（掃除・固まった処理の停止）はすでに自動で動く。人に頼むのは、AI が残した理由（書きかけ・未送信）を見て判断するときだけにする。

## 定期タスクで黒い窓を出さない（hidden-task、2026-12-14）

タスクが `pwsh`・`powershell`・`cmd`・`node`・`.cmd` を直接起動すると、`-WindowStyle Hidden` を付けても窓が一瞬出て、作業中の画面に割り込む（2026-12-14、`ClaudeRunawayGuard` が15分ごとに窓を出していた）。
`hidden-task.ps1` の `New-HiddenTaskAction` は、タスクを `wscript.exe`（窓を持たない）で小さな `.vbs` を動かす形にし、その中で本来のコマンドを窓なし・終わるまで待つ形で起動する（結果コードはそのまま残る）。包みは `%USERPROFILE%\claude-ops\hidden-tasks\<タスク名>.vbs` に置く。
`register-disk-janitor.ps1` はこれで登録し、`runaway-guard.ps1` は15分ごとに `hidden-task.ps1 -Fix -Quiet` を呼んで、ほかの AI が窓の出る形で登録したタスクも包み直す（記録は `runaway-guard.log` の `HIDE-TASK` 行）。触らないもの: Microsoft のタスク・SYSTEM で動くタスク・無効のタスク・もう動かない1回きりのタスク。
スタートアップ（ログイン時に動く `shell:startup` のフォルダ）も同じく見る。PowerShell・cmd・`.cmd` などを起動するショートカットや `.cmd`/`.bat`/`.ps1` があれば、隣に窓なしの `<名前>.vbs` を作り、元は `_disabled\` へ移す（消さない）。2026-12-14、`Claude Remote Control.lnk` が一日じゅう黒い窓を出していた。★窓のない状態では `timeout` コマンドがすぐ終わってしまうので、包んだ `.cmd` で待つときは `ping -n <秒+1> 127.0.0.1 >nul` を使う。
`-Audit` で窓が出るタスクの一覧（あれば exit 1）、`-SelfTest` で判定と包みの見本を試せる。リポのコードは `templates/diagnostics/check-hidden-scheduled-tasks.mjs` が赤にする。

## 動画プレイヤーを誰が起動したかを残す（2027-01-01、#622）

- 会社 PC で動画プレイヤーが勝手に開いた。起動元はプレイヤーが開いているあいだしか読めないので、`player-launch-watch.ps1` が起動のたびに時刻・プレイヤー・コマンドライン・親・祖父母を `%USERPROFILE%\claude-ops\logs\player-launch.jsonl` に1行残す。読むだけで、何も止めない。
- 入れ方: AI が `player-launch-watch.ps1` と `hidden-task.ps1` を `claude-ops\` に写して `-Register`（ログオン時のタスク `PlayerLaunchWatch`、wscript で窓なし）。外すのは `-Unregister`、記録を見るのは `-Show`。
- 限り: Windows のメディアプレーヤー（ストアアプリ）は親が `svchost.exe` になり、その奥の起動元までは分からない。その場合は同じ時刻の他の記録と突き合わせる。
