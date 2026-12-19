import { describe, it, expect } from 'vitest';
import { buildModelOverview } from '../server/services/modelOverviewService.js';

describe('modelOverviewService.buildModelOverview', () => {
  it('classifies ready, warning, blocked, and disabled models accurately with exact missing reasons', () => {
    const res = buildModelOverview({
      models: [
        { id: 1, modelId: 'vid-ready', displayName: '已就绪视频', provider: 'test', description: '', capabilities: '["video"]', isActive: 1 },
        { id: 2, modelId: 'vid-blocked', displayName: '缺条件视频', provider: 'test', description: '', capabilities: '["video"]', isActive: 1 },
        { id: 3, modelId: 'img-warning', displayName: '待完善图片', provider: 'test', description: '', capabilities: '["image"]', isActive: 1 },
        { id: 4, modelId: 'txt-disabled', displayName: '已停用文本', provider: 'test', description: '', capabilities: '["text"]', isActive: 0 },
        { id: 5, modelId: 'archived-old', displayName: '已归档', provider: 'apipath', description: '', capabilities: '["video"]', isActive: 1 },
      ],
      channels: [
        { id: 10, name: '主渠道', type: 'openai', status: 1, supportedModels: '["vid-ready","img-warning","txt-disabled"]', modelMapping: '{"vid-ready":"up-vid-ready"}' },
        { id: 11, name: '已停用渠道', type: 'openai', status: 0, supportedModels: '["vid-blocked"]', modelMapping: '{}' },
      ],
      pricingRules: [
        { id: 100, modelPattern: 'vid-ready', billingType: 'per_call', inputPrice: 2.5, outputPrice: 0, extraParams: '{}' },
        { id: 101, modelPattern: 'txt-disabled', billingType: 'per_token', inputPrice: 5, outputPrice: 15, extraParams: '{}' },
      ],
      tiers: [
        { id: 1, name: 'free', displayName: '免费用户', sortOrder: 0 },
        { id: 2, name: 'pro', displayName: '专业会员', sortOrder: 1 },
      ],
      tierAccessPairs: [
        { tierId: 1, modelId: 1 },
        { tierId: 2, modelId: 1 },
        { tierId: 2, modelId: 3 },
      ],
      specs: [
        {
          modelId: 'vid-ready',
          kind: 'video',
          enabled: true,
          aliases: [],
          limits: {
            minImages: 0,
            maxImages: 9,
            maxVideos: 1,
            maxAudios: 0,
            maxOutputs: 1,
            firstFrame: true,
            lastFrame: false,
            resolutions: ['720p', '1080p'],
            ratios: ['16:9', '9:16'],
            qualities: [],
            duration: { mode: 'range', min: 4, max: 15, step: 1, values: [] },
          },
          routes: [],
        },
      ],
      successRates24h: {
        'vid-ready': { total: 10, succeeded: 10, failed: 0, rate: 100 },
        'img-warning': { total: 5, succeeded: 3, failed: 2, rate: 60 },
      },
      archivedIds: new Set(['archived-old']),
    });

    // Archived models are excluded
    expect(res.summary.total).toBe(4);
    expect(res.items.find(i => i.modelId === 'archived-old')).toBeUndefined();

    // Summary counts
    expect(res.summary.ready).toBe(1);
    expect(res.summary.blocked).toBe(2); // vid-blocked (channel/price/tier) + img-warning (no price!)
    expect(res.summary.disabled).toBe(1);

    const ready = res.items.find(i => i.modelId === 'vid-ready')!;
    expect(ready.readiness).toBe('ready');
    expect(ready.issues).toHaveLength(0);
    expect(ready.pricing.status).toBe('configured');
    expect(ready.freeTierAllowed).toBe(true);
    expect(ready.spec.durationLabel).toBe('4–15s');
    expect(ready.channels[0].upstreamModel).toBe('up-vid-ready');

    const blocked = res.items.find(i => i.modelId === 'vid-blocked')!;
    expect(blocked.readiness).toBe('blocked');
    expect(blocked.issues.map(i => i.code)).toEqual(
      expect.arrayContaining(['channel_disabled', 'no_price', 'no_tier', 'no_spec']),
    );

    const img = res.items.find(i => i.modelId === 'img-warning')!;
    expect(img.readiness).toBe('blocked');
    expect(img.issues.map(i => i.code)).toContain('low_success_rate');
    expect(img.freeTierAllowed).toBe(false);

    const disabled = res.items.find(i => i.modelId === 'txt-disabled')!;
    expect(disabled.readiness).toBe('disabled');
    expect(disabled.issues.map(i => i.code)).toContain('model_disabled');
  });

  it('marks inherited wildcard price as warning rather than blocked when other requirements are met', () => {
    const res = buildModelOverview({
      models: [
        { id: 1, modelId: 'gpt-test', displayName: '测试文本', provider: 'openai', description: '', capabilities: '["text"]', isActive: 1 },
      ],
      channels: [
        { id: 10, name: '主渠道', type: 'openai', status: 1, supportedModels: '["gpt-test"]', modelMapping: '{}' },
      ],
      pricingRules: [
        { id: 99, modelPattern: '*', billingType: 'per_token', inputPrice: 1, outputPrice: 2, extraParams: '{}' },
      ],
      tiers: [{ id: 1, name: 'free', displayName: '免费用户', sortOrder: 0 }],
      tierAccessPairs: [{ tierId: 1, modelId: 1 }],
      specs: [],
      successRates24h: {},
    });

    expect(res.items[0].readiness).toBe('warning');
    expect(res.items[0].pricing.status).toBe('inherited');
    expect(res.items[0].issues.map(i => i.code)).toEqual(['inherited_price']);
  });
});
