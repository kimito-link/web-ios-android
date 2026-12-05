# video-check（動画の計器）

書き出した mp4 を、AI がフレームを1枚ずつ目で見る代わりに機械で判定する。

    node check-video.mjs <mp4> [--wide] [--script <lines.py>] [--sub <sub.ass>] [--sheet <まとめ.jpg>]

- 見るもの: 解像度・尺・音声の有無・冒頭の絵・画の切り替わり・台本の禁句・字幕（速さ・句読点・強調）・黒い画面・止まった画面・音量（-20〜-10 LUFS）・音割れ（真のピーク -1 dBTP 以下）
- `--sheet`: 全体を12コマ並べたまとめ画像を1枚書き出す。見た目の判断が要るときは AI はこの1枚だけ見る
- 終了コード: 0＝全部合格／1＝未達あり（NG の行だけ読んで直す）／2＝使い方の誤り
- テスト: `npx vitest run templates/video-check/`（ffmpeg が無くても走る。ffmpeg の実際の出力を貼った回帰テスト）
- 写し: 会社PCの `ouenmovie/bin/check-video.mjs`（git でないフォルダのため正本はここ。`_docs/instruments/check-drift.mjs` の PAIRS で見張る）
- 経緯: 2026-12-03 の実測で、動画づくりの会話1本が画像375枚・同じ画像を最大56回見ており、週の使用量の大半だった（MULTI-BRAIN-HOWTO §1b「決まった処理はプログラムへ」）
