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
  buildXdealImagePayload,
  buildXdealVideoPayload,
  generateXdealImage,
  pollXdealTask,
  submitXdealTask,
  xdealBase,
} from '../server/services/xdealAdapter.js';
import { syncXdealModels } from '../server/services/xdealCatalogService.js';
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

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const sampleChannel = {
  type: 'xdeal',
  baseUrl: 'https://api.xdeal.dev',
  apiKey: 'Bearer xd-test-key',
  timeout: 30_000,
};

describe('Xdeal channel integration', () => {
  beforeEach(() => {
    setupTables();
    vi.restoreAllMocks();
  });

  it('normalizes console and domain URLs to https://api.xdeal.dev', () => {
    expect(xdealBase('https://xdeal.dev/console/docs')).toBe('https://api.xdeal.dev');
    expect(xdealBase('https://api.xdeal.dev/v1/')).toBe('https://api.xdeal.dev');
    expect(xdealBase('https://api.xdeal.dev')).toBe('https://api.xdeal.dev');
  });

  it('builds exact payloads across all 5 Xdeal model families', () => {
    // 1. Seedance / HappyWan
    expect(buildXdealVideoPayload({
      model: 'seedance2.5',
      prompt: '海面日出',
      seconds: 10,
      resolution: '720p',
      ratio: '16:9',
      images: ['https://cdn.example/a.png'],
      videos: ['https://cdn.example/v.mp4'],
    })).toMatchObject({
      model: 'seedance2.5',
      duration: 10,
      resolution: '720p',
      ratio: '16:9',
      referenceImages: ['https://cdn.example/a.png'],
      referenceVideos: ['https://cdn.example/v.mp4'],
    });

    // 2. Doubao official passthrough (strict content[] + uppercase 4K)
    expect(buildXdealVideoPayload({
      model: 'doubao-seedance-2-0',
      prompt: '城市夜景',
      seconds: 8,
      resolution: '4k',
      ratio: 'adaptive',
      firstFrame: 'https://cdn.example/first.png',
      lastFrame: 'https://cdn.example/last.png',
    })).toMatchObject({
      model: 'doubao-seedance-2-0',
      resolution: '4K',
      ratio: 'adaptive',
      content: [
        { type: 'text', text: '城市夜景' },
        { type: 'image_url', image_url: { url: 'https://cdn.example/first.png' }, role: 'first_frame' },
        { type: 'image_url', image_url: { url: 'https://cdn.example/last.png' }, role: 'last_frame' },
      ],
    });

    // 3. Google Veo / Omni-Flash
    expect(buildXdealVideoPayload({
      model: 'omni-flash',
      prompt: '奔跑的狐狸',
      seconds: 10,
      resolution: '1080p',
      ratio: '16:9',
      images: ['https://cdn.example/ref1.png'],
    })).toMatchObject({
      model: 'omni-flash',
      mode: 'components',
      aspect_ratio: '16:9',
      images_url: ['https://cdn.example/ref1.png'],
    });

    // 4. Nano Banana Image
    expect(buildXdealImagePayload({
      model: 'nano-banana2',
      prompt: '赛博朋克猫',
      resolution: '2K',
      ratio: '16:9',
      images: ['https://cdn.example/ref.png'],
    })).toEqual({
      model: 'nano-banana2',
      prompt: '赛博朋克猫',
      resolution: '2k',
      aspect_ratio: '16:9',
      images_url: ['https://cdn.example/ref.png'],
    });

    // 5. GPT Image 2 Official
    expect(buildXdealImagePayload({
      model: 'gpt-image-2-official',
      prompt: '水墨山水',
      ratio: '16:9',
      images: ['https://cdn.example/ref.png'],
    })).toEqual({
      model: 'gpt-image-2-official',
      prompt: '水墨山水',
      quality: 'auto',
      size: '1536x864',
      n: 1,
      urls: ['https://cdn.example/ref.png'],
    });
  });

  it('strips accidental Bearer prefix, polls async video & image tasks, and classifies rejections vs uncertain 5xx', async () => {
    let pollCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      // Must NOT send "Bearer Bearer ..."
      expect(init?.headers?.Authorization).toBe('Bearer xd-test-key');
      if (String(url).endsWith('/v1/videos') && init?.method === 'POST') {
        return jsonRes({ id: 'task_xd_01', status: 'queued' }, 202);
      }
      if (String(url).endsWith('/v1/videos/task_xd_01')) {
        pollCalls++;
        if (pollCalls === 1) return jsonRes({ id: 'task_xd_01', status: 'in_progress', progress: 50 });
        return jsonRes({ id: 'task_xd_01', status: 'completed', progress: 100, video_url: 'https://cdn.xdeal.dev/video-delivery/task_xd_01' });
      }
      throw new Error('Unexpected URL ' + url);
    }));

    const imgRes = await generateXdealImage(
      sampleChannel,
      buildXdealImagePayload({ model: 'nano-banana2', prompt: 'test', ratio: '1:1', resolution: '2k' }),
      undefined,
      1,
    );
    expect(imgRes.imageUrl).toBe('https://cdn.xdeal.dev/video-delivery/task_xd_01');
    expect(imgRes.taskId).toBe('task_xd_01');

    // Explicit 422 gateway rejection -> rejected = true, uncertain = false
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { code: 'invalid_param', message: '未知字段' } }, 422)));
    await expect(submitXdealTask(sampleChannel, { model: 'doubao-seedance-2-0' })).rejects.toMatchObject({
      status: 422,
      rejected: true,
      uncertain: false,
    });

    // Structured 502 error without task ID -> rejected = true, uncertain = false (auto-refund)
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { message: '上游繁忙' } }, 502)));
    await expect(submitXdealTask(sampleChannel, { model: 'seedance2.5' })).rejects.toMatchObject({
      status: 502,
      rejected: true,
      uncertain: false,
    });
  });

  it('syncs catalog, supports manual model config & preview, and preserves manual models on resync', async () => {
    const ch = testDrizzle.insert(channels).values({
      name: 'Xdeal 官方',
      type: 'xdeal',
      baseUrl: 'https://api.xdeal.dev',
      apiKey: 'xd-test-key',
      status: 1,
    }).returning().get();

    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({
      object: 'list',
      data: [
        { id: 'seedance2.5', object: 'model' },
        { id: 'doubao-seedance-2-5', object: 'model' },
        { id: 'nano-banana2', object: 'model' },
      ],
    })));

    const synced1 = await syncXdealModels(ch);
    expect(synced1.added).toBe(3);
    expect(testDrizzle.select().from(models).where(eq(models.modelId, 'seedance2.5')).get()?.isActive).toBe(0);

    const cfg = listChannelModelConfigurations(ch.id);
    expect(cfg.canAdd).toBe(true);
    expect(cfg.xdeal).toBe(true);

    const catalog = await listAuthorizedChannelModels(ch.id);
    const doubaoEntry = catalog.find(e => e.id === 'doubao-seedance-2-5')!;
    const customDraft = {
      modelId: 'xd-doubao-25-custom',
      displayName: 'Xdeal 豆包 2.5 自定义',
      upstreamModel: 'doubao-seedance-2-5',
      kind: 'video' as const,
      limits: doubaoEntry.limits!,
    };
    const preview = await previewAuthorizedChannelModelRequest(ch.id, customDraft);
    expect(preview).toMatchObject({
      method: 'POST',
      path: '/v1/videos',
      body: { model: 'doubao-seedance-2-5', content: [{ type: 'text', text: '请求体预览示例' }] },
    });

    const saved = await saveChannelModelConfiguration(ch.id, customDraft, cfg.version);
    expect(saved.models.some(m => m.modelId === 'xd-doubao-25-custom' && m.upstreamModel === 'doubao-seedance-2-5')).toBe(true);

    const refreshedCh = testDrizzle.select().from(channels).where(eq(channels.id, ch.id)).get()!;
    const synced2 = await syncXdealModels(refreshedCh);
    expect(synced2.models).toContain('seedance2.5');
    expect(synced2.models).toContain('xd-doubao-25-custom');
  });
});
