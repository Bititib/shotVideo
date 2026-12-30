vi.mock('../server/services/modelRoutingService.js', () => ({ getModelSpecification: () => undefined }));
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

vi.mock('../server/db/index.js', async () => {
  const { default: Database } = await import('better-sqlite3'); const sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,is_active INTEGER,balance REAL);
    CREATE TABLE models(model_id TEXT,is_active INTEGER,capabilities TEXT);`);
  return { sqlite };
});
vi.mock('../server/config/env.js', () => ({ env: { PORT: 9876 } }));
vi.mock('../server/middleware/auth.js', () => ({ authMiddleware: (req: any, res: any, next: any) => {
  if (!req.headers.authorization) return res.status(401).json({ error: '请先登录' });
  req.userId = Number(req.headers.authorization.replace('Bearer ', '')); next();
} }));
vi.mock('../server/middleware/tier.js', () => ({ tierMiddleware: () => (_req: any, _res: any, next: any) => next() }));
vi.mock('../server/middleware/quota.js', () => ({ quotaMiddleware: (_req: any, _res: any, next: any) => next() }));
vi.mock('../server/services/contentService.js', () => ({ materializeContentMetadataAssets: (metadata: any) => ({ metadata }) }));
vi.mock('../server/services/videoBatchService.js', async () => {
  const { sqlite } = await import('../server/db/index.js');
  const { VideoBatchStore } = await import('../server/services/videoBatchStore');
  return { tickVideoBatches: vi.fn(), batchStore: new VideoBatchStore(sqlite, {
    deduct: (id, amount) => sqlite.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').run(amount, id, amount).changes ? { source: 'user' } : null,
    refund: (id, amount) => { sqlite.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(amount, id); },
  }) };
});

import routes, { validateBatchInput } from '../server/routes/videoBatches';
import { batchStore } from '../server/services/videoBatchService';
import { sqlite } from '../server/db/index.js';
const nativeFetch = globalThis.fetch;
let server: Server; let origin: string;
const input = { name: 'test', model: 'test-video', resolution: '720p', aspect_ratio: '9:16', video_length: 6,
  autoRetry: false, maxRetries: 2, creatives: [{ prompt: '用户原词', count: 20, reference_images: [] }], requestKey: 'unique-request-key-1234', expectedUnitCost: 1.5 };
const balance = () => (sqlite.prepare('SELECT balance FROM users WHERE id=1').get() as any).balance;
async function request(endpoint: string, body?: any, user = 1) {
  const response = await nativeFetch(`${origin}/api/video-batches${endpoint}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() as any };
}
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use('/api/video-batches', routes);
  server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  sqlite.exec(`DELETE FROM video_batch_commands; DELETE FROM video_batch_attempts; DELETE FROM video_batch_items;
    DELETE FROM video_batches; DELETE FROM users; DELETE FROM models;
    INSERT INTO users VALUES(1,1,100),(2,1,100); INSERT INTO models VALUES('test-video',1,'["video"]');`);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === 'http://127.0.0.1:9876/api/video/validate') return Response.json({ unitCost: 1.5 });
    throw new Error('Unexpected upstream call');
  }));
});
afterAll(async () => { vi.unstubAllGlobals(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); sqlite.close(); });

describe('batch HTTP endpoints', () => {
  it('accepts up to 30 reference images for the 2.5-s model', () => {
    const images = Array.from({ length: 30 }, (_, index) => `https://example.test/${index}.jpg`);
    const validated = validateBatchInput({
      ...input,
      model: '2.5-s',
      video_length: 30,
      creatives: [{ ...input.creatives[0], reference_images: images }],
    });
    expect(validated.creatives[0].reference_images).toHaveLength(30);
    expect(() => validateBatchInput({
      ...input,
      model: '2.5-s',
      video_length: 30,
      creatives: [{ ...input.creatives[0], reference_images: [...images, 'https://example.test/30.jpg'] }],
    })).toThrow('素材格式或数量不正确');
  });

  it('requires login and rejects empty prompts before price checks or reservation', async () => {
    expect((await request('', undefined, 0)).status).toBe(401);
    const result = await request('/quote', { ...input, creatives: [{ ...input.creatives[0], prompt: '   ' }] });
    expect(result.status).toBe(400); expect(result.body.error).toContain('请输入视频描述'); expect(fetch).not.toHaveBeenCalled(); expect(balance()).toBe(100);
  });
  it('stores the original wording and dispatches matching media slots through the batch worker', async () => {
    const editorPrompt = {prompt:'  @张三 @视频1 ＠音频1 ',namedReferences:[{start:2,text:'@张三',labels:['图片1']}]};
    const creative = {prompt:'@Image1 @Video1 @Audio1', editorPrompt, count:1,
      reference_images:['https://example.test/a.jpg'],reference_videos:['https://example.test/b.mp4'],audio_urls:['https://example.test/c.mp3']};
    const requestBody = {...input,creatives:[creative]};
    expect((await request('/quote',requestBody)).status).toBe(200);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).prompt).toBe(creative.prompt);
    const {status,body} = await request('',requestBody);
    expect(status).toBe(200);
    sqlite.prepare('UPDATE video_batch_items SET next_run=0 WHERE batch_id=?').run(body.id);
    const item = batchStore.claim(body.items[0].id);
    expect(batchStore.context(item.id,item.attempts,1).body).toMatchObject({prompt:creative.prompt,editorPrompt});
    const stale = {...creative, prompt:'另一个提示词'};
    expect(validateBatchInput({...input,creatives:[stale]}).creatives[0]).not.toHaveProperty('editorPrompt');
  });
  it('quotes and stores a 20000-character creative without truncation', async () => {
    const prompt = '字'.repeat(20000) + '保留结尾';
    const longInput = {...input, creatives:[{...input.creatives[0], prompt}]};
    expect((await request('/quote', longInput)).status).toBe(200);
    expect(balance()).toBe(100);
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string).prompt).toBe(prompt);
    expect((await request('', longInput)).status).toBe(200);
    const row = sqlite.prepare('SELECT payload FROM video_batches').get() as any;
    expect(JSON.parse(row.payload).creatives[0].prompt).toBe(prompt);
  });
  it.each([0, 101, 1.5])('rejects invalid quantity %s without reservation', async count => {
    expect((await request('', { ...input, creatives: [{ ...input.creatives[0], count }] })).status).toBe(400);
    expect(balance()).toBe(100);
  });
  it('quotes without deduction and refuses stale prices', async () => {
    expect((await request('/quote', input)).body).toEqual({ total: 20, unitCost: 1.5, totalCost: 30 });
    expect(balance()).toBe(100);
    expect((await request('', { ...input, expectedUnitCost: 0.1 })).body.error).toContain('价格已变化');
    expect(balance()).toBe(100);
  });
  it('concurrent repeated submissions create one batch with one pre-deduction', async () => {
    const results = await Promise.all([request('', input), request('', input)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(results[0].body.id).toBe(results[1].body.id); expect(balance()).toBe(70);
    expect(results[0].body.items).toHaveLength(20);
    expect(results[0].body.payload).toBeUndefined(); expect(results[0].body.items[0].receipt).toBeUndefined();
  });
  it('only the owner can inspect, cancel, retry, or download a batch', async () => {
    const { body } = await request('', input); const id = body.id;
    expect((await request(`/${id}`, undefined, 2)).status).toBe(400);
    expect((await request(`/${id}/cancel-pending`, {}, 2)).status).toBe(400);
    expect((await request(`/${id}/retry-failed`, { requestKey: 'retry-request-key-1234' }, 2)).status).toBe(400);
    expect((await request(`/${id}/download`, {}, 2)).status).toBe(400);
    expect((await request('', undefined, 2)).body).toEqual([]); expect(balance()).toBe(70);
    const cancelled = await request(`/${id}/cancel-pending`, {});
    expect(cancelled.body.refunded).toBe(30); expect(balance()).toBe(100);
  });
  it('applies the server deadline and only releases the specified unstarted item once',async()=>{
    const {body}=await request('',input);
    const item=body.items[0];
    expect(item.next_run-body.serverNow).toBeGreaterThan(8000);
    const path='/'+body.id+'/items/'+item.id+'/cancel';
    expect((await request(path,{},2)).status).toBe(400);
    expect(balance()).toBe(70);
    for(let n=0;n<2;n++)expect((await request(path,{})).body.items[0].status).toBe('cancelled');
    expect(balance()).toBe(71.5);
  });
  it('does not accept a client-specified free price or hidden prepaid flag', async () => {
    expect((await request('', { ...input, expectedUnitCost: 0, prepaid: true, batchItemId: 100 })).status).toBe(400);
    expect(balance()).toBe(100);
  });
  it('refuses to enlarge the confirmed retry, even when another task fails during confirmation', async () => {
    const { body } = await request('', { ...input, creatives: [{ ...input.creatives[0], count: 2 }] });
    sqlite.prepare('UPDATE video_batch_items SET next_run=0 WHERE batch_id=?').run(body.id);
    const [a,b] = body.items.map((i: any) => batchStore.claim(i.id));
    const path = '/' + body.id + '/retry-failed';
    const key = crypto.randomUUID();
    batchStore.rejectDispatch(a, 'A 已失败');
    const shown = { items: [{ id: a.id, attempts: a.attempts }], amount: 1.5 };
    batchStore.rejectDispatch(b, 'B 也失败');
    const changed = await request(path, { requestKey: key, expectedRetry: shown });
    expect(changed.status).toBe(400);
    expect(changed.body.error).toContain('费用已变化');
    expect(balance()).toBe(100);
    const expectedRetry = { items: [...shown.items, { id: b.id, attempts: b.attempts }], amount: 3 };
    const retries = await Promise.all([1,2].map(() => request(path, { requestKey: key, expectedRetry })));
    expect(retries.map(r => r.status)).toEqual([200,200]);
    expect(balance()).toBe(97);
  });
  it('does not charge a later failed item on replay of a no-op retry or cancel the new attempt on replay of a bulk undo', async () => {
    const { body } = await request('', { ...input, creatives: [{ ...input.creatives[0], count: 1 }] });
    const path = '/' + body.id;
    const retry = { requestKey: crypto.randomUUID() }, undo = { requestKey: crypto.randomUUID() };
    sqlite.prepare('UPDATE video_batch_items SET next_run=0 WHERE batch_id=?').run(body.id);
    const claim = batchStore.claim(body.items[0].id);
    expect((await request(path + '/retry-failed', retry)).status).toBe(200);
    expect((await request(path + '/cancel-pending', undo)).status).toBe(200);
    batchStore.rejectDispatch(claim, '校验失败');
    expect((await request(path + '/retry-failed', retry)).status).toBe(200);
    expect(balance()).toBe(100);
    await request(path + '/retry-failed', { requestKey: crypto.randomUUID() });
    expect(balance()).toBe(98.5);
    expect((await request(path + '/cancel-pending', undo)).body.items[0].status).toBe('queued');
    const oldCancel = await request(path + '/items/' + claim.id + '/cancel', { requestKey: crypto.randomUUID(),
      expectedItem: { id: claim.id, attempts: 0, status: 'queued' } });
    expect(oldCancel.status).toBe(400);
    expect(balance()).toBe(98.5);
    await request(path + '/cancel-pending', { requestKey: crypto.randomUUID() });
    expect(balance()).toBe(100);
  });
  it('preflight provider validation failure prevents deduction', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: '该模型仅支持 15 秒' }, { status: 400 })));
    expect((await request('', input)).body.error).toContain('15 秒'); expect(balance()).toBe(100);
  });
});
