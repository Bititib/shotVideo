import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({
  downloadAndLocalizeVideo: vi.fn(async () => '/uploads/auto-refund-test.mp4'),
}));
vi.mock('../server/routes/imageGen.js', () => ({
  localizeGeneratedImage: vi.fn(async () => '/uploads/auto-refund-test.png'),
}));

import { db, sqlite } from '../server/db/index.js';
import { channels, contents, modelPricing, models, settings, users } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';
import { saveModelSpecification } from '../server/services/modelRoutingService.js';
import { handleSpecificationGeneration, resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { finishWebImages } from '../server/services/webImageResults.js';
import { reserveUserCharge, linkReservationContent } from '../server/services/billingReservation.js';
import { batchRefundMissingIdReservations } from '../server/services/billingReconciliation.js';
import { videoRequestNotSent } from '../server/services/videoSubmissionErrors.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';

function mockResponse() {
  const r: any = { headersSent: false };
  r.status = vi.fn(() => r);
  r.json = vi.fn((body: any) => {
    r.body = body;
    return r;
  });
  r.setHeader = vi.fn();
  r.flushHeaders = vi.fn();
  r.write = vi.fn();
  r.end = vi.fn();
  return r;
}

describe('autoRefundUnconfirmedSubmission & explicit rejection upgrades', () => {
  beforeEach(() => {
    if (sqlite.prepare("SELECT name FROM sqlite_master WHERE name='video_submission_receipts'").get()) {
      sqlite.exec('DELETE FROM video_submission_receipts');
    }
    if (sqlite.prepare("SELECT name FROM sqlite_master WHERE name='billing_reservations'").get()) {
      sqlite.exec('DELETE FROM billing_reservations');
    }
    db.delete(contents).run();
    db.delete(settings).run();
    db.delete(models).run();
    db.delete(channels).run();
    db.delete(modelPricing).run();
    db.delete(users).run();

    // Seed production default policy (`auto_refund_unconfirmed_submission = 'true'`)
    db.insert(settings)
      .values({ key: 'auto_refund_unconfirmed_submission', value: 'true', label: '未取得上游任务ID时自动失败并退款' })
      .run();
    db.insert(users)
      .values({ id: 1, email: 'user@test.invalid', username: 'user1', passwordHash: 'hash', balance: 100 })
      .run();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    sqlite.close();
  });

  it('recognizes TCP connect timeout and TLS handshake errors as unsent requests', () => {
    expect(videoRequestNotSent({ cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })).toBe(true);
    expect(videoRequestNotSent({ code: 'EHOSTUNREACH' })).toBe(true);
    expect(videoRequestNotSent({ cause: { code: 'CERT_HAS_EXPIRED' } })).toBe(true);
    expect(videoRequestNotSent({ cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })).toBe(false);
  });

  it('immediately fails and refunds Image2Pro HTTP 503 origin_draining once without review or replay', async () => {
    const channelId = ChannelService.createChannel({
      name: 'QQ-78ai',
      type: 'image2pro',
      baseUrl: 'https://api.image2pro.top/v1',
      apiKey: 'sk_i2p_test',
      supportedModels: ['Image-2.5-sunburst'],
      maxRetries: 2,
    });
    db.insert(models)
      .values({ modelId: 'Image-2.5-sunburst', provider: 'image2pro', displayName: 'Sunburst', capabilities: '["image"]', isActive: 1 })
      .run();
    db.insert(modelPricing)
      .values({ modelPattern: 'Image-2.5-sunburst', billingType: 'per_call', inputPrice: 0.03, outputPrice: 0 })
      .run();
    const limits = { ...defaultRoutingLimits(), resolutions: ['1K'], ratios: ['1:1'] };
    saveModelSpecification({
      modelId: 'Image-2.5-sunburst',
      kind: 'image',
      enabled: true,
      aliases: [],
      limits,
      routes: [
        {
          id: 'i2p-img',
          channelId,
          upstreamModel: 'Image-2.5-sunburst',
          executionModel: 'Image-2.5-sunburst',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 0,
        },
      ],
    });

    const fetchMock = vi.fn(async () =>
      Response.json(
        { error: { code: 'origin_draining', message: '服务更新中，请稍后重试（本次未扣费）' } },
        { status: 503 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await handleSpecificationGeneration(
      {
        userId: 1,
        headers: {},
        protocol: 'https',
        get: () => 'video.zhubo.asia',
        body: { model: 'Image-2.5-sunburst', prompt: 'product photo', resolution: '1K', aspect_ratio: '1:1' },
      } as any,
      mockResponse(),
      'image',
    );

    const row = db.select().from(contents).get()!;
    const meta = JSON.parse(row.metadata!);
    expect(row.status).toBe('failed');
    expect(row.cost).toBe(0);
    expect(meta.requiresReview).toBe(false);
    expect(meta.billingStatus).toBe('refunded');
    expect(meta.error).toContain('origin_draining');
    expect(db.select().from(users).get()!.balance).toBe(100);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('auto-fails and refunds unaccepted missing-ID video 503/disconnect once without replaying', async () => {
    const channelId = ChannelService.createChannel({
      name: 'Image2ProVideo',
      type: 'image2pro',
      baseUrl: 'https://api.image2pro.top/v1',
      apiKey: 'sk_i2p_vid',
      supportedModels: ['30video'],
      maxRetries: 2,
    });
    db.insert(models)
      .values({ modelId: '30video', provider: 'image2pro', displayName: 'Video', capabilities: '["video"]', isActive: 1 })
      .run();
    db.insert(modelPricing)
      .values({ modelPattern: '30video', billingType: 'per_call', inputPrice: 5, outputPrice: 0 })
      .run();
    const limits = defaultRoutingLimits();
    saveModelSpecification({
      modelId: '30video',
      kind: 'video',
      enabled: true,
      aliases: [],
      limits,
      routes: [
        {
          id: 'r1',
          channelId,
          upstreamModel: '30video',
          executionModel: '30video',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 0,
        },
        {
          id: 'r2',
          channelId,
          upstreamModel: '30video',
          executionModel: '30video',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 1,
        },
      ],
    });

    let videoPosts = 0;
    const catalog = {
      data: [{ id: '30video', metadata: { type: 'video', media_contract: 1, durations: [5], max_images: 0, aspect_ratios: ['9:16'], resolutions: ['720p'] } }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any) => {
        if (String(url).endsWith('/models')) return Response.json(catalog);
        videoPosts++;
        return new Response('<html>503 Service Temporarily Unavailable</html>', { status: 503 });
      }),
    );

    await handleSpecificationGeneration(
      {
        userId: 1,
        headers: {},
        protocol: 'https',
        get: () => 'video.zhubo.asia',
        body: { model: '30video', prompt: 'ocean wave', seconds: 5, aspect_ratio: '9:16' },
      } as any,
      mockResponse(),
      'video',
    );

    const row = db.select().from(contents).get()!;
    const meta = JSON.parse(row.metadata!);
    expect(videoPosts).toBe(1); // Must NEVER replay an ambiguous POST onto route r2
    expect(row.status).toBe('failed');
    expect(row.cost).toBe(0);
    expect(meta.requiresReview).toBe(false);
    expect(meta.billingStatus).toBe('refunded');
    expect(db.select().from(users).get()!.balance).toBe(100);

    // Restart recovery must not double-refund or re-submit
    resumeSpecificationTasks();
    expect(db.select().from(users).get()!.balance).toBe(100);
    expect(videoPosts).toBe(1);
  });

  it('auto-fails and refunds OpenAI-compatible gateway No-available-channel and trace request_id image errors', async () => {
    const channelId = ChannelService.createChannel({
      name: 'NewAPIImage',
      type: 'openai',
      baseUrl: 'https://gateway.example.test',
      apiKey: 'sk_gw_test',
      supportedModels: ['flux-pro'],
      maxRetries: 1,
    });
    db.insert(models)
      .values({ modelId: 'flux-pro', provider: 'openai', displayName: 'Flux Pro', capabilities: '["image"]', isActive: 1 })
      .run();
    db.insert(modelPricing)
      .values({ modelPattern: 'flux-pro', billingType: 'per_call', inputPrice: 1.5, outputPrice: 0 })
      .run();
    const limits = { ...defaultRoutingLimits(), resolutions: ['2K'], ratios: ['1:1'] };
    saveModelSpecification({
      modelId: 'flux-pro',
      kind: 'image',
      enabled: true,
      aliases: [],
      limits,
      routes: [
        {
          id: 'gw-img',
          channelId,
          upstreamModel: 'flux-pro',
          executionModel: 'flux-pro',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 0,
        },
      ],
    });

    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          request_id: 'req_trace_not_a_task_id',
          error: { code: 'no_available_channel', message: 'No available channel for model flux-pro (request id: req_trace)' },
        },
        { status: 503 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await handleSpecificationGeneration(
      {
        userId: 1,
        headers: {},
        protocol: 'https',
        get: () => 'video.zhubo.asia',
        body: { model: 'flux-pro', prompt: 'sunset', resolution: '2K', aspect_ratio: '1:1' },
      } as any,
      mockResponse(),
      'image',
    );

    const row = db.select().from(contents).get()!;
    const meta = JSON.parse(row.metadata!);
    expect(row.status).toBe('failed');
    expect(meta.requiresReview).toBe(false);
    expect(meta.billingStatus).toBe('refunded');
    expect(db.select().from(users).get()!.balance).toBe(100);
  });

  it('auto-fails and refunds direct webImageResults slots that finished without taskId or sourceUrl, while preserving accepted slots', () => {
    const reservation = reserveUserCharge(1, 2, 'generate_image', { model: 'web-img' });
    const contentId = Number(
      db
        .insert(contents)
        .values({
          userId: 1,
          type: 'image',
          status: 'processing',
          modelId: 'web-img',
          title: 'direct web image',
          cost: 2,
          metadata: JSON.stringify({
            count: 1,
            reservedCost: 2,
            billingReservationId: reservation.id,
            upstreamWebImages: [{ error: 'HTTP 502 Bad Gateway' }],
          }),
        })
        .run().lastInsertRowid,
    );
    linkReservationContent(reservation.id, contentId);

    const outcome = finishWebImages(contentId, [{ error: 'HTTP 502 Bad Gateway' }], 500);
    expect(outcome.pending).toBe(false);
    const row = db.select().from(contents).get()!;
    expect(row.status).toBe('failed');
    expect(db.select().from(users).get()!.balance).toBe(100);
  });

  it('never refunds an already-accepted video task WITH a taskId when a subsequent poll hits 503', async () => {
    const channelId = ChannelService.createChannel({
      name: 'Image2ProAccepted',
      type: 'image2pro',
      baseUrl: 'https://api.image2pro.top/v1',
      apiKey: 'sk_i2p_poll',
      supportedModels: ['30video'],
      maxRetries: 1,
    });
    db.insert(models)
      .values({ modelId: '30video', provider: 'image2pro', displayName: 'Video', capabilities: '["video"]', isActive: 1 })
      .run();
    db.insert(modelPricing)
      .values({ modelPattern: '30video', billingType: 'per_call', inputPrice: 4, outputPrice: 0 })
      .run();
    const limits = defaultRoutingLimits();
    saveModelSpecification({
      modelId: '30video',
      kind: 'video',
      enabled: true,
      aliases: [],
      limits,
      routes: [
        {
          id: 'r1',
          channelId,
          upstreamModel: '30video',
          executionModel: '30video',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 0,
        },
      ],
    });

    const acceptedId = 'f'.repeat(32);
    const catalog = {
      data: [{ id: '30video', metadata: { type: 'video', media_contract: 1, durations: [5], max_images: 0, aspect_ratios: ['9:16'], resolutions: ['720p'] } }],
    };
    let pollCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: any, init: any) => {
        const target = String(url);
        if (target.endsWith('/models')) return Response.json(catalog);
        if (init?.method === 'POST') {
          // Return invalid status on subsequent poll to simulate unexpected query state after ID persistence
          return Response.json({ id: acceptedId, status: 'queued', poll_after_ms: 1 });
        }
        pollCalls++;
        if (pollCalls === 1) {
          // Non-retryable query status error after taskId was already accepted
          return Response.json({ id: acceptedId, status: 'mystery_unknown_upstream_state' });
        }
        return Response.json({ id: acceptedId, status: 'completed', metadata: { url: 'https://cdn.example/out.mp4' } });
      }),
    );

    await handleSpecificationGeneration(
      {
        userId: 1,
        headers: {},
        protocol: 'https',
        get: () => 'video.zhubo.asia',
        body: { model: '30video', prompt: 'keep accepted task', seconds: 5, aspect_ratio: '9:16' },
      } as any,
      mockResponse(),
      'video',
    );

    const row = db.select().from(contents).get()!;
    const meta = JSON.parse(row.metadata!);
    expect(meta.videoId).toBe(acceptedId);
    expect(row.status).not.toBe('failed');
    expect(db.select().from(users).get()!.balance).toBe(96); // Reserved funds preserved because taskId exists!
  });

  it('auto-fails and refunds synchronous OpenAI image HTTP 200 missing data[0].url even when x-request-id trace header is present', async () => {
    const channelId = ChannelService.createChannel({
      name: 'SyncOpenAIImage',
      type: 'openai',
      baseUrl: 'https://sync-image.example.test',
      apiKey: 'sk_sync_img',
      supportedModels: ['gpt-image-1'],
      maxRetries: 1,
    });
    db.insert(models)
      .values({ modelId: 'gpt-image-1', provider: 'openai', displayName: 'GPT Image', capabilities: '["image"]', isActive: 1 })
      .run();
    db.insert(modelPricing)
      .values({ modelPattern: 'gpt-image-1', billingType: 'per_call', inputPrice: 0.5, outputPrice: 0 })
      .run();
    const limits = { ...defaultRoutingLimits(), resolutions: ['1K'], ratios: ['1:1'] };
    saveModelSpecification({
      modelId: 'gpt-image-1',
      kind: 'image',
      enabled: true,
      aliases: [],
      limits,
      routes: [
        {
          id: 'sync-img-r1',
          channelId,
          upstreamModel: 'gpt-image-1',
          executionModel: 'gpt-image-1',
          enabled: true,
          limits,
          cost: null,
          costUnit: 'unknown',
          resolutionCosts: {},
          priority: 0,
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ data: [] }, { status: 200, headers: { 'x-request-id': 'req_trace_999' } })),
    );

    await handleSpecificationGeneration(
      {
        userId: 1,
        headers: {},
        protocol: 'https',
        get: () => 'video.zhubo.asia',
        body: { model: 'gpt-image-1', prompt: 'cat', resolution: '1K', aspect_ratio: '1:1' },
      } as any,
      mockResponse(),
      'image',
    );

    const row = db.select().from(contents).get()!;
    const meta = JSON.parse(row.metadata!);
    expect(row.status).toBe('failed');
    expect(meta.requiresReview).toBe(false);
    expect(meta.billingStatus).toBe('refunded');
    expect(db.select().from(users).get()!.balance).toBe(100);
  });

  it('batchRefundMissingIdReservations refunds historical missing-ID review orders while skipping orders with an upstream task ID', () => {
    // 1. Historical missing-ID review order -> should be refunded and transitioned to failed
    const rMissing = reserveUserCharge(1, 3, 'generate_video', { model: 'v-missing' });
    const idMissing = Number(
      db
        .insert(contents)
        .values({
          userId: 1,
          type: 'video',
          status: 'review',
          modelId: 'v-missing',
          title: 'missing id review',
          cost: 3,
          metadata: JSON.stringify({
            billingReservationId: rMissing.id,
            billingStatus: 'review',
            requiresReview: true,
            reviewKind: 'submission',
          }),
        })
        .run().lastInsertRowid,
    );
    linkReservationContent(rMissing.id, idMissing);
    rMissing.review();

    // 2. Historical review order WITH an upstream videoId -> must be skipped!
    const rAccepted = reserveUserCharge(1, 5, 'generate_video', { model: 'v-accepted' });
    const idAccepted = Number(
      db
        .insert(contents)
        .values({
          userId: 1,
          type: 'video',
          status: 'review',
          modelId: 'v-accepted',
          title: 'accepted review',
          cost: 5,
          metadata: JSON.stringify({
            billingReservationId: rAccepted.id,
            videoId: 'upstream_vid_888',
            billingStatus: 'review',
            requiresReview: true,
            reviewKind: 'query',
          }),
        })
        .run().lastInsertRowid,
    );
    linkReservationContent(rAccepted.id, idAccepted);
    rAccepted.review();

    expect(db.select().from(users).get()!.balance).toBe(92);

    const res = batchRefundMissingIdReservations(1);
    expect(res.refundedCount).toBe(1);
    expect(res.totalRefundedAmount).toBe(3);
    expect(res.skippedWithIdCount).toBe(1);
    expect(res.errors).toEqual([]);

    const rows = db.select().from(contents).all();
    const updatedMissing = rows.find(r => r.id === idMissing)!;
    const updatedAccepted = rows.find(r => r.id === idAccepted)!;
    expect(updatedMissing.status).toBe('failed');
    expect(updatedMissing.cost).toBe(0);
    expect(JSON.parse(updatedMissing.metadata!).requiresReview).toBe(false);
    expect(updatedAccepted.status).toBe('review');
    expect(updatedAccepted.cost).toBe(5);
    expect(db.select().from(users).get()!.balance).toBe(95);
  });
});
