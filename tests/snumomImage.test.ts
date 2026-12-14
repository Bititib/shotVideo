import express from 'express';
import apiRouter from '../server/routes/v1.js';
import { apiTokens } from '../server/db/schema.js';
const localFetch=globalThis.fetch;
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { ChannelService } from '../server/services/channelService.js';
import { eq } from 'drizzle-orm';
import { db,sqlite } from '../server/db/index.js';
import { channels,users,models,modelPricing,contents } from '../server/db/schema.js';
import { listAuthorizedChannelModels,listChannelModelConfigurations,saveChannelModelConfiguration,previewChannelModelRequest } from '../server/services/channelModelConfigurationService.js';
import { handleSpecificationGeneration,resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { snumomImageLimits } from '../shared/snumomImage.js';
import { downloadPublicMedia } from '../server/services/publicImageDownload.js';
import { snumomImageData,pollSnumomImage } from '../server/services/snumomImageAdapter.js';
vi.mock('../server/db/index.js',async()=> (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/publicImageDownload.js',async importOriginal=>({...await importOriginal<any>(),downloadPublicMedia:vi.fn()}));

afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()});
afterAll(()=>sqlite.close());
const model='midjourney-mj-v8.2', channel={type:'snumom',baseUrl:'https://snumom.com',apiKey:'test-only'};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM6sAAAAASUVORK5CYII=','base64');
const balance=()=>db.select().from(users).get()!.balance;
const orders=()=>db.select().from(contents).all();
async function send(extra:Record<string,unknown>={}) {
  const req:any={userId:1,headers:{},protocol:'https',get:()=> 'app.example.test',body:{model,prompt:'A forest',resolution:'1080p',aspect_ratio:'21:9',...extra}};
  const res:any={setHeader:vi.fn(),flushHeaders:vi.fn(),write:vi.fn(),end:vi.fn(),status:vi.fn().mockReturnThis(),json:vi.fn()};
  expect(await handleSpecificationGeneration(req,res,'image')).toBe(true);
  return res;
}
it('configures the native image channel, settles once, rejects invalid inputs before charging, and never replays ambiguous POST',async()=>{
  const id=Number(db.insert(channels).values({...channel,name:'snumom test',status:1}).run().lastInsertRowid);
  db.insert(users).values({id:1,username:'test',email:'t@example.test',passwordHash:'unused',balance:100}).run();
  const request=vi.fn(async (_url:any,_init?:any)=>Response.json({data:[{id:model,type:'image'},{id:'other',type:'image'},{id:'video-one',type:'video'}]}));
  vi.stubGlobal('fetch',request);
  const catalog=await listAuthorizedChannelModels(id);
  expect(catalog.find(r=>r.id===model)).toMatchObject({kind:'image',limits:{maxImages:5,maxOutputs:1,resolutions:['1080p']}});
  expect(catalog.some(r=>r.id==='other')).toBe(false);
  const draft={kind:'image' as const,modelId:model,displayName:model,upstreamModel:model,limits:snumomImageLimits(model)!};
  expect(previewChannelModelRequest(id,draft,{images:1})).toMatchObject({path:'/v1/images',body:{model,resolution:'1080p',ratio:'1:1',image_urls:[expect.any(String)]}});
  const config=await saveChannelModelConfiguration(id,draft,listChannelModelConfigurations(id).version);
  expect(config.models.find(m=>m.modelId===model)).toMatchObject({enabled:false,editable:true});
  const { pruneAllChannelCatalogBindings } = await import('../server/services/channelCatalogBindings.js');
  pruneAllChannelCatalogBindings(sqlite);
  expect(listChannelModelConfigurations(id).models.find(m=>m.modelId===model)?.editable).toBe(true);
  await ChannelService.syncModels(id);
  expect(listChannelModelConfigurations(id).models.find(m=>m.modelId===model)?.capabilities).toContain('image');
  db.update(models).set({isActive:1}).where(eq(models.modelId,model)).run();
  db.insert(modelPricing).values({modelPattern:model,billingType:'per_call',inputPrice:2,outputPrice:0}).run();
  request.mockClear();
  await send({n:2});await send({resolution:'4K'});await send({audio_urls:['https://example.test/a.wav']});
  expect(orders()).toHaveLength(0);expect(balance()).toBe(100);expect(request).not.toHaveBeenCalled();
  vi.mocked(downloadPublicMedia).mockResolvedValue(png);
  request.mockResolvedValueOnce(Response.json({id:'task_one',status:'completed',metadata:{url:'https://cdn.example.test/image.png'}}));
  const response=await send();
  expect(request.mock.calls[0]?.[0],JSON.stringify(response.json.mock.calls)).toBe('https://snumom.com/v1/images');
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({model,prompt:'A forest',ratio:'21:9',resolution:'1080p'});
  expect(orders()[0]).toMatchObject({status:'completed',cost:2});
  expect(balance()).toBe(98);
  request.mockResolvedValueOnce(Response.json({error:{code:'bad_input',message:'invalid ratio'}},{status:400}));
  await send();expect(orders()[1].status).toBe('failed');expect(balance()).toBe(98);
  request.mockResolvedValueOnce(Response.json({task_id:'task_failed',status:'failed',fail_reason:'bad material'}));
  await send();expect(orders()[2].status).toBe('failed');expect(balance()).toBe(98);
  request.mockResolvedValueOnce(Response.json({id:'task_resume',status:'processing'},{status:503}));
  await send();
  expect(JSON.parse(orders()[3].metadata).upstreamTaskId).toBe('task_resume');
  request.mockResolvedValueOnce(Response.json({id:'task_resume',status:'completed',url:'https://cdn.example.test/original.png'}));
  resumeSpecificationTasks();resumeSpecificationTasks();
  await vi.waitFor(()=>expect(orders()[3].status).toBe('completed'));
  expect(request.mock.calls[4][0]).toBe('https://snumom.com/v1/images/task_resume');
  expect(request.mock.calls[4][1].method).toBe('GET');
  expect(balance()).toBe(96);
  request.mockRejectedValueOnce(new Error('lost response'));
  await send();resumeSpecificationTasks();resumeSpecificationTasks();
  expect(orders()[4].status).toBe('review');expect(balance()).toBe(94);expect(request).toHaveBeenCalledTimes(6);
  const tokenKey='sk-snumom-local-test';
  db.insert(apiTokens).values({id:1,userId:1,tokenKey,name:'test',balance:10}).run();
  const app=express();app.use(express.json());app.use('/v1',apiRouter);
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise(resolve=>server.once('listening',resolve));
    const origin='http://127.0.0.1:'+(server.address() as any).port;
    request.mockResolvedValueOnce(Response.json({task_id:'task_api',status:'completed',url:'https://cdn.example.test/image.png'}));
    const result=await localFetch(origin+'/v1/images/generations',{method:'POST',headers:{Authorization:'Bearer '+tokenKey,'Content-Type':'application/json'},body:JSON.stringify({model,prompt:'An orange cat',ratio:'9:16',image_urls:['https://assets.example.test/ref1.jpg','https://assets.example.test/ref2.jpg']})});
    const body=await result.json();
    expect(result.status,JSON.stringify(body)).toBe(200);
    expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toMatchObject({model,ratio:'9:16',resolution:'1080p',image_urls:['https://assets.example.test/ref1.jpg','https://assets.example.test/ref2.jpg']});
    expect(db.select().from(apiTokens).get()!.balance).toBe(8);
    const statusUrl=origin+'/v1/images/tasks/task_'+orders().at(-1)!.id;
    const status=await localFetch(statusUrl,{headers:{Authorization:'Bearer '+tokenKey}});
    expect(await status.json()).toMatchObject({status:'completed',data:[{url:expect.any(String)}]});
    db.insert(apiTokens).values({id:2,userId:1,tokenKey:'sk-different-test',name:'other',balance:10}).run();
    expect((await localFetch(statusUrl,{headers:{Authorization:'Bearer sk-different-test'}})).status).toBe(404);
  } finally { server.close(); }
});
it('queries only the original ID and follows content redirect without forwarding the key',async()=>{
  const request=vi.fn().mockResolvedValueOnce(Response.json({id:'task_a',status:'completed'})).mockResolvedValueOnce(new Response(null,{status:302,headers:{Location:'https://cdn.example.test/result.png'}}));
  vi.stubGlobal('fetch',request);vi.mocked(downloadPublicMedia).mockResolvedValue(png);
  const task=await pollSnumomImage(channel,'task_a');
  expect(await snumomImageData(channel,'task_a',task.imageUrl)).toMatch(/^data:image\/png/);
  expect(request.mock.calls.map(c=>c[0])).toEqual(['https://snumom.com/v1/images/task_a','https://snumom.com/v1/images/task_a/content']);
  expect(JSON.stringify(vi.mocked(downloadPublicMedia).mock.calls)).not.toContain(channel.apiKey);
});
it.each([
  ['midjourney-mj-v8.2',5,'1080p',6],['Image-nano-banana-2',5,'1080p',5],
  ['GPT-image-2',5,'1080p',5],['Image-nano-banana-pro',5,'1080p',5],
  ['seedream_5.5',9,'1080p,2K',6],['seedream-5-0-pro',5,'1080p',6],
  ['GPT Image 2.6 Sunburst',10,'2K',6],['gpt-image-2.5-flare',5,'2K',5],
  ['gpt-image-2.5-sunburst',5,'2K',4],['gpt-image-2.6-flare-xhigh',15,'2K',6],
] as const)('previews %s and blocks out-of-contract media', (id,max,resolutions,ratios)=>{
  const channelId=db.select().from(channels).get()?.id ?? Number(db.insert(channels).values({...channel,name:'preview',status:1}).run().lastInsertRowid);
  const limits=snumomImageLimits(id)!;
  const draft={kind:'image' as const,modelId:id,displayName:id,upstreamModel:id,limits};
  expect(limits.ratios).toHaveLength(ratios);
  expect(limits.resolutions.join(',')).toBe(resolutions);
  const preview=previewChannelModelRequest(channelId,draft,{images:max});
  expect(preview.path).toBe('/v1/images');
  expect(preview.body).not.toHaveProperty('seconds');
  expect(preview.body.image_urls).toHaveLength(max);
  expect(()=>previewChannelModelRequest(channelId,draft,{images:max+1})).toThrow();
  expect(()=>previewChannelModelRequest(channelId,draft,{videos:1})).toThrow();
});
