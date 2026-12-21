import { SNUMOM_MUSE_MODEL } from '../../shared/snumomMuse.js';
import { snumomImageLimits } from '../../shared/snumomImage.js';
import { zhiyingBindings } from './zhiyingModelBindings.js';
import { HUSS_CONFIGURATION_PREFIX, hussConfigurationCatalog } from '../../shared/hussConfiguration.js';
import type Database from 'better-sqlite3';
import type { ModelSpecification } from '../../shared/modelRouting.js';
import { channelVideoProtocols, FUNAI_MODEL_ROUTE_PREFIX, HM_STUDIO_MODEL_ROUTE_PREFIX, type ChannelVideoProtocol } from '../../shared/channelModelConfiguration.js';
import { imageSpecificationId } from '../../shared/modelRouting.js';
import { GOOGLE_SYNC_MODEL_IDS } from '../../shared/googleSyncModels.js';
import { HAYA_MODEL_IDS, hayaUpstreamModelId } from '../../shared/hayaVideo.js';
import { HM_STUDIO_UPSTREAM_VIDEO_MODEL_MAP, getHmStudioUpstreamVideoModel } from '../../shared/hmStudioVideo.js';
import { HUSS_HSS_MODEL, HUSS_BB_A_MODEL, HUSS_HSS_B_MODEL } from '../../shared/hussBbVideo.js';
import { HUSS_MJ_MODEL } from '../../shared/hussMidjourney.js';
import { MJ_MODEL_ID, MJ_UPSTREAM_MODEL } from '../../shared/mj.js';
import { MEGABY_VIDEO_MODELS, megabyPublicModelId } from '../../shared/megabyVideo.js';
import { FUNAI_IMAGE_MODELS, FUNAI_VIDEO_MODELS, FUNAI_MODEL_PREFIX, FUNAI_OMNI_FLASH_11_MODEL,
  FUNAI_OMNI_FLASH_ENTRY, funAiSaleModel, funAiModelLimits } from '../../shared/funAi.js';
import { VX_LE_SEEDANCE_MODEL, LEGACY_VX_LE_SEEDANCE_MODEL, asyncVideoPublicModelId } from '../../shared/asyncVideo.js';
import { ZHIYING_CHANNEL_TYPE, ZHIYING_VIDEO_MODELS } from '../../shared/zhiyingVideo.js';
import { LONGXIA_MODELS } from '../../shared/longxiaVideo.js';
import { isRetiredVideoModel, isReconnectedSnumomRoute, isSnumomReconnectChannel } from '../../shared/retiredVideoModels.js';
import { reconnectedSnumomModels } from './snumomReconnectedModels.js';
import { BB_HSS_KK_ENTRIES } from '../../shared/bbHssKk.js';
import { BB_HSS_SOURCES } from '../../shared/bbHssSources.js';
import { isSiYueTianVideoHost } from '../../shared/siYueTianMinimax.js';
import { isMegabyChannel } from './megabyVideoAdapter.js';
import { isFunAiChannel } from './funAiAdapter.js';
import { isHussChannel } from './hussVideoAdapter.js';
import { isMjChannel } from './mjAdapter.js';
import { isAsyncVideoChannel } from './asyncVideoAdapter.js';
import { isHayaChannel } from './hayaVideoAdapter.js';
import { isLongxiaChannel } from './longxiaVideoAdapter.js';
import { isMiaowuChannel, MIAOWU_DEFAULT_VIDEO_MODELS } from './miaowuVideoAdapter.js';
import { isMingFeiImageChannel, MINGFEI_IMAGE_MODEL, MINGFEI_UPSTREAM_IMAGE_MODEL } from './mingFeiImageAdapter.js';
import { isDedicatedPidoiImageChannel, isPidoiImageChannel, PIDOI_IMAGE_MODEL } from './pidoiImageAdapter.js';
import { isWxHaidiYueChannel, WX_HAIDIYUE_MODELS } from './wxHaidiYueAdapter.js';
import { isSnumomWanChannel, SNUMOM_VIDEO_MODELS } from './snumomWanAdapter.js';
import { isNewTokenChannel, NEWTOKEN_VIDEO_MODELS } from './newTokenAdapter.js';
import { isMjNewApiChannel } from './mjNewApiAdapter.js';
import { isJulunChannel, JULUN_MINIMAX_H3_MODEL, JULUN_SD25_MODEL, JULUN_SD25_UPSTREAM_MODEL } from './julunMinimaxAdapter.js';
import { isZonghengChannel } from './zonghengAdapter.js';
import { readBbHssSources } from './bbHssSourcePolicy.js';
import { bbHssKkManaged } from './bbHssKkMigration.js';

type ChannelBindings = { id: number; name: string; type: string; baseUrl: string; modelMapping: string };
type Channel = ChannelBindings & { supportedModels: string };
const CONFIG = 'model_specification_routes_v1';
class CatalogConfigurationError extends Error {}
const identity = (ids: readonly string[]) => new Map(ids.map(id => [id, id]));
export const MJ_NEW_API_CATALOG_BINDINGS = {
  'cd-seedance-2.0-720p': 'cd-seedance 2.0 720p',
  'nd-seedance-2.0-480p': 'nd-seedance-2.0 480p',
  'ad-seedance-2.5-480p': 'ad-seedance-2.5-480p',
  'vd-seedance-2.5-480p': 'vd-seedance-2.5-480p',
  'vd-seedance-2.5-720p': 'vd-seedance-2.5-720p',
  'td-seedance-2.5-720p': 'td-seedance-2.5-720p',
  'xd-seedance-2.5-720p': 'xd-seedance-2.5-720p',
};
export const SUDA_SHUI_CATALOG_MODELS = [
  'sdas-my-seedance-2.0-fast-720p', 'ld-sdas-cvk-pro-933-720p', 'sdas-mj-minimax-h3-2k',
  'sdas-bl-sd2.0-933-pro-720p', 'sdas-bl-sd2.0-933-pro-noface-720p',
];

function dedicatedBindings(sqlite: Database.Database, c: ChannelBindings): Map<string, string> | undefined {
  if (c.type === 'wanfeng') return new Map();
  if (c.type === ZHIYING_CHANNEL_TYPE) return new Map([...identity(ZHIYING_VIDEO_MODELS), ...zhiyingBindings(sqlite).filter(row => row.channelId === c.id).map(row => [row.modelId, row.upstreamModel] as [string, string])]);
  if (isDedicatedPidoiImageChannel(c)) return identity([PIDOI_IMAGE_MODEL]);
  if (isPidoiImageChannel(c)) return new Map();
  if (isMingFeiImageChannel(c)) return new Map([[MINGFEI_IMAGE_MODEL, MINGFEI_UPSTREAM_IMAGE_MODEL]]);
  if (isMegabyChannel(c)) return new Map(MEGABY_VIDEO_MODELS.map(id => [megabyPublicModelId(id), id]));
  if (isMjChannel(c)) return new Map([[MJ_MODEL_ID, MJ_UPSTREAM_MODEL]]);
  if (isAsyncVideoChannel(c)) return new Map([
    [asyncVideoPublicModelId(c.id, VX_LE_SEEDANCE_MODEL), VX_LE_SEEDANCE_MODEL],
    [asyncVideoPublicModelId(c.id, LEGACY_VX_LE_SEEDANCE_MODEL), VX_LE_SEEDANCE_MODEL],
  ]);
  if (isFunAiChannel(c)) {
    const bindings = new Map<string, string>();
    for (const upstream of [...FUNAI_VIDEO_MODELS, FUNAI_OMNI_FLASH_11_MODEL]) {
      if (upstream !== FUNAI_OMNI_FLASH_ENTRY) bindings.set(FUNAI_MODEL_PREFIX + funAiSaleModel(upstream), upstream);
    }
    for (const upstream of FUNAI_IMAGE_MODELS) {
      for (const resolution of funAiModelLimits(upstream).resolutions) {
        bindings.set(imageSpecificationId(FUNAI_MODEL_PREFIX + upstream, resolution), upstream);
      }
    }
    return bindings;
  }
  if (isHussChannel(c) || isHayaChannel(c)) {
    const huss = isHussChannel(c);
    const bindings = huss ? identity([HUSS_MJ_MODEL]) : new Map<string, string>();
    const selected = readBbHssSources(sqlite);
    for (const id of BB_HSS_KK_ENTRIES) {
      const choice = selected[id];
      if (choice && (choice.channelId === c.id || (!huss && choice.source === 'MO' && choice.channelId === 0))
        && BB_HSS_SOURCES[choice.source]?.type === (huss ? 'huss' : 'haya')) {
        bindings.set(id, BB_HSS_SOURCES[choice.source].upstreamModel);
      } else if (huss && !bbHssKkManaged(sqlite, id)) {
        const mapping = JSON.parse(c.modelMapping || '{}');
        bindings.set(id, id === HUSS_HSS_MODEL && mapping[id] === HUSS_HSS_B_MODEL ? HUSS_HSS_B_MODEL : HUSS_BB_A_MODEL);
      }
    }
    return bindings;
  }
  if (isWxHaidiYueChannel(c)) return new Map();
  if (isLongxiaChannel(c)) return new Map();
  if (isMiaowuChannel(c)) return new Map();
  if (isSnumomWanChannel(c)) return identity(SNUMOM_VIDEO_MODELS);
  if (isNewTokenChannel(c)) {
    const bindings = identity(NEWTOKEN_VIDEO_MODELS);
    bindings.set('nd-seedance-2.0-480p', 'nd-seedance-2.0 480p');
    bindings.set('nd-seedance-2.0-720p', 'nd-seedance-2.0 720p');
    return bindings;
  }
  if (isMjNewApiChannel(c)) return new Map(Object.entries(MJ_NEW_API_CATALOG_BINDINGS));
  if (isJulunChannel(c)) return new Map();
  if (c.type === 'hmstudio') return new Map(Object.entries(HM_STUDIO_UPSTREAM_VIDEO_MODEL_MAP));
  if (c.type === 'gemini') return identity(GOOGLE_SYNC_MODEL_IDS);
  if (c.type === 'sudashui' || /^https?:\/\/(?:[^/]+\.)?sudashuiapi\.com(?=[:/]|$)/i.test(c.baseUrl)) return new Map();
  return undefined;
}

function parseChannelMapping(raw: string): Record<string, string> {
  const mapping = JSON.parse(raw || '{}');
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)
    || Object.values(mapping).some(value => typeof value !== 'string')) {
    throw new CatalogConfigurationError('渠道模型关联格式无效，未清理配置');
  }
  return mapping;
}

function loadRoutes(sqlite: Database.Database) {
  const row = sqlite.prepare('SELECT value FROM settings WHERE key=?').get(CONFIG) as { value: string } | undefined;
  const specs: ModelSpecification[] = JSON.parse(row?.value || '[]');
  if (!Array.isArray(specs) || specs.some(spec => !Array.isArray(spec?.routes))) {
    throw new CatalogConfigurationError('模型规格配置无效，未清理渠道关联');
  }
  return specs;
}

function supportsPair(channel: Channel, bindings: Map<string, string>, id: string, upstream: string) {
  const expected = bindings.get(id);
  if (expected === undefined) return false;
  if (expected === upstream) return true;
  if (channel.type === 'hmstudio') return expected === getHmStudioUpstreamVideoModel(upstream);
  return isAsyncVideoChannel(channel) && expected === VX_LE_SEEDANCE_MODEL && upstream === LEGACY_VX_LE_SEEDANCE_MODEL;
}

export function getChannelVideoProtocol(channel: ChannelBindings): ChannelVideoProtocol | undefined {
  if (channel.type === 'snumom') return 'snumom';
  if (channel.type === 'wanfeng') return 'wanfeng';
  if (channel.type === 'yinhe') return 'yinhe';
  if (isAsyncVideoChannel(channel)) return 'async-video';
  if (isMegabyChannel(channel)) return 'megaby';
  if (isMjNewApiChannel(channel)) return 'mjnewapi';
  if (isNewTokenChannel(channel) && /^https:\/\/newtoken\.club(?:\/v1)?\/?$/i.test(channel.baseUrl)) return 'newtoken';
  if (isWxHaidiYueChannel(channel)) return 'wxhaidiyue';
  if (isLongxiaChannel(channel)) return 'longxia';
  if (isMiaowuChannel(channel)) return 'miaowu';
  if (channel.type === 'sudashui' || /^https?:\/\/(?:[^/]+\.)?sudashuiapi\.com(?=[:/]|$)/i.test(channel.baseUrl)) return 'sudashui';
  if (isHayaChannel(channel)) return 'haya';
  if (isJulunChannel(channel)) return 'julun';
}

export function channelCatalogBindings(sqlite: Database.Database, channel: ChannelBindings) {
  const bindings = dedicatedBindings(sqlite, channel);
  if (!bindings) return undefined;
  const mapping = parseChannelMapping(channel.modelMapping);
  if (['openai', 'custom'].includes(channel.type) && isPidoiImageChannel(channel) && !isDedicatedPidoiImageChannel(channel)) {
    // The dedicated image channel shares this host. Only accept a saved video
    // route with the same channel, public ID and explicitly mapped upstream ID.
    for (const spec of loadRoutes(sqlite)) {
      if (spec.kind !== 'video' || !spec.modelId || spec.modelId === '*' || isRetiredVideoModel(spec.modelId)) continue;
      const upstream = mapping[spec.modelId];
      if (!upstream || upstream === '*' || isRetiredVideoModel(upstream)) continue;
      if (spec.routes.some(route => route.channelId === channel.id
        && route.executionModel === spec.modelId && route.upstreamModel === upstream)) {
        bindings.set(spec.modelId, upstream);
      }
    }
    return bindings;
  }
  const protocol = getChannelVideoProtocol(channel);
  if (channel.type === 'funai') {
    for (const spec of loadRoutes(sqlite)) for (const route of spec.routes) {
      if (route.channelId === channel.id && route.id.startsWith(FUNAI_MODEL_ROUTE_PREFIX)
        && route.funai && route.executionModel === spec.modelId && mapping[spec.modelId] === route.upstreamModel
        && !spec.modelId.startsWith(FUNAI_MODEL_PREFIX)) bindings.set(spec.modelId, route.upstreamModel);
    }
  }
  if (channel.type === 'huss') {
    const known = hussConfigurationCatalog();
    for (const spec of loadRoutes(sqlite)) for (const route of spec.routes) {
      if (route.channelId === channel.id && (route.id.startsWith(HUSS_CONFIGURATION_PREFIX)
        || route.id.startsWith('huss-' + channel.id + '-') && route.huss?.protocol === 'unified-v1')
        && route.executionModel === spec.modelId && mapping[spec.modelId] === route.upstreamModel
        && !bbHssKkManaged(sqlite, spec.modelId)
        && (spec.kind==='video'&&route.huss?.protocol==='unified-v1'||known.some(e=>e.id===route.upstreamModel&&e.kind===spec.kind))) bindings.set(spec.modelId,route.upstreamModel);
    }
  }
  if (channel.type === 'hmstudio') {
    for (const spec of loadRoutes(sqlite)) {
      for (const route of spec.routes) {
        if (route.channelId === channel.id && route.id.startsWith(HM_STUDIO_MODEL_ROUTE_PREFIX)
          && spec.modelId === route.executionModel && mapping[spec.modelId] === route.upstreamModel
          && !bindings.has(spec.modelId)) {
          bindings.set(spec.modelId, route.upstreamModel);
        }
      }
    }
  }
  if (protocol) {
    for (const spec of loadRoutes(sqlite)) {
      for (const route of spec.routes) {
        if ((spec.kind === 'video' || protocol === 'snumom' && spec.kind === 'image' && snumomImageLimits(route.upstreamModel)) && route.channelId === channel.id && route.id.startsWith(channelVideoProtocols[protocol].prefix)
          && spec.modelId === route.executionModel && mapping[spec.modelId] === route.upstreamModel
          && (!isRetiredVideoModel(spec.modelId) && !isRetiredVideoModel(route.upstreamModel)
            || isSnumomReconnectChannel(channel) && spec.routes.length === 1 && !spec.aliases.length && isReconnectedSnumomRoute(spec.modelId, route))
          && !bindings.has(spec.modelId)) {
          bindings.set(spec.modelId, route.upstreamModel);
        }
      }
    }
  }
  for (const [id, upstream] of Object.entries(mapping)) {
    if (!id || id === '*' || !upstream || upstream === '*' || isRetiredVideoModel(id) || bindings.has(id)) continue;
    // A separately named custom alias is an explicit mapping, unlike old auto-imported IDs.
    if (isAsyncVideoChannel(channel) && id !== upstream && id !== asyncVideoPublicModelId(channel.id, upstream)) bindings.set(id, upstream);
    if (channel.type === 'hmstudio' && id !== upstream) bindings.set(id, upstream);
    if (channel.type === 'gemini') bindings.set(id, upstream);
  }
  return bindings;
}

export function allowsStandardChannelModelConfiguration(sqlite: Database.Database, channel: ChannelBindings) {
  return ['openai', 'custom'].includes(channel.type)
    && !isSiYueTianVideoHost(channel.baseUrl) && !isZonghengChannel(channel)
    && channelCatalogBindings(sqlite, channel) === undefined;
}

export function allowsChannelModelConfigurationRoute(sqlite: Database.Database, channel: ChannelBindings, routeId: string) {
  if (routeId.startsWith(FUNAI_MODEL_ROUTE_PREFIX) || channel.type === 'funai') {
    return channel.type === 'funai' && routeId.startsWith(FUNAI_MODEL_ROUTE_PREFIX);
  }
  if (channel.type === 'huss') return routeId.startsWith(HUSS_CONFIGURATION_PREFIX) || routeId.startsWith('huss-' + channel.id + '-');
  if (channel.type === 'apipath') return routeId.startsWith('admin-channel-model-apipath-') || routeId.startsWith('apipath-' + channel.id + '-');
  if (channel.type === 'image2pro') return routeId.startsWith('admin-channel-model-image2pro-') || routeId.startsWith('image2pro-' + channel.id + '-');
  if (channel.type === 'muye') return routeId.startsWith('admin-channel-model-muye-') || routeId.startsWith('muye-' + channel.id + '-');
  if (channel.type === 'pokoo') return routeId.startsWith('admin-channel-model-pokoo-') || routeId.startsWith('pokoo-' + channel.id + '-');
  if (channel.type === 'maxforai') return routeId.startsWith('admin-channel-model-maxforai-') || routeId.startsWith('maxforai-' + channel.id + '-');
  if (channel.type === 'xdeal') return routeId.startsWith('admin-channel-model-xdeal-') || routeId.startsWith('xdeal-' + channel.id + '-');
  if (channel.type === 'hmstudio') return routeId.startsWith(HM_STUDIO_MODEL_ROUTE_PREFIX);
  if (channel.type === 'yinhe' && routeId.startsWith('yinhe-' + channel.id + '-')) return true;
  const expected = (Object.keys(channelVideoProtocols) as ChannelVideoProtocol[])
    .find(protocol => routeId.startsWith(channelVideoProtocols[protocol].prefix));
  return expected ? getChannelVideoProtocol(channel) === expected : allowsStandardChannelModelConfiguration(sqlite, channel);
}

/** Keep the saved products and original task references. Only detach catalog associations and invalid routes. */
export function pruneChannelCatalogBindings(sqlite: Database.Database, channel: Channel): string[] {
  if (isSiYueTianVideoHost(channel.baseUrl) || isZonghengChannel(channel)) return [];
  return sqlite.transaction(() => {
    const supported: string[] = JSON.parse(channel.supportedModels || '[]');
    const mapping = parseChannelMapping(channel.modelMapping);
    if (!Array.isArray(supported) || supported.some(id => typeof id !== 'string')) {
      throw new CatalogConfigurationError('渠道模型关联格式无效，未清理配置');
    }
    const approved = channelCatalogBindings(sqlite, channel);
    const specs = loadRoutes(sqlite);
    const routes = specs.flatMap(spec => spec.routes.filter(route => route.channelId === channel.id));
    const restored = isSnumomReconnectChannel(channel) ? reconnectedSnumomModels(sqlite) : new Set<string>();
    const retainedRoutes = routes.filter(route => (!isRetiredVideoModel(route.executionModel) && !isRetiredVideoModel(route.upstreamModel)
      || restored.has(route.executionModel) && isReconnectedSnumomRoute(route.executionModel, route))
      && (!approved || supportsPair(channel, approved, route.executionModel, route.upstreamModel)
        || (isFunAiChannel(channel) && approved.has(route.executionModel))));
    const approvedRouteIds = new Set(retainedRoutes.map(route => route.executionModel));
    const keepMapping = (id: string) => (!isRetiredVideoModel(id) && !isRetiredVideoModel(mapping[id]) || restored.has(id) && mapping[id] === id)
      // Preserve the operator's Muse setting without authorizing an unverified route.
      // Direct submissions still reject a mismatched ID before charging.
      && (approved ? supportsPair(channel, approved, id, mapping[id])
        || (isFunAiChannel(channel) && approved.has(id) && Boolean(mapping[id]?.trim()) && mapping[id].trim() !== '*'
          && retainedRoutes.some(route => route.executionModel === id && route.upstreamModel === mapping[id]))
        || (channel.type === 'snumom' && id === SNUMOM_MUSE_MODEL && approved.has(id)
          && Boolean(mapping[id]?.trim()) && mapping[id].trim() !== '*')
        : id !== '*' && Boolean(mapping[id]?.trim() && mapping[id].trim() !== '*'));
    const keepSupported = (id: string) => (!isRetiredVideoModel(id) || restored.has(id))
      && (approvedRouteIds.has(id) || (approved
        ? approved.has(id) && (!Object.hasOwn(mapping, id) || keepMapping(id))
        : id === '*' || keepMapping(id)));
    const removedSupported = supported.filter(id => !keepSupported(id));
    const removedMapping = Object.fromEntries(Object.entries(mapping).filter(([id]) => !keepMapping(id)));
    const removed = [...new Set([...removedSupported, ...Object.keys(removedMapping)])];
    const rejectedRoutes = new Set(routes.filter(route => !retainedRoutes.includes(route)));
    if (!removed.length && !rejectedRoutes.size) return [];
    const key = 'removed_catalog_bindings_' + channel.id;
    const previous = sqlite.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined;
    const archive = JSON.parse(previous?.value || '[]');
    archive.push({ supportedModels: removedSupported, modelMapping: removedMapping,
      routes: specs.flatMap(spec => spec.routes.filter(route => rejectedRoutes.has(route)).map(route => ({ modelId: spec.modelId, route }))) });
    if (previous) sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(archive), key);
    else sqlite.prepare("INSERT INTO settings(key,value,label) VALUES(?,?,'历史渠道关联归档')").run(key, JSON.stringify(archive));
    sqlite.prepare("UPDATE channels SET supported_models=?,model_mapping=?,updated_at=datetime('now') WHERE id=?")
      .run(JSON.stringify(supported.filter(keepSupported)), JSON.stringify(Object.fromEntries(Object.entries(mapping).filter(([id]) => keepMapping(id)))), channel.id);
    if (rejectedRoutes.size) {
      for (const spec of specs) spec.routes = spec.routes.filter(route => !rejectedRoutes.has(route));
      sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(specs), CONFIG);
    }
    return [...new Set([...removed, ...[...rejectedRoutes].map(route => route.executionModel)])];
  })();
}

export function pruneAllChannelCatalogBindings(sqlite: Database.Database) {
  const channels = sqlite.prepare(`SELECT id,name,type,base_url AS baseUrl,
    supported_models AS supportedModels,model_mapping AS modelMapping FROM channels`).all() as Channel[];
  for (const channel of channels) {
    try {
      const removed = pruneChannelCatalogBindings(sqlite, channel);
      if (removed.length) console.info(`[渠道目录] #${channel.id} 已归档并解除 ${removed.length} 个旧型号关联`);
    } catch (error) {
      if (!(error instanceof CatalogConfigurationError) && !(error instanceof SyntaxError)) throw error;
      console.warn(`[渠道目录] #${channel.id} 配置格式无效，跳过清理并保留原配置`);
    }
  }
}
