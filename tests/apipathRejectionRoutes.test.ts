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
const model = 'dola2.5';
const tokenKey = 'sk-apipath-local-rejection-test';
const last = () => db.select().from(contents).all().at(-1)!;
let server: Server, origin: string;
beforeAll(async () => {
  db.insert(tiers).values({id: 1, name: 'free', displayName: 'Test', allowedFeatures: '["video"]', dailyQuota: -1}).run();
  db.insert(users).values({id: 1, username: 'test', email: 'test@example.invalid', passwordHash: 'unused', balance: 100}).run();
  db.insert(apiTokens).values({userId: 1, name: 'API test', tokenKey, balance: 10}).run();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({data: [{id: model}]})));
  const channel = ChannelService.createChannel({ name: '通联测试', type: 'apipath', baseUrl: 'https://provider.invalid/v1', apiKey: 'test-key' });
  await ChannelService.syncModels(channel);
  const enabled = db.update(models).set({isActive: 1}).where(eq(models.modelId, model)).returning().get()!;
  db.insert(tierModelAccess).values({tierId: 1, modelId: enabled.id}).run();
  db.insert(modelPricing).values({modelPattern: model, billingType: 'per_call', inputPrice: 2}).run();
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
    expect(url).toBe('https://provider.invalid/v1/video/generations');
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
  const batch = batchStore.create(1, 'disabled-apipath-batch', {
    name: '通联批量测试', model, resolution: '720p', video_length: 10, aspect_ratio: '9:16',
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
