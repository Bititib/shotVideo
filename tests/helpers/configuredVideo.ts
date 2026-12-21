import { eq } from 'drizzle-orm';
import { db } from '../../server/db/index.js';
import { channels } from '../../server/db/schema.js';
import { channelVideoProtocols, type ChannelVideoProtocol } from '../../shared/channelModelConfiguration.js';
import { defaultRoutingLimits } from '../../shared/modelRouting.js';
import { existingModelLimits } from '../../server/services/modelInputPresets.js';
import { saveModelSpecification } from '../../server/services/modelRoutingService.js';

/** Configure a route for an existing, already priced product in an isolated test DB. */
export function configureVideoBinding(channelId: number, protocol: ChannelVideoProtocol, modelId: string, upstreamModel = modelId) {
  const row = db.select().from(channels).where(eq(channels.id, channelId)).get()!;
  const limits = existingModelLimits(modelId, 'video') ?? defaultRoutingLimits();
  db.update(channels).set({
    supportedModels: JSON.stringify([...new Set([...JSON.parse(row.supportedModels), modelId])]),
    modelMapping: JSON.stringify({ ...JSON.parse(row.modelMapping), [modelId]: upstreamModel }),
  }).where(eq(channels.id, channelId)).run();
  return saveModelSpecification({ modelId, kind: 'video', enabled: true, aliases: [], limits,
    routes: [{ id: channelVideoProtocols[protocol].prefix + channelId + '-' + modelId, channelId,
      executionModel: modelId, upstreamModel, enabled: true, limits, cost: null, costUnit: 'unknown',
      ...(protocol === 'snumom' ? { snumom: { billingType: 'per_call' as const, referenceVideoBilling: false } } : {}),
      resolutionCosts: {}, priority: 0 }] });
}
