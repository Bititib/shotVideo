import { cleanAction } from '../../shared/storyScenes.mjs';

// Coverage is per independent observation. Never infer a missing camera angle
// from an action, assume that a blank means "fixed", or modify a historical V1.
const fields = {
  action:'核心动作', scene:'场景', shotSize:'景别', camera:'运镜', angle:'机位角度',
  composition:'构图', lighting:'光影', stateIn:'起始状态', stateOut:'结束状态',
  focus:'焦点', gaze:'视线', emotion:'情绪', cameraHeight:'机位高度',
  hand:'手部动作', propState:'道具状态', beats:'动作节拍', transition:'转场', audio:'声音', continuityNote:'衔接',
};
const entries = Object.entries(fields);
const text = value => typeof value==='string' ? value.trim() : '';
const list = value => Array.isArray(value) ? value : [];
const idOf = value => String(value ?? '').replace(/^S(?=\d)/i,'').replace(/^0+(?=\d)/,'');
const unique = values => [...new Set(values.filter(Boolean))];
const overlaps = (a,b) => a.start < b.end && b.start < a.end;
const validTime = s => Number.isFinite(s.start) && s.start>=0 && Number.isFinite(s.end) && s.end>s.start;
const unknown = /^(?:[-—….。?？]+|auto|null|none|undefined|unknown|unclear|unavailable|n\/?a|候选切点|批次起点|无|不详|不明|未知|不确定|未提供|暂无|无记录|缺失|不适用|待(?:核实?|复核|确认|补充|辨认)|无法(?:判断|确定|确认|辨认|识别|估计|估算|看清)|未(?:识别|记录|检测到|看清)|看不清|不可见)[。.!！]?$/iu;
const prefixes = Object.fromEntries(entries.map(([key,label])=>[key,new RegExp('^'+label+'[：: ]*')]));
function present(shot,key) {
  if (key==='cameraHeight' && [shot.cameraHeight,shot.cameraHeightM].some(n=>Number.isFinite(n) && n>0)) return true;
  const value=cleanAction(shot[key]).replace(prefixes[key],'');
  return Boolean(value && !unknown.test(value));
}

function summary(rows) {
  return {
    total:rows.length,
    flagged:rows.filter(r=>r.reasons.length).length,
    reviewed:rows.filter(r=>r.hd==='已复核').length,
    fields:entries.map(([key,label])=>({key,label,count:rows.filter(r=>!r.missing.includes(label)).length})),
  };
}

// Check cuts, not a character's intended movement during a shot. A cut to a
// different room, two visible hands or an explicit hand-off is not a conflict.
const exchange = /换手|交给|交换|转交|转手|递|交接|接过|接住|放下|拿起|松开|双手|两手|另一|转场|淡入|淡出|次日|跳切|不确定|疑似|遮挡|看不清/;
function continuity(prev,shot,roles) {
  if (!prev) return '';
  const from='S'+prev.id;
  if (Number.isInteger(prev.endFrame) && Number.isInteger(shot.firstFrame)) {
    if (shot.firstFrame!==prev.endFrame) return '与 '+from+' 的帧边界不连续';
  }
  if (validTime(prev) && validTime(shot) && Math.abs(shot.start-prev.end)>0.01) {
    return '与 '+from+' 的时间码'+(shot.start<prev.end?'重叠':'有缺口');
  }
  if (!present(shot,'scene') || text(prev.scene)!==text(shot.scene)) return '';
  const a=[prev.stateOut,prev.hand,prev.propState].map(text).join(' ');
  const b=[shot.stateIn,shot.hand,shot.propState].map(text).join(' ');
  if (exchange.test([a,b,prev.action,shot.action,shot.transition].join(' '))) return '';
  const subjects = s => list(s.characters).filter(id=>roles.get(id)?.kind==='person');
  const left=subjects(prev),right=subjects(shot);
  const sameActor=left.length===1 && right.length===1 && left[0]===right[0];
  const shared=list(shot.characters).filter(id=>list(prev.characters).includes(id))
    .map(id=>roles.get(id)).filter(r=>['prop','product','vehicle'].includes(r?.kind));
  // The hand itself is not enough to match two props or two people.
  const side = value => /左手/.test(value)!==/右手/.test(value) ? (/左手/.test(value)?'左手':'右手') : '';
  if (sameActor && side(a) && side(b) && side(a)!==side(b) &&
    (shared.length===1 || (text(prev.propState)===text(shot.propState) && present(shot,'propState')))) {
    return '与 '+from+' 的持物手从'+side(a)+'变为'+side(b)+'，请核对交接动作';
  }
  if (shared.length!==1 || !text(shared[0].name)) return '';
  const before=text(prev.stateOut) || text(prev.propState);
  const after=text(shot.stateIn) || text(shot.propState);
  if (!before.includes(shared[0].name) || !after.includes(shared[0].name)) return '';
  const sealed = /封口完好|封好|密封|未(?:开封|拆封)|闭合|合上|关着|关上/;
  const open = /已(?:打开|开封|拆封)|敞开|打开着/;
  if ((sealed.test(before) && open.test(after)) || (open.test(before) && sealed.test(after)))
    return shared[0].name+'与 '+from+' 的开合状态不一致，请核对切镜处';
  return '';
}

function picture(shot,doc,batches,gaps,reasons) {
  if (doc.mode==='local' || doc.analysisMode==='precise_local') {
    reasons.push('本机检测仅提供切点，画面内容待核');
    return '本机切点检测';
  }
  const failed=unique([...batches,...gaps].map(b=>text(b.reason)));
  if (failed.length || gaps.length || batches.some(b=>/本机|待核/.test(b.source))) {
    reasons.push(...(failed.length ? failed : ['音画分析未完整覆盖，请核对原片']));
    return '本机切点 · 画面缺失';
  }
  if (batches.length) return unique(batches.map(b=>/^keyframes/.test(b.source)?'原片帧图分析':text(b.source))).join('、') || '已分析';
  if (list(doc.coverage).length) {
    reasons.push('未找到本镜的分析批次');
    return '缺少批次记录';
  }
  return /画格复核|帧图复核/.test(text(shot.evidence)) ? '已有拉片记录 · 原帧复核' : '已有拉片记录';
}

function voice(shot,lines,batches,reasons) {
  const origin=[];
  for (const line of lines) {
    origin.push(text(line.source) || '已有对白');
    if (line.kind!=='旁白' && (!text(line.speaker) || /待辨认|未知|待核/.test(line.speaker))) reasons.push('说话人待辨认');
    if (line.seamEvidence) reasons.push('跨批对白已合并，请核对接续');
    if (/whisper/i.test(line.source)) reasons.push('Whisper 补录，请核对原声');
    else if (line.review) reasons.push('说话人或原文待核');
    if (validTime(line) && (!overlaps(line,shot) ||
      list(line.shotIds).length && !line.shotIds.some(id=>idOf(id)===idOf(shot.id)))) reasons.push('对白时间与镜号归属不一致');
  }
  if (origin.length) return unique(origin).join('、');
  if (text(shot.caption)) return '已有对白';
  const status=batches.map(b=>text(b.speech)).find(s=>['无音轨','静音','无人声','听不清'].includes(s));
  return status || '无对白记录';
}

// Prefer the actual time range, but keep explicit bindings as well so that a
// faulty binding can be surfaced instead of silently moving a line of speech.
function indexVoices(source,lines) {
  const byShot=new Map(source.map(s=>[idOf(s.id),new Set()]));
  const ordered=source.every((s,i)=>validTime(s) && (!i || source[i-1].end<=s.start));
  let cursor=0;
  for (const line of [...lines].sort((a,b)=>(a.start??0)-(b.start??0))) {
    for (const id of list(line.shotIds)) byShot.get(idOf(id))?.add(line);
    if (!validTime(line)) continue;
    if (ordered) while (cursor<source.length && source[cursor].end<=line.start) cursor++;
    for (let i=cursor;i<source.length;i++) {
      const shot=source[i];
      if (ordered && shot.start>=line.end) break;
      if (overlaps(line,shot)) byShot.get(idOf(shot.id)).add(line);
    }
  }
  return byShot;
}

export function buildSourceQuality(doc) {
  const source=list(doc.shots), coverage=list(doc.coverage), lines=list(doc.lines);
  const local=doc.mode==='local' || doc.analysisMode==='precise_local';
  const voices=indexVoices(source,lines);
  const roles=new Map(list(doc.characters).map(r=>[r.id,r]));
  const notes=[], checks=new Map(), issues=[];
  for (const entry of [...list(doc.issues),...list(doc.storyAnalysis?.checks)]) {
    const reason=text(entry?.reason) || text(entry);
    if (!reason) continue;
    if (entry.shotId!=null) {
      const id=idOf(entry.shotId);
      if (!checks.has(id)) checks.set(id,[]);
      checks.get(id).push(reason);
    } else if (validTime(entry) && (entry.start>0 || entry.end<source.at(-1)?.end)) {
      issues.push(entry);
    } else notes.push(reason);
  }
  const ranges=list(doc.parts).length ? doc.parts : source.length ? [{first:1,last:source.length}] : [];
  const shots=source.map((shot,i)=>{
    const part=ranges.findIndex(p=>p.first<=i+1 && p.last>=i+1)+1 || 1;
    const missing=entries.filter(([key])=>!present(shot,key)).map(([,label])=>label);
    const reasons=[...(checks.get(idOf(shot.id)) || [])];
    if (!validTime(shot)) reasons.push('原片时间码缺失或倒序');
    const batches=coverage.filter(c=>overlaps(c,shot));
    const gaps=list(doc.audit?.uncovered).filter(c=>overlaps(c,shot));
    const sourceLabel=picture(shot,doc,batches,gaps,reasons);
    const own=[...voices.get(idOf(shot.id))];
    const voiceLabel=voice(shot,own,batches,reasons);
    if (!local && !sourceLabel.startsWith('本机')) {
      const core=['action','scene','shotSize','camera'].map(k=>fields[k]).filter(k=>missing.includes(k));
      if (core.length) reasons.push('缺少'+core.join('、'));
      if (doc.settings?.depth!=='basic' && ['angle','composition','lighting'].every(k=>missing.includes(fields[k])))
        reasons.push('机位角度、构图与光影均未记录');
    }
    const review=shot.hdReview;
    const hd={reviewed:'已复核',pending:'待复核',missing:'复核未完成'}[review?.status] || '未复核';
    // Ignore adjacent grades and moving shots. A large discrepancy can mean
    // the descriptions shifted by one cut, so keep both for comparison.
    const grades=['特写','近景','中景','全景','远景'];
    const initial=grades.indexOf(text(shot.shotSize).replace(/^(?:大|过肩|面部|半身)/,''));
    const observed=grades.indexOf(review?.observedSize);
    if (review?.status==='reviewed' && initial>=0 && observed>=0 && Math.abs(initial-observed)>=2 &&
        !/跟拍|推近|拉远|变焦|转场/.test(shot.camera || ''))
      reasons.push('首轮记录为'+shot.shotSize+'，高清帧为'+review.observedSize+'，请核对镜号和切点');
    if (review?.status==='missing' || review?.status==='pending') reasons.push(text(review.reason) || '高清'+hd);
    reasons.push(...issues.filter(c=>overlaps(c,shot)).map(c=>text(c.reason)),continuity(source[i-1],shot,roles));
    if (/待核|需复核|请核对|疑似|不一致/.test(text(shot.continuityNote))) reasons.push(text(shot.continuityNote));
    if (i && ranges[part-1]?.first===i+1 &&
      own.some(l=>l.start<shot.start-0.02 && l.end>shot.start+0.02))
      reasons.push('对白跨越剧情段边界，请核对尾音与承接');
    return {id:String(shot.id),part,source:sourceLabel,voice:voiceLabel,hd,missing,reasons:unique(reasons)};
  });
  const parts=ranges.map((p,i)=>({
    index:i+1,method:text(p.method) || (local?'镜头与停顿估算':'已有分段记录'),
    ...summary(shots.filter(s=>s.part===i+1)),
  }));
  if (local) notes.push('本机仅检测切点与可用的原声，未调用视觉模型');
  else if (!coverage.length && source.length) notes.push('沿用已有拉片记录，未保存逐批分析来源');
  if (ranges.some(p=>p.method==='镜头与停顿估算')) notes.push('部分剧情段由切点与原声停顿估算，请核对剧情边界');
  return {...summary(shots),shots,parts,notes:unique(notes)};
}
