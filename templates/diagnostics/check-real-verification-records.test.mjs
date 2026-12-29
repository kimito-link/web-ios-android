// 別AIレビューの記録だけの PR で「実地」を求めない（2026-12-29 #580 で赤になった）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, EXIT } from './check-real-verification.mjs';

test('.cross-review/*.json だけの PR は実地を求めない', () => {
  assert.equal(judge({ files: ['.cross-review/20261229-67e620d2.json', '.cross-review/20261229-ac6e3ab9.json'], text: '' }).exit, EXIT.PASS);
});

test('記録と一緒にコードが変われば実地を求める', () => {
  assert.equal(judge({ files: ['.cross-review/a.json', 'src/app.mjs'], text: '' }).exit, EXIT.FAIL);
});
