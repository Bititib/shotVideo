import { at, nearest } from './precision-media.mjs';
import { evidenceFields } from './source-evidence.mjs';

export const pad = n => String(n).padStart(2,'0');
export const clean = s => typeof s === 'string' ? s.trim() : '';
const clip = (v,lo,hi) => Math.min(hi, Math.max(lo,v));
const overlap = (line,a,b) => line.start < b && line.end > a;
const round = n => Math.round(n * 1000) / 1000;

// Context overlaps. Responsibility intervals are disjoint, half-open source frame ranges.
export function windows(m, seconds=48, maxCuts=22) {
  const result = [];
  let start = 0;
  while (start < m.count) {
    const possible = m.candidates.filter(c => c.frame > start && c.time <= at(m,start)+seconds);
    const end = possible.length > maxCuts ? possible[maxCuts-1].frame :
      at(m,start)+seconds >= m.duration ? m.count : possible.at(-1)?.time > at(m,start)+seconds*2/3 ?
        possible.at(-1).frame : Math.max(start+1,nearest(m,at(m,start)+seconds-3));
    result.push({ start, end, left:nearest(m,at(m,start)-1.5), right:nearest(m,at(m,end)+1.5) });
    start=end;
  }
  return result;
}

export function validateBatch(m, range, result) {
  if (!Array.isArray(result?.shots) || !result.shots.length) return '没有完整的镜头表';
  let cursor = range.start;
  for (const s of result.shots) {
    if (!Number.isFinite(s?.start) || !Number.isFinite(s.end) || s.start < 0 || s.end > m.duration + 0.001 ||
        nearest(m,s.start) !== cursor || nearest(m,s.end) <= cursor) return '时间缺口、重复或倒序，位置 '+round(at(m,cursor))+' 秒';
    cursor = nearest(m,s.end);
  }
  if (cursor !== range.end) return '批次末端未覆盖或越界';
  const unresolved = m.candidates.filter(c => c.frame>range.start && c.frame<range.end && c.score >= 0.32 &&
    !result.shots.some(s=>Math.abs(nearest(m,s.start)-c.frame)<=1) &&
    !result.rejectedCuts?.some?.(d=>d?.frame===c.frame && clean(d.reason)));
  if (unresolved.length) return '强切点未解释 '+unresolved.map(c=>c.frame).join(',');
  return '';
}

// Keep the actual words of one source; comparison keys are never rendered.
const speechKey=text=>text.toLowerCase().replace(/[’']/g,"'").replace(/\bit's\b/g,'it is')
  .replace(/\$(\d+)/g,'$1 dollars').replace(/\bone dollar\b/g,'1 dollars')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function mergeSeamSpeech(lines,coverage) {
  const merged=[];
  for (let index=0;index<lines.length;index++) {
    const line=lines[index];
    const prev=merged.at(-1);
    const seam=prev && coverage.find(b=>prev.start<b.start && line.start>=b.start &&
      line.start-b.start<=1.5 && Math.abs(prev.end-b.start)<0.55);
    if (prev && (line.speaker===prev.speaker || [prev.speaker,line.speaker].includes('待辨认'))) {
      const x=speechKey(prev.text),y=speechKey(line.text);
      // The same speech can appear as two shorter, slightly delayed ASR lines.
      const next=lines[index+1];
      if (prev.source==='音视频模型' && line.source==='Whisper' && next?.source==='Whisper' &&
          line.start-prev.end<1 && next.start>=line.end-0.1 && next.start-line.end<0.4 && next.end-prev.end<5 &&
          [line.speaker,prev.speaker,'待辨认'].includes(next.speaker) && y.length>=12) {
        const z=speechKey(next.text);
        if (z.length>=10 && (' '+x+' ').includes(' '+y+' '+z+' ')) {
          merged[merged.length-1]={...prev,end:Math.max(prev.end,next.end),review:true,
            seamEvidence:[prev.original,line.original,next.original]};
          index++;
          continue;
        }
      }
      if (!seam) { merged.push(line); continue; }
      const exact=x===y && (x.length>=8 || (line.start-prev.end<0.1 && x.length>=5 && line.text===prev.text));
      const suffix=exact || (y.length>=8 && x.endsWith(' '+y));
      const prefix=x && (x.length>=8 || (line.start<prev.end && prev.source!==line.source && /\?$/.test(prev.text))) && y.startsWith(x+' ');
      if(suffix || prefix) {
        const keep=prefix || (exact && line.source==='Whisper' && line.start>prev.end+0.5) ? line : prev;
        merged[merged.length-1]={...keep,start:keep===line && exact ? line.start : prev.start,end:Math.max(prev.end,line.end),review:true,
          speaker:keep.speaker==='待辨认'?(keep===line?prev:line).speaker:keep.speaker,
          seamEvidence:[prev.original,line.original]};
        continue;
      }
    }
    merged.push(line);
  }
  return merged;
}

export function assembleAnalysis(m, batches, speech, {enhanced=false}={}) {
  const shots = [], characters = [], lines = [], screenText = [], issues = [], coverage = [];
  for (const { range, data, reason, transport } of batches) {
    const a = at(m,range.start), b = at(m,range.end);
    const valid = !reason && data;
    const roles = new Map();
    if (valid && Array.isArray(data.characters)) for (const c of data.characters) {
      if (!clean(c?.name)) continue;
      const kind=['product','scene','prop'].includes(c.kind)?c.kind:'person';
      let role = characters.find(r=>r.name===c.name.trim() && r.kind===kind && ![...roles.values()].includes(r.id));
      if (!role) {
        role = { id:'role_'+(characters.length+1),name:c.name.trim(),appearance:clean(c.appearance),kind };
        characters.push(role);
      }
      if(c.id!=null) roles.set(c.id,role.id);
      if(!roles.has(role.name)) roles.set(role.name,role.id);
    }
    // Model IDs are scoped to a single batch. A later batch can reuse A for a different person.
    const roleText=value=>clean(value).replace(/\b[A-Z]\d{0,2}\b/g,token=>
      characters.find(r=>r.id===roles.get(token))?.name || token);
    const localCuts = m.candidates.filter(c=>c.frame>range.start && c.frame<range.end && c.score>=0.16);
    const source = valid ? data.shots : [range.start,...localCuts.map(c=>c.frame)].map((frame,i)=>({
      start:at(m,frame),end:at(m,localCuts[i]?.frame ?? range.end),
      evidence:i ? localCuts[i-1].transition || '画面变化 '+localCuts[i-1].score.toFixed(3) : '责任区间起点',
      transition:i ? localCuts[i-1].transition || '候选切点' : '批次起点',
    }));
    const review = msg => issues.push({ start:a,end:b,reason:msg });
    if (!valid) review(reason || '无视觉模型，仅按画面变化检测，需复核景别、动作和切点');
    if (valid && Array.isArray(data.issues)) for (const issue of data.issues) {
      const text = clean(issue) || clean(issue?.reason);
      if (text) review(text);
    }
    for (const raw of source) {
      const first = nearest(m,raw.start), end = nearest(m,raw.end);
      const prev = shots.at(-1);
      const detail=enhanced && valid ? Object.fromEntries(Object.entries(evidenceFields(raw,raw.end-raw.start))
        .map(([key,value])=>[key,roleText(value)])) : {};
      if (first === range.start && prev && (valid ? raw.continuesPrevious === true :
          !m.candidates.some(c=>c.frame===first && c.score>=0.16))) {
        prev.end = at(m,end); prev.endFrame = end;
        if (Array.isArray(raw.characters)) prev.characters=[...new Set([...prev.characters,...raw.characters.map(k=>roles.get(k)).filter(Boolean)])];
        if (clean(raw.audio) && prev.audio!==clean(raw.audio)) prev.audio=[prev.audio,clean(raw.audio)].filter(Boolean).join(' ');
        if (roleText(raw.action) && prev.action!==roleText(raw.action)) prev.action = [prev.action,roleText(raw.action)].filter(Boolean).join(' ');
        prev.stateOut = roleText(raw.stateOut) || prev.stateOut;
        for (const [key,value] of Object.entries(detail)) {
          if (key==='beats') {
            // A continuation starts a new relative clock in the next proxy.
            const offset=at(m,first)-prev.start;
            const shifted=value.replace(/(^|[;；])\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/gi,
              (_,divider,sec)=>divider+round(Number(sec)+offset)+'秒');
            prev.beats=[prev.beats,shifted].filter(Boolean).join('；');
          } else if (key!=='stateIn' && key!=='transition' && !prev[key]) prev[key]=value;
        }
        continue;
      }
      const id = pad(shots.length+1);
      const s = { id,firstFrame:first,endFrame:end,start:at(m,first),end:at(m,end),
        characters:Array.isArray(raw.characters) ? [...new Set(raw.characters.map(k=>roles.get(k)).filter(Boolean))] : [],
        title:roleText(raw.title) || '镜头 S'+id, caption:'', speaker:'', utteranceIds:[] };
      for (const key of ['scene','shotSize','camera','action','audio','videoPrompt','framePrompt',
        'evidence','stateOut','event','subject']) s[key]=roleText(raw[key]);
      if (enhanced && valid) Object.assign(s,detail);
      else for (const key of ['angle','composition','lighting','emotion','transition','stateIn','focus','gaze']) s[key]=roleText(raw[key]);
      s.camera ||= 'auto';
      if (!s.audio) s.audio=(speech.effects||[]).filter(l=>l.start>=s.start && l.start<s.end).map(l=>l.text).join(' ');
      if (!valid) {
        s.title = s.transition==='淡出后淡入' ? '淡入新场景' : '镜头 S'+s.id;
        s.action = '按原片 '+round(s.start)+'–'+round(s.end)+' 秒的构图与动作复现，具体动作待核。';
      }
      shots.push(s);
    }
    if (valid && Array.isArray(data.screenText)) for (const t of data.screenText) {
      if (Number.isFinite(t?.start) && t.start>=a && t.start<b && clean(t.text)) screenText.push({start:t.start,end:Math.min(b,Number(t.end)||b),text:t.text});
    }
    const heard = valid && transport !== 'keyframes' && m.audio && !m.silent && Array.isArray(data.utterances) ?
      data.utterances.filter(l=>l && Number.isFinite(l.start) && Number.isFinite(l.end) && l.end>l.start && l.start>=a-0.0005 && l.start<b-0.0005 && l.end<=m.duration+0.05 && clean(l.text)) : [];
    const local = speech.lines.filter(l=>l.start>=a && l.start<b);
    const status = !m.audio ? '无音轨' : m.silent ? '静音' : heard.length ? '音视频转录' :
      local.length ? 'Whisper 初稿' : valid && transport!=='keyframes' && data.speechStatus==='no_speech' ? '无人声' :
      data?.speechStatus==='unclear' ? '听不清' : speech.status==='Whisper 初稿' ? '此区间未检出人声，待核' : speech.status;
    if (!['无音轨','静音','无人声','音视频转录'].includes(status)) review(status);
    const chosen = [...heard];
    for (const l of local) if (!heard.some(h=>overlap(l,h.start,h.end))) chosen.push(l);
    for (const l of chosen) {
      const text=clean(l.text);
      const duplicate=lines.find(other=>overlap(other,l.start,l.end) && other.text===text &&
        (!clean(l.speaker) || other.speaker===clean(l.speaker) || other.speaker==='待辨认'));
      if (duplicate) { duplicate.end=Math.min(m.duration,Math.max(duplicate.end,l.end)); continue; }
      lines.push({ start:Math.max(0,l.start), end:Math.min(m.duration,l.end), text, original:text,
        speaker:roleText(l.speaker)||'待辨认',kind:clean(l.kind)||'待核',language:clean(l.language)||'auto',
        review:!heard.includes(l) || l.review!==false || !clean(l.speaker),source:heard.includes(l)?'音视频模型':'Whisper' });
    }
    coverage.push({start:a,end:b,source:transport,speech:status,shots:source.length,lines:chosen.length,reason:reason||''});
  }
  lines.sort((a,b)=>a.start-b.start);
  const unique=mergeSeamSpeech(lines,coverage);
  lines.length=0;
  for(const line of unique) lines.push(line);
  for (const batch of coverage) {
    const own=lines.filter(l=>l.start>=batch.start && l.start<batch.end);
    batch.lines=own.length;
    const asr=own.filter(l=>l.source==='Whisper').length;
    if (asr && asr<own.length) batch.speech='模型 '+(own.length-asr)+' 句 · Whisper '+asr+' 句';
  }
  for (const [i,l] of lines.entries()) {
    l.id='U'+pad(i+1);
    const owners=shots.filter(s=>overlap(l,s.start,s.end));
    l.shotIds=owners.map(s=>s.id);
    for (const s of owners) s.utteranceIds.push(l.id);
    const owner=owners[0];
    if (owner) {
      owner.caption=[owner.caption,l.text].filter(Boolean).join('\n');
      owner.speaker=[...new Set([owner.speaker,l.speaker].filter(Boolean))].join('、');
    }
  }
  if (!shots.length || shots[0].firstFrame!==0 || shots.at(-1).endFrame!==m.count ||
      shots.some((s,i)=>i && s.firstFrame!==shots[i-1].endFrame)) throw Error('分镜未连续覆盖原片');
  return { shots, characters, lines, screenText, issues, coverage };
}

export function storyGroups(analysis, m, goal, suggested) {
  const {shots,lines} = analysis;
  let cursor=1;
  if (Array.isArray(suggested) && suggested.length && suggested.every(p=>{
    if (p?.firstShot!==cursor || !Number.isInteger(p.lastShot) || p.lastShot<cursor || !clean(p.cutReason)) return false;
    cursor=p.lastShot+1; return true;
  }) && cursor===shots.length+1) {
    return suggested.map(p=>({first:p.firstShot,last:p.lastShot,title:clean(p.title),reason:clean(p.cutReason),
      event:clean(p.event),previous:clean(p.previousState),next:clean(p.nextState),suggestedTarget:Number(p.suggestedTarget)||0,
      risks:Array.isArray(p.risks)?p.risks.map(clean).filter(Boolean):[],method:'剧情模型'}));
  }
  const groups=[];
  for (let i=0;i<shots.length;) {
    const choices=[];
    for (let j=i;j<shots.length;j++) {
      const t=shots[j].end, span=t-shots[i].start;
      const crossing=lines.some(l=>l.start<t-0.02 && l.end>t+0.02);
      const pause=m.pauses.some(([a,b])=>a-0.12<=t && b+0.12>=t);
      const question=lines.some(l=>l.end<=t && t-l.end<0.6 && /[?？]$/.test(l.text));
      const changed=shots[j].scene && shots[j+1]?.scene && shots[j].scene!==shots[j+1].scene;
      const last=j===shots.length-1;
      const score=Math.abs(span-goal)/goal + (crossing?1.5:0)+(question?0.6:0)-(pause?0.25:0)-(changed?0.18:0)-
        (last?0.45:0)+(!last && m.duration-t<goal*0.32?0.45:0);
      choices.push({j,score,reason:last?'原片结束':pause?'镜头结束且原声停顿':changed?'场景变化':'接近目标时长的完整镜头边界',
        risks:[...(crossing?['对白跨越切点']:[]),...(question?['可能拆开问答']:[])]});
      if (span>=goal*1.55) break;
    }
    const best=choices.sort((a,b)=>a.score-b.score)[0];
    groups.push({first:i+1,last:best.j+1,reason:best.reason,method:'镜头与停顿估算',risks:best.risks});
    i=best.j+1;
  }
  return groups;
}

export function schedule(analysis, group, target) {
  const shots=analysis.shots.slice(group.first-1,group.last);
  const items=shots.map(s=>{
    const lines=analysis.lines.filter(l=>overlap(l,s.start,s.end));
    const voice=lines.reduce((sum,l)=>sum+Math.min(s.end,l.end)-Math.max(s.start,l.start),0);
    const action=clean(s.action).length;
    const minimum=Math.max(0.034,voice,Math.min(s.end-s.start,action>45?1.1:action?0.6:0.2));
    return {id:s.id,sourceId:s.id,minimum,weight:Math.sqrt(s.end-s.start)*(action>45?1.3:1),lines:lines.map(l=>l.id)};
  });
  const floor=items.reduce((n,s)=>n+s.minimum,0), weight=items.reduce((n,s)=>n+s.weight,0);
  if (!Number.isFinite(target) || target < items.length/30 || target>600) throw Error('目标时长无效，每镜至少一帧且单段不超过 600 秒');
  let cursor=0;
  const timeline=items.map((s,i)=>{
    const start=cursor;
    const end=cursor+(floor>target?s.minimum*target/floor:s.minimum+(target-floor)*s.weight/weight);
    cursor=i===items.length-1?target:clip(end,start+1/30,target-(items.length-i-1)/30);
    return {id:s.id,sourceId:s.sourceId,start:round(start),end:round(cursor),lines:s.lines};
  });
  const conflict=floor>target+0.001 ? 'S'+items[0].id+'–S'+items.at(-1).id+' 对白与动作至少需要 '+Math.ceil(floor*100)/100+' 秒，请增加时长或调整切点' : '';
  return { timeline, conflict };
}

// Analysis is a record of the source. Its segment-relative timestamps must
// follow the actual cut points even if a future generation limit is shorter.
function sourcePart(analysis, group) {
  const shots=analysis.shots.slice(group.first-1,group.last);
  const first=shots[0], last=shots.at(-1);
  const lines=analysis.lines.filter(l=>overlap(l,first.start,last.end));
  const own=lines.filter(l=>l.start>=first.start);
  const title=group.title || first.title;
  const risks=new Set([...(group.risks||[]),...analysis.issues.filter(x=>overlap(x,first.start,last.end)).map(x=>x.reason)]);
  if (lines.some(l=>l.review)) risks.add('说话人或原文待核');
  if (lines.some(l=>l.start<first.start || l.end>last.end)) risks.add('跨段对白，请核对尾音与承接');
  const timeline=shots.map(s=>({id:s.id,sourceId:s.id,start:round(s.start-first.start),
    end:round(s.end-first.start),lines:s.utteranceIds}));
  // Keep source captions and extracted descriptions out of the binding and
  // quoted-dialogue syntax reserved by checkPart.
  const record=text=>clean(text).replace(/[\r\n]+/g,' ').replaceAll('@','＠').replaceAll('“','「').replaceAll('”','」');
  const content=['【拉片记录】'+record(title),'原片 '+round(first.start)+'–'+round(last.end)+' 秒 · 下列时码相对段首'];
  for (const [i,shot] of shots.entries()) {
    const t=timeline[i];
    const cast=analysis.characters.filter(c=>shot.characters.includes(c.id)).map(c=>record(c.name)).join('、');
    content.push('',t.start.toFixed(3)+'–'+t.end.toFixed(3)+'｜S'+t.id+' '+record(shot.title));
    if(cast) content.push('主体　'+cast);
    const picture=[shot.scene,shot.shotSize,shot.angle,shot.camera!=='auto'?shot.camera:'',shot.composition,
      shot.lighting,shot.action,shot.stateOut].map(record).filter(Boolean);
    if(picture.length) content.push('画面　'+picture.join(' · '));
    for (const [key,label] of Object.entries({cameraHeight:'机位高度',focus:'焦点',stateIn:'切入',gaze:'视线',
      emotion:'表情',hand:'手部',propState:'道具',beats:'镜内节拍',continuityNote:'衔接',transition:'转场'})) {
      if(record(shot[key]))content.push(label+'　'+record(shot[key]));
    }
    for(const line of lines.filter(l=>l.shotIds.includes(t.id))){
      const speaker=record(line.kind==='旁白'?'旁白':line.speaker);
      content.push(line.shotIds[0]===t.id ? speaker+' “'+line.text+'”' : '延续 '+line.id+' '+speaker);
    }
    if(shot.audio) content.push('声音　'+record(shot.audio));
  }
  const text=content.join('\n');
  return {...group,sourceOnly:true,title,start:first.start,end:last.end,firstFrame:first.firstFrame,endFrame:last.endFrame,
    target:timeline.at(-1).end,timeline,risks:[...risks],conflict:'',lines:own.map(l=>l.id),writing:{},text,baseline:text};
}

export function draftPart(analysis, group, target, settings, writing={}) {
  if (analysis.workflow==='analysis'||group.sourceOnly) return sourcePart(analysis,group);
  const shots=analysis.shots.slice(group.first-1,group.last);
  const first=shots[0], last=shots.at(-1);
  const lines=analysis.lines.filter(l=>overlap(l,first.start,last.end));
  const own=lines.filter(l=>l.start>=first.start);
  const {timeline,conflict}=schedule(analysis,group,target);
  const risks=[...new Set([...(group.risks||[]),...analysis.issues.filter(x=>overlap(x,first.start,last.end)).map(x=>x.reason)])];
  if (!clean(group.bindings)) risks.push('参考素材待补充');
  if (lines.some(l=>l.review)) risks.push('说话人或原文待核');
  if (lines.some(l=>l.start<first.start || l.end>last.end)) risks.push('跨段对白，请核对尾音与承接');
  if (conflict) risks.push(conflict);
  if (settings.limit<target) throw Error('生成时长超过设定上限');
  const title=group.title || (first.title.startsWith('镜头 S') && own.length ? own[0].text.slice(0,44) : first.title);
  const bound=clean(group.bindings);

  const safe = v=> {
    const t=clean(v);
    if (/@|[“”]/.test(t) || own.some(l=>l.text.length>3 && t.includes(l.text))) return '';
    return t;
  };
  const previous=group.previous || analysis.shots[group.first-2]?.stateOut;
  const next=group.next || analysis.shots[group.last]?.stateIn;
  const content=['【画面与参考素材】',settings.aspectRatio+'，'+target+' 秒，'+shots.length+' 镜。'+(safe(writing.visual)||'按原片画幅、场景与主体保持连续。'),
    bound||'参考素材待补充，保留原片主体。',group.product?'替换要求 '+group.product:'',
    previous?'承接 '+previous:'','【连续分镜】'];
  for (const [i,s] of shots.entries()) {
    const t=timeline[i];
    const description=safe(writing.shots?.find?.(x=>String(x?.id)===s.id)?.description) ||
      [s.shotSize,s.angle,s.scene,s.framePrompt,s.action,s.emotion,s.videoPrompt,s.stateOut].filter(Boolean).join(' ') || '画面、机位与动作待复核';
    content.push(t.start.toFixed(3)+'–'+t.end.toFixed(3)+'｜S'+s.id+' '+s.title,description);
    for (const line of lines.filter(l=>l.shotIds.includes(s.id))) {
      const speaker=line.kind==='旁白'?'旁白（不对口型）':line.speaker;
      content.push(line.shotIds[0]===s.id ? speaker+' “'+line.text+'”' : '延续 '+line.id+' '+speaker+'，不重复起句');
    }
    const effect=speechKey(s.audio||'');
    if (s.audio && !analysis.lines.some(l=>l.start<s.end+1 && l.end>s.start-1 && speechKey(l.text)===effect)) {
      content.push('SFX '+s.audio);
    }
  }
  content.push('【声音与防穿帮】',safe(writing.continuity)||'保持手部、道具、视线和空间方向连续。保留必要实物文字，无额外字幕或水印。',
    last.stateOut?'最后一帧 '+last.stateOut:'',next?'不要提前演出 '+next:'');
  const text=content.filter(Boolean).join('\n');
  return { ...group,title,start:first.start,end:last.end,firstFrame:first.firstFrame,endFrame:last.endFrame,
    target,timeline,risks:[...new Set(risks)],conflict,lines:own.map(l=>l.id),writing,text,baseline:text };
}

export function checkPart(p, analysis) {
  const errors=[];
  const marks=[...p.text.matchAll(/^(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)\s*[｜|]\s*S(\d+[a-z]?)/gm)];
  if (!marks.length || marks.some((x,i)=>Number(x[1])!==(i?Number(marks[i-1][2]):0) || Number(x[2])<=Number(x[1])) ||
      Number(marks.at(-1)?.[2])!==p.target) errors.push('时间码须从 0 连续到目标时长');
  const ids=marks.map(x=>x[3].replace(/[a-z]$/,''));
  const expected=analysis.shots.slice(p.first-1,p.last).map(s=>s.id);
  if (JSON.stringify(ids.filter((v,i)=>v!==ids[i-1]))!==JSON.stringify(expected)) errors.push('生成镜头遗漏或顺序错误');
  if (new Set(marks.map(x=>x[3])).size!==marks.length) errors.push('生成镜号重复');
  const quotes=Array.from(p.text.matchAll(/“([^”]*)”/g));
  const wanted=analysis.lines.filter(l=>p.lines.includes(l.id));
  if (quotes.length!==wanted.length || quotes.some((q,i)=>q[1]!==wanted[i].text)) {
    errors.push('锁定对白缺失、重复或被改写');
  } else if (quotes.some((q,i)=>ids[marks.findLastIndex(mark=>mark.index<q.index)]!==wanted[i].shotIds[0])) {
    errors.push('对白必须保留在对应的起始原镜中');
  }
  if (/@视频/.test(p.text)) errors.push('纯图片模式不能引用视频');
  const tags=t=>[...new Set(t.match(/@[\p{L}\p{N}_-]+/gu)||[])].sort();
  if (JSON.stringify(tags(p.text))!==JSON.stringify(tags(p.bindings||''))) errors.push('素材标签与绑定表不一致');
  if (!errors.length) p.timeline=marks.map((x,i)=>({id:x[3],sourceId:ids[i],start:Number(x[1]),end:Number(x[2]),
    lines:analysis.shots.find(s=>s.id===ids[i])?.utteranceIds || []}));
  return errors;
}
