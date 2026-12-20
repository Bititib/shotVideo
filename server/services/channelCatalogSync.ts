import { sqlite } from '../db/index.js';
import { FUNAI_MODEL_PREFIX, FUNAI_OMNI_FLASH_ENTRY, FUNAI_OMNI_FLASH_11_MODEL, funAiSaleModel, funAiModelKind, funAiModelLimits } from '../../shared/funAi.js';
import { imageSpecificationId } from '../../shared/modelRouting.js';
import { MJ_FAMILY, MJ_MODEL_ID, MJ_UPSTREAM_MODEL, mjLimits } from '../../shared/mj.js';
import { fetchFunAiModels, type FunAiChannel } from './funAiAdapter.js';
import { fetchMjModels, type MjChannel } from './mjAdapter.js';
import { channelCatalogBindings } from './channelCatalogBindings.js';
import { refreshAuthorizedModels, type ChannelModelRegistrationItem } from './channelModelRegistrationService.js';

type BaseChannelMeta = { id: number; name: string; priority: number };

export async function syncFunAiModels(channel: FunAiChannel & BaseChannelMeta) {
  let skipped = 0;
  const result = await refreshAuthorizedModels(channel.id, 'funai', () => fetchFunAiModels(channel), (ids, state) => {
    const entries: ChannelModelRegistrationItem[] = [];
    const warnings: string[] = [];
    // Only refresh availability for products owned by this adapter, never unrelated manual bindings.
    const unavailable = new Set([...(channelCatalogBindings(sqlite, state.channel)?.keys() ?? [])]
      .filter(id => id.startsWith(FUNAI_MODEL_PREFIX)));
    const manualIds = new Set(state.specs.filter(spec => spec.routes.some(route => route.funai)).map(spec => spec.modelId));
    for (const upstream of ids) {
      const kind = funAiModelKind(upstream);
      if (!kind || upstream === FUNAI_OMNI_FLASH_ENTRY) { skipped++; continue; }
      const family = FUNAI_MODEL_PREFIX + funAiSaleModel(upstream);
      const limits = funAiModelLimits(upstream);
      for (const resolution of kind === 'image' ? limits.resolutions : ['']) {
        const modelId = resolution ? imageSpecificationId(family, resolution) : family;
        const publicId = modelId.slice(FUNAI_MODEL_PREFIX.length);
        if (manualIds.has(publicId)) {
          warnings.push('本站 ID ' + publicId + ' 已由手动配置使用，跳过同名同步型号。');
          skipped++;
          continue;
        }
        unavailable.delete(modelId);
        const omniUpgrade = upstream === FUNAI_OMNI_FLASH_11_MODEL;
        if (omniUpgrade && state.mapping[modelId] === FUNAI_OMNI_FLASH_ENTRY) state.mapping[modelId] = upstream;
        entries.push({
          modelId, upstreamModel: upstream,
          displayName: 'FunAI · ' + upstream + (resolution ? ' · ' + resolution : ''),
          description: '由 ' + channel.name + ' 同步；请配置售价后启用。',
          capabilities: [kind],
          spec: {
            kind, routeId: 'funai-' + channel.id + '-' + upstream + (resolution ? '-' + resolution.toLowerCase() : ''),
            limits: resolution ? { ...limits, resolutions: [resolution] } : limits,
            ...(resolution ? { imageFamily: family } : {}),
            // Migrate only the original Omni contract. Preserve manual overrides, costs and switches.
            onExistingRoute: omniUpgrade ? spec => ({
              ...spec, routes: spec.routes.map(route => route.channelId === channel.id && route.executionModel === modelId
                && route.upstreamModel === FUNAI_OMNI_FLASH_ENTRY ? { ...route, upstreamModel: upstream } : route),
            }) : undefined,
          },
        });
      }
    }
    if (ids.includes(FUNAI_OMNI_FLASH_ENTRY) && !ids.includes(FUNAI_OMNI_FLASH_11_MODEL)) {
      warnings.push('当前 Key 的模型目录未包含 omniomni-flash-1.1，Omni 入口未加入可用模型；请核对模型授权。');
    }
    return { entries, unavailable, warnings };
  });
  return { ...result, skipped };
}

/** Only the MJ image contract is supported, regardless of other models exposed by this key. */
export async function syncMjModels(channel: MjChannel & BaseChannelMeta) {
  return refreshAuthorizedModels(channel.id, 'mj', () => fetchMjModels(channel), ids => {
    if (!ids.includes(MJ_UPSTREAM_MODEL)) return { entries: [], unavailable: new Set([MJ_MODEL_ID]) };
    return { entries: [{
      modelId: MJ_MODEL_ID, upstreamModel: MJ_UPSTREAM_MODEL, displayName: 'MJ · 1K',
      description: 'MJ 图片生成；1K，完整保留上游图片，按次计费，最多 6 张参考图。请配置按次售价后启用。',
      capabilities: ['image'],
      spec: { kind: 'image', routeId: 'mj-' + channel.id, limits: mjLimits(), imageFamily: MJ_FAMILY },
    }] };
  });
}
