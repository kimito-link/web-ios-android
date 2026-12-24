# video-check（動画の計器）

書き出した mp4 を、AI がフレームを1枚ずつ目で見る代わりに機械で判定する。

    node check-video.mjs <mp4> [--wide] [--script <lines.py>] [--sub <sub.ass>] [--sheet <まとめ.jpg>]

- 見るもの: 解像度・尺・音声の有無・冒頭の絵・画の切り替わり・台本の禁句・字幕（速さ・句読点・強調）・黒い画面・絵が抜けた黒地（画面の85%以上が黒が1.5秒以上。キャラと字幕だけが乗った画面）・止まった画面・音量（-20〜-10 LUFS）・音割れ（真のピーク -1 dBTP 以下）
- `--sheet`: 全体を12コマ並べたまとめ画像を1枚書き出す。見た目の判断が要るときは AI はこの1枚だけ見る
- 終了コード: 0＝全部合格／1＝未達あり（NG の行だけ読んで直す）／2＝使い方の誤り
- テスト: `npx vitest run templates/video-check/`（ffmpeg が無くても走る。ffmpeg の実際の出力を貼った回帰テスト）
- 写し: 会社PCの `ouenmovie/bin/check-video.mjs`（git でないフォルダのため正本はここ。`_docs/instruments/check-drift.mjs` の PAIRS で見張る）
- 経緯: 2026-12-03 の実測で、動画づくりの会話1本が画像375枚・同じ画像を最大56回見ており、週の使用量の大半だった（MULTI-BRAIN-HOWTO §1b「決まった処理はプログラムへ」）

## muse-review.mjs（見ないと分からないことを Muse に聞く）

    node muse-review.mjs <mp4> --pay [--title "<タイトル案>"] [--desc <説明欄.txt>] [--script <台本>] [--out <review.json>]

- 分担: 機械で測れること（黒い画面・音量・尺・字幕の速さ）は check-video.mjs を先に通す。Muse にはぼやけ・写り込み・テロップと絵のずれ・読み取れる QR や個人情報・見せたい物が見えていない所だけを聞き、秒数・直し方つきの JSON で受け取る（2026-12-24 りんく「動画系のチェックは muse がよさげ」）
- お金: Muse の API は 2026-12-16 から有料（Ember 1.1 は入力 $0.07・出力 $0.35／100万トークン）。`--pay` が無いと送らない（終了コード 4）。毎回の実費を円で表示する
- 送り先: OpenRouter の `meta/muse-ember-1.1`（提供元は Azure・`data_collection: deny`）。Meta の有料の通常モードは「学習に使わない」と明記。`:free` 版や Muse Code の Contributor モード（学習に使う）には送らない
- 鍵: 会社PCの `OPENROUTER_API_KEY`。終了コード: 0＝指摘なし／1＝指摘あり／2＝使い方の誤り／3＝送れなかった・読めなかった（合格にしない）／4＝`--pay` なし
- テスト: `npx vitest run templates/video-check/`（ネットにつながない）
- ★合否には使わない（2026-12-24 りんく「足さない」）: 無料の Gemini 3.8-flash はスシモン動画で、人が Muse で得た6点のうち1点しか拾えなかった。今は `--public` の結果は参考の一覧にとどめ、投稿前の合否は check-video とまとめ画像1枚で決める。有料の Muse は OpenRouter の残高 $1 以上が要る（動画は :free でも同じ）
