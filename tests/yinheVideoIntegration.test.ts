import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({
  downloadAndLocalizeVideo: vi.fn(async () => '/uploads/videos/yinhe-test.mp4'),
}));
import { db, sqlite } from '../server/db/index.js';
import { apiTokens, contents, models, modelPricing, tiers, users } from '../server/db/schema.js';
import { env } from '../server/config/env.js';
import { ChannelService } from '../server/services/channelService.js';
import {
  listAuthorizedChannelModels,
  listChannelModelConfigurations,
  previewAuthorizedChannelModelRequest,
  saveChannelModelConfiguration,
} from '../server/services/channelModelConfigurationService.js';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService.js';
import { resumeSpecificationTasks, finalizeFailedSpecificationTask } from '../server/services/specificationGenerationService.js';
import { pollYinhe } from '../server/services/yinheVideoAdapter.js';
import { VideoRecoveryService } from '../server/services/videoRecoveryService.js';
import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';
import { downloadYinhe } from '../server/services/yinheVideoAdapter.js';
import videoRouter from '../server/routes/video.js';
import batchRouter from '../server/routes/videoBatches.js';
import apiRouter from '../server/routes/v1.js';

const nativeFetch = globalThis.fetch;
const token = 'sk-local-yinhe-test';
const key = 'private-yinhe-test';
const model = 'sd2.5-cc';
const jobId = 'vid_example';
const base = 'https://yinhe.example/?sharecode=abc';
const websiteToken = jwt.sign({ userId:1,role:'user' },env.JWT_SECRET);
const input = { model, prompt:'清晨的海面', video_length:5, resolution:'720p', aspect_ratio:'16:9' };
const caps = { max_images:30,max_videos:10,max_audios:10,resolutions:['720p'],ratios:['16:9'],duration:{min:5,max:30} };
let catalog: any[], reference: string, mode: string, taskStatus: string, originalFound: boolean, channelId: number;
const generated: any[] = [];
const originalPort = env.PORT;
let server: Server, origin: string;
function call(path: string, body: object) {
  return nativeFetch(origin + path,{ method:'POST',headers:{ Authorization:'Bearer ' + (path.startsWith('/v1/') ? token : websiteToken),
    'Content-Type':'application/json' },body:JSON.stringify(body) });
}
function balance() { return db.select().from(users).get()!.balance; }
const record = () => db.select().from(contents).get()!;
beforeAll(async () => {
  const app = express();
  app.use(express.json()); app.use('/api/video',videoRouter); app.use('/api/video-batches',batchRouter); app.use('/v1',apiRouter);
  server = await new Promise<Server>(resolve => { const listener = app.listen(0,'127.0.0.1',() => resolve(listener)); });
  env.PORT = (server.address() as AddressInfo).port;
  origin = 'http://127.0.0.1:' + env.PORT;
});
beforeEach(async () => {
  for (const {name} of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[])
    sqlite.exec('DELETE FROM "' + name + '"');
  db.insert(tiers).values({id:1,name:'test',displayName:'test',dailyQuota:-1,allowedFeatures:'["video"]'}).run();
  db.insert(users).values({id:1,username:'test',email:'test@example.test',passwordHash:'test',balance:100}).run();
  db.insert(apiTokens).values({id:1,userId:1,tokenKey:token,name:'test',balance:100}).run();
  generated.length = 0; reference = ''; taskStatus = 'completed'; mode = 'ok'; originalFound = false;
  catalog = [{id:model,name:'SD',capabilities:caps}];
  vi.stubGlobal('fetch',vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin === origin) return nativeFetch(input,init);
    expect(url.origin).toBe('https://yinhe.example');
    expect(url.searchParams.get('api_key')).toBe(key);
    expect(url.searchParams.get('sharecode')).toBe('abc');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    if (url.pathname === '/v1/models') return Response.json({data:catalog});
    if (url.pathname === '/v1/videos/quote') return Response.json(mode === 'badquote' ? {} : {price_units:5000,sufficient:mode !== 'insufficient'});
    if (url.pathname === '/v1/videos/generations') {
      const body = JSON.parse(String(init?.body)); generated.push(body); reference = body.client_reference;
      expect(JSON.parse(record().metadata).yinheReference).toBe(reference);
      if (mode === 'reject') return Response.json({error:{code:'INSUFFICIENT_CREDITS',message:'可用积分不足'}},{status:402});
      if (mode === 'conflict') return Response.json({error:{code:'SUBMIT_IN_PROGRESS',message:'原订单处理中'}},{status:409});
      if (mode === 'immediate') return Response.json({ id:jobId, status:'failed', error:{ code:'MEDIA_INVALID',message:'素材错误' } });
      if (mode === 'lost') throw new Error('socket closed');
      return Response.json({id:jobId,status:'queued'});
    }
    if (url.pathname === '/v1/videos') return Response.json({tasks:[{id:'vid_unrelated',client_reference:'different'},
      ...(originalFound ? [{id:jobId,client_reference:reference}] : [])]});
    if (url.pathname === '/v1/videos/' + jobId) {
      if (mode === 'queryerror') return Response.json({error:{code:'LOOKUP_UNAVAILABLE',message:'查询暂不可用'}},{status:503});
      expect(JSON.parse(record().metadata).videoId).toBe(jobId);
      return Response.json({id:jobId,status:taskStatus,...(taskStatus === 'failed' && {error:{code:'MEDIA_REJECTED', message:'素材不符合要求'}})});
    }
    if (url.pathname === '/v1/videos/' + jobId + '/content') return new Response('video');
    throw new Error('Unexpected endpoint ' + url.pathname);
  }));
  channelId = ChannelService.createChannel({name:'银河',type:'yinhe',baseUrl:base,apiKey:key});
  expect(await ChannelService.syncModels(channelId)).toMatchObject({added:1,models:[model]});
  expect(db.select().from(models).get()?.isActive).toBe(0);
  db.update(models).set({isActive:1}).run();
  db.insert(modelPricing).values({modelPattern:model,billingType:'per_call',inputPrice:2,outputPrice:0}).run();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  env.PORT = originalPort; server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve())); sqlite.close();
});

it.each(['/api/video/generate','/v1/videos'])('generates and settles through %s',async endpoint => {
  const result = await call(endpoint,input); expect(result.ok,await result.text()).toBe(true);
  await vi.waitFor(() => expect(record().status).toBe('completed'));
  expect(generated).toEqual([{model,prompt:input.prompt,duration:5,resolution:'720p',ratio:'16:9',client_reference:expect.any(String)}]);
  expect(record().metadata).not.toContain(key);
  expect(balance()).toBe(endpoint.startsWith('/api/') ? 98 : 100);
  expect(db.select().from(apiTokens).get()!.balance).toBe(endpoint.startsWith('/v1/') ? 98 : 100);
  expect(await (await downloadYinhe(ChannelService.getChannelRaw(channelId)!,jobId)).text()).toBe('video');
});
it.each(['failed','canceled'])('refunds a terminal %s receipt once',async status => {
  taskStatus=status; await (await call('/api/video/generate',input)).text();
  expect(record().status).toBe('failed'); expect(balance()).toBe(100);
  if (status==='failed') expect(record().metadata).toContain('MEDIA_REJECTED');
  finalizeFailedSpecificationTask(record().id,'duplicate'); expect(balance()).toBe(100);
});
it.each(['lost','conflict'])('recovers a %s submission by exact reference, without a new generation',async state => {
  mode=state; await (await call('/api/video/generate',input)).text();
  expect(JSON.parse(record().metadata)).toMatchObject({requiresReview:true,yinheReference:reference});
  expect(balance()).toBe(98); originalFound=true; resumeSpecificationTasks();
  await vi.waitFor(() => expect(record().status).toBe('completed'));
  expect(generated).toHaveLength(1); expect(balance()).toBe(98);
});
it('holds an upstream review and inspects the original account only',async () => {
  taskStatus='needs_review'; await (await call('/api/video/generate',input)).text();
  expect(record().status).toBe('review'); expect(balance()).toBe(98);
  await expect(VideoRecoveryService.inspect(record().id,'vid_wrong')).rejects.toMatchObject({status:409});
  ChannelService.updateChannel(channelId,{apiKey:'other-account'});
  await expect(VideoRecoveryService.inspect(record().id)).rejects.toMatchObject({status:409});
  expect(generated).toHaveLength(1);
});
it.each(['badquote','insufficient'])('does not dispatch generation for %s',async state => {
  mode=state; await (await call('/api/video/generate',input)).text();
  expect(record().status).toBe('failed'); expect(balance()).toBe(100); expect(generated).toHaveLength(0);
});
it('fetches a missing API download by upstream ID with the original credential',async () => {
  const result = await (await call('/v1/videos',input)).json();
  await vi.waitFor(() => expect(record().status).toBe('completed'));
  const meta = JSON.parse(record().metadata);
  const download = vi.mocked(downloadAndLocalizeVideo);
  download.mockClear().mockRejectedValueOnce(new Error('test delivery outage'));
  const response = await nativeFetch(origin + '/v1/videos/' + result.id + '/content',{ headers:{Authorization:'Bearer ' + token} });
  expect(response.status).toBe(502);
  expect(download).toHaveBeenCalledWith('https://yinhe.example/v1/videos/' + jobId + '/content',jobId,model,channelId,meta.channelApiKeyId,
    undefined,undefined,undefined,undefined,undefined,meta.yinheCredential);
  expect(generated).toHaveLength(1);
});
it('keeps a lost request reserved when the list contains only unrelated jobs',async () => {
  mode='lost'; await (await call('/api/video/generate',input)).text(); resumeSpecificationTasks();
  await vi.waitFor(() => expect(JSON.parse(record().metadata).progressText).toContain('尚无匹配'));
  expect(record().status).toBe('processing'); expect(balance()).toBe(98); expect(generated).toHaveLength(1);
});
it('keeps the terminal failure from a successful HTTP submit response',async () => {
  mode='immediate'; await (await call('/api/video/generate',input)).text();
  expect(record().status).toBe('failed'); expect(record().metadata).toContain('MEDIA_INVALID'); expect(balance()).toBe(100);
});
it('keeps query errors distinct from failed tasks',async () => {
  mode = 'queryerror';
  await expect(pollYinhe(ChannelService.getChannelRaw(channelId)!,jobId)).rejects.toMatchObject({status:503,message:expect.stringContaining('LOOKUP_UNAVAILABLE')});
});
it('keeps all reference types in order with numbered mentions',async () => {
  const media={reference_images:['https://cdn.example/a.png','https://cdn.example/b.png'],reference_videos:['https://cdn.example/v.mp4'],audio_urls:['https://cdn.example/a.mp3']};
  await (await call('/api/video/generate',{...input,...media,prompt:'@Image2 @Video1 @Audio1'})).text();
  expect(generated[0]).toMatchObject({prompt:'@图片2 @视频1 @音频1',reference_images:media.reference_images,
    reference_videos:media.reference_videos,reference_audios:media.audio_urls});
});
it('honors paused models and keeps configured pricing on resync',async () => {
  catalog[0].availability={enabled:false};
  expect(await ChannelService.syncModels(channelId)).toMatchObject({models:[]});
  catalog[0].availability.enabled=true;
  expect(await ChannelService.syncModels(channelId)).toMatchObject({models:[model],added:0});
  expect(db.select().from(modelPricing).get()!.inputPrice).toBe(2);
  expect(db.select().from(models).get()?.isActive).toBe(1);
});
it('settles a real batch rejection once with auto retry enabled',async () => {
  mode='reject';
  const body={name:'test',model,resolution:'720p',aspect_ratio:'16:9',video_length:5,autoRetry:true,maxRetries:2,
    creatives:[{prompt:'海面',count:1,reference_images:[],audio_urls:[]}]};
  const res=await call('/api/video-batches',{...body,requestKey:'yinhe-batch-00001',expectedUnitCost:2});
  const result=await res.json(); expect(result.items,JSON.stringify(result)).toHaveLength(1);
  const [item] = result.items;
  expect(item.next_run - result.serverNow).toBeGreaterThan(8000);
  tickVideoBatches();
  expect(batchStore.item(item.id)).toMatchObject({ status:'queued', attempts:0, billing_state:'reserved' });
  expect(generated).toHaveLength(0);
  expect(balance()).toBe(98);
  expect(sqlite.prepare("UPDATE video_batch_items SET next_run=? WHERE id=? AND status='queued' AND next_run=?")
    .run(Date.now(), item.id, item.next_run).changes).toBe(1);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(result.items[0].id)).toMatchObject({status:'failed',billing_state:'refunded',attempts:1}); });
  expect(record().metadata).toContain('INSUFFICIENT_CREDITS');
  tickVideoBatches(); resumeSpecificationTasks(); expect(generated).toHaveLength(1); expect(balance()).toBe(100);
});
it('supports manual channel model configuration, request preview, and preserves manual models on resync',async () => {
  const initial = listChannelModelConfigurations(channelId);
  expect(initial.canAdd).toBe(true);
  expect(initial.protocol).toBe('yinhe');
  expect(initial.models.find(m => m.modelId === model)?.editable).toBe(true);

  const authorized = await listAuthorizedChannelModels(channelId);
  expect(authorized).toHaveLength(1);
  expect(authorized[0].id).toBe(model);
  expect(authorized[0].limits?.resolutions).toContain('720p');

  const customDraft = {
    modelId: 'yinhe-custom-5s',
    displayName: '银河自定义 5 秒',
    upstreamModel: model,
    kind: 'video' as const,
    limits: authorized[0].limits!,
  };
  const preview = await previewAuthorizedChannelModelRequest(channelId, customDraft);
  expect(preview).toMatchObject({
    method: 'POST',
    path: '/v1/videos/generations',
    body: { model, duration: 5, resolution: '720p', ratio: '16:9' },
  });

  const saved = await saveChannelModelConfiguration(channelId, customDraft, initial.version);
  const customRow = saved.models.find(m => m.modelId === 'yinhe-custom-5s');
  expect(customRow).toMatchObject({
    modelId: 'yinhe-custom-5s',
    displayName: '银河自定义 5 秒',
    upstreamModel: model,
    editable: true,
    enabled: false,
  });

  const synced = await ChannelService.syncModels(channelId);
  expect(synced.models).toContain(model);
  expect(synced.models).toContain('yinhe-custom-5s');
});

it('treats upstream processing status as in-progress instead of unknown status error', async () => {
  const { yinheTask } = await import('../server/services/yinheVideoAdapter.js');
  const parsed = yinheTask(
    { baseUrl: base, apiKey: 'sk_live_test' },
    { id: 'hj_task_processing_1', status: 'processing' },
    'hj_task_processing_1',
  );
  expect(parsed).toEqual({
    status: 'processing',
    progress: undefined,
    resultUrl: '',
    error: '',
  });
});
