import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { matchingSources } from '../server/reconstruction-demo/asset-frame.mjs';
import { resolveFrame } from '../client/src/reconstruction-demo/FrameReuse';

const product = {id:'product',kind:'product',name:'礼盒',appearance:'白色纸盒'};
const room = {id:'room',kind:'scene',name:'餐馆',appearance:'红色卡座',referenceShotId:'02'};
const slots = ['01','02','03'];
let dir:string, id:string, store:ReturnType<typeof createStore>;
const state = () => store.project(id);
const enqueue = (kind:string,slot:string,body:object={}) =>
  store.enqueue(id,kind,slot,{requestKey:randomUUID(),...body});
const status = (task:string,value='completed') =>
  store.sql.prepare('UPDATE tasks SET status=? WHERE id=?').run(value,task);
const finish = (kind:string,slot:string,prompt:string,confirm=true) => {
  const task=enqueue(kind,slot,{prompt});
  writeFileSync(join(dir,id,task+(kind==='video'?'.mp4':'.png')),'test');
  status(task);
  if (confirm) store.confirm(id,kind,slot,task);
  return task;
};
const assemble = () => {
  const task=enqueue('film','main');
  status(task);
  return task;
};
const render = () => {
  finish('role','product',product.appearance);
  finish('role','room',room.appearance);
  for (const slot of slots) {
    finish('frame',slot,'构图'+slot);
    finish('video',slot,'动作'+slot);
  }
  assemble();
  return state();
};

beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'retake-'));
  store=createStore(dir);
  id=store.create('三镜成片');
  writeFileSync(join(dir,id,'source.mp4'),'test');
  const plan={title:'转身',duration:6,characters:[product,room],shots:slots.map((key,i)=>({
    id:key,start:2*i,end:2*i+2,characters:i===1?['product','room']:[],framePrompt:'构图'+key,videoPrompt:'动作'+key,
  }))};
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
});
afterEach(()=>{
  store.sql.close();
  rmSync(dir,{recursive:true,force:true});
});

describe('成片后局部返工',()=>{
  it('只替换受影响的片段，拒绝旧版，沿用两侧已采用结果并重新合成',()=>{
    const first=render();
    const frame=first.assets.frame['02'], video=first.assets.video['02'];
    const revised=store.updateCharacter(id,'product',{...product,appearance:'绿色纸盒',shotIds:['02']});
    expect(revised.film.outdated).toBe(true);
    expect(revised.assets.video['02']).toMatchObject({id:video.id,confirmed:false,outdated:true});
    expect(revised.assets.frame['02']).toMatchObject({id:frame.id,confirmed:false,outdated:true});
    expect(revised.assets.role.room.confirmed).toBe(true);
    for(const side of ['01','03']){
      expect(revised.assets.frame[side]).toEqual(first.assets.frame[side]);
      expect(revised.assets.video[side]).toEqual(first.assets.video[side]);
    }
    expect(()=>store.confirm(id,'frame','02',frame.id)).toThrow('旧首帧');
    expect(()=>store.confirm(id,'video','02',video.id)).toThrow('旧视频');
    expect(assemble).toThrow(/确认全部/);
    expect(state().taskCount).toBe(first.taskCount);
    finish('role','product','绿色纸盒');
    finish('frame','02','新构图');
    const newVideo=finish('video','02','新动作');
    const film=assemble();
    expect(film).not.toBe(first.film.id);
    expect(state().film).toMatchObject({outdated:false,input:{clips:[
      first.assets.video['01'].id,newVideo,first.assets.video['03'].id,
    ]}});
    expect(state().taskCount).toBe(first.taskCount+4);
    expect(assemble()).toBe(film);
    expect(state().taskCount).toBe(first.taskCount+4);
  });
  it('改选候选视频才影响成片，撤销选择可直接恢复，不重复排队',()=>{
    const first=render();
    const alt=finish('video','02','动作02',false);
    expect(state().film.outdated).toBe(false);
    expect(store.confirm(id,'video','02',alt).film.outdated).toBe(true);
    expect(store.confirm(id,'video','02',first.assets.video['02'].id).film.outdated).toBe(false);
    expect(assemble()).toBe(first.film.id);
    expect(store.setAudioMode(id,'mute').film.outdated).toBe(true);
    expect(state().assets.video).toEqual(first.assets.video);
    expect(assemble()).not.toBe(first.film.id);
    expect(state().film.input.audioMode).toBe('mute');
  });
  it.each(['queued','running','needs_review','result_error'])('保留所有未处理的候选锁 %s，即使后面还有一条失败记录',value=>{
    render();
    const [one,two]=store.enqueueBatch(id,'video','02',{prompt:'动作02',count:2,requestKey:randomUUID()});
    status(one,value);
    status(two,'failed');
    expect(()=>store.setShotCharacters(id,'02',[])).toThrow(/生成|核实/);
    expect(()=>store.setShotDuration(id,'02',10)).toThrow(/生成|核实/);
    expect(()=>store.referenceVersion(state(),'product')).toThrow(/生成|核实/);
    expect(()=>store.setStyle(id,'comic')).toThrow(/生成|核实/);
    expect(()=>enqueue('film','main',{force:true})).toThrow(/生成|核实/);
    expect(()=>store.prepare(id,'video','02',{prompt:'新动作'})).toThrow(/生成|核实/);
    status(one,'failed');
    const changed=store.setShotDuration(id,'02',10);
    expect(changed.versions.video['02'][0]).toMatchObject({confirmed:false,outdated:true});
    expect(changed.assets.video['02'].status).toBe('failed');
    expect(changed.film.outdated).toBe(true);
  });
  it('更换画风后上传图原样可用，回到原画风时保留既有成片',()=>{
    const uploaded=randomUUID();
    store.attachReference(id,'product',{taskId:uploaded,imageHash:'hash',version:store.referenceVersion(state(),'product')});
    finish('role','room',room.appearance);
    for(const slot of slots){
      finish('frame',slot,'构图'+slot);
      finish('video',slot,'动作'+slot);
    }
    const first=assemble();
    const changed=store.setStyle(id,'comic');
    expect(changed.assets.role.product.confirmed).toBe(true);
    expect(changed.assets.role.room.outdated).toBe(true);
    expect(changed.film.outdated).toBe(true);
    expect(store.setStyle(id,'original').film.outdated).toBe(false);
    expect(assemble()).toBe(first);
  });
  it('换商品后原图不能从手选场景、旧首帧或视频起始画面重新进入',()=>{
    const first=render();
    const plan=first.plan;
    plan.characters[0].replacement=true;
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),id);
    const current=state();
    expect(matchingSources(plan,'room')).toEqual([]);
    expect(current.assets.role.room.outdated).toBe(true);
    expect(current.assets.frame['02'].outdated).toBe(true);
    expect(store.prepare(id,'frame','02',{prompt:'新构图',allowPartialAssets:true}).original).toBeNull();
    expect(()=>store.prepare(id,'video','02',{prompt:'新动作',frameSource:'original'})).toThrow(/替换/);
    expect(resolveFrame(current as any,plan.shots[1],'original').options.map(o=>o.key)).not.toContain('original');
    expect(resolveFrame(current as any,plan.shots[0],'original').options.map(o=>o.key)).toContain('original');
  });
});
