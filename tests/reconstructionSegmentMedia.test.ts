import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker, taskFile } from '../server/reconstruction-demo/worker.mjs';
import { ffmpeg, probe } from '../server/reconstruction-demo/media.mjs';
import { segmentFilm, segmentReferenceFiles } from '../server/reconstruction-demo/segment-media.mjs';

let root: string, project: string, dir: string;
let store: ReturnType<typeof createStore>;
const characters = [
  { id:'p', name:'小林', kind:'person' }, { id:'s', name:'街道', kind:'scene' },
  { id:'b', name:'包装盒', kind:'product' }, { id:'w', name:'手表', kind:'prop' },
];
const shots = [
  { id:'01', start:0, end:0.5, characters:['p','s'] },
  { id:'02', start:0.5, end:1, characters:['p','b'] },
  { id:'03', start:1, end:2, characters:['p','s','w'] },
];
const timeline = [
  { id:'part-01', start:0, end:1, target:0.5, caption:'街道' },
  { id:'part-02', start:1, end:2, target:1.25, caption:'手表' },
];
const file = (name:string) => path.join(dir,name+'.mp4');
const task = (id:string) => store.sql.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any;
function enqueue(kind:string, slot:string, input:object, completed=false, owner=project) {
  const id=randomUUID();
  store.sql.prepare('INSERT INTO tasks(id,project,kind,slot,status,request_key,input,confirmed) VALUES (?,?,?,?,?,?,?,?)')
    .run(id,owner,kind,slot,completed?'completed':'queued',randomUUID(),JSON.stringify(input),Number(completed));
  return id;
}
async function finish(ids:string[]) {
  const worker=createWorker(store);
  await worker.tick();
  await worker.idle();
  return ids.map(id=>{
    const row=task(id);
    expect(row.status,row.error).toBe('completed');
    return taskFile(store,row);
  });
}
async function source() {
  await ffmpeg(['-f','lavfi','-i','color=red:s=96x64:r=24:d=1[r];color=blue:s=96x64:r=24:d=1[b];[r][b]concat=n=2:v=1:a=0',
    '-f','lavfi','-i','sine=frequency=440:d=1[a];sine=frequency=880:d=1[b];[a][b]concat=n=2:v=0:a=1',
    '-r','24','-c:v','libx264','-c:a','aac',file('source')]);
}
function sample(filename:string, start:number, args:string[]) {
  return execFileSync('ffmpeg',['-v','error','-ss',String(start),'-i',filename,...args,'pipe:1'],{windowsHide:true});
}
function frequency(filename:string, start:number) {
  const pcm=sample(filename,start,['-t','0.2','-map','0:a:0','-ac','1','-ar','16000','-f','s16le']);
  expect(pcm.length).toBe(6400);
  let rising=0;
  for(let i=2;i<pcm.length;i+=2) if (pcm.readInt16LE(i-2)<=0 && pcm.readInt16LE(i)>0) rising++;
  return rising*5;
}
// In a 0.2 second window either boundary can miss one cycle (5 Hz).
function expectTone(filename:string, start:number, hz:number) {
  expect(Math.abs(frequency(filename,start)-hz)).toBeLessThanOrEqual(5);
}
const pixel = (filename:string,start:number) => sample(filename,start,['-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo']);
beforeEach(async()=>{
  root=await fs.mkdtemp(path.join(os.tmpdir(),'segment-media-'));
  store=createStore(root);
  project=store.create('街道');
  dir=path.join(root,project);
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({characters,shots,duration:2}),project);
});
afterEach(async()=>{
  store.sql.close();
  await fs.rm(root,{recursive:true,force:true});
});

describe('segment media',()=>{
  it('resolves references in prompt order and reuses a shared original midpoint only once',async()=>{
    await source();
    const id=enqueue('role','b',{},true);
    await sharp({create:{width:16,height:16,channels:3,background:'green'}}).png().toFile(path.join(dir,id+'.png'));
    const refs=[
      {id:'s',source:'original',number:1,shotId:'03'},
      {id:'b',source:'asset',number:2,taskId:id},
      {id:'w',source:'text'},
      {id:'p',source:'original',number:1,shotId:'03'},
    ];
    const resolve=(references:object[]) => segmentReferenceFiles(store,{project},{references});
    const files=await resolve(refs);
    expect(files).toEqual([path.join(dir,'asset-frame-1.5000.png'),path.join(dir,id+'.png')]);
    expect((await sharp(files[0]).resize(1,1).raw().toBuffer())[2]).toBeGreaterThan(240);
    await expect(resolve([refs[1]])).rejects.toThrow(/连续/);
    await expect(resolve([refs[0],{...refs[1],number:1}])).rejects.toThrow(/错位/);
    await expect(resolve([refs[0],{...refs[3],number:2}])).rejects.toThrow(/重复/);
    await expect(resolve([{...refs[0],shotId:'02'}])).rejects.toThrow(/关联/);
    await expect(resolve([{...refs[0],shotId:'../03'}])).rejects.toThrow(/来源/);
    await fs.rm(files[1]);
    await expect(resolve(refs)).rejects.toThrow(/缺少/);
  });

  it('rejects other projects, wrong slots, unconfirmed assets and outdated image revisions',async()=>{
    const resolve=(taskId:string) => segmentReferenceFiles(store,{project},{references:[{id:'p',source:'asset',taskId,number:1}]});
    for(const id of [enqueue('role','p',{},true,store.create('其他')),enqueue('role','s',{},true),
      enqueue('role','p',{}),enqueue('role','p',{assetRevision:2},true)]) {
      await expect(resolve(id)).rejects.toThrow(/未确认或已更改/);
    }
  });

  it('previews one continuous source clip per segment without generating any stills',async()=>{
    await source();
    const [preview,second]=await finish([
      enqueue('video','part-01',{segment:true,start:0,end:2,target:1,references:[]}),
      enqueue('video','part-02',{segment:true,start:1,end:2,target:1.25,references:[]}),
    ]);
    expect((await probe(preview)).streams[0].nb_frames).toBe('30');
    expect((await probe(second)).streams[0].nb_frames).toBe('38');
    expect(pixel(preview,0.15)[0]).toBeGreaterThan(240);
    expect(pixel(preview,0.65)[2]).toBeGreaterThan(240);
    expect(pixel(second,0.2)[2]).toBeGreaterThan(240);
    expectTone(preview,0.65,880);
    expectTone(second,0.15,880);
    expect(store.project(project).assets.frame).toEqual({});
    expect(store.project(project).taskCount).toBe(2);
  },20000);

  it('queues saved director segments via the store and carries retimed dialogue through to the film',async()=>{
    await source();
    const lines=shots.map((s,i)=>({...s,caption:['你好','请稍等','送到了'][i]}));
    const plan={duration:2,characters,shots:lines,delivery:true,deliveryVersion:1,assetSchema:1};
    const doc={version:1,characters,shots:lines,parts:[
      {...timeline[0],first:1,last:2,title:'街道',text:'小林在街上递出包装盒。'},
      {...timeline[1],first:3,last:3,title:'手表',text:'小林低头看表。'},
    ]};
    store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),project);
    store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES (?,?,?)').run(project,1,JSON.stringify(doc));
    const segments=store.project(project).segments;
    expect(segments).toHaveLength(2);
    const ids=segments.map((part:any)=>store.enqueue(project,'video',part.id,{
      segment:true,signature:part.signature,model:'local-segment-preview',count:1,requestKey:randomUUID(),
    }));
    expect(JSON.parse(task(ids[0]).input).prompt).toContain('小林在街上递出包装盒。');
    expect(JSON.parse(task(ids[0]).input).references).toHaveLength(3);
    await finish(ids);
    ids.forEach((id:string,i:number)=>store.confirm(project,'video',segments[i].id,id));
    const film=store.enqueue(project,'film','main',{segment:true,audioMode:'original',requestKey:randomUUID()});
    const [result]=await finish([film]);
    const info=await probe(result);
    expect(info.streams[0].nb_frames).toBe('53');
    expect(info.streams.some((s:any)=>s.codec_name==='mov_text')).toBe(true);
    const subtitles=await fs.readFile(path.join(dir,'captions.vtt'),'utf8');
    expect(subtitles).toContain('00:00:00.250 --> 00:00:00.500\n请稍等');
    expect(subtitles).toContain('00:00:00.500 --> 00:00:01.750\n送到了');
    expect(store.project(project).taskCount).toBe(3);
  },30000);

  it('trims provider tails and syncs original audio and captions to target durations, including mute',async()=>{
    await source();
    const clips=timeline.map(t=>enqueue('video',t.id,{segment:true,...t},true));
    for (const [index,id] of clips.entries()) {
      await ffmpeg(['-f','lavfi','-i','color='+(index?'blue':'red')+':s=96x64:r=24:d=2','-c:v','libx264',file(id)]);
    }
    const film = (audioMode:string) => finish([enqueue('film','main',{segment:true,clips,timeline,audioMode})]);
    const [result]=await film('original');
    const info=await probe(result);
    expect(Number(info.format.duration)).toBeCloseTo(1.75,2);
    expect(info.streams[0].nb_frames).toBe('42');
    expect(pixel(result,0.35)[0]).toBeGreaterThan(240);
    expect(pixel(result,0.55)[2]).toBeGreaterThan(240);
    expectTone(result,0.15,440);
    expectTone(result,0.6,880);
    expectTone(result,1.45,880);
    expect(await fs.readFile(path.join(dir,'captions.vtt'),'utf8')).toContain('00:00:00.500 --> 00:00:01.750\n手表');
    const [silent]=await film('mute');
    expect(frequency(silent,0.6)).toBe(0);
    expect(()=>segmentFilm(store,{project},{clips:[...clips].reverse(),timeline})).toThrow(/时间轴/);
    expect(()=>segmentFilm(store,{project:store.create('其他')},{clips,timeline})).toThrow(/未确认/);
  },30000);
});
