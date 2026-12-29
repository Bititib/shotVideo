import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { restartedDirectorEnvelope } from '../server/reconstruction-demo/director-recovery.mjs';
import { previewGemini } from '../server/reconstruction-demo/preview-gemini.mjs';
import { requestPrecisionAnalysis } from '../server/services/precisionAnalysis.js';
import { sqlite,db as ledger } from '../server/db/index.js';
import { users,tiers,models,modelPricing } from '../server/db/schema.js';

const transport=vi.hoisted(()=>({
  channel:{type:'gemini',baseUrl:'https://example.invalid',apiKey:'fixture-secret'},
}));
vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/aiService.js',()=>({
  withGeminiKeyFailover:(_:unknown,execute:Function)=>execute(transport.channel),
}));
vi.mock('../server/services/reconstructionTextAnalysisService.js',()=>({
  findActiveTextChannelsForModel:()=>[transport.channel],
}));
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.clearAllMocks()});
const context={input:{modelId:'gemini-auto',automatic:true,director:{quality:true}},state:{userId:8},task:{id:'task',project:'project'}};
const phase='导演补写-01-01-1-1';
const message='No healthy account (session expired, cookie refresh required)';
const expired='Generation timed out after 60.0s (budget 60s): Failed to perform, curl: (28) Operation timed out after 60000 milliseconds with 2511 bytes received. See *** first for more details.';
const unavailable=()=>Response.json({detail:{error:{message,type:'server_error'}}},{status:503});
const rejection={message:'HTTP 503: Gemini rejected the request inside a 200 body (BardErrorInfo codes [8, 1095], category=unknown); usual causes: session expired, rate limit, context too long, or CAPTCHA',type:'server_error'};
const rejected=(delay='75')=>Response.json({error:rejection},{status:503,headers:{'retry-after':delay}});
const v4={...context,input:{...context.input,director:{quality:true,integrityRevision:4}}};
const reply=(text='')=>Response.json({candidates:[{content:{parts:[{text}]},finishReason:'STOP'}],
  usageMetadata:{promptTokenCount:45,candidatesTokenCount:0,totalTokenCount:45}});
const config={baseUrl:transport.channel.baseUrl,key:transport.channel.apiKey};

describe('quality mode receipt handling',()=>{
  it('defers an exact v4 text rejection with Retry-After on the same local channel',async()=>{
    const fetchFn=vi.fn().mockResolvedValueOnce(rejected()).mockResolvedValueOnce(reply('{"ok":true}'));
    const sleep=vi.fn(async(_ms:number)=>{}),onDeferred=vi.fn();
    const api=previewGemini({...config,fetchFn,sleep});
    await expect(api.requestModel(v4,{phase,prompt:'test',onDeferred},vi.fn())).resolves.toEqual('{"ok":true}');
    expect(onDeferred).toHaveBeenCalledTimes(1);
    expect(onDeferred).toHaveBeenCalledWith(expect.objectContaining({rejected:true,attempt:1,reason:'HTTP 503 · '+rejection.message}));
    expect(sleep.mock.calls[0][0]).toBeGreaterThan(74000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const sends=fetchFn.mock.calls.map(([url,init])=>[String(url),init.body,init.headers]);
    expect(sends[1]).toEqual(sends[0]);
  });
  it('shares the remaining recovery budget with no-account holds and preserves the refusal kind',async()=>{
    const fetchFn=vi.fn().mockResolvedValueOnce(rejected()).mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(rejected());
    const onDeferred=vi.fn(),api=previewGemini({...config,fetchFn,sleep:async()=>{}});
    const deferred={attempt:3,resumeAt:0,reason:'connection',connect:true};
    await expect(api.requestModel(v4,{phase,prompt:'test',onDeferred,deferred},vi.fn())).rejects.toMatchObject({confirmedRejection:true,httpStatus:503});
    expect(onDeferred.mock.calls.map(([h])=>[h.attempt,h.rejected,h.connect])).toEqual([[4,true,undefined],[5,undefined,undefined]]);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
  it.each(['181','invalid'])('does not shorten or ignore an unsupported Retry-After value %s',async delay=>{
    const fetchFn=vi.fn(async()=>rejected(delay)),onDeferred=vi.fn();
    const api=previewGemini({...config,fetchFn,sleep:async()=>{}});
    await expect(api.requestModel(v4,{phase,prompt:'test',onDeferred},vi.fn())).rejects.toMatchObject({confirmedRejection:true});
    expect(onDeferred).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it.each([
    [503,{detail:{error:rejection}}],
    [503,{error:rejection,usageMetadata:{}}],
    [503,{error:rejection,task_id:'pending'}],
    [503,{error:rejection,candidates:[]}],
    [503,{error:{...rejection,id:'pending'}}],
    [503,{error:{...rejection,usage:null}}],
    [503,{error:{...rejection,message:rejection.message.replace('1095','1096')}}],
    [503,{error:{...rejection,message:rejection.message+' '}}],
    [503,{error:{...rejection,type:'accepted'}}],
    [503,{error:{...rejection,type:''}}],
    [503,{error:{message:rejection.message}}],
    [504,{error:rejection}],
    [200,{error:rejection}],
  ] as const)('keeps unconfirmed Gemini2API responses unresolved (%#)',async(status,data)=>{
    const fetchFn=vi.fn(async()=>Response.json(data,{status})),onDeferred=vi.fn();
    const api=previewGemini({...config,fetchFn,sleep:async()=>{}});
    await expect(api.requestModel(v4,{phase,prompt:'test',onDeferred},vi.fn())).rejects.toMatchObject({confirmedRejection:false});
    expect(onDeferred).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it.each([
    [3,phase,[],[]],[4,'剧情窗口-01',[],[]],[4,phase,['data:image/jpeg;base64,AAAA'],[]],[4,phase,[],[{}]],
  ] as const)('does not broaden the new rejection rule to older jobs or media (%#)',async(revision,name,images,references)=>{
    const job={...context,input:{...context.input,director:{quality:true,integrityRevision:revision,images:references}}};
    const fetchFn=vi.fn(async()=>rejected()),onDeferred=vi.fn();
    const api=previewGemini({...config,fetchFn,sleep:async()=>{}});
    await expect(api.requestModel(job,{phase:name,prompt:'test',images,onDeferred},vi.fn())).rejects.toMatchObject({confirmedRejection:false});
    expect(onDeferred).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{syscall:'connect',code:'ETIMEDOUT'},true],
    [{code:'UND_ERR_CONNECT_TIMEOUT',name:'ConnectTimeoutError'},true],
    [{syscall:'getaddrinfo',code:'EAI_AGAIN'},true],
    [{syscall:'read',code:'ETIMEDOUT'},false],
    [{code:'ECONNRESET'},false],
    [{code:'UND_ERR_HEADERS_TIMEOUT'},false],
  ] as const)('reruns pre-connect failures only, never an ambiguous timeout (%s)',async(cause,retry)=>{
    const fetchFn=vi.fn().mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'),{cause})).mockResolvedValueOnce(reply('{"ok":true}'));
    const api=previewGemini({...config,fetchFn,sleep:async()=>{}});
    const onDeferred=vi.fn();
    const result=api.requestModel({...context,input:{...context.input,director:{quality:true,integrityRevision:3}}},
      {prompt:'test',phase,onDeferred},vi.fn());
    if(retry)await expect(result).resolves.toContain('"ok"');
    else await expect(result).rejects.toThrow('fetch failed');
    expect(onDeferred).toHaveBeenCalledTimes(retry?1:0);
    expect(fetchFn).toHaveBeenCalledTimes(retry?2:1);
  });
  it('uses only a complete restarted director response, never merged drafts or two complete answers',()=>{
    const finished={visual:'站台',continuity:'车门关上',shots:[{id:'02'}]};
    const first='{"visual":"旧构图","shots":[{"id":"01","description":"还没写完';
    const tail=JSON.stringify(finished);
    expect(restartedDirectorEnvelope(first+'\n'+tail)).toEqual(finished);
    for(const bad of [first+tail.slice(0,-2),tail+tail,'说明'+first+tail,first+tail+'注',first+'{"visual":"站台"}',first+first+tail]){
      expect(restartedDirectorEnvelope(bad)).toBeNull();
    }
  });
  it.each(['全片统筹-01','改编台词-01',phase,'导演编排-01-01','导演审校-02-01-复核'])('requests one native envelope for %s',async name=>{
    const fetchFn=vi.fn().mockResolvedValueOnce(reply());
    const api=previewGemini({...config,fetchFn});
    const mark=vi.fn();
    const data=await api.requestModel(context,{prompt:'test',phase:name},mark);
    expect(JSON.parse(data)).toEqual({emptyResponse:true,finishReason:'STOP'});
    expect(fetchFn.mock.calls[0][0].pathname).toBe('/v1beta/models/gemini-auto:generateContent');
    expect(JSON.parse(fetchFn.mock.calls[0][1].body).generationConfig.maxOutputTokens).toBe(16384);
    expect(mark).toHaveBeenCalledTimes(1);
  });
  it.each([
    [503,{detail:{error:{message}},task_id:'task'}],
    [503,{detail:{error:{message}},usageMetadata:{}}],
    [503,{error:{message,taskId:'task'}}],
    [503,{error:{message,status:'ACCEPTED'}}],
    [503,{error:{message:'unknown'}}],
    [504,{error:{message}}],
  ] as const)('never resubmits an ambiguous %i',async(status,data)=>{
    const fetchFn=vi.fn().mockResolvedValueOnce(Response.json(data,{status}));
    const api=previewGemini({...config,fetchFn});
    const onDeferred=vi.fn();
    await expect(api.requestModel(context,{prompt:'test',phase,onDeferred},vi.fn())).rejects.toMatchObject({confirmedRejection:false});
    expect(onDeferred).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('shares the five recovery slots across connection failures, no-account refusals and restart',async()=>{
    const fetchFn=vi.fn().mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'),{
      cause:{code:'ECONNREFUSED',syscall:'connect'},
    })).mockImplementation(async()=>unavailable());
    const job={...context,input:{...context.input,director:{quality:true,integrityRevision:3}}};
    const onDeferred=vi.fn(),mark=vi.fn();
    const crash=previewGemini({...config,fetchFn,sleep:async()=>{throw Error('stopped before sending')}});
    const request={prompt:'test',phase:'场记合稿-01-01',onDeferred};
    await expect(crash.requestModel(job,request,mark)).rejects.toThrow('stopped before sending');
    const deferred=onDeferred.mock.calls[0][0];
    expect(deferred).toMatchObject({attempt:1,connect:true});
    const resume=previewGemini({...config,fetchFn,sleep:async()=>{}});
    await expect(resume.requestModel(job,{...request,deferred},mark)).rejects.toMatchObject({confirmedRejection:true});
    expect(onDeferred.mock.calls.map(c=>c[0].attempt)).toEqual([1,2,3,4,5]);
    expect(fetchFn).toHaveBeenCalledTimes(6);
    expect(mark).toHaveBeenCalledTimes(6);
  });
  it('limits recovery to three verified no-account refusals',async()=>{
    const fetchFn=vi.fn(async()=>unavailable()), sleep=vi.fn(async()=>{});
    const api=previewGemini({...config,fetchFn,sleep});
    const onDeferred=vi.fn();
    await expect(api.requestModel(context,{prompt:'test',phase,onDeferred},vi.fn())).rejects.toMatchObject({confirmedRejection:true});
    expect(onDeferred.mock.calls.map(c=>c[0].attempt)).toEqual([1,2,3]);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
  it('waits for the provider before claiming a refused step, then reads the result once',async()=>{
    const refused=unavailable();
    refused.headers.set('retry-after','75');
    const fetchFn=vi.fn().mockResolvedValueOnce(refused).mockResolvedValueOnce(reply('{"checked":[]}'));
    const sleep=vi.fn(async()=>{});
    const api=previewGemini({...config,fetchFn,sleep});
    const data=await api.requestModel(context,{prompt:'test',phase,onDeferred:vi.fn()},vi.fn());
    expect(JSON.parse(data)).toEqual({checked:[]});
    expect(sleep.mock.calls[0][0]).toBeGreaterThan(74000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

function queued(){
  const dir=mkdtempSync(join(tmpdir(),'director-recovery-'));
  const db=createStore(dir);
  db.configureModels(()=>({text:[{id:'gemini-auto',name:previewGemini(config).name,real:true}]}));
  const id=db.create('测试','',{userId:8});
  const shot={id:'01',start:0,end:2,characters:[],action:'打开车门',utteranceIds:[]};
  const part={first:1,last:1,title:'上车',start:0,end:2,target:2,lines:[],risks:[],bindings:'',
    timeline:[{id:'01',sourceId:'01',start:0,end:2}],text:'原始分析',sourceOnly:true};
  const doc={shots:[shot],lines:[],characters:[],settings:{aspectRatio:'9:16',limit:30},
    version:1,mode:'website',workflow:'analysis',parts:[part],stages:[]};
  db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
  db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...doc,delivery:true}),id);
  const task=db.enqueueDirector(id,{requestKey:'test-director-recovery',version:1,analysisModel:'gemini-auto',director:{quality:true}},()=>{});
  const run=async(requestModel:Function)=>{
    const worker=createWorker(db,{requestModel});
    try{worker.start();await worker.idle();}finally{worker.stop()}
  };
  return {run,db,id,task,close(){db.sql.close();rmSync(dir,{recursive:true,force:true})}};
}
describe('persistent recovery through the user queue',()=>{
  it('leaves exhausted local attempts resumable, without making a new delivery or repeating the plan',async()=>{
    const {db,run,task,id,close}=queued();
    try{
      const plan=JSON.stringify({continuity:'开车离开',scenes:['上车']});
      const fetchFn=vi.fn().mockResolvedValueOnce(reply(plan)).mockImplementation(async()=>unavailable());
      const api=previewGemini({...config,fetchFn,sleep:async()=>{}});
      await run(api.requestModel);
      expect(fetchFn).toHaveBeenCalledTimes(7);
      expect(db.directorStatus(id)).toMatchObject({version:1,status:'failed',error:expect.stringContaining('自动重试上限')});
      expect(db.sql.prepare('SELECT version FROM delivery_versions').all()).toHaveLength(1);
      expect(db.sql.prepare("SELECT phase FROM precision_steps WHERE status='deferred'").get().phase).toBe('导演编排-01-01');
      await run(api.requestModel);
      expect(fetchFn).toHaveBeenCalledTimes(7);
      const next=db.enqueueDirector(id,{resume:task.id},()=>{});
      expect(next.id).toBe(task.id);
      const second=vi.fn(async()=>unavailable());
      await run(previewGemini({...config,fetchFn:second,sleep:async()=>{}}).requestModel);
      expect(second).toHaveBeenCalledTimes(1);
      expect((second.mock.calls as any)[0][1].body).toBe(fetchFn.mock.calls[1][1].body);
      expect(db.sql.prepare("SELECT result FROM precision_steps WHERE phase='全片统筹-01'").get().result).toBe(plan);
    }finally{close()}
  });
  it.each(['local','production','unresolved','other','received','ledger'])('only a single refused local planning request can release the project (%s)',scenario=>{
    const {db,task,id,close}=queued();
    try{
      if(scenario!=='production')db.configureModels(()=>({text:[{id:'gemini-auto',name:previewGemini(config).name,real:true,billingType:'local-provider'}]}));
      const reason='模型明确拒绝 全片统筹-01 HTTP 503 · Gemini2API HTTP 503 · '+(scenario==='other'?'unknown':rejection.message);
      db.sql.prepare("UPDATE tasks SET status='result_error',error=? WHERE id=?").run(reason,task.id);
      const add=db.sql.prepare('INSERT INTO precision_steps VALUES(?,?,?,?)');
      add.run(task.id,'全片统筹-01','rejected',reason);
      if(scenario==='received'||scenario==='unresolved')add.run(task.id,'全片统筹-02',scenario==='received'?'received':'sending',null);
      if(scenario==='ledger')db.sql.prepare("UPDATE tasks SET input=json_set(input,'$.dispatchStarted',1) WHERE id=?").run(task.id);
      const resubmit=()=>db.enqueueDirector(id,{requestKey:'retry-after-first-rejection',version:1,analysisModel:'gemini-auto',director:{quality:true}},()=>{});
      expect(!!db.directorStatus(id).initialRefusal).toBe(scenario==='local');
      if(scenario==='local')expect(resubmit().id).not.toBe(task.id);
      else expect(resubmit).toThrow('禁止重复提交');
      expect(db.sql.prepare("SELECT status,result FROM precision_steps WHERE task=? AND phase='全片统筹-01'").get(task.id)).toEqual({status:'rejected',result:reason});
    }finally{close()}
  });
  it.each(['ok','changed','other','partial','production','ambiguous'])('restores only an untouched local source checkpoint after precise gateway timeout (%s)',async scenario=>{
    const {run,task,db,id,close}=queued();
    try{
      const phase='改编台词-01-1';
      const error=phase+' 受理或结算待核实，暂停后续付费请求 · Gemini2API HTTP 504 · '+(scenario==='ambiguous'?'unknown':expired);
      db.sql.prepare("UPDATE tasks SET status='needs_review',error=?,input=json_set(input,'$.director.adaptDialogue',json('true')) WHERE id=?").run(error,task.id);
      const v1=JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions').get().body);
      v1.parts[0].writing={};
      v1.parts[0].lines=['U01'];
      v1.lines=[{id:'U01',shotIds:['01'],start:0,end:2,speaker:'司机',text:'开车'}];
      db.sql.prepare('UPDATE delivery_versions SET body=?').run(JSON.stringify(v1));
      const plan={continuity:'司机在车外',scenes:['打开车门']};
      const v2={...structuredClone(v1),version:2,workflow:'adapt',directorPlan:plan};
      if(scenario==='changed')v2.parts[0].text='手动编辑';
      db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,2,?)').run(id,JSON.stringify(v2));
      db.sql.prepare("INSERT INTO precision_steps VALUES(?,?,'received',?)").run(task.id,'全片统筹-01',JSON.stringify(plan));
      db.sql.prepare("INSERT INTO precision_steps VALUES(?,?,'sending',?)").run(task.id,phase,scenario==='partial'?'prefix':null);
      if(scenario==='other')db.sql.prepare("INSERT INTO precision_steps VALUES(?,?,'sending',NULL)").run(task.id,'改编台词-02-1');
      const fetchFn=vi.fn(async()=>Response.json({error:{message:expired,type:'timeout_error'}},{status:504}));
      const provider=previewGemini({...config,fetchFn});
      await run(scenario==='production'?requestPrecisionAnalysis:provider.requestModel);
      const current=db.sql.prepare('SELECT status,input FROM tasks WHERE id=?').get(task.id);
      const record=db.sql.prepare('SELECT status,result FROM precision_steps WHERE phase=?').get(phase);
      if(scenario==='ok'){
        expect(JSON.parse(current.input)).toMatchObject({version:1,recoveryVersion:2});
        expect(record).toMatchObject({status:'isolated',result:error});
        expect(db.sql.prepare("SELECT phase FROM precision_steps WHERE phase LIKE '导演编排-%' AND status='isolated'").get().phase).toBe('导演编排-01-01');
        expect(db.sql.prepare("SELECT COUNT(*) n FROM precision_steps WHERE phase LIKE '改编台词-%'").get().n).toBe(1);
        await run(provider.requestModel);
        expect(fetchFn).toHaveBeenCalledTimes(1);
      }else{
        expect(current.status).toBe('needs_review');
        expect(record.status).toBe('sending');
        expect(fetchFn).not.toHaveBeenCalled();
      }
    }finally{close()}
  });
  it.each([false,true])('claims the same deferred step on restart and stops after an unknown submission (explicit rejection %s)',async explicit=>{
    const {run,task,db,id,close}=queued();
    try{
      const row=()=>db.sql.prepare('SELECT * FROM precision_steps WHERE task=?').get(task.id);
      const crash=vi.fn(async()=>{throw Error('stop before dispatch')});
      const refuse=vi.fn(async()=>explicit?rejected():unavailable());
      await run(previewGemini({...config,fetchFn:refuse,sleep:crash}).requestModel);
      expect(row().status).toBe('deferred');
      expect(JSON.parse(row().result).attempt).toBe(1);
      expect(JSON.parse(row().result).rejected).toBe(explicit?true:undefined);
      expect(refuse).toHaveBeenCalledTimes(1);
      const resume=()=>db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(task.id);
      resume();
      const unknown=vi.fn(async()=>Response.json({error:{message:'unknown'}},{status:504}));
      const provider=previewGemini({...config,fetchFn:unknown,sleep:async()=>{}});
      await run(provider.requestModel);
      expect(row().status).toBe('sending');
      expect(db.directorStatus(id).status).toBe('needs_review');
      resume();
      await run(provider.requestModel);
      expect(unknown).toHaveBeenCalledTimes(1);
      expect(db.directorStatus(id).status).toBe('needs_review');
    }finally{close()}
  });
  it('bounds local retries before mark and never retries a local fault after mark',async()=>{
    for(const submitted of [false,true]){
      const {run,db,id,close}=queued();
      try{
        const fault=vi.fn(async(_ctx:unknown,_request:unknown,mark:()=>void)=>{
          if(submitted)mark();
          throw Object.assign(Error('local busy'),{code:'EBUSY'});
        });
        await run(fault);
        expect(fault).toHaveBeenCalledTimes(submitted?1:3);
        expect(db.directorStatus(id).status).toBe(submitted?'needs_review':'failed');
      }finally{close()}
    }
  });
});

describe('production ledger with an isolated queue',()=>{
  const wallet=()=> (sqlite.prepare('SELECT balance FROM users WHERE id=8').get() as any).balance;
  const reservations=()=>sqlite.prepare('SELECT state,actual FROM billing_reservations ORDER BY rowid').all();
  beforeEach(()=>{
    vi.stubEnv('RECON_GEMINI_STREAM_ORIGINS','');
    sqlite.exec('DELETE FROM users;DELETE FROM tiers;DELETE FROM models;DELETE FROM model_pricing;DROP TABLE IF EXISTS billing_reservations;DROP TABLE IF EXISTS reconstruction_text_reservations;');
    ledger.insert(tiers).values({id:1,name:'test',displayName:'test'}).run();
    ledger.insert(users).values({id:8,username:'u8',email:'u8@example.invalid',passwordHash:'test',balance:10,tierId:1}).run();
    ledger.insert(models).values({id:1,modelId:'gemini-auto',displayName:'Gemini',capabilities:'["text"]'}).run();
    ledger.insert(modelPricing).values({modelPattern:'gemini-auto',billingType:'per_token',inputPrice:100,outputPrice:200}).run();
  });
  it('charges only reported prompt tokens once on a completed empty STOP',async()=>{
    const fetchFn=vi.fn().mockResolvedValueOnce(reply());
    vi.stubGlobal('fetch',fetchFn);
    const data=await requestPrecisionAnalysis(context,{prompt:'test',phase},()=>{});
    expect(JSON.parse(data)).toEqual({emptyResponse:true,finishReason:'STOP'});
    expect(reservations()).toEqual([{state:'settled',actual:0.0045}]);
    expect(wallet()).toBeCloseTo(9.9955,5);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it.each([401,503,504])('restores a completed planning step and handles HTTP %i once',async status=>{
    const {run,db,id,task,close}=queued();
    try{
      const previous=JSON.stringify({continuity:'司机在车外',scenes:['打开车门']});
      db.sql.prepare("INSERT INTO precision_steps VALUES(?,?,'received',?)").run(task.id,'全片统筹-01',previous);
      db.sql.prepare("UPDATE tasks SET status='running' WHERE id=?").run(task.id);
      const fetchFn=vi.fn().mockResolvedValueOnce(status===503?rejected():Response.json({error:{message:'private fixture-secret'}},{status}));
      vi.stubGlobal('fetch',fetchFn);
      await run(requestPrecisionAnalysis);
      const result=db.directorStatus(id);
      expect(result.status).toBe(status===401?'result_error':'needs_review');
      expect(result.error).not.toContain('fixture-secret');
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetchFn.mock.calls[0][1].body).contents[0].parts[0].text).toContain('司机在车外');
      expect(reservations()).toEqual([{state:status===401?'refunded':'review',actual:status===401?0:null}]);
      expect(wallet()).toBeCloseTo(status===401?10:7.2,5);
      await run(requestPrecisionAnalysis);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(reservations()).toHaveLength(1);
    }finally{close()}
  });
});
