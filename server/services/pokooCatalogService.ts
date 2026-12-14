import { excludedFromCatalog } from './channelModelLifecycle.js';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { POKOO_MODEL_ROUTE_PREFIX, pokooKnownModelLimits } from '../../shared/pokoo.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import { getModelSpecification, getModelSpecifications, saveModelSpecification } from './modelRoutingService.js';
import { pokooCatalog } from './pokooAdapter.js';

type Channel = typeof channels.$inferSelect;

export async function syncPokooModels(channel: Channel) {
  if (!channel.apiKey.trim()) throw new Error('请先为 Pokoo 渠道添加 API Key');
  const rows = await pokooCatalog(channel);
  return sqlite.transaction(() => {
    const mapping: Record<string, string> = Object.create(null);
    const warnings: string[] = [];
    let added = 0;

    const excluded = excludedFromCatalog(channel.id);
    for (const row of rows) {
      if (excluded.has(row.id)) continue;
      const id = row.id;
      if (!id || id.length > 160 || Object.hasOwn(Object.prototype, id) || /[\x00-\x1f\x7f*]/.test(id) || isRetiredVideoModel(id)) {
        warnings.push(`${id} 型号未接入`);
        continue;
      }
      const existing = db.select().from(models).where(eq(models.modelId, id)).get();
      const spec = getModelSpecification(id);
      if ((existing && existing.provider !== 'pokoo') || (spec && (spec.modelId !== id || spec.kind !== row.category))) {
        warnings.push(`${id} 与现有产品重名，已保留原产品和定价`);
        continue;
      }
      const limits = pokooKnownModelLimits(id, row.category);
      if (!existing) {
        db.insert(models).values({
          modelId: id,
          provider: 'pokoo',
          displayName: row.name || id,
          isActive: 0,
          capabilities: JSON.stringify([row.category]),
        }).run();
        added++;
      }
      const route = {
        id: `pokoo-${channel.id}-${randomUUID()}`,
        channelId: channel.id,
        executionModel: id,
        upstreamModel: id,
        enabled: true,
        limits,
        priority: channel.priority,
        cost: null,
        costUnit: 'unknown' as const,
        resolutionCosts: {},
      };
      if (!spec) {
        saveModelSpecification({ modelId: id, kind: row.category, enabled: true, aliases: [], limits, routes: [route] });
      } else {
        const previous = spec.routes.find(r => r.channelId === channel.id);
        const usesChannelLimits = previous && spec.routes.length === 1 && JSON.stringify(spec.limits) === JSON.stringify(previous.limits);
        saveModelSpecification({
          ...spec,
          limits: usesChannelLimits ? limits : spec.limits,
          routes: previous ? spec.routes.map(r => (r === previous ? { ...r, limits } : r)) : [...spec.routes, route],
        });
      }
      mapping[id] = id;
    }

    // Preserve manually configured Pokoo channel models across resync
    for (const spec of getModelSpecifications()) {
      const manualRoute = spec.routes.find(r => r.channelId === channel.id && r.id.startsWith(POKOO_MODEL_ROUTE_PREFIX));
      if (manualRoute && !Object.hasOwn(mapping, spec.modelId)) {
        mapping[spec.modelId] = manualRoute.upstreamModel;
      }
    }

    const ids = Object.keys(mapping);
    db.update(channels)
      .set({ modelMapping: JSON.stringify(mapping), supportedModels: JSON.stringify(ids) })
      .where(eq(channels.id, channel.id))
      .run();
    return { count: ids.length, added, models: ids, warnings };
  }).immediate();
}
