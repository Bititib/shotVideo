import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { buildSegmentVideoPayload, segmentProblem, segmentSeconds } from '../shared/segmentGeneration.mjs';
import { prepareMediaSubmission } from '../shared/mediaReferences';

const limits = {duration:{mode:'options',values:[5,10,15],max:15,min:5},ratios:['9:16'],resolutions:['720p'],
  maxImages:4,minImages:0,maxReferences:3,promptMax:32000};
const model = {id:'fake-multi',name:'测试渠道',real:true,omniReference:true,counts:[1],resolutions:['720p'],segmentLimits:limits};
const roles = [
  {id:'a',name:'小华',kind:'person',appearance:'绿色毛衣',referenceShotId:'01'},
  {id:'b',name:'画室',kind:'scene',appearance:'暖光',referenceShotId:'01'},
  {id:'c',name:'礼盒',kind:'product',appearance:'白色',referenceShotId:'02'},
  {id:'d',name:'网站1 / 商品页',kind:'prop',appearance:'电脑屏幕'},
];
const shots = [['a','b'],['c','d'],['a']].map((characters,i)=>({id:'0'+(i+1),characters,start:5*i,end:5*i+5}));
const parts = [
  {first:1,last:2,start:0,end:10,target:9.5,title:'开箱',text:'【精修】@图片P 礼盒。打开电脑，显示@网站1。'+'缓慢推进。'.repeat(700)},
  {first:3,last:3,start:10,end:15,target:5,title:'回眸',text:'小华回头。'},
];
let root:string, store:ReturnType<typeof createStore>, id:string;
const state=()=>store.project(id);
const request=(part:any)=>({segment:true,model:model.id,signature:part.signature,requestKey:randomUUID(),count:1});
const complete=(task:string)=>store.sql.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(task);
const save=(version:number,items=parts)=>store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES (?,?,?)')
  .run(id,version,JSON.stringify({version,parts:items,characters:roles,shots}));
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'segment-generation-'));
  store=createStore(root);
  store.configureModels(()=>({segments:[model]}));
  id=store.create('整段生成');
  writeFileSync(join(root,id,'source.mp4'),'local');
  const plan={title:'开箱',duration:15,shots,characters:roles,delivery:true,deliveryVersion:1,assetSchema:1};
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
  save(1);
  store.attachReference(id,'d',{taskId:randomUUID(),imageHash:'page',version:store.referenceVersion(state(),'d')});
});
afterEach(()=>{store.sql.close();rmSync(root,{recursive:true,force:true});});

describe('整段视频请求',()=>{
  it('uses server-owned, deduplicated references and the full current script in one video payload',()=>{
    const part=state().segments[0];
    const body={...request(part),prompt:'替换正文',duration:1,frameSource:'generated',references:[]};
    const input=store.prepare(id,'video',part.id,body);
    expect(input.prompt).toContain('缓慢推进。'.repeat(700));
    expect(input.prompt).toContain('@图片2 礼盒。打开电脑，显示@图片3。');
    expect(input.references.map((r:any)=>r.number)).toEqual([1,1,2,3]);
    expect(input.duration).toBe(10);
    expect(input.target).toBe(9.5);
    const images=['person+scene','product','screen'];
    const payload=buildSegmentVideoPayload(input,images);
    expect(payload).toEqual({model:model.id,video_length:10,resolution:'720p',aspect_ratio:'9:16',
      reference_images:images,prompt:part.prompt,function_mode:'omni_reference'});
    expect(prepareMediaSubmission(payload.prompt,{images,videos:[],audios:[]}).images).toEqual(images);
    expect(()=>buildSegmentVideoPayload(input,images.slice(0,2))).toThrow(/不完整/);
    expect(()=>store.prepare(id,'video',part.id,{...body,count:2})).toThrow(/一条视频/);
    const task=store.enqueue(id,'video',part.id,body);
    expect(store.enqueue(id,'video',part.id,body)).toBe(task);
    expect(()=>store.updateCharacter(id,'c',{...roles[2],shotIds:['02'],appearance:'金色'})).toThrow(/正在生成/);
    expect(state().taskCount).toBe(2);
  });
  it('rejects unsupported durations, references, ratios and prompt limits without modifying the segment',()=>{
    const part=state().segments[0];
    const short={...model,segmentLimits:{...limits,duration:{mode:'fixed',min:5,max:5},maxReferences:2,promptMax:60}};
    store.configureModels(()=>({segments:[short]}));
    expect(()=>store.prepare(id,'video',part.id,request(part))).toThrow(/最长 5 秒.*最多支持 2 张.*超过 60/);
    expect(segmentProblem(part,model,'16:9','1080p')).toMatch(/画幅.*清晰度/);
    expect(segmentProblem(part,{real:true},'9:16','720p')).toMatch(/未提供/);
    expect(segmentSeconds(part,{...model,segmentLimits:{duration:{mode:'range',min:1,max:12,step:1}}})).toBe(10);
    expect(state().taskCount).toBe(1);
  });
  it('invalidates only changed clips and the assembled film, rejecting stale client drafts and versions',()=>{
    const [first,second]=state().segments;
    const generate=(p:any)=>{
      const task=store.enqueue(id,'video',p.id,request(p));
      complete(task);
      store.confirm(id,'video',p.id,task);
      return task;
    };
    const old=generate(first);
    generate(second);
    const film=()=>store.enqueue(id,'film','main',{segment:true,requestKey:randomUUID()});
    const originalFilm=film();
    complete(originalFilm);
    save(2,[{...parts[0],text:'改为俯拍'},parts[1]]);
    expect(state().film.outdated).toBe(true);
    expect(state().assets.video[first.id]).toMatchObject({confirmed:false,outdated:true});
    expect(state().assets.video[second.id].confirmed).toBe(true);
    expect(()=>store.prepare(id,'video',first.id,request(first))).toThrow(/更新/);
    expect(()=>store.confirm(id,'video',first.id,old)).toThrow(/旧视频/);
    expect(film).toThrow(/确认全部/);
    generate(state().segments[0]);
    const nextFilm=film();
    expect(nextFilm).not.toBe(originalFilm);
    complete(nextFilm);
    expect(state().film.outdated).toBe(false);
    store.attachReference(id,'d',{taskId:randomUUID(),imageHash:'new-page',version:store.referenceVersion(state(),'d')});
    expect(state().assets.video[first.id].outdated).toBe(true);
    expect(state().assets.video[second.id].confirmed).toBe(true);
  });
});
