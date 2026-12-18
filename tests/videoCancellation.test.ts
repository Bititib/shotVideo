import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

vi.mock('../server/db/index.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { drizzle } = await import('drizzle-orm/better-sqlite3');
  const { getTableConfig, SQLiteSyncDialect } = await import('drizzle-orm/sqlite-core');
  const schema = await import('../server/db/schema');
  const sqlite = new Database(':memory:'), dialect = new SQLiteSyncDialect();
  for (const table of Object.values(schema)) {
    const config = getTableConfig(table as any);
    const columns = config.columns.map(c => {
      const value = typeof c.default === 'object' ? dialect.sqlToQuery(c.default as any).sql
        : typeof c.default === 'string' ? "'" + c.default.replace(/'/g, "''") + "'" : String(c.default);
      return '"' + c.name + '" ' + c.getSQLType() + (c.primary ? ' PRIMARY KEY' : c.isUnique ? ' UNIQUE' : '')
        + (c.default === undefined ? '' : ' DEFAULT ' + value);
    });
    sqlite.exec('CREATE TABLE "' + config.name + '" (' + columns.join(',') + ')');
  }
  return { sqlite, db: drizzle(sqlite, { schema }) };
});
vi.mock('../server/config/env.js', () => ({ env: { NODE_ENV: 'test', JWT_SECRET: 'test', VIDEO_TASK_POLL_TIMEOUT_MS: 100000 } }));
vi.mock('../server/middleware/auth.js', () => ({
  authMiddleware: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
  optionalAuthMiddleware: (_req: any, _res: any, next: any) => next(),
  activeApiKeyMiddleware: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../server/middleware/tier.js', () => ({ tierMiddleware: () => (_req: any, _res: any, next: any) => next() }));
vi.mock('../server/middleware/quota.js', () => ({ quotaMiddleware: (_req: any, _res: any, next: any) => next(), logUsage: vi.fn() }));
vi.mock('../server/services/videoLocalizationService.js', () => ({
  downloadAndLocalizeVideo: vi.fn(async () => '/uploads/cancel-test.mp4'), preferredVideoDownloadPath: (p: string) => p,
}));

import { db, sqlite } from '../server/db/index';
import { users, channels, channelApiKeys, models, modelPricing, contents } from '../server/db/schema';
import { ContentService, sanitizeContentRoutingForClient } from '../server/services/contentService';
import { reserveLegacyVideo } from '../server/services/legacyVideoBilling';
import { claimVideoSubmission, videoSubmissionPreparation } from '../server/services/videoSubmissionGuard';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService';
import { persistVideoSubmissionReceipt, findVideoSubmissionReceipt } from '../server/services/videoSubmissionReceiptService';
import { hmStudioQueue, hmStudioPoolKey } from '../server/services/hmStudioQueueService';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService';
import { saveModelSpecification } from '../server/services/modelRoutingService';
import { initGenerationUndo, webUndoMiddleware, holdGeneration, recoveryRow, recoveryTicket, cancelHeld } from '../server/services/generationUndo';
import { defaultRoutingLimits } from '../shared/modelRouting';

const nativeFetch = globalThis.fetch, nativeTimer = globalThis.setTimeout;
let video: typeof import('../server/routes/video'), server: Server, origin: string;
const model = 'seedance_v2.5';
const row = () => db.select().from(contents).all().at(-1)!;
const wallet = () => db.select().from(users).get()!.balance;
const meta = () => JSON.parse(row().metadata);
const request = (id: number, method = 'POST', suffix = '/cancel') => nativeFetch(`${origin}/api/contents/${id}${suffix}`, { method });
const refundCount = () => (sqlite.prepare("SELECT COUNT(*) n FROM fund_ledger WHERE kind='refund'").get() as any).n;
const prepare = (extra = {}) => reserveLegacyVideo(1, 2, charge => ContentService.save({
  userId: 1, type: 'video', modelId: model, status: 'queued', cost: 2,
  metadata: { ...videoSubmissionPreparation(), billingReservationId: charge.id, billingStatus: 'reserved', reservedCost: 2,
    channelId: 1, model, prompt: 'cancel test', seconds: 6, resolution: '720p', ...extra },
})).contentId;

beforeAll(async () => {
  video = await import('../server/routes/video');
  const content = await import('../server/routes/content');
  const app = express(); app.use(express.json());
  const images=await import('../server/routes/imageGen');
  app.use('/api/image-gen',webUndoMiddleware,images.default);
  app.use('/api/video',webUndoMiddleware,video.default); app.use('/api/contents', content.default);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  findVideoSubmissionReceipt(1);
});
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const table of ['comic_generation_runs', 'comic_drama_tasks', 'comic_drama_episodes', 'comic_drama_projects',
    'canvas_requests','web_generation_bursts','video_batch_commands', 'video_batch_attempts', 'video_batch_items', 'video_batches', 'fund_ledger_content_links', 'fund_ledger', 'contents', 'channel_api_keys', 'channels', 'users', 'models', 'model_pricing', 'settings', 'video_submission_receipts']) {
    if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) sqlite.exec('DELETE FROM ' + table);
  }
  initGenerationUndo();
  sqlite.exec("DELETE FROM generation_undo; UPDATE settings SET value='0' WHERE key='generation_undo_seconds'");
  sqlite.exec('DROP TABLE IF EXISTS billing_reservations');
  db.insert(users).values({ id: 1, email: 'cancel@test', username: 'test', passwordHash: 'test', balance: 100 }).run();
  db.insert(channels).values({ id: 1, name: 'HM cancel test', type: 'hmstudio', baseUrl: 'https://hm.invalid', apiKey: 'test', status: 1,
    supportedModels: JSON.stringify([model]), concurrencyLimit: 1 }).run();
  db.insert(channelApiKeys).values({ id: 1, channelId: 1, apiKey: 'test', concurrencyLimit: 1, status: 1 }).run();
  db.insert(models).values({ modelId: model, displayName: model, provider: 'hmstudio', capabilities: '["video"]', isActive: 1 }).run();
  db.insert(modelPricing).values({ modelPattern: model, billingType: 'per_call', inputPrice: 2, outputPrice: 0 }).run();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: any, ms: number, ...args: any[]) => nativeTimer(fn, [1500, 5000, 8000, 10000, 12000].includes(ms) ? 2 : ms, ...args)) as any);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); sqlite.close(); });

function configureManagedHm() {
  const limits = { ...defaultRoutingLimits(), maxImages: 9, resolutions: ['720p'], ratios: ['16:9'],
    duration: { mode: 'options' as const, min: 6, max: 6, step: 1, values: [6] } };
  saveModelSpecification({ modelId: model, enabled: true, aliases: [], kind: 'video', limits,
    routes: [{ id: 'cancel-route', channelId: 1, executionModel: model, upstreamModel: model, enabled: true,
      limits, cost: 1, costUnit: 'per_call', resolutionCosts: {}, priority: 0 }] });
}

it.each([false, true])('actual website queue managed=%s: cancellation frees the queue, refunds once and never sends generation', async managed => {
  if (managed) configureManagedHm();
  const poolKey = hmStudioPoolKey(db.select().from(channels).get()!);
  hmStudioQueue.syncPools([{ poolKey, concurrencyLimit: 1 }]);
  let release!: () => void;
  const blocker = hmStudioQueue.adoptRunning({ id: 'blocker', userKey: 'blocker', poolKey, task: () => new Promise<void>(r => { release = r; }) });
  vi.stubGlobal('fetch', vi.fn());
  let stream: Response | undefined;
  try {
    stream = await nativeFetch(origin + '/api/video/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: 'cancel actual queue', resolution: '720p', video_length: 6, aspect_ratio: '16:9' }) });
    if (!stream.ok) throw new Error(await stream.text());
    await vi.waitFor(() => expect(row()?.status).toBe('queued'));
    expect(wallet()).toBe(98);
    expect((sanitizeContentRoutingForClient(row()) as any).canCancel).toBe(true);
    expect((await request(row().id, 'DELETE', '')).status).toBe(409);
    const responses = await Promise.all([request(row().id), request(row().id)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(wallet()).toBe(100); expect(refundCount()).toBe(1);
    expect(row().status).toBe('failed'); expect(meta().cancelledBeforeSubmission).toBe(true);
    expect(() => claimVideoSubmission(row().id)).toThrow('任务已结束');
    expect(hmStudioQueue.has((managed ? 'spec-' : 'video:') + row().id)).toBe(false);
  } finally { release(); await blocker.completion; if (stream && !stream.bodyUsed) await stream.text(); }
  video.resumeAllPendingVideoTasks();
  resumeSpecificationTasks();
  expect(fetch).not.toHaveBeenCalled(); expect(wallet()).toBe(100); expect(refundCount()).toBe(1);
});

it.each(['submitting', 'accepted', 'unknown'])('rejects cancellation and deletion for %s without losing the order or refunding', async state => {
  const id = prepare({ videoSubmissionState: state, videoId: state === 'accepted' ? 'task-original' : undefined });
  expect((await request(id)).status).toBe(409);
  expect((await request(id, 'DELETE', '')).status).toBe(409);
  expect(row().id).toBe(id); expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
  expect((sanitizeContentRoutingForClient(row()) as any).canCancel).toBe(false);
});

it('a durable receipt blocks cancellation even when metadata still says preparing', async () => {
  const id = prepare();
  persistVideoSubmissionReceipt({ contentId: id, upstreamTaskId: 'task-original', channelId: 1, channelApiKeyId: null, provider: 'hmstudio' });
  expect((await request(id)).status).toBe(409);
  expect(wallet()).toBe(98); expect(findVideoSubmissionReceipt(id)?.upstreamTaskId).toBe('task-original');
  expect((sanitizeContentRoutingForClient(row()) as any).canCancel).toBe(false);
});

it.each([false, true])('managed=%s: refund failure rolls back cancellation; retry then refunds exactly once', async managedSpecification => {
  const id = prepare({ managedSpecification });
  sqlite.exec("CREATE TRIGGER block_cancel_refund BEFORE UPDATE ON users WHEN NEW.balance > OLD.balance BEGIN SELECT RAISE(ABORT,'refund unavailable'); END");
  try {
    expect((await request(id)).status).toBe(500);
    expect(row().status).toBe('queued'); expect(meta().cancelledBeforeSubmission).toBeUndefined();
    expect(meta().videoSubmissionState).toBe('preparing'); expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
  } finally { sqlite.exec('DROP TRIGGER block_cancel_refund'); }
  expect((await request(id)).status).toBe(200); expect(wallet()).toBe(100); expect(refundCount()).toBe(1);
});

it('denies cancellation for another owner and rejects unknown legacy state', async () => {
  const id = prepare();
  db.update(contents).set({ userId: 2 }).where(eq(contents.id, id)).run();
  expect((await request(id)).status).toBe(403);
  db.update(contents).set({ userId: 1, metadata: JSON.stringify({ ...meta(), videoSubmissionState: undefined }) }).where(eq(contents.id, id)).run();
  expect((await request(id)).status).toBe(409); expect(wallet()).toBe(98);
});

it('while POST awaits acceptance, cancel is refused and the original task can still complete', async () => {
  let accept!: (r: Response) => void;
  const upstream = vi.fn(async (_url: any, options: any) => options?.method === 'POST'
    ? new Promise<Response>(r => { accept = r; })
    : Response.json({ id: 'task-original', status: 'completed', video_url: 'https://media.invalid/result.mp4' }));
  vi.stubGlobal('fetch', upstream);
  video.enqueueHmStudioVideoContent(prepare());
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
  try {
    expect(meta().videoSubmissionState).toBe('submitting');
    expect((await request(row().id)).status).toBe(409);
    expect((await request(row().id, 'DELETE', '')).status).toBe(409);
    expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
  } finally { accept(Response.json({ id: 'task-original' })); }
  await vi.waitFor(() => expect(row().status).toBe('completed'));
  expect(row().resultUrl).toBe('/uploads/cancel-test.mp4'); expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
  expect(upstream.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

const generate = (kind:string, body:object,extra={})=>nativeFetch(origin+'/api/'+kind+'/generate',{
  method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(body)
});
const input={model,prompt:'撤销原稿',resolution:'720p',video_length:6,aspect_ratio:'16:9'};
it.each([false, true])('validation path variants never reserve or dispatch, managed=%s', async managed => {
  if (managed) configureManagedHm();
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'unexpected POST' }, { status: 400 })));
  for (const path of ['validate', 'validate/', 'VALIDATE', 'Validate/']) {
    const response = await nativeFetch(origin + '/api/video/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).unitCost).toBe(2);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(wallet()).toBe(100);
  expect(db.select().from(contents).all()).toHaveLength(0);
});

it('reading a queued HM specification order cannot create a second job when the first attempt rejects', async () => {
  configureManagedHm();
  const poolKey = hmStudioPoolKey(db.select().from(channels).get()!);
  hmStudioQueue.syncPools([{ poolKey, concurrencyLimit: 1 }]);
  let release!: () => void;
  const blocker = hmStudioQueue.adoptRunning({ id: 'block-read', userKey: 'block', poolKey, task: () => new Promise<void>(r => { release = r; }) });
  const upstream = vi.fn().mockResolvedValueOnce(Response.json({ error: '参数被拒绝' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ id: 'unwanted-second-task' }))
    .mockImplementation(async () => Response.json({ id: 'unwanted-second-task', status: 'completed', video_url: 'https://media.invalid/result.mp4' }));
  vi.stubGlobal('fetch', upstream);
  let stream: Response | undefined;
  try {
    stream = await generate('video', input);
    await vi.waitFor(() => expect(row()?.status).toBe('queued'));
    const id = row().id;
    for (let i = 0; i < 2; ++i) expect((await request(id, 'GET', '')).status).toBe(200);
    expect(hmStudioQueue.has('spec-' + id)).toBe(true);
    expect(hmStudioQueue.has('video:' + id)).toBe(false);
    expect(() => video.enqueueHmStudioVideoContent(id)).toThrow('禁止重复入队');
  } finally {
    release(); await blocker.completion; if (stream) await stream.text();
  }
  video.resumeAllPendingVideoTasks();
  expect(upstream).toHaveBeenCalledOnce();
  expect(row().status).toBe('failed'); expect(row().resultUrl).toBeFalsy();
  expect(wallet()).toBe(100); expect(refundCount()).toBe(1);
});

it.each(['accepted', 'unknown'])('HM key switch keeps the submission lock throughout a second POST and %s result', async result => {
  db.insert(channelApiKeys).values({ id: 2, channelId: 1, apiKey: 'second', concurrencyLimit: 1, status: 1 }).run();
  let release!: (r: Response) => void, posts = 0;
  const upstream = vi.fn(async (_url: any, options: any) => {
    if (options?.method !== 'POST') return Response.json({ id: 'second-task', status: 'completed', video_url: 'https://media.invalid/result.mp4' });
    if (++posts === 1) return Response.json({ code: 'GENERATING_LIMIT', error: '当前并发已满，请稍后' }, { status: 429 });
    return new Promise<Response>(r => { release = r; });
  });
  vi.stubGlobal('fetch', upstream);
  const id = prepare({ channelApiKeyId: 1 });
  video.enqueueHmStudioVideoContent(id);
  await vi.waitFor(() => expect(posts).toBe(2));
  try {
    expect(meta()).toMatchObject({ channelApiKeyId: 2, videoSubmissionState: 'submitting',
      billingSubmissionStarted: expect.any(String), videoSubmissionStartedAt: expect.any(String), videoSubmissionAttempt: expect.any(String) });
    expect((await request(id)).status).toBe(409);
    expect((await request(id, 'POST', '/undo')).status).toBe(409);
    expect((await request(id, 'GET', '')).status).toBe(200);
    video.resumeAllPendingVideoTasks();
    expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
  } finally {
    release(result === 'accepted' ? Response.json({ id: 'second-task' }) : new Response('interrupted', { status: 502 }));
  }
  await vi.waitFor(() => expect(row().status).toBe(result === 'accepted' ? 'completed' : 'review'));
  if (result === 'accepted') expect(findVideoSubmissionReceipt(id)).toMatchObject({ channelApiKeyId: 2, upstreamTaskId: 'second-task' });
  expect((await request(id)).status).toBe(409);
  video.resumeAllPendingVideoTasks();
  expect(posts).toBe(2); expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
});

it('does not redispatch a pre-upgrade running HM order that lost its key-switch markers on restart', async () => {
  vi.stubGlobal('fetch', vi.fn());
  const id = prepare({ queueStatus: 'running', channelApiKeyId: 1, videoSubmissionDeadline: Date.now() - 1 });
  db.update(contents).set({ status: 'processing' }).where(eq(contents.id, id)).run();
  expect((await request(id)).status).toBe(409);
  expect(() => video.enqueueHmStudioVideoContent(id)).toThrow('禁止重复入队');
  video.resumeAllPendingVideoTasks();
  video.resumeAllPendingVideoTasks();
  expect(row().status).toBe('review');
  expect((await request(id)).status).toBe(409);
  expect(fetch).not.toHaveBeenCalled(); expect(wallet()).toBe(98); expect(refundCount()).toBe(0);
});

it.each([400, 502])('HM batch HTTP %s records rejection evidence only for a definitive refusal', async status => {
  const batchId = batchStore.create(1, 'batch-queue-rejection', {
    name: 'test', model, resolution: '720p', aspect_ratio: '16:9', video_length: 6, autoRetry: false, maxRetries: 0,
    creatives: [{ prompt: input.prompt, count: 1, reference_images: [] }],
  }, 2, 'https://local.invalid');
  const item = batchStore.claim(batchStore.detail(batchId, 1).items[0].id);
  const id = batchStore.attach(item.id, item.attempts, 1, () => ContentService.save({
    userId: 1, type: 'video', modelId: model, status: 'queued', cost: 0,
    metadata: { ...videoSubmissionPreparation(), ...input, seconds: 6, channelId: 1, batchId,
      batchItemId: item.id, batchAttempt: item.attempts, billingStatus: 'batch_reserved' },
  }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: '提交失败 (400)' }, { status })));
  video.enqueueHmStudioVideoContent(id);
  const rejected = status === 400;
  await vi.waitFor(() => expect(row().status).toBe(rejected ? 'failed' : 'review'));
  expect(meta().batchConfirmedFailure).toBe(rejected);
  tickVideoBatches(); tickVideoBatches();
  expect(batchStore.item(item.id).billing_state).toBe(rejected ? 'refunded' : 'reserved');
  expect(fetch).toHaveBeenCalledOnce();
  expect(wallet()).toBe(rejected ? 100 : 98); expect(refundCount()).toBe(rejected ? 1 : 0);
});

it.each([false,true])('holds the real web video order before dispatch and restores the original debit, managed=%s',async managed=>{
  if (managed) configureManagedHm();

  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  const upstream=vi.fn();vi.stubGlobal('fetch',upstream);
  const stream=await generate('video',{...input,canvasRequestId:'canvas-undo-1234567890-'+managed});
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  expect(wallet()).toBe(98);
  const id=row().id;
  const pending=await (await nativeFetch(origin+'/api/contents/undo-window')).json();
  expect(() => claimVideoSubmission(id)).toThrow('禁止重复提交');
  expect(() => video.enqueueHmStudioVideoContent(id)).toThrow('禁止重复入队');
  expect((await request(id, 'GET', '')).status).toBe(200);
  video.resumeAllPendingVideoTasks();
  expect(row().status).toBe('undo_wait'); expect(upstream).not.toHaveBeenCalled();
  expect(pending.items[0].id).toBe(id);
  expect(pending.items[0].due-pending.serverNow).toBeGreaterThan(8000);
  expect(cancelHeld(id,2)).toBe(false);
  resumeSpecificationTasks();
  expect((await request(id,'DELETE','')).status).toBe(409);
  for(const r of await Promise.all(Array.from({length:25},()=>request(id,'POST','/undo'))))expect(r.status).toBe(200);
  expect(await stream.text()).toContain('undone');
  expect(row().inputText).toBe(input.prompt);
  expect(meta().cancelledBeforeSubmission).toBe(true);
  expect(wallet()).toBe(100);
  expect(refundCount()).toBe(1);
  expect(upstream).not.toHaveBeenCalled();
});

it('image: keeps full prompt and references and refunds the complete precharge once',async()=>{
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  db.update(channels).set({type:'openai',supportedModels:'["gpt-image-2"]'}).run();
  db.update(models).set({modelId:'gpt-image-2',provider:'openai',capabilities:'["image"]'}).run();
  db.update(modelPricing).set({modelPattern:'gpt-image-2'}).run();
  const upstream=vi.fn();vi.stubGlobal('fetch',upstream);
  const body={model:'gpt-image-2',prompt:'原稿'.repeat(500),reference_images:['https://example.invalid/ref.png'],n:2};
  const stream=await generate('image-gen',body);
  if(!stream.ok)throw new Error(await stream.text());
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  expect(wallet()).toBeLessThan(100);
  expect((await request(row().id,'POST','/undo')).status).toBe(200);
  expect(await stream.text()).toContain('undone');
  expect(row().inputText).toBe(body.prompt);
  expect(meta().reference_images).toEqual(body.reference_images);
  expect(wallet()).toBe(100);
  expect(refundCount()).toBe(1);
  expect(upstream).not.toHaveBeenCalled();
});

it('dispatches once after the deadline even if the client disconnects, and rejects late undo',async()=>{
  sqlite.exec("UPDATE settings SET value='1' WHERE key='generation_undo_seconds'");
  const upstream=vi.fn(async (_url:any,options:any)=>options?.method==='POST'
    ? Response.json({id:'normal-send'}) : Response.json({id:'normal-send',status:'completed',video_url:'https://media.invalid/result.mp4'}));
  vi.stubGlobal('fetch',upstream);
  const response=await generate('video',input);
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  expect(upstream).not.toHaveBeenCalled();
  const id=row().id;
  await response.body?.cancel();
  await vi.waitFor(()=>expect(row().status).toBe('completed'),{timeout:4000});
  expect((await request(id,'POST','/undo')).status).toBe(409);
  expect(upstream.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1);
  expect(wallet()).toBe(98);
  expect(refundCount()).toBe(0);
});
it('recovers the held ID and reservation through the real web route without another debit',async()=>{
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  const id=prepare();
  const req:any={body:input,path:'/generate',protocol:'http',method:'POST',get:(k:string)=>k==='host'?'localhost':undefined};
  webUndoMiddleware(req,{} as any,()=>{});
  holdGeneration(req,id,'video');
  sqlite.prepare('UPDATE generation_undo SET due=? WHERE content_id=?').run(Date.now()-1,id);
  expect((await request(id,'POST','/undo')).status).toBe(409);
  // Two workers may have enumerated the same held order before either claims it.
  const original = recoveryRow(id)!;
  const tickets = [recoveryTicket(original), recoveryTicket(original)];
  const upstream=vi.fn(async (_url:any,options:any)=>options?.method==='POST'
    ? Response.json({id:'restart-send'}) : Response.json({id:'restart-send',status:'completed',video_url:'https://media.invalid/result.mp4'}));
  vi.stubGlobal('fetch',upstream);
  const responses = await Promise.all(tickets.map(t=>generate('video',{}, {'x-undo-recovery':t.key})));
  const streams = await Promise.all(responses.map(r=>r.text()));
  expect(streams.filter(s=>s.includes('"type":"content_id"'))).toHaveLength(1);
  for (const ticket of tickets) expect((await generate('video',{}, {'x-undo-recovery':ticket.key})).status).toBe(403);
  await vi.waitFor(()=>expect(row().status).toBe('completed'),{timeout:3000});
  expect(recoveryRow(id)).toBeUndefined();
  expect(refundCount()).toBe(0);
  expect(row().id).toBe(id);
  expect(db.select().from(contents).all()).toHaveLength(1);
  expect(upstream.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1);
  expect(wallet()).toBe(98);
});

it('keeps the original organization refund destination even after membership changes',async()=>{
  sqlite.exec("DELETE FROM settings WHERE key='generation_undo_seconds'; INSERT INTO organizations(id,name,slug,owner_id,balance) VALUES(901,'test','undo-test',1,20); UPDATE users SET org_id=901 WHERE id=1");
  initGenerationUndo();
  const upstream=vi.fn();vi.stubGlobal('fetch',upstream);
  const stream=await generate('video',input);
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  const orgBalance=()=> (sqlite.prepare('SELECT balance FROM organizations WHERE id=901').get() as any).balance;
  expect(orgBalance()).toBe(18);
  sqlite.exec("UPDATE users SET org_id=NULL WHERE id=1; UPDATE settings SET value='0' WHERE key='generation_undo_seconds'");
  const id=row().id;
  expect(recoveryRow(id)!.due-Date.now()).toBeGreaterThan(8000);
  expect((await request(id,'POST','/undo')).status).toBe(200);
  await stream.text();
  expect(orgBalance()).toBe(20);expect(wallet()).toBe(100);
  expect(upstream).not.toHaveBeenCalled();
});

it.each(['receipt','started','imageJob','ledger'])('never refunds or redispatches a stale hold with %s evidence',async evidence=>{
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  const upstream=vi.fn();vi.stubGlobal('fetch',upstream);
  const stream=await generate('video',input);
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  const id=row().id;
  if(evidence==='receipt')persistVideoSubmissionReceipt({contentId:id,upstreamTaskId:'original-task',channelId:1,channelApiKeyId:1,provider:'hmstudio'});
  else if(evidence==='ledger')sqlite.prepare("UPDATE billing_reservations SET state='review' WHERE id=?").run(meta().billingReservationId);
  else sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify({...meta(),...(evidence==='started'
    ? {billingSubmissionStarted:new Date().toISOString()} : {imageJobs:[{taskId:'existing-image'}]})}),id);
  if(evidence==='started')expect(recoveryRow(id)).toBeUndefined();
  expect((await request(id,'POST','/undo')).status).toBe(409);
  expect((await request(id)).status).toBe(409);
  expect(row().status).toBe('review');
  expect(()=>claimVideoSubmission(id)).toThrow();
  expect(recoveryRow(id)).toBeUndefined();
  await stream.text();
  expect(wallet()).toBe(98);expect(refundCount()).toBe(0);
  expect(upstream).not.toHaveBeenCalled();
});

it.each(['web','canvas','legacy','image'])('deduplicates %s HTTP replays, including alternate route spellings, before billing',async kind=>{
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  if(kind==='image'){
    db.update(channels).set({type:'openai',supportedModels:'["gpt-image-2"]'}).run();
    db.update(models).set({modelId:'gpt-image-2',provider:'openai',capabilities:'["image"]'}).run();
    db.update(modelPricing).set({modelPattern:'gpt-image-2'}).run();
  }
  const upstream=vi.fn();vi.stubGlobal('fetch',upstream);
  const body=kind==='image'?{model:'gpt-image-2',prompt:'原稿',n:1}:kind==='canvas'?{...input,canvasRequestId:'canvas-repeat-1234567890'}:input;
  const headers=kind==='web'||kind==='image'?{'X-Generation-Request-Id':'website-action-1234567890'}:{};
  const endpoint=kind==='image'?'image-gen':'video';
  const first=await generate(endpoint,body,headers);
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  const original=row().id;
  for(const path of ['generate/','GENERATE']){
    const replay=await nativeFetch(origin+'/api/'+endpoint+'/'+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    expect(await replay.text()).toContain('"contentId":'+original);
  }
  expect(db.select().from(contents).all()).toHaveLength(1);
  expect(wallet()).toBe(98);
  if(kind==='web'){
    expect((await generate(endpoint,{...input,prompt:'不同参数'},headers)).status).toBe(409);
    const second=await generate(endpoint,body,{'X-Generation-Request-Id':'website-action-2222222222'});
    await vi.waitFor(()=>expect(wallet()).toBe(96));
    expect(row().id).not.toBe(original);
    await request(row().id,'POST','/undo');await second.text();
  }
  await request(original,'POST','/undo');await first.text();
  expect(wallet()).toBe(100); expect(refundCount()).toBe(kind==='web'?2:1);
  expect(upstream).not.toHaveBeenCalled();
});

it.each(['legacy','linked'])('comic worker recovers %s running tasks without starting another paid order', async mode=>{
  const {ComicDramaQueueService} = await import('../server/services/comicDramaQueueService');
  const {canvasRequestStore} = await import('../server/middleware/canvasRequest');
  sqlite.exec(`
    INSERT INTO comic_drama_projects (id,user_id,status,state) VALUES (1,1,'producing','{"activeEpisodeId":1}');
    INSERT INTO comic_drama_episodes (id,project_id,status,state) VALUES (1,1,'producing','{"imageModel":"gpt-image-2","qualityEnabled":false}');
    INSERT INTO comic_drama_tasks (id,project_id,episode_id,user_id,kind,status,attempts,payload) VALUES (1,1,1,1,'asset','running',1,'{"assetPrompt":"example"}');
  `);
  sqlite.exec("UPDATE settings SET value='10' WHERE key='generation_undo_seconds'");
  db.update(channels).set({type:'openai',supportedModels:'["gpt-image-2"]'}).run();
  db.update(models).set({modelId:'gpt-image-2',provider:'openai',capabilities:'["image"]'}).run();
  db.update(modelPricing).set({modelPattern:'gpt-image-2'}).run();
  const stream = await generate('image-gen',{prompt:'。example',model:'gpt-image-2',aspect_ratio:'9:16',n:1},
    {'X-Generation-Request-Id':'comic-original-123456'});
  await vi.waitFor(()=>expect(row()?.status).toBe('undo_wait'));
  const id=row().id;
  if (mode==='linked'){
    sqlite.exec("CREATE TABLE IF NOT EXISTS comic_generation_runs (task_id INTEGER PRIMARY KEY, request_id TEXT, quality_step INTEGER,prompt TEXT); INSERT INTO comic_generation_runs VALUES(1,'comic-original-123456',0,'。example')");
    expect(canvasRequestStore().get(1,'web:comic-original-123456')?.contentId).toBe(id);
  }
  const requests=vi.fn(async (url:string,options?: RequestInit)=>{
    if (options?.method==='POST'||!url.endsWith('/api/contents/'+id)) throw Error('unexpected dispatch');
    return Response.json({status:'failed',error:'原任务已撤销'});
  });
  vi.stubGlobal('fetch', requests);
  ComicDramaQueueService.resumePending();
  await vi.waitFor(()=>expect(sqlite.prepare('SELECT status FROM comic_drama_projects WHERE id=1').get()).toMatchObject({status:'needs_attention'}));
  expect(requests).toHaveBeenCalledTimes(mode==='linked'?1:0);
  expect(requests.mock.calls.some(([,opts])=>opts?.method==='POST')).toBe(false);
  expect(wallet()).toBe(98);
  expect(db.select().from(contents).all()).toHaveLength(1);
  expect((await request(id,'POST','/undo')).status).toBe(200);
  await stream.text(); expect(wallet()).toBe(100);expect(refundCount()).toBe(1);
});

// Exercise the real browser routes and queue with distinguishable media, not
// just the array constructed by the editor. No generation leaves this process.
function configureReferenceRoute(id: string, type='openai') {
  db.update(channels).set({type,supportedModels:JSON.stringify([id])}).run();
  db.update(models).set({modelId:id,displayName:id,provider:type}).run();
  db.update(modelPricing).set({modelPattern:id}).run();
}
it.each(['seedance_v2.5','seedance_v2.5-301010'])('keeps editor image positions in the final queued HM %s JSON',async id=>{
  configureReferenceRoute(id,'hmstudio');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hm-editor-'));
  vi.stubEnv('PUBLIC_REFERENCE_DIR',dir);
  vi.stubEnv('BACKEND_URL','https://app.example.test');
  try {
    const images=await Promise.all([11,22,33].map(async r=>'data:image/png;base64,'+
      (await sharp({create:{width:18,height:18,channels:3,background:{r,g:0,b:0}}}).png().toBuffer()).toString('base64')));
    const multimedia=id.endsWith('301010');
    const sources=multimedia?[images[2],images[1]]:[images[1]];
    const videos=multimedia?['https://example.test/b.mp4','https://example.test/a.mp4']:[];
    const audios=multimedia?['https://example.test/a.wav','https://example.test/b.wav']:[];
    const prompt=multimedia?'甲 @Image2 @Audio1，乙 @Image1 @Audio2，动作 @Video2 @Video1':'张三 @Image1';
    const posts:any[]=[];
    vi.stubGlobal('fetch',vi.fn(async (_url,opt)=>{
      if(opt?.method==='POST'){posts.push(JSON.parse(opt.body));return Response.json({id:'hm-ordered'})}
      return Response.json({id:'hm-ordered',status:'completed',video_url:'https://media.invalid/result.mp4'});
    }));
    const response=await generate('video',{...input,model:id,prompt,reference_images:sources,
      reference_videos:videos,audio_urls:audios,first_frame:images[0]});
    expect(response.status,await response.text()).toBe(200);
    await vi.waitFor(()=>expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({prompt,function_mode:'omni_reference'});
    const materials=posts[0].materials;
    const imageEntries=materials.filter((m:any)=>m.type==='image');
    expect(imageEntries.map((m:any)=>m.name)).toEqual([...sources,images[0]].map((_,i)=>'Image'+(i+1)));
    expect(imageEntries.map((m:any)=>'data:image/png;base64,'+fs.readFileSync(path.join(dir,path.basename(m.url))).toString('base64')))
      .toEqual([...sources,images[0]]);
    for(const [kind,list] of [['Video',videos],['Audio',audios]] as const) {
      expect(materials.filter((m:any)=>m.type===kind.toLowerCase())).toEqual(
        list.map((url,i)=>({type:kind.toLowerCase(),url,name:kind+(i+1)})));
    }
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

it('sends Sora V4 a single video supplied in the modern editor array',async()=>{
  configureReferenceRoute('sora-v4-fast');
  const upstream=vi.fn(async (_url:string,_opts:RequestInit)=>Response.json({error:'declined after capture'},{status:400}));
  vi.stubGlobal('fetch',upstream);
  const res=await generate('video',{...input,model:'sora-v4-fast',video_length:10,prompt:'动作 @Video1',
    reference_videos:['https://example.test/run.mp4']});
  await res.text();
  expect(upstream).toHaveBeenCalledOnce();
  expect(JSON.parse(String(upstream.mock.calls[0][1].body))).toMatchObject({prompt:'动作 @Video1',reference_video:'https://example.test/run.mp4'});
});

it.each([
  ['sora-v4-fast',10,{first_frame:'first',reference_images:['image']}],
  ['sora-v4-fast',10,{reference_videos:['a','b']}],
  ['nd-seedance-2.0-720p',6,{prompt:'@Audio4',audio_urls:['a','b','c','d']}],
  ['nd-seedance-2.0-720p',6,{prompt:'@Video2',reference_videos:['','video']}],
  ['sdas-bl-sd2.0-933-pro-720p',6,{prompt:'@Video4',reference_videos:['a','b','c','d']}],
  ['veo-3-1',8,{prompt:'@Audio1',audio_urls:['voice']}],
  ['veo-omni-flash',10,{prompt:'@Video1',reference_videos:['video']}],
  ['seedance_v2.5',6,{function_mode:'first_last_frames',first_frame:'frame',reference_images:['image']}],
] as const)('does not reserve or submit a combination that %s would drop (%j, %j)',async (id,seconds,refs)=>{
  configureReferenceRoute(id,id===model?'hmstudio':'openai');
  const upstream=vi.fn();
  vi.stubGlobal('fetch',upstream);
  const response=await generate('video',{...input,model:id,video_length:seconds,...refs});
  expect(response.status,await response.text()).toBe(400);
  expect(row()).toBeUndefined();
  expect(wallet()).toBe(100);
  expect(upstream).not.toHaveBeenCalled();
});
