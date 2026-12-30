import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { formatPlainScript } from '../shared/screenplay.mjs';
import { draftPart } from '../server/reconstruction-demo/story.mjs';
import { prepareProductionPlan } from '../server/reconstruction-demo/production.mjs';
import { buildScriptRewritePrompt, mergeRewrittenPlan } from '../server/services/reconstructionTextAnalysisService';

let dir:string, id:string, store:ReturnType<typeof createStore>;
const load=()=>store.project(id);
const delivery=(version:number)=>JSON.parse(store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=?').get(id,version).body);
const write=(doc:any)=>store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)').run(id,doc.version,JSON.stringify(doc));
const video={id:'preview',name:'分段预演',real:true,omniReference:true,counts:[1],resolutions:['720p'],
  segmentLimits:{duration:{mode:'options',values:[5,10,15],max:15,min:5},ratios:['9:16'],resolutions:['720p'],
    maxImages:4,minImages:0,maxReferences:3,promptMax:32000}};

function seed(count=3) {
  const shots=Array.from({length:count},(_,i)=>({
    id:String(i+1).padStart(2,'0'),characters:[],title:'动作'+(i+1),start:5*i,end:5*i+5,scene:'餐厅',
    action:i===0?'手写旧网址':'没有改动的镜头 '+i+'。'+'逆光，特写。'.repeat(20),speaker:i===0?'小林':'',caption:i===0?'这是旧网址':'',
    utteranceIds:i===0?['U01']:[],audio:'风声',firstFrame:120*i,endFrame:120*(i+1)
  }));
  const lines=[{id:'U01',speaker:'小林',text:'这是旧网址',original:'这是旧网址',kind:'对白',start:1,end:4,shotIds:['01']}];
  const settings={aspectRatio:'9:16',limit:600};
  const doc:any={shots,characters:[],lines,settings,issues:[],version:1,mode:'website',workflow:'adapt'};
  const group=(first:number,last:number)=>draftPart(doc,{first,last,title:'段落',bindings:'参考图按场景匹配'},
    (last-first+1)*5,settings,{mode:'director',geminiIds:shots.slice(first-1,last).map(s=>s.id)});
  doc.parts=[group(1,2)];
  for (let j=3;j<=count;j++) doc.parts.push(group(j,j));
  write(doc);
  const plan=prepareProductionPlan({title:'原始剧本',delivery:true,characters:[],shots,duration:5*count},doc);
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
}

beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'reconstruction-script-sync-'));
  store=createStore(dir);
  store.configureModels(()=>({segments:[video]}));
  id=store.create('剧本同步');
});
afterEach(()=>{store.sql.close();rmSync(dir,{recursive:true,force:true});});

describe('剧本编辑与实际生成输入',()=>{
  it('saves plain text, updates only the owned cue, keeps source evidence and submits the new draft',()=>{
    seed();
    const initial=load();
    const scriptText=formatPlainScript(initial.plan).replace('手写旧网址','改写目标网址').replace('小林：“这是旧网址”','店主：“这是新地址”');
    const changed=store.updateScript(id,{scriptText,version:1});
    expect(changed.plan.deliveryVersion).toBe(2);
    expect(changed.plan.shots[0]).toMatchObject({action:'改写目标网址',caption:'这是新地址',speaker:'店主'});
    expect(changed.plan.shots[0].framePrompt).toContain('改写目标网址');
    expect(changed.plan.shots[0].videoPrompt).toContain('这是新地址');
    expect(delivery(2).lines[0]).toMatchObject({original:'这是旧网址',text:'这是新地址',speaker:'店主',approved:true,start:1,end:4});
    expect(delivery(2).sourceEvidence.shots[0].action).toBe('手写旧网址');
    expect(delivery(2).parts[1]).toEqual(delivery(1).parts[1]);
    expect(delivery(2).parts[0].text).toContain('没有改动的镜头 1。');
    expect(changed.segments[1]).toEqual(initial.segments[1]);
    const part=changed.segments[0];
    expect(part.signature).not.toBe(initial.segments[0].signature);
    expect(part.qualityProblem).toBe('');
    const args={segment:true,model:video.id,count:1,signature:part.signature,requestKey:randomUUID()};
    const request=store.prepare(id,'video',part.id,args);
    expect(request.prompt).toContain('改写目标网址');
    expect(request.prompt.match(/这是新地址/g)).toHaveLength(1);
    expect(request.prompt).not.toContain('旧网址');
    expect(()=>store.prepare(id,'video',part.id,{...args,signature:initial.segments[0].signature})).toThrow();
    expect(load().taskCount).toBe(0);
  });

  it('keeps the whole script including a tail edit well beyond 20,000 characters',()=>{
    seed(146);
    const prior=load();
    const scriptText=formatPlainScript(prior.plan);
    expect(scriptText.indexOf('没有改动的镜头 145')).toBeGreaterThan(20000);
    const result=store.updateScript(id,{scriptText:scriptText.replace('没有改动的镜头 145','结尾依次展示新包装')});
    expect(result.plan.shots[145].action).toContain('结尾依次展示新包装');
    expect(result.segments.at(-1).prompt).toContain('结尾依次展示新包装');
    expect(result.segments.slice(0,-1)).toEqual(prior.segments.slice(0,-1));
    expect(store.updateScript(id,{scriptText:formatPlainScript(result.plan)}).plan.deliveryVersion).toBe(2);
  });

  it('updates table audio and dialogue without regenerating unrelated camera language, and restores a prior version',()=>{
    seed();
    const before=load();
    const changed=store.updateScript(id,{version:1,shots:[{id:'01',caption:'新台词',audio:'敲击声'}]});
    expect(changed.plan.shots[0].framePrompt).toBe(before.plan.shots[0].framePrompt);
    expect(changed.segments[0].prompt).toContain('手写旧网址');
    expect(changed.segments[0].prompt).toContain('敲击声');
    expect(changed.segments[0].prompt).toContain('新台词');
    expect(changed.segments[0].prompt).not.toContain('这是旧网址');
    write({...delivery(1),version:3});
    expect(load().segments[0].signature).toBe(before.segments[0].signature);
    expect(load().plan.shots[0].caption).toBe('这是旧网址');
    expect(load().plan.shots[0].audio).toBe('风声');
  });

  it('refuses ambiguous mapping, conflicts, stale writes and locked cues atomically',()=>{
    seed();
    const source=formatPlainScript(load().plan);
    expect(()=>store.updateScript(id,{scriptText:source.replace('第 2 场','第 1 场')})).toThrow(/时码/);
    expect(()=>store.updateScript(id,{scriptText:source.replace('手写旧网址','跟拍'),shots:[{id:'01',action:'固定机位'}]})).toThrow(/不一致/);
    expect(()=>store.updateScript(id,{shots:[{id:'01',action:'左'},{id:'01',action:'右'}]})).toThrow(/编号/);
    expect(()=>store.updateScript(id,{version:0,shots:[{id:'01',action:'左'}]})).toThrow(/版本/);
    expect(load().plan.deliveryVersion).toBe(1);
    const doc=delivery(1);
    doc.parts[0].locked=true;
    doc.shots[2].manualPrompt='人工修改的特写';
    write({...doc,version:2});
    expect(()=>store.updateScript(id,{shots:[{id:'01',action:'拿手机'}]})).toThrow(/手动锁定/);
    expect(()=>store.updateScript(id,{shots:[{id:'03',action:'镜头拉远'}]})).toThrow(/手动提示词/);
    expect(load().plan.deliveryVersion).toBe(2);
    expect(load().segments[1].prompt).toContain('人工修改的特写');
  });

  it('commits validated model output without dropping workflow, asset or shot metadata; rejects late callbacks',()=>{
    seed();
    const {plan}=load();
    const output={title:'新版',characters:[],shots:plan.shots.map((s:any,i:number)=>i?s:{
      id:'01',start:0,end:5,title:'纸面近景',action:'镜头移向纸面',scene:'店内',speaker:'店主',caption:'新的文案',
      framePrompt:'纸面近景',videoPrompt:'保持俯拍，手写地址',audio:'笔尖的摩擦声',characters:[]
    })};
    const current=store.commitRewrite(id,plan,output);
    expect(current.plan).toMatchObject({assetSchema:1,deliveryVersion:2,delivery:true,title:'新版'});
    expect(current.plan.shots[0].firstFrame).toBe(0);
    expect(current.segments[0].prompt).toContain('保持俯拍，手写地址');
    expect(current.segments[0].prompt).toContain('新的文案');
    expect(()=>store.commitRewrite(id,plan,output)).toThrow(/版本/);
    const restored=store.commitRewrite(id,current.plan,current.plan.originalPlan,'restore');
    expect(restored.plan.title).toBe('原始剧本');
    expect(restored.segments[0].prompt).toContain('手写旧网址');
    expect(()=>store.rewriteScript(id,{theme:'咖啡'})).toThrow(/本地模拟/);
  });
});

describe('定向改写的模型响应边界',()=>{
  const actors=['person','scene','product','prop'].map((kind,i)=>({id:'a'+i,kind,name:'资产'+i,appearance:'画面设定'+i,
    assetRevision:7,secret:'不可进入模型'}));
  const plan={delivery:true,deliveryVersion:4,title:'分批次',duration:404,characters:actors,
    rewriteContext:'本批前一镜为街角递纸，后一镜为输入网址。',shots:['89','90'].map((id,i)=>({
      id,start:240+i*4,end:244+i*4,title:'镜头'+id,characters:actors.map(a=>a.id),firstFrame:5760+i*96,
      framePrompt:'手部近景',videoPrompt:'手部动作',camera:'static',action:'递纸',speaker:'',caption:'',
    }))};
  const patch={id:'90',action:'手写目标网址',framePrompt:'俯拍餐巾纸',videoPrompt:'纸面写下目标网址',
    caption:'看这里',speaker:'店主',firstFrame:0,productionSourceIds:['99'],crop:'ignore'};
  const same={id:'89',unchanged:true};
  it('preserves all four asset kinds, absolute time, frame indexes and unchanged shots even for reordered output',()=>{
    const prompt=buildScriptRewritePrompt(plan,'将网址更换为已确认的商品网址');
    expect(prompt).toContain(plan.rewriteContext);
    expect(prompt).toContain('定向改编');
    expect(prompt).not.toContain('不可进入模型');
    const merged=mergeRewrittenPlan(plan,{shots:[patch,same]},'换网址');
    expect(merged).toMatchObject({characters:actors,deliveryVersion:4,delivery:true});
    expect(merged).not.toHaveProperty('rewriteContext');
    expect(merged.shots[0]).toEqual(plan.shots[0]);
    expect(merged.shots[1]).toMatchObject({id:'90',firstFrame:5856,start:244,end:248,action:'手写目标网址'});
    expect(merged.shots[1]).not.toHaveProperty('productionSourceIds');
    expect(merged.shots[1]).not.toHaveProperty('crop');
    expect(merged.shots[1].videoPrompt).toContain('看这里');
  });
  it('rejects empty, duplicated, foreign and mistimed rows rather than matching by position',()=>{
    for (const shots of [[same],[same,same],[same,{...patch,id:'91'}],[same,{...patch,end:249}],[same,{id:'90'}]]) {
      expect(()=>mergeRewrittenPlan(plan,{shots},'改写')).toThrow();
    }
  });
  it('validates each requested asset ID without dropping or truncating long lists',()=>{
    const characters=Array.from({length:36},(_,i)=>({...actors[i%4],id:'a'+i}));
    const shots=[{...same,characters:['a0']},{...patch,characters:['a1','a35']}];
    const raw={shots,characters};
    const brief={rebuildCharacters:true};
    const merged=mergeRewrittenPlan(plan,raw,brief);
    expect(merged.characters).toHaveLength(36);
    expect(merged.characters[35]).toMatchObject({kind:'prop'});
    expect(merged.characters[35]).not.toHaveProperty('secret');
    expect(merged.shots[1].characters).toEqual(['a1','a35']);
    expect(()=>mergeRewrittenPlan(plan,{...raw,shots:[shots[0],{...patch,characters:['missing']}]},brief)).toThrow(/未知资产/);
    expect(()=>mergeRewrittenPlan(plan,{...raw,characters:[...characters,characters[0]]},brief)).toThrow(/编号重复/);
  });
});
