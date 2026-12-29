import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { fitDirectorPart } from '../server/reconstruction-demo/segment-fit.mjs';
import { buildSegmentPlan } from '../server/reconstruction-demo/segment-plan.mjs';
import { prepareMediaSubmission } from '../shared/mediaReferences';

const options=(...values:number[])=>({mode:'options',values,min:values[0],max:values.at(-1)});
const standard={model:'multi-shot',resolution:'720p'};
const longer={...standard,resolution:'1080p'};
function catalogue(maxImages=4, limit=10) {
  const routes=[
    {duration:options(5,limit),resolutions:['720p'],maxImages},
    {duration:options(5,10,20),resolutions:['1080p'],maxImages},
  ];
  return {segments:[
    {id:standard.model,name:'多镜模型',real:true,counts:[1],resolutions:['720p','1080p'],
      segmentLimits:{duration:options(5,10,20),ratios:['9:16'],maxImages,routes}},
    {id:'local-segment-preview',name:'本地预演',real:false,counts:[1],resolutions:['原片']},
  ]};
}

function fixture() {
  const characters=[
    {id:'person',name:'小华',kind:'person',referenceShotId:'01'},
    {id:'street',name:'街道',kind:'scene',referenceShotId:'02'},
    {id:'box',name:'礼盒',kind:'product',referenceShotId:'03'},
    {id:'web',name:'网站1 / 商品页',kind:'prop'},
  ];
  // Source cuts are measured on the original. Both takes of S03 must remain
  // together while the director's beats are retimed to a different clock.
  const pts=[0,5,10,16,22,27];
  const shots=['person','street','box','web','person'].map((role,i)=>({
    id:'0'+(i+1),start:pts[i],end:pts[i+1],characters:[role],scene:i<2?'街道':'书房',
  }));
  const marks=[0,5.5,10,12,15,19.5];
  const timeline=['01','02','03a','03b','04'].map((id,i)=>({
    id,sourceId:id.replace(/[ab]$/,''),start:marks[i],end:marks[i+1],lines:i===2?['u']:[],
  }));
  const lines=[{id:'u',kind:'对白',speaker:'小华',text:'拿稳了吗？',start:10.25,end:11.5,shotIds:['03']}];
  const text=[
    '【画面与参考素材】暮色，镜头始终位于桌子左边。','@图片8 小华。@场景7 街道。@图片P 礼盒。@网站1 商品页。',
    '【连续分镜】','0–5.5｜S01','@图片8 小华从椅子起身。','5.5–10｜S02','@场景7 街道尽头灯光亮起。',
    '10–12｜S03a','10–10.75秒　@图片P 礼盒越过门槛。','10.75–12秒　右手托住底部。','小华 “拿稳了吗？”',
    '12–15｜S03b','手掌松开，镜头沿桌面微进。','15–19.5｜S04','@网站1 商品页出现。','同期声与衔接　纸张轻响。',
    '【声音与防穿帮】纸盒始终保持正面朝上。',
  ].join('\n');
  const first={first:1,last:4,start:0,end:22,target:19.5,title:'交接',text,timeline,locked:true,lines:['u']};
  const second={first:5,last:5,start:22,end:27,target:4.75,title:'离开',locked:true,
    text:'0–4.75｜S05\n沿街道离开。',timeline:[{id:'05',sourceId:'05',start:0,end:4.75,lines:[]}],lines:[]};
  const plan={delivery:true,deliveryVersion:1,assetSchema:1,title:'连贯表演',duration:27,shots,characters};
  const doc={version:1,shots,characters,lines,parts:[first,second]};
  return {plan,doc,first};
}
let root:string, store:ReturnType<typeof createStore>, id:string;
const project=()=>store.project(id);
const master=()=>store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version').all(id);
const fit=(body:object,authorize=vi.fn())=>store.fitSegments(id,body,authorize);
const apply=(body:object,token=fit(body).token)=>fit({...body,apply:true,token});
const request=(p:any,selected=standard)=>({...selected,signature:p.signature,count:1,segment:true,requestKey:randomUUID()});

beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'director-fit-'));
  store=createStore(root);
  store.configureModels(()=>catalogue());
  const {plan,doc}=fixture();
  id=store.create(plan.title);
  writeFileSync(join(root,id,'source.mp4'),'source');
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
  store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
  store.attachReference(id,'web',{taskId:randomUUID(),imageHash:'page',version:store.referenceVersion(project(),'web')});
});
afterEach(()=>{
  store.sql.close();
  rmSync(root,{recursive:true,force:true});
});

describe('导演稿按用户所选模型和清晰度适配',()=>{
  it('prefers the original full draft when a valid duration exists, despite forged client limits',()=>{
    const before=project();
    const authorized=vi.fn();
    const body={...longer,maxSeconds:1,rule:options(1),segmentLimits:{duration:options(1)},allowedSeconds:[1]};
    const preview=fit(body,authorized);
    expect(authorized).toHaveBeenCalledWith(standard.model);
    expect(preview.parts).toMatchObject([
      {parent:0,first:'01',last:'04',seconds:19.5,billed:20,images:4,problem:''},
      {parent:1,first:'05',last:'05',seconds:4.75,billed:5,problem:''},
    ]);
    expect(project().plan).toEqual(before.plan);
    expect(apply(body,preview.token).segments).toEqual(before.segments);
    const p=project().segments[0];
    expect(store.prepare(id,'video',p.id,request(p,longer))).toMatchObject({duration:20,target:19.5,prompt:p.prompt});
    expect(()=>store.prepare(id,'video',p.id,request(p))).toThrow(/最长 10 秒/);
    expect(()=>fit({...standard,resolution:'4K'})).toThrow(/时长/);
    expect(()=>fit({model:'unknown',maxSeconds:600})).toThrow(/请选择/);
    expect(()=>fit(standard,vi.fn(()=>{throw Error('无模型权限');}))).toThrow('无模型权限');
    expect(project().taskCount).toBe(before.taskCount);
  });

  it('previews without writes, retimes cue and beat clocks, localizes reference numbers and restores the master verbatim',()=>{
    const before=project(), saved=master();
    const body={...standard,maxSeconds:600,rule:options(600),segmentLimits:{duration:options(600)}};
    const summary=fit(body);
    expect(summary.original).toBe(2);
    expect(summary.parts).toMatchObject([
      {parent:0,first:'01',last:'02',seconds:10,billed:10,images:2,problem:''},
      {parent:0,first:'03',last:'04',seconds:9.5,billed:10,images:2,problem:''},
      {parent:1,first:'05',last:'05',seconds:4.75,billed:5,images:1,problem:''},
    ]);
    expect(project()).toEqual(before);
    const state=apply(body,summary.token);
    expect(state.plan.segmentFit.rule.values).toEqual([5,10]);
    const [a,b,c]=state.segments;
    expect(a).toMatchObject({index:0,parentIndex:0,piece:1,pieces:2,offset:0,start:0,end:10,target:10,shotIds:['01','02'],cueCount:2});
    expect(b).toMatchObject({index:1,parentIndex:0,piece:2,pieces:2,offset:10,start:10,end:22,target:9.5,shotIds:['03','04'],cueCount:3});
    expect(c).toMatchObject({...before.segments[1],index:2,parentIndex:1});
    expect(a.references.map((r:any)=>[r.id,r.number])).toEqual([['person',1],['street',2]]);
    expect(b.references.map((r:any)=>[r.id,r.number,r.source])).toEqual([['box',1,'original'],['web',2,'asset']]);
    expect(b.references[1].taskId).toBe(before.assets.role.web.id);
    expect(a.prompt).not.toMatch(/越过门槛|拿稳了吗|S03a/);
    expect(b.prompt).not.toMatch(/从椅子起身|尽头灯光亮起|@图片[3-9]/);
    expect(b.prompt).toContain('0.000–2.000｜S03a');
    expect(b.prompt).toContain('0.000–0.750秒　@图片1 礼盒越过门槛。');
    expect(b.prompt).toContain('2.000–5.000｜S03b');
    expect(b.prompt).toContain('5.000–9.500｜S04');
    expect(b.prompt).toContain('@图片2 商品页出现。');
    expect(b.prompt).toContain('同期声与衔接　纸张轻响。');
    expect(b.prompt.match(/小华 “拿稳了吗？”/g)).toHaveLength(1);
    for(const p of [a,b]){
      expect(p.prompt).toContain('镜头始终位于桌子左边');
      expect(p.prompt).toContain('纸盒始终保持正面朝上');
      expect(prepareMediaSubmission(p.prompt,{images:['a','b'],videos:[],audios:[]}).images).toHaveLength(2);
      const quote=store.prepare(id,'video',p.id,request(p));
      expect(quote).toMatchObject({duration:10,prompt:p.prompt,shotIds:p.shotIds,references:p.references});
    }
    expect(()=>store.prepare(id,'video',before.segments[0].id,request(before.segments[0]))).toThrow(/更新/);
    expect(master()).toEqual(saved);
    expect(state.taskCount).toBe(before.taskCount);
    expect(apply({restore:true}).segments).toEqual(before.segments);
    expect(project().plan).toEqual(before.plan);
    expect(master()).toEqual(saved);
  });

  it('rejects stale previews after asset, model, or concurrent plan changes and disallows changes during an active render',()=>{
    const first=fit(standard);
    expect(()=>apply(standard,'unknown')).toThrow(/重新试算/);
    store.configureModels(()=>catalogue(4,5));
    expect(()=>apply(standard,first.token)).toThrow(/重新试算/);
    store.configureModels(()=>catalogue());
    store.attachReference(id,'web',{taskId:randomUUID(),imageHash:'edited',version:store.referenceVersion(project(),'web')});
    expect(()=>apply(standard,first.token)).toThrow(/重新试算/);
    const second=fit(standard);
    apply(longer);
    expect(()=>apply(standard,second.token)).toThrow(/重新试算/);
    const selected=apply(standard).segments[1];
    const restore=fit({restore:true});
    const task=store.enqueue(id,'video',selected.id,request(selected));
    expect(()=>apply({restore:true},restore.token)).toThrow(/任务待处理/);
    expect(project().segments[1]).toEqual(selected);
    store.sql.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(task);
    store.confirm(id,'video',selected.id,task);
    expect(apply({restore:true}).assets.video[selected.id]).toMatchObject({outdated:true,confirmed:false});
    expect(apply(standard).assets.video[selected.id].confirmed).toBe(true);
  });

  it('previews unsupported images and long shots without silently dropping references or activating a partial plan',()=>{
    const before=project();
    store.configureModels(()=>catalogue(1));
    const preview=fit(standard);
    expect(preview.parts[0].problem).toMatch(/2 张参考图.*1 张/);
    expect(()=>apply(standard,preview.token)).toThrow(/无法匹配/);
    const local={model:'local-segment-preview',maxSeconds:5};
    expect(fit(local).parts[0].problem).toContain('S01 单镜 5.5 秒');
    expect(()=>apply(local)).toThrow(/无法匹配/);
    expect(()=>fit({...local,maxSeconds:0})).toThrow(/上限/);
    expect(project()).toEqual(before);
  });

  it('applies only compatible scenes on explicit confirmation and holds the rest for correction',()=>{
    const local={model:'local-segment-preview',maxSeconds:10,resolution:'原片'};
    const {doc}=fixture();
    Object.assign(doc.parts[1],{target:14,text:'0–14｜S05\n沿街道离开。'});
    doc.parts[1].timeline[0].end=14;
    store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=?').run(JSON.stringify(doc),id);
    const masterDraft=master();
    const trial=fit(local);
    expect(trial.parts[2].problem).toMatch(/S05 单镜 14 秒/);
    expect(()=>apply(local,trial.token)).toThrow(/无法匹配/);
    const state=apply({...local,partial:true},trial.token);
    expect(state.segments).toHaveLength(3);
    const [a,b,held]=state.segments;
    expect([a.target,b.target,held.target]).toEqual([10,9.5,14]);
    expect(held.fitIssue).toContain('S05');
    expect(()=>store.prepare(id,'video',held.id,request(held,local))).toThrow(/S05/);
    expect(apply({restore:true}).segments[1].fitIssue).toBeUndefined();
    expect(master()).toEqual(masterDraft);
  });

  it('reports composed, supplemented and incomplete shots independently of the selected model',()=>{
    const {plan,doc,first}=fixture();
    Object.assign(first,{locked:false,writing:{mode:'director',modelId:'other-model',origins:{'01':'compose','02':'supplement'}},
      directorReview:{checkedIds:['01','02']}});
    const [part]=buildSegmentPlan(plan,doc,{});
    expect(part.draftModel).toBe('other-model');
    expect(part.draftLabel).toBe('独立编写 1 镜 · 底稿补写 1 镜 · 待补 3 镜 · 二审 2 镜');
    expect(part.qualityProblem).toMatch(/未完成/);
  });

  it('requires a fresh preview after the saved director text changes and keeps a local trial separate from paid generation',()=>{
    const local={model:'local-segment-preview',maxSeconds:10,resolution:'原片'};
    const authorize=vi.fn();
    const old=fit(local,authorize);
    expect(authorize).not.toHaveBeenCalled();
    expect(old.parts.map((item:any)=>item.billed)).toEqual([10,9.5,4.75]);
    const {doc}=fixture();
    doc.version=2;
    doc.parts[0].text=doc.parts[0].text.replace('灯光亮起','路灯熄灭');
    store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,2,?)').run(id,JSON.stringify(doc));
    expect(()=>apply(local,old.token)).toThrow(/重新试算/);
    const saved=master();
    const next=apply(local);
    expect(next.segments[0].prompt).toContain('路灯熄灭');
    expect(next.segments[0].prompt).not.toContain('灯光亮起');
    expect(next.segments).toHaveLength(3);
    expect(next.taskCount).toBe(1);
    expect(master()).toEqual(saved);
  });

  it('does not cut a source shot with multiple takes, or separate speakers from their continuous line',()=>{
    const {doc,first}=fixture();
    const shots=doc.shots.slice(0,4);
    const revised=structuredClone(first);
    revised.timeline[3].end=16;
    revised.timeline[4].start=16;
    const text=first.text.replace('12–15｜','12–16｜').replace('15–19.5｜','16–19.5｜');
    expect(fitDirectorPart(revised,shots,text,[],options(5.5)).issue).toContain('S03 单镜 6 秒');
    for(const line of [{start:9,end:11},{shotIds:['02','03']}]){
      expect(fitDirectorPart(first,shots,first.text,[line],options(10)).groups).toMatchObject([
        {from:0,to:0},{from:1,to:2,target:9.5},{from:3,to:3},
      ]);
      expect(fitDirectorPart(first,shots,first.text,[line],options(9)).issue).toMatch(/对白/);
    }
    first.timeline[1].lines=['u'];
    expect(fitDirectorPart(first,shots,first.text,[],options(9)).issue).toMatch(/对白/);
    expect(fitDirectorPart(first,shots,first.text.replace('S03b','S03c'),[],options(10)).issue).toMatch(/镜号/);
  });

  it('keeps manual visual changes and locked dialogue in the same piece across a generation-plan switch',()=>{
    const {plan,doc}=fixture();
    Object.assign(doc.shots[2],{manualPrompt:'俯拍纸盒，轻轻转向右侧。'});
    const frozen=structuredClone(doc);
    const out=buildSegmentPlan({...plan,segmentFit:{rule:options(10)}},doc,{});
    expect(out[1].prompt).toContain('俯拍纸盒，轻轻转向右侧。');
    expect(out[1].prompt).not.toContain('越过门槛');
    expect(out[1].prompt.match(/“拿稳了吗？”/g)).toHaveLength(1);
    expect(out[0].prompt).not.toContain('俯拍纸盒');
    expect(doc).toEqual(frozen);
  });
});
