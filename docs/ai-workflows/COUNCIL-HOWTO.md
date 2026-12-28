# マルチLLM会議ハーネス — コピペ用まとめ（正本）

> **この1枚が唯一の正本。** コピーは作らない（散らすと同期がずれて事故る）。
> 別チャット/別ツールには、このファイルのフルパスを渡して「これを読んで手順どおり回して」と言う。
> 正本の場所: `C:\Users\info\OneDrive\デスクトップ\Resilio\github\web-ios-android\docs\ai-workflows\COUNCIL-HOWTO.md`
>
> 仕組み: ローカル(Ollama・無料無制限) ＋ クラウド無料枠 に同じお題を並列投入し、
> Claude が司令塔として統合・裏取りして1案にまとめる。

---

## まず貼る一言（これだけでOK）

> 「`C:\Users\info\OneDrive\デスクトップ\Resilio\github\web-ios-android\docs\ai-workflows\COUNCIL-HOWTO.md` を読んで、
>  その手順どおり会議ハーネスで回して。役割分担と『結論→根拠→反論→具体案』の型を
>  効かせたまま実行し、結果はあなた（司令塔）が統合・裏取りして1案にまとめて。」

---

## 会議メンバー（役割は自動で付く）

> **この表は 2026-10-14 に実コード（`tsuioku-no-kirameki.com/scripts/council-lineup.mjs` の `LINEUP`・`council-roles.mjs` の `roleOf`/`weightOf`）から機械的に書き直した。**
> モデル名の追加・撤去は日々起きるので、**この表より実コードが正**。名簿を直すときは `council-lineup.mjs` を直し、ここは後追いで合わせる。
> 会議のモデル名提案は幻覚が混じる（実例: `llama-3.3-70b-instant` は実在しない）。**採用前に必ず `/models` か実呼び出しで実在確認**すること。
> weight は小さいほど先に選ばれる（1=主力、3=予備、4=最後の砦）。

**クラウド（22体＋統合用の Claude・2026-12-29 時点）**

> 2026-11-26: NVIDIA の鍵が 11/15〜11/26 に 403 で切れていた（モデルの問題ではない）。同日に鍵を作り直して3体が復帰（tsuioku-no-kirameki.com Issue #724 を閉じた）。鍵切れを見分けるには、NVIDIA の全モデルが同時に 403 になるかを見る。

| メンバー | 役割 | weight | 備考 |
|---|---|---|---|
| groq/gpt-oss-120b | 批判 | 1 | 批判の主力。直近30日で181発言・失敗0 |
| groq/qwen3.8-27b | 発散 | 1 | 直近30日で86発言・失敗1 |
| groq/gpt-oss-20b | 別系統の発散 | 2 | 2026-12-22 に weight 2 へ昇格（実会議 11/05・11/30・12/20 で FAILED ゼロ） |
| cloudflare/gpt-oss-20b | 別系統の発散 | 3 | liveProbe（毎日実疎通） |
| cloudflare/llama-3.3-70b | 速い視点 | 4 | liveProbe |
| cloudflare/deepseek-v4.1-flash | 批判 | 4 | liveProbe。`@cf/deepseek-ai/deepseek-v4.1-flash-1017`。推論を切る設定(`enable_thinking=false`)が必須（既定だと推論で上限を使い切り本文が空）。2026-10-28 に v4-pro-0813 から入れ替え（本番条件の実測で中身同等・約2倍速い）。新規予備なので昇格は「7日以上空けた実会議2回でFAILEDゼロ」 |
| cloudflare/qwen2.5-coder-32b | 実装レビュー | 4 | liveProbe |
| nvidia/nemotron-3-ultra-550b | 統括 | 2 | 統括の正規枠 |
| nvidia/nemotron-3.5-super | 汎用 | 2 | liveProbe。`nvidia/nemotron-3.5-super-vl-120b-a12b`（2026-10-15 公開の新世代）。推論オフ(`enable_thinking=false`)必須（既定だと推論で上限を使い切り空/途中切れ）。2026-11-03 追加（本番条件の実測で3/3 OK・5〜33秒）。昇格は「7日以上空けた実会議2回でFAILEDゼロ」。**2026-12-05 に weight 2 へ昇格**（実会議 11/05・11/30 で FAILED ゼロ＝「7日以上空けた2回」を満たした） |
| nvidia/nemotron-3.5-lightning | 汎用 | 2 | liveProbe。`nvidia/nemotron-3.5-lightning-30b-a3b`（30B/3B有効の速い型）。推論オフ(`enable_thinking=false`)必須（既定は3/3空返答）。2026-11-05 追加（本番条件の実測で3/3 OK・5.6〜10.8秒）。昇格は「7日以上空けた実会議2回でFAILEDゼロ」。**2026-12-22 に weight 2 へ昇格**（実会議 11/30・12/20 で FAILED ゼロ） |
| openrouter/nemotron-3-ultra-550b | 統括 | 3 | 無料枠で429が出やすい予備 |
| gemini-3.5-flash-lite | 汎用 | 1 | 汎用の主力。統合の2番手・分類器の1番目でもある。2026-11-12 追加（w3）→ 11-16 に gemini-2.5-flash の役をすべて継いだ（12/1 から 2.5-flash は Google 側でこのモデルへ自動転送される・[公式](https://aistudio.google.com/docs/deprecations)）。11/12 実測で普段3/3（2.7秒）・統合2/2合格（4秒前後・手順と4見出しそろう）。字数は 2.5-flash の約6割。「7日以上空けた実会議2回」を経ない主力化は転送による強制入替の例外 |
| gemini-3-flash-preview | 汎用 | 3 | 2026-12-05 に gemini-3.1-flash-lite から入れ替え。本番条件4/4（8.0〜13.9秒・本文705〜951字）。11/29 は無料枠が閉じて429だった。また429が続くなら 3.1-flash-lite（12/05 も 1/1・4.2秒）へ戻す（`council-lineup.mjs` のコメントに旧行あり） |
| gemini-4-hydrogen | 統括 | 3 | 2026-11-15 追加。Gemini 4 世代で無料枠のまま呼べる pro 級のモデル（同じキーの有料専用 gemini-4-argon は 429 のまま＝課金は無効）。汎用役には gemini が既に3体居るので統括の予備にした（統括は nemotron-3-ultra の1系譜だけだった）。本番条件で57〜89秒かかるので待ち時間は150秒。503（混雑）が10本中2〜3本出るのは 3.8-flash と同じ。昇格は「7日以上空けた実会議2回でFAILEDゼロ」、撤去は402/403（課金の要求）か一覧から消えたとき |
| sakura/deepseek-v4.1-flash | 批判 | 2 | liveProbe。さくらのAI Engine `preview/DeepSeek-V4.1-Flash-1017`（鍵 `SAKURA_AI_ENGINE_TOKEN`）。2026-11-18 追加。本番条件で11.2秒・本文553字・追加設定なしで通る（推論は `message.reasoning` に分かれる）。無償プランは月3,000回で、超えると課金でなく 429 で止まる（dispatch の `--brain sakura` と枠を共有）。`preview/` は予告なく変わる。昇格は「7日以上空けた実会議2回でFAILEDゼロ」。**2026-12-22 に weight 2 へ昇格**（実会議 11/30・12/20 で FAILED ゼロ） |
| sakura/glm-5.3-flash | 汎用 | 3 | liveProbe。`preview/GLM-5.3-Flash`。2026-11-18 追加。max_tokens1600 だと推論が上限を使い本文が途中で切れたため、この席だけ **3200**（17.7秒・本文757字・stop）。枠・昇格は上と同じ |
| cloudflare/qwen3.8-27b | 発散 | 3 | liveProbe。2026-11-26 追加。推論オフで本番条件3/3（15〜38秒・本文874〜1130字）。groq の qwen3.8-27b と同じモデルだが、11/20 に Cloudflare の qwen3-30b-a3b が終わり発散の予備が細ったため別経路の予備として置く。昇格は「7日以上空けた実会議2回でFAILEDゼロ」 |
| sakura/kimi-k2.7-code | 実装レビュー | 3 | liveProbe。`preview/Kimi-K2.7-Code`。2026-11-26 追加。**max_tokens 6000** で本番条件3/3（12〜15秒・本文470〜526字）。mistral/codestral が抜けて実装レビューが1体になったので補った。枠は sakura の他2席と共有（月3,000回・超えると429で止まり課金なし） |
| nvidia/laguna-xs-2.1 | 実装レビュー | 3 | liveProbe。Poolside のコード特化モデル。2026-11-29 追加（本番条件4/4・5.2〜10.6秒、長い問いでも2/2）。`council-roles.mjs` の roleOf/weightOf に laguna を追加。★code の会議では、同じ weight の sakura/kimi-k2.7-code より名簿で前にあるため実装レビューの席にはこちらが選ばれる。昇格は「7日以上空けた実会議2回でFAILEDゼロ」 |
| sakura/qwen3.6-35b-a3b | 発散 | 2 | liveProbe。2026-11-29 追加。**推論オフ必須**（既定だと推論で上限を使い切り0/3＝本文空）。推論オフで3/3（1.8〜2.2秒）、長い問いでも2/2。発散の予備2席がどちらも qwen3.8-27b だったので別のモデルを置いた。枠は sakura の他席と共有（月3,000回・超えると429で止まり課金なし）。**2026-12-22 に weight 2 へ昇格**（実会議 11/30・12/20 で FAILED ゼロ） |
| kilo/solar-mini-4.5 | 汎用 | 3 | 2026-12-22 追加。Kilo の無料モデル（鍵なしで呼べる・`upstage/solar-mini-4-5-free`）。名簿に無かった Upstage 系。本番条件3/3（1.4〜5.2秒）、実会議と同じ経路で200・1.9秒。昇格は「7日以上空けた実会議2回でFAILEDゼロ」 |
| nvidia/qwen4-35b-a3b | 汎用 | 3 | liveProbe。2026-12-29 追加。名簿で初めての Qwen 4 世代（無料一覧に出たのは NVIDIA が初）。**推論オフ必須**（既定は3/3失敗）。推論オフで3/3（9.6〜19.9秒・800〜926字）。昇格は「7日以上空けた実会議2回でFAILEDゼロ」 |
| anthropic/claude-opus-5-6 | 統合（先頭） | — | 名簿（LINEUP）の席ではなく `meeting.mjs` が統合の先頭に置く。2026-12-29 追加。払いは Ultra の月$200 APIクレジット（鍵 `ANTHROPIC_CREDIT_API_KEY`・`scripts/council-claude-credit.mjs`）。帳簿と上限は `claude_credit.py` と共有（18日始まりで$140・1回$0.50）。上限・鍵なしなら席に着かず従来の統合順へ落ちる。`ANTHROPIC_API_KEY` は使わない |

**2026-11-03 に試して見送った新顔**（`tsuioku-no-kirameki.com/scripts/council-trial.mjs` で本番条件の実測。詳細は `council-lineup.mjs` のコメント）: Gemini 4 Argon・3.1 Pro（無料枠では呼べない）、gemini-3.8-flash（4回とも混雑503。空いたら 3.7-flash と入れ替え候補）、Mistral Large 4（本文空・タイムアウト）、Kimi K2.6/K2.7・GLM 5.3・MiniMax M3.1・Step 5（推論で上限を使い切り空）、cloudflare/glm-5.2（推論オフなら合格だが、無料で呼べているか未確認のため保留）。
**2026-11-05 の入れ替え**: `sambanova/deepseek-v3.1` を撤去（410＝SambaNova での提供終了。キーの作り直しでは戻らない）。見送り: Kimi K3.1 Pro・Muse Spark Open・Qwen3.8-Max（無料で呼べる経路なし）、gemini-3.8-flash（1回OKのあと503が2回。3.7-flashも同日503）、Mistral Large 4（両経路で本文空）、GLM 5.3・MiniMax M3.1（推論オフでも空）、cloudflare/qwen3.8-27b（groq に同じモデルが主力で居る）、muse-glimmer-30b（25〜159秒と遅い）。
**2026-11-09 の再測定**: Lightning・Super は2体とも3/3で安定。gemini-3.7-flash は3回とも失敗（タイムアウト・503）、入れ替え候補の 3.8-flash も3回失敗のため据え置き。Kimi K3.1 Pro は NVIDIA の一覧に無く 404。NVIDIA の一覧に新顔なし。SambaNova は多くのモデルが402（支払い方法の登録が必要）。
**2026-11-11 の入れ替え**（tsuioku-no-kirameki.com PR「会議メンバーを11/11時点の最新へ」）: 追加 nvidia/diffusiongemma-26b、入れ替え gemini-3.7-flash → 3.8-flash。撤去 nvidia/deepseek-v4.1-flash（試験 0/2 タイムアウト・11/5 の実会議で1/3）と mistral/magistral-medium・magistral-small（試験・実会議とも 429 で 0/3。同じキーの codestral は通る）。見送り: nemotron-3.5-bolt-e4b・nano-omni・laguna-xs-2.1（3/3 OK だが汎用役の nemotron が既に多い）、cloudflare/glm-5.2（Workers Paid 専用＝課金され得る）、Kimi K3.1 Pro（3回目も404）、Gemini 4 Argon・Carbon（無料枠の外）。nemotron-3.5 super・lightning は「7日以上空けた実会議2回」をまだ満たさないので予備のまま。
**2026-11-15 の追加**（tsuioku-no-kirameki.com PR #650）: gemini-4-hydrogen を統括の予備(weight3)に追加。`council-roles.mjs` に `gemini-4-hydrogen`→統括、`gemini-4`→3 を足した（足さないと汎用役の主力 weight1 に落ちる）。thinkingLevel low は35秒まで縮んだが、成功が1回だけなので採らなかった。
**2026-11-16 の交代**（tsuioku-no-kirameki.com・kimitolink-linktree）: gemini-2.5-flash を名簿から外し、役をすべて gemini-3.5-flash-lite が継いだ（汎用の主力 weight1・統合 `groq/gpt-oss-120b → gemini-3.5-flash-lite → cloudflare/nemotron-120b`・分類器 `gemini-3.5-flash-lite → groq/gpt-oss-20b → groq/gpt-oss-120b → local/qwen3.5:9b`）。理由: 12/1 から 2.5-flash の呼び出しは中身が lite になる＝選べるのは名前を先に合わせるかだけ。lite は統合で試す条件（11/12 に 2/2）を満たし、3.8-flash・3.6-flash は 503 が多く不適。`council-roles.mjs` の weightOf に `gemini-3.5-flash-lite`→1 を `gemini-3`→3 より前に足した。linktree の `design-council.mjs` の Gemini 既定も lite に（`GEMINI_MODEL` で上書き可）。統括は変えない（gemini-4-hydrogen・nemotron-3.5-super は昇格条件をまだ満たさない）。
**2026-11-18 の追加**（tsuioku-no-kirameki.com PR #672）: さくらのAI Engine の2席を予備(weight3)で追加（上の表）。`meeting.mjs`・`council-lineup.mjs`・`council-trial.mjs`・`scout-models.mjs` に provider `sakura` を足し、`council-roles.mjs` に `sakura/glm`→汎用・`sakura/`→3。見送り: `preview/Kimi-K2.7-Code`（会議の問いでは 1600 で途中切れ、3200・reasoning_effort low でも推論だけで本文0、thinking disabled は効かず、enable_thinking=false は英語の独白が混ざる。短い問いなら答える→別の日に max_tokens 6000 前後で再試験）。
**2026-11-26 の入れ替え**（tsuioku-no-kirameki.com PR #723）: 撤去 cloudflare/nemotron-120b・qwen3-30b-a3b（11/20 に Cloudflare が提供終了＝410）、nvidia/diffusiongemma-26b（11/12 に提供終了＝410・実会議には一度も出ず）、mistral/codestral（402「サブスクリプションが必要」＝Mistral の無料枠が無くなった。課金はしない）。追加 cloudflare/qwen3.8-27b・sakura/kimi-k2.7-code（上の表）。統合の3番手を nemotron-120b → cloudflare/deepseek-v4.1-flash（1万1千字の入力で2/2・9〜11秒）。見送り: gemini-3.8-flash は 0/4（503・時間切れ。503 は撤去しない決まりなので据え置き、次も混んでいれば gemini-3-flash-preview＝3/3・8〜9秒へ）、gemini-4-hydrogen の thinkingLevel low 1/3、cloudflare/inkling-2-small（3/3 だが Workers 有料専用）、cloudflare/gpt-oss-120b（groq と重複）・glm-4.7-flash（遅い）、openrouter の Gemma 4 26B/31B（429）・ling-3.2-flash（空か429）、SambaNova 全部（402）、Gemini 4 argon・carbon・neon（無料枠の外）。Qwen 4 は一覧に無し。昇格なし（11/15 から実会議の記録が無い）。
**2026-11-26 午後の追加**（tsuioku-no-kirameki.com PR #728）: NVIDIA の鍵を作り直して試験。nemotron-3-ultra 3/3・3.5-super 3/3・3.5-lightning 2/3（1回は長すぎて途中切れ）。追加 nvidia/minimax-m3.1-flash。見送り: GLM 5.3 Flash・Step 5 Preview（推論オフでも本文空か120秒で時間切れ）、Kimi K3.1 Pro・Mistral Large 4（毎回120秒で時間切れ）。
**2026-11-29 の点検**（tsuioku-no-kirameki.com PR #750・5fd7608）: 名簿19体を本番条件で1回ずつ試し17体OK。落ちたのは gemini-3.8-flash・gemini-4-hydrogen の2体でどちらも503（混雑＝撤去しない）。410・402 は0件で撤去なし。入れ替え gemini-3.8-flash → gemini-3.1-flash-lite、追加 nvidia/laguna-xs-2.1・sakura/qwen3.6-35b-a3b（上の表）。gemini-3.5-flash-lite（12/1 から 2.5-flash の転送先）は4/4・1.8〜2.6秒で主力のまま問題なし。見送り: Kimi K3.1 Pro・Mistral Large 4（NVIDIA・120秒で時間切れ）、GLM 5.3 Flash（推論オン・オフとも本文空）、Step 5（途中切れか本文空）、Mistral 全部（codestral 含め402）、SambaNova 全部（402）、openrouter 無料（429か本文空）、Cloudflare の新顔（有料専用・groq と重複・遅い・本文空のどれか）、nvidia/nemotron-3-nano-omni（4/5だが汎用は6席ある）、sakura/gemma-4-31B（3/3だが汎用は足りている）。NVIDIA の muse-glimmer・gemma-4-31b は 11/24 に提供終了（410）で試験候補からも外した。Qwen 4 はどの社の一覧にも無し。昇格なし（実会議の記録が 11/15 で止まっており「7日以上空けた2回」に届かない）。linktree は design-council 既定がすでに gemini-3.5-flash-lite で変更なし。
**2026-12-05 の点検**（tsuioku-no-kirameki.com PR #854・8f6841f）: 名簿21体を本番条件で試し19体OK。410・402・404 は0件で撤去なし。落ちた2体は gemini-4-hydrogen（503＝混雑なので残す）と sakura/glm-5.3-flash（1回途中切れ、試し直し3/3 OK で残す）。入れ替え gemini-3.1-flash-lite → gemini-3-flash-preview、昇格 nvidia/nemotron-3.5-super（3→2、上の表）。見送り: Kimi K3.1 Pro 1/6（503・120秒切れ）、Mistral Large 4 0/3、GLM 5.3 Flash（NVIDIA）0/6、Step 5 Preview 0/6（一斉試験の1回だけOK）、NVIDIA の新顔 inkling-2-small 0/6、gemini-3.5/3.6/3.7/3.8-flash（OKだが 3-flash-preview より遅い）、gemini-4-argon（404＝新規の利用者には提供終了）・4-carbon・4-neon・3.1-pro-preview（429＝無料枠なし）、Cloudflare の新顔（OKのものもあるが課金されるので席を増やさない）、openrouter 無料（本文空・429・途中切れ）。Qwen 4 は groq・NVIDIA・Cloudflare・さくら・OpenRouter のどこにもまだ無い（ローカルでは採用済み）。groq/gpt-oss-20b と Cloudflare 2席も FAILED ゼロだが、控え役・課金増のため昇格させない。★気づき: 統括の主力 nvidia/nemotron-3-ultra が実会議 11/29・11/30・12/04 で推論だけ返して本文空の FAILED（試験では 1/1 OK）＝長い実会議の入力で推論が上限を使い切っている疑い。linktree の design-council 既定 gemini-3.5-flash-lite は 4.2秒で正常、変更なし。
**2026-12-07 の点検**（tsuioku-no-kirameki.com PR #973・0f9bdec）: 名簿のうち無料で動く16体を本番条件で試し15体OK（落ちたのは gemini-4-hydrogen の503＝残す）。410・402・404 は0件で名簿の変更なし（21体のまま）。新顔: NVIDIA の pplx-decider は 404、sakura の gemma-4-31B（3/3・5〜7秒）は汎用が足りているので、sakura の gpt-oss-120b（6/6・2〜6秒）は groq と同じモデルなので入れない。見送りの再確認: Kimi K3.1 Pro（503・推論オフで1回だけ81秒）、Mistral Large 4（120秒切れ）、GLM 5.3 Flash・Step 5（本文空）。Qwen 4 はまだどこの無料一覧にも無い。nemotron-3-ultra は推論オフ後も試験1994字・実会議53秒で中身のある答え（浅くなっていない）。昇格なし。
★**お題の分類器の1番目を Gemini Decisions API（`gemini-decision-1`・無料枠 200回/分・1万回/日）に**: お題24問で正解 23/24・中央値0.31秒（gemini-3.5-flash-lite は 20/24・うち4問は429・0.66秒）。確信度0.6未満・失敗・鍵なしのときは従来の順（`gemini-3.5-flash-lite → groq/gpt-oss-20b → groq/gpt-oss-120b → local/qwen3.5:9b`）へ落ちる。送るのはお題の文だけ（無料枠は入力を Google の改善に使えるため）。文章を書く席には入れない。実会議（`COUNCIL_SYNTH=1`）1回で分類 design（0.98）・召集4体＋統合・FAILED 0・統合4見出しそろう・61.5秒。★お題に「会議名簿」と書くと国会の会議録と取り違えた→お題は「AI会議のメンバー名簿」のように誤読されない言葉で書く。
**2026-12-14 の点検**（tsuioku-no-kirameki.com PR #1309・5bef48a、名簿ファイルに点検メモを足しただけで動きは変わらない）: 名簿21体を本番条件で試し20体OK。落ちたのは gemini-3.5-flash-lite の503（混雑）だけで、試し直し3回中2回OK（2.4〜8.2秒）なので主力のまま。410・402・404 は0件で撤去なし。新顔73件も全部試したが追加なし。Web で確かめた 12月の新顔 Qwen4-35B-A3B（12/4）・MiniMax M4（12/3）・GLM 5.4（12/2）は、groq・NVIDIA・Cloudflare・さくら・OpenRouter・Gemini のどの無料一覧にもまだ無い。mistral/codestral は 11/26 の402が解けて4/4（3.9〜4.5秒・971〜1212字）だが、無料に戻ったのか課金が効いたのか確かめられず、実装レビューも3体いるので戻さない。Gemini の新顔 gemini-omni-1.2-flash は無料枠の外（429）。見送りの再確認: Kimi K3.1 Pro（120秒切れ・94秒で不安定）、Mistral Large 4・GLM 5.3 Flash・Step 5（本文空）、Cloudflare の新顔（課金）、OpenRouter 無料（本文空・429）、SambaNova（402）。昇格なし（12/09 の実会議4回に呼ばれたのは主力の4〜5体だけで、予備は一度も出ていない）。★次の点検で見ること: cloudflare/gpt-oss-20b が 12/09 の実会議2回で finish=length の FAILED（記録の reasoning_len=88 と小さすぎるので、上限の設定か数え方の不具合の疑い。単発試験は5.9秒・1952字で正常）。一斉試験のカタログ読み込みで「取得失敗: {}」が1件出て、どの社か表示されない（新顔は6社分出ているので影響は小さい）。

**2026-12-22 の点検**（tsuioku-no-kirameki.com PR #1703）: 名簿21体を本番条件で試し19体OK。410・402・404 は0件。撤去 nvidia/minimax-m3.1-flash（今日4回とも120秒で時間切れ・12/20 の実会議でも2回とも失敗）。追加 kilo/solar-mini-4.5（上の表）。昇格 3→2: groq/gpt-oss-20b・nvidia/nemotron-3.5-lightning・sakura/deepseek-v4.1-flash・sakura/qwen3.6-35b-a3b（7日以上空けた実会議2回で FAILED ゼロ）。昇格の判定は新しい道具 `scripts/council-promotion-check.mjs` が実会議の記録から数える。Cloudflare の4席も条件を満たしたが課金経路なので予備のまま。gemini-4-hydrogen は 2/3（503＝残す）。新顔97件中18件OKだが追加は上の1件だけ。見送り: Qwen4-35B-A3B・MiniMax M4・GLM 5.4（まだどの一覧にも無い）、OpenCode Zen の無料5モデル（API からは429「subscribe」＝使えない）、Z.ai GLM-4.7-Flash（鍵なし）、Kilo の nemotron-3-ultra（6/6だが名簿と同じモデル）・intellect-4（429）、gemini-3.1-flash-lite・gemini-4-helium・nemotron-3-nano-omni（汎用は足りている）、Cloudflare の新顔7件（課金）、codestral（12/14 と同じ）、SambaNova（402・503）。Cohere の試用鍵は商用不可なので使わない。★12/14 の宿題: (a) cloudflare/gpt-oss-20b の finish=length は同じ形の問い15回で再現せず（同じ朝に60秒の時間切れもあり Cloudflare 側の一時不調の可能性が高い、未証明）→ `meeting.mjs` の失敗記録に実際の出力トークン数と上限を足し、次は記録だけで原因を分けられるようにした。(b) 「取得失敗: {}」は200以外の応答を失敗として扱っていなかったのが原因 → `council-trial.mjs` を「社名: HTTP 番号 本文」で出すよう直した。実会議（`COUNCIL_SYNTH=1`）1回で使える席21/21・召集4体＋統合・FAILED 0・19.2秒。

**2026-12-29 の点検**（tsuioku-no-kirameki.com PR #2326）: 名簿18体を本番条件で試し17体OK（落ちたのは gemini-4-hydrogen の503＝残す）。撤去なし。追加 nvidia/qwen4-35b-a3b（上の表）。★統合の先頭に Claude Opus 5.6（12/21 発表）を APIクレジットで置いた: 過去の実会議2件の digest で比べ、Opus 5.6 は 2/2 で手順4つ＋4見出し（44秒/$0.12・25秒/$0.08）、根拠の無い「規約違反」の主張を退けて1案に絞った（groq・gemini は鵜呑みにして採用）。groq/gpt-oss-120b は大きい digest で 413、gemini-3.5-flash-lite は 2/2・5〜7秒。出力上限 3000 だと途中切れしたので統合は 6000。上限を$0.3に下げた試験で席を外れ groq が引き継ぐのを確認。昇格なし（条件を満たしたのは課金経路の Cloudflare だけ）。council-trial の候補から mistral-large-4（12/15 に410）を外した。見送り: particle-1・gemma-4-26b・glm-5.3 の :free（429）、flint-v1.1（本文空）、Kimi K3.2 Flash・Hy4.1 Flash・MiniMax M4・GLM 5.4（有料の口だけ）、Ling 3.3 Flash（どこにも無い）、gemini-4-helium（57.8秒）。実会議（`COUNCIL_SYNTH=1`）1回で使える席19/19・召集4体＋統合・FAILED 0・統合 Opus 5.6 が18秒・全体34.1秒・$0.09。未確認: 引かれたのがクレジットか購入残高か（Console 未確認）。

新顔を探すときは `node scripts/council-trial.mjs`（全カタログの新顔を一斉に試す）か `--models プロバイダ:モデル,...`（指定だけ）。Mistral は `--delay 30000` でも429が出やすい。

**ローカル（Ollama・無料無制限・オフライン保険）**: 12GB VRAM に収まる2体だけ置く（2026-10-12 実測で入れ替え）。VRAM からはみ出す大物は遅くなるだけなので置かない。

| メンバー | 役割 | 備考 |
|---|---|---|
| qwen2.5-coder-14b-8k:latest | 実装レビュー | 9.1秒・100% GPU |
| wwhite/whiterabbitneo-v3-7b:q4_k_m | 汎用 | 7.5秒・100% GPU |

**司令塔 Claude（Opus 5.5）**: 既定はチャットのClaudeが手動で統括（無料）。`ANTHROPIC_API_KEY` を入れると `anthropic/claude-opus-5-5`（`COUNCIL_CLAUDE_MODEL` で変更可）が統括として自動召集される（従量課金）。

**撤去済み（再採用するときは実在確認から）**: groq の Llama 系（2026-08-18 一斉廃止）、ローカルの gemma4 / qwen3 / qwen3.5 / gpt-oss:20b / deepseek-r1 / qwen2.5-coder:14b（2026-10-12 に幽霊と判明）、cloudflare/glm-5.2・kimi-k2.7-code（会議の並列負荷で落ちる）、openrouter/ling（2026-10-12 有料化）。起動時の `[実在チェック]`（`COUNCIL_VERIFY_MODELS`）が、消えたモデルを自動で外す（Ollama も `/api/tags` と突合）。

役割は `council-roles.mjs` がモデル名から自動判定。新モデルを足しても勝手に役が付く。

**召集はお題で変わる（動的ルーティング）**。分類カテゴリと召集する役割の対応も `council-roles.mjs`（`CATEGORIES`）に集約：

| カテゴリ | 召集する役割（critic は常に+1） |
|---|---|
| code（実装・デバッグ） | 実装レビュー＋発散＋速い視点 |
| design（設計・技術選定） | 統括＋発散＋速い視点 |
| fact（事実調査・比較） | 汎用＋速い視点＋統括 |
| writing（文章・命名） | 統括＋発散＋汎用 |
| general（その他） | 統括＋発散＋速い視点 |

速度を考慮し、同じ役割なら軽いモデル（クラウド/小型ローカル）を優先。重いローカル（weight9以上）は
既定1体まで（2026-10-12 以降ローカルは軽い2体のみで現状は該当なし）。不安定なクラウドは weight で後回しになる。

---

## コマンド（会議ハーネスは2本・用途で選ぶ）

### A. UI/UXデザイン会議（kimito.link 用）
```powershell
cd C:\Users\info\OneDrive\デスクトップ\Resilio\github\kimitolink-linktree
node scripts/design-council.mjs --task council/login-brief.md
# 誰が参加できるか確認だけ：
node scripts/design-council.mjs --probe
```
- お題は `council/*.md` に書く。出力は `design-council/<お題名>.<日時>.md` に保存。

## ★問いの書き方（2026-08-18 追加・実測で効果を確認）

**観測と解釈を混ぜた1文を書かない。** 司令塔の見立てを事実の顔で書くと、会議は全員が
その枠内で回答し、真因に届かなくなる。次の4ブロックで書くこと。

```
【観測】
  エラー実文言・時刻・実測値・再現手順だけを並べる。
  動詞は「〜が出た」「〜だった」。「〜が死んだ」「〜が原因で」など因果を含む動詞は使わない。
  ★矛盾の材料になりうる観測を削らない（後述の実例では、これが真因到達の鍵だった）。

【司令塔の解釈】※誤診の可能性あり。観測と矛盾したら捨てること
  現時点の見立て。この注記を必ず添える。

【制約】
  予算・締切・変更禁止領域。

【問い】
  解釈の採否も回答者に委ねる形で書く。
  ×「Xをどう直すか」
  ○「観測を説明する真因は何か。Xという見立ての採否も含めて判断せよ」
```

### なぜこう書くのか（2026-08-18 の対照実験）

分類器が壊れた事件で、司令塔が「分類器のモデルが死んだ」という**誤診**を事実として
問いに書いた。同じ4体・同じ情報・同じ統合プロセスで、問いの書き方だけを変えて比較した:

| 条件 | 真因に届いた体 | 会議の最終結論 |
|---|---|---|
| A: 元の問い（解釈を事実として記載） | **0/4** | **誤診のまま確定**（「分類器を廃止してgeneral直行」という誤った処方） |
| B: 上のテンプレで観測/解釈を分離 | 1/4（lead役） | **真因に到達**（「フォールバック機構が動作していない」） |
| C: 元の問い + 「問いを検死せよ」指示 | **0/4** | **逆効果**（1体は指示を無視、1体は「問いの前提は観測と整合」と誤ったお墨付き） |

**効いたのはアンカーを外すこと**であって、プロンプトで「疑え」と命じることではない。
情報量の差ではない点が重要——元の問いにも矛盾の材料（フォールバック鎖の2番目に生存モデルが
居る）は書いてあった。4体は材料を持っていて照合しなかっただけである。

Bで真因に届いた1票は少数意見だったが、統合役が対立点として俎上に載せ、判定で採用した。
**1体でも枠を破れば、合議が拾う。**

注意: Cが示す通り「疑え」型の指示は偽の安心を生む（矛盾を見落としたまま「整合」と宣言する）。
critic の ROLE_DIRECTIVE に検死手順を足す案は、この実測を根拠に**見送っている**。

### 効く型・効かない型（2026-08-18 実会議3事例で検証）

テンプレは万能ではない。**実会議（4体並列＋批判＋統合）で3事例を A/B 比較した結果、到達率は 0/3 → 2/3**。

| 事例 | A: 誤診込みの問い | B: テンプレ適用 |
|---|---|---|
| 分類器が general に落ち続ける | 誤診のまま確定 | **真因に到達** |
| 同一デプロイでAPIとページが食い違う | 取得層の周辺を列挙するに留まる | **「取得層は機能している。境界の問題」と明言＝真因** |
| pnpm install は成功するのに build が落ちる | 到達せず | **到達せず** |

**効く型**: 問いの中に既に矛盾の材料がある誤診。
「APIでは6件・HTMLでは0件」「鎖の2番目に生存モデルが居るのに全落ち」のように、
観測同士が食い違っているのに照合されていない状態。テンプレはこの照合を促す。

**効かない型**: 環境を実測しないと到達できない真因。
pnpm の事例は「`find node_modules/.pnpm/<pkg> -type f | wc -l` が 0」という
ストアの実体を数えて初めて分かるもので、問いに書かれた観測だけからは論理的に導けない。
**こういう問いは会議に投げる前に、司令塔が手を動かして観測を増やすこと。**
会議は「材料の照合」はできるが「材料の採取」はできない。

### B. 汎用会議（何のお題でも）

#### キーの流し込み（これをやらないとクラウド勢が丸ごと欠ける）

★**クラウドのスレッドから会議を回すときは、AI が Remote Control（`start_remote_control`）で会社PCの Claude Code を起こし、
tsuioku-no-kirameki.com で下の手順どおり `node scripts/meeting.mjs` を走らせる**（会議の鍵は PC の User 環境変数にだけあり、クラウドには無い）。
結果の `answers.json` は同じセッションに読ませて要点だけ受け取る。PC が切れているときは人に頼まず、つながってから AI がやり直す。

APIキーは**User scopeの環境変数**に置いてあり、素で `node` を起動しても読めない。
PowerShellで User scope からプロセスへ流してから起動する（2026-08-25 実機で確認した手順）:

```powershell
Set-Location "C:\Users\info\OneDrive\デスクトップ\Resilio\github\tsuioku-no-kirameki.com"

# 要るキー名は meeting.mjs から機械的に出す（一覧をこの手順書に書かない＝腐らせない）
$names = (Select-String -Path scripts/meeting.mjs -Pattern 'process\.env\.([A-Z0-9_]+)' -AllMatches).Matches |
         ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique |
         Where-Object { $_ -notlike 'COUNCIL_*' -and $_ -notlike 'MEETING_*' }
foreach ($n in $names) {
  $v = [Environment]::GetEnvironmentVariable($n, 'User')
  if ($v) { Set-Item -Path "env:$n" -Value $v }
}

node scripts/meeting.mjs path\to\question.txt --out answers.json
```

> **★起動直後の召集ログを必ず見る。** `召集 N体（最大M）` と、その手前の `[実在チェック]` 行。
> 除外されたモデルが居たら**そのぶん会議は薄くなっている**。無言で欠けるので気づかないと事故る。
>
> ※ 旧版には `node scripts/council-env.mjs` を使えと書いてあったが、**そのスクリプトは実在しない**
> （2026-08-25確認）。上のPowerShell手順が実際に動く方法。

#### 実行

```powershell
node scripts/meeting.mjs --q "ここに問いを書く"
# ファイルで渡す / 結果をJSON保存：
node scripts/meeting.mjs path\to\question.txt --out answers.json
```

結果JSONの構造は `j.rounds.routed[]`（各要素 `{label, role, ms, answer, rebutted}`）。`answer` が本文。

**既定で動的ルーティングが効く（2026-06-17〜）**: お題を1体で分類し、その種類に効く3〜4体だけ召集する。
全員集合（13体）を毎回起こして重いローカルがタイムアウト脱落していた問題を解消。実測で
**総時間 486秒→154秒・成功率 46%→75%・批判の質も向上**。批判役は他メンバーの結論を読んで1往復する。

| env スイッチ | 効果 |
|---|---|
| （無指定） | 動的ルーティング＋批判役1往復（既定・推奨） |
| `COUNCIL_FAST=1` | 批判役が重いローカルなら速いクラウドに差し替え（深さより速度。最速） |
| `COUNCIL_FULL=1` | 従来の全員集合に戻す（ルーティング無効） |
| `COUNCIL_AB=1` | ルーティング選抜と全員集合の両方を回して並べる（新旧比較） |
| `COUNCIL_ROLES=0` | 役割注入そのものを切る（素の問いだけ投げる） |
| `COUNCIL_MAX_MEMBERS=N` | 召集する最大人数（既定4） |
| `COUNCIL_MAX_HEAVY=N` | 重いローカルを1ラウンドに何体まで入れるか（既定1） |
| `COUNCIL_VERIFY_MODELS=0` | **起動時ライブ実在チェックを切る**（既定ON）。既定では groq/gemini の `/models` を1回叩き、幻覚/廃止モデルを自動除外する（2026-07-01追加。検証不能なプロバイダは素通し・会議は止めない） |
| `COUNCIL_DEDUP=0` | **回答の重複排除を切る**（既定ON）。既定では統合・表示の前に「ほぼ同一の素回答」を1つに畳む（文字bigramのJaccard≥0.82。畳んだ件数はログに出す）。2026-07-01追加 |
| `COUNCIL_DEDUP_THRESHOLD=0.9` | 重複と見なす類似度の閾値（既定0.82・高いほど厳しく畳まない） |

**質向上スイッチ（2026-06-22 追加・既定OFF＝従来動作）**: エンジン（地頭）は変えず議論の回し方を改善する。副作用は時間増と重いローカルのTOリスク増。

| env スイッチ | 効果 |
|---|---|
| `COUNCIL_QUALITY=1` | 下の4つをまとめてON（推奨プリセット）。速度より質 |
| `COUNCIL_SAMPLES=N` | ④各メンバーをN回引いて最も中身のある回答を採用（既定1＝従来）。時間が約N倍 |
| `COUNCIL_CRITICS=N` | ③批判役を最大N体に増やす（別頭脳のクラウドを足す。重いローカルは増やさない） |
| `COUNCIL_REVISE=1` | ①批判を受けて、指摘された側が2巡目で自案を修正する |
| `COUNCIL_SYNTH=1` | ②統括(lead)役が全回答を読んで最後に1案へ統合する（`[統合]`ラベル付きで出力）。統合文は「## 統合の手順」の下に (1)対立点 (2)判定 (3)少数意見 (4)自己検証 を書いてから4見出しの最終案を書く。手順か見出しが欠けた統合は次の候補へ回し、全員欠けたら `[統合・手順欠け]` のラベルで残す（欠けた手順は `stepsMissing` に記録。司令塔が補うこと）。統合役への指示文は `council-synth.mjs` にあり、モデル名から決まる役割文は使わない（2026-11-10・tsuioku-no-kirameki.com PR #595） |

```powershell
# 最速で回したいとき：
$env:COUNCIL_FAST=1; node scripts/meeting.mjs --q "ここに問いを書く"
# じっくり質を上げたいとき（時間は数倍）：
$env:COUNCIL_QUALITY=1; node scripts/meeting.mjs --q "ここに問いを書く"
```

---

## 効いている仕掛け（CL4R1T4Sの思想だけ実装・コピペはしていない）

1. **役割の個別注入** — 各モデルに役割専用の指示を出す。批判役は賛成禁止・最低1つ穴を指摘。
2. **出力フォーマット固定** — `結論 → 根拠 → 反論・リスク → 具体案` の4ブロック。
3. **お題側のフォーマットを尊重** — お題が独自の出力指定を持つ場合（例: login-brief.md）、既定の型は足さない。
4. **役割定義は1か所** — `council-roles.mjs`（各scriptディレクトリに同名）。挙動を変えるならここを直す＝各スクリプトは触らない。

---

## 複数PCでOllamaを分散する（2026-09-08追記）

**状態: 方針確定・コード変更不要と確認済み。実機側の設定はPC個別に必要（未実施）。**

`tsuioku-no-kirameki.com/scripts/meeting.mjs`は既に`OLLAMA_HOST`環境変数に対応済み
（`let OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434'`の行、実測確認済み）。
スキームなし（`192.168.x.x:11434`）でも自動で`http://`を補うため、
**追加のコード変更なしに別PCのOllamaを呼べる**。

### 前提: OneDriveは使わない

複数PC間のファイル共有・連携は**OneDrive同期に頼らない**（PCが重くなるため。ユーザー方針）。
ここで説明する方式は、OneDriveを一切使わずネットワーク経由の直接通信だけで完結する。

### やり方

1. **LLMを動かす側のPC**（例: GPU搭載機、または常時稼働させたい専用機）で、Ollamaを
   外部から到達可能にする:
   ```powershell
   # そのPCのUser環境変数としてOLLAMA_HOSTを0.0.0.0にする（既定は127.0.0.1限定=外部から見えない）
   [Environment]::SetEnvironmentVariable('OLLAMA_HOST', '0.0.0.0:11434', 'User')
   # 設定後はOllamaを再起動（タスクトレイから終了→再度起動）
   ```
   Windowsファイアウォールで`11434`番ポートの受信を許可する必要がある場合がある。
2. **呼び出す側のPC**（司令塔Claudeが動いている側）で、会議実行時だけ環境変数を
   一時的に上書きする（Userスコープの既定値は変更しない——他の用途に影響するため）:
   ```powershell
   $env:OLLAMA_HOST = "http://<LLM側PCのIPアドレス>:11434"
   node scripts/meeting.mjs "<council-question.txtのフルパス>" --out "<出力先>"
   ```
3. **疎通確認**（会議を回す前に必ず先にこれで到達性を見る）:
   ```powershell
   curl -m5 http://<LLM側PCのIPアドレス>:11434/api/tags
   ```
   到達できなければ、同じネットワーク（Wi-Fi/LAN）に両方が繋がっているか、
   ファイアウォールで塞がれていないかを疑う。

### 使いどころの判断

- **GPU無し・非力なPC**: 会議参加は諦め、`ollama pull`済みの7B以下小型モデルの
  CPU推論専用機として、gmail-watch的な軽量常駐タスクの実行環境に回す方が現実的
  （大きいモデルのCPU推論は遅すぎて会議のタイムアウトに引っかかりやすい）。
- **GPU搭載PC**: そのPCのOllamaを`0.0.0.0`公開し、他のPC（非力なノートPC等）から
  会議のローカルメンバーとして呼ぶ構成が有効。

---

## つまずき対策

| 症状 | 対処 |
|---|---|
| **回答が「We need answer in Japanese…」「1. **Analyze the Request:**」で始まる／統合が肥大する／日報で失敗0%なのに回答が薄い** | 推論モデルが上限(max_tokens 1600)を推論で使い切り、**最終回答に至る前の独白が回答として採用**されていた（2026-10-17、実会議で cloudflare/gpt-oss-20b 4787字・glm-4.7-flash 5975字・nvidia/deepseek-v4.1-flash 5898字）。meeting.mjs は `finish_reason=length` で本文が空の reasoning を**採用せず失敗として数える**ようになった（tsuioku-no-kirameki.com PR #382）。対処は名簿(council-lineup.mjs)の opts で推論を抑える: gpt-oss は `reasoning_effort:'low'`、qwen3 は `reasoning_effort:'low'`+`max_tokens`、DeepSeek 系は `chat_template_kwargs:{enable_thinking:false}`。**新しい推論モデルは「200が返る・速い」だけで採らず、本番の上限(1600)で finish=stop かつ本文が空でないことを実会議で確かめる** |
| ローカルが0体・参加できない | Ollama が起動しているか確認（`http://127.0.0.1:11434`）。停止していてもクラウドのみで回るので続行してよい |
| クラウド勢が出ない | キー未設定か、User scopeのキーがプロセスに流れていない。**キーはPowerShellでUser scopeから流し込む**（下の「キーの流し込み」参照）。**必要なenvの一覧をここに書かないこと** — 腐る。実際に要るキー名は `grep -oE "process\.env\.[A-Z0-9_]+" scripts/meeting.mjs | sort -u` で機械的に出す |
| OpenRouter が 429 | 無料枠の混雑。予備の1票なので無視してよい（他は止まらない） |
| 役割を切りたい（従来動作に戻す） | 汎用会議で `COUNCIL_ROLES=0` を付けて実行 |
| ローカルモデルが事実を誤る | 仕様。司令塔の Claude が裏取りする前提。最終判断は鵜呑みにしない |
| ローカルのモデルを変えたい | 汎用会議で `MEETING_LOCAL_MODELS="modelA,modelB"` を env に |
| ルーティングの分類が外れる | 重要なお題は `COUNCIL_FULL=1` で全員集合に。分類器は最速クラウド1体が担当 |
| とにかく遅い | `COUNCIL_FAST=1`（批判役もクラウド化）。重いローカルが律速なので効く |
| **会議後にPCが固まる・カクつく** | 多くは「会議の多重起動」or「Ollamaランナーのゾンビ化」。`npm run council:cleanup` で「ゾンビ会議停止＋モデルアンロード＋ゾンビ停止＋Temp掃除」。`ollama本体`とMCPの`node`には触れない安全設計 |
| **（旧名簿の事例・現在ローカルは軽量2体のみ）複数指示・別チャットで並列に会議を回すと固まる** | 原因は重いローカル(deepseek-r1/31b≒VRAM10GB)を複数会議が奪い合いVRAM12GBでスワッシング。**会議は並列OK（拒否しない）**。重いローカルだけPC全体で同時1体までに制限し、2本目は重いローカルを**自動でクラウドに振り替え**て固まりを回避。`COUNCIL_MAX_HEAVY_SLOTS=N`(既定1・0で重いローカル全面禁止)。それでも固まったら `npm run council:cleanup` |
| **Cloudflare の glm-5.2 / kimi-k2.7-code が会議で落ちる** | 2026-06-27 のQUALITY会議(`COUNCIL_FULL=1 COUNCIL_FAST=1 COUNCIL_QUALITY=1`)実機で、**glm-5.2・kimi-k2.7-code は2体とも FAILED(This operation was aborted)**、nemotron-120b のみ成功(ただし61秒と遅い)。単発プローブでは200が返っても、会議の並列負荷＋タイムアウト下では glm/kimi は脱落しやすい。**批判の主力は groq/qwen3-32b・gpt-oss-120b を当てにし、Cloudflare勢は予備票扱い**にするのが安全。実装役(kimi)が要るなら local/qwen2.5-coder を併用 |
| **（旧名簿の事例）`COUNCIL_FAST=1` でも重いローカルが起きて律速** | 2026-06-27 実機で `COUNCIL_FULL=1`+`COUNCIL_FAST=1` でも **deepseek-r1 が critic 以外の枠で起動し360秒**かかり全体を律速。FULL は重いローカルも全員起こすため FAST の差し替えが効ききらない。重要お題で速度も要るなら **FULL を使わず動的ルーティング既定＋`COUNCIL_CRITICS=2`** で別頭脳のクラウド批判を増やす方が安定 |
| **Geminiの回答が100〜130字程度で唐突に途切れる** | `design-council.mjs`（kimitolink-linktree版）の `maxOutputTokens=1800` が原因（2026-08-18実測）。お題を「実測事実を渡す」方針にすると前置きだけで枠を使い切り結論前に切れる。Groq側の`max_tokens`も同じ値だったため両方を4000に変更（コミット56677d4）。他リポの会議ハーネスでも同症状が出たらまずこの定数を疑う |
| **Groqが `does not exist or you do not have access to it` で404** | 会議ハーネスの既定モデル `llama-3.3-70b-versatile` がGroq側で提供終了（2026-08-18確認。§22の「-instant版が実在しない」幻覚問題とは別件＝今回は versatile 版自体が廃止された）。`GROQ_MODEL=openai/gpt-oss-120b` 等、実在するモデルIDを明示指定して回避。**エラーを無視するとメンバーが1体欠けたまま会議が成立してしまう**ので、Groq関連の応答が落ちたら`/models`で実在確認してから使うこと |
| 統合役が「後から追加された設定・オプトアウト機能」を見て「デフォルトで安全」と誤診する | 会議メンバー（groq/gpt-oss-120b等）は、公式CHANGELOGの「〜を無効化する設定を追加した」という行を見ると、**その設定の存在自体を「デフォルトで安全」の証拠として好意的に解釈しがち**。実際は逆で、後から止める設定を追加したのは「デフォルト動作が問題を起こしていたから」であることが多い。実例（2026-09-25, web-ios-android）: Claude Code公式CHANGELOGの `Added a "Workflow keyword trigger" setting in /config to stop the word "workflow" in a prompt from triggering a dynamic workflow` という行を、統合役が「Workflow keyword triggerが既にデフォルトで安全に実装されている」と真逆に解釈し、この誤った前提の上で標準採用を推奨する結論を組み立てた | 会議が引用する公式ドキュメント・設定名は、司令塔が原文を`WebFetch`等で実際に読み、「なぜその設定が後から追加される必要があったか」まで逆方向に裏取りしてから採否を決める。「オプトアウト設定が存在する」＝「デフォルトで安全」ではない |
| CHANGELOGの英語の設定名（例:「keyword trigger」）から設定の実装粒度を推測すると外れる | 設定名の字面だけで「単語トリガーだけを個別に無効化する細かい設定」だろうと推測したが、実際に対象UI（`/config`の日本語表示）を開くと「ダイナミックワークフロー」という機能全体のON/OFFトグル1つで、`~/.claude/settings.json`には`"enableWorkflows": false`という単純なキーが書き込まれるだけだった（単語トリガーだけを止める中間的な設定はUI上には存在しなかった） | 一次情報（公式ドキュメント原文）を読んだだけで設計を確定させない。実際のUI・実際の設定ファイルのキーを見るまでは「たぶんこういう粒度の設定だろう」を確定情報として扱わない |

```powershell
# 会議後にPCが重い／固まるとき（モデル解放＋ゾンビ run.exe 掃除）：
cd C:\Users\info\OneDrive\デスクトップ\Resilio\github\tsuioku-no-kirameki.com
npm run council:cleanup          # 通常（会議中なら中止して警告）
node scripts/council-cleanup.mjs --dry-run   # 何が掃除されるか見るだけ
```

---

## 大事な前提（司令塔Claudeへ）

- ローカル小型モデルは**事実を間違えることがある**（個体の知識限界）。会議の出力は素材であって結論ではない。**必ず統合役が裏取りして1案に収束**させる。
- ★会議メンバーは「事実を知らない」だけでなく「事実の解釈方向を誤る」こともある（2026-09-25確認。詳細は下の「つまずき対策」表）。特に公式ドキュメントの「〜を止める設定を追加した」という記述を「デフォルトで安全」と読み違える誤診パターンに注意。会議が引用する一次情報は司令塔が原文を読み、実際のUI・実際の設定ファイルまで確認してから採否を決める。
- 役割定義・出力フォーマット・批判強制を変えるときは、各スクリプトでなく `council-roles.mjs` を直す。**2リポに実体コピーがあるので両方同期**すること。
  - `kimitolink-linktree/scripts/council-roles.mjs`（UI/UX版・実装役がReact/Tailwind前提）
  - `tsuioku-no-kirameki.com/scripts/council-roles.mjs`（汎用版）
  - ★会議の判断基準 `DESIGN_STANCE`（全役割の system に必ず入る）も両方に**同じ文**で置く。版は `DESIGN_STANCE_VERSION`（2026-10-27版＝
    北極星 LTV÷CPA・ガードレール・無料ユーザーの価値・判断の順番・コード構成7項目・公開前4問）。正本は
    [`09-ai-guidelines.md`「AIへのお願い（守ること）」の「設計方針」](../claude-md/09-ai-guidelines.md)と [`07_GROWTH_METRICS.md`](../ai-rules/07_GROWTH_METRICS.md)。正本の方針が変わったら、両リポの文と版を一緒に更新する
    （各リポの `council-roles.stance.test.*` が要点の欠落を落とす）。
- このHOWTO自体は**正本1つ**（`web-ios-android/docs/ai-workflows/`）。各リポには「正本はここ」という橋渡しの1行だけ置き、HOWTO本文のコピーは作らない。

---
*2026-07-01 ／ 会議で本HOWTO自身の最新化を審議し、司令塔が裏取りして**実装まで完了**。実装3点: (1) `groq/compound`/`compound-mini`(Web検索内蔵)をメンバー追加＝factカテゴリの汎用(実在確認済) (2) **回答dedup**（統合前に文字bigram Jaccard≥0.82の重複を畳む・`COUNCIL_DEDUP`） (3) **起動時ライブ実在チェック**（groq/geminiの`/models`と照合し幻覚/廃止モデルを自動除外・`COUNCIL_VERIFY_MODELS`）。実機smokeで4/4成功・compound応答・実在チェック稼働を確認。却下: Mistral-7B/Llama-3-8b(Groqに実在せず=幻覚)、Docker/Redis化(本ハーネスは純Node・重いローカルの奪い合いは既存heavy-slotセマフォで解決済み)。決定書=`council-upgrade-decision-2026-07-01.md`。役割定義は tsuioku/kimito 両 `council-roles.mjs` に同期済。*
*2026-10-14 ／ メンバー表を実名簿（LINEUP 18体＋ローカル2体）に合わせて書き直し。司令塔の既定を Opus 5.5 に更新。*
*（旧）2026-06-27 ／ Cloudflare Workers AI を5系統目として採用（nemotron-120b=汎用 / glm-5.2=批判 / kimi-k2.7-code=実装。トークン1つで無料・実機裏取り済み）。**会議の実負荷下では nemotron のみ安定、glm/kimi は落ちやすい（つまずき対策の表参照）。***
*2026-06-17 ／ 動的ルーティング導入（分類→必要メンバーだけ召集＋批判役1往復）。実機A/Bで総時間1/3・成功率1.6倍を確認*
