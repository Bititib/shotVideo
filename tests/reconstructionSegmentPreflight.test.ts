import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { modelSeconds } from '../shared/segmentGeneration.mjs';
import { db, sqlite } from '../server/db/index.js';
import { modelPricing, models, tiers, users } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';
import reconstruction from '../server/routes/videoReconstruction.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/config/env.js', () => ({env:{JWT_SECRET:'test-reconstruction-only',NODE_ENV:'test'}}));
const fixture=vi.hoisted(()=>({store:null as any, execute:null as any, tick:vi.fn(async()=>{}), publish:vi.fn()}));
vi.mock('../server/reconstruction-demo/store.mjs',async actual=>{
  const mod=await actual<any>();
  return {...mod,createStore:(_:string,opts:any)=>fixture.store=mod.createStore(
    fs.mkdtempSync(path.join(os.tmpdir(),'segment-preflight-')),opts)};
});
vi.mock('../server/reconstruction-demo/worker.mjs',async actual=>({
  ...await actual<any>(),createWorker:(_:unknown,options:any)=>{
    fixture.execute=options.externalExecutor;
    return {start:()=>{},tick:fixture.tick};
  },
}));
vi.mock('../server/services/publicReferenceService.js',async actual=>({
  ...await actual<any>(), publishReferenceBytes:fixture.publish, publishReferenceUrl:fixture.publish,
}));

const app=express();
app.use(express.json());
app.use('/demo',reconstruction);
const server=createServer(app);
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/demo';
const localFetch=globalThis.fetch;
const external=vi.fn(async()=>{throw Error('no network in preflight');});
function request(url:string,body?:any,owner=1){
  return localFetch(base+url,{method:body?'POST':'GET',headers:{
    'Content-Type':'application/json',Authorization:'Bearer '+jwt.sign({userId:owner},'test-reconstruction-only'),
  },body:JSON.stringify(body)});
}
const model='storyboard-multi';
const limits={...defaultRoutingLimits(),maxImages:10,resolutions:['720p','1080p']};
const route=(channelId:number,seconds:number,resolution:string,maxImages:number)=>({
  id:'private-route-'+channelId,channelId,executionModel:model,upstreamModel:'private-id-'+channelId,
  enabled:true,limits:{...limits,resolutions:[resolution],maxImages,duration:{mode:'fixed',min:seconds,max:seconds,values:[],step:1}},
  priority:channelId,costUnit:'per_call',cost:0.025,resolutionCosts:{},
});
const spec={modelId:model,kind:'video',enabled:true,aliases:[],limits,routes:[
  route(1,10,'720p',1),route(2,15,'720p',4),route(3,20,'1080p',8),route(4,30,'1080p',10),
]};
const channels=spec.routes.slice(0,3).map(r=>({id:r.channelId,type:'openai',supportedModels:[model],
  priority:1,apiKey:'private-key',baseUrl:'https://example.invalid'}));
let project:string, pathToVideo:string, payload:any, png:string;
beforeEach(async()=>{
  vi.clearAllMocks();
  vi.stubGlobal('fetch',external);
  vi.spyOn(ChannelService,'getActiveChannels').mockReturnValue(channels as any);
  sqlite.exec('DELETE FROM settings; DELETE FROM users; DELETE FROM models; DELETE FROM tiers; DELETE FROM model_pricing; DELETE FROM user_model_pricing; DELETE FROM user_model_access');
  db.insert(tiers).values({id:1,name:'test',displayName:'test'}).run();
  for(const id of [1,2])db.insert(users).values({id,username:'u'+id,email:id+'@example.invalid',passwordHash:'test',balance:10,tierId:1}).run();
  db.insert(models).values({id:20,modelId:model,displayName:'测试多图',capabilities:'["video"]'}).run();
  db.insert(modelPricing).values({modelPattern:model,billingType:'per_second',inputPrice:1}).run();
  sqlite.prepare("INSERT INTO user_model_pricing(user_id,model_id,billing_type,input_price,output_price,extra_params,updated_by) VALUES(1,20,'per_second',0.2,0,'{}',1)").run();
  sqlite.prepare("INSERT INTO settings(key,value) VALUES('model_specification_routes_v1',?)").run(JSON.stringify([spec]));
  const store=fixture.store;
  project=store.create('测试项目','',{userId:1});
  const characters=[{id:'a',kind:'person',name:'陈叔',appearance:'蓝衣'},{id:'b',kind:'scene',name:'画室',appearance:'逆光'}];
  const shots=[{id:'01',start:0,end:4,characters:['a','b']},{id:'02',start:4,end:9,characters:['a']}];
  const plan={title:'测试项目',delivery:true,deliveryVersion:1,duration:9,shots,characters,assetSchema:1};
  store.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify(plan),project);
  const parts=[{title:'画室',start:0,end:9,target:9,first:1,last:2,locked:true,text:'画室内，陈叔拿起画笔，转身望向窗外。'}];
  store.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,?,?)').run(project,1,JSON.stringify({shots,parts,characters,version:1}));
  for (const role of characters) {
    const taskId=randomUUID();
    png=path.join(store.root,project,taskId+'.png');
    await sharp({create:{width:320,height:480,channels:3,background:role.id==='a'?'blue':'white'}}).png().toFile(png);
    store.attachReference(project,role.id,{taskId,imageHash:role.id,version:store.referenceVersion(store.project(project),role.id)});
  }
  const part=store.project(project).segments[0];
  pathToVideo='/projects/'+project+'/video/'+part.id;
  payload={segment:true,model,resolution:'720p',signature:part.signature,count:1,requestKey:randomUUID()};
});
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllGlobals();
  expect(external).not.toHaveBeenCalled();
  expect(fixture.publish).not.toHaveBeenCalled();
  expect(sqlite.prepare('SELECT balance FROM users WHERE id=1').get()).toMatchObject({balance:10});
  expect(sqlite.prepare('SELECT COUNT(*) AS total FROM contents').get()).toMatchObject({total:0});
});
afterAll(()=>{
  server.close();fixture.store.sql.close();
  fs.rmSync(fixture.store.root,{recursive:true,force:true});
});

describe('真实模型分段本地预检',()=>{
  it('只展示符合启用线路的组合，使用本人完整多图、时长和报价，不创建任务',async()=>{
    const list=await (await request('/generation-models')).json();
    const selection=list.segments.find((m:any)=>m.id===model);
    expect(JSON.stringify(selection)).not.toMatch(/private-|channelId|upstreamModel|resolutionCosts/);
    expect(selection.segmentLimits.routes).toHaveLength(3);
    expect(selection.allowedSeconds).toEqual([10,15,20]);
    const segment=fixture.store.project(project).segments[0];
    expect(modelSeconds(selection,'9:16','720p',segment)).toEqual([15]);
    expect(modelSeconds(selection,'9:16','1080p',segment)).toEqual([20]);
    const response=await request(pathToVideo+'/quote',payload);
    const result=await response.json();
    expect(response.status,JSON.stringify(result)).toBe(200);
    expect(result).toMatchObject({cost:3,input:{duration:15,segment:true,target:9}});
    expect(JSON.stringify(result)).not.toContain('base64');
    expect(fixture.store.project(project).taskCount).toBe(2);
    expect(fixture.tick).not.toHaveBeenCalled();
  });
  it('旧版模型沿用已注册的实际规格，并在唯一渠道停用后阻止生成',async()=>{
    const legacy='Minimax-H3-768p-933-10s-15s';
    db.insert(models).values({id:21,modelId:legacy,displayName:'旧版',capabilities:'["video"]'}).run();
    db.insert(modelPricing).values({modelPattern:legacy,billingType:'per_second',inputPrice:1}).run();
    const options={...payload,model:legacy,resolution:'768p'};
    vi.mocked(ChannelService.getActiveChannels).mockReturnValue([{...channels[0],supportedModels:[legacy]}] as any);
    const quote=await request(pathToVideo+'/quote',options);
    const result=await quote.json();
    expect(quote.status,JSON.stringify(result)).toBe(200);
    expect(result.input).toMatchObject({allowedSeconds:[10,15],duration:10,resolution:'768p'});
    vi.mocked(ChannelService.getActiveChannels).mockReturnValue([]);
    const list=await (await request('/generation-models')).json();
    expect(list.segments.find((m:any)=>m.id===legacy).allowedSeconds).toEqual([]);
    const response=await request(pathToVideo+'/generate',options);
    expect(response.status).toBe(422);
    expect(fixture.tick).not.toHaveBeenCalled();
  });
  it('本地检查图片可读性，防止已失效的参考图进入队列',async()=>{
    fs.writeFileSync(png,'broken-local-file');
    for(const action of ['quote','generate']){
      const response=await request(pathToVideo+'/'+action,payload);
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatch(/参考图/);
    }
    expect(fixture.tick).not.toHaveBeenCalled();
  });
  it('拒绝越权访问以及用户无权选择的自动复刻视频模型',async()=>{
    expect((await request(pathToVideo+'/quote',payload,2)).status).toBe(403);
    sqlite.prepare("INSERT INTO user_model_access(user_id,model_id,access_mode) VALUES(1,20,'deny')").run();
    expect((await request(pathToVideo+'/quote',payload)).status).toBe(403);
    const denied=await request('/projects/'+project+'/analysis/main/generate',{production:{segment:true,video:model}});
    expect(denied.status).toBe(422);
    expect((await denied.json()).error).toMatch(/模型/);
    expect(fixture.tick).not.toHaveBeenCalled();
  });
  it('价格变化在创建任务前拦截，确认价保存在本地任务里',async()=>{
    const stale=await request(pathToVideo+'/generate',{...payload,expectedCost:2});
    expect(stale.status).toBe(409);
    expect(fixture.tick).not.toHaveBeenCalled();
    const response=await request(pathToVideo+'/generate',{...payload,expectedCost:3});
    const result=await response.json();
    expect(response.status,JSON.stringify(result)).toBe(200);
    expect(result.assets.video['part-01'].input).toMatchObject({duration:15,expectedCost:3});
    expect(fixture.tick).toHaveBeenCalledTimes(1);
    sqlite.prepare('UPDATE user_model_pricing SET input_price=0.3 WHERE user_id=1 AND model_id=20').run();
    const task=fixture.store.latest(project,'video','part-01');
    await expect(fixture.execute({task,input:JSON.parse(task.input),state:fixture.store.project(project)}))
      .rejects.toMatchObject({status:409});
    expect(JSON.parse(fixture.store.latest(project,'video','part-01').input)).not.toHaveProperty('dispatchStarted');
  });
});