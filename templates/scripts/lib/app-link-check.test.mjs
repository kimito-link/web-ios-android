import { describe, expect, it } from "vitest";
import { checkAppLinks, extractStoreLinks, findAppLinksInSources, storeIdsFromConfig, judgeCoverOnLoad } from "./app-link-check.mjs";
import registry from "./app-links.json" with { type: "json" };

const app = { ascAppId: "6775201794", playPackageName: "com.kimito.link.yukkuriexosome" };

describe("extractStoreLinks", () => {
  it("App Store(名前入り・国なし・itunes)と Google Play(hl が前)を拾う", () => {
    const html = `
      <a href="https://apps.apple.com/jp/app/%E3%82%86/id6775201794?l=ja">a</a>
      <a href="https://apps.apple.com/app/id111111111">b</a>
      <a href="https://itunes.apple.com/jp/app/id222222222">c</a>
      <a href="https://play.google.com/store/apps/details?hl=ja&amp;id=com.kimito.link.yukkuriexosome">d</a>`;
    const r = extractStoreLinks(html);
    expect(r.iosIds).toEqual(["6775201794", "111111111", "222222222"]);
    expect(r.playPackages).toEqual(["com.kimito.link.yukkuriexosome"]);
  });
  it("Safari 用バナー(meta と Next.js の metadata.itunes)を拾う", () => {
    expect(extractStoreLinks('<meta name="apple-itunes-app" content="app-id=6775201794, app-argument=https://x/">').bannerIds).toEqual(["6775201794"]);
    expect(extractStoreLinks("export const metadata = { itunes: { appId: '6775201794' } }").bannerIds).toEqual(["6775201794"]);
  });
});

describe("findAppLinksInSources", () => {
  it("ID を組み立てる書き方(テンプレート文字列)も見つかった扱い", () => {
    const files = [{ path: "src/store.ts", text: "const ID = '6775201794'; export const url = `https://apps.apple.com/jp/app/id${ID}`;" }];
    expect(findAppLinksInSources(files, app).ios).toBe("src/store.ts");
    expect(findAppLinksInSources(files, app).play).toBeNull();
  });
  it("ほかのアプリへのリンクだけなら見つからない", () => {
    const files = [{ path: "a.html", text: '<a href="https://apps.apple.com/jp/app/id6779860644">別アプリ</a>' }];
    expect(findAppLinksInSources(files, app).ios).toBeNull();
  });
});

describe("storeIdsFromConfig", () => {
  it("プレースホルダ・空は null", () => {
    expect(storeIdsFromConfig({ stores: { ascAppId: "<App Storeで作ったアプリのID>", playPackageName: "<Android用の住所>" } })).toEqual({ ascAppId: null, playPackageName: null });
    expect(storeIdsFromConfig({ stores: { ascAppId: 6775201794, playPackageName: "com.a.b" } })).toEqual({ ascAppId: "6775201794", playPackageName: "com.a.b" });
  });
});

describe("checkAppLinks", () => {
  it("公開中なのに導線が無ければ fail(止める)", () => {
    const r = checkAppLinks({ app, live: { ios: true, play: true }, found: { ios: true, play: false, banner: true } });
    expect(r.status).toBe("fail");
    expect(r.missing).toEqual(["Google Play(com.kimito.link.yukkuriexosome)"]);
    expect(r.detail).toContain("15_APP_LINK_FROM_WEB");
  });
  it("両方あってバナーもあれば ok", () => {
    expect(checkAppLinks({ app, live: { ios: true, play: true }, found: { ios: true, play: true, banner: true } }).status).toBe("ok");
  });
  it("iPhone 版が公開中でバナーが無ければ warn", () => {
    const r = checkAppLinks({ app, live: { ios: true, play: true }, found: { ios: true, play: true, banner: false } });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("apple-itunes-app");
  });
  it("公開前のストアは問わない", () => {
    const r = checkAppLinks({ app, live: { ios: false, play: true }, found: { ios: false, play: true, banner: false } });
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("公開前");
  });
  it("公開中か分からず導線が無ければ warn(ネットが無いだけで赤にしない)", () => {
    expect(checkAppLinks({ app, live: { ios: null, play: null }, found: { ios: false, play: false } }).status).toBe("warn");
  });
  it("アプリの ID が無い・Web が無いなら skip", () => {
    expect(checkAppLinks({ app: {}, found: { ios: false, play: false } }).status).toBe("skip");
    expect(checkAppLinks({ app, hasWeb: false, live: { ios: true }, found: { ios: false, play: false } }).status).toBe("skip");
  });
});

describe("app-links.json(アプリがある Web サービスの一覧)", () => {
  it("各行に id・repo・web(https)・ストアの ID のどれかがある", () => {
    const ids = new Set();
    for (const s of registry.services) {
      expect(s.id).toBeTruthy();
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(s.repo).toMatch(/^kimito-link\//);
      expect(s.web.length).toBeGreaterThan(0);
      for (const u of s.web) expect(u).toMatch(/^https:\/\//);
      expect(storeIdsFromConfig({ stores: s }).ascAppId || storeIdsFromConfig({ stores: s }).playPackageName).toBeTruthy();
    }
  });
});

// 2026-12-23 りんく「ニコニコを見習って」「まずはユーザーにとっての使いやすさ」「cvr LTV最大化 cpaの最小化」(15番 §2.5)
describe("出所の印と、開いただけで飛ばす書き方", () => {
  it("印の無いストアのリンクを拾い、ct= / referrer= 付きは拾わない", () => {
    const html = `
      <a href="https://apps.apple.com/jp/app/id6775201794?pt=123&amp;ct=exosome_web_top&amp;mt=8">a</a>
      <a href="https://play.google.com/store/apps/details?id=com.kimito.link.yukkuriexosome&amp;referrer=utm_source%3Dexosome_web">b</a>
      <a href="https://apps.apple.com/jp/app/id111111111">c</a>`;
    expect(extractStoreLinks(html).untagged).toEqual(["https://apps.apple.com/jp/app/id111111111"]);
    expect(extractStoreLinks(html).forcedRedirect).toBe(false);
  });
  it("meta refresh と location.replace でストアへ飛ばすのは拾い、押したときの location.href は拾わない", () => {
    expect(extractStoreLinks('<meta http-equiv="refresh" content="0;url=https://apps.apple.com/jp/app/id6775201794">').forcedRedirect).toBe(true);
    expect(extractStoreLinks("if (isIOS) location.replace('https://apps.apple.com/jp/app/id6775201794')").forcedRedirect).toBe(true);
    expect(extractStoreLinks("btn.onclick = () => { location.href = 'https://apps.apple.com/jp/app/id6775201794' }").forcedRedirect).toBe(false);
  });
  it("ソースでは、導線のあるファイルに印が無ければ untagged に入る", () => {
    const files = [
      { path: "a.html", text: "var APPLE='https://apps.apple.com/jp/app/id6775201794';" },
      { path: "b.html", text: "var u='https://apps.apple.com/jp/app/id6775201794?ct=' + place;" },
    ];
    expect(findAppLinksInSources(files, { ascAppId: app.ascAppId }).untagged).toEqual(["a.html"]);
  });
  it("飛ばしていれば fail、印が無ければ warn、両方そろえば ok", () => {
    const live = { ios: true, play: true };
    const base = { ios: true, play: true, banner: true };
    expect(checkAppLinks({ app, live, found: { ...base, forced: true } }).status).toBe("fail");
    const w = checkAppLinks({ app, live, found: { ...base, tagged: false } });
    expect(w.status).toBe("warn");
    expect(w.missing).toEqual(["store-link-tag"]);
    expect(checkAppLinks({ app, live, found: { ...base, tagged: true } }).status).toBe("ok");
  });
});

// 2026-12-23 りんく「WEBネイティブの切り替えUIXUX ニコ生をみならったものをすべての全体に」(15番 §2.5)
import { checkSwitchReadiness } from "./app-link-check.mjs";
describe("checkSwitchReadiness", () => {
  const ok = { status: 200, text: JSON.stringify({ applinks: { details: [{ appID: "T.x", paths: ["/watch/*"] }] } }) };
  const al = { status: 200, text: JSON.stringify([{ target: { namespace: "android_app", package_name: app.playPackageName } }]) };
  it("そろっていれば空", () => {
    expect(checkSwitchReadiness({ app, aasa: ok, assetlinks: al, bannerContent: "app-id=6775201794, app-argument=https://x/" })).toEqual([]);
  });
  it("Web の画面が 200 で返る AASA は「JSON でない」、404 は「無い」", () => {
    const html = { status: 200, text: "<!doctype html><html>" };
    const r = checkSwitchReadiness({ app, aasa: html, assetlinks: { status: 404, text: "" }, bannerContent: "app-id=6775201794" });
    expect(r[0]).toMatch(/JSON でない/);
    expect(r[1]).toMatch(/assetlinks.json が無い/);
    expect(r[2]).toMatch(/app-argument/);
  });
  it("assetlinks に自分のパッケージが無ければ言う", () => {
    const other = { status: 200, text: JSON.stringify([{ target: { package_name: "com.other" } }]) };
    expect(checkSwitchReadiness({ app, aasa: ok, assetlinks: other })[0]).toMatch(/com.kimito.link.yukkuriexosome が無い/);
  });
});

describe("judgeCoverOnLoad(開いてすぐ画面をふさぐ窓)", () => {
  const vp = 390 * 844;
  it("ニコ動のような中央の窓(画面の4割・アプリの案内)は赤", () => {
    const hit = judgeCoverOnLoad([{ area: vp * 0.45, dialog: true, app: true, text: "アプリは会員登録が不要！" }], vp);
    expect(hit.ratio).toBe(0.45);
  });
  it("下から出る小さな案内(2割)は通す", () => {
    expect(judgeCoverOnLoad([{ area: vp * 0.2, app: true, text: "アプリなら通知が届く" }], vp)).toBe(null);
  });
  it("窓でもアプリの案内でもない固定要素(アプリの外枠・ヘッダー)は見ない", () => {
    expect(judgeCoverOnLoad([{ area: vp, dialog: false, app: false }], vp)).toBe(null);
  });
  it("画面の面積が分からなければ判定しない", () => {
    expect(judgeCoverOnLoad([{ area: 1, dialog: true }], 0)).toBe(null);
  });
});
