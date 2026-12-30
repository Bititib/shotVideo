import { videoBody } from '../client/src/api/videoUpload.js';
import { videoJsonStream } from '../server/services/videoJsonStream.js';
import { execFileSync } from 'node:child_process';
import { ChannelService } from '../server/services/channelService.js';
import { analyzeVideoWithWebsiteTextModel } from '../server/services/reconstructionTextAnalysisService.js';
import { beforeEach, describe, it, expect, vi, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import express from 'express';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/config/env.js', () => ({ env: { JWT_SECRET: 'test-only-key', NODE_ENV:'test' } }));
const mocks = vi.hoisted(() => ({ store: null as any }));
vi.mock('../server/reconstruction-demo/store.mjs', async importActual => {
  const mod = await importActual<any>();
  return { ...mod, createStore: (_root: string, options: any) => mocks.store = mod.createStore(fs.mkdtempSync(path.join(os.tmpdir(), 'recon-check-')), options) };
});
import { sqlite, db } from '../server/db/index.js';
import { users, tiers, models, modelPricing } from '../server/db/schema.js';
import { runWithTextModelBilling } from '../server/services/reconstructionBilling.js';
import { PricingService } from '../server/services/pricingService.js';
import { authMiddleware } from '../server/middleware/auth.js';
import uploads, { sourceVideo } from '../server/routes/videoUploads.js';
import { MAX_SOURCE_VIDEO_BYTES, VIDEO_CHUNK_BYTES } from '../shared/videoUpload.js';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import reconstruction from '../server/routes/videoReconstruction.js';

const app = express();
app.use(express.json());
app.use('/demo', reconstruction);
app.use('/api/video-reconstruction', reconstruction);
app.use('/uploads', uploads);
app.post('/consume', authMiddleware, sourceVideo, (req,res) => res.json({ size: req.file!.size, tail: fs.readFileSync(req.file!.path,'utf8').slice(-3) }));
app.use((err:any, req:any, res:any, next:any) => res.status(err.status || 500).json({error:err.message}));
const server = createServer(app);
await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
const token = (userId:number) => jwt.sign({userId},'test-only-key');
const auth = (userId:number) => ({Authorization:'Bearer '+token(userId)});
const post = (url:string, body:any,userId=1) => fetch(origin+url,{method:'POST', headers:{...auth(userId),'Content-Type':'application/json'},body:JSON.stringify(body)});
afterAll(async () => {
  server.close();
  mocks.store.sql.close();
  fs.rmSync(mocks.store.root,{recursive:true,force:true});
});
beforeEach(()=>{
  sqlite.exec('DELETE FROM users;DELETE FROM tiers;DELETE FROM models;DELETE FROM model_pricing;DELETE FROM user_model_pricing;DROP TABLE IF EXISTS billing_reservations;');
  db.insert(tiers).values({id:1,name:'test',displayName:'test'}).run();
  for(const id of [1,2]) db.insert(users).values({id,username:'u'+id,email:id+'@example.invalid',passwordHash:'test',balance:10,tierId:1}).run();
  db.insert(models).values({id:20,modelId:'sample-text',displayName:'Sample',capabilities:'["text"]'}).run();
  db.insert(modelPricing).values({modelPattern:'sample-text',billingType:'per_call',inputPrice:1}).run();
  sqlite.exec("INSERT INTO user_model_pricing(user_id,model_id,billing_type,input_price,output_price,extra_params,updated_by) VALUES(1,20,'per_call',0.3,0,'{}',1)");
});
const wallet = () => (sqlite.prepare('SELECT balance FROM users WHERE id=1').get() as any).balance;
const receipt = () => sqlite.prepare('SELECT amount,actual,state FROM billing_reservations').get();
describe('reconstruction isolation and real ledger',()=>{
  it.each(['complete','lost-image-receipt'])('runs standard source review through the authenticated website and Gemini queue (%s)',async mode=>{
    // Use the site's own router, worker, Gemini serializer and ledger. Only
    // the channel lookup and the external HTTP exchange are test doubles.
    const video=path.join(mocks.store.root,'website-'+mode+'.mp4');
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color=blue:size=128x128:rate=10:duration=2','-an',video]);
    sqlite.exec("UPDATE user_model_pricing SET billing_type='per_token',input_price=100,output_price=200");
    const channels=vi.spyOn(ChannelService,'findChannelsForModel').mockReturnValue([{
      type:'gemini',apiKey:'test',baseUrl:'https://gemini.invalid',modelMapping:{'sample-text':'gemini-website'},
    }] as any);
    const requests:{url:string;body:any}[]=[];
    const realFetch=globalThis.fetch;
    const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(url:any,init?:any)=>{
      if (String(url).startsWith(origin+'/'))return realFetch(url,init);
      const body=JSON.parse(init.body);
      requests.push({url:String(url),body});
      if(mode==='lost-image-receipt' && requests.length===2)throw Error('image response interrupted');
      const answers=[
        {speechStatus:'no_speech',characters:[{id:'A',name:'司机'}],shots:[{
          n:1,title:'留下地址',action:'司机手写地址',scene:'路口',characters:['A'],camera:'固定机位',shotSize:'近景',hand:'右手握笔',
        }]},
        {shots:[{id:'01',frameRefs:[1,2],evidence:'手指下有阴影',lighting:'左侧暖光',action:'不应覆盖首轮动作'}]},
        {identities:[]},
        {parts:[{lastShot:1,title:'写地址',cutReason:'停笔'}]},
        {synopsis:'司机留下地址',scenes:[{index:1,event:'写地址后停笔'}],checks:[{shotId:'01',reason:'核对手部遮挡'}]},
      ];
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(answers[requests.length-1])}]}}],
        usageMetadata:{promptTokenCount:120,candidatesTokenCount:50}});
    });
    try {
      const base='/api/video-reconstruction/projects/';
      const file=new FormData();
      file.append('file',new Blob([fs.readFileSync(video)],{type:'video/mp4'}),'fixture.mp4');
      file.append('operationId','website-upload-'+mode);
      file.append('staged','true');
      const upload=await fetch(origin+base+'upload',{method:'POST',body:file,headers:auth(1)});
      expect(upload.status).toBe(201);
      const project=await upload.json();
      expect(project.analysis).toBeNull();
      expect(requests).toHaveLength(0);
      expect(wallet()).toBe(10);
      const generate=()=>post(base+project.id+'/analysis/main/generate',{
        analysisModel:'sample-text',workflow:'analysis',storyWorkflow:true,automatic:true,language:'auto',goal:30,
        limit:60,depth:'standard',requestKey:'analysis-'+project.id,
      });
      const submitted=await generate();
      expect(submitted.status).toBe(200);
      const queued=await submitted.json();
      expect(queued.analysis.input).toMatchObject({mode:'website-text',pipeline:4,modelId:'sample-text',depth:'standard'});
      expect((await (await generate()).json()).taskId).toBe(queued.taskId);
      const success=mode==='complete';
      await vi.waitFor(async()=>{
        const state=await (await fetch(origin+base+project.id,{headers:auth(1)})).json();
        expect(state.analysis.status,state.analysis.error).toBe(success?'completed':'needs_review');
      },{timeout:12000});
      const snapshot=()=>mocks.store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=1').get(project.id).body;
      const original=snapshot();
      expect(JSON.parse(original).sourceQuality).toBeUndefined();
      const report=origin+base+project.id+'/delivery?source=1';
      expect((await fetch(report,{headers:auth(2)})).status).toBe(403);
      const doc=await (await fetch(report,{headers:auth(1)})).json();
      expect(doc.settings.depth).toBe('standard');
      expect(doc.sourceQuality).toMatchObject({total:1,reviewed:success?1:0,flagged:1});
      expect(doc.shots[0]).toMatchObject({action:'司机手写地址',hand:'右手握笔',hdReview:{status:success?'reviewed':'pending'}});
      if(success){
        expect(doc.shots[0].lighting).toBe('左侧暖光');
        expect(doc.sourceQuality.shots[0].reasons).toContain('核对手部遮挡');
        expect(doc.storyAnalysis.synopsis).toBe('司机留下地址');
        const framesUrl=origin+base+project.id+'/delivery/source-frames/';
        const before={balance:wallet(),calls:requests.length};
        expect((await fetch(framesUrl+'01')).status).toBe(401);
        expect((await fetch(framesUrl+'01',{headers:auth(2)})).status).toBe(403);
        expect((await fetch(framesUrl+'99',{headers:auth(1)})).status).toBe(404);
        const frames=await fetch(framesUrl+'01',{headers:auth(1)});
        expect(frames.status).toBe(200);
        expect(frames.headers.get('cache-control')).toContain('no-store');
        const evidence=await frames.json();
        expect(evidence.shotId).toBe('01');
        expect(evidence.frames).toHaveLength(3);
        for(const [i,frame] of [0,10,19].entries()){
          const sample=evidence.frames[i];
          expect(sample.frame).toBe(frame);
          expect(sample.time).toBeCloseTo(frame/10,5);
          expect(sample.cited).toBe(i<2);
          expect(sample.src).toMatch(/^data:image\/jpeg;base64,\/9j\//);
          expect(sample.src.split(',')[1]).toBe(requests[1].body.contents[0].parts[i].inlineData.data);
        }
        expect({balance:wallet(),calls:requests.length}).toEqual(before);
      }
      expect((await (await generate()).json()).taskId).toBe(queued.taskId);
      expect(snapshot()).toBe(original);
      const phases=['逐镜分析-01','高清复核-01',...(success?['人物归一-01','剧情窗口-01','全片连续性-01']:[])];
      expect(requests).toHaveLength(phases.length);
      for(const {url,body} of requests){
        expect(url).toBe('https://gemini.invalid/v1beta/models/gemini-website:generateContent');
        expect(body.generationConfig.responseMimeType).toBe('application/json');
      }
      const parts=requests.map(r=>r.body.contents[0].parts);
      const media=parts.map(p=>p.flatMap((v:any)=>v.inlineData?[v.inlineData.mimeType]:[]));
      expect(media[0]).toEqual(['video/mp4']);
      expect(parts[0].at(-1).text).toContain('专业逐镜记录');
      expect(media[1]).toEqual(Array(3).fill('image/jpeg'));
      expect(media.slice(2).flat()).toHaveLength(0);
      if(success)expect(parts.at(-1)[0].text).toContain('手指下有阴影');
      const receipts=mocks.store.sql.prepare('SELECT phase,status FROM precision_steps WHERE task=? ORDER BY rowid').all(queued.taskId);
      expect(receipts).toEqual(phases.map((phase,i)=>({phase,status:!success&&i===1?'sending':'received'})));
      const charges=sqlite.prepare("SELECT json_extract(context,'$.taskId') AS id,actual,state FROM billing_reservations ORDER BY rowid").all();
      expect(charges).toEqual(phases.map((phase,i)=>({id:queued.taskId+':'+phase,
        ...(!success&&i===1?{state:'review',actual:null}:{state:'settled',actual:0.022})})));
      expect(wallet()).toBeCloseTo(success?10-5*.022:10-.022-2.8,4);
    } finally { network.mockRestore();channels.mockRestore(); }
  },20000);
  it('uploads via the website queue, bills only logical model stages, versions edits and isolates downloads', async () => {
    const video=path.join(mocks.store.root,'automatic-upload.mp4');
    execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=128x128:rate=10:duration=2','-an',video]);
    const channels=vi.spyOn(ChannelService,'findChannelsForModel').mockReturnValue([
      {type:'openai',apiKey:'test',baseUrl:'https://example.invalid'}
    ] as any);
    const realFetch=globalThis.fetch;
    const writing={visual:'自然光',shots:[
      {id:'01',description:'50mm 平视中景，右侧窗户逆光，镜头轻推。',beats:[{end:1,action:'起身'}],sound:'椅子擦过地面'},
      {id:'02',description:'35mm 左侧机位，前景保留椅背，镜头停稳。',beats:[{end:2,action:'坐下'}],sound:'衣料摩擦'},
    ],continuity:'停在座位前'};
    const responses=[
      '{"shots":[',
      {characters:[],shots:[{start:0,end:1,title:'开头',action:'起身'},{start:1,end:2,title:'转身',action:'坐下'}],
        utterances:[{start:0,end:1,text:'画面字幕不能成为语音'}],screenText:[{start:0,end:1,text:'招牌'}]},
      {parts:[{firstShot:1,lastShot:2,title:'动作',cutReason:'动作落稳'}]},
      writing,{...writing,visual:'傍晚的窗光'},{checked:['01','02'],issues:[]},
    ];
    let calls=0;
    const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(url:any,init?:any)=>{
      if (String(url).startsWith(origin)) return realFetch(url,init);
      expect(String(url)).toBe('https://example.invalid/v1/chat/completions');
      const item=responses[calls++];
      if(calls===5){
        const parts=JSON.parse(init.body).messages[0].content;
        expect(parts.map((part:any)=>part.type)).toEqual(['text']);
        expect(parts[0].text).toContain('衣着改成黑色');
      }
      return Response.json({choices:[{message:{content:typeof item==='string'?item:JSON.stringify(item)}}],
        usage:{prompt_tokens:120,completion_tokens:50}});
    });
    const upload=async()=>{
      const data=new FormData();
      data.append('file',new Blob([fs.readFileSync(video)],{type:'video/mp4'}),'short.mp4');
      data.append('automatic','true'); data.append('analysisModel','sample-text');data.append('operationId','automatic-idempotent-upload');
      data.append('director',JSON.stringify({bindings:'@图1 全局造型'}));
      const r=await fetch(origin+'/demo/projects/upload',{method:'POST',body:data,headers:auth(1)});
      const body=await r.json();
      expect(r.status, JSON.stringify(body)).toBe(201);
      return body;
    };
    try {
      const count=()=>(mocks.store.sql.prepare('SELECT COUNT(*) AS n FROM projects').get() as any).n;
      const initial=count();
      const [project,second]=await Promise.all([upload(),upload()]);
      expect(second.id).toBe(project.id);
      expect((await upload()).id).toBe(project.id);
      expect(count()).toBe(initial+1);
      const id=project.id;
      await vi.waitFor(()=>{
        const state=mocks.store.project(id);
        expect(state.analysis.status,state.analysis.error).toBe('completed');
      },{timeout:15000});
      expect(calls).toBe(4);
      expect(wallet()).toBeCloseTo(8.8);
      const base='/demo/projects/'+id+'/delivery';
      const get=(suffix='',uid=1)=>fetch(origin+base+suffix,{headers:auth(uid)});
      const doc=await (await get()).json();
      expect(doc.media.audio).toBe(false);
      expect(doc.lines).toHaveLength(0);
      expect(doc.screenText[0].text).toBe('招牌');
      expect(doc.parts[0].text).toContain('自然光');
      for(const suffix of ['','/clip/1','/archive','/director']){
        expect((await get(suffix,2)).status).toBe(403);
        expect((await fetch(origin+base+suffix)).status).toBe(401);
      }
      expect((await post(base,{index:0,version:1,action:'split',last:1},2)).status).toBe(403);
      const split=await (await post(base,{index:0,version:1,action:'split',last:1})).json();
      expect(split.error).toBeUndefined();
      expect(split.parts.map((p:any)=>p.check.frames)).toEqual([10,10]);
      expect(split.parts.map((p:any)=>p.bindings)).toEqual(['@图1 全局造型','@图1 全局造型']);
      expect((await post(base,{index:0,version:1,action:'split',last:1})).status).toBe(409);
      const edit=await post(base,{index:0,version:2,action:'text',text:split.parts[0].text+'\n保留手改'});
      expect(edit.status).toBe(200);
      expect((await post(base,{index:0,version:3,action:'merge'})).status).toBe(422);
      const zip=await get('/archive');
      expect(zip.status).toBe(200);
      const {default:JSZip}=await import('jszip');
      const files=await JSZip.loadAsync(await zip.arrayBuffer());
      expect(Object.keys(files.files).sort()).toEqual(['Part01.mp4','Part01.txt','Part02.mp4','Part02.txt','dialogue.json','index.json','segments.json','shots.json']);
      expect(await files.file('Part01.txt')!.async('string')).toContain('保留手改');
      expect((await post(base,{index:0,version:3,action:'restore',restoreVersion:1})).status).toBe(200);
      expect((await (await get()).json()).parts.length).toBe(1);
      expect(calls).toBe(4);
      const adjusted=await (await post(base,{index:0,action:'settings',version:4,target:2,bindings:'@图1 服装',product:''})).json();
      expect(adjusted.parts[0].manualBindings).toBe('@图1 服装');
      expect(adjusted.parts[0].text).not.toContain('自然光');
      const rewrite={version:5,index:0,analysisModel:'sample-text',requestKey:'director-idempotent-request',director:{brief:'衣着改成黑色'}};
      expect((await post(base+'/director',rewrite,2)).status).toBe(403);
      expect((await post(base+'/director',{...rewrite,version:4})).status).toBe(409);
      expect(calls).toBe(4);
      const submitted=await (await post(base+'/director',rewrite)).json();
      expect(submitted.status).toBe('queued');
      await vi.waitFor(async()=>{
        const result=await (await get('/director')).json();
        expect(result.status,result.error).toBe('completed');
      },{timeout:5000});
      expect((await (await post(base+'/director',rewrite)).json()).id).toBe(submitted.id);
      const rewritten=await (await get()).json();
      expect(rewritten.version).toBe(6);
      expect(rewritten.parts[0].text).toContain('傍晚的窗光');
      expect(rewritten.parts[0].text).toContain('@图1 服装');
      expect(rewritten.parts[0].text).not.toContain('全局造型');
      expect((await post(base,{index:0,version:6,action:'restore',restoreVersion:2})).status).toBe(200);
      expect((await post(base,{index:0,version:7,action:'merge'})).status).toBe(200);
      expect(calls).toBe(5);
      expect(wallet()).toBeCloseTo(8.5);
      const audit={version:8,index:0,analysisModel:'sample-text',requestKey:'audit-idempotent-request',director:{strategy:'audit'}};
      expect((await post(base+'/director',audit,2)).status).toBe(403);
      const pending=await (await post(base+'/director',audit)).json();
      expect(pending.strategy).toBe('audit');
      await vi.waitFor(async()=>{
        const result=await (await get('/director')).json();
        expect(result.status,result.error).toBe('completed');
      },{timeout:5000});
      const reviewed=await (await get()).json();
      expect(reviewed.version).toBe(9);
      expect(reviewed.parts[0].directorReview).toMatchObject({baseVersion:8,checkedIds:['01','02'],changes:[]});
      expect((await (await post(base+'/director',audit)).json()).id).toBe(pending.id);
      expect(calls).toBe(6);
      expect(wallet()).toBeCloseTo(8.2);
    } finally { network.mockRestore(); channels.mockRestore(); }
  });
  it('checks ownership before exporting an original-speed clip on either mount', async () => {
    const id = mocks.store.create('private clip', '', { userId: 1 });
    const video = path.join(mocks.store.root, id, 'source.mp4');
    const endpoint = '/projects/' + id + '/reference-part';
    const owner = { headers: auth(1) };
    const query = '?start=0.25&end=1.5';
    expect((await fetch(origin + '/demo' + endpoint + query, owner)).status).toBe(404);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:size=128x128:duration=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2', '-c:a', 'aac', video]);
    const before = fs.readFileSync(video);
    for (const mount of ['/demo', '/api/video-reconstruction']) {
      const url = origin + mount + endpoint;
      expect((await fetch(url + query)).status).toBe(401);
      expect((await fetch(url + query, { headers: auth(2) })).status).toBe(403);
      for (const range of ['start=&end=1', 'start=2&end=1', 'start=0&end=601', 'start=1&end=3']) {
        expect((await fetch(url + '?' + range, owner)).status).toBe(400);
      }
      const res = await fetch(url + query, owner);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('video/mp4');
      expect(res.headers.get('cache-control')).toContain('no-store');
      const dest = path.join(mocks.store.root, 'export.mp4');
      fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', dest], { encoding: 'utf8' }));
      expect(info.streams.map((s: any) => s.codec_type)).toEqual(['video', 'audio']);
      expect(Math.abs(Number(info.streams[0].duration) - 1.25)).toBeLessThan(0.05);
    }
    expect(fs.readFileSync(video)).toEqual(before);
    expect(wallet()).toBe(10);
  });
  it('uses the displayed custom price and never charges the default price',async()=>{
    expect(PricingService.getPublicPricingForModels(['sample-text'],1)[0].unit_price).toBe(.3);
    await runWithTextModelBilling(1,'sample-text','analysis',20,10,async send=>{send();return {result:true}});
    expect(wallet()).toBeCloseTo(9.7);
    expect(receipt()).toMatchObject({state:'settled',amount:.3,actual:.3});
  });
  it('settles tokens against the initial snapshot during a price change',async()=>{
    sqlite.exec("UPDATE user_model_pricing SET billing_type='per_token', input_price=100, output_price=200");
    await runWithTextModelBilling(1,'sample-text','analysis',10000,10000,async send=>{
      send();
      sqlite.exec('UPDATE user_model_pricing SET input_price=1,output_price=1');
      return {result:true,usage:{promptTokens:5000,completionTokens:5000}};
    });
    expect(receipt()).toMatchObject({state:'settled',amount:3,actual:1.5});
    expect(wallet()).toBe(8.5);
  });
  it.each(['local','rejected','interrupted'])('distinguishes %s before releasing funds',async phase=>{
    await expect(runWithTextModelBilling(1,'sample-text','analysis',20,10,async send=>{
      if(phase!=='local') send();
      throw Object.assign(new Error(phase),{confirmedRejection:phase==='rejected'});
    })).rejects.toThrow(phase);
    expect(receipt()).toMatchObject({state:phase==='interrupted'?'review':'refunded'});
    expect(wallet()).toBeCloseTo(phase==='interrupted'?9.7:10);
  });
  it('prevents concurrent debit and replay of an uncertain project request', async () => {
    const duplicate = vi.fn();
    const submit = (executor: any) => runWithTextModelBilling(1,'sample-text','rewrite',1,1,executor,{ projectId:'pending' });
    const first = submit(async (send: () => void) => {
      send();
      await expect(submit(duplicate)).rejects.toMatchObject({status:409});
      throw new Error('interrupted');
    });
    await expect(first).rejects.toMatchObject({taskStatus:'needs_review'});
    await expect(submit(duplicate)).rejects.toMatchObject({status:409});
    expect(duplicate).not.toHaveBeenCalled();
    expect(wallet()).toBeCloseTo(9.7);
  });
  it.each([400, 503, 0])('sends one request and reconciles an actual analysis on status %i',async status=>{
    const sourcePath=path.join(mocks.store.root,'clip.mp4');
    execFileSync('ffmpeg',['-loglevel','error','-y','-f','lavfi','-i','color=black:size=128x128:duration=1',sourcePath]);
    const channels=vi.spyOn(ChannelService,'findChannelsForModel').mockReturnValue([
      {type:'openai',apiKey:'secret-sample',baseUrl:'https://example.invalid'}
    ] as any);
    const fetchFn=vi.fn(async()=>{
      if(!status) throw new Error('timeout');
      return Response.json({error:{message:'bad input secret-sample',code:'demo_code'}},{status});
    });
    try {
      const create = runWithTextModelBilling(1,'sample-text','analysis',20,10,async markSending=>({
        result:await analyzeVideoWithWebsiteTextModel({modelId:'sample-text',sourcePath,receiptPath:sourcePath+'.json',markSending,fetchFn}),
      }));
      await expect(create).rejects.toMatchObject({taskStatus:status===400?'failed':'needs_review'});
      if(status) {
        await expect(create).rejects.toThrow('demo_code');
        await expect(create).rejects.not.toThrow('secret-sample');
      }
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(receipt()).toMatchObject({state:status===400?'refunded':'review'});
      expect(wallet()).toBeCloseTo(status===400?10:9.7);
    } finally { channels.mockRestore(); }
  });
  it('blocks an ownerless paid task before execution',async()=>{
    const run=vi.fn();
    await expect(runWithTextModelBilling(0,'sample-text','analysis',20,10,run)).rejects.toMatchObject({status:403});
    expect(run).not.toHaveBeenCalled();
  });
  it('guards both mounts, project list, source, tasks, and media cookies',async()=>{
    const id=mocks.store.create('private','',{userId:1});
    fs.writeFileSync(path.join(mocks.store.root,id,'source.mp4'),'video');
    mocks.store.create('legacy','',{userId:0});
    mocks.store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES('movie',?,'film','main','completed','test','{}')").run(id);
    mocks.store.sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input,error) VALUES('private-analysis',?,'analysis','main','failed','private-key',?,?)")
      .run(id,JSON.stringify({real:true,mode:'website-text',upstreamModel:'hidden-model'}),'HTTP 400 code=BAD_INPUT request_id=internal-sample');
    const publicView = await (await fetch(origin+'/demo/projects/'+id,{headers:auth(1)})).json();
    expect(publicView.cost).toBeNull();
    expect(publicView.analysis.error).toContain('BAD_INPUT');
    expect(JSON.stringify(publicView)).not.toMatch(/internal-sample|hidden-model/);
    expect(mocks.store.latest(id,'analysis','main').error).toContain('internal-sample');
    for(const mount of ['/demo','/api/video-reconstruction']){
      const base=origin+mount;
      expect((await fetch(base+'/projects')).status).toBe(401);
      expect(await (await fetch(base+'/projects',{headers:auth(2)})).json()).toEqual([]);
      expect((await fetch(base+'/projects/'+id,{headers:auth(2)})).status).toBe(403);
      expect((await post(mount+'/projects/'+id+'/style',{},2)).status).toBe(403);
      expect((await fetch(base+'/media/movie',{headers:{cookie:'media_session='+token(2)}})).status).toBe(403);
      expect((await fetch(base+'/projects/'+id+'/source',{headers:{cookie:'media_session='+token(1)}})).status).toBe(200);
      expect((await fetch(base+'/projects/'+id+'/source')).status).toBe(401);
    }
  });
  it('keeps the saved content ID after an interrupted stream and blocks a fresh submission',async()=>{
    const {sql}=mocks.store;
    const id=mocks.store.create('interrupted-stream','',{userId:1});
    sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES('stream',?,'video','01','queued','original','{}')").run(id);
    const worker=createWorker(mocks.store,{externalExecutor:async()=>{
      sql.prepare("UPDATE tasks SET input=? WHERE id='stream'").run(JSON.stringify({real:true,dispatchStarted:1,contentId:100}));
      throw new Error('stream interrupted');
    }});
    await worker.tick();
    await worker.idle();
    expect(mocks.store.latest(id,'video','01')).toMatchObject({status:'needs_review',input:expect.stringContaining('100')});
    expect(()=>mocks.store.prepare(id,'video','01',{})).toThrow('待核实');
  });
  it('does not repeat interrupted analysis or dispatch after restart',async()=>{
    const {sql}=mocks.store;
    const id=mocks.store.create('restart','',{userId:1});
    for (const [kind,input] of [['analysis',{mode:'website-text'}],['video',{real:true,dispatchStarted:1}]] as const) {
      sql.prepare("INSERT INTO tasks(id,project,kind,slot,status,request_key,input) VALUES(?,?,?,'main','running',?,?)").run(kind,id,kind,kind,JSON.stringify(input));
    }
    sql.exec("INSERT INTO analysis_attempts(task_id,phase) VALUES ('analysis','sending')");
    const externalExecutor=vi.fn();
    const worker=createWorker(mocks.store,{externalExecutor});
    worker.start();worker.stop();await worker.idle();
    expect(externalExecutor).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT count(*) AS n FROM tasks WHERE project=? AND status='needs_review'").get(id)).toEqual({n:2});
  });
  it.each([131072,131073,131074])('preserves all %i video bytes and UTF-8 content length across block boundaries',async length=>{
    const filename=path.join(mocks.store.root,'blocks.mp4');
    const data=Buffer.alloc(length,173);
    fs.writeFileSync(filename,data);
    const payload=(body:string)=>({title:'镜头',url:'data:video/mp4;base64,'+body});
    const {stream,contentLength}=await videoJsonStream(filename,payload);
    const buffers=[];
    for await(const chunk of stream) buffers.push(chunk);
    const json=Buffer.concat(buffers);
    expect(json.length).toEqual(Number(contentLength));
    expect(JSON.parse(json.toString())).toEqual(payload(data.toString('base64')));
  });
  it('resumes the browser upload after a lost chunk response without repeating the accepted block',async()=>{
    const send=globalThis.fetch;
    const offsets: number[]=[];
    const progress: number[]=[];
    const form = new FormData();
    // An interrupted earlier run can leave an accepted chunk in the resumable inbox.
    const firstBlock = new Uint8Array(VIDEO_CHUNK_BYTES);
    crypto.getRandomValues(firstBlock.subarray(0,16));
    form.append('file',new File([firstBlock,'end'],'demo.mp4',{type:'video/mp4'}));
    form.append('modelId','sample-text');
    // A stored token stays constant even when the upload crosses a JWT iat second.
    const storedToken = token(1);
    vi.stubGlobal('localStorage',{getItem:(key:string)=>key === 'token' ? storedToken : null});
    vi.stubGlobal('fetch',async (url:string, init:RequestInit)=>{
      const response = await send(origin+url.replace('/api/video-uploads','/uploads'),init);
      if(url.endsWith('/chunk')){
        offsets.push(Number((init.body as FormData).get('offset')));
        if(offsets.length===1) {
          await response.text();
          throw new Error('lost response');
        }
      }
      return response;
    });
    let body;
    try { body=await videoBody(form,n=>progress.push(n)); }
    finally { vi.unstubAllGlobals(); }
    expect(body).toMatchObject({modelId:'sample-text',size:VIDEO_CHUNK_BYTES+3});
    expect(offsets).toEqual([0,VIDEO_CHUNK_BYTES]);
    expect(progress.at(-1)).toBe(100);
    expect(await (await post('/consume',body)).json()).toEqual({size:VIDEO_CHUNK_BYTES+3,tail:'end'});
  });
  it('stops before sending a chunk if the account changes while hashing',async()=>{
    const form = new FormData();
    form.append('file',new File([new Uint8Array(VIDEO_CHUNK_BYTES+1)],'demo.mp4',{type:'video/mp4'}));
    let storedToken = token(1);
    const send = vi.fn().mockRejectedValue(new Error('Unexpected upload'));
    vi.stubGlobal('localStorage',{getItem:(key:string)=>key === 'token' ? storedToken : null});
    vi.stubGlobal('fetch',send);
    try {
      await expect(videoBody(form,()=>{ storedToken=token(2); })).rejects.toThrow('登录状态已改变，请重新选择视频');
      expect(send).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('accepts the exact 5 GiB declared boundary, resumes by owner, and consumes once',async()=>{
    const uploadId=createHash('sha256').update(crypto.randomUUID()).digest('hex');
    const part=(content:string,offset:number,total:number)=>{
      const data=new FormData();
      data.append('chunk',new Blob([content]),'video.part');
      data.append('uploadId',uploadId); data.append('offset',String(offset)); data.append('total',String(total));
      data.append('digest',createHash('sha256').update(content).digest('hex'));
      return fetch(origin+'/uploads/chunk',{method:'POST',headers:auth(1),body:data});
    };
    expect((await part('one',0,MAX_SOURCE_VIDEO_BYTES+1)).status).toBe(413);
    expect((await post('/uploads/status',{uploadId,total:MAX_SOURCE_VIDEO_BYTES})).status).toBe(200);
    const total=VIDEO_CHUNK_BYTES+3;
    const block='a'.repeat(VIDEO_CHUNK_BYTES);
    expect((await part('one',0,total)).status).toBe(400);
    expect((await part(block,0,total)).status).toBe(200);
    expect((await part(block,0,total)).status).toBe(409);
    expect(await (await post('/uploads/status',{uploadId,total},2)).json()).toEqual({offset:0});
    expect(await (await post('/uploads/status',{uploadId,total:total+1})).json()).toEqual({offset:0});
    fs.appendFileSync(path.join('data/video-inbox','1-'+uploadId+'-'+total+'.part'),'x');
    expect(await (await post('/uploads/status',{uploadId,total})).json()).toEqual({offset:VIDEO_CHUNK_BYTES});
    expect((await part('two',VIDEO_CHUNK_BYTES,total)).status).toBe(200);
    const finish={uploadId,size:total,filename:'sample.mp4',mimetype:'video/mp4'};
    expect((await post('/consume',finish,2)).status).toBe(409);
    expect(await (await post('/consume',finish)).json()).toEqual({size:total,tail:'two'});
    expect((await post('/consume',finish)).status).toBe(409);
  });
});
