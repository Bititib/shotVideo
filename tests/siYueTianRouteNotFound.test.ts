import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { apiTokens, contents, modelPricing, models, tiers, tierModelAccess, users } from '../server/db/schema.js';
import apiRoutes from '../server/routes/v1.js';
import videoRoutes from '../server/routes/video.js';
import { ChannelService } from '../server/services/channelService.js';
import { saveSiYueTianModelConfiguration } from '../server/services/siYueTianModelConfigurationService.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService.js';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { attachAdminSiYueTianTraces } from '../server/services/siYueTianSubmissionAudit.js';
import { videoReviewKind } from '../shared/videoReview.js';
import { siYueTianVideoCredential } from '../server/services/siYueTianMinimaxAdapter.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

const localFetch = globalThis.fetch;
const model = 'configured-router-video', upstreamModel = 'provider-router-video';
const tokenKey = 'sk-siyuetian-router-test';
const last = () => db.select().from(contents).all().at(-1)!;
const wallet = () => db.select().from(users).all()[0].balance;
let server: Server, origin: string, channelId: number;

beforeAll(async () => {
  db.insert(tiers).values({id:1,name:'free',displayName:'Test',allowedFeatures:'["video"]',dailyQuota:-1}).run();
  db.insert(users).values({id:1,username:'test',email:'test@example.invalid',passwordHash:'unused',balance:100}).run();
  db.insert(apiTokens).values({userId:1,name:'API test',tokenKey,balance:10}).run();
  vi.stubGlobal('fetch', vi.fn(async (url:string) => url.endsWith('/v1/models')
    ? Response.json({data:[{id:upstreamModel}]}) : Response.json({
      supported_endpoint:{'openai-video':{path:'/v1/videos',method:'POST'}},
      data:[{model_name:upstreamModel,supported_endpoint_types:['openai-video']}],
    })));
  const channel = ChannelService.createChannel({name:'四月天',type:'openai',baseUrl:'https://llm.chre3.com',apiKey:'test-only-key'});
  channelId = channel;
  await saveSiYueTianModelConfiguration(channel,{modelId:model,upstreamModel,displayName:'后台视频',enabled:true,
    routeEnabled:true,limits:defaultRoutingLimits()},null);
  const enabled = db.update(models).set({isActive:1}).where(eq(models.modelId,model)).returning().get()!;
  db.insert(tierModelAccess).values({tierId:1,modelId:enabled.id}).run();
  db.insert(modelPricing).values({modelPattern:model,billingType:'per_call',inputPrice:3}).run();
  const app = express(); app.use(express.json()); app.use('/api/video',videoRoutes); app.use('/v1',apiRoutes);
  server = await new Promise<Server>(resolve => {const instance = app.listen(0,'127.0.0.1',() => resolve(instance));});
  origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
});
afterEach(() => {vi.unstubAllGlobals();vi.restoreAllMocks();});
afterAll(async () => {
  if (server) {server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve()));}
  sqlite.close();
});

function reply(body = '404 page not found', status = 404) {
  const submit = vi.fn(async () => new Response(body,{status,headers:{'x-request-id':'req-router-test'}}));
  vi.stubGlobal('fetch', async (url:string,init?:RequestInit) => {
    if (url.endsWith('/api/video/generate')) return localFetch(origin + '/api/video/generate',init);
    expect(url).toBe('https://llm.chre3.com/v1/videos');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body)).model).toBe(upstreamModel);
    return submit();
  });
  return submit;
}

it('ends an authenticated API order on POST router 404 and refunds only its original token', async () => {
  const submit = reply();
  const response = await localFetch(origin + '/v1/videos',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tokenKey},
    body:JSON.stringify({model,prompt:'海浪',seconds:10,resolution:'720p',aspect_ratio:'16:9'}),
  });
  expect(response.ok).toBe(true);
  const handle = await response.json();
  expect(handle).toMatchObject({model,id:expect.stringMatching(/^task_/)});
  await vi.waitFor(() => expect(last().status).toBe('failed'));
  resumeSpecificationTasks();resumeSpecificationTasks();
  const row = last(),meta = JSON.parse(row.metadata);
  expect(row.cost).toBe(0);
  expect(meta).toMatchObject({requiresReview:false,billingStatus:'refunded',reviewKind:null,
    siYueTianRejection:{kind:'route_not_found',httpStatus:404}});
  expect(meta.error).toContain('404 page not found');expect(meta.error).not.toContain('待核实');
  expect(videoReviewKind(meta)).toBeNull();
  const poll = await localFetch(origin+'/v1/videos/'+encodeURIComponent(handle.id),{headers:{Authorization:'Bearer '+tokenKey}});
  expect(await poll.json()).toMatchObject({status:'failed'});
  attachAdminSiYueTianTraces(sqlite,[row]);
  expect(row).toMatchObject({siYueTianTrace:{stage:'rejected',httpStatus:404,requestId:'req-router-test'}});
  expect(submit).toHaveBeenCalledOnce();
  expect(db.select().from(apiTokens).all()[0].balance).toBe(10);expect(wallet()).toBe(100);
});

it('refunds a configured-model batch router rejection once without scheduling another paid attempt', async () => {
  const submit = reply();
  const batch = batchStore.create(1,'siyuetian-route-404-batch',{
    name:'路由拒绝批次',model,resolution:'720p',video_length:10,aspect_ratio:'16:9',
    creatives:[{prompt:'海浪',count:1,reference_images:[]}],autoRetry:true,maxRetries:2,
  },3,origin);
  expect(wallet()).toBe(97);
  tickVideoBatches();
  await vi.waitFor(() => {
    tickVideoBatches();
    expect(batchStore.detail(batch,1).items[0]).toMatchObject({status:'failed',billing_state:'refunded',attempts:1,retry_count:0});
  });
  resumeSpecificationTasks();tickVideoBatches();tickVideoBatches();
  expect(last()).toMatchObject({status:'failed',cost:0});
  const meta = JSON.parse(last().metadata);
  expect(meta).toMatchObject({billingStatus:'refunded',queueRefunded:true,batchConfirmedFailure:true});
  expect(meta.requiresReview).not.toBe(true);expect(videoReviewKind(meta)).toBeNull();
  expect(submit).toHaveBeenCalledOnce();expect(wallet()).toBe(100);
});

it('settles a persisted batch rejection after restart and clears the obsolete review flags', () => {
  const upstream = vi.fn();vi.stubGlobal('fetch',upstream);
  const batch = batchStore.create(1,'siyuetian-rejected-before-restart',{
    name:'重启恢复拒绝记录',model,resolution:'720p',video_length:10,aspect_ratio:'16:9',
    creatives:[{prompt:'海浪',count:1,reference_images:[]}],autoRetry:true,maxRetries:2,
  },3,origin);
  const item = batchStore.claim(batchStore.detail(batch,1).items[0].id)!;
  const contentId = batchStore.attach(item.id,item.attempts,1,() => Number(db.insert(contents).values({
    userId:1,type:'video',modelId:model,title:'恢复已拒绝的提交',status:'review',cost:0,
    metadata:JSON.stringify({managedSpecification:true,channelId,actualModel:model,requestedModel:model,
      siYueTianVideoCredential:siYueTianVideoCredential(ChannelService.getChannelRaw(channelId)!),
      batchId:batch,batchItemId:item.id,batchAttempt:item.attempts,batchReservedAmount:3,reservedCost:3,
      videoSubmissionState:'rejected',videoSubmissionAttempt:'original-post',requiresReview:true,reviewKind:'submission',
      billingStatus:'batch_reserved',siYueTianRejection:{kind:'route_not_found',attempt:'original-post',httpStatus:404,
        message:'四月天原提交 HTTP 404：404 page not found'},
    }),
  }).run().lastInsertRowid));
  resumeSpecificationTasks();tickVideoBatches();resumeSpecificationTasks();tickVideoBatches();
  expect(batchStore.item(item.id)).toMatchObject({content_id:contentId,status:'failed',billing_state:'refunded',retry_count:0});
  expect(JSON.parse(last().metadata)).toMatchObject({requiresReview:false,reviewKind:null,billingStatus:'refunded'});
  expect(wallet()).toBe(100);expect(upstream).not.toHaveBeenCalled();
});

it('keeps a non-JSON 502 batch on its original reservation without refund or resubmission', async () => {
  const submit = reply('404 page not found',502);
  const batch = batchStore.create(1,'siyuetian-unknown-batch',{
    name:'未知回执批次',model,resolution:'720p',video_length:10,aspect_ratio:'16:9',
    creatives:[{prompt:'海浪',count:1,reference_images:[]}],autoRetry:true,maxRetries:2,
  },3,origin);
  tickVideoBatches();
  await vi.waitFor(() => {
    tickVideoBatches();
    expect(batchStore.detail(batch,1).items[0]).toMatchObject({status:'review',billing_state:'reserved',attempts:1,retry_count:0});
  });
  resumeSpecificationTasks();tickVideoBatches();tickVideoBatches();
  expect(submit).toHaveBeenCalledOnce();expect(wallet()).toBe(97);
});
