import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const { testDb, testDrizzle } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const { drizzle } = require('drizzle-orm/better-sqlite3');
  const db = new Database(':memory:');
  return { testDb: db, testDrizzle: drizzle(db) };
});

vi.mock('../server/db/index.js', () => ({
  sqlite: testDb,
  db: testDrizzle,
}));

import { channels, models } from '../server/db/schema.js';
import {
  buildMaxforaiImagePayload,
  buildMaxforaiVideoPayload,
  generateMaxforaiImage,
  maxforaiBase,
  pollMaxforaiVideo,
  submitMaxforaiVideo,
} from '../server/services/maxforaiAdapter.js';
import { syncMaxforaiModels } from '../server/services/maxforaiCatalogService.js';
import {
  listAuthorizedChannelModels,
  listChannelModelConfigurations,
  previewAuthorizedChannelModelRequest,
  saveChannelModelConfiguration,
} from '../server/services/channelModelConfigurationService.js';

function setupTables() {
  testDb.exec(`
    DROP TABLE IF EXISTS model_pricing;
    DROP TABLE IF EXISTS models;
    DROP TABLE IF EXISTS channels;
    DROP TABLE IF EXISTS settings;

    CREATE TABLE model_pricing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_pattern TEXT NOT NULL,
      billing_type TEXT NOT NULL DEFAULT 'per_call',
      input_price REAL NOT NULL DEFAULT 0,
      output_price REAL NOT NULL DEFAULT 0,
      extra_params TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL DEFAULT 'openai',
      model_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      description TEXT,
      api_key TEXT,
      capabilities TEXT NOT NULL DEFAULT '["video"]',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'openai',
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL DEFAULT '',
      model_mapping TEXT NOT NULL DEFAULT '{}',
      supported_models TEXT NOT NULL DEFAULT '[]',
      priority INTEGER NOT NULL DEFAULT 0,
      weight INTEGER NOT NULL DEFAULT 1,
      concurrency_limit INTEGER NOT NULL DEFAULT 10,
      max_retries INTEGER NOT NULL DEFAULT 0,
      timeout INTEGER NOT NULL DEFAULT 120000,
      face_split_enabled INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1,
      last_test_at TEXT,
      last_test_result TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function jsonRes(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  });
}

const sampleChannel = {
  type: 'maxforai',
  baseUrl: 'https://maxforai.top',
  apiKey: 'sk-maxforai-test',
  timeout: 30_000,
};

describe('MaxForAI channel integration', () => {
  beforeEach(() => {
    setupTables();
    vi.restoreAllMocks();
  });

  it('normalizes MaxForAI base URLs without duplicating /v1', () => {
    expect(maxforaiBase('https://maxforai.top')).toBe('https://maxforai.top');
    expect(maxforaiBase('https://maxforai.top/v1')).toBe('https://maxforai.top');
    expect(maxforaiBase('https://maxforai.top/developer?section=docs')).toBe('https://maxforai.top');
  });

  it('submits video with Idempotency-Key, waits for delivery_status ready, and classifies rejections vs uncertain 5xx', async () => {
    const payload = buildMaxforaiVideoPayload({
      model: 'MF-官转SD2.5',
      prompt: '海岸航拍',
      seconds: 10,
      resolution: '720p',
      ratio: '16:9',
      images: ['https://cdn.example/a.png'],
    });
    expect(payload).toMatchObject({
      model: 'MF-官转SD2.5',
      duration: 10,
      resolution: '720p',
      aspect_ratio: '16:9',
      images: ['https://cdn.example/a.png'],
    });

    let pollCount = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      expect(init?.headers?.Authorization).toBe('Bearer sk-maxforai-test');
      if (String(url).endsWith('/v1/videos') && init?.method === 'POST') {
        expect(init?.headers?.['Idempotency-Key']).toBe('mf-order-001');
        return jsonRes({ id: 'vid_mf_001', status: 'queued' });
      }
      if (String(url).endsWith('/v1/videos/vid_mf_001')) {
        pollCount++;
        if (pollCount === 1) {
          return jsonRes({ id: 'vid_mf_001', status: 'completed', delivery_status: 'preparing' });
        }
        return jsonRes({ id: 'vid_mf_001', status: 'completed', delivery_status: 'ready', r2_url: 'https://r2.maxforai.top/vid_mf_001.mp4' });
      }
      throw new Error('Unexpected URL ' + url);
    }));

    const submitted = await submitMaxforaiVideo(sampleChannel, payload, 'mf-order-001');
    expect(submitted.id).toBe('vid_mf_001');
    expect(await pollMaxforaiVideo(sampleChannel, 'vid_mf_001')).toMatchObject({ status: 'processing', progress: 99 });
    expect(await pollMaxforaiVideo(sampleChannel, 'vid_mf_001')).toMatchObject({
      status: 'completed',
      progress: 100,
      resultUrl: 'https://r2.maxforai.top/vid_mf_001.mp4',
    });

    // Explicit 403 insufficient balance -> rejected = true, uncertain = false
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { code: 'insufficient_balance', message: '余额不足' } }, 403)));
    await expect(submitMaxforaiVideo(sampleChannel, payload, 'mf-order-002')).rejects.toMatchObject({
      status: 403,
      rejected: true,
      uncertain: false,
    });

    // Explicit 503 reference_check_unavailable pre-check -> rejected = true
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { code: 'reference_check_unavailable', message: '参考图预检不可用' } }, 503)));
    await expect(submitMaxforaiVideo(sampleChannel, payload, 'mf-order-003')).rejects.toMatchObject({
      status: 503,
      rejected: true,
      uncertain: false,
    });

    // Structured 503 error without ID -> rejected = true, uncertain = false (auto-refund)
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { message: '服务暂不可用' } }, 503)));
    await expect(submitMaxforaiVideo(sampleChannel, payload, 'mf-order-004')).rejects.toMatchObject({
      status: 503,
      rejected: true,
      uncertain: false,
    });
  });

  it('handles both 200 sync and 202 idempotent poll for image generation', async () => {
    const payload = buildMaxforaiImagePayload({
      model: 'gpt-image-2.6-pro',
      prompt: '科幻城市',
      ratio: '16:9',
      resolution: '2K',
    });

    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      calls++;
      if (calls === 1) {
        expect(init?.headers?.['Idempotency-Key']).toBe('mf-img-key-1');
        return jsonRes({ status: 'processing' }, 202, { 'Retry-After': '0' });
      }
      expect(String(url)).toContain('/v1/images/generations/mf-img-key-1');
      return jsonRes({ id: 'img_001', data: [{ url: 'https://r2.maxforai.top/img_001.png' }] });
    }));

    const result = await generateMaxforaiImage(sampleChannel, payload, 'mf-img-key-1');
    expect(result.imageUrl).toBe('https://r2.maxforai.top/img_001.png');
    expect(calls).toBe(2);
  });

  it('syncs video/image/text models, supports manual config + preview, and preserves manual models on resync', async () => {
    const ch = testDrizzle.insert(channels).values({
      name: 'MaxForAI 官方',
      type: 'maxforai',
      baseUrl: 'https://maxforai.top',
      apiKey: 'sk-maxforai-test',
      status: 1,
    }).returning().get();

    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({
      object: 'list',
      data: [
        { id: 'MF-官转SD2.5', object: 'model', owned_by: 'maxforai' },
        { id: 'gpt-image-2.6-pro', object: 'model', owned_by: 'maxforai' },
        { id: 'claude-sonnet-4-5', object: 'model', owned_by: 'maxforai' },
      ],
    })));

    const synced1 = await syncMaxforaiModels(ch);
    expect(synced1.added).toBe(3);
    expect(synced1.models).toEqual(['MF-官转SD2.5', 'gpt-image-2.6-pro', 'claude-sonnet-4-5']);
    expect(testDrizzle.select().from(models).where(eq(models.modelId, 'MF-官转SD2.5')).get()?.isActive).toBe(0);

    const cfg = listChannelModelConfigurations(ch.id);
    expect(cfg.canAdd).toBe(true);
    expect(cfg.maxforai).toBe(true);

    const catalog = await listAuthorizedChannelModels(ch.id);
    const videoEntry = catalog.find(e => e.id === 'MF-官转SD2.5')!;
    expect(videoEntry.kind).toBe('video');

    const customDraft = {
      modelId: 'mf-custom-sd25',
      displayName: '迈柯斯 SD2.5 自定义',
      upstreamModel: 'MF-官转SD2.5',
      kind: 'video' as const,
      limits: videoEntry.limits!,
    };
    const preview = await previewAuthorizedChannelModelRequest(ch.id, customDraft);
    expect(preview).toMatchObject({
      method: 'POST',
      path: '/v1/videos',
      headers: { 'Idempotency-Key': 'preview-only' },
      body: { model: 'MF-官转SD2.5' },
    });

    const saved = await saveChannelModelConfiguration(ch.id, customDraft, cfg.version);
    expect(saved.models.some(m => m.modelId === 'mf-custom-sd25' && m.upstreamModel === 'MF-官转SD2.5')).toBe(true);

    const refreshedCh = testDrizzle.select().from(channels).where(eq(channels.id, ch.id)).get()!;
    const synced2 = await syncMaxforaiModels(refreshedCh);
    expect(synced2.models).toContain('MF-官转SD2.5');
    expect(synced2.models).toContain('mf-custom-sd25');
  });
});
