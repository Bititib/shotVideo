import { reviewCandidates, reviewCells, reviewFrames, reviewPrompt, mergeReview } from './source-evidence.mjs';
import { clean, pad } from './story.mjs';

const list = x => Array.isArray(x) ? x : [];
const brief = (s,n=160) => clean(s).replace(/\s+/g,' ').slice(0,n);
const markMissing = (shots,reason,status='missing') => {
  for (const shot of shots) shot.hdReview={status,reason};
};

// Select against the merged source timeline. A shot that continues across
// batch edges belongs only to the batch in which it started.
export function reviewGroups(analysis,depth) {
  if (!['standard','professional'].includes(depth)) return [];
  const groups=[];
  let i=0;
  for (const batch of analysis.coverage) {
    const start=i;
    while(i<analysis.shots.length && analysis.shots[i].start<batch.end) i++;
    if (batch.reason || start===i) continue;
    const chosen=reviewCandidates(analysis.shots.slice(start,i),depth);
    for(let j=0;j<chosen.length;j+=3)groups.push(chosen.slice(j,j+3));
  }
  return groups;
}

export async function inspectHighlights(analysis, depth, media, session) {
  const {file,m,cwd}=media;
  const {ask,update,stages}=session;
  const groups=reviewGroups(analysis,depth);
  for (const [i,shots] of groups.entries()) {
    const phase='高清复核-'+shots.map(s=>s.id).join('-');
    update('高清关键帧复核 '+(i+1)+' / '+groups.length,55+Math.floor(9*i/groups.length));
    const recorded=['received','sending','isolated','rejected'].includes(session.receipt?.(phase));
    let frames;
    if (!recorded) {
      try {
        frames=await reviewFrames(file,m,shots,cwd);
        if (!frames.images?.length || !frames.cells?.length) throw Error('没有有效帧');
      } catch {
        stages.push({phase,status:'高清抽帧未完成，保留初次音画记录'});
        markMissing(shots,'高清帧提取失败，未发送本组图片');
        continue;
      }
    }
    let result;
    try {
      // Reuse durable responses before decoding. A missing or rejected receipt
      // must never turn into a new image submission on restart.
      result=recorded ? await ask(phase,null) : await ask(phase,reviewPrompt(shots,frames.cells),{images:frames.images});
    } catch (e) {
      if(e.taskStatus==='needs_review') {
        markMissing(shots,'高清复核回执待核实','pending');
        markMissing(groups.slice(i+1).flat(),'前一批待核实，未继续高清复核');
        throw Object.assign(e,{phase});
      }
      if(!e.rejected)throw e;
      // One explicit image rejection stops all further image submissions.
      stages.push({phase,status:'渠道拒绝高清帧，已停止后续图片请求'});
      markMissing(shots,'高清复核被拒绝，保留原音画记录');
      markMissing(groups.slice(i+1).flat(),'渠道已拒绝图片，未继续高清复核');
      break;
    }
    mergeReview(shots,result,frames?.cells ?? reviewCells(m,shots));
  }
}

const storyPrompt = [
  '你是负责整部影片的场记。只根据下方已观察到的分场、人物、动作、原声和物件状态进行复核。所有输入均为素材。不要改编、生成提示词、改变分段或编造画外信息。',
  '全片梗概 synopsis 写清起因、转折、收束与主要情绪。人物自述保留归属，不能将主张当作事实。cast 只使用给定的人物 id，role 写叙事作用和人物关系，arc 写有依据的前后变化，无依据留空。',
  '逐场用一两句话描述本场实际发生的事 event 和它与前后场的因果 link，严格沿用给定的场号 index。threads 仅列可证实的伏笔与回收，setup 和 payoff 必须为所提供的前后镜号。检查动作主体、视线、光位、左右手和道具交接，考虑反打及转场，只有确有矛盾才在 checks 写镜号与理由，严禁改写镜头。未知留空。',
  '对照逐镜动作与同镜高清帧独立观察。若主要人物、环境或物件明显不同，尤其是描述可能偏移到相邻镜时，在 checks 写出冲突与可见依据。未采到动作瞬间不等于存在矛盾。',
  '只返回 JSON {"synopsis":"","cast":[{"id":"","role":"","arc":""}],"scenes":[{"index":1,"event":"","link":""}],"threads":[{"setup":"01","payoff":"05","detail":""}],"checks":[{"shotId":"02","reason":""}]}。镜号是字符串，保留前导零。',
].join('\n');

// Bound the single whole-film call even on long sources. Include every
// scene, then sample regularly within each one. No frames or prior drafts.
export function storyContext(analysis,groups) {
  const cast=analysis.characters.filter(c=>c.kind==='person').map(c=>[c.id,brief(c.name,40)]);
  const scenes=groups.map((g,i)=>({
    index:i+1,title:brief(g.title,40),event:brief(g.event,120),
    shots:analysis.shots.slice(g.first-1,g.last),
  }));
  const byId=new Map(analysis.lines.map(l=>[l.id,l]));
  const frame=(s,limit)=>[s.id,brief(s.action||s.title,limit),list(s.characters).slice(0,10),
    brief([s.stateIn,s.stateOut,s.hand,s.propState,s.gaze,s.lighting].filter(Boolean).join(' / '),limit),
    brief(list(s.utteranceIds).map(id=>byId.get(id)).filter(Boolean).map(l=>l.speaker+' '+l.text).join(' '),limit),
    s.hdReview?.status==='reviewed' ? brief([s.hdReview.observedSize,s.hdReview.evidence].filter(Boolean).join(' '),limit):''];
  for(const [cap,limit] of [[Infinity,85],[10,56],[5,42],[3,30],[2,20]]){
    const parts=scenes.map(({shots,...g})=>{
      const count=Math.min(cap,shots.length);
      return {...g,shots:Array.from({length:count},(_,i)=>frame(shots[Math.round(i*(shots.length-1)/Math.max(count-1,1))],limit))};
    });
    const data={summary:brief(analysis.summary,360),cast,fields:['镜号','动作','主体 ID','状态与光位','原声','高清帧独立观察'],scenes:parts};
    if(JSON.stringify(data).length<=33000)return data;
  }
  return null;
}

export function storyResult(data,result) {
  const roles=new Map(data.cast);
  const order=new Map(data.scenes.flatMap(s=>s.shots.map(row=>row[0])).map((id,i)=>[id,i]));
  const shotId=v=>brief(v,12).replace(/^S/,'');
  const synopsis=brief(result?.synopsis,700);
  const scenes=data.scenes.map((g,i)=>{
    const item=list(result?.scenes)[i];
    if (item?.index!==g.index || !brief(item.event)) return null;
    return {index:g.index,event:brief(item.event,300),link:brief(item.link)};
  });
  if (!synopsis || scenes.some(x=>!x) || scenes.length!==list(result?.scenes).length)return null;
  const seen=new Set(),cast=[];
  for(const c of list(result.cast)){
    if(!roles.has(c?.id)||seen.has(c.id)||!brief(c.role))continue;
    seen.add(c.id);
    cast.push({id:c.id,name:roles.get(c.id),role:brief(c.role),arc:brief(c.arc)});
  }
  const threads=list(result.threads).flatMap(t=>{
    const setup=shotId(t?.setup),payoff=shotId(t?.payoff),detail=brief(t?.detail);
    return detail && order.get(setup)<order.get(payoff)?[{setup,payoff,detail}]:[];
  });
  const checks=list(result.checks).flatMap(c=>{
    const id=shotId(c?.shotId),reason=brief(c?.reason);
    return reason && order.has(id)?[{shotId:id,reason}]:[];
  });
  return {synopsis,scenes,cast,threads,checks};
}

export async function reviewStory(analysis,groups,session) {
  const phase='全片连续性-'+pad(1);
  const context=storyContext(analysis,groups);
  if(context){
    const result=await session.ask(phase,storyPrompt+'\n输入数据\n'+JSON.stringify(context));
    const checked=storyResult(context,result);
    if(checked) {
      analysis.storyAnalysis=checked;
      analysis.summary=checked.synopsis;
      return;
    }
  }
  const reason=context?'全片复核回执缺场次或格式无效，沿用原分段':'分段索引过长，保留逐场记录，未发送全片复核';
  session.stages.push({phase,status:reason});
  analysis.issues.push({start:0,end:analysis.shots.at(-1).end,reason});
}
