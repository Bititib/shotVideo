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

import { models, modelPricing } from '../server/db/schema.js';
import { AdminService } from '../server/services/adminService.js';
import {
  getModelSpecification,
  saveModelSpecification,
} from '../server/services/modelRoutingService.js';
import { defaultRoutingLimits } from '../shared/modelRouting.js';

function setupTables() {
  testDb.exec(`
    CREATE TABLE IF NOT EXISTS contents (id INTEGER PRIMARY KEY, model_id TEXT, status TEXT, metadata TEXT);
    DROP TABLE IF EXISTS tier_model_access;
    DROP TABLE IF EXISTS model_pricing;
    DROP TABLE IF EXISTS models;
    DROP TABLE IF EXISTS settings;
    DROP TABLE IF EXISTS channels;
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
    CREATE TABLE model_pricing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_pattern TEXT NOT NULL,
      billing_type TEXT NOT NULL DEFAULT 'per_call',
      input_price REAL NOT NULL DEFAULT 0,
      output_price REAL NOT NULL DEFAULT 0,
      extra_params TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE tier_model_access (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tier_id INTEGER NOT NULL,
      model_id INTEGER NOT NULL
    );
    CREATE TABLE settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'openai',
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      model_mapping TEXT NOT NULL DEFAULT '{}',
      supported_models TEXT NOT NULL DEFAULT '[]',
      priority INTEGER NOT NULL DEFAULT 0,
      weight INTEGER NOT NULL DEFAULT 1,
      concurrency_limit INTEGER NOT NULL DEFAULT 5,
      max_retries INTEGER NOT NULL DEFAULT 3,
      timeout INTEGER NOT NULL DEFAULT 120000,
      face_split_enabled INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1,
      last_test_at TEXT,
      last_test_result TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

describe('AdminService.deleteModel', () => {
  beforeEach(() => setupTables());

  it('deletes an unused model together with its own unified specification and pricing', () => {
    const modelId = 'unused-synced-video';
    const inserted = testDrizzle.insert(models).values({
      provider: 'openai',
      modelId,
      displayName: 'Unused Synced Video Model',
      capabilities: '["video"]',
      isActive: 0,
    }).run();
    const numericId = Number(inserted.lastInsertRowid);

    testDrizzle.insert(modelPricing).values({
      modelPattern: modelId,
      billingType: 'per_call',
      inputPrice: 2,
      outputPrice: 0,
    }).run();

    saveModelSpecification({
      modelId,
      kind: 'video',
      enabled: false,
      aliases: [],
      limits: { ...defaultRoutingLimits(), resolutions: ['720p'] },
      routes: [],
    });

    expect(getModelSpecification(modelId)).toBeTruthy();

    AdminService.deleteModel(numericId);

    expect(testDrizzle.select().from(models).where(eq(models.id, numericId)).get()).toBeUndefined();
    expect(testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, modelId)).get()).toBeUndefined();
    expect(getModelSpecification(modelId)).toBeUndefined();
  });

  it('still blocks deletion when another enabled specification actively references this model', () => {
    const targetId = 'dep-target-video';
    const ownerId = 'dep-owner-video';

    const targetRow = testDrizzle.insert(models).values({
      provider: 'openai',
      modelId: targetId,
      displayName: 'Target Model',
      capabilities: '["video"]',
      isActive: 0,
    }).run();
    testDrizzle.insert(models).values({
      provider: 'openai',
      modelId: ownerId,
      displayName: 'Owner Model',
      capabilities: '["video"]',
      isActive: 1,
    }).run();

    testDrizzle.insert(modelPricing).values({ modelPattern: targetId, billingType: 'per_call', inputPrice: 2, outputPrice: 0 }).run();
    testDrizzle.insert(modelPricing).values({ modelPattern: ownerId, billingType: 'per_call', inputPrice: 2, outputPrice: 0 }).run();

    saveModelSpecification({
      modelId: ownerId,
      kind: 'video',
      enabled: true,
      aliases: [targetId],
      limits: { ...defaultRoutingLimits(), resolutions: ['720p'] },
      routes: [],
    });

    expect(() => AdminService.deleteModel(Number(targetRow.lastInsertRowid))).toThrowError(
      expect.objectContaining({ status: 409 }),
    );
  });
});
