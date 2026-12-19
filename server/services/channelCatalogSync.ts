import { FUNAI_MODEL_PREFIX, FUNAI_OMNI_FLASH_11_MODEL, FUNAI_OMNI_FLASH_ENTRY, funAiSaleModel, funAiModelKind, funAiModelLimits } from '../../shared/funAi.js';
import { imageSpecificationId } from '../../shared/modelRouting.js';
import { MJ_FAMILY, MJ_MODEL_ID, MJ_UPSTREAM_MODEL, mjLimits } from '../../shared/mj.js';
import { fetchFunAiModels, type FunAiChannel } from './funAiAdapter.js';
import { fetchMjModels, type MjChannel } from './mjAdapter.js';
import { registerChannelModels, type ChannelModelRegistrationItem } from './channelModelRegistrationService.js';

type BaseChannelMeta = { id: number; name: string; priority: number };

export async function syncFunAiModels(channel: FunAiChannel & BaseChannelMeta) {
  const discovered = await fetchFunAiModels(channel);
  const valid = discovered
    .filter(id => funAiModelKind(id) && id !== FUNAI_OMNI_FLASH_ENTRY)
    .map(upstream => ({
      upstream,
      execution: FUNAI_MODEL_PREFIX + funAiSaleModel(upstream),
      kind: funAiModelKind(upstream)!,
      limits: funAiModelLimits(upstream),
    }));

  const entries: ChannelModelRegistrationItem[] = valid.flatMap(entry =>
    (entry.kind === 'image' ? entry.limits.resolutions : ['']).map(resolution => {
      const saleId = resolution ? imageSpecificationId(entry.execution, resolution) : entry.execution;
      const limits = { ...structuredClone(entry.limits), ...(resolution ? { resolutions: [resolution] } : {}) };
      return {
        modelId: saleId,
        upstreamModel: entry.upstream,
        displayName: 'FunAI · ' + entry.upstream + (resolution ? ' · ' + resolution : ''),
        description: '由 ' + channel.name + ' 同步；请配置售价后启用。',
        capabilities: [entry.kind],
        spec: {
          kind: entry.kind,
          routeId: 'funai-' + channel.id + '-' + entry.upstream + (resolution ? '-' + resolution.toLowerCase() : ''),
          limits,
          ...(resolution ? { imageFamily: entry.execution } : {}),
          onExistingRoute: existing => {
            if (entry.upstream !== FUNAI_OMNI_FLASH_11_MODEL) return null;
            // Upgrade only the legacy binding. Keep manual overrides and all other routes intact.
            return {
              ...existing,
              routes: existing.routes.map(route =>
                route.channelId === channel.id && route.upstreamModel === FUNAI_OMNI_FLASH_ENTRY
                  ? { ...route, upstreamModel: entry.upstream }
                  : route,
              ),
            };
          },
        },
      };
    }),
  );

  const result = registerChannelModels({
    channel: { id: channel.id, name: channel.name, type: 'funai', priority: channel.priority },
    provider: 'funai',
    normalizeChannelType: 'funai',
    entries,
  });

  const onlyLegacyOmni = discovered.includes(FUNAI_OMNI_FLASH_ENTRY) && !discovered.includes(FUNAI_OMNI_FLASH_11_MODEL);
  return {
    ...result,
    skipped: discovered.length - valid.length,
    ...(onlyLegacyOmni ? { warnings: ['当前 Key 的模型目录未包含 ' + FUNAI_OMNI_FLASH_11_MODEL + '，Omni 入口未加入可用模型；请核对模型授权。'] } : {}),
  };
}

// Preserve the HUSS-specific public aliases, source selections and deletion rules.
export { syncHussModels } from './hussCatalogService.js';

/** Only the requested MJ model is imported, even when the key exposes other models. */
export async function syncMjModels(channel: MjChannel & BaseChannelMeta) {
  const available = (await fetchMjModels(channel)).includes(MJ_UPSTREAM_MODEL);
  const entries: ChannelModelRegistrationItem[] = available
    ? [{
      modelId: MJ_MODEL_ID,
      upstreamModel: MJ_UPSTREAM_MODEL,
      displayName: 'MJ · 1K',
      description: 'MJ 图片生成；1K，完整保留上游图片，按次计费，最多 6 张参考图。请配置按次售价后启用。',
      capabilities: ['image'],
      spec: {
        kind: 'image',
        routeId: 'mj-' + channel.id,
        limits: mjLimits(),
        imageFamily: MJ_FAMILY,
        onExistingRoute: (existing) => ({
          ...existing,
          limits: { ...existing.limits, maxOutputs: 4, outputsPerTask: 4 },
          routes: existing.routes.map(route =>
            route.channelId === channel.id
              ? { ...route, limits: { ...route.limits, maxOutputs: 4, outputsPerTask: 4 } }
              : route,
          ),
        }),
        onAppendRoute: (existing, route) => ({
          ...existing,
          limits: { ...existing.limits, maxOutputs: 4, outputsPerTask: 4 },
          routes: [...existing.routes, route],
        }),
      },
    }]
    : [];

  return registerChannelModels({
    channel: { id: channel.id, name: channel.name, type: 'mj', priority: channel.priority },
    provider: 'mj',
    entries,
  });
}
