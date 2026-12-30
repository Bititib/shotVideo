import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { saveDirection } from '../server/reconstruction-demo/story-direction.mjs';
import { segmentReferenceFiles, storyCaptions } from '../server/reconstruction-demo/segment-media.mjs';
import { buildSegmentVideoPayload, segmentProblem } from '../shared/segmentGeneration.mjs';

const base = {id:'local-segment-preview', name:'本机预演', real:false, counts:[1]};
const multi = {id:'multi',name:'多参考图',real:true,counts:[1],resolutions:['720p'],
  segmentLimits:{maxImages:5,ratios:['9:16'],duration:{mode:'options',values:[5,10]}}};
let root:string, store:ReturnType<typeof createStore>, id:string;
const state = () => store.project(id);
const savedSource = () => store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version').all(id);
const compose = (index?:number) => saveDirection(store,id,{ version:state().plan.screenplay.version, action:'compose', index });
const edit = (part:any,text:string) => saveDirection(store,id,{ version:state().plan.screenplay.version, action:'edit',
  index:part.parentIndex, signature:part.signature, text });
const reset = (part:any) => saveDirection(store,id,{ version:state().plan.screenplay.version, action:'reset',
  index:part.parentIndex, signature:part.signature });
const persist = (plan:any) => store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), id);
const request = (part:any, model=multi.id) => ({model, segment:true, count:1, signature:part.signature,
  resolution:model===multi.id?'720p':undefined,requestKey:randomUUID()});
function lock(roleId:string) {
  const taskId=randomUUID();
  store.attachReference(id,roleId,{taskId,imageHash:taskId,version:store.referenceVersion(state(),roleId)});
  writeFileSync(join(root,id,taskId+'.png'),'fixture');
  return taskId;
}

beforeEach(() => {
  root=mkdtempSync(join(tmpdir(),'direction-stage-'));
  store=createStore(root);
  store.configureModels(()=>({segments:[base,multi]}));
  id=store.create('分段导演稿');
  writeFileSync(join(root,id,'source.mp4'),'fixture');
  const characters = [
    {id:'kato',name:'Kato（前期）',kind:'person',appearance:'戴深色帽'},
    {id:'diner',name:'餐馆',kind:'scene',appearance:'红色卡座'},
    {id:'velro',name:'VELRO',kind:'product',appearance:'绿白盒'},
    {id:'suv',name:'黑色SUV',kind:'prop',assetType:'vehicle',appearance:'黑色车身',textOnly:true},
  ];
  const shots = [['kato','diner'],['velro','diner'],['suv']].map((actors,i)=>({
    start:i*5,end:i*5+5,id:'0'+(i+1),characters:actors,title:'原片蒜片',action:'原片动作',manualPrompt:'绝不复用',
    camera:i===0?'固定微推':i===1?'镜头微进一两厘米对准蒜片':'跟拍雪茄',
    ...(i===0?{angle:'平视血压计',cameraHeight:'1.4m'}:i===1?
      {shotSize:'蒜片大特写',angle:'低机位，距地约 0.7m，略俯拍雪茄'}:{}),
  }));
  const source = {version:1,shots,characters,parts:[
    {first:1,last:2,title:'原片标题',start:0,end:10,text:'旧稿微进一两厘米'},
    {first:3,last:3,title:'旧末段',start:10,end:15,text:'旧稿'},
  ]};
  const screenplay = {version:3,confirmed:true,settings:{language:'en',banned:'蒜片、血压、雪茄'},
    shots:shots.map(s=>({id:s.id,start:s.start,end:s.end,title:'新剧情',scene:s.id==='03'?'街道':'餐馆',
      action:s.id==='01'?'Kato放下纸巾':s.id==='02'?'展示绿白盒':'车辆离开'})),
    lines:[{id:'u1',start:5.5,end:6.5,shotIds:['02'],speaker:'Kato',zh:'请看。',en:'Here it is.'},
      {id:'u2',start:9,end:11,shotIds:['02','03'],speaker:'旁白',zh:'一二三四',en:'One two three four.'}]};
  persist({delivery:true,deliveryVersion:2,assetSchema:1,title:'导演稿',duration:15,shots,characters,screenplay});
  const add=store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)');
  add.run(id,1,JSON.stringify(source));
  add.run(id,2,JSON.stringify({...source,version:2,shots:shots.map(s=>({...s,camera:'绕拍',cameraHeight:'9m'})),
    parts:[{first:1,last:3,title:'旧精修',text:'旧精修'}]}));
});
afterEach(()=>{
  store.sql.close();
  rmSync(root,{recursive:true,force:true});
});

describe('分段导演稿预览、自由编辑与局部返工',()=>{
  it('gates both local and real renders, ignoring original media and prior prompts',()=>{
    const first=state().segments[0];
    expect(first).toMatchObject({directionReady:false,prompt:'',missingAssets:['Kato（前期）','餐馆','VELRO']});
    expect(first.directionText).toContain('Kato放下纸巾');
    expect(first.references.every((r:any)=>r.source==='text')).toBe(true);
    expect(()=>compose()).toThrow(/锁定/);
    expect(segmentProblem(first,base)).toContain('锁定');
    for(const model of [base,multi])expect(()=>store.prepare(id,'video',first.id,request(first,model.id))).toThrow(/锁定/);
    const next=compose(1);
    expect(next.segments.map((s:any)=>s.directionReady)).toEqual([false,true]);
    const plan=next.plan;
    plan.screenplay.confirmed=false;
    persist(plan);
    expect(state().segments[1].qualityProblem).toContain('定稿');
    expect(()=>compose()).toThrow(/定稿/);
  });

  it('projects V1 facts, approved actions, spoken language and locked files into the actual video request',async()=>{
    const master=savedSource();
    const tasks=['kato','diner','velro'].map(lock);
    const project=compose();
    expect(savedSource()).toEqual(master);
    expect(project.segments).toHaveLength(2);
    const [first,last]=project.segments;
    expect(first.directionText).toContain('0–5秒｜S01');
    expect(first.directionText).toContain('平视 · 机位高度 1.4m · 固定机位');
    expect(first.directionText).toContain('大特写 · 低机位、略俯拍 · 机位高度 0.7m');
    expect(first.directionText + last.directionText).not.toMatch(/血压|雪茄|蒜片|微推|微进|厘米/);
    expect(first.directionText).toContain('@场景2 餐馆');
    expect(last.prompt).toContain('跟拍');
    expect(last.prompt).toContain('载具 · 黑色SUV');
    expect(last.prompt).not.toMatch(/@图片|机位高度/);
    expect(first.prompt).toContain('One two');
    expect(last.prompt).toContain('three four.');
    expect(first.prompt).not.toMatch(/three|微进|微推|蒜片|绝不复用|原片动作|旧稿|旧精修|9m|绕拍|请看/);
    expect(first.prompt).toContain('Kato放下纸巾');
    expect(first.prompt).toContain('Here it is.');
    expect(first.prompt).toContain('@图片2 · 场景 · 餐馆');
    const input=store.prepare(id,'video',first.id,{...request(first),prompt:'forged',references:[]});
    const files=await segmentReferenceFiles(store,{project:id},input);
    expect(files).toEqual(tasks.map(task=>join(root,id,task+'.png')));
    expect(buildSegmentVideoPayload(input,files)).toMatchObject({model:'multi',prompt:first.prompt,video_length:10,reference_images:files});
    await expect(segmentReferenceFiles(store,{project:id},{...input,references:[]})).rejects.toThrow(/已更新/);
  });

  it('uses the Indonesian dialogue, never the cue ID or Chinese notes, in directions and captions',()=>{
    ['kato','diner','velro'].forEach(lock);
    const plan=state().plan;
    plan.screenplay.settings.language='id';
    plan.screenplay.lines[0].translations={id:'Ini dia.'};
    plan.screenplay.lines[1].translations={id:'Satu dua tiga empat.'};
    persist(plan);
    const [first]=compose().segments;
    expect(first.prompt).toContain('Ini dia.');
    expect(first.prompt).not.toMatch(/Here it is|请看|u1/);
    const timeline=[{start:0,end:15,target:15}];
    expect(storyCaptions(plan.screenplay,timeline)[0].caption).toBe('Ini dia.');
    const composed=state().plan;
    composed.screenplay.lines[0].zh='新审稿备注';
    persist(composed);
    expect(state().segments[0].signature).toBe(first.signature);
  });

  it('previews an asset rename in the affected direction, keeping screenplay, manual notes and other segments',()=>{
    ['kato','diner','velro'].forEach(lock);
    const [first,last]=compose().segments;
    edit(first,first.directionText+'\n衣摆随风轻动。');
    const script=state().plan.screenplay;
    store.updateCharacter(id,'kato',{name:'Lina（前期）',kind:'person',appearance:'蓝外套',shotIds:['01']});
    const next=state();
    expect(next.plan.screenplay).toEqual(script);
    expect(next.segments[0]).toMatchObject({outdated:true,directionReady:false,directionPreview:true,prompt:''});
    expect(next.segments[0].directionText).toContain('Lina放下纸巾');
    expect(next.segments[0].directionText).toContain('@图片1 Lina（前期）');
    expect(next.segments[0].directionText).toContain('衣摆随风轻动。');
    expect(next.segments[1].signature).toBe(last.signature);
    const approved=compose(0).segments[0];
    expect(approved.prompt).toContain('蓝外套');
    expect(approved.prompt).toContain('衣摆随风轻动。');
  });

  it('rebases visual rows of legacy VELRO-style edits without discarding notes or changing other segments',()=>{
    ['kato','diner','velro'].forEach(lock);
    const initial=compose();
    const [first,last]=initial.segments;
    const plan=initial.plan;
    const oldText=first.directionText+'\n收尾时停顿半拍。';
    plan.directions[0]={basis:plan.directions[0].basis,text:oldText,edited:true};
    persist(plan);
    expect(state().segments[0].directionText).toBe(oldText);
    for(const name of ['蓝盒','红盒']) {
      store.updateCharacter(id,'velro',{name,kind:'product',appearance:'纸盒',shotIds:['02']});
      const preview=state().segments[0];
      expect(preview.directionText).toContain('@图片3 '+name);
      expect(preview.directionText).toContain('收尾时停顿半拍。');
      const after=compose(0);
      expect(after.segments[0].directionText).toBe(preview.directionText);
      expect(after.plan.directions[0].text).toBe(oldText);
      expect(after.segments[1].signature).toBe(last.signature);
    }
  });

  it('updates a written product reference before its pack shot, without rewriting dialogue or other segments',()=>{
    ['kato','diner','velro'].forEach(lock);
    const plan=state().plan;
    plan.screenplay.shots[0].action='写下VELRO，屏幕显示VELRO2026';
    plan.screenplay.shots[2].action='远处有VELRO字样';
    plan.screenplay.lines[0].en='Try VELRO.';
    persist(plan);
    const [first,last]=compose().segments;
    expect(first.directionReady).toBe(true);
    store.updateCharacter(id,'velro',{name:'新商品',kind:'product',appearance:'蓝色纸盒',shotIds:['02']});
    const [updated,other]=state().segments;
    expect(updated.directionText).toContain('写下新商品，屏幕显示VELRO2026');
    expect(updated.directionText).toContain('Try VELRO.');
    expect(other.signature).toBe(last.signature);
    expect(other.directionText).toContain('远处有VELRO字样');
  });

  it('permits arbitrary dialogue, action and camera edits and only invalidates the affected video',async()=>{
    ['kato','diner','velro'].forEach(lock);
    const [first,last]=compose().segments;
    const input=store.prepare(id,'video',first.id,request(first));
    for (const bad of ['@图片9','@场景0','@图片 4','@image４','临时加一个 cigar','继续测血压']) {
      expect(()=>edit(first,first.directionText+'\n'+bad)).toThrow();
    }
    expect(()=>edit(first,' \n ')).toThrow(/24000/);
    expect(()=>edit(first,'a'.repeat(24001))).toThrow(/24000/);
    for (const part of [first,last]) {
      const task=randomUUID();
      store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,'video',?,'completed',?,?,1)")
        .run(task,id,part.id,task,JSON.stringify({...part,segment:true}));
    }
    const text=first.directionText.replace('Here it is.','Other line').replace('固定机位','跟拍')
      .replace('Kato放下纸巾','Kato放下餐具').replace('0–5秒','1–5秒')+'\n收尾时停顿半拍。';
    const revised=edit(first,text);
    expect(revised.segments[0]).toMatchObject({directionReady:true,edited:true,directionText:text});
    expect(revised.segments[0].directionCaptions).toEqual([
      {start:5.5,end:6.5,caption:'Other line'},{start:9,end:10,caption:'One two'}]);
    expect(revised.assets.video[first.id].outdated).toBe(true);
    expect(revised.assets.video[last.id].confirmed).toBe(true);
    expect(revised.assets.video[last.id].outdated).toBeFalsy();
    const actual=store.prepare(id,'video',first.id,request(revised.segments[0]));
    expect(actual.prompt).toContain('Kato放下餐具');
    expect(actual.prompt).toContain('Other line');
    expect(actual.prompt).not.toContain('Here it is.');
    expect(revised.segments[0].prompt).toContain('收尾时停顿半拍。');
    expect(revised.segments[1].signature).toBe(last.signature);
    expect(()=>edit(first,first.directionText)).toThrow(/刷新/);
    await expect(segmentReferenceFiles(store,{project:id},input)).rejects.toThrow(/已更新/);
    const plan=revised.plan;
    plan.screenplay.version++;
    plan.screenplay.shots[2].action='车停在路边';
    persist(plan);
    expect(state().segments[1]).toMatchObject({directionReady:false,prompt:''});
    expect(()=>saveDirection(store,id,{version:3,action:'compose'})).toThrow(/最新/);
    const updated=compose().segments;
    expect(updated[0].signature).toBe(revised.segments[0].signature);
    expect(updated[1].prompt).toContain('车停在路边');
    lock('kato');
    expect(state().segments[0].qualityProblem).toContain('已更新');
    expect(state().segments[1].signature).toBe(updated[1].signature);
  });

  it('initializes source-default directions without a manual confirmation, hides placeholders and allows edits before locking',()=>{
    const plan=state().plan;
    Object.assign(plan.screenplay,{sourceDefault:true,version:0,lines:[]});
    plan.screenplay.settings.language='original';
    plan.screenplay.shots[0].action='按原片 0–3 秒的构图与动作复现，具体动作待核。';
    plan.screenplay.shots[1].action='每镜切入时摄影机已在极慢向前移动，短特写微进一两厘米。放下纸巾。';
    persist(plan);
    const [first,last]=state().segments;
    expect(first.directionText).not.toMatch(/待核|构图与动作复现|摄影机已|一两厘米/);
    expect(first.directionText).toContain('放下纸巾');
    expect(last.directionReady).toBe(true);
    const amended=edit(first,'女孩抬头，轻声说“是我”。');
    expect(amended.segments[0]).toMatchObject({directionReady:false,edited:true,directionText:'女孩抬头，轻声说“是我”。'});
    expect(amended.segments[0].qualityProblem).toContain('锁定');
    expect(()=>edit(first,'并发修改')).toThrow(/刷新/);
    ['kato','diner','velro'].forEach(lock);
    const prepared=compose(0);
    expect(prepared.segments[0].prompt).toContain('女孩抬头，轻声说“是我”。');
    expect(prepared.segments[1].signature).toBe(last.signature);
  });

  it('only an explicit reset may overwrite an edited segment, including when re-confirming an upstream script',()=>{
    const v1=savedSource();
    ['kato','diner','velro'].forEach(lock);
    const [first,last]=compose().segments;
    const custom='@图片1 靠窗等待，@场景2 的灯光从左前方打来。\n自定义画面提示，角色没有对白。';
    const revised=edit(first,custom);
    expect(revised.segments[0].directionCaptions).toEqual([]);
    expect(revised.plan.directions[0]).toMatchObject({edited:true,text:custom});
    const plan=revised.plan;
    plan.screenplay.shots[0].action='在书店里收起纸巾';
    plan.screenplay.version++;
    persist(plan);
    expect(state().segments[0]).toMatchObject({edited:true,outdated:true,directionText:custom});
    const acknowledged=compose();
    expect(acknowledged.segments[0].prompt).toContain(custom.replace('@场景2','@图片2'));
    expect(acknowledged.plan.directions[0].text).toBe(custom);
    expect(compose(0).segments[0].directionText).toBe(custom);
    expect(()=>reset(first)).toThrow(/刷新/);
    const fresh=reset(acknowledged.segments[0]);
    expect(fresh.segments[0]).toMatchObject({edited:false,directionReady:true});
    expect(fresh.segments[0].prompt).toContain('在书店里收起纸巾');
    expect(fresh.segments[0].prompt).not.toContain('自定义画面提示');
    expect(fresh.segments[1].signature).toBe(last.signature);
    expect(savedSource()).toEqual(v1);
    expect(()=>saveDirection(store,id,{version:plan.screenplay.version,action:'reset'})).toThrow(/剧情段/);
  });

  it('renumbers hand-written tags by stable asset id and blocks a detached reference from silently pointing elsewhere',()=>{
    ['kato','diner','velro'].forEach(lock);
    const first=compose().segments[0];
    const custom='展示 @图片3，背景 @场景2。';
    edit(first,custom);
    store.updateCharacter(id,'kato',{name:'Kato（前期）',kind:'person',appearance:'戴深色帽',shotIds:[]});
    expect(state().segments[0].directionText).toBe('展示 @图片2，背景 @场景1。');
    const confirmed=compose(0);
    expect(confirmed.plan.directions[0].text).toBe(custom);
    expect(confirmed.segments[0].prompt).toContain('展示 @图片2，背景 @图片1。');
    store.updateCharacter(id,'diner',{name:'餐馆',kind:'scene',appearance:'红色卡座',shotIds:[]});
    expect(state().segments[0].qualityProblem).toMatch(/取消关联/);
    expect(()=>compose(0)).toThrow(/取消关联/);
    const fixed=edit(state().segments[0],'展示 @图片1。');
    expect(fixed.segments[0].prompt).toContain('展示 @图片1。');
  });

  it('ignores a language switch for scenes without dialogue and does not treat a note as a subtitle edit',()=>{
    ['kato','diner','velro'].forEach(lock);
    const plan=state().plan;
    plan.screenplay.lines.pop();
    persist(plan);
    const [first,last]=compose().segments;
    const edited=edit(first,first.directionText+'\n灯光保持柔和。');
    expect(edited.segments[0].directionCaptions).toBeUndefined();
    edited.plan.screenplay.settings.language='zh';
    persist(edited.plan);
    expect(state().segments[1].signature).toBe(last.signature);
    expect(state().segments[0].outdated).toBe(true);
  });

  it('keeps an auto-projected segment when original and target-language dialogue are identical',()=>{
    ['kato','diner','velro'].forEach(lock);
    const plan=state().plan;
    plan.screenplay.sourceDefault=true;
    plan.screenplay.settings.language='original';
    for(const line of plan.screenplay.lines) line.original=line.en;
    persist(plan);
    const before=state().segments.map((p:any)=>p.signature);
    delete plan.screenplay.sourceDefault;
    plan.screenplay.version++;
    plan.screenplay.settings.language='en';
    persist(plan);
    expect(state().segments.map((p:any)=>p.signature)).toEqual(before);
    const current=compose();
    expect(current.segments.map((p:any)=>p.signature)).toEqual(before);
    const legacy=current.plan;
    const existing=legacy.directions[0];
    existing.edited=true;
    existing.notes=[{after:1,line:'保留空行'}];
    existing.text=existing.text.replace('秒｜S01','秒｜S01\n\n保留空行');
    delete existing.salt;
    persist(legacy);
    expect(state().segments[0].directionText).toBe(existing.text);
  });

  it('maps edited dialogue to the parent clock and preserves a custom free-form prompt when fitting cannot split it',()=>{
    ['kato','diner','velro'].forEach(lock);
    const [first,last]=compose().segments;
    const next=edit(last,last.directionText.replace('three four.','Wait!'));
    expect(next.segments[1].directionCaptions).toEqual([{start:10,end:11,caption:'Wait!'}]);
    expect(next.segments[0].signature).toBe(first.signature);
    const body={model:base.id,maxSeconds:5};
    const {token}=store.fitSegments(id,body);
    const split=store.fitSegments(id,{...body,token,apply:true}).segments;
    const manual='一个长镜头交代两个场景，人物安静地等待。';
    const result=edit(split[0],manual);
    expect(result.segments[0]).toMatchObject({directionReady:true,directionText:manual,edited:true});
    expect(result.segments[0].fitIssue).toContain('时间码');
    expect(result.segments[0].prompt).toContain(manual);
    expect(result.segments[1].signature).toBe(next.segments[1].signature);
  });

  it('remaps scene/image labels, spoken timing and file order after model-duration splitting',()=>{
    ['kato','diner','velro'].forEach(lock);
    const full=compose().segments[0];
    const body={model:base.id,maxSeconds:5};
    const {token}=store.fitSegments(id,body);
    const [a,b,c]=store.fitSegments(id,{...body,token,apply:true}).segments;
    expect(a.directionText).toBe(full.directionText);
    expect(b.directionText).toBe(full.directionText);
    expect(b.prompt).toContain('0.000–5.000秒｜S02');
    expect(b.prompt).toContain('0.500–1.500秒');
    expect(b.references.map((ref:any)=>[ref.name,ref.number])).toEqual([['餐馆',1],['VELRO',2]]);
    expect(b.prompt).toContain('@图片1 餐馆');
    expect(b.prompt).toContain('@图片2 VELRO');
    expect(b.prompt).not.toMatch(/@图片3|Kato放下纸巾/);
    expect(c.parentIndex).toBe(1);
    expect(b.directionReferences.map((r:any)=>r.number)).toEqual([1,2,3]);
    const changed=edit(b,b.directionText+'\n停顿一拍再切换。参考 @图片1。');
    expect(changed.segments[1].prompt).toContain('停顿一拍再切换。');
    expect(changed.segments[1].references.map((r:any)=>r.id)).toEqual(['kato','diner','velro']);
    expect(changed.segments[1].prompt).toContain('参考 @图片1。');
    expect(changed.segments[2].signature).toBe(c.signature);
  });

  it('ignores a text-only asset even if an old file is selected, and rejects unbound tags from upstream',()=>{
    ['kato','diner','velro'].forEach(lock);
    const plan=state().plan;
    plan.characters[0].textOnly=true;
    plan.screenplay.settings.language='zh';
    plan.screenplay.shots[0].action='Kato把纸巾往前移两厘米';
    persist(plan);
    const first=compose().segments[0];
    expect(first.directionText).toContain('请看。');
    expect(first.directionText).toContain('纸巾往前移两厘米');
    expect(first.references[0]).toMatchObject({name:'Kato（前期）',source:'text'});
    expect(first.references[0].taskId).toBeUndefined();
    expect(first.references[1].number).toBe(1);
    const changed=state().plan;
    changed.characters[2].appearance='请看 @图片9';
    persist(changed);
    expect(state().segments[0].directionReady).toBe(false);
    expect(()=>compose(0)).toThrow(/图片编号/);
    expect(state().segments[1].directionReady).toBe(true);
  });
});
