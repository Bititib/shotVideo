import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker, taskFile, videoFrameFile } from '../server/reconstruction-demo/worker.mjs';
import { probe } from '../server/reconstruction-demo/media.mjs';

let root: string, project: string, dir: string;
let store: ReturnType<typeof createStore>;
const roles = [
  { id:'p', name:'白盒', kind:'product', appearance:'黑色标识' },
  { id:'s', name:'车站', kind:'scene', appearance:'绿色站牌' },
  { id:'t', name:'手表', kind:'prop', appearance:'蓝色表带' },
];
const shotIds = ['01','02','03'];
const input = { prompt:'修改后的镜头提示词', frameSource:'auto', camera:'static' };
const seed = async () => {
  const plan = { title:'车站', characters:roles, shots:shotIds.map((id,i) => ({
    id, characters: i === 2 ? ['t'] : ['p','s'], start:i*0.5, end:(i+1)*0.5, videoPrompt:'旧稿',
  })) };
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan), project);
};
const png = async (name: string, background='orange') => {
  await sharp({create:{width:72,height:128,channels:3,background}}).png().toFile(path.join(dir,name+'.png'));
};
const withSource = async () => {
  await fs.writeFile(path.join(dir,'source.mp4'),'local-source-marker');
  await png('original-01');
};
const task = (id:string) => store.sql.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any;
const completed = async (kind:string, slot:string, select=true) => {
  const prompt = roles.find(c=>c.id===slot)?.appearance || '首帧画面';
  const id = store.enqueue(project,kind,slot,{prompt,requestKey:randomUUID(),allowPartialAssets:true});
  await png(id,'green');
  store.sql.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(id);
  if(select) store.confirm(project,kind,slot,id);
  return id;
};
const video = (slot='01', patch:Record<string,unknown>={}) =>
  store.enqueue(project,'video',slot,{...input,requestKey:randomUUID(),...patch});
const quote = (patch:Record<string,unknown>={}) => store.prepare(project,'video','01',{...input,...patch});

beforeEach(async () => {
  root=await fs.mkdtemp(path.join(os.tmpdir(),'recon-reuse-'));
  store=createStore(root);
  project=store.create('站台');
  dir=path.join(root,project);
  await seed();
});
afterEach(async () => {
  store.sql.close();
  await fs.rm(root,{recursive:true,force:true});
});

describe('video start images', () => {
  it('runs the local worker from an original frame, without a generated image task or a rewritten quote',async()=>{
    await withSource();
    expect(()=>store.prepare(project,'video','01',{prompt:'旧客户端'})).toThrow(/确认.*首帧/);
    const quoted=quote();
    expect(quoted).toMatchObject({frameSource:'original',prompt:input.prompt,linkedAssets:[{name:'白盒'},{name:'车站'}]});
    expect(quoted).not.toHaveProperty('firstFrameTask');
    expect(store.project(project).plan.shots[0].videoPrompt).toBe('旧稿');
    const key=randomUUID();
    const id=video('01',{requestKey:key});
    expect(video('01',{requestKey:key})).toBe(id);
    const row=task(id);
    expect(videoFrameFile(store,row,JSON.parse(row.input))).toBe(path.join(dir,'original-01.png'));
    const worker=createWorker(store);
    await worker.tick();
    await worker.idle();
    const finished=task(id);
    expect(finished.status,finished.error).toBe('completed');
    expect((await probe(taskFile(store,row))).streams.some((s:any)=>s.codec_type==='video')).toBe(true);
    const state=store.project(project);
    expect(state.taskCount).toBe(1);
    expect(state.assets.frame).toEqual({});
    expect(state.plan.shots[0].videoPrompt).toBe(input.prompt);
    // A video using original pixels must not prevent later asset creation.
    await completed('role','p');
    expect(store.project(project).assets.role.p.confirmed).toBe(true);
    expect(store.project(project).assets.video['01'].outdated).toBeFalsy();
    expect(store.setShotCharacters(project,'01',[]).assets.video['01'].outdated).toBe(true);
    expect(store.removeCharacter(project,'p').plan.characters).not.toContainEqual(roles[0]);
  });

  it('uses a selected asset or the only bound confirmed image without a source, preserving its version and allowing later text-only roles to be illustrated',async()=>{
    const first=await completed('role','p');
    expect(quote()).toMatchObject({frameSource:'asset',firstFrameTask:first,assetId:'p'});
    const id=video('01',{frameSource:'asset',assetId:'p',firstFrameTask:'wrong-id'});
    const row=task(id);
    expect(videoFrameFile(store,row,JSON.parse(row.input))).toBe(path.join(dir,first+'.png'));
    expect(()=>store.updateCharacter(project,'p',{...roles[0],appearance:'红色',shotIds:['01']})).toThrow(/首帧|视频/);
    await completed('role','s');
    const worker=createWorker(store);
    await worker.tick();
    await worker.idle();
    expect(task(id).status).toBe('completed');
    expect(store.project(project).versions.frame).toEqual({});
    expect(()=>quote()).toThrow(/多张/);
    expect(quote({frameSource:'asset',assetId:'p'}).firstFrameTask).toBe(first);
  });

  it('prefers confirmed generated frames, supports explicit overrides and cross-shot reuse, and protects the donor',async()=>{
    await withSource();
    const asset=await completed('role','p');
    const own=await completed('frame','01');
    const other=await completed('frame','02');
    const alternate=await completed('frame','02',false);
    expect(quote()).toMatchObject({frameSource:'generated',firstFrameTask:own});
    expect(quote({frameSource:'original'})).toMatchObject({frameSource:'original'});
    expect(quote({frameSource:'asset',assetId:'p'})).toMatchObject({firstFrameTask:asset});
    const body={frameSource:'generated',frameShotId:'02'};
    expect(quote(body)).toMatchObject({firstFrameTask:other,frameShotId:'02'});
    const id=video('01',body);
    const row=task(id);
    expect(videoFrameFile(store,row,JSON.parse(row.input))).toBe(path.join(dir,other+'.png'));
    expect(videoFrameFile(store,row,{firstFrameTask:own})).toBe(path.join(dir,own+'.png'));
    expect(()=>store.confirm(project,'frame','02',alternate)).toThrow(/视频/);
    expect(()=>store.prepare(project,'frame','02',{prompt:'换图',allowPartialAssets:true})).toThrow(/视频/);
    const worker=createWorker(store);
    await worker.tick();
    await worker.idle();
    expect(task(id).status).toBe('completed');
    expect(store.project(project).versions.frame['01']).toHaveLength(1);
    store.confirm(project,'video','01',id);
    const changed=store.confirm(project,'frame','02',alternate);
    expect(changed.assets.video['01']).toMatchObject({confirmed:false,outdated:true});
    expect(changed.assets.frame['01'].confirmed).toBe(true);
    expect(()=>store.confirm(project,'video','01',id)).toThrow(/旧视频/);
    expect(store.confirm(project,'frame','02',other).assets.video['01'].confirmed).toBe(true);
  });

  it('rejects missing originals, ambiguous or foreign IDs, stale or unconfirmed versions and mismatched branches',async()=>{
    await png('original-01');
    expect(()=>quote({frameSource:'original'})).toThrow(/原片/);
    expect(()=>quote()).toThrow(/暂无/);
    await fs.writeFile(path.join(dir,'source.mp4'),'marker');
    const unrelated=await completed('role','t');
    const role=await completed('role','p',false);
    expect(()=>quote({frameSource:'asset',assetId:'p'})).toThrow(/确认/);
    expect(()=>quote({frameSource:'asset',assetId:'t'})).toThrow(/关联/);
    expect(()=>quote({frameSource:'generated',frameShotId:'foreign'})).toThrow(/项目/);
    expect(()=>quote({frameSource:'other'})).toThrow(/有效/);
    expect(()=>quote({frameSource:'original',assetId:'p'})).toThrow(/资产/);
    expect(()=>quote({frameSource:'generated',frameShotId:'02'})).toThrow(/确认/);
    store.confirm(project,'role','p',role);
    const next=store.create('other');
    expect(()=>videoFrameFile(store,{project:next,slot:'03'},{frameSource:'asset',assetId:'t',firstFrameTask:unrelated})).toThrow(/资产图/);
    store.updateCharacter(project,'p',{...roles[0],appearance:'改为红字',shotIds:['01']});
    expect(()=>quote({frameSource:'asset',assetId:'p'})).toThrow(/确认/);
    await fs.rm(path.join(dir,'original-01.png'));
    expect(()=>video()).toThrow(/原片/);
    expect(store.project(project).plan.shots[0].videoPrompt).toBe('旧稿');
  });

  it.each(['queued','running','needs_review','result_error'])('does not bypass %s candidate work when reusing a frame',async status=>{
    await withSource();
    const pending=await completed('frame','02',false);
    store.sql.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,pending);
    expect(()=>quote({frameSource:'generated',frameShotId:'02'})).toThrow(/生成|核实/);
    const role=await completed('role','p',false);
    store.sql.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,role);
    expect(()=>quote()).toThrow(/生成|核实/);
    store.sql.prepare("UPDATE tasks SET status='failed' WHERE id=?").run(role);
    const own=await completed('frame','01',false);
    store.sql.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,own);
    expect(()=>quote({frameSource:'original'})).toThrow(/生成|核实/);
  });

  it('selective image work only attaches confirmed images and leaves unillustrated role descriptions available',async()=>{
    const selected=await completed('role','p');
    expect(()=>store.prepare(project,'frame','01',{prompt:'单镜'})).toThrow(/确认/);
    expect(()=>store.prepare(project,'frame','01',{prompt:'单镜',allowPartialAssets:'true'})).toThrow(/确认/);
    const frame=await completed('frame','01');
    const config=JSON.parse(task(frame).input);
    expect(config.roles).toEqual([expect.objectContaining({slot:'p',taskId:selected})]);
    expect(config.linkedAssets).toEqual([expect.objectContaining({name:'白盒'}),expect.objectContaining({appearance:'绿色站牌'})]);
    await completed('role','s');
    expect(store.removeCharacter(project,'s').assets.frame['01']).toMatchObject({outdated:true,confirmed:false});
  });

  it('uses the source shot for selective local frame work when all assets are text-only',async()=>{
    await withSource();
    const id=store.enqueue(project,'frame','01',{prompt:'手动制作一张图',allowPartialAssets:true,requestKey:randomUUID()});
    const worker=createWorker(store);
    await worker.tick();
    await worker.idle();
    const row=task(id);
    expect(row.status,row.error).toBe('completed');
    const pixel=await sharp(taskFile(store,row)).resize(1,1).raw().toBuffer();
    expect([...pixel].slice(0,3)).toEqual([255,165,0]);
    expect(store.project(project).taskCount).toBe(1);
  });

  it('allows explicit reuse during replication without selecting a non-existent image model',async()=>{
    await withSource();
    store.sql.prepare('UPDATE projects SET plan=NULL WHERE id=?').run(project);
    store.configureModels(()=>({image:[],video:[{id:'video',name:'测试',resolutions:['720p'],real:true,allowedSeconds:[5]}]}));
    const start=(reuseFrames?:unknown)=>store.prepare(project,'analysis','main',{automatic:true,workflow:'replicate',
      analysisModel:'mock-local',production:{video:'video',reuseFrames,image:'missing'}});
    expect(()=>start()).toThrow(/模型/);
    expect(()=>start(false)).toThrow(/模型/);
    expect(()=>start('true')).toThrow(/模型/);
    expect(start(true).production).toEqual({video:'video',resolution:'720p',allowedSeconds:[5],reuseFrames:true});
  });
});
