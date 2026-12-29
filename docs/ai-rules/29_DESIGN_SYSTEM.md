# 29. 公式デザインシステムを使って UI の基準を揃える

「いい感じに」「プレミアム感を出して」だけでは、AI は見出しの大きさや項目の間隔を画面ごとに決めてしまう。
公式デザインシステムから使う値と使い分けを決めると、同じ役割の要素に同じ余白が付き、何を先に読むかが伝わる。

## 公式資料のどこを見るか

| デザインシステム | 設計に使う強み |
|---|---|
| [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/) | レイアウト、タイポグラフィ、アクセシビリティを踏まえた視覚的な階層 |
| [Google Material Design 3](https://m3.material.io/) | 画面幅に応じたレスポンシブレイアウトと、列構成を切り替えるグリッド |
| [Microsoft Fluent 2](https://fluent2.microsoft.design/) | 4px を基準にした余白と、値を部品間で共有するデザイントークン |
| [IBM Carbon](https://carbondesignsystem.com/) | 用途別に整理された余白のトークンとグリッド |
| [Atlassian Design System](https://atlassian.design/) | 8px を基準にしたスケールと、余白で作る情報のまとまりやリズム |
| [Ant Design](https://ant.design/) | ダッシュボードの指標や表を揃える24カラムのグリッド |

## AI が仕様を決めてから実装する手順

1. 依頼に上の公式 URL を添える。AI は各資料からレイアウト、余白、文字組み、コンポーネントの規則を抽出する。
2. 対象の端末と既存のブランド規定に合わせ、プロジェクトの主軸を **1つ** 選ぶ。例えば iOS なら Apple HIG を主軸にし、他の資料は比較に使う。
3. 次の7項目を、全ページで共有する1つのデザイン仕様書にまとめる。資料同士で値が異なる場合は主軸に合わせ、余白の尺度を統一する。
4. 仕様に沿ってページとコンポーネントを作る。最後に狭い画面と広い画面で同じ部品を見比べ、余白・文字・列・操作の優先順位が仕様と一致するかレビューする。

| 仕様書の項目 | AI が決めること |
|---|---|
| Design Tokens | 色、文字、余白などの値に用途を表す名前を付け、各部品が参照する値を揃える。 |
| Spacing Scale | 4px や 8px などの基準を1つ選び、部品の内側、項目間、セクション間の余白を割り当てる。 |
| Typography Scale | 見出し・本文・注記ごとの文字サイズ、太さ、行間を決める。 |
| Grid System | 画面幅ごとの列数、列間隔、左右の余白を決める。 |
| Visual Hierarchy | 見出し、重要な情報、主な操作の順に何を目立たせるかを決める。 |
| アクセシビリティ基準 | 文字と背景のコントラスト、タッチターゲットの最小寸法と間隔を決め、実際に押せる範囲を確認する。 |
| Responsive Layout | 狭くなったときに何を折り返すか、どの幅で縦に並べるか、読む順序をどう保つかを決める。 |

例えば入力フォームなら、ラベルと入力欄の間を 8px、次の項目までを 16px と決める。
登録画面と編集画面で同じ余白のトークンを使えば、どのラベルがどの欄を指すかを両方で確かめられる。

## コピー用プロンプト

```text
以下の6つのデザインシステムを学習し、プロフェッショナルなUIデザインのベストプラクティスを抽出してください。Apple HIGを主軸とし、ユーザビリティとアクセシビリティを優先してください。他のシステムからスペーシング、グリッド、タイポグラフィ、レスポンシブレイアウトのルールを比較し、矛盾のない一貫したデザイン仕様を作成してください。スペーシングスケールを混在させないこと。作成したルールをすべてのページとコンポーネントに適用し、最後に不整合がないかレビューしてください。

Apple Human Interface Guidelines https://developer.apple.com/design/human-interface-guidelines/
Google Material Design 3 https://m3.material.io/
Microsoft Fluent 2 https://fluent2.microsoft.design/
IBM Carbon https://carbondesignsystem.com/
Atlassian Design System https://atlassian.design/
Ant Design https://ant.design/
```

## 既存の規則との関係

[21. AIスロップを足さない](21_NO_AI_SLOP.md) と、見た目の方向を決める `frontend-design`・`anything-frontend-art-direction` は引き続き適用する。
その方向に沿って、この規則で余白・文字・グリッド・階層を揃える。既存の **本文16px以上、コントラスト4.5:1以上** の基準も維持する。
