import { describe, it, expect } from 'vitest';
import { decide, findWindowSpawns } from './guard-console-window.mjs';

describe('guard-console-window', () => {
  it('2026-12-14 の実例(Start-Process powershell -WindowStyle Hidden)を止める', () => {
    const line = "$p=Start-Process powershell.exe -ArgumentList @('-STA','-NoProfile','-WindowStyle','Hidden','-File',\"$D\\se.ps1\") -PassThru";
    expect(findWindowSpawns(line)).toHaveLength(1);
    expect(decide('Write', { file_path: 'C:\\x\\run.ps1', content: line })).toMatch(/止めました/);
  });
  it('コマンドの中の Start-Process pwsh / cmd / .cmd を止める', () => {
    expect(decide('Bash', { command: "powershell -Command \"Start-Process pwsh -WindowStyle Hidden -ArgumentList '-File','a.ps1'\"" })).toBeTruthy();
    expect(decide('PowerShell', { command: 'Start-Process cmd.exe "/c x"' })).toBeTruthy();
    expect(decide('PowerShell', { command: 'Start-Process -FilePath "C:\\a b\\run.cmd"' })).toBeTruthy();
    expect(decide('PowerShell', { command: 'saps node -ArgumentList x.js' })).toBeTruthy();
  });
  it('-NoNewWindow・wscript・GUI のプログラム・window-ok は通す', () => {
    expect(decide('PowerShell', { command: 'Start-Process pwsh -NoNewWindow -ArgumentList x' })).toBeNull();
    expect(decide('PowerShell', { command: "Start-Process wscript.exe -ArgumentList '//B','a.vbs'" })).toBeNull();
    expect(decide('PowerShell', { command: 'Start-Process notepad.exe' })).toBeNull();
    expect(decide('PowerShell', { command: 'Start-Process chrome.exe -ArgumentList "--app=x.cmd"' })).toBeNull();
    expect(decide('PowerShell', { command: 'Start-Process cmd.exe # window-ok: 人が見るターミナルを開く' })).toBeNull();
  });
  it('行継続(バッククォート)をつないで見る', () => {
    expect(findWindowSpawns('Start-Process `\n  -FilePath pwsh `\n  -ArgumentList x')).toHaveLength(1);
    expect(findWindowSpawns('Start-Process `\n  -FilePath pwsh `\n  -NoNewWindow')).toHaveLength(0);
  });
  it('対象外のツール・拡張子・Start-Process の無いものは通す', () => {
    expect(decide('Write', { file_path: 'a.md', content: 'Start-Process pwsh' })).toBeNull();
    expect(decide('Read', { file_path: 'a.ps1' })).toBeNull();
    expect(decide('Bash', { command: 'pwsh -NoProfile -File a.ps1' })).toBeNull();
    expect(decide('Bash', {})).toBeNull();
  });
  it('Edit は new_string だけを見る', () => {
    expect(decide('Edit', { file_path: 'a.ps1', old_string: 'Start-Process pwsh', new_string: 'Start-Process pwsh -NoNewWindow' })).toBeNull();
    expect(decide('Edit', { file_path: 'a.psm1', old_string: 'x', new_string: 'Start-Process powershell' })).toBeTruthy();
  });
});
