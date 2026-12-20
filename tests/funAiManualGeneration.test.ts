import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { db, sqlite } from '../server/db/index.js';
import { apiTokens, contents, models, tiers, users } from '../server/db/schema.js';
import { env } from '../server/config/env.js';
import adminRoutes from '../server/routes/admin.js';
import channelRoutes from '../server/routes/channels.js';
import pricingRoutes from '../server/routes/pricing.js';
import videoRoutes from '../server/routes/video.js';
import apiRoutes from '../server/routes/v1.js';
import { localizeGeneratedImage } from '../server/routes/imageGen.js';
import { ChannelService } from '../server/services/channelService.js';
import { sanitizeContentRoutingForClient } from '../server/services/contentService.js';
import { publicApiDiagnostics } from '../server/services/publicApiDiagnostics.js';
import { batchStore, tickVideoBatches } from '../server/services/videoBatchService.js';
import { resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import type { ChannelModelDraft } from '../shared/channelModelConfiguration.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/routes/imageGen.js', () => ({ localizeGeneratedImage: vi.fn(async () => 'https://site.invalid/results/manual.png') }));
vi.mock('../server/services/videoLocalizationService.js', () => ({ downloadAndLocalizeVideo: vi.fn(async () => '/uploads/manual.mp4') }));

const localFetch = globalThis.fetch;
const apiKey = 'sk-test-manual-only';
const provider = 'https://media-provider.invalid', originalKey = 'test-provider-key';
const reference = 'https://assets.invalid/reference.jpg';
const videoDraft: ChannelModelDraft = {
  modelId: 'studio-motion', displayName: 'Studio Motion', kind: 'video',
  // A family-like name must not select the built-in Kling role mapping.
  upstreamModel: 'kling-future-unified', funai: { protocol: 'videos' },
  limits: { ...defaultRoutingLimits(), resolutions: ['720p', '1080p'], ratios: ['16:9', '9:16'], maxImages: 2,
    duration: { mode: 'options', min: 5, max: 9, values: [5, 9], step: 1 } },
};
const videoInput = { model: videoDraft.modelId, prompt: 'Street at dawn', seconds: 9, ratio: '9:16', resolution: '1080p', image_urls: [reference] };
const imageDraft = (protocol: 'images' | 'gemini'): ChannelModelDraft => ({
  modelId: 'studio-photo', displayName: 'Studio Photo', kind: 'image',
  upstreamModel: 'new-image-model', funai: { protocol },
  limits: { ...defaultRoutingLimits(), resolutions: ['1K', '2K'], ratios: ['1:1', '4:3'], maxImages: 2 },
});
let server: Server, base: string, configuration: string, channelId: number;
let upstream: ReturnType<typeof vi.fn<typeof fetch>>;
const order = () => db.select().from(contents).get();
const balance = () => db.select().from(apiTokens).get()!.balance;
const userBalance = () => db.select().from(users).get()!.balance;
const metadata = () => JSON.parse(order()!.metadata);
const adminToken = jwt.sign({ userId: 1 }, env.JWT_SECRET);

function checkPublicHistory() {
  const row = order()!;
  const privateMetadata = metadata();
  const web = sanitizeContentRoutingForClient(row);
  const api = publicApiDiagnostics({ id: 'task_' + row.id, metadata: row.metadata });
  for (const value of [JSON.parse(web.metadata), api.metadata]) {
    expect(value).not.toHaveProperty('funAiCredential');
    expect(value).not.toHaveProperty('funAiImage');
    expect(value).not.toHaveProperty('funAiInitialTask');
    expect(value).not.toHaveProperty('imageJobs');
    expect(JSON.stringify(value)).not.toContain(privateMetadata.upstreamTaskId);
    expect(value.billingStatus).toBe(privateMetadata.billingStatus);
  }
  expect(metadata()).toEqual(privateMetadata);
}

async function call(path: string, body?: object, method = body ? 'POST' : 'GET', expected = 200) {
  const token = path.startsWith('/api/') ? adminToken : apiKey;
  const response = await localFetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(expected);
  return result;
}

async function publish(draft: ChannelModelDraft) {
  const { version } = await call(configuration);
  const saved = await call(configuration, { draft, version }, 'PUT');
  expect(saved).toMatchObject({ canAdd: true, funai: true, models: [{
    modelId: draft.modelId, upstreamModel: draft.upstreamModel, funai: draft.funai, editable: true, enabled: false,
  }] });
  expect((await call('/v1/models')).data).toEqual([]);
  await call('/api/admin/pricing', { modelPattern: draft.modelId, billingType: 'per_call', inputPrice: 2 });
  await call('/api/admin/models/' + db.select().from(models).get()!.id, { isActive: 1 }, 'PUT');
  expect((await call('/v1/models')).data).toMatchObject([{ id: draft.modelId }]);
  expect((await call('/v1/pricing')).data).toMatchObject([{ model: draft.modelId, unit_price: 2 }]);
  expect(upstream).not.toHaveBeenCalled();
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use('/api/admin/channels', channelRoutes);
  app.use('/api/admin/pricing', pricingRoutes);
  app.use('/api/video', videoRoutes);
  app.use('/v1', apiRoutes);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
beforeEach(() => {
  for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
    sqlite.exec(`DELETE FROM "${name}"`);
  }
  db.insert(tiers).values({ id: 1, name: 'test', displayName: 'test', dailyQuota: -1, allowedFeatures: '["*"]' }).run();
  db.insert(users).values({ id: 1, email: 'manual@example.test', role: 'super_admin', username: 'admin', passwordHash: 'unused', balance: 100 }).run();
  db.insert(apiTokens).values({ id: 1, userId: 1, tokenKey: apiKey, name: 'test', balance: 50 }).run();
  upstream = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected upstream request'));
  vi.stubGlobal('fetch', upstream);
  channelId = ChannelService.createChannel({ name: 'QQ-Fecher', type: 'funai', baseUrl: provider + '/v1', apiKey: originalKey });
  configuration = '/api/admin/channels/' + channelId + '/model-configurations';
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  sqlite.close();
});

describe('QQ-Fecher manual model generation through administrator and customer HTTP routes', () => {
  it('enforces saved limits before charging, then persists the video ID before polling and settles once', async () => {
    await publish(videoDraft);
    await call('/v1/videos', { ...videoInput, seconds: 7 }, 'POST', 400);
    expect(order()).toBeUndefined();
    expect(balance()).toBe(50);
    expect(upstream).not.toHaveBeenCalled();
    let receipt;
    upstream.mockResolvedValueOnce(Response.json({ id: 'job/video', status: 'queued' }))
      .mockImplementationOnce(async () => {
        receipt = metadata();
        return Response.json({ status: 'completed', url: 'https://cdn.invalid/result.mp4' });
      });
    const task = await call('/v1/videos', videoInput);
    await vi.waitFor(() => expect(order()?.status).toBe('completed'));
    expect(await call('/v1/videos/' + task.id)).toMatchObject({ model: videoDraft.modelId, status: 'completed', billing_status: 'settled' });
    expect(receipt).toMatchObject({ upstreamTaskId: 'job/video', upstreamModel: videoDraft.upstreamModel });
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([provider + '/v1/videos', provider + '/v1/videos/job%2Fvideo']);
    const body = JSON.parse(String(upstream.mock.calls[0][1]!.body));
    expect(body).toMatchObject({ model: videoDraft.upstreamModel, seconds: 9, aspect_ratio: '9:16', resolution: '1080p', images: [reference] });
    expect(body).not.toHaveProperty('element_references');
    expect(balance()).toBe(48);
    expect(userBalance()).toBe(100);
  });

  it('honors documented aliases and follows an accepted task even when the gateway reports HTTP 502', async () => {
    await publish(videoDraft);
    const input = { model: videoDraft.modelId, prompt: 'A lake', image_refs: [reference], resolution_name: '1080p', duration: 9 };
    for (const extra of [{ videos: ['https://cdn.invalid/ref.mp4'] }, { image_urls: [reference] },
      { seconds: 5 }, { resolution: '720p' }, { ratio: '9:16', aspect_ratio: '16:9' }]) {
      await call('/v1/videos', { ...input, ...extra }, 'POST', 400);
    }
    expect(upstream).not.toHaveBeenCalled();
    expect(balance()).toBe(50);
    upstream.mockResolvedValueOnce(Response.json({ task_id: 'accepted' }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ id: 'accepted', status: 'completed', url: 'https://cdn.invalid/film.mp4' }));
    await call('/v1/videos', input);
    await vi.waitFor(() => expect(order()?.status).toBe('completed'));
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([provider + '/v1/videos', provider + '/v1/videos/accepted']);
    expect(JSON.parse(String(upstream.mock.calls[0][1]?.body))).toMatchObject({ images: [reference], resolution: '1080p', seconds: 9 });
    expect(balance()).toBe(48);
  });

  it('exposes verified video controls under the new public alias and preserves an explicit false', async () => {
    const draft = { ...videoDraft, upstreamModel: 'veo-3.1-lite', limits: { ...videoDraft.limits,
      duration: { mode: 'options' as const, min: 4, max: 8, values: [4, 8], step: 1 }, defaultSeconds: 8,
    } };
    await publish(draft);
    const [model] = (await call('/v1/models')).data;
    expect(model).toMatchObject({ id: draft.modelId, routingLimits: { defaultSeconds: 8 },
      parameterSchema: { properties: { audio: { type: 'boolean' } } } });
    upstream.mockResolvedValueOnce(Response.json({ id: 'audio-task', status: 'queued' }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', url: 'https://cdn.invalid/quiet.mp4' }));
    await call('/v1/videos', { model: draft.modelId, prompt: 'Snow', model_parameters: { audio: false } });
    await vi.waitFor(() => expect(order()?.status).toBe('completed'));
    expect(JSON.parse(String(upstream.mock.calls[0][1]?.body))).toMatchObject({
      model: draft.upstreamModel, seconds: 8, audio: false,
    });
  });

  it.each(['completed', 'failed'])('settles a %s prepaid website batch exactly once even with auto-retry enabled', async status => {
    await publish(videoDraft);
    const id = batchStore.create(1, crypto.randomUUID(), {
      name: 'manual', model: videoDraft.modelId, resolution: '720p', aspect_ratio: '16:9', video_length: 5,
      autoRetry: true, maxRetries: 2, creatives: [{ prompt: 'Street at dusk', count: 1, reference_images: [] }],
    }, 2, base);
    const itemId = batchStore.detail(id, 1).items[0].id;
    upstream.mockImplementationOnce(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe('/api/video/generate');
      return localFetch(base + '/api/video/generate', init);
    }).mockResolvedValueOnce(Response.json({ id: 'batch-id', status: 'queued' }))
      .mockResolvedValueOnce(Response.json(status === 'completed'
        ? { status, url: 'https://cdn.invalid/batch.mp4' }
        : { status, error: { code: 'generation_timeout', message: 'generation timed out' } }));
    tickVideoBatches();
    await vi.waitFor(() => expect(order()?.status).toBe(status));
    tickVideoBatches();
    tickVideoBatches();
    expect(batchStore.item(itemId)).toMatchObject({
      status, billing_state: status === 'completed' ? 'charged' : 'refunded', attempts: 1, retry_count: 0,
    });
    expect(metadata().upstreamTaskId).toBe('batch-id');
    expect(JSON.parse(String(upstream.mock.calls[1][1]?.body))).toMatchObject({ model: videoDraft.upstreamModel, seconds: 5 });
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(userBalance()).toBe(status === 'completed' ? 98 : 100);
    expect(balance()).toBe(50);
  });

  it('uses the asynchronous image protocol for the custom model and records the original ID before GET', async () => {
    await publish(imageDraft('images'));
    let receipt;
    upstream.mockResolvedValueOnce(Response.json({ id: 'job/photo', status: 'queued' }))
      .mockImplementationOnce(async () => {
        receipt = metadata();
        return Response.json({ status: 'completed', data: [{ url: 'https://cdn.invalid/photo.png' }] });
      });
    const result = await call('/v1/images/generations', {
      model: 'studio-photo', prompt: 'A vase', image_urls: [reference], ratio: '4:3', resolution: '2K',
    });
    expect(result.data).toEqual([{ url: 'https://site.invalid/results/manual.png' }]);
    expect(receipt).toMatchObject({ upstreamTaskId: 'job/photo', upstreamModel: 'new-image-model' });
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([provider + '/v1/videos', provider + '/v1/videos/job%2Fphoto']);
    expect(JSON.parse(String(upstream.mock.calls[0][1]?.body))).toMatchObject({
      model: 'new-image-model', output_resolution: '2K', aspect_ratio: '4:3', images: [reference],
    });
    expect(order()).toMatchObject({ status: 'completed', cost: 2 });
    checkPublicHistory();
    expect(balance()).toBe(48);
  });

  it('uses the configured Gemini protocol independently of the upstream name, without asynchronous polling', async () => {
    await publish(imageDraft('gemini'));
    const inlineData = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=' };
    upstream.mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ inlineData }] } }] }));
    await call('/v1/images/generations', {
      model: 'studio-photo', prompt: 'Blue sky', resolution: '1K', images: ['data:image/png;base64,' + inlineData.data],
    });
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe(provider + '/v1beta/models/new-image-model:generateContent');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      contents: [{ role: 'user', parts: [
        { text: 'Blue sky' }, { inlineData: { mimeType: 'image/jpeg', data: expect.stringMatching(/^\/9j\//) } },
      ] }],
      generationConfig: { imageConfig: { imageSize: '1K', aspectRatio: '1:1' } },
    });
    expect(vi.mocked(localizeGeneratedImage).mock.calls[0][0]).toBe('data:image/png;base64,' + inlineData.data);
    expect(balance()).toBe(48);
  });

  it('records an immediate failed image receipt and refunds once without polling or replay', async () => {
    await publish(imageDraft('images'));
    await call('/v1/images/generations', { model: 'studio-photo', prompt: 'Trees', quality: 'high' }, 'POST', 400);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({
      id: 'failed-image', status: 'failed', error: { code: 'invalid_image', message: 'new-image-model failed-image aspect ratio denied' },
    }));
    const result = await call('/v1/images/generations', { model: 'studio-photo', prompt: 'Trees' }, 'POST', 502);
    expect(JSON.stringify(result)).not.toMatch(/new-image-model|failed-image/i);
    expect(JSON.stringify(await call('/v1/images/tasks/' + result.id))).not.toMatch(/new-image-model|failed-image/i);
    resumeSpecificationTasks();
    resumeSpecificationTasks();
    expect(order()).toMatchObject({ status: 'failed', cost: 0 });
    expect(metadata()).toMatchObject({
      upstreamTaskId: 'failed-image', error: expect.stringContaining('aspect ratio denied'),
      billingStatus: 'refunded', requiresReview: false,
    });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(50);
  });

  it('keeps an unacknowledged image submission reserved and never replays it on recovery', async () => {
    await publish(imageDraft('images'));
    upstream.mockRejectedValueOnce(new DOMException('response lost', 'TimeoutError'));
    const result = await call('/v1/images/generations', { model: 'studio-photo', prompt: 'A river' }, 'POST', 202);
    expect(result.requires_review).toBe(true);
    resumeSpecificationTasks();
    resumeSpecificationTasks();
    expect(metadata()).toMatchObject({ billingStatus: 'review', requiresReview: true });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(48);
  });

  it.each([200, 400])('refunds a documented HTTP %i image rejection without creating a second request', async status => {
    await publish(imageDraft('images'));
    upstream.mockResolvedValueOnce(Response.json({
      error: { type: 'invalid_request_error', code: 'invalid_image', message: 'unsupported reference type' },
    }, { status }));
    const result = await call('/v1/images/generations', { model: 'studio-photo', prompt: 'Trees' }, 'POST', 502);
    expect(result).toMatchObject({ status: 'failed', requires_review: false, error: expect.stringContaining('unsupported reference type') });
    expect(metadata()).toMatchObject({ billingStatus: 'refunded', error: expect.stringContaining('invalid_image') });
    resumeSpecificationTasks();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(50);
  });

  it('retains an accepted image after a query failure and resumes it with GET only under the original key', async () => {
    await publish(imageDraft('images'));
    upstream.mockResolvedValueOnce(Response.json({ id: 'photo-resume', status: 'queued' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'invalid_api_key', message: 'query denied' } }, { status: 401 }));
    const pending = await call('/v1/images/generations', { model: 'studio-photo', prompt: 'Lake' }, 'POST', 202);
    expect(pending).toMatchObject({ status: 'processing', id: 'task_' + order()!.id });
    const statusPath = '/v1/images/tasks/' + pending.id;
    expect(new URL(pending.status_url).pathname).toBe(statusPath);
    expect(await call(statusPath)).toMatchObject({ status: 'processing' });
    expect(metadata()).toMatchObject({ upstreamTaskId: 'photo-resume', billingStatus: 'reserved' });
    expect(balance()).toBe(48);
    ChannelService.updateChannel(channelId, { apiKey: 'rotated-key' });
    resumeSpecificationTasks();
    await vi.waitFor(() => expect(metadata().reviewKind).toBe('query'));
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(balance()).toBe(48);
    ChannelService.updateChannel(channelId, { apiKey: originalKey });
    upstream.mockResolvedValueOnce(Response.json({ status: 'completed', data: [{ url: 'https://cdn.invalid/resume.png' }] }));
    await vi.waitFor(() => { resumeSpecificationTasks(); expect(order()?.status).toBe('completed'); });
    expect(metadata()).toMatchObject({ upstreamTaskId: 'photo-resume', billingStatus: 'settled', requiresReview: false });
    expect(await call(statusPath)).toMatchObject({ status: 'completed', data: [{ url: 'https://site.invalid/results/manual.png' }] });
    db.insert(apiTokens).values({ id: 2, userId: 1, tokenKey: 'sk-other-token', name: 'other token', balance: 10 }).run();
    expect((await localFetch(base + statusPath, { headers: { Authorization: 'Bearer sk-other-token' } })).status).toBe(404);
    expect(upstream.mock.calls.map(([url, init]) => [init?.method || 'GET', url])).toEqual([
      ['POST', provider + '/v1/videos'], ['GET', provider + '/v1/videos/photo-resume'], ['GET', provider + '/v1/videos/photo-resume'],
    ]);
    expect(new Headers(upstream.mock.calls[2][1]?.headers).get('authorization')).toBe('Bearer ' + originalKey);
    expect(balance()).toBe(48);
  });

  it('waits for the original key after video acceptance, then recovers the exact task without another POST', async () => {
    await publish(videoDraft);
    upstream.mockImplementationOnce(async () => {
      ChannelService.updateChannel(channelId, { apiKey: 'rotated-key' });
      return Response.json({ id: 'original/video', status: 'queued' });
    });
    const task = await call('/v1/videos', videoInput);
    await vi.waitFor(() => expect(metadata()).toMatchObject({
      reviewKind: 'query', upstreamTaskId: 'original/video', billingStatus: 'reserved',
    }));
    resumeSpecificationTasks();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(48);
    ChannelService.updateChannel(channelId, { apiKey: originalKey });
    upstream.mockResolvedValueOnce(Response.json({ status: 'completed', url: 'https://cdn.invalid/original.mp4' }));
    await vi.waitFor(() => { resumeSpecificationTasks(); expect(order()?.status).toBe('completed'); });
    expect(await call('/v1/videos/' + task.id)).toMatchObject({ status: 'completed', billing_status: 'settled' });
    expect(upstream).toHaveBeenCalledTimes(2);
    const [url, init] = upstream.mock.calls[1];
    expect([init?.method || 'GET', url]).toEqual(['GET', provider + '/v1/videos/original%2Fvideo']);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + originalKey);
    expect(balance()).toBe(48);
  });

  it.each(['rejected', 'failed-on-create', 'timeout'])('does not resubmit a %s video on recovery and applies the correct billing decision', async outcome => {
    await publish(videoDraft);
    if (outcome === 'rejected') upstream.mockResolvedValueOnce(Response.json({
      error: { code: 'insufficient_user_quota', message: 'quota exhausted' },
    }, { status: 403 }));
    else if (outcome === 'failed-on-create') upstream.mockResolvedValueOnce(Response.json({
      id: 'job-rejected', status: 'failed', error: { code: 'generation_failed', message: 'generation refused' },
    }));
    else upstream.mockRejectedValueOnce(new DOMException('submission timed out', 'TimeoutError'));
    const first = await call('/v1/videos', videoInput);
    const status = outcome === 'timeout' ? 'review' : 'refunded';
    await vi.waitFor(() => expect(metadata().billingStatus).toBe(status));
    resumeSpecificationTasks();
    resumeSpecificationTasks();
    if (outcome === 'timeout') expect((await call('/v1/videos', videoInput)).id).toBe(first.id);
    const result = await call('/v1/videos/' + first.id);
    expect(JSON.stringify(result)).not.toMatch(/media-provider\.invalid|QQ-Fecher|kling-future-unified|job-rejected|funai/i);
    if (outcome === 'failed-on-create') {
      expect(metadata()).toMatchObject({ upstreamTaskId: 'job-rejected', error: expect.stringContaining('generation refused') });
      checkPublicHistory();
    }
    expect(result).toMatchObject(outcome !== 'timeout'
      ? { status: 'failed', billing_status: 'refunded', refund_amount: 2 }
      : { requires_review: true, billing_status: 'review' });
    expect(db.select().from(contents).all()).toHaveLength(1);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(outcome === 'timeout' ? 48 : 50);
  });
});
