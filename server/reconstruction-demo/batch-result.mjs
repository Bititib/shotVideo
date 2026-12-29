import { at, nearest } from './precision-media.mjs';

// Recover formatting only. Never manufacture a closing shot or stretch a truncated reply.
export function decodeReceipt(value) {
  if (typeof value !== 'string' || value.length > 4_000_000) return null;
  // A stream can restart its fenced answer after an unfinished first draft.
  // Take only a standalone, complete last block. Never concatenate fragments.
  return decodeObject(value,true);
}

function decodeObject(value,allowRestart) {
  const fence=allowRestart?value.toLowerCase().lastIndexOf('```json'):-1;
  const prefix=fence>0?value.slice(0,fence).trimStart():'';
  if(fence>0 && (prefix.toLowerCase().startsWith('```json') ||
    (prefix.startsWith('{') && !decodeObject(prefix,false)))) {
    const last=value.slice(fence+7).trim();
    if (last.endsWith('```')) {
      try {
        const answer=JSON.parse(last.slice(0,-3));
        if(answer && typeof answer==='object' && !Array.isArray(answer))return answer;
      } catch { /* Fall through to the first complete object. */ }
    }
  }
  const start=value.indexOf('{');
  if (start<0) return null;
  let quoted=false, depth=0, from=start, result='';
  for(let i=start;i<value.length;i++) {
    const ch=value[i];
    if (quoted && ch==='\\') { i++; continue; }
    if (ch==='"') quoted=!quoted;
    if (quoted) continue;
    if (ch===',') {
      let j=i+1;
      while (j<value.length && /\s/.test(value[j])) j++;
      if (value[j]==='}' || value[j]===']') { result+=value.slice(from,i); from=j; }
    }
    if (ch==='{') depth++;
    if (ch==='}' && --depth===0) {
      try { return JSON.parse(result+value.slice(from,i+1)); } catch { return null; }
    }
  }
  return null;
}

export function shotGrid(m,range) {
  const cuts=m.candidates.filter(c=>c.frame>range.start && c.frame<range.end && c.score>=0.16);
  const frames=[range.start,...cuts.map(c=>c.frame),range.end];
  return frames.slice(1).map((end,i)=>({n:i+1,start:at(m,frames[i]),end:at(m,end)}));
}

// Models sometimes return seconds measured from the proxy start. Convert the whole
// reply together, only if both endpoints agree with a known time basis.
export function alignBatch(m,range,data) {
  if (!Array.isArray(data?.shots) || !data.shots.length) return data;
  const a=at(m,range.start), b=at(m,range.end);
  // Only accept a complete ordered set of source references.
  if (data.shots.some(s=>s?.n!=null)) {
    const grid=shotGrid(m,range);
    if(data.shots.length===grid.length && data.shots.every((s,i)=>Number(s?.n)===i+1)) {
      return {...data,shots:data.shots.map((s,i)=>({...s,...grid[i]}))};
    }
  }
  const left=at(m,range.left), right=at(m,range.right);
  const numeric=v=>typeof v==='string' && /^\d+(\.\d+)?s?$/.test(v.trim()) ? parseFloat(v) : v;
  const first=numeric(data.shots[0]?.start), last=numeric(data.shots.at(-1)?.end);
  if (![first,last].every(Number.isFinite)) return data;
  const match=[[a,b,0],[left,right,0],[a-left,b-left,left],[0,right-left,left],[0,b-a,a]]
    .find(([x,y])=>Math.abs(first-x)<=0.05 && Math.abs(last-y)<=0.05);
  if (!match) return data;
  const shift=match[2];
  function convert(s) {
    const start=numeric(s?.start),end=numeric(s?.end);
    if(!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return {...s,start:start+shift,end:end+shift};
  }
  const shots=[];
  let prev;
  for(const raw of data.shots) {
    const s=convert(raw);
    if(!s || s.end<=s.start || (prev!==undefined && Math.abs(s.start-prev)>0.04)) return data;
    if(prev!==undefined) s.start=prev;
    prev=s.end;
    if(s.end<=a || s.start>=b) continue;
    s.start=shots.length ? at(m,nearest(m,s.start)) : a;
    s.end=at(m,nearest(m,Math.min(s.end,b)));
    if (s.end<=s.start) return data;
    shots.push(s);
  }
  if (!shots.length || Math.abs(shots.at(-1).end-b)>0.05) return data;
  shots.at(-1).end=b;
  const events=list=>Array.isArray(list)?list.map(convert).filter(Boolean):[];
  return {...data,shots,utterances:events(data.utterances),screenText:events(data.screenText)};
}

// The global pass can suggest aliases, but cannot create cast, merge products
// into people or combine two people seen in the same shot.
export function reconcileCast(analysis,groups) {
  if (!Array.isArray(groups)) return;
  const roles=new Map(analysis.characters.map(r=>[r.id,r]));
  const used=new Set();
  for(const group of groups) {
    if(!Array.isArray(group?.ids) || !group.evidence?.trim?.()) continue;
    const ids=new Set(group.ids);
    const keep=roles.get(group.ids[0]);
    if(!keep || ids.size<2 || [...ids].some(id=>used.has(id)||roles.get(id)?.kind!==keep.kind)) continue;
    if(analysis.shots.some(s=>new Set(s.characters.filter(id=>ids.has(id))).size>1)) continue;
    const names=[...ids].map(id=>roles.get(id).name);
    keep.aliases=names.filter(n=>n!==keep.name);
    keep.identityEvidence=group.evidence;
    for(const id of ids) { used.add(id); if(id!==keep.id) roles.delete(id); }
    for(const line of analysis.lines) if(names.includes(line.speaker)) line.speaker=keep.name;
    for(const shot of analysis.shots) {
      shot.characters=[...new Set(shot.characters.map(id=>ids.has(id)?keep.id:id))];
      shot.speaker=[...new Set(shot.speaker.split('、').map(n=>names.includes(n)?keep.name:n))].join('、');
    }
  }
  analysis.characters=[...roles.values()];
}
