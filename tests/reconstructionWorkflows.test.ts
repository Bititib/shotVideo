import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { createDemo } from '../server/reconstruction-demo/app.mjs';
import { fitProductionShots } from '../server/reconstruction-demo/automatic.mjs';
import { draftPart } from '../server/reconstruction-demo/story.mjs';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';

const model='test-reader';
let dir:string;
let demo:Awaited<ReturnType<typeof createDemo>>;
const send=vi.fn(async (_ctx:any,r:any,mark:()=>void)=>{
  mark();
  const data=JSON.parse(r.prompt.split('\n输入数据\n').pop());
  if(r.video) return JSON.stringify({characters:[{id:'A',name:'司机'}],shots:data.grid.map((s:any)=>({
    n:s.n,title:'到站',characters:['A'],scene:'街道',camera:'从右向左小幅跟移',action:'司机点头',
  }))});
  if(r.phase.startsWith('人物归一')) return JSON.stringify({identities:[]});
  if(r.phase.startsWith('剧情窗口')) return JSON.stringify({parts:[{lastShot:data.last,title:'到站',cutReason:'停车'}]});
  if(r.phase.startsWith('导演编排'))return JSON.stringify({visual:'街道',continuity:'门仍关着',
    shots:data.batch.map((t:any)=>({id:t.id,description:'50mm 平视，焦点跟着司机。',sound:'车门声',
      beats:[{end:t.end,action:'缓慢抬头'}]}))});
  if(r.phase.startsWith('导演审校'))return JSON.stringify({checked:data.ids,issues:[]});
  throw Error('unexpected phase: '+r.phase);
});

beforeEach(async()=>{
  send.mockClear();
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'creation-workflow-'));
  await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=10:d=2','-c:v','libx264',path.join(dir,'sample-reference.mp4')]);
  demo=await createDemo({directory:dir,port:0,frontend:false,previewAnalysis:{id:model,name:'test',requestModel:send}});
});
afterEach(async()=>{
  await demo?.close();
  await fs.rm(dir,{recursive:true,force:true});
});

async function upload(operationId='staged-upload-00001'){
  const form=new FormData();
  form.set('operationId',operationId);
  form.set('staged','true');
  form.set('file',new Blob([await fs.readFile(path.join(dir,'sample-reference.mp4'))],{type:'video/mp4'}),'sample.mp4');
  const r=await fetch(demo.url+'/demo/projects/upload',{method:'POST',body:form});
  expect(r.status).toBe(201);
  return r.json();
}
const post=(id:string,endpoint:string,body:object)=>fetch(demo.url+'/demo/projects/'+id+'/'+endpoint,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
});
const start=(id:string,workflow:string,extra={})=>post(id,'analysis/main/generate',{
  analysisModel:model,automatic:true,workflow,language:'en',goal:9,limit:1,requestKey:'workflow-start-0001',...extra,
});
const loadDoc=async(id:string)=>{
  await demo.worker.idle();
  const state=demo.store.project(id);
  expect(state.analysis.status,state.analysis.error).toBe('completed');
  return (await fetch(demo.url+'/demo/projects/'+id+'/delivery')).json();
};

describe('single uploaded source, explicit creation workflow',()=>{
  it('matches real video lengths without losing footage, duplicate captions or changed analysis cuts',()=>{
    const media={pts:Array.from({length:621},(_,i)=>i),tick:1/20};
    const make=(firstFrame:number,endFrame:number,id:string)=>({
      firstFrame,endFrame,id,start:firstFrame/20,end:endFrame/20,caption:'Hi',title:'转身',videoPrompt:'点头后转身',
    });
    const source=[make(0,140,'01'),make(140,620,'02')];
    const clips=fitProductionShots(source,media,[10,5]);
    expect(clips.map((c:any)=>[c.id,c.start,c.end,c.targetDuration])).toEqual([
      ['01',0,7,10],['02',7,17,10],['02_2',17,27,10],['02_3',27,31,5],
    ]);
    expect(clips.map((c:any)=>c.caption)).toEqual(['Hi','Hi','','']);
    expect(clips[1].captionEnd).toBe(31);
    expect(source).toEqual([make(0,140,'01'),make(140,620,'02')]);
    expect(fitProductionShots(source,media,[])).toEqual(source);
  });

  it('stages once without model calls, keeps source timings, then upgrades without re-sending video',async()=>{
    const [a,b]=await Promise.all([upload(),upload()]);
    expect(a.id).toBe(b.id);
    expect((await upload()).id).toBe(a.id);
    expect(a).toMatchObject({analysis:null,hasSource:true,taskCount:0});
    expect(demo.store.sql.prepare('SELECT count(*) AS n FROM projects').get().n).toBe(1);
    expect(send).not.toHaveBeenCalled();
    expect((await start(a.id,'bad')).status).toBe(422);
    expect((await start(a.id,'adapt',{analysisModel:'mock-local'})).status).toBe(422);
    const res=await start(a.id,'analysis',{director:{auditAfter:true,brief:'discard me'}});
    expect(res.status).toBe(200);
    const submitted=await res.json();
    expect(submitted.analysis.input).toMatchObject({workflow:'analysis',language:'en',goal:9,limit:1});
    expect((await (await start(a.id,'analysis')).json()).taskId).toBe(submitted.taskId);
    expect((await start(a.id,'replicate')).status).toBe(409);
    const doc=await loadDoc(a.id);
    expect(doc.workflow).toBe('analysis');
    expect(doc.director).toBeUndefined();
    expect(demo.store.latest(a.id,'analysis','main').input).not.toContain('discard me');
    expect(send.mock.calls.flatMap(c=>c[1].phase)).toContain('剧情窗口-01');
    expect(send.mock.calls.filter(c=>c[1].phase.startsWith('导演'))).toHaveLength(0);
    const part=doc.parts[0];
    expect(part).toMatchObject({sourceOnly:true,target:2,errors:[],conflict:''});
    expect(part.text).toContain('司机点头');
    expect(part.text).not.toMatch(/参考素材|防穿帮/);
    const zip=await JSZip.loadAsync(await (await fetch(demo.url+'/demo/projects/'+a.id+'/delivery/archive')).arrayBuffer());
    expect(await zip.file('Part01.txt')!.async('string')).toContain('拉片记录');
    const upgrade=(strategy:string)=>post(a.id,'delivery/director',{version:1,requestKey:'upgrade-director-0001',
      analysisModel:model,director:{brief:'清晨',strategy}});
    expect((await upgrade('audit')).status).toBe(422);
    expect((await upgrade('compose')).status).toBe(200);
    const polished=await loadDoc(a.id);
    expect(polished).toMatchObject({version:2,workflow:'adapt'});
    expect(polished.parts[0].text).toContain('50mm');
    expect(polished.parts[0].sourceOnly).toBeUndefined();
    expect(polished.parts[0].target).toBe(1);
    expect(send.mock.calls.filter(c=>c[1].video)).toHaveLength(1);
  });
  it('processes split reference fields over 1 MiB only for the director and optional audit phases',async()=>{
    const {id}=await upload();
    const dataUrl='data:image/jpeg;base64,'+Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(420000),Buffer.from([255,217])]).toString('base64');
    const encoded=JSON.stringify({brief:'夜景',auditAfter:true,images:['@图1','@图2'].map(tag=>({tag,description:'参考',dataUrl}))});
    const result=await start(id,'adapt',{director0:encoded.slice(0,750000),director1:encoded.slice(750000)});
    expect(result.status).toBe(200);
    const doc=await loadDoc(id);
    expect(doc).toMatchObject({workflow:'adapt',director:{brief:'夜景'}});
    expect(doc.parts[0].directorReview.checkedIds).toEqual(['01']);
    expect(send.mock.calls.find(c=>c[1].phase.startsWith('导演编排'))?.[1].images).toHaveLength(2);
    expect(send.mock.calls.find(c=>c[1].video)?.[1].images).toBeUndefined();
    expect(JSON.stringify([doc,await result.json()])).not.toContain('data:image/');
  });
  it('keeps unselected source records intact on a partial upgrade and limits the remaining director work',async()=>{
    const {id}=await upload();
    expect((await start(id,'analysis')).status).toBe(200);
    const doc=await loadDoc(id);
    const source=doc.shots[0];
    doc.shots=[{...source,end:1.25,endFrame:12},{...source,id:'02',start:1.25,firstFrame:12}];
    doc.parts=doc.shots.map((_:any,i:number)=>draftPart(doc,{first:i+1,last:i+1,title:'记录'},1,doc.settings));
    const original=JSON.stringify(doc.parts[1]);
    demo.store.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(doc),id);
    const upgrade=(version:number,strategy:string,index?:number)=>post(id,'delivery/director',{
      version,requestKey:'upgrade-request-00'+version,index,analysisModel:model,director:{strategy},
    });
    expect((await upgrade(1,'compose',0)).status).toBe(200);
    const mixed=await loadDoc(id);
    expect(mixed.workflow).toBe('adapt');
    expect(mixed.parts[0].target).toBe(1);
    expect(JSON.stringify(mixed.parts[1])).toBe(original);
    expect(mixed.parts[1].sourceOnly).toBe(true);
    expect((await upgrade(2,'audit')).status).toBe(422);
    expect((await upgrade(2,'remaining')).status).toBe(200);
    const final=await loadDoc(id);
    expect(final.parts[0]).toEqual(mixed.parts[0]);
    expect(final.parts[1].sourceOnly).toBeUndefined();
    expect(final.parts[1].text).toContain('50mm');
    expect(send.mock.calls.filter(c=>c[1].video)).toHaveLength(1);
    expect(send.mock.calls.filter(c=>c[1].phase.startsWith('导演编排'))).toHaveLength(2);
  });
  it.each([model,'mock-local'])('prepares valid frame and video inputs for autopilot with %s', async analysisModel=>{
    const {id}=await upload();
    expect((await start(id,'replicate',{analysisModel,production:{image:'jimeng-image-3',video:'kling-2-1',resolution:'720p'}})).status).toBe(200);
    const doc=await loadDoc(id);
    const {plan}=demo.store.project(id);
    expect(plan.workflow).toBe('replicate');
    const shot=plan.shots[0];
    expect(shot.camera).toBe('auto');
    expect(shot.framePrompt).toBeTruthy();
    expect(shot.videoPrompt).toBeTruthy();
    if(analysisModel===model){
      expect(plan.characters[0].appearance).toContain('司机');
      const street = plan.characters.find((asset:any)=>asset.kind==='scene' && asset.name==='街道');
      expect(street).toBeDefined();
      expect(shot.characters).toContain(street.id);
      expect(shot.videoPrompt).toContain('缓慢抬头');
      expect(doc.shots[0].camera).toBe('从右向左小幅跟移');
    } else expect(send).not.toHaveBeenCalled();
    for (const [kind,slot,prompt] of [
      ...plan.characters.map((c:any)=>['role',c.id,c.appearance]),
      ['frame',shot.id,shot.framePrompt],['video',shot.id,shot.videoPrompt],['film','main',''],
    ]) {
      const task=await post(id,kind+'/'+slot+'/generate',{requestKey:'generate-'+kind+'-'+slot+'-'+id,prompt,camera:shot.camera});
      expect(task.status).toBe(200);
      await demo.worker.idle();
      if(kind!=='film') {
        const confirmed=await post(id,kind+'/'+slot+'/confirm',{taskId:(await task.json()).taskId});
        expect(confirmed.status).toBe(200);
      }
    }
    const {film}=demo.store.project(id);
    expect(film.status,film.error).toBe('completed');
  });
});
