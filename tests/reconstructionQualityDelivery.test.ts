import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { draftPart } from '../server/reconstruction-demo/story.mjs';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';

const model='test-quality-reader';
const key='quality-delivery-test-01';
const defaults={analysisModel:model,requestKey:key,version:1};
const plan={continuity:'纪念品交给乘客，司机在站台等候。',scenes:['司机递出纪念品','乘客离开']};
const badPose={id:'01',category:'运镜',reason:'按相邻镜头统一方位。',before:'Milo居中偏左',after:'Milo居中偏右'};
const goodTiming={id:'02',category:'动作',reason:'不足一秒无法写完长网址。',before:'用笔写下完整网址',after:'仅补末笔，随后露出完整网址'};
const authorize=vi.fn();
let dir:string,id:string,db:ReturnType<typeof createStore>;
beforeEach(()=>{
  authorize.mockReset();
  dir=mkdtempSync(join(tmpdir(),'quality-queue-'));
  db=createStore(dir);
  db.configureModels(()=>({text:[{id:model,real:true}]}));
  id=db.create('车站','',{userId:27});
});
afterEach(()=>{
  db.sql.close();
  rmSync(dir,{recursive:true,force:true});
});

function savedSource(sourceOnly=true){
  const settings={limit:20,goal:12,aspectRatio:'9:16',analysisModel:model};
  const shots=['递出纪念品','书写地址','走向出口'].map((action,i)=>({
    id:'0'+(i+1),start:2*i,end:2*i+2,firstFrame:20*i,endFrame:20*i+20,
    title:action,scene:'站台',action,characters:['a'],utteranceIds:i===0?['U01']:i===2?['U02']:[],
    ...(i===0?{composition:'Milo居中偏左，背景是候车室。',evidence:'原片画格复核 · 5 帧'}:{}),
    framePrompt:'不可泄露旧稿画面',videoPrompt:'不可泄露旧稿运镜',
  }));
  const lines=[
    {id:'U01',kind:'对白',speaker:'Milo',start:0,end:1,text:'Old offer.',shotIds:['01']},
    {id:'U02',kind:'对白',speaker:'Milo',start:4,end:5,text:'Wait here.',shotIds:['03'],approved:true},
  ];
  const analysis={workflow:sourceOnly?'analysis':'adapt',shots,lines,issues:[],characters:[{id:'a',name:'Milo',kind:'person'}]};
  const parts=[{first:1,last:2},{first:3,last:3}].map((g,i)=>{
    const p=draftPart(analysis,g,i?2:4,settings);
    if(!sourceOnly){
      p.text=p.baseline=p.text+'\n不可泄露旧稿正文';
      p.directorGuide={text:p.text};
      const ids=p.timeline.map((t:any)=>t.id);
      p.writing={visual:'不可泄露旧稿开场',continuity:'不可泄露旧稿衔接',geminiIds:ids};
      p.directorReview={checkedIds:ids,unreviewedIds:[],flags:[],changes:[{reason:'不可泄露旧稿修改意见'}]};
    }
    return {...p,errors:[],locked:false};
  });
  const doc={...analysis,settings,parts,version:1,mode:'website',stages:[],audit:{}};
  db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
  db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...analysis,delivery:true}),id);
  return load(1);
}
function load(version:number){
  const row=db.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?').get(id,version);
  return JSON.parse(row.body);
}

// Replace the transport, not the queue, session, batcher, review or version store.
function fixture({skipShot=false,conflicts=false,initial=false,stopAt='',badPart=0,
  isolatedAt='',syncSpeech=false,separateReceipt=false,restartText=false,conform=false,
  story=plan,omitOpening=false,parallel=false}={}){
  const calls:Array<{phase:string,prompt:string,data:any,video:boolean,modelId:string}>=[];
  const requestModel=async (ctx:any,r:any,mark:()=>void)=>{
    mark();
    const phase=r.phase;
    const data=JSON.parse(r.prompt.split('\n输入数据\n').at(-1));
    calls.push({phase,prompt:r.prompt,data,video:!!r.video,modelId:ctx.input.modelId});
    if(phase===stopAt)throw Error('模拟已发出请求，尚未收到模型回复');
    if(phase===isolatedAt || isolatedAt==='dual'&&['改编台词-01-1','导演编排-01-01'].includes(phase)){
      if(separateReceipt)return JSON.stringify({isolated:true,emptyResponse:true,finishReason:'GATEWAY_TIMEOUT'});
      // Let the real local session isolate the phase, retain the original error
      // and expose its empty receipt only to the independent remaining stages.
      throw Object.assign(Error('Gemini2API HTTP 504 · test gateway timeout'),{httpStatus:504,isolated:true});
    }
    if(initial&&r.video)return JSON.stringify({characters:[],shots:[{start:0,end:2,title:'出站',scene:'站台',action:'乘客离开',characters:[]}]});
    if(initial&&phase.startsWith('剧情窗口'))return JSON.stringify({parts:[{lastShot:data.last,title:'出站',cutReason:'乘客离开'}]});
    if(phase.startsWith('全片统筹'))return JSON.stringify(initial?{...plan,scenes:['乘客离开']}:story);
    if(phase.startsWith('改编台词'))return JSON.stringify({lines:data.lines.map(([line]:string[])=>[line,'陌生人','My gift.'])});
    if(/^导演(编排|补写)/.test(phase)){
      if(data.part===badPart)return JSON.stringify({shots:[]});
      const rows=data.batch.filter((t:any)=>!skipShot||phase.startsWith('导演补写')||t.id!=='02');
      const spoken=syncSpeech?[{id:'U01',text:'Here you go.'},{id:'U02',text:'Do not apply.'}]:undefined;
      return (restartText?'{"visual":"写到一半\n':'')+JSON.stringify({visual:omitOpening&&data.part===1?'':'阳光透过站台玻璃窗。',continuity:'车灯亮起。',spoken,shots:rows.map((t:any)=>({
        id:t.id,description:t.id==='01'?'50mm 平视中景，Milo居中偏左，机位固定。':'35mm 中景，焦点跟随手部。',
        sound:'保留脚步声。',beats:t.id==='02'&&conflicts?
          [{end:t.start+0.6,action:'用笔写下完整网址。'},{end:t.end,action:'抬笔。'}]:
          [{end:t.end,action:'抬眼望向出口。'}],
      }))});
    }
    if(phase.startsWith('场记合稿')){
      return JSON.stringify({opening:'暖光下两人隔桌相望。',out:'停在车灯亮起前。',
        ...(syncSpeech?{spoken:[{id:'U01',text:'Your ticket.'},{id:'U02',text:'Never use.'}]}:{}),patches:data.cuts.map((q:any)=>({
        id:q.id,camera:'50mm 固定机位，平视中近景，前景留出车窗边缘。',audio:'车门轻声合上。',
        actions:conform?q.grid.map((_:any,j:number)=>j?'目光移向车门。':'抬眼望向出口。'):[],
      }))});
    }
    if(phase.startsWith('导演审校')){
      const issues=conflicts&&data.ids.includes('01')?(phase.includes('复核')?[badPose,goodTiming]:[badPose]):[];
      return JSON.stringify({checked:data.ids,issues});
    }
    throw Error('未预期的请求 '+phase);
  };
  if(parallel||isolatedAt&&!separateReceipt)Object.assign(requestModel,{localQualityParallel:true,localPreviewModel:model,localPreviewName:model});
  const run=async()=>{
    const worker=createWorker(db,{requestModel});
    try{await worker.tick();await worker.idle();}finally{worker.stop();}
    const status=initial?db.project(id).analysis:db.directorStatus(id);
    expect(status.status,status.error).toBe(stopAt?'needs_review':'completed');
    expect(calls.every(c=>c.modelId===model)).toBe(true);
    return load(initial?1:2);
  };
  return {calls,run};
}

describe('站内导演稿全片统筹队列',()=>{
  const quoted={continuity:'司机把“纪念品”交给“乘客”。',scenes:['司机递出“车票”','乘客离开']};

  it('只在统筹里接受成对引号，改编、编排与审校共用首份回执，正文只保留实际对白',async()=>{
    savedSource();
    const {calls,run}=fixture({story:quoted});
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    const input=JSON.parse(db.sql.prepare('SELECT input FROM tasks WHERE id=?').get(task.id).input);
    expect(input.director.integrityRevision).toBe(4);
    const doc=await run();
    expect(calls.filter(c=>c.phase.startsWith('全片统筹'))).toHaveLength(1);
    expect(doc.directorPlan).toMatchObject(quoted);
    expect(calls.find(c=>c.phase==='改编台词-01-1')?.data.story).toMatchObject(quoted);
    expect(calls.find(c=>c.phase==='导演编排-01-01')?.data.story).toMatchObject(quoted);
    expect(calls.find(c=>c.phase==='导演审校-01-01')?.data.ledger).toMatchObject(quoted);
    expect(doc.parts.map((p:any)=>p.text).join('\n').match(/“[^”]*”/g)).toEqual(['“My gift.”','“Wait here.”']);
    expect(doc.parts.every((p:any)=>!p.errors.length)).toBe(true);
  });

  it('缺少开场调度时不把带引号的统筹摘要插入局部恢复的正文',async()=>{
    savedSource();
    const {run}=fixture({story:quoted,omitOpening:true,skipShot:true,isolatedAt:'导演补写-01-01-1-1'});
    db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run(),p=doc.parts[0];
    expect(doc.directorPlan).toMatchObject(quoted);
    expect(p.writing.localIds).toEqual(['02']);
    expect(p.text).not.toContain(quoted.scenes[0]);
    expect(p.text.match(/“[^”]*”/g)).toEqual(['“Old offer.”']);
    expect(p.errors).toEqual([]);
  });

  it.each([
    '“未闭合','错误”','“外“内”层”','“ ”','“@图片1”','“【连续分镜】”','“换\n行”','“data:image/png”',
    '甲'.repeat(198)+'“乙”',
  ])('统筹拒绝非法或截断的场次引号 %#',async scene=>{
    savedSource();
    const {calls,run}=fixture({story:{...plan,scenes:[scene,'离开']}});
    db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run();
    expect(calls.filter(c=>c.phase.startsWith('全片统筹'))).toHaveLength(2);
    expect(doc.directorPlan.fallback).toBe(true);
  });

  it('统筹总纲在 1200 字处截断不能留下单侧引号',async()=>{
    savedSource();
    const {run}=fixture({story:{...plan,continuity:'甲'.repeat(1198)+'“乙”'}});
    db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    expect((await run()).directorPlan.fallback).toBe(true);
  });

  it('v3 重启仍采用第二份统筹回执，复用原先延迟的台词请求指纹',async()=>{
    savedSource();
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    db.sql.prepare("UPDATE tasks SET input=json_set(input,'$.director.integrityRevision',3) WHERE id=?").run(task.id);
    const cache=db.sql.prepare("INSERT INTO precision_steps(task,phase,status,result) VALUES(?,?,'received',?)");
    cache.run(task.id,'全片统筹-01',JSON.stringify(quoted));
    cache.run(task.id,'全片统筹-02',JSON.stringify(plan));
    let original='';
    const pause=Object.assign(async (_ctx:any,r:any,mark:()=>void)=>{
      mark();
      original=r.prompt;
      r.onDeferred({attempt:1,resumeAt:0,reason:'渠道未分配账号'});
      throw Error('模拟等待时进程退出');
    },{localQualityParallel:true,localPreviewModel:model,localPreviewName:model});
    const worker=createWorker(db,{requestModel:pause});
    try{await worker.tick();await worker.idle();}finally{worker.stop();}
    expect(db.sql.prepare("SELECT status FROM precision_steps WHERE task=? AND phase='改编台词-01-1'").get(task.id).status).toBe('deferred');
    db.sql.prepare("UPDATE tasks SET status='queued',error=NULL WHERE id=?").run(task.id);
    const {calls,run}=fixture({parallel:true});
    const doc=await run();
    expect(doc.directorPlan).toMatchObject(plan);
    expect(calls.filter(c=>c.phase.startsWith('全片统筹'))).toHaveLength(0);
    expect(calls.filter(c=>c.phase.startsWith('改编台词')).map(c=>c.prompt)).toEqual([original]);
  });

  it('同一回执中途重新开始且末尾完整时复用末稿，不重复补写，保留原始响应',async()=>{
    savedSource();
    const {calls,run}=fixture({restartText:true});
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run();
    expect(doc.parts[0].writing.geminiIds).toEqual(['01','02']);
    expect(calls.some(c=>c.phase.startsWith('导演补写'))).toBe(false);
    expect(db.sql.prepare("SELECT result FROM precision_steps WHERE task=? AND phase='导演编排-01-01'").get(task.id).result).toContain('写到一半');
  });

  it('一次提交复用已有拉片，按需改编、只补漏镜，审校修正短时书写并拦截画格翻转',async()=>{
    const old=savedSource();
    const {calls,run}=fixture({skipShot:true,conflicts:true});
    const body={...defaults,director:{brief:'替换产品',quality:true,adaptDialogue:true}};
    const task=db.enqueueDirector(id,body,authorize);
    expect(db.enqueueDirector(id,body,authorize).id).toBe(task.id);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledWith(model);
    const doc=await run();
    expect(load(1)).toEqual(old);
    expect(doc.workflow).toBe('adapt');
    expect(doc.directorPlan).toMatchObject({...plan,dialogueChanges:1,unresolved:[]});
    expect(calls[0].phase).toBe('全片统筹-01');
    expect(calls[0].data.outline).toHaveLength(2);
    expect(calls.find(c=>c.phase.startsWith('改编台词'))?.data.lines).toEqual([['U01','Milo',1,'Old offer.']]);
    expect(doc.lines.map((l:any)=>[l.speaker,l.text])).toEqual([['Milo','My gift.'],['Milo','Wait here.']]);
    expect(calls.some(c=>c.video)).toBe(false);
    expect(calls.map(c=>c.prompt).join('\n')).not.toContain('不可泄露旧稿');
    const writes=calls.filter(c=>/^导演(编排|补写)/.test(c.phase));
    expect(writes.map(c=>c.data.batch.map((t:any)=>t.id))).toEqual([['01','02'],['02'],['03']]);
    expect(writes[1].phase).toMatch(/^导演补写/);
    expect(writes.every(c=>c.data.story.continuity===plan.continuity)).toBe(true);
    expect(calls.find(c=>c.phase.endsWith('复核'))?.data.candidates).toContainEqual(
      expect.objectContaining({id:'02',reason:expect.stringContaining('书写时间不足')}));
    const [part,last]=doc.parts;
    expect(part.sourceOnly).toBeUndefined();
    expect(part.writing.geminiIds).toEqual(['01','02']);
    expect(part.writing.modelId).toBe(model);
    expect(part.directorReview.checkedIds).toEqual(['01','02']);
    expect(part.directorReview.changes).toEqual([goodTiming]);
    expect(part.directorReview.flags).toEqual([expect.objectContaining({id:'01',reason:expect.stringContaining('保留初稿')})]);
    expect(part.directorReview.beforeText).toContain(goodTiming.before);
    expect(part.text).toContain(goodTiming.after);
    expect(part.text).toContain(badPose.before);
    expect(part.text).not.toContain(badPose.after);
    expect(part.text).toContain('My gift.');
    expect(part.text).not.toContain('Old offer.');
    expect(last.directorReview.checkedIds).toEqual(['03']);
    expect(last.directorReview.beforeText).toBe(last.text);
    expect(doc.parts.every((p:any)=>!p.errors.length)).toBe(true);
    expect(db.sql.prepare("SELECT count(*) n FROM precision_steps WHERE task=? AND status='received'").get(task.id).n).toBe(calls.length);
  });

  it('全片重新编排不携带旧导演稿，未勾选改编时锁定现有对白',async()=>{
    const old=savedSource(false);
    const {calls,run}=fixture();
    db.enqueueDirector(id,{...defaults,director:{quality:true,strategy:'compose'}},authorize);
    const doc=await run();
    expect(load(1)).toEqual(old);
    expect(doc.lines).toEqual(old.lines);
    expect(calls.some(c=>c.phase.startsWith('改编台词'))).toBe(false);
    expect(calls.map(c=>c.prompt).join('\n')).not.toContain('不可泄露旧稿');
    expect(doc.parts.every((p:any)=>p.directorReview.beforeText===p.text)).toBe(true);
  });

  it('单段改编不得把未选中邻段的精修稿作为二审依据',async()=>{
    const old=savedSource(false);
    const {calls,run}=fixture();
    db.enqueueDirector(id,{...defaults,index:0,director:{quality:true,strategy:'compose'}},authorize);
    const doc=await run();
    expect(doc.parts[1]).toEqual(old.parts[1]);
    expect(calls.filter(c=>c.prompt.includes('不可泄露旧稿')).map(c=>c.phase)).toEqual([]);
  });

  it('不在单段改编或已有稿件上开放自动重写原声',()=>{
    savedSource(false);
    for(const index of [0,undefined])expect(()=>db.enqueueDirector(id,
      {...defaults,index,director:{quality:true,adaptDialogue:true}},authorize)).toThrow(/首次全片改编/);
    expect(authorize).not.toHaveBeenCalled();
    expect(db.directorStatus(id).status).toBe('idle');
  });

  it('常规模式不追加统筹、改编、补写或审校费用',async()=>{
    savedSource();
    const {calls,run}=fixture();
    db.enqueueDirector(id,{...defaults,director:{strategy:'compose'}},authorize);
    const doc=await run();
    expect(calls.map(c=>c.phase)).toEqual(['导演编排-01-01','导演编排-02-01']);
    expect(doc.directorPlan).toBeUndefined();
    expect(doc.parts[0].directorReview).toBeUndefined();
    expect(doc.parts[0].text).toContain('Old offer.');
  });

  it('未写入的原片段仍与对白一致，未知提交不自动重发',async()=>{
    const old=savedSource();
    const {calls,run}=fixture({stopAt:'导演编排-01-01'});
    db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    const doc=await run();
    expect(calls.map(c=>c.phase)).toEqual(['全片统筹-01','改编台词-01-1','导演编排-01-01']);
    expect(doc.parts[0].text).toBe(old.parts[0].text);
    expect(doc.parts[0].sourceOnly).toBe(true);
    expect(doc.parts[0].errors).toEqual([]);
    expect(doc.lines).toEqual(old.lines);
    expect(doc.directorPlan.dialogueChanges).toBe(0);
    expect(()=>db.enqueueDirector(id,{...defaults,requestKey:key+'-again',version:2,director:{quality:true}},authorize)).toThrow(/禁止重复/);
  });

  it('台词批次隔离后不再请求第二次，缺少同步台词时原声留待核',async()=>{
    const old=savedSource();
    const {calls,run}=fixture({isolatedAt:'改编台词-01-1',separateReceipt:true});
    db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    const doc=await run();
    expect(calls.filter(c=>c.phase.startsWith('改编台词')).map(c=>c.phase)).toEqual(['改编台词-01-1']);
    expect(doc.directorPlan).toMatchObject({unresolved:['U01'],dialogueChanges:0});
    expect(doc.lines).toEqual(old.lines);
    expect(doc.parts[0].text).toContain('Old offer.');
    expect(doc.parts[0].risks.join('。')).toContain('保留原声待核');
    expect(doc.parts[0].errors).toEqual([]);
  });

  it('隔离台词的原请求保留待核，尚未发送的镜头可同步改编本镜台词且不能修改已批准行',async()=>{
    const old=savedSource();
    const isolatedAt='改编台词-01-1';
    const {calls,run}=fixture({isolatedAt,syncSpeech:true});
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    const doc=await run();
    expect(calls.filter(c=>c.phase.startsWith('改编台词')).map(c=>c.phase)).toEqual([isolatedAt]);
    expect(calls.filter(c=>c.prompt.includes('spoken 数组')).map(c=>c.phase)).toEqual(['导演编排-01-01']);
    expect(db.sql.prepare('SELECT status,result FROM precision_steps WHERE task=? AND phase=?').get(task.id,isolatedAt))
      .toMatchObject({status:'isolated',result:expect.stringContaining('HTTP 504')});
    expect(doc.stages).toContainEqual({phase:isolatedAt,status:expect.stringContaining('待核实')});
    expect(load(1)).toEqual(old);
    expect(doc.directorPlan).toMatchObject({unresolved:[],synchronizedIds:['U01'],dialogueChanges:1});
    expect(doc.lines[0]).toMatchObject({id:'U01',speaker:'Milo',original:'Old offer.',text:'Here you go.',synchronized:true});
    expect(doc.lines[1]).toEqual(old.lines[1]);
    expect(doc.parts[0].text).toContain('Milo “Here you go.”');
    expect(doc.parts[0].directorReview.beforeText).toBe(doc.parts[0].text);
    expect(doc.parts[1].text).toContain('Wait here.');
    expect(doc.parts.map((p:any)=>p.text).join('\n')).not.toMatch(/Old offer|Do not apply/);
    expect(doc.parts.every((p:any)=>p.errors.length===0)).toBe(true);
  });

  it.each(['导演编排-01-01','导演审校-01-01'])('隔离 %s 后跳过原批次，不进入补写和校正，继续其他段',async isolatedAt=>{
    const old=savedSource();
    const {calls,run}=fixture({isolatedAt});
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run();
    expect(calls.filter(c=>c.phase===isolatedAt)).toHaveLength(1);
    expect(calls.some(c=>/导演补写|校正|复核/.test(c.phase))).toBe(false);
    expect(db.sql.prepare('SELECT status FROM precision_steps WHERE task=? AND phase=?').get(task.id,isolatedAt).status).toBe('isolated');
    if(isolatedAt.startsWith('导演编排')){
      expect(doc.parts[0].text).toBe(old.parts[0].text);
      expect(doc.parts[0].sourceOnly).toBe(true);
      expect(calls.some(c=>c.phase.startsWith('导演审校-01-'))).toBe(false);
    }else{
      expect(calls.filter(c=>c.phase===isolatedAt+'-交接')).toHaveLength(1);
      expect(doc.parts[0].directorReview.checkedIds).toEqual(['01','02']);
      expect(doc.parts[0].directorReview.unreviewedIds).toEqual([]);
      expect(doc.parts[0].directorReview.beforeText).toBe(doc.parts[0].text);
      expect(doc.parts[0].text).toContain('50mm');
    }
    expect(doc.parts[1].directorReview.checkedIds).toEqual(['03']);
    expect(doc.parts[1].errors).toEqual([]);
  });

  it.each([true,false])('对白与起句镜头均隔离时，合稿只能同步改编未锁定的起句，拒收半套结果 (%s)',async syncSpeech=>{
    const old=savedSource();
    const {calls,run}=fixture({isolatedAt:'dual',conform:true,syncSpeech});
    db.enqueueDirector(id,{...defaults,director:{quality:true,adaptDialogue:true}},authorize);
    const doc=await run();
    expect(calls.find(c=>c.phase==='场记合稿-01-01')?.data.dub.map((l:string[])=>l[0])).toEqual(['U01']);
    expect(doc.parts[0].writing.recoveredIds).toEqual(syncSpeech?['01','02']:['02']);
    expect(doc.directorPlan.unresolved).toEqual(syncSpeech?[]:['U01']);
    expect(doc.lines[0].text).toBe(syncSpeech?'Your ticket.':'Old offer.');
    expect(doc.lines[1]).toEqual(old.lines[1]);
    expect(doc.parts.every((p:any)=>!p.errors.length)).toBe(true);
    expect(load(1)).toEqual(old);
  });

  it.each([true,false])('声画衔接只处理孤立缺口，不重发超时编排，合稿须通过真实时轴验证，保留来源 (部分=%s)',async partial=>{
    const old=savedSource();
    const isolatedAt=partial?'导演补写-01-01-1-1':'导演编排-01-01';
    const {calls,run}=fixture({skipShot:partial,isolatedAt,conform:true});
    const task=db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run(),p=doc.parts[0];
    expect(calls.filter(c=>c.phase===isolatedAt)).toHaveLength(1);
    expect(db.sql.prepare("select status from precision_steps where task=? and phase=?").get(task.id,isolatedAt).status).toBe('isolated');
    const conform=calls.filter(c=>c.phase.startsWith('场记合稿'));
    expect(conform).toHaveLength(1);
    expect(conform[0].data.batch).toBeUndefined();
    expect(conform[0].data.cuts.map((s:any)=>s.id)).toEqual(partial?['02']:['01','02']);
    expect(conform[0].data.neighbours.map((s:any)=>s.id)).toEqual(partial?['01']:[]);
    expect(calls.map(c=>c.prompt).join(' ')).not.toContain('不可泄露旧稿');
    expect(p.writing.recoveredIds).toEqual(partial?['02']:['01','02']);
    expect(p.writing.geminiIds).toEqual(['01','02']);
    expect(p.writing.localIds).toBeUndefined();
    expect(p.directorReview.checkedIds).toEqual(['01','02']);
    expect(p.text).toContain('前景留出车窗边缘');
    expect(p.text).toContain('Old offer.');
    expect(p.errors).toEqual([]);
    expect(p.timeline).toEqual(old.parts[0].timeline);
    expect(doc.lines).toEqual(old.lines);
    expect(load(1)).toEqual(old);
  });

  it('一个批次中断不连带跳过整段审校，只对原片可追溯的占位镜做本地重排，来源单独标记',async()=>{
    savedSource();
    const isolatedAt='导演补写-01-01-1-1';
    const {calls,run}=fixture({skipShot:true,isolatedAt});
    db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run(),p=doc.parts[0];
    expect(calls.filter(c=>c.phase.startsWith('导演补写')).map(c=>c.phase)).toEqual([isolatedAt]);
    expect(calls.find(c=>c.phase==='导演审校-01-01')?.data.sourceCues).toEqual(['02']);
    expect(calls.map(c=>c.prompt).join('\n')).not.toContain('不可泄露旧稿');
    expect(p.writing.origins).toEqual({'01':'compose','02':'local'});
    expect(p.writing.localIds).toEqual(['02']);
    expect(p.writing.geminiIds).toEqual(['01']);
    expect(p.directorReview.checkedIds).toEqual(['01','02']);
    expect(p.directorReview.beforeText).toContain('书写地址');
    expect(p.text).toContain('Old offer.');
    expect(p.text).not.toContain('此镜调度未通过校验');
    expect(p.risks.join(' ')).toContain('原片记录重排待核');
    expect(p.errors).toEqual([]);
    const current=load(2);
    delete current.parts[0].directorReview;
    db.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=2').run(JSON.stringify(current),id);
    const next=fixture();
    db.enqueueDirector(id,{...defaults,version:2,index:0,requestKey:key+'-review',director:{strategy:'audit'}},authorize);
    await next.run();
    const saved=load(3);
    expect(next.calls.every(c=>c.phase.startsWith('导演审校-01-'))).toBe(true);
    expect(saved.parts[0].directorReview.beforeText).toBe(p.text);
    expect(saved.parts[0].writing.geminiIds).toEqual(['01']);
    expect(saved.parts[1]).toEqual(doc.parts[1]);
  });

  it('若一个分段的所有回执均无效，保留上版、标注本轮未完成，且不将旧稿送入其他镜的审校',async()=>{
    const old=savedSource(false);
    const {calls,run}=fixture({badPart:1});
    db.enqueueDirector(id,{...defaults,director:{quality:true}},authorize);
    const doc=await run();
    expect(doc.parts[0].text).toBe(old.parts[0].text);
    expect(doc.parts[0].risks.join('。')).toMatch(/导演编排待核|未完成|未写入|未取得|未生成/);
    expect(doc.parts[1].directorReview.beforeText).toBe(doc.parts[1].text);
    expect(calls.filter(c=>c.phase.startsWith('导演审校')).map(c=>c.phase)).toEqual(['导演审校-02-01']);
    expect(calls.filter(c=>c.prompt.includes('不可泄露旧稿')).map(c=>c.phase)).toEqual([]);
  });

  it('首次拉片改编通过相同的统筹、编排和二审流程，只在原片分析阶段传入测试视频',async()=>{
    await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=10:d=2','-c:v','libx264',join(dir,id,'source.mp4')]);
    const {calls,run}=fixture({initial:true});
    db.enqueue(id,'analysis','main',{automatic:true,workflow:'adapt',requestKey:key,analysisModel:model,
      goal:8,limit:8,director:{quality:true,strategy:'compose'}});
    const doc=await run();
    expect(calls.filter(c=>c.video)).toHaveLength(1);
    expect(calls.filter(c=>c.phase.startsWith('导演')||c.phase.startsWith('全片统筹')).map(c=>c.phase))
      .toEqual(['全片统筹-01','导演编排-01-01','导演审校-01-01']);
    expect(doc.parts[0].directorReview.beforeText).toBe(doc.parts[0].text);
    expect(doc.parts[0].text).toContain('50mm');
    expect(doc.parts[0].errors).toEqual([]);
  });
});
