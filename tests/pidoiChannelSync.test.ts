import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { saveModelSpecification, getModelSpecification } from '../server/services/modelRoutingService.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../server/db/index.js';
import { initDatabase } from '../server/db/seed.js';
import { channels, models } from '../server/db/schema.js';
import { ChannelService } from '../server/services/channelService.js';

const createdChannelIds: number[] = [];
const createdModelIds: string[] = [];

beforeAll(async () => { await initDatabase(); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => {
  for (const id of createdChannelIds) db.delete(channels).where(eq(channels.id, id)).run();
  for (const modelId of createdModelIds) db.delete(models).where(eq(models.modelId, modelId)).run();
});

describe('Pidoi 图片渠道模型同步', () => {
  it('部署重启时自动恢复已被覆盖的线上渠道绑定', async () => {
    const seeded = db.select().from(channels).all().find(channel => channel.name === 'Pidoi 图片渠道')!;
    expect(seeded).toBeTruthy();
    db.update(channels).set({
      supportedModels: JSON.stringify(['omni-flash-720p', 'sora-v3-933-pro']),
      modelMapping: JSON.stringify({ 'omni-flash-720p': 'omni-flash-720p' }),
    }).where(eq(channels.id, seeded.id)).run();

    await initDatabase();

    const repaired = db.select().from(channels).where(eq(channels.id, seeded.id)).get()!;
    expect(JSON.parse(repaired.supportedModels)).toEqual(['gpt-image-2']);
  });

  it('恢复被通用目录覆盖的 gpt-image-2，且不请求上游视频列表', async () => {
    const id = ChannelService.createChannel({
      name: `Pidoi 图片渠道-恢复测试-${Date.now()}`,
      type: 'openai',
      baseUrl: 'https://pidoi.com',
      apiKey: 'test-only-key',
      supportedModels: ['omni-flash-720p', 'sora-v3-933-pro'],
      modelMapping: { 'omni-flash-720p': 'omni-flash-720p' },
    });
    createdChannelIds.push(id);
    const upstream = vi.spyOn(globalThis, 'fetch');

    await expect(ChannelService.syncModels(id)).resolves.toMatchObject({
      count: 1,
      added: 0,
      models: ['gpt-image-2'],
      warnings: [expect.stringContaining('已保留 gpt-image-2')],
    });

    const saved = db.select().from(channels).where(eq(channels.id, id)).get()!;
    expect(JSON.parse(saved.supportedModels)).toEqual(['gpt-image-2']);
    expect(JSON.parse(saved.modelMapping)).toEqual({ 'gpt-image-2': 'gpt-image-2' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each(['{broken', 'null', '{"protected":4}'])('视频映射损坏时重启保留原配置且拒绝同步 %s', async corrupt => {
    const id = ChannelService.createChannel({
      name: 'Pidoi 视频映射校验-' + corrupt, type: 'openai', baseUrl: 'https://pidoi.com',
      apiKey: 'test-only-key', supportedModels: ['protected'],
    });
    createdChannelIds.push(id);
    db.update(channels).set({ modelMapping: corrupt }).where(eq(channels.id, id)).run();
    const saved = () => db.select().from(channels).where(eq(channels.id, id)).get();
    const original = { supportedModels: '["protected"]', modelMapping: corrupt };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ id: 'protected', type: 'video' }] }));

    await initDatabase();
    expect(saved()).toMatchObject(original);
    await expect(ChannelService.syncModels(id)).rejects.toThrow(corrupt === '{broken' ? SyntaxError : '渠道模型关联格式无效');
    expect(saved()).toMatchObject(original);
    expect(db.select().from(models).where(eq(models.modelId, 'protected')).get()).toBeUndefined();
  });

  it('同域名的 Pidoi 视频渠道只同步明确配置的型号', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const modelId = `pidoi-video-${suffix}`;
    const id = ChannelService.createChannel({
      name: `Pidoi Sora V3 Pro 渠道-${suffix}`,
      type: 'openai',
      baseUrl: 'https://pidoi.com',
      apiKey: 'test-only-key',
      supportedModels: [modelId, 'catalog-only', 'unverified'],
      modelMapping: { [modelId]: 'authorized-video', unverified: 'unverified' },
    });
    createdChannelIds.push(id);
    createdModelIds.push(modelId);
    const limits = defaultRoutingLimits();
    db.insert(models).values({ modelId, displayName: modelId, provider: 'openai', capabilities: '["video"]', isActive: 0 }).run();
    saveModelSpecification({ modelId, enabled: false, kind: 'video', limits, aliases: [], routes: [{
      id: 'saved-video-' + id, channelId: id, executionModel: modelId, upstreamModel: 'authorized-video',
      limits, enabled: true, cost: null, costUnit: 'unknown', resolutionCosts: {}, priority: 0,
    }] });
    // Reconstruct only the missing registry row. The domain also advertises unrelated models.
    db.delete(models).where(eq(models.modelId, modelId)).run();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data:
      ['authorized-video', 'catalog-only', 'unverified'].map(id => ({id, type:'video'})) }));

    await expect(ChannelService.syncModels(id)).resolves.toMatchObject({ count: 1, added: 1, models: [modelId] });
    const saved = db.select().from(channels).where(eq(channels.id, id)).get()!;
    expect(JSON.parse(saved.supportedModels)).toEqual([modelId]);
    expect(JSON.parse(saved.modelMapping)).toEqual({[modelId]: 'authorized-video'});
    expect(db.select().from(models).where(eq(models.modelId, modelId)).get()).toMatchObject({isActive: 0, capabilities: '["video"]'});
    expect(db.select().from(models).where(eq(models.modelId, 'authorized-video')).get()).toBeUndefined();
    await expect(ChannelService.syncModels(id)).resolves.toMatchObject({count: 1, added: 0, models: [modelId]});
    expect(getModelSpecification(modelId)?.routes).toMatchObject([{channelId: id, upstreamModel: 'authorized-video'}]);
  });
});
