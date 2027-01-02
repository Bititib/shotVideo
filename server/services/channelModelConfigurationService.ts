import { FUNAI_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { FUNAI_MODEL_PREFIX, validateFunAiConfiguration } from '../../shared/funAi.js';
import { buildFunAiImageRequest, buildFunAiVideoPayload } from './funAiAdapter.js';
import { MUYE_MODEL_ROUTE_PREFIX } from '../../shared/muye.js';
import { buildMuyeRequest, muyeCatalog } from './muyeAdapter.js';
import { snumomImageLimits, validateSnumomImage, snumomImagePayload } from '../../shared/snumomImage.js';
import { migrateImage2proIdentity } from './image2proModelIdentity.js';
import { image2proUpstreamPricing } from './image2proUpstreamPricing.js';
import { HUSS_CONFIGURATION_PREFIX, validateHussConfiguration } from '../../shared/hussConfiguration.js';
import { buildHussVideoRequest } from './hussVideoAdapter.js';
import { buildHussImageRequest } from './hussImageAdapter.js';
import { hussAuthorizedCatalog } from './hussModelConfiguration.js';
import { listApipathCatalog, manualApipathEntry, apipathAuthorizedCatalog, validateApipathDraft, bindApipathCatalogEntry, previewApipathRequest, type ApipathCatalogEntry } from './apipathModelConfiguration.js';
import { apipathKeys } from './apipathKeyService.js';
import { buildSnumomWanPayload } from './snumomWanAdapter.js';
import { validateSnumomConfiguration } from '../../shared/snumomConfiguration.js';
import { enrichImage2proCatalog } from './image2proPublicCapabilities.js';
import { image2proModels } from './image2proAdapter.js';
import { image2proLimits, image2proMediaSupported, image2proImageOptions, validImage2proRatio, validImage2proResolution } from './image2proCapabilities.js';
import { image2proImagePath, buildImage2proVideoPayload, buildImage2proImagePayload } from './image2proPayload.js';
import { wanfengVideoCatalog } from './wanfengCatalogService.js';
import { allowsDuration } from '../../shared/modelRouting.js';
import { buildWanfengVideoPayload } from './wanfengVideoAdapter.js';
import { yinheCatalog, yinheInputLimits } from './yinheCatalogService.js';
import { POKOO_MODEL_ROUTE_PREFIX, pokooKnownModelLimits } from '../../shared/pokoo.js';
import { buildPokooImagePayload, buildPokooVideoPayload, pokooCatalog } from './pokooAdapter.js';
import { MAXFORAI_MODEL_ROUTE_PREFIX, maxforaiDefaultLimits } from '../../shared/maxforai.js';
import { buildMaxforaiImagePayload, buildMaxforaiVideoPayload, maxforaiCatalog } from './maxforaiAdapter.js';
import { XDEAL_MODEL_ROUTE_PREFIX, xdealKnownModelLimits } from '../../shared/xdeal.js';
import { buildXdealImagePayload, buildXdealVideoPayload, xdealCatalog } from './xdealAdapter.js';
import { ARUNOS_GPT63_ASTRA_REFERENCE_PRICING, arunosDefaultModelConfig, isArunosGpt63AstraModel, validateArunosModelConfig } from '../../shared/arunos.js';
import { arunosCatalog } from './arunosAdapter.js';
import { deleteArunosModelConfig, resolveArunosModelConfig, saveArunosModelConfig } from './arunosModelConfigService.js';
import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { APIPATH_MANUAL_ROUTE_PREFIX, channelVideoProtocols, CHANNEL_MODEL_ROUTE_PREFIX, HM_STUDIO_MODEL_ROUTE_PREFIX, STANDARD_CHANNEL_IMAGE_RATIOS, STANDARD_CHANNEL_VIDEO_RATIOS,
  type ChannelModelCatalogEntry, type ChannelModelConfigurations, type ChannelModelDraft, type ChannelModelRequestPreview,
  type ChannelVideoProtocol } from '../../shared/channelModelConfiguration.js';
import { buildHmStudioVideoPayload } from './hmStudioAdapter.js';
import { LEGACY_VX_LE_SEEDANCE_MODEL, VX_LE_SEEDANCE_MODEL } from '../../shared/asyncVideo.js';
import { megabyVideoLimits, MEGABY_VIDEO_MODELS } from '../../shared/megabyVideo.js';
import { routingMismatches, type ModelRoute } from '../../shared/modelRouting.js';
import type { V6kRequestSample } from '../../shared/v6kModelConfiguration.js';
import { isRetiredVideoModel, isSnumomReconnectChannel, RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { reconnectedSnumomModels } from './snumomReconnectedModels.js';
import { isSupportedChannelType } from '../../shared/channelTypes.js';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { allowsChannelModelConfigurationRoute, allowsStandardChannelModelConfiguration, channelCatalogBindings, getChannelVideoProtocol } from './channelCatalogBindings.js';
import { fetchAsyncVideoModels, buildAsyncVideoPayload } from './asyncVideoAdapter.js';
import { buildMjNewApiVideoPayload } from './mjNewApiAdapter.js';
import { buildNewTokenVideoPayload, NEWTOKEN_SEEDANCE_PROTOCOL_MODEL } from './newTokenAdapter.js';
import { buildMegabyVideoPayload, fetchMegabyAuthorizedModels } from './megabyVideoAdapter.js';
import { buildWxHaidiYueVideoPayload } from './wxHaidiYueAdapter.js';
import { buildLongxiaVideoPayload } from './longxiaVideoAdapter.js';
import { buildMiaowuVideoPayload } from './miaowuVideoAdapter.js';
import { buildSudaShuiVideoPayload } from './sudaShuiAdapter.js';
import { buildJulunMinimaxH3Payload } from './julunMinimaxAdapter.js';
import { imageSize, standardVideoFormFields } from './specificationAdapters.js';
import { AdminService } from './adminService.js';
import { isChannelSyncDescription } from './publicModelMetadataService.js';
import { setChannelDetached, restoreExplicitAddition, panelOwnership, checkModelIdle, customModelIds, manualModels, markManualModel, removeBindings } from './channelModelLifecycle.js';
import { detachModelRoutes, getModelSpecifications, saveModelSpecification, validateLimits } from './modelRoutingService.js';
import { existingModelLimits } from './modelInputPresets.js';
import { rememberPublicModelNames, resolvePublicModelId, validatePublicModelName } from './publicModelNameService.js';
import { diagnosticJson, responseDiagnostic, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

type Channel = typeof channels.$inferSelect;
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const modelIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/;

function getChannel(id: number) {
  const channel = db.select().from(channels).where(eq(channels.id, id)).get();
  if (!channel) throw fail('渠道不存在', 404);
  return channel;
}

function readConfiguration(channel: Channel) {
  const specs = getModelSpecifications();
  const savedModels = new Map(db.select().from(models).all().map(model => [model.modelId, model]));
  const supported = JSON.parse(channel.supportedModels || '[]') as string[];
  const mapping = JSON.parse(channel.modelMapping || '{}') as Record<string, string>;
  const linkedSpecs = specs.filter(spec => spec.routes.some(route => route.channelId === channel.id));
  const ids = new Set([...supported, ...Object.keys(mapping), ...linkedSpecs.map(spec => spec.modelId)]);
  const protocol = getChannelVideoProtocol(channel);
  const canAdd = Boolean(channel.type === 'funai' || channel.type === 'huss' || channel.type === 'apipath' || channel.type === 'image2pro' || channel.type === 'muye' || channel.type === 'pokoo' || channel.type === 'maxforai' || channel.type === 'xdeal' || channel.type === 'arunos' || channel.type === 'hmstudio' || protocol || allowsStandardChannelModelConfiguration(sqlite, channel));
  const restored = isSnumomReconnectChannel(channel) ? reconnectedSnumomModels(sqlite) : new Set<string>();
  const panel = panelOwnership(channel,specs);
  const manual = manualModels();
  const custom = customModelIds(specs);
  const links = new Map<string, Set<number>>();
  function link(id: string, channelId: number) {
    if (!ids.has(id)) return;
    if (!links.has(id)) links.set(id, new Set());
    links.get(id)!.add(channelId);
  }
  for (const spec of specs) for (const route of spec.routes) link(spec.modelId, route.channelId);
  for (const other of db.select({id:channels.id, supported:channels.supportedModels, mapping:channels.modelMapping}).from(channels).all()) {
    for (const id of [...JSON.parse(other.supported || '[]'), ...Object.keys(JSON.parse(other.mapping || '{}'))]) link(id, other.id);
  }
  const rows = [...ids].filter(id => id !== '*' && (!isRetiredVideoModel(id) || restored.has(id))).map(modelId => {
    const model = savedModels.get(modelId);
    const spec = linkedSpecs.find(row => row.modelId === modelId);
    const routes = spec?.routes.filter(route => route.channelId === channel.id) ?? [];
    const capabilities: string[] = JSON.parse(model?.capabilities || '[]');
    const kind = capabilities.includes('video') ? 'video' : capabilities.some(capability => ['image', 'image_gen'].includes(capability)) ? 'image' : null;
    const editable = Boolean((['image2pro', 'maxforai', 'arunos'].includes(channel.type) && model?.provider === channel.type || canAdd && !protocol && !['funai', 'huss', 'apipath', 'image2pro', 'muye', 'pokoo', 'maxforai', 'xdeal', 'arunos', 'hmstudio'].includes(channel.type) && model) && capabilities.includes('text') && !spec && typeof mapping[modelId] === 'string') || Boolean(canAdd && model && spec?.routes.length === 1 && (routes[0]?.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX) || channel.type === 'huss' && routes[0]?.id.startsWith('huss-' + channel.id + '-') || channel.type === 'apipath' && routes[0]?.id.startsWith('apipath-' + channel.id + '-') || channel.type === 'image2pro' && routes[0]?.id.startsWith('image2pro-' + channel.id + '-') || channel.type === 'muye' && routes[0]?.id.startsWith('muye-' + channel.id + '-') || channel.type === 'pokoo' && routes[0]?.id.startsWith('pokoo-' + channel.id + '-') || channel.type === 'maxforai' && routes[0]?.id.startsWith('maxforai-' + channel.id + '-') || channel.type === 'xdeal' && routes[0]?.id.startsWith('xdeal-' + channel.id + '-') || channel.type === 'yinhe' && routes[0]?.id.startsWith('yinhe-' + channel.id + '-'))
      && routes[0].executionModel === modelId && allowsChannelModelConfigurationRoute(sqlite, channel, routes[0].id));
    // Before the ownership registry, text drafts had a mapping but no route.
    // Exclude catalog-generated descriptions and MaxForAI's dual-capability imports.
    const legacyText = editable && model?.provider === channel.type && !spec && capabilities.includes('text')
      && Object.hasOwn(mapping,modelId) && Boolean(mapping[modelId]?.trim()) && mapping[modelId] !== '*'
      && (channel.type === 'maxforai' ? capabilities.length === 1
        : channel.type === 'image2pro' ? !model.description?.startsWith('Image2Pro Chat Completions')
        : ['openai','custom'].includes(channel.type) && !isChannelSyncDescription(model.description)
          && (mapping[modelId] !== modelId || !model.description?.trim() || capabilities.includes('image')));
    return {
      modelId, displayName: model?.displayName || modelId,
      ...(model && (panel ? panel.provider === model.provider && panel.ids.has(modelId) : manual.get(modelId) === model.id || custom.has(modelId) || legacyText)
        ? {custom:true, linkedChannelCount:links.get(modelId)?.size} : {}),
      upstreamModel: [...new Set(routes.map(route => route.upstreamModel))].join('、')
        || (Object.hasOwn(mapping, modelId) ? mapping[modelId] : modelId),
      capabilities, enabled: model?.isActive === 1 && spec?.enabled !== false && (!routes.length || routes.some(route => route.enabled)),
      limits: spec?.limits ?? (kind ? existingModelLimits(modelId, kind) : null), editable,
      specificationEnabled: spec?.enabled, routeEnabled: routes.length === 1 ? routes[0].enabled : undefined,
      ...(routes[0]?.id.startsWith(APIPATH_MANUAL_ROUTE_PREFIX) ? { apipathManual: true } : {}),
      ...(routes[0]?.snumom ? { snumom: routes[0].snumom } : {}),
      ...(routes[0]?.funai ? { funai: routes[0].funai } : {}),
      ...(channel.type === 'arunos' ? { arunos: resolveArunosModelConfig(channel.id, modelId, Object.hasOwn(mapping, modelId) ? mapping[modelId] : modelId) } : {}),
    };
  });
  const version = createHash('sha256').update(JSON.stringify([
    channel.id, channel.updatedAt, channel.baseUrl, channel.type, supported, mapping, rows, linkedSpecs,
    rows.map(row => [savedModels.get(row.modelId)?.id, [...(links.get(row.modelId) ?? [])]]),
    ...(channel.type === 'apipath' ? [apipathKeys(channel.id).map(k=>[k.id,k.status,k.supportedModels])] : []),
  ])).digest('hex');
  const canSync = isSupportedChannelType(channel.type);
  const result: ChannelModelConfigurations = { models: rows, version, canAdd, canSync };
  if (protocol) result.protocol = protocol;
  if (channel.type === 'image2pro') result.image2pro = true;
  if (channel.type === 'apipath') result.apipath = true;
  if (channel.type === 'huss') result.huss = true;
  if (channel.type === 'muye') result.muye = true;
  if (channel.type === 'pokoo') result.pokoo = true;
  if (channel.type === 'maxforai') result.maxforai = true;
  if (channel.type === 'xdeal') result.xdeal = true;
  if (channel.type === 'arunos') result.arunos = true;
  if (channel.type === 'hmstudio') result.hmstudio = true;
  if (channel.type === 'funai') result.funai = true;
  if (!canAdd) result.addUnavailableReason = canSync
    ? '此渠道尚未开放后台新增型号。可同步和查看已接入的型号。'
    : '当前版本未接入此渠道类型的生成协议。可以查看已有配置。';
  return { result, specs, savedModels, supported, mapping };
}

export function withPanelActions<T extends {modelId:string}>(channelId:number, value:T | T[]) {
  const {models:rows,version} = listChannelModelConfigurations(channelId);
  const eligible = new Map(rows.filter(r=>r.custom).map(r=>[r.modelId,r.linkedChannelCount]));
  const decorate = (row:T) => eligible.has(row.modelId)
    ? {...row, removal:{version, count:eligible.get(row.modelId)}} : row;
  return Array.isArray(value) ? value.map(decorate) : decorate(value);
}

export function removeChannelModelConfiguration(channelId: number, modelId: string, action: 'detach' | 'delete', version: string) {
  if (!modelId || typeof modelId !== 'string' || !['detach','delete'].includes(action)) throw fail('请选择模型和操作');
  return sqlite.transaction(() => {
    const current = readConfiguration(getChannel(channelId));
    if (current.result.version !== version) throw fail('模型配置已变化，请重新打开后操作', 409);
    const model = current.savedModels.get(modelId);
    if (!model || !current.result.models.some(row => row.modelId === modelId && row.custom)) {
      throw fail('仅支持操作本渠道关联的自定义模型', 409);
    }
    if (action === 'delete') {
      if (getChannel(channelId).type === 'arunos') deleteArunosModelConfig(channelId, modelId);
      AdminService.deleteModel(model.id);
    } else {
      const spec = current.specs.find(s => s.modelId === modelId);
      checkModelIdle(modelId, spec?.aliases ?? []);
      if (current.specs.some(s => s.modelId !== modelId && s.routes.some(r =>
        r.channelId === channelId && r.executionModel === modelId))) {
        throw fail('当前渠道仍有其他规格使用此模型，请先解除对应引用', 409);
      }
      if (!panelOwnership(getChannel(channelId), current.specs)) setChannelDetached(channelId,modelId,true);
      const linked = removeBindings(modelId, channelId);
      const routed = detachModelRoutes(modelId, channelId);
      if (getChannel(channelId).type === 'arunos') deleteArunosModelConfig(channelId, modelId);
      if (!linked && !routed) db.update(models).set({isActive:0}).where(eq(models.id, model.id)).run();
      markManualModel(modelId, model.id);
    }
    return readConfiguration(getChannel(channelId)).result;
  }).immediate();
}

export function listChannelModelConfigurations(channelId: number) {
  return readConfiguration(getChannel(channelId)).result;
}

async function fetchCatalog(channel: Channel): Promise<ChannelModelCatalogEntry[]> {
  if (channel.type === 'apipath') return apipathAuthorizedCatalog(channel);
  if (!channel.apiKey.trim()) throw fail('请先在渠道配置中保存 API Key', 409);
  if (channel.type === 'huss') {
    return hussAuthorizedCatalog(channel);
  }
  if (channel.type === 'muye') {
    try { return await muyeCatalog(channel); }
    catch (error) { throw fail((error as Error).message, 502); }
  }
  if (channel.type === 'pokoo') {
    try {
      const rows = await pokooCatalog(channel);
      return rows.map(row => ({
        id: row.id,
        kind: row.category,
        limits: pokooKnownModelLimits(row.id, row.category),
      }));
    } catch (error) {
      throw fail((error as Error).message, 502);
    }
  }
  if (channel.type === 'maxforai') {
    try {
      const rows = await maxforaiCatalog(channel);
      return rows.map(row => ({
        id: row.id,
        kind: row.category,
        ...(row.category === 'text' ? {} : { limits: maxforaiDefaultLimits(row.category) }),
      }));
    } catch (error) {
      throw fail((error as Error).message, 502);
    }
  }
  if (channel.type === 'xdeal') {
    try {
      const rows = await xdealCatalog(channel);
      return rows.map(row => ({
        id: row.id,
        kind: row.category,
        limits: xdealKnownModelLimits(row.id),
      }));
    } catch (error) {
      throw fail((error as Error).message, 502);
    }
  }
  if (channel.type === 'arunos') {
    try {
      const rows = await arunosCatalog(channel);
      return rows.map(row => ({
        id: row.id,
        kind: 'text' as const,
        arunos: arunosDefaultModelConfig(row.id, { maxOutputTokens: row.maxOutputTokens }),
        ...(isArunosGpt63AstraModel(row.id) ? {
          upstreamPricing: {
            textToImage: null,
            imageToImage: null,
            textPerRequest: null,
            note: `官方参考价（每百万 tokens）：输入 ¥${ARUNOS_GPT63_ASTRA_REFERENCE_PRICING.inputCnyPerMillion.toFixed(2)} / 缓存命中 ¥${ARUNOS_GPT63_ASTRA_REFERENCE_PRICING.cachedInputCnyPerMillion.toFixed(2)} / 输出 ¥${ARUNOS_GPT63_ASTRA_REFERENCE_PRICING.outputCnyPerMillion.toFixed(2)}（输入+输出+缓存 > 272,000 同价）；上下文 1,050,000 / 最大输出 128,000`,
            unit: 'CNY / 百万 tokens',
            checkedAt: ARUNOS_GPT63_ASTRA_REFERENCE_PRICING.checkedAt,
            source: ARUNOS_GPT63_ASTRA_REFERENCE_PRICING.source,
          },
        } : {}),
      }));
    } catch (error) {
      throw fail((error as Error).message, 502);
    }
  }
  const protocol = getChannelVideoProtocol(channel);
  if (channel.type === 'image2pro') return (await image2proModels(channel))
    .filter(m => m.metadata.type === 'text' || image2proMediaSupported(m))
    .map(m => ({ id: m.id, kind: m.metadata.type, ...(m.metadata.type === 'text' ? {} : { limits: image2proLimits(m), ...(m.metadata.type === 'image' ? {imageOptions:image2proImageOptions(m),upstreamPricing:image2proUpstreamPricing(m.metadata)} : {}) }) }));
  if (protocol === 'wanfeng') return wanfengVideoCatalog();
  if (protocol === 'yinhe') {
    try {
      const rows = await yinheCatalog(channel);
      return rows
        .filter((row: any) => row?.availability?.enabled !== false)
        .map((row: any) => {
          let limits: ChannelModelCatalogEntry['limits'];
          try { limits = yinheInputLimits(row.id, row.capabilities); } catch { limits = undefined; }
          return { id: row.id, kind: 'video' as const, ...(limits ? { limits } : {}) };
        });
    } catch (error) {
      throw fail((error as Error).message, 502);
    }
  }
  if (protocol === 'async-video' || protocol === 'megaby') {
    try {
      if (protocol === 'megaby') return (await fetchMegabyAuthorizedModels(channel))
        .filter(id => !(MEGABY_VIDEO_MODELS as readonly string[]).includes(id))
        .map(id => ({ id, limits: megabyVideoLimits() }));
      const entries = await fetchAsyncVideoModels(channel);
      return entries.filter(({ name }) => ![VX_LE_SEEDANCE_MODEL, LEGACY_VX_LE_SEEDANCE_MODEL].includes(name))
        .map(({ name, limits }) => ({ id: name, limits }));
    } catch (error) {
      throw fail(error instanceof TypeError ? transportDiagnostic(channelVideoProtocols[protocol].label, '读取模型授权目录', error, channel.apiKey)
        : (error as Error).message, 502);
    }
  }
  const url = channel.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '') + '/v1/models';
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: 'Bearer ' + channel.apiKey, 'Cache-Control': 'no-cache' },
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
  } catch (error) { throw fail(transportDiagnostic(channel.type, '读取模型授权目录', error, channel.apiKey), 502); }
  if (!response.ok) throw fail(await responseDiagnostic(channel.type, '读取模型授权目录', response, channel.apiKey), 502);
  const payload = await diagnosticJson(channel.type, '读取模型授权目录', response, channel.apiKey);
  if (payload?.error) throw fail(upstreamDiagnostic(channel.type, '读取模型授权目录', payload, channel.apiKey, response.status), 502);
  const entries = Array.isArray(payload) ? payload : payload?.data ?? payload?.models;
  if (!Array.isArray(entries)) throw fail('上游未返回可识别的授权模型目录', 502);
  if (protocol === 'snumom') {
    const items = new Map<string,ChannelModelCatalogEntry>();
    for (const row of entries) {
      const id = typeof row === 'string' ? row : row?.id ?? row?.model ?? row?.model_id;
      if (typeof id !== 'string' || !id.trim()) continue;
      const limits = snumomImageLimits(id);
      if (limits) items.set(id,{id,kind:'image',limits});
      else if (!['chat','text','image','embedding','tts','audio','speech'].includes(String(row?.type || row?.category || '').toLowerCase()))
        items.set(id,{id});
    }
    return [...items.values()].sort((a,b)=>a.id.localeCompare(b.id));
  }
  const compatible = protocol ? entries.filter((row: any) => !['chat', 'text', 'image', 'embedding', 'tts', 'audio', 'speech'].includes(
    String(row?.type || row?.category || '').toLowerCase())) : entries;
  return [...new Set<string>(compatible.map((row: any) => typeof row === 'string' ? row : row?.id ?? row?.model ?? row?.model_id)
    .filter((id: unknown): id is string => typeof id === 'string' && Boolean(id.trim())
      && (protocol !== 'newtoken' || /seedance/i.test(id))))].sort().map(id => ({ id }));
}

export async function listAuthorizedChannelModels(channelId: number) {
  const channel = getChannel(channelId);
  if (!['huss','image2pro','apipath','muye','pokoo','maxforai','xdeal','arunos'].includes(channel.type) && !getChannelVideoProtocol(channel) && !allowsStandardChannelModelConfiguration(sqlite, channel)) throw fail('请使用该渠道的专用同步或配置入口', 409);
  if (channel.type === 'apipath') return listApipathCatalog(channel);
  const catalog = await fetchCatalog(channel);
  return channel.type === 'image2pro' ? enrichImage2proCatalog(catalog) : catalog;
}

function validateDraft(draft: ChannelModelDraft, protocol?: ChannelVideoProtocol | 'funai', image2pro = false, reconnect = false, apipath = false, huss = false, pokoo = false, maxforai = false, xdeal = false, hmstudio = false, muye = false, arunos = false) {
  const allowText = image2pro || maxforai || arunos || (!protocol && !apipath && !huss && !muye && !pokoo && !xdeal && !hmstudio);
  if (arunos && draft?.kind !== 'text') {
    throw fail('Arunos 渠道当前仅接入文本/视觉对话模型（POST /v1/chat/completions）');
  }
  if (!draft || typeof draft.modelId !== 'string' || (!image2pro && !apipath && !huss && !muye && !pokoo && !maxforai && !xdeal && !arunos && !hmstudio && !(protocol==='snumom' && snumomImageLimits(draft.modelId)) && !modelIdPattern.test(draft.modelId))
    || typeof draft.displayName !== 'string' || !draft.displayName.trim() || draft.displayName.length > 120
    || typeof draft.upstreamModel !== 'string' || !draft.upstreamModel.trim()
    || draft.upstreamModel !== draft.upstreamModel.trim() || draft.upstreamModel.length > 160 || draft.upstreamModel === '*'
    || /[\x00-\x1f\x7f]/.test(draft.upstreamModel)
    || !(arunos ? ['text'] : allowText ? ['image', 'video', 'text'] : ['image', 'video']).includes(draft.kind)
    || [draft.specificationEnabled, draft.routeEnabled].some(value => value !== undefined && typeof value !== 'boolean')) {
    throw fail('请填写有效的本站模型 ID、名称和上游型号');
  }
  if (arunos && (!draft.modelId.trim() || draft.modelId !== draft.modelId.trim() || draft.modelId.length > 160 || /[\x00-\x1f\x7f*]/.test(draft.modelId) || Object.hasOwn(Object.prototype, draft.modelId))) {
    throw fail('请填写有效的本站模型 ID');
  }
  if (arunos && draft.arunos !== undefined) {
    try {
      draft.arunos = validateArunosModelConfig(draft.arunos);
    } catch (error: any) {
      throw fail(error.message);
    }
  }
  if (isRetiredVideoModel(draft.modelId) || isRetiredVideoModel(draft.upstreamModel)) {
    if (!reconnect || protocol !== 'snumom' || draft.modelId !== draft.upstreamModel) throw fail(RETIRED_VIDEO_MODEL_MESSAGE, 409);
    if (draft.snumom?.billingType !== 'per_second' || draft.snumom.referenceVideoBilling !== true)
      throw fail('重新接入此型号须按秒计费，并开启参考视频计费（音频不计费）');
  }
  if (image2pro && (!draft.modelId.trim() || draft.modelId !== draft.modelId.trim() || draft.modelId.length > 160 || ['*','__proto__','constructor','prototype'].includes(draft.modelId) || /[\x00-\x1f\x7f]/.test(draft.modelId))) throw fail('Image2Pro 本站模型 ID 无效');
  if (draft.funai !== undefined && protocol !== 'funai') throw fail('FunAI 协议只能用于 FunAI 渠道');
  if (allowText && draft.kind === 'text') return;
  validateLimits(draft.limits);
  if (protocol === 'funai') {
    if (draft.kind === 'text' || draft.snumom || draft.apipathManual || Object.hasOwn(Object.prototype, draft.modelId)
      || [draft.modelId, draft.displayName.trim()].some(value => value.toLowerCase().startsWith(FUNAI_MODEL_PREFIX))) {
      throw fail('请填写不带 funai- 渠道前缀的图片或视频模型 ID 和名称');
    }
    try { validateFunAiConfiguration(draft.upstreamModel, draft.kind, draft.funai, draft.limits); }
    catch (error: any) { throw fail(error.message); }
    return;
  }
  if (huss) {
    if (!draft.modelId.trim() || draft.modelId !== draft.modelId.trim() || draft.modelId.length > 160 || /[\x00-\x1f\x7f*]/.test(draft.modelId) || Object.hasOwn(Object.prototype,draft.modelId)) throw fail('请填写有效的本站模型 ID');
    return;
  }
  if (muye || pokoo || maxforai || xdeal || hmstudio) {
    if (!draft.modelId.trim() || draft.modelId !== draft.modelId.trim() || draft.modelId.length > 160 || /[\x00-\x1f\x7f*]/.test(draft.modelId) || Object.hasOwn(Object.prototype, draft.modelId)) {
      throw fail('请填写有效的本站模型 ID');
    }
    if (draft.limits.maxOutputs !== 1) throw fail(`${muye ? '牧野' : hmstudio ? 'HM Studio' : xdeal ? 'Xdeal' : maxforai ? 'MaxForAI' : 'Pokoo'} 每次生成一份图片或视频`);
    return;
  }
  if (apipath) {
    if (draft.kind === 'text' || !draft.modelId.trim() || draft.modelId !== draft.modelId.trim() || draft.modelId.length > 160 || /[\x00-\x1f\x7f*]/.test(draft.modelId) || Object.hasOwn(Object.prototype, draft.modelId) || draft.limits.maxOutputs !== 1) throw fail('Vx-魅影请填写有效的本站模型 ID，每次生成一份图片或视频');
    return;
  }
  if (image2pro) {
    if (draft.limits.maxOutputs !== 1 || draft.limits.qualities.length || draft.limits.outputsPerTask && draft.limits.outputsPerTask !== 1) throw fail('Image2Pro 当前入口每次输出一份，不支持质量档位');

    return;
  }
  const limits = draft.limits;
  if (protocol === 'snumom') {
    if (draft.kind === 'image') {
      if (draft.modelId !== draft.upstreamModel || draft.snumom) throw fail('图片请使用上游原始 ID，移除视频计费参数');
      try { validateSnumomImage(draft.upstreamModel,limits); } catch(error:any) { throw fail(error.message); }
      return;
    }
    if (snumomImageLimits(draft.upstreamModel)) throw fail('图片型号不能配置为视频');
    if (draft.kind !== 'video' || draft.modelId !== draft.upstreamModel) throw fail('snumom 视频型号请使用上游原始 ID，不添加渠道前缀');
    try { validateSnumomConfiguration(limits, draft.snumom); } catch(error:any) { throw fail(error.message); }
    if (isRetiredVideoModel(draft.modelId) && (limits.duration.min < 2 || limits.duration.max > 30
      || limits.duration.values.some(value => value < 2 || value > 30)
      || limits.maxImages > 10 || limits.maxVideos > 5 || limits.maxAudios > 5)) {
      throw fail('此型号仅支持 2–30 秒，最多 10 图、5 视频、5 音频');
    }
    return;
  }
  if (protocol && draft.kind !== 'video') throw fail('此协议只支持视频模型');
  if ((protocol !== 'wanfeng' && (limits.firstFrame || limits.lastFrame)) || ((!protocol || !channelVideoProtocols[protocol].multimedia) && (limits.maxVideos || limits.maxAudios))) {
    throw fail('此协议不支持所设置的音视频参考或独立首尾帧');
  }
  if (draft.kind === 'video') {
    const { min, max, step, values } = limits.duration;
    if (limits.maxOutputs !== 1 || limits.qualities.length || ![min, max, step, ...values].every(Number.isSafeInteger)) {
      throw fail('视频规格需要使用整数秒，每次输出一条');
    }
  }
  if (limits.maxReferences !== undefined && limits.maxReferences < limits.minImages) throw fail('素材合计上限不能小于最少参考图数');
  if (protocol === 'async-video' && (limits.resolutions.length !== 1 || limits.resolutions[0] !== 'default')) {
    throw fail('Vx-乐的输出分辨率由上游决定');
  }
  if (protocol === 'newtoken' && (limits.maxImages > 9 || limits.maxVideos > 3 || limits.maxAudios > 3)) {
    throw fail('NewToken Seedance 最多支持 9 图、3 视频、3 音频');
  }
  if (protocol && protocol !== 'newtoken') {
    if (!limits.ratios.every(ratio => /^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(ratio))) throw fail('请填写有效画幅');
    if (protocol === 'megaby') {
      const supported = megabyVideoLimits();
      if (limits.maxImages > supported.maxImages || limits.maxVideos > supported.maxVideos || limits.maxAudios > supported.maxAudios
        || limits.resolutions.some(resolution => !supported.resolutions.includes(resolution)) || limits.ratios.some(ratio => !supported.ratios.includes(ratio))
        || limits.duration.min < 4 || limits.duration.max > 15 || limits.duration.values.some(seconds => seconds < 4 || seconds > 15)) {
        throw fail('Megaby 支持 4–15 秒、720p/480p、16:9/9:16/1:1，最多 9 图、3 视频、3 音频');
      }
    }
    return;
  }
  const ratios: readonly string[] = protocol === 'newtoken' ? ['16:9', '9:16']
    : draft.kind === 'image' ? STANDARD_CHANNEL_IMAGE_RATIOS : STANDARD_CHANNEL_VIDEO_RATIOS;
  if (draft.limits.ratios.some(ratio => !ratios.includes(ratio))) throw fail('通用接口支持的比例为 ' + ratios.join('、'));
  if (draft.kind === 'image' && (draft.limits.resolutions.length !== 1 || draft.limits.resolutions[0] !== '1K')) {
    throw fail('通用图片接口仅支持 1K。其他分辨率需使用对应渠道的专用配置。');
  }
}

function validateWanfengDraft(draft: ChannelModelDraft, entry?: ChannelModelCatalogEntry) {
  if (!entry) throw fail('晚风当前公开目录未列出此型号，请重新读取。原映射和售价已保留。', 409);
  const supported = entry.limits;
  if (!supported || entry.unavailableReason) throw fail(entry.unavailableReason || '晚风未公布此型号的参数', 409);
  const limits = draft.limits, { duration } = limits;
  const seconds = duration.mode === 'options' ? duration.values : duration.mode === 'fixed' ? [duration.min]
    : Array.from({ length: Math.floor((duration.max - duration.min) / duration.step) + 1 }, (_, i) => duration.min + i * duration.step);
  if (!seconds.every(value => allowsDuration(supported.duration, value))
    || limits.minImages < supported.minImages || limits.maxImages > supported.maxImages
    || limits.maxVideos > supported.maxVideos || limits.maxAudios > supported.maxAudios
    || supported.maxReferences !== undefined && (limits.maxReferences ?? limits.maxImages + limits.maxVideos + limits.maxAudios) > supported.maxReferences
    || limits.firstFrame && !supported.firstFrame || limits.lastFrame && !supported.lastFrame
    || limits.resolutions.some(value => !supported.resolutions.includes(value)) || limits.ratios.some(value => !supported.ratios.includes(value))) {
    throw fail('配置超出晚风当前公布的时长、画幅、分辨率或素材限制，请读取并核对最新参数');
  }
}

export function previewChannelModelRequest(channelId: number, draft: ChannelModelDraft, sample: V6kRequestSample = {}): ChannelModelRequestPreview {
  const channel = getChannel(channelId), protocol = channel.type === 'funai' ? 'funai' : getChannelVideoProtocol(channel);
  if (!protocol && !allowsStandardChannelModelConfiguration(sqlite, channel)) throw fail('此渠道尚未开放后台新增型号', 409);
  validateDraft(draft, protocol, channel.type === 'image2pro', isSnumomReconnectChannel(channel));
  if (draft.kind === 'text') {
    return {
      method: 'POST',
      path: '/v1/chat/completions',
      body: { model: draft.upstreamModel, messages: [{ role: 'user', content: '请求体预览示例' }] },
    };
  }
  const { limits } = draft, rule = limits.duration;
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
  const seconds = sample.seconds ?? limits.defaultSeconds ?? (rule.mode === 'options' ? rule.values[0] : rule.min);
  const ratio = sample.ratio ?? limits.ratios[0], resolution = sample.resolution ?? limits.resolutions[0];
  const frames = protocol === 'snumom' || protocol === 'funai' || protocol === 'wanfeng';
  const firstFrame = frames ? sample.firstFrame ?? false : false, lastFrame = frames ? sample.lastFrame ?? false : false;
  const images = sample.images ?? (protocol === 'wanfeng' ? Math.max(0, limits.minImages - Number(firstFrame) - Number(lastFrame)) : protocol === 'funai' && firstFrame ? 0 : limits.minImages), videos = sample.videos ?? 0, audios = sample.audios ?? 0;
  if(typeof firstFrame!=='boolean'||typeof lastFrame!=='boolean')throw fail('首尾帧参数无效');
  if(protocol==='snumom' && (lastFrame&&!firstFrame || (firstFrame||lastFrame)&&(images||videos||audios)))throw fail('首尾帧不能和普通素材混用，尾帧需要首帧');
  if (![images, videos, audios].every(count => Number.isSafeInteger(count) && count >= 0) || !Number.isSafeInteger(seconds)
    || typeof ratio !== 'string' || typeof resolution !== 'string') throw fail('预览参数无效');
  const mismatches = routingMismatches(limits, { seconds, ratio, resolution, images, videos, audios, outputs: 1, firstFrame, lastFrame }, draft.kind);
  if (mismatches.length) throw fail(mismatches.join('；'));
  const urls = (count: number, extension: string) => Array.from({ length: count }, (_, index) => `https://example.invalid/${extension}-${index + 1}.${extension}`);
  const model = draft.upstreamModel, prompt = '请求体预览示例';
  const media = { images: urls(images, 'jpg'), videos: urls(videos, 'mp4'), audios: urls(audios, 'wav') };
  const preview = (path: string, body: Record<string, unknown>) => ({ method: 'POST', path, body });
  if (protocol === 'funai') {
    const request = { ...media, prompt, publicBaseUrl: '', body: {},
      input: { images, videos, audios, outputs: 1, seconds, resolution, ratio, firstFrame, lastFrame },
      firstFrame: firstFrame ? 'https://example.invalid/first.jpg' : '', lastFrame: lastFrame ? 'https://example.invalid/last.jpg' : '' };
    const config = { funai: draft.funai, limits };
    try {
      if (draft.kind === 'video') return preview('/v1/videos', buildFunAiVideoPayload(model, request, config));
      const inline = media.images.map(() => ({ mimeType: 'image/jpeg', data: '<Base64>' }));
      const result = buildFunAiImageRequest(model, request, inline, config);
      return preview(result.path, result.body);
    } catch (error: any) { throw fail(error.message); }
  }
  if (protocol === 'snumom' && draft.kind === 'image') return preview('/v1/images', snumomImagePayload(model,prompt,ratio,resolution,media.images));
  if (protocol === 'snumom') return preview('/v1/videos', buildSnumomWanPayload({ model, configured:true, prompt, seconds, resolution, aspectRatio: ratio,
    images: [...media.images.map(url => ({url, role:'reference_image' as const})),...(firstFrame?[{url:'https://example.invalid/first.jpg',role:'first_frame' as const}]:[]),...(lastFrame?[{url:'https://example.invalid/last.jpg',role:'last_frame' as const}]:[])], videos:media.videos.map(url=>({url})), audios:media.audios.map(url=>({url})) }));
  if (protocol === 'async-video') return preview('/v1/videos/generations', buildAsyncVideoPayload({ model, prompt, seconds, ratio, ...media, firstFrame: '', lastFrame: '' }));
  if (protocol === 'mjnewapi') return preview('/v1/videos', buildMjNewApiVideoPayload({ model, prompt, duration: seconds, aspectRatio: ratio, resolution, ...media }));
  if (protocol === 'newtoken') return preview('/v1/videos', buildNewTokenVideoPayload({ model: NEWTOKEN_SEEDANCE_PROTOCOL_MODEL, upstreamModel: model, prompt, duration: seconds, aspectRatio: ratio, ...media }));
  if (protocol === 'megaby') return preview('/v1/videos', buildMegabyVideoPayload({ model, prompt, seconds, ratio, resolution, ...media, firstFrame: '', lastFrame: '' }, true));
  if (protocol === 'wanfeng') return preview('/v1/videos', buildWanfengVideoPayload({ model, prompt, seconds, ratio, resolution, ...media,
    firstFrame: firstFrame ? 'https://example.invalid/first.jpg' : '', lastFrame: lastFrame ? 'https://example.invalid/last.jpg' : '' }));
  if (protocol === 'yinhe') return preview('/v1/videos/generations', {
    model, prompt, duration: seconds, resolution, ratio,
    ...(media.images.length ? { reference_images: media.images } : {}),
    ...(media.videos.length ? { reference_videos: media.videos } : {}),
    ...(media.audios.length ? { reference_audios: media.audios } : {}),
  });
  if (protocol === 'wxhaidiyue') return preview('/v1/videos', buildWxHaidiYueVideoPayload({ model, prompt, duration: seconds, aspectRatio: ratio, ...media }));
  if (protocol === 'longxia') return preview('/v1/videos', buildLongxiaVideoPayload({ model, configured: true, prompt, seconds, ratio, resolution, imageUrls: media.images, videoUrls: media.videos, audioUrls: media.audios }));
  if (protocol === 'miaowu') return preview('/v1/video/generations', buildMiaowuVideoPayload({ model, prompt, seconds, ratio, resolution, imageUrls: media.images, videoUrls: media.videos, audioUrls: media.audios }));
  if (protocol === 'sudashui') return preview('/v1/video/generations', buildSudaShuiVideoPayload({ model, prompt, duration: seconds, aspectRatio: ratio, imageUrls: media.images, videoUrls: media.videos, audioUrls: media.audios }));
  if (protocol === 'haya') return preview('/v1/videos', {
    model, prompt, seconds, ratio, resolution,
    ...(media.images.length ? { images: media.images } : {}),
    ...(media.videos.length ? { videos: media.videos } : {}),
    ...(media.audios.length ? { audios: media.audios } : {}),
  });
  if (protocol === 'julun') return preview('/v1/videos', buildJulunMinimaxH3Payload({ model, prompt, seconds, ratio, imageUrls: media.images, videoUrls: media.videos, audioUrls: media.audios }));
  if (draft.kind === 'image') return preview(images ? '/v1/images/edits' : '/v1/images/generations', { model, prompt, n: 1, size: imageSize(ratio), response_format: 'url', ...(images ? { 'image[]': media.images } : {}) });
  return preview('/v1/videos', { ...standardVideoFormFields(model, prompt, { seconds, ratio, resolution }), ...(images ? { 'input_reference[]': media.images } : {}) });
}

function validateMuyeDraft(draft: ChannelModelDraft, entry?: ChannelModelCatalogEntry) {
  if (!entry?.limits || entry.kind !== draft.kind) throw fail('该类型或型号未获牧野 Key 授权',409);
  const l = draft.limits, allowed = entry.limits;
  if (l.qualities.length || l.firstFrame && !allowed.firstFrame || l.lastFrame && !allowed.lastFrame ||
    l.maxAudios > allowed.maxAudios || l.maxVideos > allowed.maxVideos || l.minImages < allowed.minImages ||
    l.maxImages && !allowed.maxImages || draft.kind === 'video' && l.maxImages > allowed.maxImages ||
    draft.kind === 'video' && allowed.duration.mode === 'options' &&
      (l.duration.mode === 'range' || (l.duration.mode === 'fixed' ? [l.duration.min] : l.duration.values).some(n => !allowed.duration.values.includes(n))) ||
    entry.muye && (entry.muye.ratios.length || Object.values(entry.muye.modes).some(m=>m.ratios.length)) && l.ratios.some(r=>!allowed.ratios.includes(r)) ||
    !allowed.resolutions.includes('default') && l.resolutions.some(v => !allowed.resolutions.includes(v)) ||
    draft.kind === 'video' && ![l.duration.min,l.duration.max,l.duration.step,...l.duration.values].every(Number.isSafeInteger))
    throw fail('请按牧野授权目录核对清晰度、整数秒和素材类型或数量');
}

export async function saveChannelModelConfiguration(channelId: number, draft: ChannelModelDraft, version: string) {
  draft = structuredClone(draft);
  const channel = getChannel(channelId);
  const protocol = getChannelVideoProtocol(channel);
  const reconnect = isSnumomReconnectChannel(channel) && isRetiredVideoModel(draft?.modelId);
  validateDraft(draft, channel.type === 'funai' ? 'funai' : protocol, channel.type === 'image2pro', reconnect, channel.type === 'apipath', channel.type === 'huss', channel.type === 'pokoo', channel.type === 'maxforai', channel.type === 'xdeal', channel.type === 'hmstudio', channel.type === 'muye', channel.type === 'arunos');
  const original = readConfiguration(channel);
  const originalId = channel.type === 'image2pro' ? draft.originalModelId ?? draft.modelId : draft.modelId;
  const editingFunAi = channel.type === 'funai' && draft.originalModelId === draft.modelId;
  if (draft.originalModelId !== undefined && ((!editingFunAi && channel.type !== 'image2pro') || typeof draft.originalModelId !== 'string' || !original.result.models.some(row => row.modelId === originalId))) throw fail('原模型不存在，请重新打开后编辑',409);
  const assertVersion = (current: typeof original) => {
    if (!current.result.canAdd) throw fail(current.result.addUnavailableReason!, 409);
    if (channel.type === 'huss') {
      const deleted = sqlite.prepare('SELECT value FROM settings WHERE key=?').get('deleted_model_ids') as {value:string}|undefined;
      if (deleted && JSON.parse(deleted.value).includes(draft.modelId) && manualModels().get(draft.modelId) !== null) throw fail('此本站模型已删除，请使用新的本站模型 ID；同步不会恢复已删除模型',409);
    }
    if (current.result.version !== version) throw fail('渠道模型配置已变化，请重新打开后保存', 409);
    const existing = current.result.models.find(row => row.modelId === originalId);
    if (channel.type === 'funai' && existing && !editingFunAi) throw fail('本站模型 ID 已存在，请选择已有模型进行编辑', 409);

    if (existing && channel.type === 'apipath' && Boolean(existing.apipathManual) !== Boolean(draft.apipathManual)) throw fail('已有模型须保留原录入方式', 409);
    if (existing && (!existing.editable || channel.type !== 'image2pro' && !existing.capabilities.includes(draft.kind))) throw fail('此模型使用已有接入配置，不能通过通用入口更换协议或能力', 409);
    if ((protocol && protocol !== 'yinhe' || channel.type === 'huss') && current.result.models.some(row => row.modelId !== draft.modelId && row.upstreamModel === draft.upstreamModel)) {
      throw fail('此上游型号已关联本站模型，请编辑已有配置', 409);
    }
    if (!existing && protocol) {
      const bindings = channelCatalogBindings(sqlite, channel);
      if (bindings?.has(draft.modelId) || (bindings && [...bindings.values()].includes(draft.upstreamModel))) {
        throw fail('该型号属于渠道内置配置，请通过已接入型号管理', 409);
      }
    }
    const occupied = current.savedModels.get(originalId);
    if (channel.type === 'funai' && current.savedModels.has(FUNAI_MODEL_PREFIX + draft.displayName.trim())) {
      throw fail('显示名称已被现有模型的公开 ID 占用', 409);
    }
    const detached = occupied && !existing && manualModels().get(draft.modelId) === occupied.id
      && occupied.provider === channel.type && occupied.isActive === 0
      && JSON.parse(occupied.capabilities).includes(draft.kind)
      && !current.specs.some(s => s.modelId === draft.modelId && (s.routes.length || s.kind !== draft.kind));
    const reusable = detached || reconnect && occupied?.provider === 'snumom' && occupied.isActive === 0
      && JSON.parse(occupied.capabilities || '[]').includes('video');
    if (!existing && (occupied && !reusable || current.specs.some(spec => spec.modelId === draft.modelId && !detached && !(reconnect && spec.kind === 'video' && !spec.routes.length && !spec.aliases.length)
      || spec.aliases.includes(draft.modelId) || spec.routes.some(route => route.executionModel === draft.modelId))
      || resolvePublicModelId(draft.modelId) !== draft.modelId
      || db.select().from(channels).all().some(other => other.id !== channelId
        && (JSON.parse(other.supportedModels || '[]').includes(draft.modelId)
          || Object.hasOwn(JSON.parse(other.modelMapping || '{}'), draft.modelId))))) {
      throw fail('本站模型 ID 已被其他模型或渠道占用', 409);
    }
    validatePublicModelName(draft.modelId, draft.displayName.trim(), occupied?.id);
    return occupied;
  };
  assertVersion(original);
  const manual = channel.type === 'apipath' && draft.apipathManual === true;
  const manualProtocol = Boolean(protocol && channelVideoProtocols[protocol].manualOnly);
  const catalogEntry = channel.type === 'funai' || channel.type === 'hmstudio' || manualProtocol
    ? { id: draft.upstreamModel, kind: draft.kind as 'video' | 'image', limits: draft.limits }
    : manual ? manualApipathEntry(channelId, draft) : (await fetchCatalog(channel)).find(entry => entry.id === draft.upstreamModel);
  if (protocol === 'wanfeng') validateWanfengDraft(draft, catalogEntry);
  if (!catalogEntry) throw fail('该上游型号未出现在此 Key 的授权目录中，或不支持在此添加', 409);
  if (channel.type === 'huss') { try { validateHussConfiguration(draft,catalogEntry); } catch(error:any) { throw fail(error.message,409); } }
  if (channel.type === 'muye') validateMuyeDraft(draft, catalogEntry);
  if (channel.type === 'image2pro') validateImage2proCatalogDraft(draft, catalogEntry);
  if (channel.type === 'apipath') validateApipathDraft(draft, catalogEntry as ApipathCatalogEntry);
  if (protocol === 'async-video') {
    const { duration, ratios } = catalogEntry.limits!;
    const rule = draft.limits.duration;
    const allowed = duration.values.length ? duration.values : [duration.min];
    const configured = rule.mode === 'options' ? rule.values : rule.mode === 'fixed' ? [rule.min]
      : Array.from({ length: Math.floor((rule.max - rule.min) / rule.step) + 1 }, (_, index) => rule.min + index * rule.step);
    if (configured.some(seconds => !allowed.includes(seconds))
      || draft.limits.ratios.some(ratio => !ratios.includes(ratio))) throw fail('Vx-乐的时长和画幅须在授权目录给出的范围内');
  }

  return sqlite.transaction(() => {
    const live = getChannel(channelId);
    if (live.apiKey !== channel.apiKey || channel.type === 'muye' && (live.type !== channel.type || live.baseUrl !== channel.baseUrl)) throw fail('核对授权期间渠道 Key 已修改，请重新打开后保存', 409);
    let current = readConfiguration(live);
    const model = assertVersion(current);
    if (channel.type === 'image2pro' && model) { migrateImage2proIdentity(model,draft,channelId); current=readConfiguration(getChannel(channelId)); }
    if (model && original.result.models.find(row => row.modelId === originalId)?.custom && originalId !== draft.modelId) {
      markManualModel(draft.modelId,model.id);
      setChannelDetached(channelId,originalId,true);
    }
    setChannelDetached(channelId,draft.modelId,false);
    if (!model) db.insert(models).values({
      provider: live.type, modelId: draft.modelId, displayName: draft.displayName.trim(),
      capabilities: JSON.stringify(draft.kind === 'text' && live.type === 'openai' ? ['text', 'image'] : [draft.kind]), isActive: 0,
    }).run();
    else if (model.displayName !== draft.displayName.trim()) {
      rememberPublicModelNames(model);
      db.update(models).set({ displayName: draft.displayName.trim() }).where(eq(models.id, model.id)).run();
    }
    if (!model) {
      const created = db.select().from(models).where(eq(models.modelId,draft.modelId)).get()!;
      markManualModel(draft.modelId, created.id);
      restoreExplicitAddition(draft.modelId);
    }
    if (draft.kind !== 'text') {
    const spec = current.specs.find(row => row.modelId === draft.modelId);
    const originalRoute = spec?.routes[0];
    const cost = originalRoute?.upstreamModel === draft.upstreamModel ? originalRoute : undefined;
    const { limits } = draft;
    const route: ModelRoute = {
      ...(live.type === 'funai' ? { funai: { protocol: draft.funai!.protocol } } : {}),
      ...(live.type === 'muye' ? {muye:(catalogEntry as ChannelModelCatalogEntry).muye} : {}),
      ...(live.type==='huss'&&draft.kind==='video'?{huss:{protocol:'unified-v1' as const}}:{}),
      ...(channel.type === 'apipath' && (catalogEntry as ApipathCatalogEntry).apipath ? { apipath: (catalogEntry as ApipathCatalogEntry).apipath } : {}),
      ...(protocol === 'snumom' && draft.kind === 'video' ? { snumom: structuredClone(draft.snumom!) } : {}),
      id: originalRoute?.id ?? (live.type === 'funai' ? FUNAI_MODEL_ROUTE_PREFIX : live.type === 'huss' ? HUSS_CONFIGURATION_PREFIX : manual ? APIPATH_MANUAL_ROUTE_PREFIX : live.type === 'apipath' ? 'admin-channel-model-apipath-' : live.type === 'image2pro' ? 'admin-channel-model-image2pro-' : live.type === 'muye' ? MUYE_MODEL_ROUTE_PREFIX : live.type === 'pokoo' ? POKOO_MODEL_ROUTE_PREFIX : live.type === 'maxforai' ? MAXFORAI_MODEL_ROUTE_PREFIX : live.type === 'xdeal' ? XDEAL_MODEL_ROUTE_PREFIX : live.type === 'hmstudio' ? HM_STUDIO_MODEL_ROUTE_PREFIX : protocol ? channelVideoProtocols[protocol].prefix : CHANNEL_MODEL_ROUTE_PREFIX) + randomUUID(), channelId, executionModel: draft.modelId,
      upstreamModel: draft.upstreamModel, enabled: draft.routeEnabled ?? originalRoute?.enabled ?? true, limits,
      cost: cost?.cost ?? null, costUnit: cost?.costUnit ?? 'unknown',
      resolutionCosts: cost?.resolutionCosts ?? {}, priority: originalRoute?.priority ?? live.priority,
    };
    saveModelSpecification({
      modelId: draft.modelId, kind: draft.kind, enabled: draft.specificationEnabled ?? spec?.enabled ?? true,
      ...(spec?.imageFamily ? {imageFamily:spec.imageFamily} : {}), aliases: spec?.aliases ?? [], limits, routes: [route],
    });
    }
    db.update(channels).set({
      supportedModels: JSON.stringify([...new Set([...current.supported, draft.modelId])]),
      modelMapping: JSON.stringify({ ...current.mapping, [draft.modelId]: draft.upstreamModel }),
      updatedAt: new Date().toISOString(),
    }).where(eq(channels.id, channelId)).run();
    if (channel.type === 'arunos') {
      saveArunosModelConfig(
        channelId,
        draft.modelId,
        draft.arunos ?? (catalogEntry as ChannelModelCatalogEntry).arunos ?? arunosDefaultModelConfig(draft.upstreamModel),
      );
    }
    if (channel.type === 'apipath') bindApipathCatalogEntry(channelId, draft.modelId, catalogEntry as ApipathCatalogEntry);
    return readConfiguration(getChannel(channelId)).result;
  }).immediate();
}

function validateImage2proCatalogDraft(draft: ChannelModelDraft, entry: ChannelModelCatalogEntry) {
  if (entry.kind !== draft.kind) throw fail('Image2Pro 型号类型与授权目录不一致');
  if (draft.kind === 'text') return;
  const supported = entry.limits!;
  const l = draft.limits;
  const rule = l.duration;
  const seconds = rule.mode === 'options' ? rule.values : rule.mode === 'fixed' ? [rule.min]
    : Array.from({ length: Math.floor((rule.max-rule.min)/rule.step)+1 }, (_,i)=>rule.min+i*rule.step);
  if (l.maxImages > (entry.imageOptions?.maxImages ?? supported.maxImages) || l.minImages < supported.minImages
    || l.maxVideos > supported.maxVideos || l.maxAudios > supported.maxAudios
    || l.firstFrame && !supported.firstFrame || l.lastFrame && !supported.lastFrame
    || l.resolutions.some(v => entry.imageOptions?.customResolutions ? !validImage2proResolution(v) : !supported.resolutions.includes(v)) || l.ratios.some(v => entry.imageOptions?.customRatios ? !validImage2proRatio(v) : !supported.ratios.includes(v))
    || draft.kind === 'video' && (!seconds.length || seconds.some(v => !Number.isSafeInteger(v) || !allowsDuration(supported.duration,v)))) {
    throw fail('Image2Pro 配置超出授权目录公布的时长、分辨率、画幅或素材能力');
  }
}

/** The Image2Pro preview reads current capabilities but never sends a generation request. */
export async function previewAuthorizedChannelModelRequest(channelId: number, draft: ChannelModelDraft, sample: V6kRequestSample = {}): Promise<ChannelModelRequestPreview> {
  const channel = getChannel(channelId);
  if (channel.type === 'huss') {
    validateDraft(draft,undefined,false,false,false,true);
    if (draft.kind === 'text') throw fail('HUSS 当前配置入口支持图片和视频');
    const entry=(await fetchCatalog(channel)).find(e=>e.id===draft.upstreamModel);
    if(!entry)throw fail('该 HUSS 型号未出现在此 Key 的授权目录中',409);
    try { validateHussConfiguration(draft,entry); } catch(error:any) { throw fail(error.message,409); }
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
    const l=draft.limits;
    const input={seconds:sample.seconds??l.defaultSeconds??(l.duration.mode==='options'?l.duration.values[0]:l.duration.min),ratio:sample.ratio??l.ratios[0],resolution:sample.resolution??l.resolutions[0],images:sample.images??l.minImages,videos:sample.videos??0,audios:sample.audios??0,outputs:1,firstFrame:sample.firstFrame??false,lastFrame:sample.lastFrame??false};
    if (![input.images,input.videos,input.audios].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100) || !Number.isSafeInteger(input.seconds) || typeof input.ratio!=='string' || typeof input.resolution!=='string' || typeof input.firstFrame!=='boolean' || typeof input.lastFrame!=='boolean') throw fail('预览参数无效');
    const mismatch=routingMismatches(l,input,draft.kind);if(mismatch.length)throw fail(mismatch.join('；'));
    const prompt='请求体预览示例';
    if(draft.kind==='image')return {method:'POST',path:input.images?'/v1/images/edits/async':'/v1/images/generations/async',body:buildHussImageRequest({prompt,resolution:input.resolution,aspect_ratio:input.ratio},input.images?['data:image/png;base64,iVBORw0KGgo=']:[])};
    const urls=(n:number,ext:string)=>Array.from({length:n},(_,i)=>`https://example.invalid/${i+1}.${ext}`);
    const built=buildHussVideoRequest({unifiedLimits:l,model:draft.upstreamModel,prompt,seconds:input.seconds,ratio:input.ratio,resolution:input.resolution,images:urls(input.images,'jpg'),videos:urls(input.videos,'mp4'),audios:urls(input.audios,'wav'),publicBaseUrl:'',idempotencyKey:'preview-only'});
    return {method:'POST',path:'/v1/videos',headers:{'X-Huss-Video-API':'unified-v1','Idempotency-Key':'preview-only'},body:built.request};
  }
  if (channel.type === 'apipath') {
    validateDraft(draft,undefined,false,false,true);
    const entry=draft.apipathManual === true ? manualApipathEntry(channelId, draft) : (await apipathAuthorizedCatalog(channel)).find(e=>e.id===draft.upstreamModel);
    if(!entry)throw fail('该型号未出现在对应 Key 的授权目录或当前协议文档中',409);
    validateApipathDraft(draft,entry);
    return previewApipathRequest(draft,entry,sample);
  }
  if (channel.type === 'hmstudio') {
    validateDraft(draft, undefined, false, false, false, false, false, false, false, true);
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
    const l = draft.limits;
    const seconds = sample.seconds ?? l.defaultSeconds ?? (l.duration.mode === 'options' ? l.duration.values[0] : l.duration.min);
    const ratio = sample.ratio ?? l.ratios[0];
    const resolution = sample.resolution ?? l.resolutions[0];
    const images = sample.images ?? l.minImages;
    const videos = sample.videos ?? 0;
    const audios = sample.audios ?? 0;
    const mismatches = routingMismatches(l, { seconds, ratio, resolution, images, videos, audios, outputs: 1, firstFrame: false, lastFrame: false }, draft.kind === 'image' ? 'image' : 'video');
    if (mismatches.length) throw fail(mismatches.join('；'));
    const urls = (count: number, ext: string) => Array.from({ length: count }, (_, i) => `https://example.invalid/${ext}-${i + 1}.${ext}`);
    const prompt = '请求体预览示例';
    if (draft.kind === 'image') {
      return {
        method: 'POST',
        path: '/v1/images/generations',
        body: { model: draft.upstreamModel, prompt, ratio, resolution, ...(images ? { images: urls(images, 'jpg') } : {}) },
      };
    }
    return {
      method: 'POST',
      path: '/v1/videos',
      body: buildHmStudioVideoPayload({
        model: draft.upstreamModel,
        prompt,
        duration: seconds,
        ratio,
        resolution,
        imageSources: images ? urls(images, 'jpg') : undefined,
        videoSources: videos ? urls(videos, 'mp4') : undefined,
        audioSources: audios ? urls(audios, 'mp3') : undefined,
      }),
    };
  }
  if (channel.type === 'xdeal') {
    validateDraft(draft, undefined, false, false, false, false, false, false, true);
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
    const l = draft.limits;
    const seconds = sample.seconds ?? l.defaultSeconds ?? (l.duration.mode === 'options' ? l.duration.values[0] : l.duration.min);
    const ratio = sample.ratio ?? l.ratios[0];
    const resolution = sample.resolution ?? l.resolutions[0];
    const images = sample.images ?? l.minImages;
    const videos = sample.videos ?? 0;
    const audios = sample.audios ?? 0;
    const mismatches = routingMismatches(l, { seconds, ratio, resolution, images, videos, audios, outputs: 1, firstFrame: false, lastFrame: false }, draft.kind === 'image' ? 'image' : 'video');
    if (mismatches.length) throw fail(mismatches.join('；'));
    const urls = (count: number, ext: string) => Array.from({ length: count }, (_, i) => `https://example.invalid/${ext}-${i + 1}.${ext}`);
    const prompt = '请求体预览示例';
    return {
      method: 'POST',
      path: '/v1/videos',
      body: draft.kind === 'image'
        ? buildXdealImagePayload({ model: draft.upstreamModel, prompt, ratio, resolution, images: images ? urls(images, 'jpg') : undefined })
        : buildXdealVideoPayload({
            model: draft.upstreamModel,
            prompt,
            seconds,
            resolution,
            ratio,
            images: images ? urls(images, 'jpg') : undefined,
            videos: videos ? urls(videos, 'mp4') : undefined,
            audios: audios ? urls(audios, 'mp3') : undefined,
          }),
    };
  }
  if (channel.type === 'arunos') {
    const cloned = structuredClone(draft);
    validateDraft(cloned, undefined, false, false, false, false, false, false, false, false, false, true);
    const cfg = cloned.arunos ?? resolveArunosModelConfig(channel.id, cloned.modelId, cloned.upstreamModel);
    const sampleEffort = cfg.defaultReasoningEffort || (cfg.reasoningEfforts.includes('low') ? 'low' : cfg.reasoningEfforts[0]);
    return {
      method: 'POST',
      path: '/v1/chat/completions',
      body: {
        model: cloned.upstreamModel,
        messages: [{ role: 'user', content: '请求体预览示例' }],
        ...(sampleEffort ? { reasoning_effort: sampleEffort } : {}),
        max_completion_tokens: Math.min(128, cfg.maxOutputTokens),
      },
    };
  }
  if (channel.type === 'maxforai') {
    validateDraft(draft, undefined, false, false, false, false, false, true);
    const prompt = '请求体预览示例';
    if (draft.kind === 'text') {
      return { method: 'POST', path: '/v1/chat/completions', body: { model: draft.upstreamModel, messages: [{ role: 'user', content: prompt }] } };
    }
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
    const l = draft.limits;
    const seconds = sample.seconds ?? l.defaultSeconds ?? (l.duration.mode === 'options' ? l.duration.values[0] : l.duration.min);
    const ratio = sample.ratio ?? l.ratios[0];
    const resolution = sample.resolution ?? l.resolutions[0];
    const images = sample.images ?? l.minImages;
    const videos = sample.videos ?? 0;
    const audios = sample.audios ?? 0;
    const mismatches = routingMismatches(l, { seconds, ratio, resolution, images, videos, audios, outputs: 1, firstFrame: false, lastFrame: false }, draft.kind === 'image' ? 'image' : 'video');
    if (mismatches.length) throw fail(mismatches.join('；'));
    const urls = (count: number, ext: string) => Array.from({ length: count }, (_, i) => `https://example.invalid/${ext}-${i + 1}.${ext}`);
    if (draft.kind === 'image') {
      return {
        method: 'POST',
        path: '/v1/images/generations',
        headers: { 'Idempotency-Key': 'preview-only' },
        body: buildMaxforaiImagePayload({ model: draft.upstreamModel, prompt, ratio, resolution, images: images ? urls(images, 'jpg') : undefined }),
      };
    }
    return {
      method: 'POST',
      path: '/v1/videos',
      headers: { 'Idempotency-Key': 'preview-only' },
      body: buildMaxforaiVideoPayload({
        model: draft.upstreamModel,
        prompt,
        seconds,
        resolution,
        ratio,
        images: images ? urls(images, 'jpg') : undefined,
        videos: videos ? urls(videos, 'mp4') : undefined,
        audios: audios ? urls(audios, 'mp3') : undefined,
      }),
    };
  }
  if (channel.type === 'muye') {
    validateDraft(draft, undefined, false, false, false, false, false, false, false, false, true);
    const entry = (await fetchCatalog(channel)).find(e => e.id === draft.upstreamModel);
    validateMuyeDraft(draft,entry);
    if (!sample || typeof sample !== 'object' || Array.isArray(sample) || draft.kind === 'text') throw fail('预览参数无效');
    const l = draft.limits;
    const firstFrame = sample.firstFrame ?? false, lastFrame = sample.lastFrame ?? false;
    const input = { seconds:sample.seconds ?? l.defaultSeconds ?? (l.duration.mode === 'options' ? l.duration.values[0] : l.duration.min),
      ratio:sample.ratio ?? l.ratios[0], resolution:sample.resolution ?? l.resolutions[0], outputs:1, firstFrame,lastFrame,
      images:sample.images ?? Math.max(0,l.minImages - Number(firstFrame) - Number(lastFrame)), videos:sample.videos ?? 0, audios:sample.audios ?? 0 };
    if (![input.images,input.videos,input.audios].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 100) ||
      typeof firstFrame !== 'boolean' || typeof lastFrame !== 'boolean' || typeof input.ratio !== 'string' || typeof input.resolution !== 'string') throw fail('预览参数无效');
    const errors = routingMismatches(l,input,draft.kind);
    if (errors.length) throw fail(errors.join('；'));
    const urls = (n:number,ext:string) => Array.from({length:n},(_,i) => 'https://example.invalid/' + (i+1) + '.' + ext);
    try {
      const built = buildMuyeRequest(draft.kind,{...input,model:draft.upstreamModel,prompt:'请求体预览示例',
        images:urls(input.images,'jpg'), videos:urls(input.videos,'mp4'), audios:urls(input.audios,'wav'),
        firstFrame:firstFrame ? 'https://example.invalid/first.jpg' : '', lastFrame:lastFrame ? 'https://example.invalid/last.jpg' : ''},entry?.muye);
      return {method:'POST',path:'/v1' + built.path,headers:{'Idempotency-Key':'preview-only'},body:built.body};
    } catch (error:any) { throw fail(error.message); }
  }
  if (channel.type === 'pokoo') {
    validateDraft(draft, undefined, false, false, false, false, true);
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
    const l = draft.limits;
    const seconds = sample.seconds ?? l.defaultSeconds ?? (l.duration.mode === 'options' ? l.duration.values[0] : l.duration.min);
    const ratio = sample.ratio ?? l.ratios[0];
    const resolution = sample.resolution ?? l.resolutions[0];
    const images = sample.images ?? l.minImages;
    const videos = sample.videos ?? 0;
    const audios = sample.audios ?? 0;
    const mismatches = routingMismatches(l, { seconds, ratio, resolution, images, videos, audios, outputs: 1, firstFrame: false, lastFrame: false }, draft.kind === 'image' ? 'image' : 'video');
    if (mismatches.length) throw fail(mismatches.join('；'));
    const urls = (count: number, ext: string) => Array.from({ length: count }, (_, i) => `https://example.invalid/${ext}-${i + 1}.${ext}`);
    const prompt = '请求体预览示例';
    if (draft.kind === 'image') {
      return {
        method: 'POST',
        path: '/v1/images/generations',
        body: buildPokooImagePayload({ model: draft.upstreamModel, prompt, ratio, resolution, images: images ? urls(images, 'jpg') : undefined }),
      };
    }
    return {
      method: 'POST',
      path: '/v1/videos',
      body: buildPokooVideoPayload({
        model: draft.upstreamModel,
        prompt,
        seconds,
        resolution,
        ratio,
        images: images ? urls(images, 'jpg') : undefined,
        videos: videos ? urls(videos, 'mp4') : undefined,
        audios: audios ? urls(audios, 'mp3') : undefined,
      }),
    };
  }
  if (channel.type === 'wanfeng') {
    const preview = previewChannelModelRequest(channelId, draft, sample);
    validateWanfengDraft(draft, (await fetchCatalog(channel)).find(entry => entry.id === draft.upstreamModel));
    return preview;
  }
  if (channel.type !== 'image2pro') return previewChannelModelRequest(channelId, draft, sample);
  validateDraft(draft, undefined, true);
  const existing = readConfiguration(channel).result.models.find(row => row.modelId === (draft.originalModelId ?? draft.modelId));
  if (draft.originalModelId && !existing || existing && !existing.editable) throw fail('Image2Pro 原型号不存在或不可编辑');
  const model = (await image2proModels(channel)).find(m => m.id === draft.upstreamModel);
  if (!model) throw fail('该上游型号未出现在此 Key 的授权目录中',409);
  const kind = model.metadata.type;
  validateImage2proCatalogDraft(draft, {id:model.id, kind, ...(kind === 'text' ? {} : {limits:image2proLimits(model), ...(kind === 'image'?{imageOptions:image2proImageOptions(model)}:{})})});
  const prompt = '请求体预览示例';
  if (draft.kind === 'text') return {method:'POST',path:'/v1/chat/completions',body:{model:model.id,messages:[{role:'user',content:prompt}]}};
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw fail('预览参数无效');
  const l=draft.limits;
  const input={seconds:sample.seconds ?? l.defaultSeconds ?? (l.duration.mode==='options'?l.duration.values[0]:l.duration.min),ratio:sample.ratio??l.ratios[0],resolution:sample.resolution??l.resolutions[0],images:sample.images??l.minImages,videos:sample.videos??0,audios:sample.audios??0,outputs:1,firstFrame:sample.firstFrame??false,lastFrame:sample.lastFrame??false};
  if (!Number.isSafeInteger(input.seconds) || typeof input.ratio !== 'string' || typeof input.resolution !== 'string') throw fail('预览参数无效');
  if (![input.images,input.videos,input.audios].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=100)) throw fail('预览素材数量无效');
  if(typeof input.firstFrame!=='boolean'||typeof input.lastFrame!=='boolean')throw fail('首尾帧预览参数无效');
  const mismatches=routingMismatches(l,input,draft.kind); if(mismatches.length)throw fail(mismatches.join('；'));
  const urls=(count:number,ext:string)=>Array.from({length:count},(_,i)=>'https://example.invalid/'+ext+'-'+(i+1)+'.'+ext);
  const images=urls(input.images,'jpg');
  if(draft.kind==='image')return {method:'POST',path:'/v1' + image2proImagePath(model.id, images.length > 0),body:buildImage2proImagePayload(model.id,{prompt,input,images})};
  const built=buildImage2proVideoPayload(model,{prompt,input,images,videos:urls(input.videos,'mp4'),audios:urls(input.audios,'wav'),firstFrame:input.firstFrame?'https://example.invalid/first.jpg':'',lastFrame:input.lastFrame?'https://example.invalid/last.jpg':''});
  return {method:'POST',path:'/v1/videos',body:built.payload,...(built.standard?{headers:{'X-Xiaojuzi-Media-Contract':'1'}}:{})};
}
