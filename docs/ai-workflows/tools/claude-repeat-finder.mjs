// 重いセッションで「毎回同じことを LLM にやらせている所」を探す。読むだけ・書き込みなし。
// 使い方: node claude-repeat-finder.mjs [開始ISO] [上位セッション数] > 結果.json
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
const since = process.argv[2] || '2026-11-29T06:00:00Z';
const topN = Number(process.argv[3] || 8);
const sinceMs = Date.parse(since);
const w = u => (u.input_tokens||0) + 1.25*(u.cache_creation_input_tokens||0) + 0.1*(u.cache_read_input_tokens||0) + 5*(u.output_tokens||0);
const ctx = u => (u.input_tokens||0) + (u.cache_creation_input_tokens||0) + (u.cache_read_input_tokens||0);
const add = (o,k,v=1)=>{ o[k]=(o[k]||0)+v; };
const top = (o,n=15)=>Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,n);
const cut = (s,n=140)=>String(s??'').replace(/\s+/g,' ').slice(0,n);
const normCmd = c => cut(String(c).replace(/[A-Za-z]:\\[^\s"']+|\/[^\s"']*\/([^\s"'/]+)/g,(m,b)=>b?'…/'+b:'<path>').replace(/\b\d{2,}\b/g,'N').replace(/"[^"]{40,}"/g,'"…"'),100);
const textLen = c => typeof c==='string'?c.length:Array.isArray(c)?c.reduce((a,b)=>a+(b.type==='text'?(b.text||'').length:b.type==='image'?0:JSON.stringify(b).length),0):0;
const hasImg = c => Array.isArray(c)&&c.some(b=>b.type==='image');
const root = join(homedir(),'.claude','projects');
const sessions = [];
for (const proj of existsSync(root)?readdirSync(root):[]) {
  const pdir = join(root,proj); let files=[]; try { files=readdirSync(pdir).filter(f=>f.endsWith('.jsonl')); } catch { continue; }
  for (const f of files) {
    const fp = join(pdir,f); if (statSync(fp).mtimeMs < sinceMs) continue;
    const s = { key: proj+'/'+f.slice(0,8), v:0, turns:0, ctxMax:0, ctxSum:0, compacts:0, human:[], tools:{}, cmds:{}, reads:{}, resultChars:{}, images:{}, tri:{}, skills:{}, last:[] , seen:new Set(), idOf:{} };
    for (const line of readFileSync(fp,'utf8').split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      const t = Date.parse(j.timestamp||''); if (!(t>=sinceMs)) continue;
      if (j.isSidechain) continue;
      if (j.type==='system' && /compact/i.test(j.subtype||j.content||'')) s.compacts++;
      const m = j.message; if (!m) continue;
      if (j.type==='assistant' && m.usage) {
        const id = m.id||j.uuid;
        if (!s.seen.has(id)) { s.seen.add(id); s.v+=w(m.usage); s.turns++; const c=ctx(m.usage); s.ctxSum+=c; if(c>s.ctxMax)s.ctxMax=c; }
        for (const b of Array.isArray(m.content)?m.content:[]) if (b.type==='tool_use') {
          const name=b.name; add(s.tools,name); s.idOf[b.id]=name;
          if (name==='Bash'||/bash|powershell|shell/i.test(name)) add(s.cmds, normCmd(b.input?.command));
          if (/^(Read|.*read_file.*)$/i.test(name)) add(s.reads, cut(b.input?.file_path||b.input?.path,120));
          if (name==='Skill') add(s.skills, b.input?.skill);
          s.last.push(name.replace(/^mcp__[^_]+__/,'')); if (s.last.length>3) s.last.shift();
          if (s.last.length===3) add(s.tri, s.last.join(' > '));
        }
      }
      if (j.type==='user') {
        const c = m.content;
        if (typeof c==='string' && !c.startsWith('<')) s.human.push(cut(c,160));
        else if (Array.isArray(c)) for (const b of c) {
          if (b.type==='text' && !String(b.text).startsWith('<')) s.human.push(cut(b.text,160));
          if (b.type==='tool_result') { const n=s.idOf[b.tool_use_id]||'?'; add(s.resultChars,n,textLen(b.content)); if(hasImg(b.content)) add(s.images,n); }
        }
      }
    }
    if (s.turns) sessions.push(s);
  }
}
sessions.sort((a,b)=>b.v-a.v);
const total = sessions.reduce((a,b)=>a+b.v,0);
const humanRepeat = {};
const out = { since, totalKTok: Math.round(total/1e3), sessions: sessions.slice(0,topN).map(s=>{
  for (const h of s.human) add(humanRepeat, h.slice(0,80));
  return { key:s.key, share: +(s.v/total*100).toFixed(1), kTok:Math.round(s.v/1e3), turns:s.turns, humanMsgs:s.human.length,
    turnsPerHuman: +(s.turns/Math.max(1,s.human.length)).toFixed(1), avgCtxK: Math.round(s.ctxSum/s.turns/1e3), maxCtxK: Math.round(s.ctxMax/1e3), compacts:s.compacts, compactLoop: s.compacts>=10 && s.compacts/s.turns>0.2,
    tools: top(s.tools,12), cmds: top(s.cmds,15), repeatedReads: top(s.reads,10).filter(x=>x[1]>2),
    resultKChars: top(s.resultChars,8).map(([k,v])=>[k,Math.round(v/1e3)]), images: top(s.images,6), skills: top(s.skills,6),
    tri: top(s.tri,10), humanFirst: s.human.slice(0,4), humanLast: s.human.slice(-4) };
}), humanRepeatAcrossTop: top(humanRepeat,15).filter(x=>x[1]>1) };
console.log(JSON.stringify(out,null,1));
