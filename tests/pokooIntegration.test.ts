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
  buildPokooImagePayload,
  buildPokooVideoPayload,
  generatePokooImage,
  pokooBase,
  PokooError,
  pollPokooVideo,
  submitPokooVideo,
} from '../server/services/pokooAdapter.js';
import { syncPokooModels } from '../server/services/pokooCatalogService.js';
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

const sampleChannel = {
  type: 'pokoo',
  baseUrl: 'https://pokoo.wiki/v1',
  apiKey: 'sk-pokoo-test-key',
  timeout: 30_000,
};

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Pokoo channel integration', () => {
  beforeEach(() => {
    setupTables();
    vi.restoreAllMocks();
  });

  it('normalizes Pokoo base URLs cleanly', () => {
    expect(pokooBase('https://pokoo.wiki')).toBe('https://pokoo.wiki/v1');
    expect(pokooBase('https://pokoo.wiki/api-docs')).toBe('https://pokoo.wiki/v1');
    expect(pokooBase('https://pokoo.wiki/v1/')).toBe('https://pokoo.wiki/v1');
    expect(pokooBase('https://pokoo.wiki/openapi/v1')).toBe('https://pokoo.wiki/openapi/v1');
  });

  it('submits async video with uppercase resolution, polls status, and distinguishes explicit rejections vs uncertain 5xx', async () => {
    const payload = buildPokooVideoPayload({
      model: 'koko-sd25-pro',
      prompt: '海面日出',
      seconds: 10,
      resolution: '720p',
      ratio: '16:9',
      images: ['https://cdn.example/ref.png'],
    });
    expect(payload).toMatchObject({
      model: 'koko-sd25-pro',
      duration: 10,
      resolution: '720P',
      ratio: '16:9',
      images: ['https://cdn.example/ref.png'],
    });

    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      expect(init?.headers?.Authorization).toBe('Bearer sk-pokoo-test-key');
      if (String(url).endsWith('/v1/videos') && init?.method === 'POST') {
        return jsonRes({ id: 'tsk_abc123', status: 'submitting' });
      }
      if (String(url).endsWith('/v1/videos/tsk_abc123')) {
        return jsonRes({ id: 'tsk_abc123', status: 'completed', video_url: 'https://pokoo.wiki/api/media/tsk_abc123?download=1' });
      }
      throw new Error('Unexpected URL ' + url);
    }));

    const submitted = await submitPokooVideo(sampleChannel, payload);
    expect(submitted.id).toBe('tsk_abc123');
    const polled = await pollPokooVideo(sampleChannel, 'tsk_abc123');
    expect(polled).toMatchObject({
      status: 'completed',
      progress: 100,
      resultUrl: 'https://pokoo.wiki/api/media/tsk_abc123?download=1',
    });

    // Explicit 402 rejection -> rejected = true, uncertain = false
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { message: '积分不足' } }, 402)));
    await expect(submitPokooVideo(sampleChannel, payload)).rejects.toMatchObject({
      status: 402,
      rejected: true,
      uncertain: false,
    });

    // 503 structured error without task ID -> rejected = true, uncertain = false (auto-refund)
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: { message: '上游算力临时繁忙' } }, 503)));
    await expect(submitPokooVideo(sampleChannel, payload)).rejects.toMatchObject({
      status: 503,
      rejected: true,
      uncertain: false,
    });
  });

  it('generates synchronous images via POST /v1/images/generations', async () => {
    const payload = buildPokooImagePayload({
      model: 'koko-banana-pro',
      prompt: '赛博朋克霓虹街道',
      ratio: '16:9',
      resolution: '2K',
    });
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({
      created: 1763800000,
      id: 'tsk_img01',
      status: 'completed',
      data: [{ url: 'https://pokoo.wiki/api/media/tsk_img01?download=1' }],
    })));
    const result = await generatePokooImage(sampleChannel, payload);
    expect(result.imageUrl).toBe('https://pokoo.wiki/api/media/tsk_img01?download=1');
    expect(result.taskId).toBe('tsk_img01');
  });

  it('syncs Pokoo catalog, supports manual model configuration & preview, and preserves manual models on resync', async () => {
    const ch = testDrizzle.insert(channels).values({
      name: 'Pokoo 官方',
      type: 'pokoo',
      baseUrl: 'https://pokoo.wiki/v1',
      apiKey: 'sk-pokoo-test-key',
      status: 1,
    }).returning().get();

    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({
      object: 'list',
      data: [
        { id: 'koko-sd25-pro', name: 'MMseedance2.5', category: 'video' },
        { id: 'koko-banana-pro', name: 'Nano Banana Pro', category: 'image' },
      ],
    })));

    const synced1 = await syncPokooModels(ch);
    expect(synced1.added).toBe(2);
    expect(synced1.models).toEqual(['koko-sd25-pro', 'koko-banana-pro']);
    expect(testDrizzle.select().from(models).where(eq(models.modelId, 'koko-sd25-pro')).get()?.isActive).toBe(0);

    const cfg = listChannelModelConfigurations(ch.id);
    expect(cfg.canAdd).toBe(true);
    expect(cfg.pokoo).toBe(true);
    expect(cfg.models.find(m => m.modelId === 'koko-sd25-pro')?.editable).toBe(true);

    const catalog = await listAuthorizedChannelModels(ch.id);
    const videoEntry = catalog.find(e => e.id === 'koko-sd25-pro')!;
    expect(videoEntry.kind).toBe('video');

    const customDraft = {
      modelId: 'pokoo-custom-video',
      displayName: 'Pokoo 自定义视频',
      upstreamModel: 'koko-sd25-pro',
      kind: 'video' as const,
      limits: videoEntry.limits!,
    };
    const preview = await previewAuthorizedChannelModelRequest(ch.id, customDraft);
    expect(preview).toMatchObject({
      method: 'POST',
      path: '/v1/videos',
      body: { model: 'koko-sd25-pro', resolution: '720P' },
    });

    const saved = await saveChannelModelConfiguration(ch.id, customDraft, cfg.version);
    expect(saved.models.some(m => m.modelId === 'pokoo-custom-video' && m.upstreamModel === 'koko-sd25-pro')).toBe(true);

    // Resync preserves manually added model
    const refreshedCh = testDrizzle.select().from(channels).where(eq(channels.id, ch.id)).get()!;
    const synced2 = await syncPokooModels(refreshedCh);
    expect(synced2.models).toContain('koko-sd25-pro');
    expect(synced2.models).toContain('pokoo-custom-video');
  });
});
