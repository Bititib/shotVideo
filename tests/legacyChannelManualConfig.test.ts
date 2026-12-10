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

import { channels } from '../server/db/schema.js';
import {
  listChannelModelConfigurations,
  previewAuthorizedChannelModelRequest,
  saveChannelModelConfiguration,
} from '../server/services/channelModelConfigurationService.js';
import { channelCatalogBindings, pruneChannelCatalogBindings } from '../server/services/channelCatalogBindings.js';
import { WX_HAIDIYUE_MODEL_ROUTE_PREFIX, LONGXIA_MODEL_ROUTE_PREFIX } from '../shared/channelModelConfiguration.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { getModelSpecification } from '../server/services/modelRoutingService.js';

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

    INSERT INTO settings (key, value, label) VALUES ('model_specification_routes_v1', '[]', '模型规格路由');
  `);
}

describe('Legacy dedicated video channels manual model configuration & hardcoded removal', () => {
  beforeEach(() => {
    setupTables();
  });

  const legacyCases = [
    { name: 'wx-海底月测试', type: 'wx-haidiyue', baseUrl: 'https://haidiyue.example.invalid', protocol: 'wxhaidiyue' },
    { name: 'LongXia 测试', type: 'longxia', baseUrl: 'https://api8.longxiaai.store', protocol: 'longxia' },
    { name: '喵呜测试', type: 'miaowu', baseUrl: 'https://miaowu.example.invalid', protocol: 'miaowu' },
    { name: '苏打水测试', type: 'sudashui', baseUrl: 'https://sudashuiapi.com', protocol: 'sudashui' },
    { name: 'Haya 测试', type: 'haya', baseUrl: 'https://haya.example.invalid', protocol: 'haya' },
    { name: '巨轮测试', type: 'julun', baseUrl: 'https://julun.example.invalid', protocol: 'julun' },
  ] as const;

  it('enables manual backend entry and removes hardcoded model bindings for all 6 legacy video channels', () => {
    for (const item of legacyCases) {
      const channelId = Number(testDrizzle.insert(channels).values({
        name: item.name,
        type: item.type,
        baseUrl: item.baseUrl,
        apiKey: 'sk-test-legacy',
        status: 1,
        supportedModels: '[]',
        modelMapping: '{}',
      }).run().lastInsertRowid);

      const channel = testDrizzle.select().from(channels).where(eq(channels.id, channelId)).get()!;
      const bindings = channelCatalogBindings(testDb, channel);
      expect(bindings?.size ?? 0).toBe(0);

      const config = listChannelModelConfigurations(channelId);
      expect(config.canAdd).toBe(true);
      expect(config.protocol).toBe(item.protocol);
      expect(config.addUnavailableReason).toBeUndefined();
    }
  });

  it('allows manually adding, previewing, and preserving custom models on wx-海底月 and LongXia without remote catalog', async () => {
    const wxChannelId = Number(testDrizzle.insert(channels).values({
      name: 'wx-海底月手动接入',
      type: 'wx-haidiyue',
      baseUrl: 'https://haidiyue.example.invalid',
      apiKey: 'sk-test-wx',
      status: 1,
      supportedModels: '[]',
      modelMapping: '{}',
    }).run().lastInsertRowid);

    const initial = listChannelModelConfigurations(wxChannelId);
    const draft = {
      modelId: 'wx-manual-v3',
      displayName: '海底月自定义测试模型',
      upstreamModel: 'custom-wx-v3',
      kind: 'video' as const,
      limits: {
        ...defaultRoutingLimits(),
        ratios: ['16:9', '9:16'],
        resolutions: ['720p'],
        duration: { mode: 'options' as const, min: 5, max: 10, step: 5, values: [5, 10] },
        minImages: 0,
        maxImages: 4,
        maxVideos: 1,
        maxAudios: 1,
        maxOutputs: 1,
        firstFrame: false,
        lastFrame: false,
      },
    };

    const preview = await previewAuthorizedChannelModelRequest(wxChannelId, draft, { ratio: '9:16', resolution: '720p', seconds: 5, images: 1 });
    expect(preview.path).toBe('/v1/videos');
    expect(preview.body.model).toBe('custom-wx-v3');
    expect(preview.body.aspect_ratio).toBe('9:16');

    const saved = await saveChannelModelConfiguration(wxChannelId, draft, initial.version);
    const savedRow = saved.models.find(row => row.modelId === 'wx-manual-v3');
    expect(savedRow?.upstreamModel).toBe('custom-wx-v3');
    expect(savedRow?.editable).toBe(true);

    const spec = getModelSpecification('wx-manual-v3');
    expect(spec?.routes[0]?.id.startsWith(WX_HAIDIYUE_MODEL_ROUTE_PREFIX)).toBe(true);

    const freshChannel = testDrizzle.select().from(channels).where(eq(channels.id, wxChannelId)).get()!;
    const pruned = pruneChannelCatalogBindings(testDb, freshChannel);
    expect(pruned).toEqual([]);

    const lxChannelId = Number(testDrizzle.insert(channels).values({
      name: 'LongXia 手动接入',
      type: 'longxia',
      baseUrl: 'https://api8.longxiaai.store',
      apiKey: 'sk-test-lx',
      status: 1,
      supportedModels: '[]',
      modelMapping: '{}',
    }).run().lastInsertRowid);

    const lxInit = listChannelModelConfigurations(lxChannelId);
    const lxDraft = {
      ...draft,
      modelId: 'lx-manual-v9',
      displayName: '龙虾自定义测试模型',
      upstreamModel: 'custom-longxia-v9',
    };
    const lxPreview = await previewAuthorizedChannelModelRequest(lxChannelId, lxDraft, { ratio: '16:9', resolution: '720p', seconds: 5, images: 1 });
    expect(lxPreview.path).toBe('/v1/videos');
    expect(lxPreview.body.model).toBe('custom-longxia-v9');

    await saveChannelModelConfiguration(lxChannelId, lxDraft, lxInit.version);
    const lxSpec = getModelSpecification('lx-manual-v9');
    expect(lxSpec?.routes[0]?.id.startsWith(LONGXIA_MODEL_ROUTE_PREFIX)).toBe(true);
  });
});
