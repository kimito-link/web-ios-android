import { describe, it, expect } from 'vitest';
import { planAscRejectIssues, ascRejectKey, ascRejectTitle, compareVersions, liveVersion } from './asc-reject-issues.mjs';
import { writeAutoMark } from './issue-upsert.mjs';

const B = 'com.example.app';
const rej = (v, state = 'REJECTED') => ({ versionString: v, state, platform: 'IOS' });
const cur = (v, state) => ({ versionString: v, state, platform: 'IOS' });
const marked = (number, v, state = 'open') => ({
  number,
  state,
  title: ascRejectTitle(B, rej(v)),
  body: writeAutoMark('x', { key: ascRejectKey(B, v), count: 1, platform: 'IOS' }),
});

describe('compareVersions / liveVersion', () => {
  it('数字で比べる', () => {
    expect(compareVersions('1.10', '1.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.1', '1.0')).toBe(-1);
  });
  it('販売中の一番新しい版', () => {
    expect(liveVersion([cur('1.0', 'READY_FOR_SALE'), cur('1.2', 'REJECTED'), cur('1.1', 'READY_FOR_SALE')])).toBe('1.1');
    expect(liveVersion([cur('1.0', 'REJECTED')])).toBe(null);
  });
});

describe('planAscRejectIssues', () => {
  it('新しい却下は1件立てる（同じ版が2回出ても1件）', () => {
    const p = planAscRejectIssues({ report: { bundleId: B, rejections: [rej('1.0'), rej('1.0')], currentStates: [] }, issues: [] });
    expect(p.create).toHaveLength(1);
  });
  it('同じ鍵があれば閉じていても立て直さない', () => {
    const p = planAscRejectIssues({ report: { bundleId: B, rejections: [rej('1.0')], currentStates: [] }, issues: [marked(5, '1.0', 'closed')] });
    expect(p.create).toHaveLength(0);
    expect(p.resolve).toHaveLength(0);
  });
  it('その版かより新しい版が販売中なら立てず、開いていれば閉じる', () => {
    const report = { bundleId: B, rejections: [rej('1.0')], currentStates: [cur('1.1', 'READY_FOR_SALE')] };
    const p = planAscRejectIssues({ report, issues: [marked(7, '1.0')] });
    expect(p.create).toHaveLength(0);
    expect(p.resolve).toEqual([{ number: 7, version: '1.0', live: '1.1' }]);
  });
  it('古い版だけ販売中なら閉じない', () => {
    const report = { bundleId: B, rejections: [rej('1.1')], currentStates: [cur('1.0', 'READY_FOR_SALE')] };
    const p = planAscRejectIssues({ report, issues: [marked(8, '1.1')] });
    expect(p.resolve).toHaveLength(0);
  });
  it('印の無い同じタイトルの旧 Issue は引き取る', () => {
    const legacy = { number: 3, state: 'OPEN', title: ascRejectTitle(B, rej('1.0')), body: 'old' };
    const p = planAscRejectIssues({ report: { bundleId: B, rejections: [rej('1.0')], currentStates: [] }, issues: [legacy] });
    expect(p.create).toHaveLength(0);
    expect(p.adopt.map((a) => a.number)).toEqual([3]);
  });
  it('別アプリの Issue には触らない', () => {
    const other = { number: 9, state: 'open', title: 't', body: writeAutoMark('x', { key: ascRejectKey('com.other', '1.0') }) };
    const p = planAscRejectIssues({ report: { bundleId: B, rejections: [], currentStates: [cur('9.0', 'READY_FOR_SALE')] }, issues: [other] });
    expect(p.resolve).toHaveLength(0);
  });
});
