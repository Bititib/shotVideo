import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { PassThrough } from 'node:stream';
import JSZip from 'jszip';
import { autoEnqueue, installDelivery, uploadOnce } from '../server/reconstruction-demo/delivery-api.mjs';
import { createStore, directorSettings } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { assembleAnalysis, draftPart } from '../server/reconstruction-demo/story.mjs';

const model = 'gemini-test';
const requestKey = 'director-request-0001';
const body = { version:1, analysisModel:model, requestKey };
const noop = () => {};
let dir:string, id:string, db:any, doc:any, dataUrl:string, director:any;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(),'recon-director-'));
  db = createStore(dir);
  db.configureModels(() => ({text:[{id:model, name:'Gemini', real:true}]}));
  id = db.create('director test','',{userId:72});
  const m = { duration:12,count:12,tick:1,pts:Array.from({length:13},(_,i)=>i),audio:true,candidates:[] };
  const analysis = assembleAnalysis(m,[{range:{start:0,end:12},data:{
    shots:[{start:0,end:6,title:'出门',action:'推门'},{start:6,end:12,title:'上车',action:'打开车门'}],
    utterances:[{start:1,end:3,text:'Are you ready?',speaker:'司机'}],
  }}],{lines:[]});
  const settings = {limit:60,aspectRatio:'9:16'};
  const parts = [1,2].map(n => ({
    ...draftPart(analysis,{first:n,last:n},6,settings),check:{frames:6},errors:[],locked:n===2,
  }));
  doc = {...analysis,settings,parts,version:1,stages:[],audit:{},mode:'website'};
  db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
  db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...analysis,delivery:true}),id);
  const jpeg = await sharp({create:{width:8,height:8,channels:3,background:'white'}}).jpeg().toBuffer();
  dataUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');
  director = {brief:'人物穿深色外套',bindings:'@图1 表示司机',images:[{tag:'@图1',description:'司机的衣着',dataUrl}]};
});
afterEach(async()=>{
  db.sql.close();
  await fs.rm(dir,{recursive:true,force:true});
});

describe('per-source-shot prompt revisions',()=>{
  function routes(){
    const handlers=new Map<string,Function>();
    const router={get:(url:string,fn:Function)=>handlers.set('GET '+url,fn),
      post:(url:string,fn:Function)=>handlers.set('POST '+url,fn)};
    const worker={tick:vi.fn()};
    installDelivery(router,'',db,(fn:Function)=>fn,noop,{worker,authorizeModel:noop});
    const base='/projects/:id/delivery';
    const post=async (body:any)=>{
      const res={json:vi.fn()};
      await handlers.get('POST '+base)!({params:{id},body},res);
      return res.json.mock.calls[0][0];
    };
    const archive=async(version:number)=>{
      const output=Object.assign(new PassThrough(),{attachment:noop});
      const chunks:Buffer[]=[];
      output.on('data',b=>chunks.push(b));
      await handlers.get('GET '+base+'/archive')!({params:{id},query:{version}},output);
      return JSZip.loadAsync(Buffer.concat(chunks));
    };
    return {post,archive,worker};
  }
  const edit={version:1,action:'shotPrompt',index:0,id:'01',text:' 50mm 中景。\n转身时跟焦。  '};
  it('requires consent before folding per-shot edits into a protected whole draft',async()=>{
    const {post}=routes();
    const prior=await post(edit);
    const text=prior.parts[0].text.replace('推门','左手推门并保持50mm中景');
    const body={action:'text',index:0,version:2,text};
    await expect(post(body)).rejects.toThrow(/确认合并/);
    const next=await post({...body,includeShotEdits:true});
    expect(next.shots[0].manualPrompt).toBeUndefined();
    expect(next.parts[0]).toMatchObject({locked:true,text});
    expect(db.project(id).segments[0].prompt).toContain('左手推门并保持50mm中景');
    expect(db.project(id).segments[0].prompt).not.toContain('转身时跟焦');
    expect((await post({action:'restore',version:3,restoreVersion:2})).shots[0].manualPrompt).toBe(edit.text.trim());
  });
  it('versions only the selected source shot, clears and restores its prompt, and exports a separate text file',async()=>{
    const {post,archive,worker}=routes();
    doc.audit={review:1,clips:2};
    doc.parts[0].directorReview={changes:[],flags:[{id:'01',reason:'光位待核'}]};
    doc.sourceEvidence={shots:structuredClone(doc.shots)};
    const original=JSON.parse(JSON.stringify(doc));
    db.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=?').run(JSON.stringify(original),id);
    // Neither the source video nor the media checkpoint exists in this fixture.
    const saved=await post(edit);
    const shots=structuredClone(original.shots);
    shots[0].manualPrompt=edit.text.trim();
    expect(saved).toEqual({...original,version:2,shots});
    const cleared=await post({...edit,version:2,text:' \n '});
    expect(cleared).toEqual({...original,version:3});
    expect(await post({action:'restore',version:3,restoreVersion:2})).toEqual({...saved,version:4});
    expect(await post({action:'restore',version:4,restoreVersion:1})).toEqual({...original,version:5});
    expect(worker.tick).not.toHaveBeenCalled();
    expect(db.project(id).taskCount).toBe(0);
    const folder=path.join(dir,id,'delivery');
    await fs.mkdir(folder);
    for(const part of doc.parts)await fs.writeFile(path.join(folder,'clip-'+part.firstFrame+'-'+part.endFrame+'.mp4'),'clip');
    const zip=await archive(2);
    expect((await zip.file('manual-prompts/S01.txt')!.async('string')).trim()).toBe(edit.text.trim());
    expect(zip.file('manual-prompts/S02.txt')).toBeNull();
    expect((await zip.file('Part01.txt')!.async('string')).trim()).toBe(original.parts[0].text);
    expect(JSON.parse(await zip.file('shots.json')!.async('string'))).toEqual(shots);
    expect((await archive(3)).file('manual-prompts/S01.txt')).toBeNull();
  });
  it('rejects wrong segments, locked or unknown shots, invalid text and stale or concurrent edits',async()=>{
    const {post}=routes();
    for(const fields of [{index:1,id:'02'},{id:'02'},{id:'01a'},{id:1},{index:-1},
        {text:42},{text:null},{text:'字'.repeat(20001)}]){
      await expect(post({...edit,...fields})).rejects.toMatchObject({status:422});
    }
    const first=post({...edit,text:'字'.repeat(20000)});
    const duplicate=post(edit);
    await expect(duplicate).rejects.toMatchObject({status:409});
    expect((await first).shots[0].manualPrompt).toHaveLength(20000);
    await expect(post(edit)).rejects.toMatchObject({status:409});
    expect(db.sql.prepare('SELECT COUNT(*) AS n FROM delivery_versions WHERE project=?').get(id).n).toBe(2);
  });
});

describe('director task queue',()=>{
  it('recovers a queued rewrite using existing shots and dialogue, preserving locked parts, old versions and private images',async()=>{
    const authorize = vi.fn();
    const submitted = db.enqueueDirector(id,{...body,director},authorize);
    expect(submitted).toMatchObject({status:'queued',version:1,modelId:model});
    expect(authorize).toHaveBeenCalledWith(model);
    expect(db.enqueueDirector(id,{...body,director},authorize)).toEqual(submitted);
    expect(()=>db.enqueueDirector(id,{...body,requestKey:'director-request-0002'},authorize)).toThrow(/正在处理/);
    expect(JSON.stringify([submitted,db.project(id)])).not.toContain(dataUrl);
    db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(submitted.id);
    const requestModel = vi.fn(async (ctx:any, request:any, mark:()=>void)=>{
      expect(ctx.input).toMatchObject({automatic:true,mode:'website-text',modelId:model,real:true,pipeline:4});
      expect(ctx.state.userId).toBe(72);
      expect(request.phase).toBe('导演编排-01-01');
      expect(request.video).toBeUndefined();
      expect(request.images).toContain(dataUrl);
      expect(request.prompt).not.toContain(dataUrl);
      const data = JSON.parse(request.prompt.split('\n输入数据\n').pop());
      expect(data.dialogue[0].text).toBe('Are you ready?');
      expect(data.brief).toBe(director.brief);
      expect(data.batch).toMatchObject([{id:'01',start:0,end:6}]);
      mark();
      return JSON.stringify({
        visual:'车站清晨，窗外的冷光穿过玻璃门，在地面投下长影。',continuity:'玻璃门停在门框右侧，司机的目光投向车内。',
        shots:[{id:'01',description:'50mm 平视中景，司机在画面左侧，缓慢向前推轨，将焦点从右手转到眼睛。玻璃门向外开启时，门框从前景右侧滑出，车身在背景显现，保持原有的视线方向。',
          sound:'门轴转动，随着门打开，街道车声渐响。',beats:[
            {end:2,action:'司机右手贴住门把，视线越过门框。'},
            {end:4,action:'右手推开玻璃门，头转向车身。'},
            {end:6,action:'手掌松开门把，停在门外。'},
          ]}],
      });
    });
    const worker = createWorker(db,{requestModel});
    try { worker.start(); await worker.idle(); }
    finally { worker.stop(); }
    expect(db.directorStatus(id)).toMatchObject({status:'completed',id:submitted.id});
    expect(requestModel).toHaveBeenCalledTimes(1);
    const versions = db.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version').all(id)
      .map((row:any)=>JSON.parse(row.body));
    expect(versions).toHaveLength(2);
    expect(versions[0]).toEqual(doc);
    expect(versions[1].parts[1]).toEqual(versions[0].parts[1]);
    expect(versions[1].parts[0].text).toContain('50mm');
    expect(versions[1].parts[0].text).toContain('Are you ready?');
    expect(versions[1].parts[0].errors).toEqual([]);
    expect(JSON.stringify([versions,db.directorStatus(id),db.project(id)])).not.toContain(dataUrl);
    expect(db.enqueueDirector(id,body,authorize).id).toBe(submitted.id);
  });

  it('checks project and model access, revision, locking and edit exclusion before a paid submission',async()=>{
    const handlers = new Map<string,Function>();
    const router = {get:noop,post:(route:string,fn:Function)=>handlers.set(route,fn)};
    const worker = {tick:vi.fn(async()=>{})};
    const authorize = (project:any,req:any)=>{if(req.userId!==project.userId)throw Error('forbidden');};
    const authorizeModel = vi.fn().mockImplementationOnce(()=>{throw Error('denied');});
    installDelivery(router,'',db,(fn:Function)=>fn,authorize,{worker,authorizeModel});
    const post = handlers.get('/projects/:id/delivery/director')!;
    const request = {params:{id},userId:72,body};
    const res = {json:vi.fn()};
    expect(()=>post({...request,userId:3},res)).toThrow(/forbidden/);
    expect(()=>post(request,res)).toThrow(/denied/);
    expect(()=>db.enqueueDirector(id,{...body,index:1},noop)).toThrow(/锁定/);
    expect(()=>db.enqueueDirector(id,{...body,version:0},noop)).toThrow(/版本/);
    expect(()=>db.enqueueDirector(id,{...body,index:null},noop)).toThrow(/不存在/);
    expect(()=>db.enqueueDirector(id,{...body,analysisModel:'mock-local'},noop)).toThrow(/模型/);
    expect(()=>db.enqueueBatch(id,'director','main',body)).toThrow();
    expect(db.directorStatus(id).status).toBe('idle');
    expect(worker.tick).not.toHaveBeenCalled();
    post(request,res);
    expect(worker.tick).toHaveBeenCalledTimes(1);
    await expect(handlers.get('/projects/:id/delivery')!(request,res)).rejects.toThrow(/正在生成/);
  });

  it('resumes failed work only with original input and blocks unknown receipts on restart',async()=>{
    const original = db.enqueueDirector(id,{...body,index:0,director},noop);
    db.sql.prepare("UPDATE tasks SET status='failed' WHERE id=?").run(original.id);
    const denied = ()=>{throw Error('denied');};
    expect(()=>db.enqueueDirector(id,{resume:original.id},denied)).toThrow(/denied/);
    expect(db.enqueueDirector(id,{resume:original.id,director:{}},noop).id).toBe(original.id);
    expect(JSON.parse(db.latest(id,'director','main').input).director).toEqual(director);
    db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(original.id);
    db.sql.prepare("INSERT INTO precision_steps(task,phase,status) VALUES (?,'导演编排-01-01','sending')").run(original.id);
    const requestModel = vi.fn();
    const worker = createWorker(db,{requestModel});
    try { worker.start(); await worker.idle(); }
    finally { worker.stop(); }
    expect(db.directorStatus(id)).toMatchObject({status:'needs_review',progressPercent:null,progressMessage:'模型请求待核实，已暂停'});
    expect(requestModel).not.toHaveBeenCalled();
    expect(()=>db.enqueueDirector(id,{resume:original.id},noop)).toThrow();
    expect(()=>db.enqueueDirector(id,{...body,requestKey:'director-request-0002'},noop)).toThrow(/禁止重复/);
  });

  it.each([
    {rejected:true,status:'result_error',step:'rejected'},
    {rejected:false,status:'needs_review',step:'sending'},
  ])('keeps $status distinct and never resubmits a sent batch',async({rejected,status,step})=>{
    const pending = db.enqueueDirector(id,{...body,index:0,director},noop);
    const requestModel = vi.fn(async (_ctx:any,_request:any,mark:()=>void)=>{
      mark();
      throw Object.assign(Error((rejected?'unsupported input ':'timeout ')+dataUrl),{confirmedRejection:rejected,httpStatus:422});
    });
    const worker = createWorker(db,{requestModel});
    try { await worker.tick(); await worker.idle(); }
    finally { worker.stop(); }
    const result = db.directorStatus(id);
    expect(result.status).toBe(status);
    expect(result.error).toContain(rejected?'422':'timeout');
    expect(result.error).not.toContain('data:image/');
    expect(db.sql.prepare('SELECT status FROM precision_steps WHERE task=?').get(pending.id).status).toBe(step);
    expect(db.enqueueDirector(id,body,noop).id).toBe(pending.id);
    expect(()=>db.enqueueDirector(id,{...body,requestKey:'director-request-0002'},noop)).toThrow(/禁止重复/);
    expect(requestModel).toHaveBeenCalledTimes(1);
  });

  it('validates image settings before project creation and supports split fields without returning references',async()=>{
    expect(()=>directorSettings({...director,images:[...director.images,...director.images]})).toThrow(/唯一/);
    expect(()=>directorSettings({...director,images:[{...director.images[0],dataUrl:'https://example.invalid/a.jpg'}]})).toThrow(/JPEG/);
    expect(()=>directorSettings({...director,brief:'a'.repeat(12001)})).toThrow(/过长/);
    const encoded = JSON.stringify(director);
    const fields = {automatic:'true',operationId:requestKey,analysisModel:model,director0:encoded.slice(0,80),director1:encoded.slice(80)};
    const create = vi.fn(async()=>{
      const nextId = db.create('upload');
      await fs.writeFile(path.join(dir,nextId,'source.mp4'),'sample');
      const quote = db.prepare(nextId,'analysis','main',{automatic:true,analysisModel:model,director});
      expect(quote.director).toBeUndefined();
      return autoEnqueue(db,{tick:async()=>{}},db.project(nextId),fields,noop);
    });
    await expect(uploadOnce(db,0,{...fields,director1:''},create)).rejects.toThrow(/不完整/);
    expect(create).not.toHaveBeenCalled();
    const project = await uploadOnce(db,0,fields,create);
    expect(JSON.stringify(project)).not.toContain(dataUrl);
    expect(JSON.parse(db.latest(project.id,'analysis','main').input)).toMatchObject({pipeline:4,director});
  });

  it('keeps the original pipeline when resuming a previously interrupted analysis',async()=>{
    const project = db.create('older upload');
    await fs.writeFile(path.join(dir,project,'source.mp4'),'sample');
    const old = {automatic:true,pipeline:3,mode:'website-text',modelId:model,real:true,goal:30,limit:60,language:'auto'};
    db.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES ('old',?,'analysis','main','failed','legacy-upload',?)")
      .run(project,JSON.stringify(old));
    const retry = {automatic:true,analysisModel:model,requestKey};
    expect(()=>db.enqueue(project,'analysis','main',{...retry,director})).toThrow(/沿用原分析设置/);
    expect(db.enqueue(project,'analysis','main',retry)).toBe('old');
    expect(JSON.parse(db.latest(project,'analysis','main').input)).toEqual(old);
  });
});

describe('director review queue',()=>{
  const latest=()=>JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id).body);
  const seed=()=>db.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=? AND version=1').run(JSON.stringify(doc),id);
  const run=async(requestModel:Function)=>{
    const worker=createWorker(db,{requestModel});
    try{worker.start();await worker.idle();}finally{worker.stop();}
  };
  const script=(shot:any)=>JSON.stringify({visual:'街角侧光',continuity:'手离开门框',shots:[{
    id:shot.id,description:'65mm，透过玻璃看见司机在画面右侧，平视微推。',sound:'车轮轻响',
    beats:[{end:2,action:'低头握住把手'},{end:4,action:'侧身推开门'},{end:6,action:'收回手掌'}],
  }]});

  it('audits once without rewriting a successful draft and preserves metadata, locked parts and zero-change reviews',async()=>{
    doc.director={brief:'原始设定',bindings:'@背景 车站',images:[{tag:'@背景',description:'站台'}]};
    seed();
    const submitted=db.enqueueDirector(id,{...body,director:{...director,strategy:'audit',auditAfter:true}},noop);
    expect(submitted.strategy).toBe('audit');
    expect(submitted.auditAfter).not.toBe(true);
    const requestModel=vi.fn(async(_ctx:any,req:any,mark:()=>void)=>{
      mark();
      expect(req.phase).toBe('导演审校-01-01');
      expect(req.video).toBeUndefined();
      expect(req.prompt).not.toContain(dataUrl);
      const data=JSON.parse(req.prompt.split('\n输入数据\n').at(-1));
      expect(data.ids).toEqual(['01']);
      expect(data.next.id).toBe('02');
      expect(data.shots[0].body).toContain('Are you ready?');
      expect(data.brief).toContain(doc.director.brief);
      expect(db.directorStatus(id).progressMessage).toContain('每次调用单独计费');
      return JSON.stringify({checked:data.ids,issues:[]});
    });
    await run(requestModel);
    expect(db.directorStatus(id)).toMatchObject({status:'completed',strategy:'audit'});
    expect(requestModel).toHaveBeenCalledTimes(1);
    const result=latest();
    expect(result.version).toBe(2);
    expect(result.director).toEqual(doc.director);
    expect(result.parts[1]).toEqual(doc.parts[1]);
    expect(result.parts[0].text).toBe(doc.parts[0].text);
    expect(result.parts[0].directorReview).toMatchObject({baseVersion:1,checkedIds:['01'],changes:[],flags:[],unreviewedIds:[]});
    expect(JSON.stringify([result,db.directorStatus(id)])).not.toContain(dataUrl);
    expect(db.enqueueDirector(id,body,noop).id).toBe(submitted.id);
  });

  it.each([false,true])('clears stale reviews and performs separately recorded checks only after writing all parts (auditAfter=%s)',async auditAfter=>{
    doc.parts[1].locked=false;
    doc.parts[0].directorReview={baseVersion:0,checkedIds:['stale']};
    seed();
    const submitted=db.enqueueDirector(id,{...body,director:{strategy:'compose',auditAfter}},noop);
    const requestModel=vi.fn(async(_ctx:any,req:any,mark:()=>void)=>{
      mark();
      const data=JSON.parse(req.prompt.split('\n输入数据\n').at(-1));
      if(req.phase.startsWith('导演编排-'))return script(data.batch[0]);
      expect(data.shots[0].body).toContain('65mm');
      expect((data.next||data.previous).body).toContain('65mm');
      return JSON.stringify({checked:data.ids,issues:[]});
    });
    await run(requestModel);
    const phases=['导演编排-01-01','导演编排-02-01',...(auditAfter?['导演审校-01-01','导演审校-02-01']:[])];
    expect(requestModel.mock.calls.map(call=>call[1].phase)).toEqual(phases);
    const rows=db.sql.prepare('SELECT phase,status FROM precision_steps WHERE task=? ORDER BY rowid').all(submitted.id);
    expect(rows).toEqual(phases.map(phase=>({phase,status:'received'})));
    expect(db.directorStatus(id).status).toBe('completed');
    const result=latest();
    expect(result.version).toBe(2);
    if(auditAfter)expect(result.parts.map((p:any)=>p.directorReview.checkedIds)).toEqual([['01'],['02']]);
    else expect(result.parts[0].directorReview).toBeUndefined();
  });

  it.each(['confirmed','timeout','restart'])('logs the candidate recheck separately and applies only confirmed changes (%s)',async outcome=>{
    doc.parts=[{...draftPart(doc,{first:1,last:2},12,doc.settings),risks:[],errors:[]}];
    doc.parts[0].text=doc.parts[0].text.replace('\n【声音与防穿帮】','\n司机右手握住红色门把手。\n【声音与防穿帮】');
    seed();
    const job=db.enqueueDirector(id,{...body,director:{strategy:'audit',brief:'车辆门把手为银色'}},noop);
    const phases=['导演审校-01-01','导演审校-01-01-复核'];
    const issue={id:'02',category:'道具',reason:'S02 的红色门把手与改编要求的银色不符',before:'红色门把手',after:'银色门把手'};
    const reply=(checked:string[])=>JSON.stringify({checked,issues:[issue]});
    if(outcome==='restart'){
      db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(job.id);
      db.sql.prepare("INSERT INTO precision_steps VALUES (?,?,'received',?)").run(job.id,phases[0],reply(['01','02']));
      db.sql.prepare("INSERT INTO precision_steps VALUES (?,?,'sending',NULL)").run(job.id,phases[1]);
    }
    const requestModel=vi.fn(async(_ctx:any,req:any,mark:()=>void)=>{
      mark();
      const data=JSON.parse(req.prompt.split('\n输入数据\n').at(-1));
      expect(data.ids).toEqual(req.phase===phases[1]?['02']:['01','02']);
      if(req.phase===phases[1] && outcome==='timeout')throw Error('review timeout');
      return reply(data.ids);
    });
    await run(requestModel);
    expect(requestModel.mock.calls.map(call=>call[1].phase)).toEqual(outcome==='restart'?[]:phases);
    const records=db.sql.prepare('SELECT phase,status FROM precision_steps WHERE task=? ORDER BY rowid').all(job.id);
    expect(records).toEqual([{phase:phases[0],status:'received'},{phase:phases[1],status:outcome==='confirmed'?'received':'sending'}]);
    const part=latest().parts[0];
    if(outcome==='confirmed'){
      expect(db.directorStatus(id).status).toBe('completed');
      expect(part.text).toContain('银色门把手');
      expect(part.directorReview.changes).toHaveLength(1);
      expect(part.directorReview.checkedIds).toEqual(['01','02']);
      expect(latest().audit.review).toBe(0);
    }else{
      expect(db.directorStatus(id).status).toBe('needs_review');
      expect(part.text).toBe(doc.parts[0].text);
      expect(part.directorReview).toMatchObject({checkedIds:['01'],unreviewedIds:['02'],changes:[]});
      expect(part.directorReview.flags).toEqual([expect.objectContaining({id:'02'})]);
      expect(latest().audit.review).toBe(1);
      expect(latest().stages.at(-1).phase).toBe(phases[1]);
    }
  });

  it.each(['timeout','restart','rejected'])('keeps written parts and never resends an uncertain or rejected audit after %s',async cause=>{
    const job=db.enqueueDirector(id,{...body,director:{strategy:'compose',auditAfter:true}},noop);
    if(cause==='restart'){
      db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(job.id);
      db.sql.prepare("INSERT INTO precision_steps VALUES (?,?,'received',?)").run(job.id,'导演编排-01-01',script({id:'01'}));
      db.sql.prepare("INSERT INTO precision_steps VALUES (?,?,'sending',NULL)").run(job.id,'导演审校-01-01');
    }
    const requestModel=vi.fn(async(_ctx:any,req:any,mark:()=>void)=>{
      mark();
      if(req.phase==='导演编排-01-01')return script({id:'01'});
      throw Object.assign(Error(cause),{confirmedRejection:cause==='rejected',httpStatus:401});
    });
    await run(requestModel);
    expect(requestModel).toHaveBeenCalledTimes(cause==='restart'?0:2);
    expect(db.directorStatus(id).status).toBe(cause==='rejected'?'result_error':'needs_review');
    expect(latest().parts[0].text).toContain('65mm');
    expect(latest().version).toBe(2);
    expect(()=>db.enqueueDirector(id,{...body,version:2,requestKey:'another-audit-request',director:{strategy:'audit'}},noop)).toThrow(/核对/);
  });

  it('does not silently enable another paid stage for truthy nonboolean values',()=>{
    expect(()=>directorSettings({auditAfter:'false'})).toThrow(/审校/);
    expect(directorSettings({})).not.toHaveProperty('auditAfter');
  });
});

describe('recover only verified shots',()=>{
  const shot={id:'01',description:'65mm，前景带过司机的肩背与玻璃窗沿，轨道微进。',beats:[
    {end:2,action:'右手握住门把。'},{end:4,action:'向后拉开门。'},{end:6,action:'停步让行。'}],sound:'门轴轻响。'};
  const latest=()=>JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id).body);
  it.each(['network','restart'])('recovers complete rows without replay on %s',async cause=>{
    const job=db.enqueueDirector(id,{...body,director:{strategy:'remaining'}},noop);
    const text=JSON.stringify({shots:[shot]});
    if(cause==='restart'){
      db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(job.id);
      db.sql.prepare("INSERT INTO precision_steps VALUES (?,?,'sending',?)").run(job.id,'导演编排-01-01',text);
    }
    const requestModel=vi.fn(async(_ctx:any,request:any,mark:()=>void)=>{
      expect(request.video).toBeUndefined();
      mark();
      request.onPartial(text.slice(0,-5));
      const logged=()=>db.sql.prepare('SELECT result FROM precision_steps WHERE task=?').get(job.id).result;
      expect(logged()).toBeNull();
      request.onPartial(text.slice(0,-2));
      expect(JSON.parse(logged())).toEqual({shots:[shot]});
      throw Error('connection closed');
    });
    const worker=createWorker(db,{requestModel});
    try{worker.start();await worker.idle();}finally{worker.stop();}
    expect(requestModel).toHaveBeenCalledTimes(cause==='restart'?0:1);
    const next=latest();
    expect(next.version).toBe(2);
    expect(next.parts[0].text).toContain(shot.description);
    expect(next.parts[0].text).toContain('Are you ready?');
    expect(next.parts[0].writing.origins).toEqual({'01':'compose'});
    expect(next.parts[1]).toEqual(doc.parts[1]);
    expect(db.directorStatus(id).status).toBe('needs_review');
    expect(()=>db.enqueueDirector(id,{...body,version:2,requestKey:requestKey+'a'},noop)).toThrow(/禁止重复/);
  });
  it('does not charge for a remaining-only request with no missing unlocked rows',()=>{
    doc.parts[0].writing={geminiIds:['01']};
    db.sql.prepare('UPDATE delivery_versions SET body=? WHERE project=?').run(JSON.stringify(doc),id);
    const authorize=vi.fn();
    expect(()=>db.enqueueDirector(id,{...body,director:{strategy:'remaining'}},authorize)).toThrow(/没有需要/);
    expect(authorize).not.toHaveBeenCalled();
    expect(db.directorStatus(id).status).toBe('idle');
  });
});
