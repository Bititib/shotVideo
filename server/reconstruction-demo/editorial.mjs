import { reconcileCast } from './batch-result.mjs';
import { clean, pad } from './story.mjs';

const encode=data=>'\n输入数据\n'+JSON.stringify(data);
const concise=(v,n)=>clean(v).slice(0,n);
const castPrompt='你是电影场记。只做跨场次角色消歧。每行含原ID、称呼、类别、外形、出镜范围、典型镜头及台词。根据外形、经历、同一剧情功能和对白识别同人，注意主角在不同时间会更换衣服，误判年龄不能单独排除同人。同框角色、不同类别、证据不足不能合并。给角色稳定简短称呼，有明确人名用原文，否则按职能或特征命名。只返回 JSON {"identities":[{"ids":["role_1","role_4"],"name":"统一称呼","evidence":"简述依据"}]}。每个角色仅出现一次，未合并但需改名可单列。不得发明角色，示例编号没有实际含义。';
function sample(items) {
  return [...new Set([items[0],items[Math.floor(items.length/2)],items.at(-1)])].filter(Boolean);
}

export async function unifyPeople(a,ask) {
  if (!a.characters.length) return;
  const entries=a.characters.map(c=>{
    const seen=a.shots.filter(s=>s.characters.includes(c.id));
    const examples=sample(seen).map(s=>s.id+' '+concise(s.title,24));
    const voice=sample(a.lines.filter(l=>l.speaker===c.name)).map(l=>concise(l.text,55));
    return [c.id,c.name,c.kind,concise(c.appearance,90),[seen[0]?.id,seen.at(-1)?.id],examples,voice];
  });
  const groups=[];
  for (let i=0;i<entries.length;i+=22) {
    const rows=entries.slice(i,i+22);
    const ids=new Set(rows.map(r=>r[0]));
    const together=a.shots.flatMap(s=>s.characters.flatMap((x,j)=>s.characters.slice(j+1).map(y=>[x,y])))
      .filter(([x,y])=>ids.has(x)&&ids.has(y)).map(pair=>pair.sort().join('/'));
    const result=await ask('人物归一-'+pad(i/22+1),castPrompt+encode({rows,together:[...new Set(together)],
      clues:sample(a.lines.filter(l=>l.speaker==='待辨认')).map(l=>concise(l.text,100))}));
    if(!Array.isArray(result?.identities)) {
      a.issues.push({start:0,end:a.shots.at(-1).end,reason:'人物回执缺失，保留原角色待核'});
      continue;
    }
    for (const g of result.identities) {
      if(!Array.isArray(g?.ids) || !g.ids.length || !clean(g.evidence) ||
        new Set(g.ids).size!==g.ids.length || !g.ids.every(k=>ids.has(k)))continue;
      groups.push(g);
    }
  }
  const before=new Map(a.characters.map(r=>[r.id,r.name]));
  reconcileCast(a,groups);
  const renamed=new Map();
  for(const g of groups){
    const c=a.characters.find(r=>r.id===g.ids[0]);
    if(!c || !g.ids.slice(1).every(id=>c.aliases?.includes(before.get(id))))continue;
    const name=clean(g.name);
    if(!name || name.length>32 || /[@“”\r\n]/.test(name) || a.characters.some(r=>r!==c&&r.name===name))continue;
    const original=c.name;
    c.aliases=[...new Set([original,...(c.aliases||[])])].filter(n=>n!==name);
    c.name=name;
    c.identityEvidence=g.evidence;
    for(const other of [original,...c.aliases])if(other!==name && !a.characters.some(r=>r.name===other))renamed.set(other,name);
    for(const l of a.lines)if(l.speaker===original)l.speaker=name;
  }
  if(renamed.size){
    const pattern=new RegExp([...renamed.keys()].sort((x,y)=>y.length-x.length).map(n=>n.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&')).join('|'),'gu');
    for(const s of a.shots)for(const key of ['speaker','title','action','stateIn','stateOut','subject','event','framePrompt','videoPrompt',
      'composition','gaze','emotion','propState','hand','beats','continuityNote','focus'])
      if(s[key])s[key]=s[key].replace(pattern,n=>renamed.get(n));
  }
}

const plotPrompt='作为电影剪辑师，给当前连续镜头按剧情分段。输入 shots 每行是全片镜号、起秒、止秒、镜头、人物、对白编号、切出提示，lines 为编号、说话人、原话。只用镜号作边界。按事件、问答、情绪反应、转场、对白停顿选择切点，不拆开交接动作或问答。goal 为参考段长秒数，长对话按话题分开。镜号从 first 到 last 连续全覆盖。返回 JSON {"parts":[{"lastShot":数字,"title":"具体事件短标题","cutReason":"说明动作落点及转场"}],"voices":{"U01":"角色名"}}。lastShot 是本段最后一个镜号，必须递增，最后一段终止于 last。非片尾时末段可留给下一窗口承接。voices 只给待辨认台词及需要改为旁白的台词，使用已列出的人名或旁白，多人混杂或不确定留空。禁止复述台词、解释或给出医学评价。';

export async function segmentStory(a,settings,ask,update=()=>{}) {
  const suggested=[];
  let start=0,window=0;
  const roles=a.characters.filter(c=>c.kind==='person').map(c=>c.name);
  const names=new Map(a.characters.map(r=>[r.id,r.name]));
  while(start<a.shots.length) {
    const rows=[],lines=new Map();
    let size=0;
    for(const s of a.shots.slice(start,start+42)){
      const heard=a.lines.filter(l=>s.utteranceIds.includes(l.id));
      const row=[start+rows.length+1,+s.start.toFixed(2),+s.end.toFixed(2),concise(s.title,32),s.characters.map(id=>names.get(id)),s.utteranceIds,
        heard.some(l=>l.end>s.end+0.02)?'跨镜台词':concise(s.transition,12)];
      const extra=heard.filter(l=>!lines.has(l.id)).map(l=>[l.id,l.speaker,concise(l.text,180)]);
      size+=JSON.stringify([row,extra]).length;
      if(rows.length && size>5300)break;
      rows.push(row);
      for(const l of extra)lines.set(l[0],l);
    }
    const last=start+rows.length,final=last===a.shots.length;
    update('剧情分段 · 镜头 '+(start+1)+'–'+last,56+Math.floor(4*start/a.shots.length));
    const input={first:start+1,last,final,goal:settings.goal,previous:suggested.at(-1)?.title,roles,shots:rows,lines:[...lines.values()]};
    const result=await ask('剧情窗口-'+pad(++window),plotPrompt+encode(input));
    const parts=result?.parts;
    let cursor=start;
    if(!Array.isArray(parts) || !parts.length || !parts.every(p=>{
      if(!Number.isInteger(p?.lastShot) || p.lastShot<=cursor || p.lastShot>last || !clean(p.cutReason) || !clean(p.title))return false;
      cursor=p.lastShot;return true;
    }) || cursor!==last) return;
    // The next request re-reads the open event. Only its final owner contributes a cut or a voice.
    const accepted=!final && parts.length>1 ? parts.slice(0,-1) : parts;
    const end=accepted.at(-1).lastShot;
    const owned=new Set(a.shots.slice(start,end).map(s=>s.id));
    for(const l of a.lines) {
      if(!owned.has(l.shotIds[0]))continue;
      const voice=clean(result.voices?.[l.id]);
      if (voice==='旁白' || (l.speaker==='待辨认' && roles.includes(voice))) {
        l.speaker=voice;
        l.kind=voice==='旁白'?'旁白':'对白';
        l.review=true;
      }
    }
    for(const part of accepted){
      suggested.push({firstShot:start+1,lastShot:part.lastShot,title:part.title,cutReason:part.cutReason});
      start=part.lastShot;
    }
  }
  for(const s of a.shots)s.speaker=[...new Set(a.lines.filter(l=>l.shotIds[0]===s.id).map(l=>l.speaker))].join('、');
  return suggested;
}

const directorPrompt='你是分镜导演。只精修输入镜头的中文视频生成提示词，输出 JSON {"visual":"本段构图、光线和角色造型","shots":[{"id":"原镜号","description":"单镜导演描述"}],"continuity":"声音衔接和动作末态"}。每行是镜号、可用秒数、场景景别、动作、末态、说话人。逐行同序输出，镜号保留前导零。按镜内动作节拍展开，不限字数，结合动作难度描述景别、焦点、运镜、表情、视线、道具接触与末态，短镜只做一个动作。遵守已有描述与角色名，无画面证据就注明待核。禁止重复写对白、时间码、标签、引号、字幕、额外情节及医学或营销主张。';
const directorText=v=>clean(v).replace(/[“”]/g,'').replace(/\s+/g,' ').trim();

// A stopped stream may contain a verified prefix of complete shot objects.
// Never close unfinished JSON or treat a partial result as a completed request.
export function directorPrefix(text,ids) {
  const header=/"shots"\s*:\s*\[/.exec(text);
  if(!header)return [];
  const object=/\s*(\{\s*"id"\s*:\s*"?\d+"?\s*,\s*"description"\s*:\s*"(?:\\.|[^"\\])*"\s*\})\s*([,\]])/y;
  object.lastIndex=header.index+header[0].length;
  const prefix=[];
  for(const id of ids){
    const match=object.exec(text);
    if(!match)break;
    let shot;
    try {shot=JSON.parse(match[1]);}catch{break;}
    const description=directorText(shot.description);
    if(Number(shot.id)!==Number(id) || !description || description.includes('@'))break;
    prefix.push({id,description});
    if(match[2]===']')break;
  }
  return prefix;
}

export async function refineShots(a,part,index,ask,progress=()=>{}) {
  const shots=a.shots.slice(part.first-1,part.last);
  const writing={visual:'',shots:[],continuity:''};
  const rows=shots.map((s,i)=>{
    const t=part.timeline[i];
    return [s.id,+(t.end-t.start).toFixed(3),[s.scene,s.shotSize,s.camera==='auto'?'':s.camera].filter(Boolean).join(' ').slice(0,60),
      concise(s.action||s.title,140),concise(s.stateOut,55),concise(s.speaker,38)];
  });
  for(let start=0;start<rows.length;start+=16){
    const chunk=rows.slice(start,start+16);
    const phase='导演精修-'+pad(index+1)+'-'+pad(start/16+1);
    progress(phase);
    const input={title:part.title,previous:start?rows[start-1][4]:concise(part.previous,100),
      next:concise(part.next,100),shots:chunk};
    let result,partial=[];
    try {
      result=await ask(phase,directorPrompt+encode(input),{
        onPartial:text=>{partial=directorPrefix(text,chunk.map(s=>s[0]));},
      });
    } catch(e) {
      if (e.taskStatus==='needs_review' && (partial.length || writing.shots.length)) {
        e.partialWriting={...writing,shots:[...writing.shots,...partial]};
      }
      throw e;
    }
    if(!Array.isArray(result?.shots) || result.shots.length!==chunk.length)return;
    const mapped=result.shots.map((s,i)=>{
      const id=chunk[i][0],description=directorText(s?.description);
      const key=String(s?.id??'').replace(/^S/i,'');
      if(!/^\d+$/.test(key) || Number(key)!==Number(id) || !description || /@/.test(description))return null;
      return {id,description};
    });
    if(mapped.some(s=>!s))return;
    writing.shots.push(...mapped);
    writing.visual ||= directorText(result.visual);
    writing.continuity=directorText(result.continuity);
  }
  return writing;
}

const overviewPrompt='你是全片剪辑师。仅根据有序事件表写全片梗概并优化事件之间的衔接。events 每行依次为事件编号、持续秒数、标题、切点说明。只允许合并相邻事件，保持全部顺序。以 goal 秒为参考，尽量合并前后相关的短场，避免过碎，同段尽量不超过 limit 秒，独立完整的长场可保留。输出 JSON {"summary":"120字以内的剧情起因、转折和收束，原片观点只记为人物叙述","parts":[{"through":整数,"title":"简短剧情标题","cutReason":"落点、转场或对白承接"}]}。through 是本段所含最后一个事件编号，逐段递增，最后必须等于事件总数。禁止复述营销或医疗结论。';

// A compact event index is sufficient to join across window boundaries.
// Only accepted shot boundaries can survive this pass.
export async function joinEvents(a,parts,settings,ask) {
  if(!parts?.length || parts.length===1)return parts;
  const events=parts.map((p,i)=>[i+1,+(a.shots[p.lastShot-1].end-a.shots[p.firstShot-1].start).toFixed(2),
    concise(p.title,34),concise(p.cutReason,55)]);
  const small=events.length<=40;
  const outline=small?events:events.map(([n,t,title])=>[n,t,title.slice(0,16)]);
  if (JSON.stringify(outline).length>5500) return parts;
  const result=await ask('段落衔接-01',overviewPrompt+encode({goal:settings.goal,limit:settings.limit,events:outline}));
  const merged=[];
  let i=0;
  if(Array.isArray(result?.parts))for(const p of result.parts){
    if(!Number.isInteger(p?.through) || p.through<=i || p.through>parts.length || !clean(p.title) || !clean(p.cutReason))break;
    const firstShot=parts[i].firstShot,lastShot=parts[p.through-1].lastShot;
    if(p.through>i+1 && a.shots[lastShot-1].end-a.shots[firstShot-1].start>settings.limit+0.001) {
      const originals=parts.slice(i,p.through);
      // Never turn an overlong proposed scene into one billed prompt per raw shot.
      if(originals.some(part=>!clean(part.cutReason)))return parts;
      merged.push(...originals);
    }else merged.push({firstShot,lastShot,title:clean(p.title),cutReason:clean(p.cutReason)});
    i=p.through;
  }
  if(i!==parts.length){
    a.issues.push({start:0,end:a.shots.at(-1).end,reason:'剧情衔接回执不完整，已保留各窗口原始分段'});
    return parts;
  }
  a.summary=concise(result.summary,500);
  return merged;
}

const speakerPrompt='你是对白场记。只标注原有台词的说话人。rows 为台词ID、所在镜头、原说话人、原文。依据称呼、上下句逻辑、独白或画外解说位置，选择 roles 中的确切人名或旁白。多人混在一句、听不清或没有把握时用空字符串。只返回 JSON {"voices":{"U01":"人名"}}，不复述或改写原文。';
export async function identifyVoices(a,ask) {
  const roles=a.characters.filter(c=>c.kind==='person').map(c=>c.name);
  const targets=a.lines.filter(l=>l.speaker==='待辨认' || l.kind==='旁白');
  for(let i=0;i<targets.length;i+=36){
    const subset=targets.slice(i,i+36);
    const rows=subset.map(l=>[l.id,concise(a.shots[Number(l.shotIds[0])-1]?.title,20),l.speaker,concise(l.text,108)]);
    const result=await ask('对白核对-'+pad(i/36+1),speakerPrompt+encode({roles,rows}));
    for(const l of subset){
      const voice=clean(result?.voices?.[l.id]);
      if(voice!=='旁白' && (!roles.includes(voice) || l.kind==='旁白'))continue;
      l.speaker=voice;
      l.kind=voice==='旁白'?'旁白':'对白';
      l.review=true;
    }
  }
  for(const s of a.shots)s.speaker=[...new Set(a.lines.filter(l=>l.shotIds[0]===s.id).map(l=>l.speaker))].join('、');
}

const proofPrompt='你是终审场记。根据镜头记录纠正剧情梗概及段落元数据。rows 依次是段号、现标题、原切点理由、关键镜头动作样本。核对动作由谁完成、诊室出现次序、时间跨度和物品属性，删去镜头不支持的细节，不将角色陈述写成客观疗效。只列有误的段落，标题要精炼，理由写清实际切点。voiceRuns 是连续同一说话人台词的编号、镜头、类型和原文，结合跨场景第一人称回忆、画外产品介绍与现场对话，列出明确是画外旁白的台词编号，勿将口型对白改为旁白。严格返回 JSON {"summary":"修正后的百字剧情梗概","corrections":[{"part":1,"title":"标题","reason":"简短切点原因"}],"narration":["U01"]}。不输出镜头细节或原话，禁止改动分段边界。';

function voiceRuns(a) {
  const runs=[];
  for(const l of a.lines){
    const last=runs.at(-1);
    if(last && last[0].speaker===l.speaker)last.push(l);
    else runs.push([l]);
  }
  return runs.filter(r=>r.length>=5 && r[0].speaker!=='待辨认' && r.some(l=>l.kind==='旁白'))
    .flat().slice(0,20).map(l=>[l.id,concise(a.shots[Number(l.shotIds[0])-1]?.title,16),l.kind,concise(l.text,65)]);
}

export async function proofStory(a,groups,ask) {
  if(!a.summary || groups.length<2 || groups.length>22)return;
  const rows=groups.map((g,i)=>{
    const shots=a.shots.slice(g.first-1,g.last);
    return [i+1,concise(g.title,24),concise(g.reason,48),sample(shots).map(s=>concise(s.action||s.title,33))];
  });
  const runs=voiceRuns(a);
  const input={summary:a.summary,rows,voiceRuns:runs};
  if(JSON.stringify(input).length>6000)return;
  const result=await ask('场记终审-01',proofPrompt+encode(input));
  if(!clean(result?.summary) || !Array.isArray(result.corrections) || !Array.isArray(result.narration))return;
  const corrections=new Map();
  for(const item of result.corrections) {
    if(!Number.isInteger(item?.part) || !groups[item.part-1] || !clean(item.title) || !clean(item.reason) ||
      corrections.has(item.part) || /[@“”\r\n]/.test(item.title))return;
    corrections.set(item.part,{title:concise(item.title,60),reason:concise(item.reason,240)});
  }
  for(const [number,value] of corrections)Object.assign(groups[number-1],value);
  const narration=result.narration.filter(id=>runs.some(([u])=>u===id));
  for(const l of a.lines)if(narration.includes(l.id))l.kind='旁白';
  a.summary=concise(result.summary,500);
  a.proof={revised:[...corrections.keys()],narration};
}
