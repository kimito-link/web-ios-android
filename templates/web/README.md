# templates/web/ — Web→アプリDL導線の金型

ホームページ（紹介サイト/LP）から **App Store・Google Play へのインストールを最大化** する
導線の金型。Exosome (`yukkuri-exosome.link`) で実装・ブラウザ検証済み。
設計根拠（確証された知見・反証された定説）は
[`../../_docs/web-to-app-install-best-practices.md`](../../_docs/web-to-app-install-best-practices.md)。

## 中身

| ファイル | 役割 | アプリ固有値の扱い |
| --- | --- | --- |
| `app-download-section.html` | DL導線本体（Capacitor判定・UA出し分け・公式バッジ・mountスクリプト） | `{{ascAppId}}` / `{{playPackageName}}` / `{{productionUrl}}` を置換 |
| `app-download.css` | バッジ・カードのスタイル（見える高さを48pxにそろえる。Google の PNG は余白込みで72px） | `{{primaryColor}}` / `{{accentColor}}` を置換 |
| `app-open-button.html` | 中身のあるページ用の「アプリで開く」（スマホだけ・操作の並びに小さく・開く用のサブドメインへ・出所の印付き。ニコ生に倣う） | `{{appOpenOrigin}}` / `{{serviceId}}`、`data-page` / `data-content-id` |
| `app-pitch-sheet.html` | アプリの得を伝える下からの案内（スマホだけ・画面の下3割まで・暗幕なし・2ページ目からか `data-app-pitch` を押したとき・14日出さない。ニコ動の訴求の中身だけ取る、15番 §2 の8） | `app-open-button.html` と同じ＋`{{pitchHeadline}}` / `{{pitchPoint1}}` / `{{pitchPoint2}}`（`app.config.json` の `stores.appPitch`） |
| `app-open-fallback.html` | 開く用の住所でアプリが入っていない人が見るページ（その端末のストア1つと「Web のまま見る」。自動で飛ばさない） | `app-download-section.html` と同じ＋`{{appName}}` / `{{helpUrl}}` |
| `app-switch-meta.html` | 中身のあるページの `<head>`: その中身を指す apple-itunes-app の app-argument・al:*・og:url（ニコ生の番組ページと同じ。15番 §2.5） | `{{ascAppId}}` / `{{appName}}` / `{{playPackageName}}` / `{{pageUrl}}` |
| `fetch-store-badges.mjs` | 公式の日本語バッジ（Apple SVG / Google PNG）を公式ソースから取得 | 無改変（出力先だけ引数で指定可） |

## 使い方

1. **公式バッジを取得**（アプリのリポジトリ直下で実行）:
   ```
   node <このキット>/templates/web/fetch-store-badges.mjs src/images/store-badges
   ```
   → `apple-appstore-ja.svg` と `google-play-ja.png` が入る。**画像は改変しない**。

2. **CSS をコピー**して `{{primaryColor}}` `{{accentColor}}` を `app.config.json` の
   `brand.*` の値に置換し、サイトの CSS として読み込む（例: `css/app-download.css`）。

3. **`<head>` に Smart App Banner メタを追加**（iOS Safari のみ作用・他は無視・Capacitor内では無害）:
   ```html
   <meta name="apple-itunes-app" content="app-id={{ascAppId}}, app-argument={{productionUrl}}">
   ```

4. **`app-download-section.html` の中身をホームページに挿入**し、プレースホルダを置換:
   - `{{ascAppId}}` = `stores.ascAppId`
   - `{{playPackageName}}` = `stores.playPackageName`
   - `{{productionUrl}}` = `https://` + `identity.productionDomain` + `/`
   - `{{serviceId}}` = `templates/scripts/lib/app-links.json` の id、`{{appleProviderToken}}` = `stores.appleProviderToken`（無ければ `''`）
   - 置いた場所ごとに `data-place`（top・footer など）を変える。ストアのリンクに `ct=` / `referrer=` が付き、場所ごとに入手が数えられる
   - **片方のストアにしか無いアプリ**（例: Google Play だけ公開中）は、無い方を空文字 `''` にする。
     無い方のバッジは出ず、その端末（Play だけなら iPhone）では導線ごと出ない（他OSのストアへ送らない）。
     App Store に無いなら手順3の Smart App Banner メタも置かない。

   置き場所は **ファーストビュー固執より、機能説明・社会的証明・プライバシー訴求の
   各セクション後に置く / 反復する** 方がインストールに効く（健康・セルフケア系は
   特に「読んでから決める」ため）。詳細は KB 参照。

5. **アプリの得を一言で言えるなら `app-pitch-sheet.html`** を全ページの `</body>` の前に入れ、`app.config.json` の `stores.appPitch` に本当の得を書く（空なら出ない）。
   アプリの方が良くできる操作のボタンに `data-app-pitch` を付けると、押したその場で出る。
5. **中身のあるページ（動画・記事・プロフィールなど）には `app-open-button.html`** を共有ボタンなどの並びに入れる。
   開く用のサブドメイン（例 `open.<本番ドメイン>`）に AASA（`apple-app-site-association.example`）と assetlinks を置き、
   アプリが入っていないときは `app-open-fallback.html` を返す。アプリ側はそのパスで同じ画面を開く。

## 守ること（ガイドライン由来・破ると規約違反リスク）

- **開いただけでストアへ飛ばさない・全画面でふさがない。** Web はそのまま使え、ストアへは押したときだけ（`check-app-link.mjs` が fail）。

- **公式バッジを使う。自作ダウンロードボタンで代替しない。** バッジ画像は無改変。
- **Google バッジを App Store バッジより小さくしない**（同寸以上）。Google の公式 PNG は周りに余白があるので、48px にすると見える部分が約32pxになり小さく見える。CSS は Google だけ 72px＋負のマージンで、見える高さを 48px にそろえている（`.store-badge--play`）。
- **Apple バッジの "App Store" は英語のまま**。日本語化は「で入手」部分のみ（公式アセットがそうなっている）。
- **アプリ内（Capacitorネイティブ）では非表示**。導線HTMLが自動でそうする。
- **健康/医療系アプリ**は、プライバシー（端末内のみ・第三者提供なし等）を導線の安心材料として明記する。

## 検証（Exosome での実測）

- 両バッジが 48px で正しくレンダリング（Apple 131px / Google 124px 幅）。★ただし Google は余白込みの高さなので、見える部分は約32pxで小さく見えていた → 2026-11-22 に `.store-badge--play`（72px＋負のマージン）で見える高さを 48px にそろえた。
- UA 出し分け: iPhone/iPad→App Store単独 / Android→Play単独 / Windows/Mac→両方+案内文。
- コンソールエラーなし。Capacitor 実行時は非表示。
