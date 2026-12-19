import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

import { eq } from 'drizzle-orm';
import { db } from '../server/db/index.js';
import { channels, models, settings } from '../server/db/schema.js';
import { registerChannelModels } from '../server/services/channelModelRegistrationService.js';
import { getModelSpecification, saveModelSpecification } from '../server/services/modelRoutingService.js';
import { megabyVideoLimits } from '../shared/megabyVideo.js';

const sampleLimits = megabyVideoLimits();

let channelId: number;

beforeEach(() => {
  db.delete(models).run();
  db.delete(channels).run();
  db.delete(settings).run();
  const inserted = db.insert(channels).values({
    name: 'Test Atomic Channel',
    type: 'openai',
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    modelMapping: '{}',
    supportedModels: '[]',
    priority: 10,
    weight: 1,
    maxRetries: 3,
    timeout: 30000,
    status: 1,
  }).returning().get();
  channelId = inserted.id;
});

describe('registerChannelModels (atomic channel model registration unit)', () => {
  it('registers new models with isActive=0, binds channel catalog, and creates routing specs atomically', () => {
    const result = registerChannelModels({
      channel: { id: channelId, name: 'Test Atomic Channel', type: 'openai', priority: 10 },
      entries: [
        {
          modelId: 'demo-video-v1',
          upstreamModel: 'upstream-video-v1',
          displayName: 'Demo Video V1',
          description: '由测试渠道同步',
          capabilities: ['video'],
          spec: {
            kind: 'video',
            routeId: `demo-${channelId}-v1`,
            limits: sampleLimits,
          },
        },
        // Duplicate modelId should be deduplicated automatically
        {
          modelId: 'demo-video-v1',
          upstreamModel: 'upstream-video-v1',
          displayName: 'Duplicate Should Be Ignored',
          description: 'dup',
          capabilities: ['video'],
        },
      ],
    });

    expect(result).toEqual({ count: 1, added: 1, models: ['demo-video-v1'] });

    const modelRow = db.select().from(models).where(eq(models.modelId, 'demo-video-v1')).get();
    expect(modelRow).toBeTruthy();
    expect(modelRow?.isActive).toBe(0);
    expect(modelRow?.displayName).toBe('Demo Video V1');

    const ch = db.select().from(channels).where(eq(channels.id, channelId)).get();
    expect(JSON.parse(ch?.supportedModels || '[]')).toEqual(['demo-video-v1']);
    expect(JSON.parse(ch?.modelMapping || '{}')).toEqual({ 'demo-video-v1': 'upstream-video-v1' });

    const spec = getModelSpecification('demo-video-v1');
    expect(spec?.routes).toHaveLength(1);
    expect(spec?.routes[0].upstreamModel).toBe('upstream-video-v1');
    expect(spec?.routes[0].channelId).toBe(channelId);
  });

  it('is idempotent and never overwrites admin-edited active state, displayName, or route costs', () => {
    registerChannelModels({
      channel: { id: channelId, name: 'Test Atomic Channel', type: 'openai', priority: 10 },
      entries: [{
        modelId: 'demo-video-v1',
        upstreamModel: 'upstream-video-v1',
        displayName: 'Initial Name',
        description: 'initial',
        capabilities: ['video'],
        spec: { kind: 'video', routeId: `demo-${channelId}-v1`, limits: sampleLimits },
      }],
    });

    // Simulate admin enabling the model, renaming it, and configuring a custom route cost
    db.update(models).set({ isActive: 1, displayName: 'Admin Custom Name' }).where(eq(models.modelId, 'demo-video-v1')).run();
    const spec = getModelSpecification('demo-video-v1')!;
    saveModelSpecification({
      ...spec,
      routes: spec.routes.map(r => ({ ...r, cost: 2.5, costUnit: 'per_call', enabled: false })),
    });

    // Re-sync
    const second = registerChannelModels({
      channel: { id: channelId, name: 'Test Atomic Channel', type: 'openai', priority: 10 },
      entries: [{
        modelId: 'demo-video-v1',
        upstreamModel: 'upstream-video-v1',
        displayName: 'Overwritten Name',
        description: 'overwritten',
        capabilities: ['video'],
        spec: { kind: 'video', routeId: `demo-${channelId}-v1`, limits: sampleLimits },
      }],
    });

    expect(second.added).toBe(0);
    const modelRow = db.select().from(models).where(eq(models.modelId, 'demo-video-v1')).get();
    expect(modelRow?.isActive).toBe(1);
    expect(modelRow?.displayName).toBe('Admin Custom Name');

    const afterSpec = getModelSpecification('demo-video-v1')!;
    expect(afterSpec.routes[0].cost).toBe(2.5);
    expect(afterSpec.routes[0].enabled).toBe(false);
  });

  it('supports merge bindingMode without dropping previously bound models', () => {
    registerChannelModels({
      channel: { id: channelId, name: 'Test Atomic Channel', type: 'openai', priority: 10 },
      entries: [{
        modelId: 'model-a',
        upstreamModel: 'up-a',
        displayName: 'Model A',
        description: 'a',
        capabilities: ['text'],
      }],
    });

    registerChannelModels({
      channel: { id: channelId, name: 'Test Atomic Channel', type: 'openai', priority: 10 },
      bindingMode: 'merge',
      entries: [{
        modelId: 'model-b',
        upstreamModel: 'up-b',
        displayName: 'Model B',
        description: 'b',
        capabilities: ['text'],
      }],
    });

    const ch = db.select().from(channels).where(eq(channels.id, channelId)).get();
    expect(JSON.parse(ch?.supportedModels || '[]')).toEqual(['model-a', 'model-b']);
    expect(JSON.parse(ch?.modelMapping || '{}')).toEqual({ 'model-a': 'up-a', 'model-b': 'up-b' });
  });
});
