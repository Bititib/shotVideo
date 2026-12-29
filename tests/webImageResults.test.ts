import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { matchAssets, prepareSelection } from '../client/src/utils/smartReferences';
import { bindDraftReferences, submissionPrompt } from '../client/src/pages/analysis/generationDraftReferences';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/config/env.js', () => ({ env: { NODE_ENV: 'test', JWT_SECRET: 'test' } }));
vi.mock('../server/middleware/auth.js', () => ({
  authMiddleware: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
  optionalAuthMiddleware: (_req: any, _res: any, next: any) => next(),
  activeApiKeyMiddleware: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../server/middleware/tier.js', () => ({ tierMiddleware: () => (_req: any, _res: any, next: any) => next() }));
vi.mock('../server/middleware/quota.js', () => ({ quotaMiddleware: (_req: any, _res: any, next: any) => next(), logUsage: vi.fn() }));

import { db, sqlite } from '../server/db/index';
import { users, channels, models, modelPricing, contents } from '../server/db/schema';
import { initGenerationUndo, webUndoMiddleware } from '../server/services/generationUndo';
import { resumeWebImageResults } from '../server/services/webImageResults';

const http = globalThis.fetch;
let server: Server, origin: string;
const row = () => db.select().from(contents).get()!;
const meta = () => JSON.parse(row().metadata);
const wallet = () => db.select().from(users).get()!.balance;
const refunds = () => (sqlite.prepare("SELECT count(*) n FROM fund_ledger WHERE kind='refund'").get() as any).n;
const action = (suffix: string) => http(origin + '/api/contents/' + row().id + '/' + suffix, { method: 'POST' });
const png = () => new Response(Buffer.from([137,80,78,71,13,10,26,10]), { headers: { 'content-type': 'image/png' } });
const tick = async () => {
  sqlite.exec("UPDATE contents SET metadata=json_set(metadata,'$.upstreamImageRetryAt',0) WHERE status IN ('processing','review')");
  await resumeWebImageResults();
};
function configure(model = 'gpt-image-2', type = 'openai', baseUrl = 'https://provider.invalid') {
  db.insert(channels).values({ id: 1, name: 'test image', type, baseUrl, apiKey: 'test-key', status: 1,
    supportedModels: JSON.stringify([model]), concurrencyLimit: 1 }).run();
  db.insert(models).values({ modelId: model, displayName: model, provider: type, capabilities: '["image"]', isActive: 1 }).run();
  db.insert(modelPricing).values({ modelPattern: model, billingType: 'per_call', inputPrice: 2, outputPrice: 0 }).run();
}
async function generate(body: object = {}) {
  const stream = await http(origin + '/api/image-gen/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Generation-Request-Id': randomUUID() },
    body: JSON.stringify({ model: db.select().from(models).get()!.modelId, prompt: 'test image', n: 1, ...body }),
  });
  const data = await stream.text();
  expect(stream.ok, data).toBe(true);
  return data;
}
beforeAll(async () => {
  const images = await import('../server/routes/imageGen');
  const content = await import('../server/routes/content');
  const app = express(); app.use(express.json());
  app.use('/api/image-gen', webUndoMiddleware, images.default);
  app.use('/api/contents', content.default);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  initGenerationUndo();
});
beforeEach(() => {
  for (const table of ['fund_ledger_content_links', 'fund_ledger', 'contents', 'channels', 'users', 'models', 'model_pricing', 'generation_undo']) {
    if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) sqlite.exec('DELETE FROM ' + table);
  }
  sqlite.exec("DROP TABLE IF EXISTS billing_reservations; UPDATE settings SET value='0' WHERE key='generation_undo_seconds'");
  db.insert(users).values({ id: 1, email: 'image@test', username: 'test', passwordHash: 'test', balance: 100 }).run();
  vi.spyOn(fs.promises, 'writeFile').mockResolvedValue();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); sqlite.close(); });

it.each(['lost-response', 'opaque-500', 'header-only'])('retains the debit after %s without refunding, resubmitting or polling trace IDs', async mode => {
  configure();
  const f = vi.fn(async () => {
    if (mode === 'lost-response') throw new TypeError('connection reset');
    if (mode === 'header-only') return new Response('{', { headers: { 'x-request-id': 'trace-01' } });
    return new Response('failed', { status: 500 });
  });
  vi.stubGlobal('fetch', f);
  await generate();
  expect(row().status).toBe('review');
  expect(meta()).toMatchObject({ reviewKind: 'submission', billingStatus: 'review' });
  expect((await action('undo')).status).toBe(409);
  expect((await action('recover-image')).status).toBe(409);
  await tick();
  expect(f).toHaveBeenCalledTimes(1);
  expect(wallet()).toBe(98);
  expect(refunds()).toBe(0);
});

it('after countdown, saves the URL before downloading, rejects late undo and recovers without another POST', async () => {
  configure();
  sqlite.exec("UPDATE settings SET value='1' WHERE key='generation_undo_seconds'");
  const src = 'https://cdn.invalid/original.png';
  const f = vi.fn().mockResolvedValueOnce(Response.json({ id: 'task-1', data: [{ url: src }] }))
    .mockResolvedValueOnce(new Response('gone', { status: 403 })).mockResolvedValueOnce(png());
  vi.stubGlobal('fetch', f);
  expect(await generate()).toContain('undoUntil');
  expect(meta()).toMatchObject({ billingStatus: 'reserved', upstreamTaskId: 'task-1', upstreamImageUrls: [src] });
  const { ContentService } = await import('../server/services/contentService');
  expect(() => ContentService.delete(row().id, row().userId)).toThrow('图片任务尚未结算');
  expect((await action('undo')).status).toBe(409);
  await Promise.all([tick(), tick()]);
  expect(row().status).toBe('completed');
  expect(meta().billingStatus).toBe('settled');
  expect(row().resultUrl).toMatch(/^\/api\/uploads\//);
  expect(f.mock.calls.map(([url]) => String(url))).toEqual(['https://provider.invalid/v1/images/generations', src, src]);
  expect(wallet()).toBe(98);
  expect(refunds()).toBe(0);
});

it('settles a mixed batch only once after the original pending receipt resolves', async () => {
  configure();
  const f = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ url: '/uploads/ready.png' }] }))
    .mockResolvedValueOnce(Response.json({ error: { type: 'invalid_request_error', message: 'invalid size' } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ task_id: 'original', status: 'queued' }))
    .mockResolvedValueOnce(Response.json({ id: 'other', status: 'completed', data: [{ url: '/uploads/wrong.png' }] }))
    .mockResolvedValueOnce(Response.json({ id: 'original', status: 'completed', data: [{ url: '/uploads/new.png' }] }));
  vi.stubGlobal('fetch', f);
  await generate({ n: 3, reference_images: ['data:image/png;base64,YQ=='] });
  expect(meta()).toMatchObject({ billingStatus: 'reserved', failedIndexes: [1], imageUrls: ['/api/uploads/ready.png','',''] });
  expect(wallet()).toBe(94);
  expect((await action('recover-image')).status).toBe(409);
  expect(refunds()).toBe(0);
  expect((await action('recover-image')).status).toBe(200);
  await tick();
  expect(meta()).toMatchObject({ billingStatus: 'settled', imageUrls: ['/api/uploads/ready.png','/api/uploads/new.png'] });
  expect(row().cost).toBe(4);
  expect(wallet()).toBe(96);
  expect(refunds()).toBe(1);
  expect(f.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(3);
  expect(String(f.mock.calls.at(-1)![0])).toBe('https://provider.invalid/v1/images/generations/original');
});

it.each(['mingfei','siyuetian'])('%s never resubmits when querying the original fails; a later failed receipt refunds once', async provider => {
  if (provider === 'mingfei') configure('gpt-image-2-mingfei', provider);
  else configure('gpt-image-2-siyuetian', provider, 'https://llm.chre3.com');
  const f = vi.fn().mockResolvedValueOnce(Response.json({ task_id: 'task-live', status: 'queued' }))
    .mockRejectedValueOnce(new TypeError('temporarily unavailable'))
    .mockResolvedValueOnce(Response.json({ task_id: 'task-live', status: 'failed', error: { message: 'content rejected' } }));
  vi.stubGlobal('fetch', f);
  await generate();
  expect(meta()).toMatchObject({ upstreamTaskId: 'task-live', billingStatus: 'reserved' });
  expect(wallet()).toBe(98);
  await tick();
  await tick();
  expect(row().status).toBe('failed');
  expect(row().cost).toBe(0);
  expect(wallet()).toBe(100);
  expect(refunds()).toBe(1);
  expect(f.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  expect((await action('recover-image')).status).toBe(409);
});

it('does not trust an expired URL over the refreshed original receipt or query using a rotated credential', async () => {
  configure();
  const f = vi.fn().mockResolvedValueOnce(Response.json({ id: 'task-expired', data: [{ url: 'https://cdn.invalid/expired.png' }] }))
    .mockResolvedValueOnce(new Response('expired', { status: 403 }))
    .mockResolvedValueOnce(new Response('expired', { status: 403 }))
    .mockResolvedValueOnce(Response.json({ id: 'task-expired', status: 'completed', data: [{ url: '/uploads/fresh.png' }] }));
  vi.stubGlobal('fetch', f);
  await generate();
  sqlite.exec("UPDATE channels SET api_key='different'");
  expect((await action('recover-image')).status).toBe(409);
  expect(f).toHaveBeenCalledTimes(2);
  sqlite.exec("UPDATE channels SET api_key='test-key'");
  await tick();
  await tick();
  expect(row()).toMatchObject({ status: 'completed', resultUrl: '/api/uploads/fresh.png', cost: 2 });
  expect(wallet()).toBe(98);
  expect(refunds()).toBe(0);
  expect(f.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('saves the task ID from a header even if the response is truncated', async () => {
  configure();
  const f = vi.fn().mockResolvedValueOnce(new Response('{', { headers: { 'x-task-id': 'task-original' } }))
    .mockResolvedValueOnce(Response.json({ task_id: 'task-original', status: 'completed', data: [{ url: '/uploads/done.png' }] }));
  vi.stubGlobal('fetch', f);
  await generate();
  expect(row().status).toBe('processing');
  await tick();
  expect(row().status).toBe('completed');
  expect(wallet()).toBe(98);
  expect(refunds()).toBe(0);
  expect(String(f.mock.calls[1][0])).toBe('https://provider.invalid/v1/images/generations/task-original');
});

it('preserves a result emitted before an SSE interruption and only retries delivery', async () => {
  configure('chat-image-test');
  const data = JSON.stringify({ choices: [{ delta: { content: '![result](https://cdn.invalid/ready.png)' } }] });
  const f = vi.fn().mockResolvedValueOnce(new Response('data: ' + data + '\n\ndata: {broken'))
    .mockResolvedValueOnce(png());
  vi.stubGlobal('fetch', f);
  await generate();
  expect(row().status).toBe('processing');
  await tick();
  expect(row().status).toBe('completed');
  expect(wallet()).toBe(98);
  expect(refunds()).toBe(0);
  expect(f.mock.calls.map(([url]) => String(url))).toEqual(['https://provider.invalid/v1/chat/completions', 'https://cdn.invalid/ready.png']);
});

it.each([false,true])('explicit failure of the same task refunds once, immediately=%s', async immediate => {
  configure();
  const f = vi.fn();
  if (!immediate) f.mockResolvedValueOnce(Response.json({ task_id: 'task-A', status: 'queued' }));
  f.mockResolvedValueOnce(Response.json({ task_id: 'task-A', status: 'failed', error: { message: 'image rejected' } }));
  vi.stubGlobal('fetch', f);
  await generate();
  await tick();
  await tick();
  expect(row().status).toBe('failed');
  expect(meta()).toMatchObject({ billingStatus: 'refunded', upstreamTaskId: 'task-A' });
  expect(wallet()).toBe(100);
  expect(refunds()).toBe(1);
  expect((await action('undo')).status).toBe(409);
  expect(f.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('stores the complete editor input and preserves its actual multipart reference order', async () => {
  configure();
  const library = ['张三','客栈'].map((title,i)=>({kind:'image' as const,title,id:String(i),
    src:'data:image/png;base64,'+Buffer.from([137,80,78,71,13,10,26,10,i+1]).toString('base64')}));
  const original='  @客栈门口的@张三'+'。'.repeat(1000)+'  ';
  const plan=matchAssets(original,[],library,{image:5});
  const result=prepareSelection(plan,plan.groups.map(g=>g.candidates[0]));
  const editorPrompt=bindDraftReferences(result,{prompt:original});
  const wire=submissionPrompt(editorPrompt).trim();
  expect(wire).toBe('@Image1门口的@Image2'+'。'.repeat(1000));
  const bytes:number[]=[];
  let prompt='';
  vi.stubGlobal('fetch',vi.fn(async (_url,options)=>{
    const form=options.body as FormData;
    expect(form.has('editorPrompt')).toBe(false);
    prompt=String(form.get('prompt'));
    for (const f of form.getAll('image[]')) bytes.push(Buffer.from(await (f as File).arrayBuffer()).at(-1)!);
    return Response.json({data:[{url:'/uploads/ready.png'}]});
  }));
  await generate({prompt:wire,editorPrompt,reference_images:result.additions.map(a=>a.src)});
  expect(bytes).toEqual([2,1]);
  expect(prompt).toBe(wire);
  expect(row().inputText).toBe(wire);
  expect(meta().editorPrompt).toEqual(editorPrompt);
  expect(meta().reference_images).toHaveLength(2);
  for (const [i,url] of meta().reference_images.entries()) {
    expect(url).toMatch(/^\/uploads\/history-assets\/[\da-f]{64}\.png$/);
    expect(fs.readFileSync('data'+url).at(-1)).toBe(bytes[i]);
  }
});

it('rejects unbound image editor mentions before reserving or creating any tasks', async () => {
  configure();
  const upstream=vi.fn();
  vi.stubGlobal('fetch',upstream);
  const response=await http(origin+'/api/image-gen/generate',{method:'POST',
    headers:{'Content-Type':'application/json','X-Generation-Request-Id':randomUUID()},
    body:JSON.stringify({model:'gpt-image-2',prompt:'原图 @IMAGE2',reference_images:['https://example.test/one.png']})});
  expect(response.status).toBe(400);
  expect(await response.text()).toContain('没有对应素材');
  expect(upstream).not.toHaveBeenCalled();
  expect(wallet()).toBe(100);
  expect(row()).toBeUndefined();
});
