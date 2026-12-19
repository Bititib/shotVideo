import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { db, sqlite } from '../db/index.js';
import { models } from '../db/schema.js';
import { HUSS_BB_A_MODEL, HUSS_BB_MODEL, HUSS_BB_PUBLIC_MODEL, HUSS_HSS_B_MODEL, HUSS_HSS_MODEL, hussBbModelLimits, hussHssModelLimits } from '../../shared/hussBbVideo.js';
import { HUSS_MJ_MODEL, hussMjLimits } from '../../shared/hussMidjourney.js';
import { hussUnifiedVideoLimits } from '../../shared/hussUnifiedModels.js';
import { HUSS_CONFIGURATION_PREFIX } from '../../shared/hussConfiguration.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import type { ModelInputLimits } from '../../shared/modelRouting.js';
import { bbHssKkManaged } from './bbHssKkMigration.js';
import { selectedHssSource } from './hssSourceService.js';
import { fetchHussModelIds, type HussChannel } from './hussVideoAdapter.js';
import { hussCatalogForIds } from './hussModelConfiguration.js';
import { refreshAuthorizedModels, type ChannelModelRegistrationItem } from './channelModelRegistrationService.js';

const legacyProducts = [HUSS_BB_PUBLIC_MODEL, HUSS_HSS_MODEL];
const fixedContracts = new Set([HUSS_MJ_MODEL, HUSS_BB_A_MODEL, HUSS_HSS_B_MODEL, HUSS_BB_MODEL, ...legacyProducts]);

export async function syncHussModels(channel: HussChannel & { id: number; name: string; priority: number }) {
  return refreshAuthorizedModels(channel.id, 'huss', async () => {
    const ids = await fetchHussModelIds(channel);
    if (!ids.length) throw new Error('HUSS 当前 API Key 未返回授权模型，已保留原配置');
    // Public capability lists alone do not authorize a model. Never infer video
    // settings for an arbitrary ID or use the BB contract for an image.
    const unified = await hussCatalogForIds(channel, ids.filter(id => !fixedContracts.has(id)));
    return { allowed: new Set(ids), unified };
  }, ({ allowed, unified }, { specs, mapping, excluded }) => {
    const entries: ChannelModelRegistrationItem[] = [];
    const warnings = new Set<string>();
    const byId = new Map(specs.map(spec => [spec.modelId, spec]));
    const owners = new Map(db.select({id:models.modelId,provider:models.provider}).from(models).all().map(m => [m.id,m.provider]));
    const configured = new Set<string>();
    const unavailable = new Set<string>();
    const protectedProducts = new Set(legacyProducts.filter(id => bbHssKkManaged(sqlite, id)));

    // The settings panel keeps a route's original id when it is edited.
    // Retain both its chosen public name and the operator's narrowed limits.
    for (const spec of specs) {
      if (excluded.has(spec.modelId) || protectedProducts.has(spec.modelId)) continue;
      const route = spec.routes.find(r => r.channelId === channel.id && r.executionModel === spec.modelId
        && (r.id.startsWith(HUSS_CONFIGURATION_PREFIX) || r.id.startsWith('huss-' + channel.id + '-'))
        && (r.huss?.protocol === 'unified-v1' || r.upstreamModel === HUSS_MJ_MODEL || r.upstreamModel === HUSS_HSS_B_MODEL));
      if (!route) continue;
      configured.add(route.upstreamModel);
      if (!allowed.has(route.upstreamModel)) {
        unavailable.add(spec.modelId);
        continue;
      }
      entries.push({
        modelId: spec.modelId, upstreamModel: route.upstreamModel, displayName: spec.modelId,
        description: '', capabilities: [spec.kind],
      });
    }

    function add(modelId: string, upstream: string, limits: ModelInputLimits, kind: 'video' | 'image') {
      if (!allowed.has(upstream) || excluded.has(modelId) || protectedProducts.has(modelId)
        || entries.some(entry => entry.modelId === modelId)) return;
      const existing = byId.get(modelId);
      const route = existing?.routes.find(r => r.channelId === channel.id);
      // Only the original BB identity can migrate to A. Never retarget an admin override.
      const upgrade = modelId === HUSS_BB_PUBLIC_MODEL && upstream === HUSS_BB_A_MODEL
        && [HUSS_BB_PUBLIC_MODEL, HUSS_BB_MODEL].includes(route?.upstreamModel || '')
        && !route?.huss && !route?.id.startsWith(HUSS_CONFIGURATION_PREFIX);
      const prior = mapping[modelId];
      if (existing && existing.kind !== kind || route && !upgrade && route.upstreamModel !== upstream
        || prior && prior !== upstream && !(upgrade && prior === route?.upstreamModel)
        || !route && owners.has(modelId) && owners.get(modelId) !== 'huss'
        || specs.some(s => s.aliases.includes(modelId))) {
        warnings.add('HUSS 已保留名称或映射冲突的本站模型：' + modelId);
        return;
      }
      if (upgrade) mapping[modelId] = upstream;
      const suffix = createHash('sha256').update(upstream).digest('hex').slice(0, 24);
      entries.push({
        modelId, upstreamModel: upstream, displayName: modelId,
        description: '由 ' + channel.name + '（HUSS）同步；请配置本站售价后启用。', capabilities: [kind],
        spec: {
          kind, limits, routeId: 'huss-' + channel.id + '-' + suffix,
          ...(kind === 'video' ? { huss: {protocol:'unified-v1' as const} } : {}),
          onExistingRoute: upgrade ? spec => ({
            ...spec, limits: isDeepStrictEqual(spec.limits, hussBbModelLimits()) ? limits : spec.limits,
            routes: spec.routes.map(r => r.channelId === channel.id && r.id === route?.id
              ? { ...r, upstreamModel: upstream, limits: isDeepStrictEqual(r.limits, hussBbModelLimits()) ? limits : r.limits }
              : r),
          }) : undefined,
        },
      });
    }

    add(HUSS_MJ_MODEL, HUSS_MJ_MODEL, hussMjLimits(), 'image');
    const a = hussUnifiedVideoLimits(HUSS_BB_A_MODEL)!;
    add(HUSS_BB_PUBLIC_MODEL, HUSS_BB_A_MODEL, a, 'video');
    const manual = selectedHssSource();
    const useB = manual === 'B' || !manual && mapping[HUSS_HSS_MODEL] === HUSS_HSS_B_MODEL;
    if (useB) add(HUSS_HSS_MODEL, HUSS_HSS_B_MODEL, hussHssModelLimits(), 'video');
    else add(HUSS_HSS_MODEL, HUSS_BB_A_MODEL, a, 'video');

    for (const item of unified) {
      if (isRetiredVideoModel(item.id)) continue;
      if (item.unavailableReason || item.kind !== 'video' || !item.limits) {
        warnings.add(item.unavailableReason || 'HUSS 未返回可解析的统一视频能力，已跳过对应型号');
        continue;
      }
      if (configured.has(item.id)) continue;
      if (item.id !== item.id.trim() || item.id.length > 160 || /[\x00-\x1f\x7f*]/.test(item.id) || Object.hasOwn(Object.prototype, item.id)) {
        warnings.add('HUSS 已跳过无法作为本站模型 ID 的型号');
        continue;
      }
      add(item.id, item.id, item.limits, 'video');
    }
    return { entries, unavailable, warnings: [...warnings] };
  });
}
