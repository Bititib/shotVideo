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

import { channels, modelPricing, models } from '../server/db/schema.js';
import {
  getPriceMonitorOverview,
  parseNewApiPricingPayload,
  parseYinhePricesPayload,
  rollbackPriceAdjustment,
  runUpstreamPriceScan,
  savePriceMonitorConfig,
} from '../server/services/priceMonitorService.js';

function setupTables() {
  testDb.exec(`
    DROP TABLE IF EXISTS upstream_price_logs;
    DROP TABLE IF EXISTS upstream_price_snapshots;
    DROP TABLE IF EXISTS model_pricing;
    DROP TABLE IF EXISTS models;
    DROP TABLE IF EXISTS channels;
    DROP TABLE IF EXISTS settings;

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
      max_retries INTEGER NOT NULL DEFAULT 3,
      timeout INTEGER NOT NULL DEFAULT 120000,
      face_split_enabled INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1,
      last_test_at TEXT,
      last_test_result TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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

    CREATE TABLE settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

describe('priceMonitorService', () => {
  beforeEach(() => {
    setupTables();
    vi.restoreAllMocks();
  });

  it('parses NewAPI /api/pricing per-call and per-token models accurately', () => {
    const quotes = parseNewApiPricingPayload(
      {
        data: [
          { model_name: 'sora-2', quota_type: 1, model_price: 0.2 },
          { model_name: 'gpt-4o', quota_type: 0, model_ratio: 1.25, completion_ratio: 4 },
        ],
        group_ratio: { default: 1 },
      },
      7.2,
    );

    expect(quotes.get('sora-2')).toMatchObject({
      billingType: 'per_call',
      cost: 1.44, // 0.2 * 7.2
    });
    expect(quotes.get('gpt-4o')).toMatchObject({
      billingType: 'per_token',
      cost: 18, // 1.25 * 2 * 7.2
      outputCost: 72, // 18 * 4
    });
  });

  it('auto-raises selling price (cost + fixed markup) on upstream hike, keeps price on drop (只涨不跌), and supports rollback', async () => {
    testDrizzle.insert(models).values([
      { modelId: 'sora-2', displayName: 'Sora 2' },
      { modelId: 'veo-3', displayName: 'Veo 3' },
    ]).run();

    testDrizzle.insert(channels).values({
      name: 'NewAPI 主渠道',
      type: 'newapi',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      supportedModels: JSON.stringify(['sora-2', 'veo-3']),
      modelMapping: JSON.stringify({}),
      status: 1,
    }).run();

    testDrizzle.insert(modelPricing).values([
      { modelPattern: 'sora-2', billingType: 'per_call', inputPrice: 2.0, outputPrice: 0 },
      { modelPattern: 'veo-3', billingType: 'per_call', inputPrice: 5.0, outputPrice: 0 },
    ]).run();

    savePriceMonitorConfig({
      enabled: true,
      usdToCnyRate: 1, // 1:1 for simple math
      defaultMarkupAmount: 0.5,
      maxJumpPercent: 200,
      modelMarkups: { 'veo-3': { markupAmount: 1.2 } },
    });

    // Scan 1: baseline cost -> sora-2 = 1.5 (+0.5 = 2.0 unchanged), veo-3 = 3.8 (+1.2 = 5.0 unchanged)
    let mockPayload = {
      data: [
        { model_name: 'sora-2', quota_type: 1, model_price: 1.5 },
        { model_name: 'veo-3', quota_type: 1, model_price: 3.8 },
      ],
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(mockPayload),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const scan1 = await runUpstreamPriceScan();
    expect(scan1.monitoredCount).toBe(2);
    expect(scan1.raisedCount).toBe(0);

    // Scan 2: sora-2 hikes to 2.2 (target 2.2 + 0.5 = 2.7), veo-3 drops to 2.0 (must stay 5.0!)
    mockPayload = {
      data: [
        { model_name: 'sora-2', quota_type: 1, model_price: 2.2 },
        { model_name: 'veo-3', quota_type: 1, model_price: 2.0 },
      ],
    };
    const scan2 = await runUpstreamPriceScan();
    expect(scan2.raisedCount).toBe(1);
    expect(scan2.blockedCount).toBe(0);

    const soraPricing = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'sora-2')).get()!;
    const veoPricing = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'veo-3')).get()!;
    expect(soraPricing.inputPrice).toBe(2.7);
    expect(veoPricing.inputPrice).toBe(5.0);

    const overview = getPriceMonitorOverview();
    const raiseLog = overview.logs.find(l => l.model_id === 'sora-2' && l.action === 'auto_raised');
    const dropLog = overview.logs.find(l => l.model_id === 'veo-3' && l.action === 'price_dropped_kept');
    expect(raiseLog).toBeTruthy();
    expect(raiseLog.old_sell_price).toBe(2.0);
    expect(raiseLog.new_sell_price).toBe(2.7);
    expect(dropLog).toBeTruthy();

    // Rollback sora-2 back to 2.0
    const rb = rollbackPriceAdjustment(raiseLog.id);
    expect(rb.rolledBack).toBe(true);
    expect(rb.restoredPrice).toBe(2.0);

    const restored = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'sora-2')).get()!;
    expect(restored.inputPrice).toBe(2.0);
  });

  it('blocks abnormal single-jump spikes exceeding maxJumpPercent without modifying selling price', async () => {
    testDrizzle.insert(models).values({ modelId: 'sora-2', displayName: 'Sora 2' }).run();

    testDrizzle.insert(channels).values({
      name: 'NewAPI 渠道',
      type: 'newapi',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      supportedModels: JSON.stringify(['sora-2']),
      modelMapping: JSON.stringify({}),
      status: 1,
    }).run();

    testDrizzle.insert(modelPricing).values({
      modelPattern: 'sora-2',
      billingType: 'per_call',
      inputPrice: 2.0,
      outputPrice: 0,
    }).run();

    savePriceMonitorConfig({
      enabled: true,
      usdToCnyRate: 1,
      defaultMarkupAmount: 0.5,
      maxJumpPercent: 100, // max +100% (so > 4.0 is blocked)
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: [{ model_name: 'sora-2', quota_type: 1, model_price: 10.0 }],
      }),
    })));

    const scan = await runUpstreamPriceScan();
    expect(scan.raisedCount).toBe(0);
    expect(scan.blockedCount).toBe(1);

    const pr = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'sora-2')).get()!;
    expect(pr.inputPrice).toBe(2.0);

    const overview = getPriceMonitorOverview();
    expect(overview.logs.some(l => l.action === 'blocked_jump' && l.model_id === 'sora-2')).toBe(true);
  });

  it('explicitly lists unmonitorable channels and 404 /api/pricing channels with clear reasons', async () => {
    testDrizzle.insert(models).values([
      { modelId: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { modelId: 'huss-video', displayName: 'Huss Video' },
      { modelId: 'gpt-4o-mini', displayName: 'GPT-4o Mini' },
    ]).run();

    testDrizzle.insert(channels).values([
      {
        name: 'Gemini 官方池',
        type: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiKey: 'AIza-test',
        supportedModels: JSON.stringify(['gemini-2.5-flash']),
        status: 1,
      },
      {
        name: 'Huss 渠道',
        type: 'huss',
        baseUrl: 'https://huss.example.com',
        apiKey: 'key-huss',
        supportedModels: JSON.stringify(['huss-video']),
        status: 1,
      },
      {
        name: '无报价接口的中转站',
        type: 'openai',
        baseUrl: 'https://no-pricing.example.com/v1',
        apiKey: 'sk-test',
        supportedModels: JSON.stringify(['gpt-4o-mini']),
        status: 1,
      },
    ]).run();

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => 'Not Found',
    })));

    const result = await runUpstreamPriceScan();
    expect(result.monitoredCount).toBe(0);
    expect(result.unmonitoredCount).toBe(3);

    const geminiSummary = result.channels.find(c => c.channelType === 'gemini')!;
    const hussSummary = result.channels.find(c => c.channelType === 'huss')!;
    const openaiSummary = result.channels.find(c => c.channelType === 'openai')!;

    expect(geminiSummary.monitorable).toBe(false);
    expect(geminiSummary.reason).toContain('Gemini');
    expect(hussSummary.monitorable).toBe(false);
    expect(hussSummary.reason).toContain('HUSS');
    expect(openaiSummary.monitorable).toBe(false);
    expect(openaiSummary.reason).toContain('404');
  });

  it('monitors Yinhe /v1/prices via query api_key, converts credits to CNY, and auto-raises selling price', async () => {
    const parsed = parseYinhePricesPayload(
      {
        prices: {
          'sd2.5-g': 55,
          'sd2.5-cc': { '480p': 35, '720p': 50, '1080p': 80 },
        },
      },
      0.02,
    );
    expect(parsed.get('sd2.5-g')?.cost).toBe(1.1);
    expect(parsed.get('sd2.5-cc')?.cost).toBe(1.0); // prefers 720p (50 * 0.02)

    testDrizzle.insert(models).values({ modelId: 'sd2.5-g', displayName: 'SD2.5-G' }).run();
    testDrizzle.insert(channels).values({
      name: '银河视频',
      type: 'yinhe',
      baseUrl: 'https://yinhe.example.com/docs/?sharecode=FQJTRUC7HM',
      apiKey: 'sk_live_yinhe_test',
      supportedModels: JSON.stringify(['sd2.5-g']),
      modelMapping: JSON.stringify({ 'sd2.5-g': 'sd2.5-g' }),
      status: 1,
    }).run();
    testDrizzle.insert(modelPricing).values({
      modelPattern: 'sd2.5-g',
      billingType: 'per_call',
      inputPrice: 1.5,
      outputPrice: 0,
    }).run();

    savePriceMonitorConfig({
      enabled: true,
      yinheCreditToCnyRate: 0.02,
      defaultMarkupAmount: 0.5,
      maxJumpPercent: 200,
    });

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      requestedUrls.push(String(url));
      expect(init?.headers).toBeUndefined();
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ prices: { 'sd2.5-g': 70 } }), // 70 * 0.02 = 1.4 -> +0.5 = 1.9
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const scan = await runUpstreamPriceScan();
    expect(scan.monitoredCount).toBe(1);
    expect(scan.raisedCount).toBe(1);
    expect(requestedUrls[0]).toContain('/v1/prices');
    expect(requestedUrls[0]).toContain('sharecode=FQJTRUC7HM');
    expect(requestedUrls[0]).toContain('api_key=sk_live_yinhe_test');

    const pr = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'sd2.5-g')).get()!;
    expect(pr.inputPrice).toBe(1.9);
    const overview = getPriceMonitorOverview();
    expect(overview.channels.find(c => c.channelType === 'yinhe')?.monitorable).toBe(true);
  });

  it('applies independent per-channel multipliers for different upstreams', async () => {
    testDrizzle.insert(models).values([
      { modelId: 'relay-model', displayName: 'Relay Model' },
      { modelId: 'yinhe-model', displayName: 'Yinhe Model' },
    ]).run();

    const ch1 = testDrizzle.insert(channels).values({
      name: '美元倍率中转站',
      type: 'newapi',
      baseUrl: 'https://usd-relay.example.com/v1',
      apiKey: 'sk-usd',
      supportedModels: JSON.stringify(['relay-model']),
      modelMapping: JSON.stringify({ 'relay-model': 'relay-model' }),
      status: 1,
    }).returning().get();

    const ch2 = testDrizzle.insert(channels).values({
      name: '银河积分渠道',
      type: 'yinhe',
      baseUrl: 'https://yinhe.example.com/docs/?sharecode=ABC',
      apiKey: 'sk-yinhe',
      supportedModels: JSON.stringify(['yinhe-model']),
      modelMapping: JSON.stringify({ 'yinhe-model': 'yinhe-model' }),
      status: 1,
    }).returning().get();

    testDrizzle.insert(modelPricing).values([
      { modelPattern: 'relay-model', billingType: 'per_call', inputPrice: 1.0, outputPrice: 0 },
      { modelPattern: 'yinhe-model', billingType: 'per_call', inputPrice: 1.0, outputPrice: 0 },
    ]).run();

    savePriceMonitorConfig({
      enabled: true,
      defaultMarkupAmount: 0.5,
      maxJumpPercent: 500,
      channelMultipliers: {
        [String(ch1.id)]: 7.3,
        [String(ch2.id)]: 0.02,
      },
    });

    vi.stubGlobal('fetch', vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('usd-relay')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ model_name: 'relay-model', quota_type: 1, model_price: 0.2 }] }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ prices: { 'yinhe-model': 60 } }) };
    }));

    const scan = await runUpstreamPriceScan();
    expect(scan.monitoredCount).toBe(2);
    expect(scan.raisedCount).toBe(2);

    const p1 = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'relay-model')).get()!;
    const p2 = testDrizzle.select().from(modelPricing).where(eq(modelPricing.modelPattern, 'yinhe-model')).get()!;
    expect(p1.inputPrice).toBe(1.96); // 0.2 * 7.3 + 0.5
    expect(p2.inputPrice).toBe(1.7);  // 60 * 0.02 + 0.5
  });
});
