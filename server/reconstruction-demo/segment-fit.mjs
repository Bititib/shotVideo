import { durationValues } from '../../shared/segmentGeneration.mjs';

const round = seconds => Math.round(seconds * 1000) / 1000;
const cuePattern = /^[ \t]*(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)秒?\s*[｜|]\s*S(\d+[a-z]?)(?![\da-z])/gm;
const source = cue => cue.sourceId || cue.id.replace(/[a-z]$/, '');

// An alternative generation plan is a projection of the saved, complete
// director draft. Never write it back to the delivery or its locked text.
export function fitDirectorPart(part, shots, body, lines, rule) {
  const seconds = durationValues(rule);
  const limit = seconds.at(-1);
  if (!limit || part.target <= limit) return {};
  const fail = issue => ({ issue });
  const marks = [...body.matchAll(cuePattern)];
  const timeline = part.timeline || [];
  if (!timeline.length || marks.length !== timeline.length || marks.some((m,i) =>
    m[3] !== timeline[i]?.id || Math.abs(+m[1]-timeline[i].start) > 0.001 ||
    Math.abs(+m[2]-timeline[i].end) > 0.001 || +m[2] <= +m[1] ||
    Math.abs(+m[1]-(i ? +marks[i-1][2] : 0)) > 0.001) ||
    Math.abs(+marks.at(-1)[2]-part.target)>0.001) return fail('请先核对整段导演稿的镜号和时间码');
  const units = [];
  for (const [i,t] of timeline.entries()) {
    const id = source(t);
    if (units.at(-1)?.id === id) {
      units.at(-1).last=i;
      units.at(-1).end=t.end;
    } else units.push({id,first:i,last:i,start:t.start,end:t.end});
  }
  if (units.length !== shots.length || units.some((u,i)=>u.id!==shots[i].id)) return fail('镜号与原片不一致，请先复核导演稿');
  const long = units.find(u=>round(u.end-u.start)>limit);
  if (long) return fail('S'+long.id+' 单镜 '+round(long.end-long.start)+' 秒，超过 '+limit+' 秒上限，需调整导演稿或换模型');
  const allowed = units.map((u,i)=>{
    if(i===units.length-1)return true;
    const boundary = shots[i].end;
    return !lines.some(l=> (l.start<boundary-0.001 && l.end>boundary+0.001) ||
      (l.shotIds?.includes(u.id) && l.shotIds.includes(units[i+1].id))) &&
      !timeline[u.last].lines?.some(id=>timeline[u.last+1].lines?.includes(id));
  });

  // Prefer fewer renders, then fewer billed seconds, then a scene boundary
  // and balanced groups. Never split a spoken line or a single original shot.
  const best = [{cost:0}];
  for (let i=0;i<units.length;i++) {
    if (!best[i]) continue;
    for (let j=i;j<units.length;j++) {
      const target=round(units[j].end-units[i].start);
      if (target>limit) break;
      if (!allowed[j]) continue;
      const billed=rule.preview ? target : seconds.find(n=>n>=target);
      const sceneCut=shots[j].scene && shots[j+1]?.scene && shots[j+1].scene!==shots[j].scene;
      const cost=best[i].cost+1e6+100*(billed-target)+(1-target/limit)**2+(j===i?1:0)-(sceneCut?0.5:0);
      if (!best[j+1] || cost<best[j+1].cost) best[j+1]={cost,from:i,to:j,target};
    }
  }
  if (!best[units.length]) {
    let first=0;
    for(let i=0;i<units.length;i++) {
      if(!allowed[i])continue;
      const seconds=round(units[i].end-units[first].start);
      if(seconds>limit)return fail('S'+units[first].id+'–S'+units[i].id+' 之间有跨镜对白，需完整保留 '+seconds+' 秒，请换模型或调整对白');
      first=i+1;
    }
    return fail('连续对白超过模型时长，无法在完整镜头间切开，请换模型或调整对白');
  }
  const groups=[];
  for(let n=units.length;n;n=best[n].from)groups.unshift(best[n]);
  const tailAt = body.indexOf('\n【',marks.at(-1).index);
  const prefix = body.slice(0,marks[0].index).trim();
  const suffix = tailAt<0 ? '' : body.slice(tailAt).trim();
  return { groups:groups.map(({from,to,target},i)=>{
    const first=units[from],last=units[to];
    const at = first.start;
    const cueEnd=marks[last.last+1]?.index ?? (tailAt<0?body.length:tailAt);
    const localTime = time => round(Number(time)-at);
    const rows=body.slice(marks[first.first].index,cueEnd).trim()
      .replace(/^([ \t]*)(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)(?=秒|[ \t]*[｜|]\s*S)/gm,
        (match,indent,a,b)=>Number(a)>=at-0.001 && Number(b)<=last.end+0.001
          ? indent+localTime(a).toFixed(3)+'–'+localTime(b).toFixed(3) : match);
    // Section-level notes are quoted in their original time base. Keep the
    // selected cue bodies (including every locked line) in the local clock.
    const text=[
      '本次只生成 S'+first.id+' 至 S'+last.id+'，共 '+target+' 秒。只执行下方本次分镜，禁止重复其他片段。',
      '【整段设定，仅作连续性参考】原稿 '+at+'–'+last.end+' 秒对应本次 0–'+target+' 秒。忽略设定中其他时段的动作和全片时长。',
      prefix.replace(/【连续分镜】\s*$/,'').trim(), suffix,
      '【本次分镜 · '+(i+1)+'/'+groups.length+'】使用下列局部时间轴，保持原稿人物、环境、动作衔接。',
      rows,
    ].filter(Boolean).join('\n');
    return {text,target,from,to,offset:at,cueCount:last.last-first.first+1};
  })};
}
