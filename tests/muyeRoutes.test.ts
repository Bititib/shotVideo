import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { apiTokens, contents, modelPricing, models, tiers, tierModelAccess, users } from '../server/db/schema.js';
import apiRoutes from '../server/routes/v1.js';
import videoRoutes from '../server/routes/video.js';
import { ChannelService } from '../server/services/channelService.js';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService.js';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

const localFetch = globalThis.fetch;
const model = 'atria-seedance-2.5-full';
const imageModel = 'rigel-gpt-image-2.6-sunburst';
const tokenKey = 'sk-muye-local-rejection-test';
const last = () => db.select().from(contents).all().at(-1)!;
let server: Server, origin: string;
beforeAll(async () => {
  db.insert(tiers).values({id: 1, name: 'free', displayName: 'Test', allowedFeatures: '["video","image","image_gen"]', dailyQuota: -1}).run();
  db.insert(users).values({id: 1, username: 'test', email: 'test@example.invalid', passwordHash: 'unused', balance: 100}).run();
  db.insert(apiTokens).values({userId: 1, name: 'API test', tokenKey, balance: 10}).run();
  db.insert(apiTokens).values({userId: 1, name:'Other', tokenKey:tokenKey+'2', balance:10}).run();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({data: [
    {id:model,type:'video',capabilities:['text-to-video'],parameters:{resolutions:['720p']}},
    {id:imageModel,type:'image',capabilities:['text-to-image'],parameters:{resolutions:['2K']}}
  ]})));
  const channel = ChannelService.createChannel({ name: '牧野测试', type: 'muye', baseUrl: 'https://muye.si/v1', apiKey: 'test-key' });
  await ChannelService.syncModels(channel);
  for (const id of [model,imageModel]) {
    const enabled = db.update(models).set({isActive: 1}).where(eq(models.modelId,id)).returning().get()!;
    db.insert(tierModelAccess).values({tierId: 1, modelId: enabled.id}).run();
    db.insert(modelPricing).values({modelPattern:id,billingType:'per_call',inputPrice:2}).run();
  }
  const app = express();
  app.use(express.json());
  app.use('/api/video', videoRoutes);
  app.use('/v1', apiRoutes);
  server = await new Promise<Server>(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  sqlite.close();
});

function rejectModel() {
  const submit = vi.fn(() => Response.json({error: {code: 'model_not_found', message: '模型不存在或未启用，请检查 model 是否为后台模型编码或接入模型名'}}, {status: 400}));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/video/generate')) return localFetch(origin + '/api/video/generate', init);
    expect(url).toBe('https://muye.si/v1/videos');
    expect(init?.method).toBe('POST');
    return submit();
  });
  return submit;
}

it('refunds the API token exactly once after a model rejection', async () => {
  const submit = rejectModel();
  const response = await localFetch(origin + '/v1/videos', {
    method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenKey},
    body: JSON.stringify({model, prompt: '海浪', seconds: 10, resolution: '720p', aspect_ratio: '9:16'}),
  });
  expect(response.ok, await response.text()).toBe(true);
  await vi.waitFor(() => expect(last().status).toBe('failed'));
  resumeSpecificationTasks(); resumeSpecificationTasks();
  expect(JSON.parse(last().metadata)).toMatchObject({billingStatus: 'refunded', requiresReview: false, error: expect.stringContaining('model_not_found')});
  expect(submit).toHaveBeenCalledOnce();
  expect(db.select().from(apiTokens).all()[0].balance).toBe(10);
  expect(db.select().from(users).all()[0].balance).toBe(100);
});

it('ends a disabled-model batch item without resubmitting even with automatic retries enabled', async () => {
  const submit = rejectModel();
  const batch = batchStore.create(1, 'disabled-muye-batch', {
    name: '牧野批量测试', model, resolution: '720p', video_length: 10, aspect_ratio: '9:16',
    creatives: [{prompt: '海浪', count: 1, reference_images: [], reference_videos: [], audio_urls: []}],
    autoRetry: true, maxRetries: 2,
  }, 2, origin);
  tickVideoBatches();
  await vi.waitFor(() => {
    tickVideoBatches();
    expect(batchStore.detail(batch, 1).items[0]).toMatchObject({status: 'failed', billing_state: 'refunded', attempts: 1});
  });
  resumeSpecificationTasks(); tickVideoBatches();
  expect(submit).toHaveBeenCalledOnce();
  expect(db.select().from(users).all()[0].balance).toBe(100);
});

it('returns a local image handle on timeout and isolates the original token during recovery',async()=>{
  vi.stubGlobal('fetch',vi.fn(async (url:string,init:RequestInit)=>{
    if (init.method === 'POST' && url === 'https://muye.si/v1/images/generations')
      return Response.json({error:{code:'task_timeout',task_id:'image_private_402'}},{status:504});
    expect(url).toBe('https://muye.si/v1/tasks/image_private_402');
    return Response.json({id:'image_private_402',type:'image',status:'failed',error:{code:'generation_failed',message:'error'}});
  }));
  const headers = {'Content-Type':'application/json',Authorization:'Bearer '+tokenKey};
  const response = await localFetch(origin+'/v1/images/generations',{method:'POST',headers,
    body:JSON.stringify({model:imageModel,prompt:'海浪',resolution:'2K',aspect_ratio:'1:1'})});
  const handle = await response.json() as any;
  expect(response.status,JSON.stringify(handle)).toBe(202);
  expect(handle.id).toBe('task_'+last().id);
  expect(JSON.stringify(handle)).not.toContain('image_private');
  expect((await localFetch(handle.status_url,{headers:{Authorization:'Bearer '+tokenKey+'2'}})).status).toBe(404);
  resumeSpecificationTasks();
  await vi.waitFor(()=>expect(last().status).toBe('failed'));
  expect(await (await localFetch(handle.status_url,{headers})).json()).toMatchObject({status:'failed'});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(db.select().from(apiTokens).all().map(t=>t.balance)).toEqual([10,10]);
});
