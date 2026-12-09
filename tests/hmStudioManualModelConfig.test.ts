import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

const { testDb, testDrizzle } = vi.hoisted(() => {
  const Database = require('better-sqlite3');
  const { drizzle } = require('drizzle-orm/better-sqlite3');
  const db = new Database(':memory:');
  return { testDb: db, testDrizzle: drizzle(db) };
});

import { vi } from 'vitest';
vi.mock('../server/db/index.js', () => ({
  sqlite: testDb,
  db: testDrizzle,
}));

import { channels, models } from '../server/db/schema.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { pruneChannelCatalogBindings } from '../server/services/channelCatalogBindings.js';
import {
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

describe('HM Studio manual channel model configuration', () => {
  beforeEach(() => {
    setupTables();
  });

  it('allows manually adding, previewing, editing, and preserving HM Studio video and image models across pruning', async () => {
    const ch = testDrizzle.insert(channels).values({
      name: 'HM Studio 渠道',
      type: 'hmstudio',
      baseUrl: 'https://hm.example.com',
      apiKey: '',
      status: 1,
    }).returning().get();

    const cfg1 = listChannelModelConfigurations(ch.id);
    expect(cfg1.canAdd).toBe(true);
    expect(cfg1.hmstudio).toBe(true);

    const videoDraft = {
      modelId: 'HM-NEW-VIDEO',
      displayName: 'HM 新视频模型',
      upstreamModel: 'HM-NEW-VIDEO',
      kind: 'video' as const,
      limits: {
        ...defaultRoutingLimits(),
        resolutions: ['720p', '1080p'],
        ratios: ['16:9', '9:16'],
        duration: { mode: 'range' as const, min: 4, max: 15, step: 1, values: [] },
        maxImages: 9,
        maxVideos: 3,
        maxAudios: 3,
        firstFrame: true,
        lastFrame: true,
        maxOutputs: 1,
      },
    };

    const preview = await previewAuthorizedChannelModelRequest(ch.id, videoDraft);
    expect(preview).toMatchObject({
      method: 'POST',
      path: '/v1/videos',
      body: { model: 'HM-NEW-VIDEO' },
    });

    const cfg2 = await saveChannelModelConfiguration(ch.id, videoDraft, cfg1.version);
    const savedVideo = cfg2.models.find(m => m.modelId === 'HM-NEW-VIDEO');
    expect(savedVideo).toMatchObject({
      modelId: 'HM-NEW-VIDEO',
      upstreamModel: 'HM-NEW-VIDEO',
      editable: true,
      enabled: false,
    });
    expect(testDrizzle.select().from(models).where(eq(models.modelId, 'HM-NEW-VIDEO')).get()?.isActive).toBe(0);

    // Startup catalog pruning must preserve the manually added HM Studio model even when modelId === upstreamModel
    const liveCh = testDrizzle.select().from(channels).where(eq(channels.id, ch.id)).get()!;
    const removed = pruneChannelCatalogBindings(testDb, liveCh);
    expect(removed).toEqual([]);
    expect(listChannelModelConfigurations(ch.id).models.some(m => m.modelId === 'HM-NEW-VIDEO')).toBe(true);
  });
});
