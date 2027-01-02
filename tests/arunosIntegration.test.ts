import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  ARUNOS_BASE_URL,
  ARUNOS_CHANNEL_TYPE,
  ARUNOS_GPT63_ASTRA_DISPLAY_NAME,
  ARUNOS_GPT63_ASTRA_MODEL_ID,
} from '../shared/arunos.js';
import {
  arunosApiKey,
  arunosBalance,
  arunosBase,
  arunosCatalog,
  arunosChatParameterError,
  arunosChatUrl,
  arunosResponsesParameterError,
  arunosResponsesUrl,
  classifyArunosChatError,
  extractArunosResponsesUsage,
} from '../server/services/arunosAdapter.js';
import { getArunosModelConfig, saveArunosModelConfig } from '../server/services/arunosModelConfigService.js';
import { modelExample } from '../client/src/utils/apiModelExamples.js';
import { priceSummary, scalePricing } from '../client/src/utils/adminPricing.js';
import { pricingResolutionFields } from '../client/src/utils/pricingResolution.js';
import { syncArunosModels } from '../server/services/arunosCatalogService.js';
import { ChannelService } from '../server/services/channelService.js';
import {
  listAuthorizedChannelModels,
  listChannelModelConfigurations,
  previewAuthorizedChannelModelRequest,
  saveChannelModelConfiguration,
} from '../server/services/channelModelConfigurationService.js';
import { PricingService } from '../server/services/pricingService.js';
import { getEnabledPublicModels } from '../server/services/modelCatalogService.js';
import { getPublicDeveloperModels } from '../server/services/developerModelService.js';
import { channelSupportsChatImages } from '../server/services/websiteChatAttachments.js';
import { buildOpenAiChatUrl, callOpenAiCompatibleAnalysis } from '../server/services/reconstructionTextAnalysisService.js';
import { textSubmissionError } from '../server/services/reconstructionTextResponse.js';
import { runTextCompletion } from '../server/services/studioSkillService.js';
import { AIService } from '../server/services/aiService.js';
import { UNMONITORABLE_CHANNEL_REASONS } from '../server/services/priceMonitorService.js';

function setupTables() {
  testDb.exec(`
    DROP TABLE IF EXISTS contents;
    DROP TABLE IF EXISTS user_model_pricing;
    DROP TABLE IF EXISTS user_model_access;
    DROP TABLE IF EXISTS model_pricing;
    DROP TABLE IF EXISTS models;
    DROP TABLE IF EXISTS apipath_channel_keys;
    DROP TABLE IF EXISTS channel_api_keys;
    DROP TABLE IF EXISTS channels;
    DROP TABLE IF EXISTS settings;

    CREATE TABLE contents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      type TEXT NOT NULL DEFAULT 'video',
      status TEXT NOT NULL DEFAULT 'completed',
      model_id TEXT,
      result_url TEXT,
      cost REAL NOT NULL DEFAULT 0,
      metadata TEXT NOT NULL DEFAULT '{}',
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

    CREATE TABLE models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL DEFAULT 'openai',
      model_id TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      description TEXT,
      api_key TEXT,
      capabilities TEXT NOT NULL DEFAULT '["text"]',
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

    CREATE TABLE channel_api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL,
      api_key TEXT NOT NULL,
      concurrency_limit INTEGER NOT NULL DEFAULT 10,
      status INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE apipath_channel_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      api_key TEXT NOT NULL,
      supported_models TEXT NOT NULL DEFAULT '[]',
      status INTEGER NOT NULL DEFAULT 1,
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

describe('Arunos gpt-6.3-astra channel integration', () => {
  beforeEach(() => {
    setupTables();
    vi.restoreAllMocks();
  });

  it('normalizes Arunos URLs and API keys without duplicating /v1 or allowing credentials in URL', () => {
    expect(arunosBase()).toBe(ARUNOS_BASE_URL);
    expect(arunosBase('https://a.arunos.com/v1')).toBe('https://a.arunos.com');
    expect(arunosBase('https://a.arunos.com/#/docs')).toBe('https://a.arunos.com');
    expect(arunosBase('https://a.arunos.com/docs/astra')).toBe('https://a.arunos.com');
    expect(arunosBase('https://a.arunos.com/v1/chat/completions')).toBe('https://a.arunos.com');
    expect(arunosChatUrl('https://a.arunos.com/v1')).toBe('https://a.arunos.com/v1/chat/completions');
    expect(arunosResponsesUrl('https://a.arunos.com/v1')).toBe('https://a.arunos.com/v1/responses');
    expect(buildOpenAiChatUrl('https://a.arunos.com/v1', 'arunos')).toBe('https://a.arunos.com/v1/chat/completions');
    expect(arunosApiKey('  Bearer sk-cb-secret123  ')).toBe('sk-cb-secret123');
    expect(() => arunosBase('https://user:pass@a.arunos.com')).toThrow('账号密码');
    expect(() => arunosBase('ftp://a.arunos.com')).toThrow('HTTP/HTTPS');
  });

  it('validates gpt-6.3-astra parameters locally according to documented limits and reasoning_effort rules', () => {
    const base = { messages: [{ role: 'user', content: '你好' }] };
    expect(arunosChatParameterError({ ...base, reasoning_effort: 'low', max_completion_tokens: 128000 }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toBeUndefined();
    expect(arunosChatParameterError({ ...base, reasoning_effort: 'xhigh' }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toBeUndefined();
    expect(arunosChatParameterError({ ...base, reasoning_effort: 'max' }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toBeUndefined();
    expect(arunosChatParameterError({ ...base, reasoning_effort: 'none' }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('不支持 none');
    expect(arunosChatParameterError({ ...base, max_tokens: 128001 }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('128000');
    expect(arunosChatParameterError({ ...base, max_tokens: 100, max_completion_tokens: 100 }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('不能同时传入');
    expect(arunosChatParameterError({ ...base, stream: 'true' }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('布尔值');
    expect(arunosChatParameterError({ messages: [] }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('非空消息数组');

    // Responses API local validation & usage extraction
    expect(arunosResponsesParameterError({ input: '你好', reasoning: { effort: 'xhigh' }, max_output_tokens: 128000, store: false }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toBeUndefined();
    expect(arunosResponsesParameterError({ input: [{ role: 'user', content: 'hi' }] }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toBeUndefined();
    expect(arunosResponsesParameterError({ input: '' }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('input');
    expect(arunosResponsesParameterError({ input: 'hi', reasoning: { effort: 'none' } }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('不支持 none');
    expect(arunosResponsesParameterError({ input: 'hi', max_output_tokens: 128001 }, ARUNOS_GPT63_ASTRA_MODEL_ID)).toContain('128000');
    expect(extractArunosResponsesUsage({ usage: { input_tokens: 120, output_tokens: 80, total_tokens: 200 } })).toEqual({
      promptTokens: 120, completionTokens: 80, totalTokens: 200,
    });
    expect(extractArunosResponsesUsage({ response: { usage: { input_tokens: 10, output_tokens: 5 } } })).toEqual({
      promptTokens: 10, completionTokens: 5, totalTokens: 15,
    });
    expect(extractArunosResponsesUsage({ usage: { input_tokens: -1, output_tokens: 5 } })).toBeNull();
  });

  it('creates/tests/syncs Arunos channel, imports gpt-6.3-astra disabled by default, protects naming conflicts, and preserves manual models', async () => {
    const channelId = ChannelService.createChannel({
      name: 'Arunos 主力',
      type: ARUNOS_CHANNEL_TYPE,
      baseUrl: 'https://a.arunos.com/#/docs',
      apiKey: 'Bearer sk-cb-arunos-secret',
      maxRetries: 3,
    });
    const savedChannel = ChannelService.getChannelRaw(channelId)!;
    expect(savedChannel.baseUrl).toBe('https://a.arunos.com');
    expect(savedChannel.apiKey).toBe('sk-cb-arunos-secret');
    expect(savedChannel.maxRetries).toBe(0);

    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      expect(init?.headers?.Authorization).toBe('Bearer sk-cb-arunos-secret');
      expect(init?.redirect).toBe('error');
      if (String(url) === 'https://a.arunos.com/v1/models') {
        return jsonRes({
          object: 'list',
          data: [
            { id: 'gpt-6.3-astra', object: 'model', owned_by: 'openai', context_window: 1050000, max_output_tokens: 128000 },
            { id: 'deepseek-v4.1-flash', object: 'model', owned_by: 'deepseek' },
          ],
        });
      }
      if (String(url) === 'https://a.arunos.com/v1/balance') {
        return jsonRes({
          success: true,
          currency: 'CNY',
          balance: 100.0,
          available: 99.5,
          used: 20.5,
          unlimited: false,
        });
      }
      throw new Error('Unexpected URL ' + url);
    }));

    const testResult = await ChannelService.testChannel(channelId);
    expect(testResult.success).toBe(true);
    expect(testResult.message).toContain('gpt-6.3-astra');
    expect(testResult.message).toContain('余额 ¥100.00（可用 ¥99.50）');
    expect(testResult.message).not.toContain('sk-cb-arunos-secret');

    const synced = await ChannelService.syncModels(channelId);
    expect(synced.added).toBe(1);
    expect(synced.models).toEqual([ARUNOS_GPT63_ASTRA_MODEL_ID]);
    expect(synced.warnings?.some(w => w.includes('忽略上游目录其余 1 个型号'))).toBe(true);

    const modelRow = testDrizzle.select().from(models).where(eq(models.modelId, ARUNOS_GPT63_ASTRA_MODEL_ID)).get()!;
    expect(modelRow.provider).toBe(ARUNOS_CHANNEL_TYPE);
    expect(modelRow.displayName).toBe(ARUNOS_GPT63_ASTRA_DISPLAY_NAME);
    expect(modelRow.isActive).toBe(0);
    expect(JSON.parse(modelRow.capabilities)).toEqual(['text']);

    // Manual model config & preview on Arunos channel
    const cfg = listChannelModelConfigurations(channelId);
    expect(cfg.canAdd).toBe(true);
    expect(cfg.arunos).toBe(true);
    expect(cfg.models[0]).toMatchObject({
      modelId: ARUNOS_GPT63_ASTRA_MODEL_ID,
      displayName: ARUNOS_GPT63_ASTRA_DISPLAY_NAME,
      upstreamModel: ARUNOS_GPT63_ASTRA_MODEL_ID,
      editable: true,
    });

    const catalog = await listAuthorizedChannelModels(channelId);
    const astraEntry = catalog.find(entry => entry.id === ARUNOS_GPT63_ASTRA_MODEL_ID)!;
    expect(astraEntry.kind).toBe('text');
    expect(astraEntry.upstreamPricing?.note).toContain('1.20');
    expect(astraEntry.upstreamPricing?.note).toContain('6.00');

    const preview = await previewAuthorizedChannelModelRequest(channelId, {
      modelId: ARUNOS_GPT63_ASTRA_MODEL_ID,
      displayName: ARUNOS_GPT63_ASTRA_DISPLAY_NAME,
      upstreamModel: ARUNOS_GPT63_ASTRA_MODEL_ID,
      kind: 'text',
      limits: { resolutions: [], ratios: [], qualities: [], duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] }, minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0, firstFrame: false, lastFrame: false, maxOutputs: 1 },
    });
    expect(preview).toEqual({
      method: 'POST',
      path: '/v1/chat/completions',
      body: {
        model: 'gpt-6.3-astra',
        messages: [{ role: 'user', content: '请求体预览示例' }],
        reasoning_effort: 'low',
        max_completion_tokens: 128,
      },
    });

    // Rejects image/video drafts on Arunos
    await expect(saveChannelModelConfiguration(channelId, {
      modelId: 'bad-video',
      displayName: 'Bad',
      upstreamModel: 'gpt-6.3-astra',
      kind: 'video',
      limits: { resolutions: ['720p'], ratios: ['16:9'], qualities: [], duration: { mode: 'fixed', min: 5, max: 5, step: 1, values: [] }, minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0, firstFrame: false, lastFrame: false, maxOutputs: 1 },
    }, cfg.version)).rejects.toThrow('文本/视觉对话模型');

    // Adds another authorized text model manually and verifies resync preserves it & admin pricing/active state
    const afterManual = await saveChannelModelConfiguration(channelId, {
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      upstreamModel: 'deepseek-v4.1-flash',
      kind: 'text',
      limits: { resolutions: [], ratios: [], qualities: [], duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] }, minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0, firstFrame: false, lastFrame: false, maxOutputs: 1 },
    }, cfg.version);
    expect(afterManual.models.map(m => m.modelId)).toContain('deepseek-v4.1-flash');

    testDrizzle.update(models).set({ isActive: 1 }).where(eq(models.modelId, ARUNOS_GPT63_ASTRA_MODEL_ID)).run();
    testDrizzle.insert(modelPricing).values({
      modelPattern: ARUNOS_GPT63_ASTRA_MODEL_ID,
      billingType: 'per_token',
      inputPrice: 2.5,
      outputPrice: 10.0,
      extraParams: JSON.stringify({ category: 'text' }),
    }).run();

    const resynced = await ChannelService.syncModels(channelId);
    expect(resynced.models).toEqual(['gpt-6.3-astra', 'deepseek-v4.1-flash']);
    expect(testDrizzle.select().from(models).where(eq(models.modelId, ARUNOS_GPT63_ASTRA_MODEL_ID)).get()?.isActive).toBe(1);
    expect(PricingService.getPublicPricingForModels([ARUNOS_GPT63_ASTRA_MODEL_ID])[0]).toMatchObject({
      model: 'gpt-6.3-astra',
      billing_type: 'per_token',
      unit: 'million_tokens',
      unit_price: 2.5,
      output_unit_price: 10.0,
    });

    // Does NOT leak into image generation list, only exposes /v1/chat/completions in developer catalog, supports chat images
    expect(getEnabledPublicModels('image').map(m => m.modelId)).not.toContain(ARUNOS_GPT63_ASTRA_MODEL_ID);
    expect(getEnabledPublicModels('text').map(m => m.modelId)).toContain(ARUNOS_GPT63_ASTRA_MODEL_ID);
    expect(channelSupportsChatImages(savedChannel)).toBe(true);
    const devItem = getPublicDeveloperModels().items.find(item => item.id === ARUNOS_GPT63_ASTRA_MODEL_ID)!;
    expect(devItem.kinds).toEqual(['text']);
    expect(devItem.endpoints).toEqual(['/v1/chat/completions', '/v1/responses']);
    expect(modelExample(devItem, '/v1/responses', 'https://site.test', 'curl')).toContain('https://site.test/v1/responses');
    expect(modelExample(devItem, '/v1/responses', 'https://site.test', 'python')).toContain('"reasoning"');
    expect(UNMONITORABLE_CHANNEL_REASONS.arunos).toContain('gpt-6.3-astra');

    // Persists custom per-model Arunos config (maxOutputTokens, imageInput, reasoningEfforts, defaultReasoningEffort)
    const latestCfg = listChannelModelConfigurations(channelId);
    const updatedDeepseek = await saveChannelModelConfiguration(channelId, {
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      upstreamModel: 'deepseek-v4.1-flash',
      kind: 'text',
      arunos: {
        maxOutputTokens: 200000,
        imageInput: true,
        reasoningEfforts: ['low', 'medium'],
        defaultReasoningEffort: 'low',
      },
      limits: { resolutions: [], ratios: [], qualities: [], duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] }, minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0, firstFrame: false, lastFrame: false, maxOutputs: 1 },
    }, latestCfg.version);
    expect(updatedDeepseek.models.find(m => m.modelId === 'deepseek-v4.1-flash')?.arunos).toEqual({
      maxOutputTokens: 200000,
      imageInput: true,
      reasoningEfforts: ['low', 'medium'],
      defaultReasoningEffort: 'low',
    });
    expect(getArunosModelConfig(channelId, 'deepseek-v4.1-flash')?.maxOutputTokens).toBe(200000);

    // Per-reasoning-effort pricing validation, public pricing exposure, admin helpers, and quoting
    const astraRule = PricingService.getPricingRules({ modelId: ARUNOS_GPT63_ASTRA_MODEL_ID })[0];
    expect(astraRule.reasoningOptions).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(() => PricingService.updatePricingRule(astraRule.id!, {
      extraParams: { category: 'text', reasoningPrices: { invalid_level: { inputPrice: 2, outputPrice: 10 } } },
    })).toThrow();
    PricingService.updatePricingRule(astraRule.id!, {
      inputPrice: 2.4,
      outputPrice: 12.0,
      extraParams: {
        category: 'text',
        reasoningPrices: {
          low: { inputPrice: 1.8, outputPrice: 9.0 },
          max: { inputPrice: 3.6, outputPrice: 18.0 },
        },
      },
    });
    expect(PricingService.quote(ARUNOS_GPT63_ASTRA_MODEL_ID, { promptTokens: 1_000_000, completionTokens: 1_000_000 }).cost).toBe(14.4);
    expect(PricingService.quote(ARUNOS_GPT63_ASTRA_MODEL_ID, { promptTokens: 1_000_000, completionTokens: 1_000_000, reasoningEffort: 'low' }).cost).toBe(10.8);
    expect(PricingService.quote(ARUNOS_GPT63_ASTRA_MODEL_ID, { promptTokens: 1_000_000, completionTokens: 1_000_000, reasoningEffort: 'max' }).cost).toBe(21.6);
    expect(PricingService.quote(ARUNOS_GPT63_ASTRA_MODEL_ID, { promptTokens: 1_000_000, completionTokens: 1_000_000, reasoningEffort: 'high' }).cost).toBe(14.4);

    const publicAstraPrice = PricingService.getPublicPricingForModels([ARUNOS_GPT63_ASTRA_MODEL_ID])[0];
    expect(publicAstraPrice.reasoning_prices).toEqual({
      low: { unit_price: 1.8, output_unit_price: 9.0 },
      max: { unit_price: 3.6, output_unit_price: 18.0 },
    });
    expect(pricingResolutionFields(ARUNOS_GPT63_ASTRA_MODEL_ID, {
      category: 'text',
      reasoningPrices: { low: { inputPrice: 1.8, outputPrice: 9.0 } },
    }).otherText).toBe('');
    const updatedRule = PricingService.getPricingRules({ modelId: ARUNOS_GPT63_ASTRA_MODEL_ID })[0];
    expect(priceSummary(updatedRule)).toContain('含推理分档价');
    expect(scalePricing(updatedRule, 50).extraParams.reasoningPrices.low).toEqual({ inputPrice: 2.7, outputPrice: 13.5 });

    // Rejects invalid defaultReasoningEffort not in reasoningEfforts
    await expect(saveChannelModelConfiguration(channelId, {
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      upstreamModel: 'deepseek-v4.1-flash',
      kind: 'text',
      arunos: {
        maxOutputTokens: 65536,
        imageInput: false,
        reasoningEfforts: ['low'],
        defaultReasoningEffort: 'high',
      },
      limits: { resolutions: [], ratios: [], qualities: [], duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] }, minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0, firstFrame: false, lastFrame: false, maxOutputs: 1 },
    }, updatedDeepseek.version)).rejects.toThrow('允许推理强度');

    // Internal studio skill applies configured defaultReasoningEffort
    saveArunosModelConfig(channelId, ARUNOS_GPT63_ASTRA_MODEL_ID, {
      maxOutputTokens: 128000,
      imageInput: true,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'medium',
    });
    const skillFetch = vi.fn(async (_url: any, init?: any) => {
      expect(JSON.parse(String(init?.body)).reasoning_effort).toBe('medium');
      return jsonRes({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
    });
    await runTextCompletion({
      modelId: ARUNOS_GPT63_ASTRA_MODEL_ID,
      systemPrompt: 'sys',
      userPrompt: 'hi',
      fetchFn: skillFetch as unknown as typeof fetch,
    });
    expect(skillFetch).toHaveBeenCalledOnce();
  });

  it('does not overwrite an existing product owned by another provider during Arunos sync', async () => {
    testDrizzle.insert(models).values({
      provider: 'openai',
      modelId: ARUNOS_GPT63_ASTRA_MODEL_ID,
      displayName: 'Existing Astra',
      capabilities: JSON.stringify(['text']),
      isActive: 1,
    }).run();
    const channelId = ChannelService.createChannel({
      name: 'Arunos 冲突测试',
      type: ARUNOS_CHANNEL_TYPE,
      baseUrl: 'https://a.arunos.com',
      apiKey: 'sk-cb-conflict',
    });
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ data: [{ id: ARUNOS_GPT63_ASTRA_MODEL_ID }] })));

    const synced = await syncArunosModels(ChannelService.getChannelRaw(channelId)!);
    expect(synced.added).toBe(0);
    expect(synced.models).toEqual([]);
    expect(synced.warnings.some(w => w.includes('重名'))).toBe(true);
    const kept = testDrizzle.select().from(models).where(eq(models.modelId, ARUNOS_GPT63_ASTRA_MODEL_ID)).get()!;
    expect(kept.provider).toBe('openai');
    expect(kept.displayName).toBe('Existing Astra');
  });

  it('isolates Arunos error classification from generic OpenAI-compatible channels and routes skills & image analysis cleanly', async () => {
    const channelId = ChannelService.createChannel({
      name: 'Arunos 路由验证',
      type: ARUNOS_CHANNEL_TYPE,
      baseUrl: 'https://a.arunos.com/v1',
      apiKey: 'sk-cb-route-secret',
      supportedModels: [ARUNOS_GPT63_ASTRA_MODEL_ID],
      modelMapping: { [ARUNOS_GPT63_ASTRA_MODEL_ID]: ARUNOS_GPT63_ASTRA_MODEL_ID },
    });
    expect(channelId).toBeGreaterThan(0);

    // Arunos explicit 402 & structured 502 are confirmed rejections (not billed per docs)
    const arunos402 = await textSubmissionError(
      jsonRes({ error: { message: '余额不足 sk-cb-route-secret', type: 'insufficient_balance', code: null } }, 402),
      'Arunos',
      'sk-cb-route-secret',
    );
    expect(arunos402.confirmedRejection).toBe(true);
    expect(arunos402.taskStatus).toBe('failed');
    expect(arunos402.message).not.toContain('sk-cb-route-secret');

    const arunosStructured502 = await textSubmissionError(
      jsonRes({ error: { message: '上游连接中断', type: 'upstream_error', code: null } }, 502),
      'Arunos',
      'sk-cb-route-secret',
    );
    expect(arunosStructured502.confirmedRejection).toBe(true);
    expect(arunosStructured502.taskStatus).toBe('failed');

    // Non-JSON HTML 502 or unlisted 500 remain uncertain (needs_review)
    const html502 = classifyArunosChatError(502, '<html><body>502 Bad Gateway</body></html>', undefined, 'sk-cb-route-secret');
    expect(html502.rejected).toBe(false);
    const unlisted500 = classifyArunosChatError(500, JSON.stringify({ error: { message: 'internal', type: 'server_error' } }), undefined, 'sk-cb-route-secret');
    expect(unlisted500.rejected).toBe(false);

    // Generic OpenAI-compatible 402 & 502 rules remain completely unaffected
    const generic502 = await textSubmissionError(
      jsonRes({ error: { message: '上游连接中断', type: 'upstream_error' } }, 502),
      'OpenAI-compatible',
      'sk-generic',
    );
    expect(generic502.confirmedRejection).toBe(false);
    expect(generic502.taskStatus).toBe('needs_review');

    // Studio skill text completion hits normalized Arunos URL with clean Bearer token
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      expect(url).toBe('https://a.arunos.com/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(init?.headers?.Authorization).toBe('Bearer sk-cb-route-secret');
      return jsonRes({
        choices: [{ message: { content: '优化后的结果' } }],
        usage: { prompt_tokens: 15, completion_tokens: 25 },
      });
    });
    const skillResult = await runTextCompletion({
      modelId: ARUNOS_GPT63_ASTRA_MODEL_ID,
      systemPrompt: 'sys',
      userPrompt: 'hello',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(skillResult).toEqual({ text: '优化后的结果', usage: { promptTokens: 15, completionTokens: 25 } });

    // Reconstruction OpenAI-compatible analysis helper honors Arunos protocol
    await expect(callOpenAiCompatibleAnalysis({
      url: 'https://a.arunos.com/v1/chat/completions',
      apiKey: 'Bearer sk-cb-route-secret',
      upstreamModel: ARUNOS_GPT63_ASTRA_MODEL_ID,
      protocol: 'Arunos',
      contentParts: [{ type: 'text', text: 'analyze' }],
      fetchFn: vi.fn(async () => jsonRes({ error: { message: '模型未启用', type: 'not_found_error', code: null } }, 404)) as unknown as typeof fetch,
    })).rejects.toMatchObject({ httpStatus: 404, confirmedRejection: true, taskStatus: 'failed' });

    // AIService.analyzeImage routes Arunos image analysis via /v1/chat/completions and rejects raw video analysis cleanly
    const tmpImg = path.join(os.tmpdir(), `arunos-test-${Date.now()}.png`);
    fs.writeFileSync(tmpImg, Buffer.from('89504e470d0a1a0a', 'hex'));
    vi.stubGlobal('fetch', vi.fn(async (url: any, init?: any) => {
      expect(url).toBe('https://a.arunos.com/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(ARUNOS_GPT63_ASTRA_MODEL_ID);
      expect(body.messages[0].content[1].type).toBe('image_url');
      return jsonRes({ choices: [{ message: { content: JSON.stringify({ prompt: 'clean studio shot' }) } }] });
    }));
    const analyzed = await AIService.analyzeImage(
      { path: tmpImg, mimetype: 'image/png', originalname: 'test.png' } as Express.Multer.File,
      false,
      { id: 1, modelId: ARUNOS_GPT63_ASTRA_MODEL_ID, apiKey: null },
    );
    expect(analyzed).toEqual({ prompt: 'clean studio shot' });

    const tmpVid = path.join(os.tmpdir(), `arunos-test-${Date.now()}.mp4`);
    fs.writeFileSync(tmpVid, Buffer.from('00000018', 'hex'));
    try {
      await expect(AIService.analyzeGeneral(
        { path: tmpVid, mimetype: 'video/mp4', originalname: 'test.mp4' } as Express.Multer.File,
        'demo',
        { id: 1, modelId: ARUNOS_GPT63_ASTRA_MODEL_ID, apiKey: null },
      )).rejects.toThrow('整段视频直传');
    } finally {
      try { fs.unlinkSync(tmpVid); } catch {}
    }
  });

  it('gracefully handles balance errors and catalog format errors without crashing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('service unavailable', { status: 503 })));
    expect(await arunosBalance({ type: 'arunos', baseUrl: 'https://a.arunos.com', apiKey: 'sk-cb-1' })).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ ok: true })));
    await expect(arunosCatalog({ type: 'arunos', baseUrl: 'https://a.arunos.com', apiKey: 'sk-cb-1' })).rejects.toThrow('模型目录格式无效');
  });
});
