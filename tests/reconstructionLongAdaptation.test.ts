import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { draftPart } from '../server/reconstruction-demo/story.mjs';
import { buildSegmentPlan } from '../server/reconstruction-demo/segment-plan.mjs';
import { adaptationProblem, adaptationRules } from '../server/reconstruction-demo/adaptation.mjs';

const model='offline-long-director';
const changes=[{kind:'product',from:'Garlic',to:'VELRO',tag:'',sourceRoleId:'box'}];
const director={brief:'保留人物和开场钩子，网址只用 velro.example。禁止手捂左胸。',quality:true,
  adaptDialogue:true,replacements:changes};
let dir:string,store:ReturnType<typeof createStore>,id:string;
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'adaptation-tests-'));
  store=createStore(dir);
  store.configureModels(()=>({text:[{id:model,name:'本地测试',real:true}],
    segments:[{id:'mock-production',real:true,resolutions:['720p'],segmentLimits:{duration:{mode:'options',values:[30]},maxImages:4}}]}));
  id=store.create('分段改编');
});
afterEach(()=>{
  store.sql.close();
  rmSync(dir,{recursive:true,force:true});
});

function seed(count=146,perPart=12,approved=false) {
  const settings={limit:600,goal:30,aspectRatio:'9:16',analysisModel:model};
  const box=Math.min(count,90);
  const shots=Array.from({length:count},(_,i)=>{
    const exists=i+1===box;
    return {id:String(i+1).padStart(2,'0'),start:2*i,end:2*i+2,firstFrame:48*i,endFrame:48*i+48,
      title:exists?'商品特写':'对话',scene:'咖啡厅',characters:exists?['box']:['lead'],action:exists?'展示 Garlic 旧包装':'微笑',
      videoPrompt:'不使用旧精修稿',utteranceIds:exists?['U1']:[]};
  });
  const lines=[{id:'U1',kind:'旁白',speaker:'旁白',start:2*(box-1),end:2*(box-1)+1,text:'Shop at garlic.example.',
    shotIds:[shots[box-1].id],approved}];
  const characters=[{id:'lead',name:'Kato',kind:'person',appearance:'戴帽子'}, {id:'box',name:'Garlic',kind:'product',appearance:'旧包装'}];
  const report={shots,lines,issues:[],characters,workflow:'analysis'};
  const parts=[];
  for(let first=1;first<=count;first+=perPart){
    const last=Math.min(count,first+perPart-1);
    parts.push(draftPart(report,{first,last},2*(last-first+1),settings));
  }
  const doc={...report,settings,parts,version:1,mode:'website',audit:{},stages:[]};
  store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...report,delivery:true,deliveryVersion:1,assetSchema:1}),id);
  const request={analysisModel:model,requestKey:'test-new-direction-001',version:1,workflow:'adapt',director};
  const job=store.enqueueDirector(id,request,()=>{});
  return {job,doc,request};
}

function current() {
  return JSON.parse(store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id).body);
}

function offline({interrupt=false,ambiguous=false,badTake=false,persistent=false}={}) {
  const sent:Array<{phase:string,data:any,prompt:string,video?:string}>=[];
  let paused=false;
  const worker=createWorker(store,{requestModel:async(_ctx:any,r:any,mark:()=>void)=>{
    const {phase,prompt}=r;
    const data=JSON.parse(prompt.split('\n输入数据\n').at(-1));
    if(interrupt&&!paused&&phase==='全片统筹-02-01'){
      paused=true;
      throw Object.assign(Error('模拟本地数据库占用，尚未提交'),{code:'SQLITE_BUSY'});
    }
    mark();
    sent.push({phase,data,prompt,video:r.video});
    if(ambiguous&&phase==='全片统筹-02-01')throw new Error('模拟提交后断线');
    if(phase.startsWith('全片统筹'))return JSON.stringify({continuity:'从抬眼过渡到微笑。',scenes:data.outline.map(([n]:[number])=>'场景'+n+'，先接稳再松手。')});
    if(phase.startsWith('改编台词'))return JSON.stringify({lines:[['U1','旁白',
      badTake&&phase.endsWith('-1')?'Shop at garlic.example.':'Visit velro.example.']]});
    if(phase.startsWith('导演审校'))return JSON.stringify({checked:data.ids,issues:[]});
    return JSON.stringify({visual:'侧窗采光。',continuity:'延续视线。',shots:data.batch.map((s:any)=>({
      id:s.id,description:'50mm 平视近景，固定机位。',sound:'保留环境底噪。',beats:[{end:s.end,
        action:persistent&&s.id==='01'?'按住左胸口。':
          s.id==='90' ? (badTake&&phase.startsWith('导演编排')?'手捂左胸。':'展示 VELRO 包装。'):'向右抬眼。'}],
    }))});
  }});
  return {sent,worker};
}

describe('从已有拉片报告开始的新改编',()=>{
  it('146 镜 13 个剧情段按固定窗口统筹，重启复用回执，只补写出错的台词和动作',async()=>{
    const {job,doc}=seed();
    const {sent,worker}=offline({interrupt:true,badTake:true});
    worker.start();
    try{
      await vi.waitFor(()=>expect(store.directorStatus(id,job.id).status).toBe('completed'),{timeout:6000});
    }finally{worker.stop();await worker.idle();}
    const recorded=current(), project=store.project(id);
    const planning=sent.filter(row=>row.phase.startsWith('全片统筹'));
    expect(planning).toHaveLength(4);
    expect(planning.every(row=>row.data.outline.flatMap((x:any)=>x[1]).length<=40)).toBe(true);
    expect(planning.flatMap(row=>row.data.outline.flatMap((x:any)=>x[1].map((s:any)=>s[0])))).toEqual(doc.shots.map(s=>s.id));
    expect(planning[1].data.carry).toBe('从抬眼过渡到微笑。');
    expect(planning[1].data.anchors).toHaveLength(13);
    expect(sent.every(row=>!row.video&&!row.prompt.includes('不使用旧精修稿'))).toBe(true);
    expect(new Set(sent.map(row=>row.phase)).size).toEqual(sent.length);
    expect(sent.find(row=>row.phase==='改编台词-01-2')?.data.repair[0][0]).toBe('U1');
    expect(sent.filter(row=>row.phase.startsWith('导演补写')).map(row=>row.data.batch.map((s:any)=>s.id))).toEqual([['90']]);
    expect(recorded.parts.flatMap((p:any)=>p.directorReview.checkedIds)).toHaveLength(146);
    expect(recorded.directorPlan.scenes).toHaveLength(13);
    expect(recorded.shots).toEqual(doc.shots);
    expect(project.segments).toHaveLength(13);
    expect(project.segments[7].prompt).toContain('Visit velro.example.');
    expect(project.plan.shots[89]).toMatchObject({caption:'Visit velro.example.',speaker:'旁白'});
    expect(project.segments[7].prompt).not.toMatch(/garlic|手捂左胸|旧包装/iu);
    expect(project.segments.every((s:any)=>!s.qualityProblem)).toBe(true);
  });

  it('单段超出一个统筹窗口也不改变剧情结构，已发送但回执未知时不重放',async()=>{
    const {job,request}=seed(49,49);
    const {worker,sent}=offline({ambiguous:true});
    try{await worker.tick();await worker.idle();await worker.tick();}finally{worker.stop();}
    expect(sent.map(s=>s.phase)).toEqual(['全片统筹-01','全片统筹-02-01']);
    expect(store.directorStatus(id,job.id).status).toBe('needs_review');
    expect(store.enqueueDirector(id,request,()=>{}).id).toBe(job.id);
    expect(()=>store.enqueueDirector(id,{...request,requestKey:'different-request-02'},()=>{})).toThrow('原回执');
    expect(current().version).toBe(1);
    expect(current().parts).toHaveLength(1);
  });

  it('原声已确认时不擅改。禁止实际模型发送含旧商品的段，修正后即时解除',async()=>{
    seed(4,2,true);
    const {worker,sent}=offline();
    try{await worker.tick();await worker.idle();}finally{worker.stop();}
    const {plan,segments}=store.project(id);
    const doc=current();
    expect(sent.some(row=>row.phase.startsWith('改编台词'))).toBe(false);
    expect(segments[0].qualityProblem).toBe('');
    expect(segments[1].qualityProblem).toMatch(/改编检查.*原商品/);
    expect(()=>store.prepare(id,'video',segments[1].id,{segment:true,model:'mock-production',resolution:'720p',
      signature:segments[1].signature})).toThrow('改编检查');
    doc.parts[1].text=doc.parts[1].text.replace('garlic.example','velro.example');
    const fixed=buildSegmentPlan(plan,doc,{},{hasSource:false});
    expect(fixed[1].qualityProblem).toBe('');
    expect(fixed[0].signature).toBe(segments[0].signature);
    doc.shots[2].manualPrompt='展示竞品，承诺彻底治好。';
    expect(buildSegmentPlan(plan,doc,{},{hasSource:false})[1].qualityProblem).toContain('疗效承诺');
  });

  it('区分旧域名、目标域名、同名的有效资产、医疗许诺和否定指令',()=>{
    const rules=adaptationRules({shots:[],lines:[],screenText:[{text:'旧入口 HTTPS://www.shop.oldsite.example/pay'}]},
      director,{characters:[{id:'other',kind:'product',name:'Garlic'}]});
    expect(adaptationProblem(rules,'旧网址 HTTPS://shop.oldsite.example/pay')).toContain('原网址');
    expect(adaptationProblem(rules,'浏览器显示拼错的 poccci.example')).toContain('域名');
    expect(adaptationProblem(rules,'屏幕显示 https://www.velro.example/，展示 Garlic。不要手捂左胸，不得承诺治愈。')).toBe('');
    expect(adaptationProblem(rules,'包治百病')).toContain('疗效承诺');
    expect(adaptationProblem(rules,'手捂左胸，神情痛苦。')).toContain('手捂左胸');
    expect(adaptationProblem(rules,'他的右手紧紧按住左胸口。')).toContain('手捂左胸');
    expect(adaptationProblem(rules,'右手按住右胸，治愈系色调。')).toBe('');
    const next=adaptationRules({shots:[],lines:[],adaptation:rules},{brief:'只改主角衣服'},
      {characters:[{id:'item',kind:'product',name:'VELRO',replacement:true,aliases:['Garlic']}]});
    expect(adaptationProblem(next,'屏幕显示 velro.example')).toBe('');
    expect(adaptationProblem(next,'放大 GARLIC 商品包装')).toContain('原商品');
  });

  it('模型反复写入旧动作时限制补写次数，仍可修改草稿，真实生成前保留明确冲突说明',async()=>{
    seed(2,2);
    const {worker,sent}=offline({persistent:true});
    try{await worker.tick();await worker.idle();}finally{worker.stop();}
    const loaded=current();
    expect(loaded.parts[0].text).toContain('按住左胸口');
    expect(loaded.parts[0].directorReview.flags).toContainEqual(expect.objectContaining({category:'改编',id:'01'}));
    expect(sent.filter(r=>r.phase.startsWith('导演补写')).map(r=>r.data.batch.map((s:any)=>s.id))).toEqual([['01'],['01']]);
    expect(store.project(id).segments[0].qualityProblem).toContain('手捂左胸');
  });
});
