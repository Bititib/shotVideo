import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({ downloadAndLocalizeVideo: vi.fn(async () => '/uploads/optional-idempotency.mp4') }));
import express from 'express';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { db, sqlite } from '../server/db/index.js';
import { users, apiTokens, models, modelPricing, contents } from '../server/db/schema.js';
import v1Routes from '../server/routes/v1.js';
import adminRoutes from '../server/routes/admin.js';
import { env } from '../server/config/env.js';
import jwt from 'jsonwebtoken';
import { ChannelService } from '../server/services/channelService.js';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';

const nativeFetch = globalThis.fetch, userKey = 'sk-optional-test-only';
const video = { model: 'gemini-omni-flash', prompt: 'same original request', seconds: 10, ratio: '9:16' };
const paths = ['/v1/videos', '/v1/videos/generations', '/v1/video/generations'];
let server: Server, origin: string, posts: number;
let upstream: ReturnType<typeof vi.fn>;
const balance = () => db.select().from(apiTokens).get()!.balance;
const rows = () => db.select().from(contents).all();
async function api(path: string, body?: any, key?: string) {
  const response = await nativeFetch(origin + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + userKey, 'Content-Type': 'application/json', ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, replayed: response.headers.get('x-idempotency-replayed'), body: await response.json() as any };
}
async function settled(id: string) {
  let result: any;
  await vi.waitFor(async () => { result = (await api('/v1/videos/' + id)).body; expect(['failed', 'completed'].includes(result.status) || result.requires_review).toBe(true); });
  return result;
}
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use('/v1', v1Routes);
  app.use('/admin', adminRoutes);
  server = await new Promise<Server>(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  origin = 'http://127.0.0.1:' + (server.address() as any).port;
});
beforeEach(async () => {
  vi.clearAllMocks();
  for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) sqlite.exec(`DELETE FROM "${name}"`);
  db.insert(users).values({ id: 1, username: 'test', email: 'optional@example.test', passwordHash: 'unused', balance: 100 }).run();
  db.insert(apiTokens).values({ id: 1, userId: 1, tokenKey: userKey, name: 'test', balance: 100 }).run();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ id: 'omniomni-flash-1.1' }] })));
  const channelId = ChannelService.createChannel({ name: 'test channel', type: 'funai', baseUrl: 'https://provider.invalid', apiKey: 'private-test-only' });
  await ChannelService.syncModels(channelId);
  db.update(models).set({ isActive: 1 }).run();
  db.insert(modelPricing).values({ modelPattern: 'funai-gemini-omni-flash', billingType: 'per_call', inputPrice: 0.6, outputPrice: 0 }).run();
  posts = 0;
  upstream = vi.fn(async (_url, init) => init?.method === 'POST'
    ? Response.json({ id: 'upstream-' + ++posts, status: 'queued' })
    : Response.json({ status: 'completed', url: 'https://cdn.invalid/result.mp4' }));
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); sqlite.close(); });

describe('optional video idempotency through real routes and isolated billing', () => {
  it('records an actual SiYueTian replay without exposing the diagnostic or issuing a second POST', async () => {
    const { SI_YUE_TIAN_MINIMAX_MODEL:model } = await import('../shared/siYueTianMinimax.js');
    const { ensureSiYueTianMinimaxModel } = await import('../server/services/siYueTianMinimaxCatalog.js');
    ChannelService.createChannel({name:'四月天',type:'openai',baseUrl:'https://llm.chre3.com/v1/',apiKey:'mock-api-key',
      modelMapping:{[model]:model}});
    ensureSiYueTianMinimaxModel(sqlite);
    db.update(models).set({isActive:1}).run();
    vi.stubGlobal('fetch',vi.fn(async () => {
      posts++;
      return Response.json({code:'duplicate_failed_request',message:'相同任务之前已经失败过'}, {
        status:400, headers:{'x-request-id':'req-private-upstream'}});
    }));
    const body={model,prompt:'test',seconds:15,aspect_ratio:'21:9'};
    const first=await api(paths[0],body,'retry-syt');
    await vi.waitFor(()=>expect(rows()[0]?.status).toBe('failed'));
    const replay=await api(paths[0],body,'retry-syt');
    expect(replay.replayed).toBe('true');
    expect(JSON.stringify([first.body,replay.body])).not.toMatch(/req-private-upstream|siyuetian_video_trace|siYueTianTrace|llm\.chre3\.com/);
    expect(sqlite.prepare('SELECT replays FROM siyuetian_video_trace WHERE content_id=?').get(rows()[0].id)).toEqual({replays:1});
    const detailUrl = origin + '/admin/contents/' + rows()[0].id;
    const auth = (userId:number) => ({headers:{Authorization:'Bearer '+jwt.sign({userId}, env.JWT_SECRET)}});
    expect((await nativeFetch(detailUrl,auth(1))).status).toBe(403);
    db.insert(users).values({id:2,email:'audit-admin@example.test',username:'admin',role:'super_admin',passwordHash:'test'}).run();
    const expected = {siYueTianTrace:{stage:'rejected',httpStatus:400,requestId:'req-private-upstream',replayCount:1}};
    expect(await (await nativeFetch(detailUrl,auth(2))).json()).toMatchObject(expected);
    expect(await (await nativeFetch(origin+'/admin/contents',auth(2))).json()).toMatchObject({items:[expected]});
    expect(posts).toBe(1); expect(balance()).toBe(100);
  });
  it.each(['', 'contains spaces'])('rejects an invalid explicit key %j before creating an order or charging', async key => {
    const response = await api(paths[0], video, key);
    expect(response.status).toBe(400); expect(rows()).toEqual([]); expect(posts).toBe(0); expect(balance()).toBe(100);
  });
  it.each(paths)('%s deduplicates concurrent unkeyed requests and lost successful responses without charging again', async path => {
    const [first, second] = await Promise.all([api(path, video), api(path, video)]);
    expect(first.body.id).toBe(second.body.id); expect([first.replayed, second.replayed]).toContain('true');
    expect(await settled(first.body.id)).toMatchObject({ status: 'completed', billing_status: 'settled' });
    expect(await settled(second.body.id)).toMatchObject({ status: 'completed', billing_status: 'settled' });
    const terminalRetry = await api(paths[2], video);
    expect(terminalRetry.body.id).toBe(first.body.id); expect(terminalRetry.replayed).toBe('true');
    expect(posts).toBe(1); expect(rows()).toHaveLength(1); expect(balance()).toBeCloseTo(99.4);
    await api('/v1/videos/' + first.body.id); await api('/v1/videos/' + second.body.id); resumeSpecificationTasks();
    expect(posts).toBe(1); expect(balance()).toBeCloseTo(99.4);
  });
  it('does not replay the historical body-hash quota failure, and preserves its original refund record', async () => {
    upstream.mockImplementationOnce(async () => { posts++; return Response.json({ error: { code: 'insufficient_user_quota', message: '额度不足' } }, { status: 403 }); });
    const first = await api('/v1/videos', video);
    expect(await settled(first.body.id)).toMatchObject({ status: 'failed', billing_status: 'refunded', refund_amount: 0.6 });
    expect(balance()).toBe(100);
    const legacy = sqlite.prepare('SELECT fingerprint FROM api_video_requests WHERE id=?').get(first.body.id) as any;
    sqlite.prepare("UPDATE api_video_requests SET key_hash=?,request_mode='legacy' WHERE id=?").run(createHash('sha256').update('body:' + legacy.fingerprint).digest('hex'), first.body.id);
    const original = rows()[0];
    const second = await api('/v1/videos', video);
    expect(second.body.id).not.toBe(first.body.id);
    expect(await settled(second.body.id)).toMatchObject({ status: 'completed', billing_status: 'settled' });
    expect((await api('/v1/videos/' + first.body.id)).body).toMatchObject({ status: 'failed', billing_status: 'refunded' });
    expect(rows()[0]).toEqual(original); expect(posts).toBe(2); expect(balance()).toBeCloseTo(99.4);
  });
  it.each(['completed', 'failed'])('keeps explicit-key concurrent and terminal %s replays at one upstream call and one settlement', async outcome => {
    upstream.mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') { posts++; return Response.json({ id: 'original-task' }); }
      return outcome === 'completed' ? Response.json({ status: 'completed', url: 'https://cdn.invalid/original.mp4' })
        : Response.json({ status: 'failed', error: { code: 'generation_failed', message: '生成失败' } });
    });
    const key = 'same-logical-request';
    const [first, second] = await Promise.all([api(paths[0], video, key), api(paths[1], video, key)]);
    expect(second.body.id).toBe(first.body.id); expect([first.replayed, second.replayed]).toContain('true');
    expect(await settled(first.body.id)).toMatchObject({ status: outcome });
    expect((await api(paths[2], video, key)).body.id).toBe(first.body.id);
    expect(posts).toBe(1); expect(rows()).toHaveLength(1); expect(balance()).toBeCloseTo(outcome === 'completed' ? 99.4 : 100);
    const conflict = await api(paths[0], { ...video, seconds: 5 }, key);
    expect(conflict.status).toBe(409); expect(conflict.body.error.code).toBe('idempotency_conflict'); expect(posts).toBe(1);
  });
  it.each([undefined, 'unknown-request'])('keeps unknown acceptance reserved across replays and worker recovery without resending, key=%s', async key => {
    upstream.mockImplementation(async () => { posts++; throw new Error('response lost'); });
    const first = await api(paths[0], video, key);
    expect(await settled(first.body.id)).toMatchObject({ requires_review: true, billing_status: 'review' });
    sqlite.prepare("UPDATE api_video_requests SET created_at='2000-01-01' WHERE id=?").run(first.body.id);
    expect((await api(paths[1], video, key)).body.id).toBe(first.body.id);
    resumeSpecificationTasks(); resumeSpecificationTasks();
    expect(posts).toBe(1); expect(rows()).toHaveLength(1); expect(balance()).toBeCloseTo(99.4);
  });
  it('refunds a different new unkeyed task without refunding or resending the earlier unknown task', async () => {
    upstream.mockImplementationOnce(async () => { posts++; throw new Error('response lost'); });
    const first = await api(paths[0], video);
    expect(await settled(first.body.id)).toMatchObject({ requires_review: true, billing_status: 'review' });
    upstream.mockImplementationOnce(async () => { posts++; return Response.json({ error: { code: 'insufficient_user_quota', message: '额度不足' } }, { status: 403 }); });
    expect((await api(paths[1], video)).body.id).toBe(first.body.id);
    const second = await api(paths[0], { ...video, prompt: 'a different new request' });
    expect(second.body.id).not.toBe(first.body.id);
    expect(await settled(second.body.id)).toMatchObject({ status: 'failed', billing_status: 'refunded' });
    expect((await api('/v1/videos/' + first.body.id)).body).toMatchObject({ requires_review: true, billing_status: 'review' });
    resumeSpecificationTasks(); expect(posts).toBe(2); expect(balance()).toBeCloseTo(99.4);
  });
  it('starts a new identical task after the successful retry window without changing the old order or ledger', async () => {
    const first = await api(paths[0], video); await settled(first.body.id);
    const original = rows()[0], metadata = JSON.parse(original.metadata!);
    metadata.completedAt = new Date(Date.now() - 11 * 60_000).toISOString();
    sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify(metadata), original.id);
    const old = rows()[0];
    const second = await api(paths[1], video);
    expect(second.body.id).not.toBe(first.body.id); await settled(second.body.id);
    expect(rows()[0]).toEqual(old); expect(posts).toBe(2); expect(balance()).toBeCloseTo(98.8);
  });
  it('does not resend a persisted active task when the client loses its create response', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    upstream.mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') { posts++; await gate; return Response.json({ id: 'response-lost-task' }); }
      return Response.json({ status: 'completed', url: 'https://cdn.invalid/result.mp4' });
    });
    // Deliberately discard the first HTTP response, as a caller with a lost response would.
    await api(paths[0], video);
    try {
      const retry = await api(paths[1], video);
      expect(retry.replayed).toBe('true'); expect(rows()).toHaveLength(1); expect(posts).toBe(1);
      release(); expect(await settled(retry.body.id)).toMatchObject({ status: 'completed', billing_status: 'settled' });
      expect(balance()).toBeCloseTo(99.4);
    } finally { release(); }
  });
});
