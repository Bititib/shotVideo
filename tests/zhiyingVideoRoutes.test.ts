import { decemberRows, full26Row } from './helpers/zhiyingDecemberModels.js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({
  downloadAndLocalizeVideo: vi.fn(async () => '/uploads/videos/zhiying-test.mp4'),
}));
import { db, sqlite } from '../server/db/index.js';
import { apiTokens, contents, models, modelPricing, tiers, users } from '../server/db/schema.js';
import { env } from '../server/config/env.js';
import { ChannelService } from '../server/services/channelService.js';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService.js';
import videoRouter from '../server/routes/video.js';
import channelsRouter from '../server/routes/channels.js';
import { recordPublicModelReview } from '../server/services/publicModelMetadataService.js';
import { getStandardDeveloperModels } from '../server/services/developerModelService.js';
import { getModelSpecification } from '../server/services/modelRoutingService.js';
import batchRouter from '../server/routes/videoBatches.js';
import apiRouter from '../server/routes/v1.js';
import { privateReferences } from '../server/middleware/privateReferences.js';
import { privateMediaStore } from '../server/routes/media.js';
import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';
import { ZHIYING_BASE_URL, ZHIYING_VIDEO_MODELS } from '../shared/zhiyingVideo.js';
import { bindReferences, resolveReferenceMentions } from '../client/src/canvas/referenceMentions';
import { matchAssets, prepareSelection } from '../client/src/utils/smartReferences';
import { bindDraftReferences, submissionPrompt } from '../client/src/pages/analysis/generationDraftReferences';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { newNode } from '../client/src/canvas/model';
vi.mock('../server/services/videoDurationProbe.js', () => ({ probeVideoBufferDuration: vi.fn(async () => 1) }));

import { manualId, manualUpstream, manualCatalogRow } from './helpers/zhiyingManualModel.js';
import { documentedZhiyingRows } from './helpers/zhiyingDocumentedModels.js';
import { novemberZhiyingRows } from './helpers/zhiyingNovemberModels.js';
import { probeVideoBufferDuration } from '../server/services/videoDurationProbe.js';
import { zhiyingCatalogProfile } from '../server/services/zhiyingCatalogProfile.js';
import { saveZhiyingModelConfiguration } from '../server/services/zhiyingModelConfigurationService.js';
const localFetch = globalThis.fetch;
const token = 'sk-zhiying-local-test';
const websiteToken = jwt.sign({ userId: 1, role: 'user' }, env.JWT_SECRET);
const [line1, line2] = ZHIYING_VIDEO_MODELS;
const legacy26Row = { ...manualCatalogRow, id: 'seedance-2.6-line1', create_endpoint: '/v1/seedance26-line1/generations',
  status_endpoint: '/v1/seedance26-line1/generations/{task_id}' };
const originalPort = env.PORT;
let server: Server, origin: string;
const created: Array<{ payload: Record<string, any>; key: string | null }> = [];
const uploaded: Buffer[] = [];
let reject: boolean;
let readCatalog: () => Response;

function call(path: string, body?: object, key?: string) {
  return localFetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + (path.startsWith('/v1/') ? token : websiteToken),
      'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const accountBalance = () => db.select().from(users).get()!.balance;
const tokenBalance = () => db.select().from(apiTokens).get()!.balance;

function expireBatchUndoWindow(result: { serverNow: number; items: Array<{ id: number; next_run: number }> }) {
  const [item] = result.items;
  expect(item.next_run - result.serverNow).toBeGreaterThan(8000);
  tickVideoBatches();
  expect(batchStore.item(item.id)).toMatchObject({ status: 'queued', attempts: 0, billing_state: 'reserved' });
  expect(created).toHaveLength(0);
  expect(accountBalance()).toBe(98);
  // Advance only this item's deadline in the isolated DB. Keep the actual
  // scheduler, internal HTTP bridge and channel settlement running normally.
  expect(sqlite.prepare("UPDATE video_batch_items SET next_run=? WHERE id=? AND status='queued' AND next_run=?")
    .run(Date.now(), item.id, item.next_run).changes).toBe(1);
}

async function enableManual(row: Record<string, any> = manualCatalogRow) {
  const channel = ChannelService.getChannels().find(c => c.type === 'zhiying')!;
  await saveZhiyingModelConfiguration(channel.id, { modelId: manualId, upstreamModel: row.id,
    limits: zhiyingCatalogProfile(row).limits, enabled: true, routeEnabled: true }, null);
  db.update(models).set({ isActive: 1 }).where(eq(models.modelId, manualId)).run();
  db.insert(modelPricing).values({ modelPattern: manualId, billingType: 'per_call', inputPrice: 2 }).run();
}

function adminEditor() {
  db.insert(users).values({ id: 2, username: 'editor', email: 'editor@example.test', passwordHash: 'unused', role: 'super_admin' }).run();
  const authorization = 'Bearer ' + jwt.sign({ userId: 2, role: 'super_admin' }, env.JWT_SECRET);
  const channelId = ChannelService.getChannels().find(c => c.type === 'zhiying')!.id;
  const url = origin + '/api/admin/channels/' + channelId + '/zhiying-models';
  return {
    channelId,
    async read(modelId: string) {
      const response = await localFetch(url, { headers: { authorization } });
      expect(response.status).toBe(200);
      return (await response.json() as any[]).find(row => row.modelId === modelId);
    },
    rename(row: { modelId: string; version: string }, publicName: string, asUser = false) {
      return localFetch(url + '/name', { method: 'PUT',
        headers: { authorization: asUser ? 'Bearer ' + websiteToken : authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: row.modelId, version: row.version, publicName }) });
    },
  };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/channels', channelsRouter);
  app.use('/api/video', privateReferences, videoRouter);
  app.use('/api/video-batches', batchRouter);
  app.use('/v1', privateReferences, apiRouter);
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  env.PORT = (server.address() as AddressInfo).port;
  origin = 'http://127.0.0.1:' + env.PORT;
});
beforeEach(async () => {
  for (const {name} of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[]) {
    sqlite.exec(`DELETE FROM "${name}"`);
  }
  created.length = 0;
  uploaded.length = 0;
  vi.mocked(probeVideoBufferDuration).mockReset().mockResolvedValue(1);
  reject = false;
  readCatalog = () => Response.json({ data: [...ZHIYING_VIDEO_MODELS.map(id => ({id, media_type:'video', status:'available'})),
    manualCatalogRow, ...documentedZhiyingRows, ...novemberZhiyingRows, ...decemberRows] });
  db.insert(tiers).values({ id: 1, name: 'test', displayName: 'test', dailyQuota: -1, allowedFeatures: '["video"]' }).run();
  db.insert(users).values({ id: 1, username: 'test', email: 'video@example.test', passwordHash: 'unused', balance: 100 }).run();
  db.insert(apiTokens).values({ id: 1, userId: 1, tokenKey: token, name: 'test', balance: 100 }).run();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const target = new URL(url);
    if (target.origin === origin) return localFetch(url, init);
    if (target.origin !== ZHIYING_BASE_URL) throw new Error('Unexpected test destination: ' + target.origin);
    if (target.pathname === '/v1/models') return readCatalog();
    if (target.pathname === '/v1/files' && init?.method === 'POST') {
      const file = (init.body as FormData).get('file') as Blob;
      uploaded.push(Buffer.from(await file.arrayBuffer()));
      return Response.json({id:'file_' + uploaded.length}, {status:201});
    }
    if (target.pathname.endsWith('/generations') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      const path = [legacy26Row, ...decemberRows].find(row => row.id === payload.model)?.create_endpoint || '/v1/generations';
      if (target.pathname !== path) throw new Error('Incorrect model path: ' + target.pathname);
      created.push({payload, key: new Headers(init.headers).get('Idempotency-Key')});
      if (reject) return Response.json({ error: { code: 'insufficient_points', message: '测试渠道积分不足', request_id: 'req_balance' } }, {status:402});
      return Response.json({id:'video_task_abcdefghijklmn', object:'video', model:payload.model, status:'succeeded', cost_points:498,
        result_url:'https://cdn.example.test/original.mp4?sig=test'}, {status:202});
    }
    if (target.pathname === '/v1/generations/video_task_abcdefghijklmn') return Response.json({id:'video_task_abcdefghijklmn', object:'video', status:'succeeded', result_url:'https://cdn.example.test/original.mp4?sig=test'});
    throw new Error('Unexpected Zhiying API path: ' + target.pathname);
  }));
  const id = ChannelService.createChannel({name:'test',type:'zhiying',baseUrl:ZHIYING_BASE_URL,apiKey:'upstream-test-only'});
  await ChannelService.syncModels(id);
  db.update(models).set({isActive:1}).run();
  for (const modelPattern of ZHIYING_VIDEO_MODELS) db.insert(modelPricing).values({modelPattern,billingType:'per_call',inputPrice:2,outputPrice:0}).run();
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => {
  env.PORT = originalPort;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  sqlite.close();
});

it.each([[line1, 'Lx-Seedance2.5-1'], [line2, 'Lx-Seedance2.5-2']])('uses the advertised defaults through the website for %s', async (model, name) => {
  const resolution = '720p';
  const catalog = await (await call('/api/video/models')).json() as any[];
  expect(catalog.find(m => m.id === model)).toMatchObject({name,routingLimits:{defaultSeconds:30,resolutions:[resolution]}});
  expect(catalog).not.toContainEqual(expect.objectContaining({id:'SD-特价'}));
  const input = {model, prompt:'有阳光的山谷'};
  const quote = await call('/api/video/validate', input);
  expect(await quote.json()).toMatchObject({valid:true,unitCost:2});
  expect(created).toHaveLength(0);
  expect(accountBalance()).toBe(100);
  const stream = await (await call('/api/video/generate', input)).text();
  expect(stream).toContain('"type":"complete"');
  expect(created).toHaveLength(1);
  expect(created[0].payload).toMatchObject({model, resolution, duration:30, aspect_ratio:'16:9'});
  expect(created[0].key?.length).toBeGreaterThanOrEqual(8);
  expect(accountBalance()).toBe(98);
});
it.each(['/api/video/generate','/v1/videos'])('keeps headings literal through validation, dispatch and saved payload on %s', async endpoint => {
  const prompt = '【参考视频2】参考图片1 参考音频3 [ref_video_2]\n视频 2：图片1、音频3都是标题，镜头推近海面。';
  const input = {model:line1,prompt};
  if (endpoint === '/api/video/generate') expect((await call('/api/video/validate',input)).ok).toBe(true);
  const response = await call(endpoint,input);
  expect(response.ok).toBe(true);
  await response.text();
  await vi.waitFor(()=>expect(db.select().from(contents).get()?.status).toBe('completed'));
  expect(uploaded).toEqual([]);
  expect(created).toHaveLength(1);
  expect(created[0].payload.prompt).toBe(prompt);
  expect(JSON.parse(db.select().from(contents).get()!.metadata).zhiyingPayload.prompt).toBe(prompt);
});
it.each(['/api/video/generate','/v1/videos'])('still rejects explicit missing media alongside a heading before billing on %s', async endpoint => {
  for (const token of ['@图片2','@视频2','@音频2','@参考视频2','@[ref_video_2]']) {
    const response = await call(endpoint,{model:line1,prompt:'【视频2】跟随 '+token});
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('没有对应素材');
  }
  expect(created).toEqual([]);
  expect(uploaded).toEqual([]);
  expect(accountBalance()).toBe(100);
  expect(tokenBalance()).toBe(100);
});
it.each([line1, line2].flatMap(model => ['/api/video/generate','/v1/videos'].map(endpoint => ({model,endpoint}))))('keeps two distinct audio uploads and numbered prompt through $model $endpoint', async ({model,endpoint}) => {
  const audio2 = Buffer.from('ID3second-speaker');
  const audio1 = Buffer.from('ID3first-speaker');
  const prompt = '@参考音频2用于甲的音色，@参考音频1用于乙的音色';
  const result = await call(endpoint, {model,prompt,audio_urls:[audio2,audio1].map(bytes => 'data:audio/mpeg;base64,' + bytes.toString('base64'))});
  expect(result.ok).toBe(true);
  await result.text();
  await vi.waitFor(() => expect(created).toHaveLength(1));
  expect(uploaded).toEqual([audio2,audio1]);
  expect(created[0].payload).toMatchObject({model,prompt:'@Audio2用于甲的音色，@Audio1用于乙的音色',reference_audios:['file_1','file_2']});
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  const metadata = JSON.parse(db.select().from(contents).get()!.metadata);
  expect(metadata.zhiyingPayload).toMatchObject({prompt:'@Audio2用于甲的音色，@Audio1用于乙的音色',reference_audios:['file_1','file_2']});
});
it.each([line1,line2].flatMap(model => ['/api/video/generate','/v1/videos'].map(endpoint => ({model,endpoint}))))('binds all three native media kinds after canvas reorder: $model $endpoint', async ({model,endpoint}) => {
  const bytes = {image:Buffer.from([137,80,78,71,13,10,26,10,0]),video:Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109]),audio:Buffer.from('ID3voice')};
  const mime = {image:'image/png',video:'video/mp4',audio:'audio/mpeg'};
  const original = (['image','video','audio'] as const).flatMap(kind => [1,2].map(n => ({...newNode(kind,{x:0,y:0}),id:kind+n,
    src:`data:${mime[kind]};base64,${Buffer.concat([bytes[kind],Buffer.from([n])]).toString('base64')}`})));
  const nodes = [...original].reverse();
  const resolved = resolveReferenceMentions('@图片1 @视频1 @音频1；@图片2 @视频2 @音频2',bindReferences({},original),nodes,{kind:'video',videoMode:'multimodal'});
  expect(resolved.error).toBe('');
  const list = (kind:string) => nodes.filter(n=>n.kind===kind).map(n=>n.src);
  const response = await call(endpoint,{model,prompt:resolved.prompt,reference_images:list('image'),reference_videos:list('video'),audio_urls:list('audio')});
  expect(response.ok).toBe(true); await response.text();
  await vi.waitFor(()=>expect(created).toHaveLength(1));
  expect(created[0].payload).toMatchObject({prompt:'@Image2 @Video2 @Audio2；@Image1 @Video1 @Audio1',
    reference_images:['file_1','file_2'],reference_videos:['file_3','file_4'],reference_audios:['file_5','file_6']});
  expect(uploaded.map(b=>b.at(-1))).toEqual([2,1,2,1,2,1]);
  await vi.waitFor(()=>expect(db.select().from(contents).get()?.status).toBe('completed'));
});
it.each([line1, line2].flatMap(model => ['/api/video/generate','/v1/videos'].flatMap(endpoint => [0,1].map(count => ({model,endpoint,count})))))('rejects dangling audio references before charging: $model $endpoint $count audio', async ({model,endpoint,count}) => {
  const audio = 'data:audio/mpeg;base64,' + Buffer.from('ID3speaker').toString('base64');
  const result = await call(endpoint, {model,prompt:'@参考音频1用于甲，@参考音频2用于乙',audio_urls:Array(count).fill(audio)});
  expect(result.status).toBe(400);
  expect(await result.text()).toContain('没有对应素材');
  expect(uploaded).toHaveLength(0);
  expect(created).toHaveLength(0);
  expect(accountBalance()).toBe(100);
  expect(tokenBalance()).toBe(100);
});
it('checks each dedicated line and rejects unsupported batch assets before reservation', async () => {
  for (const prompt of ['@参考图片1', '@参考视频1', '@参考音频0', '@参考音频10', '音色参考@参考音频2']) {
    const response = await call('/api/video/validate', {model:line1,prompt});
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('没有对应素材');
  }
  const prompt = '山'.repeat(20001);
  expect((await call('/api/video/validate', {model:line1,prompt})).status).toBe(400);
  expect((await call('/api/video/validate', {model:line2,prompt})).status).toBe(200);
  const batch = {name:'test',model:line1,resolution:'720p',aspect_ratio:'16:9',video_length:30,autoRetry:false,maxRetries:0,
    creatives:[{prompt:'sea',count:1,first_frame:'https://media.example/first.jpg'}]};
  expect((await call('/api/video-batches/quote',batch)).status).toBe(400);
  expect((await call('/v1/videos',{model:line2,prompt:'test',aspect_ratio:'4:3'})).status).toBe(400);
  expect((await call('/v1/videos',{model:'SD-特价',prompt:'test'})).ok).toBe(false);
  expect(created).toHaveLength(0);
  expect(accountBalance()).toBe(100);
  expect(tokenBalance()).toBe(100);
});
it('preserves the external task ID and charges once for repeated submissions', async () => {
  const input = { model:'Lx-Seedance2.5-2', prompt:'test', seconds:7, ratio:'21:9' };
  db.update(apiTokens).set({allowedModels:'["Lx-Seedance2.5-2"]'}).run();
  const first = await (await call('/v1/videos',input,'site-idem-01')).json() as any;
  expect(first.id).toMatch(/^task_req_/);
  expect(first.model).toBe(input.model);
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  const repeat = await call('/v1/videos',{...input,model:line2},'site-idem-01');
  expect(repeat.headers.get('X-Idempotency-Replayed')).toBe('true');
  expect(await repeat.json()).toMatchObject({id:first.id,status:'completed',model:input.model});
  expect(created).toHaveLength(1);
  expect(created[0].payload).toMatchObject({model:line2,duration:7,aspect_ratio:'21:9'});
  expect(tokenBalance()).toBe(98);
});

it.each([
  { internal: manualId, old: manualId, upstream: manualUpstream },
  { internal: line1, old: 'Lx-Seedance2.5-1', upstream: line1 },
])('renames $old without changing routing, history, access or the idempotency key', async ({ internal, old, upstream }) => {
  if (internal === manualId) await enableManual();
  const model = db.select().from(models).where(eq(models.modelId, internal)).get()!;
  recordPublicModelReview(model.id, true);
  const editor = adminEditor(), next = 'Lx-Seedance-renamed';
  const snapshot = () => ({
    pricing: db.select().from(modelPricing).where(eq(modelPricing.modelPattern, internal)).get(),
    mapping: ChannelService.getChannelRaw(editor.channelId)!.modelMapping,
    spec: getModelSpecification(internal),
    history: db.select().from(contents).all(),
  });
  const only = (id: string) => db.update(apiTokens).set({ allowedModels: JSON.stringify([id]) }).run();
  only(old);
  const input = { model: old, prompt: 'a calm sea' };
  const original = await (await call('/v1/videos', input, 'rename-original')).json() as any;
  expect(original).toMatchObject({ model: old, id: expect.stringMatching(/^task_req_/) });
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  const before = snapshot();
  expect(JSON.parse(before.history[0].metadata)).toMatchObject({ publicModelName: old, upstreamModel: upstream });
  const offline = vi.fn(() => new Response('catalog offline', { status: 503 }));
  readCatalog = offline;
  const saved = await editor.read(internal);
  expect((await editor.rename(saved, next, true)).status).toBe(403);
  expect((await editor.rename(saved, 'Lx-Seedance2.5-2')).status).toBe(409);
  const renamed = await editor.rename(saved, next);
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toMatchObject({ modelId: internal, publicName: next, upstreamModel: upstream });
  expect((await editor.rename(saved, 'Lx-Stale')).status).toBe(409);
  expect(await editor.read(internal)).toMatchObject({ publicName: next, upstreamModel: upstream });
  expect(snapshot()).toEqual(before);

  const web = await (await call('/api/video/models')).json() as any[];
  expect(web.find(m => m.id === internal)).toMatchObject({ name: next, canonical_id: next });
  expect(getStandardDeveloperModels().items).toContainEqual(expect.objectContaining({ name: next, id: next, canonicalId: next }));
  const api = await (await call('/v1/models')).json() as any;
  expect(api.data.map((m: any) => [m.id, m.name, m.canonical_id])).toEqual([[next, next, next]]);
  const price = { model: next, display_name: next, canonical_id: next, matched_pattern: next, unit_price: 2 };
  expect((await (await call('/v1/pricing')).json() as any).data).toEqual([expect.objectContaining(price)]);
  for (const name of [old, next]) expect(await (await call('/v1/pricing/' + name)).json()).toMatchObject(price);
  const status = { id: original.id, status: 'completed', model: next };
  expect(await (await call('/v1/videos/' + original.id)).json()).toMatchObject(status);
  const replay = await call('/v1/videos', { ...input, model: next }, 'rename-original');
  expect(replay.headers.get('X-Idempotency-Replayed')).toBe('true');
  expect(await replay.json()).toMatchObject(status);
  expect(created).toHaveLength(1);
  expect(tokenBalance()).toBe(98);

  for (const [allowed, requested] of [[old, next], [next, old]]) {
    only(allowed);
    const result = await call('/v1/videos', { ...input, model: requested }, 'fresh-' + requested);
    expect(result.ok).toBe(true);
    const task = await result.json() as any;
    expect(task.model).toBe(next);
    await vi.waitFor(async () => expect(await (await call('/v1/videos/' + task.id)).json()).toMatchObject({ status: 'completed', model: next }));
  }
  only('Lx-Seedance2.5-2');
  for (const name of [old, next]) {
    expect((await call('/v1/videos', { ...input, model: name }, 'forbidden-' + name)).status).toBe(403);
    expect((await call('/v1/pricing/' + name)).status).toBe(404);
  }
  expect(created.map(task => task.payload.model)).toEqual([upstream, upstream, upstream]);
  const receipts = db.select().from(contents).orderBy(contents.id).all();
  expect(receipts.map(row => JSON.parse(row.metadata).publicModelName)).toEqual([old, next, next]);
  expect(tokenBalance()).toBe(94);
  expect(offline).not.toHaveBeenCalled();
});

it('keeps a reserved batch on the same route after two renames and accepts each public name for new quotes', async () => {
  await enableManual();
  const editor = adminEditor();
  const batch = { name: 'rename', model: manualId, resolution: '720p', aspect_ratio: '16:9', video_length: 5,
    autoRetry: false, maxRetries: 0, creatives: [{ prompt: 'sea', count: 1 }] };
  const result = await (await call('/api/video-batches', { ...batch, requestKey: 'batch-rename-001', expectedUnitCost: 2 })).json() as any;
  expect(result.items).toHaveLength(1);
  for (const name of ['Lx-Intermediate', 'Lx-Final']) {
    expect((await editor.rename(await editor.read(manualId), name)).status).toBe(200);
  }
  // An intermediate name is neither the original database key nor the current public ID.
  db.update(apiTokens).set({ allowedModels: '["Lx-Intermediate"]' }).run();
  expect((await (await call('/v1/models')).json() as any).data.map((item: any) => item.id)).toEqual(['Lx-Final']);
  for (const model of [manualId, 'Lx-Intermediate', 'Lx-Final']) {
    expect(await (await call('/v1/pricing/' + model)).json()).toMatchObject({ model: 'Lx-Final', unit_price: 2 });
    expect(await (await call('/api/video-batches/quote', { ...batch, model })).json()).toMatchObject({ unitCost: 2 });
    expect(await (await call('/api/video/validate', { model, prompt: 'sea' })).json()).toMatchObject({ valid: true, unitCost: 2 });
  }
  expireBatchUndoWindow(result);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(result.items[0].id).status).toBe('completed'); });
  expect(created.map(task => task.payload.model)).toEqual([manualUpstream]);
  expect(accountBalance()).toBe(98);
  expect(await (await call('/api/video/generate', { model: 'Lx-Final', prompt: 'blue sky' })).text()).toContain('"type":"complete"');
  expect(created.map(task => task.payload.model)).toEqual([manualUpstream, manualUpstream]);
  expect(accountBalance()).toBe(96);
  const api = await call('/v1/videos', { model: 'Lx-Intermediate', prompt: 'cloud' });
  expect(await api.json()).toMatchObject({ model: 'Lx-Final' });
  await vi.waitFor(() => expect(db.select().from(contents).all().map(row => row.status)).toEqual(Array(3).fill('completed')));
  expect(tokenBalance()).toBe(98);
});

it.each([undefined, 'preexisting-key'])('reuses a saved display-name fingerprint across API ID forms (key %s)', async key => {
  const body = {model:'Lx-Seedance2.5-1', prompt:'同一原任务'};
  const first = await (await call('/v1/videos',body,key)).json() as any;
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));

  // Before this release, a request using the display name hashed that literal ID.
  const oldHash = createHash('sha256').update(JSON.stringify({body,files:{}})).digest('hex');
  sqlite.prepare('UPDATE api_video_requests SET fingerprint=? WHERE id=?').run(oldHash, first.id);
  const replay = await call('/v1/videos',{...body,model:line1},key);
  expect(replay.headers.get('X-Idempotency-Replayed')).toBe('true');
  expect(await replay.json()).toMatchObject({id:first.id,model:body.model,status:'completed'});
  expect(created).toHaveLength(1);
  expect(tokenBalance()).toBe(98);
});
it('carries a documented rejection through the real batch dispatcher and refunds exactly once', async () => {
  reject = true;
  const batch = {name:'batch', model:line1, aspect_ratio:'4:3', resolution:'720p', video_length:5,autoRetry:true,maxRetries:2,
    creatives:[{prompt:'批量',count:1,reference_images:[],audio_urls:[]}]};
  expect(await (await call('/api/video-batches/quote',batch)).json()).toMatchObject({unitCost:2,total:1});
  expect(created).toHaveLength(0);
  const result = await (await call('/api/video-batches',{...batch, requestKey:'batch-zhiying-0001',expectedUnitCost:2})).json() as any;
  expect(result.items).toHaveLength(1);
  expireBatchUndoWindow(result);
  const itemId = result.items[0].id;
  await vi.waitFor(() => {
    tickVideoBatches();
    expect(batchStore.item(itemId)).toMatchObject({status:'failed',billing_state:'refunded',attempts:1});
  });
  tickVideoBatches();
  expect(accountBalance()).toBe(100);
  expect(created).toHaveLength(1);
  const meta = JSON.parse(db.select().from(contents).get()!.metadata);
  expect(meta.error).toContain('测试渠道积分不足');
});

it('keeps private API materials scoped to the token owner, even when no login cookie is present', async () => {
  const store = privateMediaStore();
  const bytes = Buffer.from([137,80,78,71,13,10,26,10,32]);
  const mine = store.put(1, bytes, 'image/png', 'mine.png');
  const theirs = store.put(2, bytes, 'image/png', 'theirs.png');
  try {
    const body = { model: 'Lx-Seedance2.5-1', prompt: '傍晚', reference_images: ['/api/media/' + theirs.id] };
    expect((await call('/v1/videos', body)).status).toBe(400);
    expect(uploaded).toHaveLength(0);
    const accepted = await call('/v1/videos', {...body, reference_images: ['/api/media/' + mine.id]});
    expect(accepted.ok).toBe(true);
    await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
    expect(uploaded).toEqual([bytes]);
    expect(created[0].payload.reference_images).toEqual(['file_1']);
    expect(tokenBalance()).toBe(98);
  } finally {
    fs.rmSync(store.filePath(mine), {force:true});
    fs.rmSync(store.filePath(theirs), {force:true});
  }
});

it('dispatches every inline batch reference in its original order', async () => {
  const images = [24, 42].map(tail => Buffer.from([137,80,78,71,13,10,26,10,tail]));
  const batch = {name:'图序',model:line2,aspect_ratio:'16:9',resolution:'720p',video_length:7,autoRetry:false,maxRetries:0,
    creatives:[{prompt:'【参考视频2】海岸 图片2，使用 @图片1 和 @图片2',count:1,reference_images:images.map(b=>'data:image/png;base64,' + b.toString('base64'))}]};
  const quote = await call('/api/video-batches/quote',batch);
  expect(await quote.json()).toMatchObject({unitCost:2});
  expect(uploaded).toHaveLength(0);
  const result = await (await call('/api/video-batches',{...batch,requestKey:'batch-reference-order',expectedUnitCost:2})).json() as any;
  expect(result.items).toHaveLength(1);
  expireBatchUndoWindow(result);
  await vi.waitFor(() => {
    tickVideoBatches();
    expect(db.select().from(contents).get()?.status).toBe('completed');
  });
  expect(uploaded).toEqual(images);
  expect(created[0].payload).toMatchObject({duration:7,prompt:'【参考视频2】海岸 图片2，使用 @Image1 和 @Image2',reference_images:['file_1','file_2']});
  expect(accountBalance()).toBe(98);
});

function smartMedia(numberedNames = false) {
  const bytes = { image: Buffer.from([137,80,78,71,13,10,26,10,0]), video: Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109]), audio: Buffer.from('ID3voice') };
  const mime = { image: 'image/png', video: 'video/mp4', audio: 'audio/mpeg' };
  const titles = numberedNames
    ? { image: ['图片1.png', '图片2.png'], video: ['视频1.mp4', '视频2.mp4'], audio: ['音频1.mp3', '音频2.mp3'] }
    : { image: ['张三', '小红'], video: ['跑步', '跳跃'], audio: ['张三', '小红'] };
  const library = (['image', 'video', 'audio'] as const).flatMap(kind => titles[kind].map((title, i) => ({
    id: kind + i, kind, title, src: 'data:' + mime[kind] + ';base64,' + Buffer.concat([bytes[kind], Buffer.from([i + 1])]).toString('base64'),
  })));
  const plan = matchAssets(numberedNames ? '图片2.png @图片2.png、图片1.png @图片1.png、视频2.mp4 @视频2.mp4、视频1.mp4 @视频1.mp4、音频2.mp3 @音频2.mp3、音频1.mp3 @音频1.mp3。'
    : '@小红和@张三@跳跃，再@跑步，@张三说：“好”。@小红说：“行”。', [], library, { image: 9, video: 3, audio: 3 });
  const result = prepareSelection(plan, plan.groups.map(g => g.candidates[0]));
  const list = (kind: string) => result.additions.filter(a => a.kind === kind).map(a => a.src);
  const editorPrompt = bindDraftReferences(result, {prompt:plan.prompt});
  return { prompt: submissionPrompt(editorPrompt), editorPrompt, reference_images: list('image'), reference_videos: list('video'), audio_urls: list('audio') };
}

it.each([line1, line2])('keeps numbered filenames literal next to actual smart references on %s', async model => {
  const media = smartMedia(true);
  expect(media.prompt).toBe('图片2.png @Image1、图片1.png @Image2、视频2.mp4 @Video1、视频1.mp4 @Video2、音频2.mp3 @Audio1、音频1.mp3 @Audio2。');
  const response = await call('/api/video/generate', { model, ...media });
  expect(response.ok).toBe(true);
  await response.text();
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  expect(created[0].payload).toMatchObject({ prompt: media.prompt, reference_images: ['file_1','file_2'],
    reference_videos: ['file_3','file_4'], reference_audios: ['file_5','file_6'] });
  expect(uploaded.map(bytes => bytes.at(-1))).toEqual([2,1,2,1,2,1]);
  expect(created[0].payload).not.toHaveProperty('editorPrompt');
  expect(JSON.parse(db.select().from(contents).get()!.metadata).editorPrompt).toEqual(media.editorPrompt);
});

async function startSmartBatch(model: string) {
  const media = smartMedia();
  expect(media.prompt).toBe('@Image1和@Image2@Video1，再@Video2，@Audio1说：“好”。@Audio2说：“行”。');
  const batch = { name: '混合引用', model, aspect_ratio: '16:9', resolution: '720p', video_length: 7, autoRetry: false, maxRetries: 0,
    creatives: [{ ...media, count: 1, reference_videos: ['', ...media.reference_videos], audio_urls: [media.audio_urls[0], ' ', media.audio_urls[1]] }] };
  expect(await (await call('/api/video-batches/quote', batch)).json()).toMatchObject({ unitCost: 2, total: 1 });
  expect(uploaded).toHaveLength(0);
  const result = await (await call('/api/video-batches', { ...batch, requestKey: 'smart-batch-0001', expectedUnitCost: 2 })).json() as any;
  expect(result.items).toHaveLength(1);
  expireBatchUndoWindow(result);
  return { batchId: result.id, itemId: result.items[0].id, prompt: media.prompt, editorPrompt: media.editorPrompt };
}

it.each([line1, line2])('keeps independent image, video and audio order through batch submission and retry on %s', async model => {
  reject = true;
  const { batchId, itemId, prompt, editorPrompt } = await startSmartBatch(model);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(itemId).status).toBe('failed'); });
  expect(created[0].payload).toMatchObject({ prompt, reference_images: ['file_1','file_2'],
    reference_videos: ['file_3','file_4'], reference_audios: ['file_5','file_6'] });
  expect(uploaded.map(bytes => bytes.at(-1))).toEqual([2,1,2,1,1,2]);
  expect(accountBalance()).toBe(100);
  reject = false;
  const retry = await call('/api/video-batches/' + batchId + '/retry-failed', {
    requestKey: 'smart-batch-retry-0002', expectedRetry: { items: [{ id: itemId, attempts: 1 }], amount: 2 },
  });
  expect(retry.ok).toBe(true);
  expect(batchStore.item(itemId)).toMatchObject({ status: 'queued', billing_state: 'reserved' });
  sqlite.prepare('UPDATE video_batch_items SET next_run=0 WHERE id=?').run(itemId);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(itemId).status).toBe('completed'); });
  expect(created).toHaveLength(2);
  expect(created[1].payload).toMatchObject({ prompt, reference_images: ['file_7','file_8'],
    reference_videos: ['file_9','file_10'], reference_audios: ['file_11','file_12'] });
  expect(uploaded.slice(6).map(bytes => bytes.at(-1))).toEqual([2,1,2,1,1,2]);
  expect(created.every(task => !('editorPrompt' in task.payload))).toBe(true);
  expect(db.select().from(contents).all().map(row => JSON.parse(row.metadata).editorPrompt)).toEqual([editorPrompt,editorPrompt]);
  expect(accountBalance()).toBe(98);
});

it('recovers a lost batch receipt with the original file IDs, body and key and no additional uploads', async () => {
  const mockTransport = globalThis.fetch;
  let lost = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const response = await mockTransport(url, init);
    if (new URL(url).pathname === '/v1/generations' && !lost) {
      lost = true;
      throw new Error('simulated disconnect after submission');
    }
    return response;
  }));
  const { itemId, editorPrompt } = await startSmartBatch(line1);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(itemId).status).toBe('review'); });
  expect(created).toHaveLength(1);
  expect(created[0].key).toBeTruthy();
  expect(uploaded.map(bytes => bytes.at(-1))).toEqual([2,1,2,1,1,2]);
  sqlite.prepare("UPDATE contents SET metadata=json_set(metadata,'$.zhiyingResumeAt',0) WHERE id=?").run(batchStore.item(itemId).content_id);
  resumeSpecificationTasks();
  resumeSpecificationTasks();
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(itemId).status).toBe('completed'); });
  expect(created).toEqual([created[0], created[0]]);
  expect(created[0].payload).not.toHaveProperty('editorPrompt');
  expect(JSON.parse(db.select().from(contents).get()!.metadata).editorPrompt).toEqual(editorPrompt);
  expect(uploaded).toHaveLength(6);
  expect(accountBalance()).toBe(98);
});

it('uses the original credential for a legacy API download without a route snapshot', async () => {
  const result = await (await call('/v1/videos',{model:line2,prompt:'森林'})).json() as any;
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  const row = db.select().from(contents).get()!;
  const meta = JSON.parse(row.metadata);
  delete meta.upstreamResultUrl;
  delete meta.zhiyingCompletedReceipt;
  delete meta.zhiyingTransport;
  db.update(contents).set({metadata:JSON.stringify(meta)}).where(eq(contents.id,row.id)).run();
  const localize = vi.mocked(downloadAndLocalizeVideo);
  localize.mockClear();
  localize.mockRejectedValueOnce(new Error('test original task refresh'));
  expect((await call('/v1/videos/' + result.id + '/content')).status).toBe(502);
  expect(localize).toHaveBeenCalledWith('', 'video_task_abcdefghijklmn', line2,meta.channelId,meta.channelApiKeyId,undefined,meta.zhiyingCredential,
    undefined,undefined,undefined,undefined,undefined,{deliveryOnly:true});
  expect(created).toHaveLength(1);
  expect(tokenBalance()).toBe(98);
});

it('serves and enforces resolution-specific options locally for quotes, website and API submissions', async () => {
  const row = { ...manualCatalogRow, id: 'future-matrix', aspect_ratios: ['32:9', 'adaptive'],
    resolutions: { '720p': { durations: [5, 8] }, '2K': { durations: [10] } } };
  readCatalog = () => Response.json({ data: [row] });
  await enableManual(row);
  const offline = vi.fn(() => new Response('offline', { status: 503 }));
  readCatalog = offline;
  const info = (await (await call('/api/video/models')).json() as any[]).find(m => m.id === manualId);
  expect(info.validationRules.durationsByResolution).toEqual({ '720p': [5, 8], '2K': [10] });
  expect(JSON.stringify(info)).not.toContain(row.id);
  const input = { model: manualId, resolution: '2k', video_length: 5, aspect_ratio: '32:9', prompt: 'sea' };
  for (const endpoint of ['/api/video/quote', '/api/video/validate', '/api/video/generate', '/v1/videos']) {
    const response = await call(endpoint, input);
    expect(response.status).toBe(400);
  }
  expect(db.select().from(contents).all()).toHaveLength(0);
  expect(accountBalance()).toBe(100); expect(tokenBalance()).toBe(100);
  const allowed = { ...input, video_length: 10 };
  expect((await call('/api/video/quote', allowed)).ok).toBe(true);
  const response = await call('/v1/videos', allowed);
  expect(response.ok).toBe(true);
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  expect(created).toHaveLength(1);
  expect(created[0].payload).toMatchObject({ resolution: '2K', duration: 10, aspect_ratio: '32:9', model: row.id });
  expect(offline).not.toHaveBeenCalled();
});

it.each([legacy26Row, full26Row].flatMap(row => ['/api/video/validate', '/api/video/generate', '/v1/videos', '/api/video-batches']
  .map(endpoint => ({ row, endpoint }))))
('validates and runs $row.id from the saved profile with the catalog offline at $endpoint', async ({ row, endpoint }) => {
  const catalog = vi.fn(() => Response.json({ data: [row] }));
  readCatalog = catalog;
  await enableManual(row);
  expect(catalog).toHaveBeenCalledTimes(1);
  catalog.mockClear().mockImplementation(() => new Response('catalog offline', { status: 503 }));

  const submit = (video_length: number) => {
    const input = { model: manualId, resolution: '720p', aspect_ratio: '16:9', video_length };
    const creative = { prompt: 'A calm ocean at sunrise.', reference_images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'] };
    return call(endpoint, endpoint === '/api/video-batches' ? { ...input, name: 'snapshot', autoRetry: false, maxRetries: 0,
      creatives: [{ ...creative, count: 1 }], requestKey: 'snapshot-batch-test-' + video_length, expectedUnitCost: 2 } : { ...input, ...creative });
  };
  const invalid = await submit(31);
  expect(invalid.status).toBe(400);
  expect(db.select().from(contents).all()).toHaveLength(0);
  expect(uploaded).toHaveLength(0); expect(created).toHaveLength(0);
  expect(accountBalance()).toBe(100); expect(tokenBalance()).toBe(100);

  const result = await submit(5);
  expect(result.ok).toBe(true);
  if (endpoint === '/api/video/validate') {
    expect(await result.json()).toMatchObject({ valid: true, unitCost: 2 });
    expect(created).toHaveLength(0);
    expect(uploaded).toHaveLength(0);
    expect(accountBalance()).toBe(100);
  } else {
    if (endpoint === '/api/video-batches') {
      const batch = await result.json() as any;
      expireBatchUndoWindow(batch);
      await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(batch.items[0].id).status).toBe('completed'); });
    } else {
      await result.text();
      await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
    }
    expect(created).toHaveLength(1);
    expect(created[0].payload).toMatchObject({ model: row.id, duration: 5, resolution: '720p', reference_images: ['file_1'] });
    expect(endpoint === '/v1/videos' ? tokenBalance() : accountBalance()).toBe(98);
  }
  expect(catalog).not.toHaveBeenCalled();
});

it.each([manualCatalogRow, ...documentedZhiyingRows, ...novemberZhiyingRows, ...decemberRows].flatMap(row => ['/api/video/generate', '/v1/videos'].map(endpoint => ({ row, endpoint }))))
('dispatches $row.id through $endpoint with matching public names and the mapped upstream', async ({ row, endpoint }) => {
  const manualUpstream = row.id;
  await enableManual(row);
  const catalog = await (await call('/api/video/models')).json() as any[];
  expect(catalog.find(item => item.id === manualId)).toMatchObject({ name: manualId, strictReferences: true, routingLimits: { defaultSeconds: row.default_duration } });
  const apiCatalog = await (await call('/v1/models')).json() as any;
  expect(apiCatalog.data).toContainEqual(expect.objectContaining({ id: manualId }));
  expect(JSON.stringify(apiCatalog)).not.toContain(manualUpstream);
  const pricing = await (await call('/v1/pricing')).json() as any;
  expect(pricing.data).toContainEqual(expect.objectContaining({ model: manualId }));
  db.update(apiTokens).set({ allowedModels: JSON.stringify([manualId]) }).run();
  const input = { model: manualId, prompt: 'A calm ocean at sunrise.',
    ...(row.id === 'happywan-rush' ? { aspect_ratio:'auto',generate_audio:false } : {}),
    ...(row.id === 'sd-2.5-fullblood-line1' ? { resolution:'4k' } : {}) };
  const response = await call(endpoint, input, 'manual-idem-1');
  expect(response.ok).toBe(true);
  const responseBody = endpoint.startsWith('/v1') ? await response.json() as any : await response.text();
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  expect(created[0].payload).toMatchObject({ model: manualUpstream, duration: row.default_duration });
  if (row.id === 'happywan-rush') expect(created[0].payload).toMatchObject({ aspect_ratio:'auto',generate_audio:false });
  if (row.id === 'sd-2.5-fullblood-line1') expect(created[0].payload.resolution).toBe('4k');
  const meta = JSON.parse(db.select().from(contents).get()!.metadata);
  expect(meta).toMatchObject({ zhiyingOrder: true, upstreamModel: manualUpstream, actualModel: manualId });
  if (endpoint.startsWith('/v1')) {
    expect(responseBody.model).toBe(manualId);
    expect(await (await call('/v1/videos/' + responseBody.id)).json()).toMatchObject({ model: manualId, status: 'completed' });
    const repeated = await call(endpoint, input, 'manual-idem-1');
    expect(repeated.headers.get('X-Idempotency-Replayed')).toBe('true');
    expect(created).toHaveLength(1); expect(tokenBalance()).toBe(98);
  } else expect(accountBalance()).toBe(98);
});

it.each([manualCatalogRow, ...documentedZhiyingRows, ...novemberZhiyingRows, ...decemberRows])('refunds a backend-added $id batch rejection once and preserves the specific reason', async row => {
  await enableManual(row); reject = true;
  const batch = { name: 'manual', model: manualId, resolution: row.default_resolution, aspect_ratio: '16:9', video_length: 5,
    autoRetry: false, maxRetries: 0, creatives: [{ prompt: 'A calm ocean at sunrise.', count: 1 }], requestKey: 'manual-batch-001', expectedUnitCost: 2 };
  const result = await (await call('/api/video-batches', batch)).json() as any;
  expect(result.items).toHaveLength(1);
  expireBatchUndoWindow(result);
  await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(result.items[0].id)).toMatchObject({ status: 'failed', billing_state: 'refunded', attempts: 1 }); });
  tickVideoBatches(); expect(accountBalance()).toBe(100); expect(created).toHaveLength(1);
  expect(created[0].payload.model).toBe(row.id);
  expect(JSON.parse(db.select().from(contents).get()!.metadata).error).toContain('测试渠道积分不足');
});

it.each(novemberZhiyingRows.flatMap(row => ['/api/video/generate', '/v1/videos', '/api/video-batches'].map(endpoint => ({ row, endpoint }))))
('preserves $row.id resolution, ratio and video references through $endpoint', async ({ row, endpoint }) => {
  await enableManual(row);
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(2);
  const video = 'data:video/mp4;base64,' + Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109]).toString('base64');
  const ratio = row.id.startsWith('fast-') ? 'adaptive' : '16:9';
  const body = { model: manualId, resolution: row.default_resolution, aspect_ratio: ratio, video_length: row.default_duration,
    reference_videos: [video], prompt: 'sea' };
  if (endpoint === '/api/video-batches') {
    const { prompt, reference_videos, ...config } = body;
    const result = await (await call(endpoint, { ...config, name: 'new model', autoRetry: false, maxRetries: 0,
      creatives: [{ prompt, reference_videos, count: 1 }], requestKey: 'new-model-batch-001', expectedUnitCost: 2 })).json() as any;
    expect(result.items).toHaveLength(1);
    expireBatchUndoWindow(result);
    await vi.waitFor(() => { tickVideoBatches(); expect(batchStore.item(result.items[0].id)?.status).toBe('completed'); });
  } else {
    const result = await call(endpoint, body);
    expect(result.ok).toBe(true); await result.text();
    await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
  }
  expect(created).toHaveLength(1);
  expect(created[0].payload).toMatchObject({ model: row.id, resolution: row.default_resolution, aspect_ratio: ratio,
    duration: row.default_duration, reference_videos: ['file_1'] });
  expect(created[0].payload).not.toHaveProperty('reference_video_duration_total');
  expect(endpoint.startsWith('/v1') ? tokenBalance() : accountBalance()).toBe(98);
});

it.each(['/api/video/generate', '/v1/videos'])('settles an H3 local reference rejection once without a paid submission: %s', async endpoint => {
  await enableManual(novemberZhiyingRows[0]);
  vi.mocked(probeVideoBufferDuration).mockResolvedValueOnce(16);
  const video = 'data:video/mp4;base64,' + Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109]).toString('base64');
  const result = await call(endpoint, { model: manualId, prompt: 'sea', reference_videos: [video] });
  await result.text();
  await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('failed'));
  expect(created).toHaveLength(0); expect(uploaded).toHaveLength(0);
  expect(accountBalance()).toBe(100); expect(tokenBalance()).toBe(100);
  const meta = JSON.parse(db.select().from(contents).get()!.metadata);
  expect(meta.error).toContain('每段参考视频不能超过 15 秒');
  expect(meta.requiresReview).toBe(false);
  tickVideoBatches(); expect(accountBalance()).toBe(100); expect(tokenBalance()).toBe(100);
});

it('keeps a backend-added API model private media scoped to its token owner', async () => {
  await enableManual();
  const store = privateMediaStore(), bytes = Buffer.from([137,80,78,71,13,10,26,10,32]);
  const mine = store.put(1, bytes, 'image/png', 'mine.png'), theirs = store.put(2, bytes, 'image/png', 'theirs.png');
  try {
    expect((await call('/v1/videos', { model: manualId, prompt: 'sea', reference_images: ['/api/media/' + theirs.id] })).status).toBe(400);
    expect(created).toHaveLength(0);
    expect((await call('/v1/videos', { model: manualId, prompt: 'sea', reference_images: ['/api/media/' + mine.id] })).ok).toBe(true);
    await vi.waitFor(() => expect(db.select().from(contents).get()?.status).toBe('completed'));
    expect(uploaded).toEqual([bytes]); expect(created[0].payload.model).toBe(manualUpstream);
  } finally { fs.rmSync(store.filePath(mine), { force: true }); fs.rmSync(store.filePath(theirs), { force: true }); }
});
it('retains the dedicated content route when a local API download is missing', async () => {
  const row = decemberRows.find(r=>r.id==='happywan-special')!;
  await enableManual(row);
  db.update(apiTokens).set({allowedModels:JSON.stringify([manualId])}).run();
  const result = await (await call('/v1/videos',{model:manualId,prompt:'A calm ocean at sunrise.'})).json() as any;
  await vi.waitFor(()=>expect(db.select().from(contents).get()?.status).toBe('completed'));
  const record = db.select().from(contents).get()!;
  const meta = JSON.parse(record.metadata);
  expect(meta.zhiyingTransport.createPath).toBe(row.create_endpoint);
  const localize = vi.mocked(downloadAndLocalizeVideo);
  localize.mockClear();
  localize.mockRejectedValueOnce(new Error('simulated unavailable storage'));
  expect((await call('/v1/videos/'+result.id+'/content')).status).toBe(502);
  expect(localize.mock.calls[0][11]).toEqual(meta.zhiyingTransport);
  expect(created).toHaveLength(1);
  expect(tokenBalance()).toBe(98);
});
