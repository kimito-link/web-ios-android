// check-video.mjs の回帰テスト（ffmpeg が無くても走る。stderr は 2026-12-04 に ffmpeg 7 で実際に取った出力）。
// 何を守るか: 黒い画面・止まった画面・音量の読み取りを壊さない。特に「最後まで止まった画面」を見落とさない。
import { describe, expect, it } from 'vitest';
import { parseBlack, parseFreeze, parseLoudness } from './check-video.mjs';

describe('parseBlack', () => {
  const s = '[blackdetect @ 0x7f] black_start:6 black_end:7.96 black_duration:1.96\n';
  it('黒い区間を読む', () => expect(parseBlack(s, 8)).toEqual([[6, 7.96]]));
  it('冒頭0.3秒のフェードは数えない', () =>
    expect(parseBlack('black_start:0 black_end:0.25 black_duration:0.25', 8)).toEqual([]));
  it('壊れた入力でも落ちない', () => expect(parseBlack(undefined, 8)).toEqual([]));
});

describe('parseFreeze', () => {
  it('途中で止まって動き出す区間', () => {
    const s = 'lavfi.freezedetect.freeze_start: 0\nlavfi.freezedetect.freeze_duration: 10\nlavfi.freezedetect.freeze_end: 10\n';
    expect(parseFreeze(s, 13)).toEqual([[0, 10]]);
  });
  it('最後まで止まったまま（freeze_duration が出ない）も見落とさない', () => {
    expect(parseFreeze('lavfi.freezedetect.freeze_start: 0\n', 10)).toEqual([[0, 10]]);
  });
  it('止まりが無ければ空', () => expect(parseFreeze('frame= 100', 10)).toEqual([]));
});

describe('parseLoudness', () => {
  const s = `  Integrated loudness:
    I:         -47.8 LUFS
    Threshold: -57.8 LUFS

  True peak:
    Peak:      -43.7 dBFS`;
  it('統合ラウドネスと真のピークを読む', () => expect(parseLoudness(s)).toEqual({ I: -47.8, P: -43.7 }));
  it('読めなければ NaN（合格にしない）', () => {
    const r = parseLoudness('');
    expect(Number.isNaN(r.I) && Number.isNaN(r.P)).toBe(true);
  });
});
