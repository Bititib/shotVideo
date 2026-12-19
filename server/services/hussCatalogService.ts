import { selectedHssSource } from './hssSourceService.js';
import { HUSS_CONFIGURATION_PREFIX, hussConfigurationCatalog } from '../../shared/hussConfiguration.js';
import { bbHssKkManaged } from './bbHssKkMigration.js';
import { readBbHssSources } from './bbHssSourcePolicy.js';
import { BB_HSS_SOURCES } from '../../shared/bbHssSources.js';
import { HUSS_MJ_MODEL, hussMjLimits } from '../../shared/hussMidjourney.js';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels } from '../db/schema.js';
import { HUSS_HSS_B_MODEL, HUSS_BB_A_MODEL, hussBbAModelLimits, HUSS_BB_PUBLIC_MODEL, HUSS_HSS_MODEL, hussHssModelLimits } from '../../shared/hussBbVideo.js';
import { fetchHussModelIds, type HussChannel } from './hussVideoAdapter.js';
import { getModelSpecification, getModelSpecifications } from './modelRoutingService.js';
import { registerChannelModels, type ChannelModelRegistrationItem } from './channelModelRegistrationService.js';

export async function syncHussModels(channel: HussChannel & { id: number; name: string; priority: number }) {
  const allowed = new Set(await fetchHussModelIds(channel));
  if (!allowed.size) throw new Error('HUSS 当前 API Key 未返回授权模型，已保留原配置');

  // Read after discovery: an administrator may delete a model while the GET is in flight.
  return sqlite.transaction(() => {
    const row = sqlite.prepare('SELECT value FROM settings WHERE key=?').get('deleted_model_ids') as { value: string } | undefined;
    const ids: unknown = row ? JSON.parse(row.value) : [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('已删除模型记录格式异常，HUSS 同步未修改配置');
    const deleted = new Set<string>(ids);

    const discovered = new Map<string, string>();
    if (allowed.has(HUSS_MJ_MODEL)) discovered.set(HUSS_MJ_MODEL, HUSS_MJ_MODEL);
    if (allowed.has(HUSS_BB_A_MODEL)) {
      discovered.set(HUSS_BB_PUBLIC_MODEL, HUSS_BB_A_MODEL);
      discovered.set(HUSS_HSS_MODEL, HUSS_BB_A_MODEL);
    }
    const manual = selectedHssSource();
    if (manual && (discovered.has(HUSS_HSS_MODEL) || getModelSpecification(HUSS_HSS_MODEL)?.routes.some(r => r.channelId === channel.id))) {
      discovered.set(HUSS_HSS_MODEL, manual === 'A' ? HUSS_BB_A_MODEL : HUSS_HSS_B_MODEL);
    }

    // Existing selections and manual routes are bindings only. Refresh must not
    // recreate their sales, update their limits or enable their switches.
    const preserved = new Map<string, string>();
    for (const id of [HUSS_BB_PUBLIC_MODEL, HUSS_HSS_MODEL]) {
      if (bbHssKkManaged(sqlite, id)) discovered.delete(id);
    }
    for (const [id, selection] of Object.entries(readBbHssSources(sqlite))) {
      if (!deleted.has(id) && selection.channelId === channel.id && selection.source !== 'KK' && bbHssKkManaged(sqlite, id)) {
        preserved.set(id, BB_HSS_SOURCES[selection.source].upstreamModel);
      }
    }
    const catalog = hussConfigurationCatalog();
    for (const spec of getModelSpecifications()) {
      if (deleted.has(spec.modelId)) continue;
      const route = spec.routes.find(r => r.channelId === channel.id && r.id.startsWith(HUSS_CONFIGURATION_PREFIX)
        && r.executionModel === spec.modelId && ((spec.kind === 'video' && r.huss?.protocol === 'unified-v1')
          || catalog.some(e => e.id === r.upstreamModel && e.kind === spec.kind)));
      if (route) preserved.set(spec.modelId, route.upstreamModel);
    }
    for (const id of [...deleted, ...preserved.keys()]) discovered.delete(id);

    const entries: ChannelModelRegistrationItem[] = [];
    for (const [modelId, upstreamModel] of discovered) {
      const kind = modelId === HUSS_MJ_MODEL ? 'image' : 'video';
      const limits = kind === 'image' ? hussMjLimits() : upstreamModel === HUSS_BB_A_MODEL ? hussBbAModelLimits() : hussHssModelLimits();
      entries.push({
        modelId, upstreamModel, displayName: modelId, capabilities: [kind],
        description: '由 ' + channel.name + '（HUSS）同步；请配置本站售价后启用。',
        spec: {
          kind, limits, routeId: 'huss-' + channel.id + '-' + upstreamModel,
          onExistingRoute: existing => ({
            ...existing,
            ...(upstreamModel === HUSS_BB_A_MODEL ? { limits } : {}),
            routes: existing.routes.map(route => route.channelId !== channel.id ? route : {
              ...route, executionModel: modelId, upstreamModel,
              limits: route.upstreamModel === upstreamModel ? route.limits : structuredClone(limits),
            }),
          }),
          onAppendRoute: (existing, route) => ({
            ...existing, ...(upstreamModel === HUSS_BB_A_MODEL ? { limits } : {}), routes: [...existing.routes, route],
          }),
        },
      });
    }
    const mapping = new Map([...discovered, ...preserved]);
    const models = [...mapping.keys()];
    const { added } = registerChannelModels({
      channel: { id: channel.id, name: channel.name, type: 'huss', priority: channel.priority },
      normalizeChannelType: 'huss', entries,
      afterRegister: () => {
        if (!preserved.size) return;
        db.update(channels).set({
          supportedModels: JSON.stringify(models), modelMapping: JSON.stringify(Object.fromEntries(mapping)),
        }).where(eq(channels.id, channel.id)).run();
      },
    });
    return { count: models.length, added, models };
  })();
}
