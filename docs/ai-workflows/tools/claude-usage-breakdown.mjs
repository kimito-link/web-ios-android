// 今週(リセット後)の Claude 使用を PC の記録から集計する。読むだけ・書き込みなし。
// 使い方: node usage-breakdown.mjs [開始ISO] > 結果.json
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';
const since = process.argv[2] || '2026-11-29T07:00:00Z';
const sinceMs = Date.parse(since);
// 目安の重み(出力=入力の5倍、キャッシュ書込1.25、読込0.1)。モデル間はFable≈Opusの数倍とみなさず生トークンで出す
const w = u => (u.input_tokens||0) + 1.25*(u.cache_creation_input_tokens||0) + 0.1*(u.cache_read_input_tokens||0) + 5*(u.output_tokens||0);
const out = { since, byModel:{}, byProject:{}, byDayHourJST:{}, bySession:{}, scheduledTasks:[], gh:{} };
const add = (o,k,v)=>{ o[k]=(o[k]||0)+v; };
const roots = [join(homedir(),'.claude','projects')];
for (const root of roots) {
  if (!existsSync(root)) continue;
  for (const proj of readdirSync(root)) {
    const pdir = join(root, proj);
    let files=[]; try { files = readdirSync(pdir).filter(f=>f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const fp = join(pdir,f);
      if (statSync(fp).mtimeMs < sinceMs) continue;
      const seen = new Set();
      for (const line of readFileSync(fp,'utf8').split('\n')) {
        if (!line.includes('"usage"')) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        const t = Date.parse(j.timestamp||''); if (!(t>=sinceMs)) continue;
        const m = j.message; if (!m?.usage) continue;
        const id = m.id || j.uuid; if (seen.has(id)) continue; seen.add(id);
        const v = w(m.usage); const model = m.model||'?';
        add(out.byModel, model, v);
        add(out.byProject, proj, v);
        const d = new Date(t+9*3600e3).toISOString().slice(5,13);
        add(out.byDayHourJST, d.slice(0,8)+' '+String(Math.floor(+d.slice(9,11)/4)*4).padStart(2,'0')+'h', v);
        const sk = proj+'/'+f.slice(0,8)+(j.isSidechain?' (sub)':'');
        out.bySession[sk] ??= { v:0, model:{}, first:j.timestamp, entrypoint:j.entrypoint||'' };
        out.bySession[sk].v += v; add(out.bySession[sk].model, model, v);
      }
    }
  }
}
const st = join(homedir(),'.claude','scheduled-tasks');
if (existsSync(st)) for (const n of readdirSync(st)) { try { const s = readFileSync(join(st,n,'SKILL.md'),'utf8'); out.scheduledTasks.push({ name:n, head:s.slice(0,300) }); } catch {} }
const round = o => Object.fromEntries(Object.entries(o).sort((a,b)=>b[1]-a[1]).map(([k,v])=>[k,Math.round(v/1e3)]));
out.byModel = round(out.byModel); out.byProject = round(out.byProject);
out.byDayHourJST = Object.fromEntries(Object.entries(out.byDayHourJST).sort().map(([k,v])=>[k,Math.round(v/1e3)]));
out.bySession = Object.entries(out.bySession).sort((a,b)=>b[1].v-a[1].v).slice(0,40).map(([k,s])=>({k, kTok:Math.round(s.v/1e3), model:round(s.model), first:s.first, ep:s.entrypoint}));
// GitHub Actions で Claude を起動するワークフロー(サブスク枠を使う)の今週の実行
try {
  const repos = JSON.parse(execSync('gh api "users/kimito-link/repos?per_page=100&type=owner" --jq "[.[].name]"',{encoding:'utf8'}));
  for (const r of repos) for (const wf of ['idea-to-pr.yml','claude.yml']) {
    try {
      const res = JSON.parse(execSync(`gh api "repos/kimito-link/${r}/actions/workflows/${wf}/runs?per_page=100&created=>=${since}" --jq "[.workflow_runs[]|select(.conclusion!=\\"skipped\\")|{t:.created_at,c:.conclusion,s:((.updated_at|fromdate)-(.run_started_at|fromdate)),title:.display_title}]"`,{encoding:'utf8',stdio:['ignore','pipe','ignore']}));
      if (res.length) out.gh[r+'/'+wf] = { runs:res.length, minutes:Math.round(res.reduce((a,b)=>a+b.s,0)/60), titles:res.slice(0,5).map(x=>x.t.slice(5,16)+' '+x.title.slice(0,50)) };
    } catch {}
  }
} catch (e) { out.gh.error = String(e).slice(0,200); }
console.log(JSON.stringify(out,null,1));
