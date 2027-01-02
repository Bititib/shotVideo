import { snumomImageLimits } from '../../shared/snumomImage.js';
import { SUNO_CHANNEL_TYPE } from '../../shared/sunoMusic.js';
import { normalizeGeminiBaseUrl } from './geminiEndpoint.js';
import { getRotatableGeminiKeysForChannel } from './geminiKeyPool.js';
import { getSunoBalance, sunoBase } from './sunoMusicAdapter.js';
import { image2proModels } from './image2proAdapter.js';
import { SI_YUE_TIAN_MANAGED_VIDEO_MODELS } from '../../shared/siYueTianManagedVideo.js';
import { pruneSiYueTianCatalogBindings, siYueTianMappedBindings } from './siYueTianApprovedBindings.js';
import { channelCatalogBindings, pruneChannelCatalogBindings } from './channelCatalogBindings.js';
import { configuredSyncBindings } from './modelSyncScope.js';
import { isSupportedChannelType } from '../../shared/channelTypes.js';
import { isConfiguredZhiyingModel as isZhiyingVideoModel } from './zhiyingModelRegistry.js';
import { publicApiModelId } from './publicApiModelId.js';
import { WANFENG_BASE_URL, wanfengBaseUrl } from '../../shared/wanfengVideo.js';
import { ZHIYING_CHANNEL_TYPE, zhiyingApiBase } from '../../shared/zhiyingVideo.js';
import { isApipathChannel, apipathBase } from './apipathAdapter.js';
import { SNUMOM_VIDEO_MODELS } from './snumomWanAdapter.js';
import { apipathKeys, saveApipathKeys, apipathExecutions, apipathKeyForReceipt } from './apipathKeyService.js';
import { isMegabyChannel, megabyBaseUrl, fetchMegabyVideoModels } from './megabyVideoAdapter.js';
import { V6K_CHANNEL_TYPE } from './zonghengProtocol.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import { isSnumomReconnectChannel } from '../../shared/retiredVideoModels.js';
import { reconnectedSnumomModels } from './snumomReconnectedModels.js';
import { isMjChannel, normalizeMjBaseUrl, fetchMjModels } from './mjAdapter.js';
import { yinheBase } from './yinheVideoAdapter.js';
import { muyeBase, muyeCatalog } from './muyeAdapter.js';
import { pokooBase, pokooCatalog } from './pokooAdapter.js';
import { maxforaiBalance, maxforaiBase, maxforaiCatalog } from './maxforaiAdapter.js';
import { xdealBase, xdealCatalog } from './xdealAdapter.js';
import { arunosApiKey, arunosBalance, arunosBase, arunosCatalog } from './arunosAdapter.js';
import { deleteArunosModelConfig } from './arunosModelConfigService.js';
import { ARUNOS_GPT63_ASTRA_MODEL_ID } from '../../shared/arunos.js';
import { isAsyncVideoChannel, asyncVideoBaseUrl, fetchAsyncVideoModels, AsyncVideoCatalogError } from './asyncVideoAdapter.js';
import { syncV6kVideoModels } from './v6kCatalogService.js';
import { canonicalZonghengModelId } from '../../shared/zonghengVideo.js';
import { isFunAiChannel, funAiBaseUrl, fetchFunAiModels } from './funAiAdapter.js';
import { isZonghengChannel, zonghengBaseUrl, ZONGHENG_MODEL_PREFIX } from './zonghengAdapter.js';
import { HUSS_CHANNEL_TYPE, hussApiBase, isHussChannel, fetchHussModelIds } from './hussVideoAdapter.js';
import { HAYA_MODEL_IDS, HAYA_XG_SEEDANCE_20_MODEL, getHayaVideoSpec, hayaPublicModelId, hayaUpstreamModelId } from '../../shared/hayaVideo.js';
import { isHayaChannel, hayaApiBaseUrl } from './hayaVideoAdapter.js';
import { isBbHssKkEntry } from '../../shared/bbHssKk.js';
import { ensureBbHssMoMapping } from './bbHssMoMigration.js';
import { db, sqlite } from '../db/index.js';
import { channelApiKeys, channels, models, modelPricing, apipathChannelKeys } from '../db/schema.js';
import { isSiYueTianVideoHost } from '../../shared/siYueTianMinimax.js';
import { ensureSiYueTianMinimaxModel, SiYueTianCatalogConflictError } from './siYueTianMinimaxCatalog.js';
import { and, desc, eq } from 'drizzle-orm';
import { hmStudioPoolConfig, hmStudioPoolKey, hmStudioQueue } from './hmStudioQueueService.js';
import {
  isWxHaidiYueChannel,
  WX_HAIDIYUE_CHANNEL_NAME,
  WX_HAIDIYUE_CHANNEL_TYPE,
  WX_HAIDIYUE_MODELS,
} from './wxHaidiYueAdapter.js';
import { isLongxiaChannel, LONGXIA_MODELS, longxiaApiBaseUrl } from './longxiaVideoAdapter.js';
import { isMiaowuChannel, MIAOWU_DEFAULT_VIDEO_MODELS, miaowuVideoModelListUrl } from './miaowuVideoAdapter.js';
import { isDedicatedPidoiImageChannel, PIDOI_IMAGE_MODEL } from './pidoiImageAdapter.js';

const DEFAULT_HM_CONCURRENCY = (() => {
  const parsed = Number.parseInt(process.env.HM_STUDIO_CONCURRENCY || '10', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 10;
})();

function parseConcurrencyLimit(value: unknown, fallback = DEFAULT_HM_CONCURRENCY): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
    throw { status: 400, message: 'HM Studio 并发数必须是 1 到 1000 之间的整数' };
  }
  return parsed;
}

function parseJsonObject(value: string): Record<string, string> {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function maskApiKey(apiKey: string): string {
  return apiKey ? `****${apiKey.slice(-4)}` : '';
}

function hmPoolScore(channel: any): [number, number, number] {
  const pool = hmStudioQueue.getPoolLoad(hmStudioPoolKey(channel));
  const limit = Math.max(1, pool.limit);
  return [pool.running < limit ? 0 : 1, pool.load / limit, pool.queued];
}

function allHmKeys() {
  return db.select().from(channelApiKeys).all();
}

function syncHmStudioPools(
  channelRows: Array<{ id: number; type: string; status: number }> = db.select().from(channels).all(),
  hmKeys = allHmKeys(),
): void {
  const activeChannelIds = new Set(
    channelRows
      .filter(channel => channel.type === 'hmstudio' && channel.status === 1)
      .map(channel => channel.id),
  );
  hmStudioQueue.syncPools(
    hmKeys
      .filter(key => key.status === 1 && activeChannelIds.has(key.channelId))
      .map(hmStudioPoolConfig),
  );
}

function findDuplicateHmKey(apiKey: string, excludedId?: number) {
  return allHmKeys().find(key => key.apiKey === apiKey && key.id !== excludedId);
}

function saveHmStudioKeys(channelId: number, entries: any[], replaceExisting: boolean): void {
  const existing = db.select().from(channelApiKeys).where(eq(channelApiKeys.channelId, channelId)).all();
  const retainedIds = new Set<number>();

  const requestedIds = new Set(
    entries.map(entry => Number(entry?.id)).filter(id => Number.isInteger(id) && id > 0),
  );
  const requestedNewKeys = entries
    .filter(entry => !Number.isInteger(Number(entry?.id)) || Number(entry?.id) <= 0)
    .map(entry => String(entry?.apiKey || '').trim())
    .filter(Boolean);
  if (new Set(requestedNewKeys).size !== requestedNewKeys.length) {
    throw { status: 409, message: '本次提交中包含重复的 HM Studio API Key' };
  }
  for (const apiKey of requestedNewKeys) {
    const duplicate = findDuplicateHmKey(apiKey);
    if (duplicate) {
      const duplicateChannel = db.select().from(channels).where(eq(channels.id, duplicate.channelId)).get();
      throw {
        status: 409,
        message: `该 HM Studio API Key 已存在于渠道「${duplicateChannel?.name || duplicate.channelId}」，重复添加不会增加并发`,
      };
    }
  }
  for (const id of requestedIds) {
    if (!existing.some(key => key.id === id)) {
      throw { status: 400, message: 'API Key 不属于当前渠道' };
    }
  }
  if (replaceExisting) {
    for (const key of existing.filter(item => !requestedIds.has(item.id))) {
      const load = hmStudioQueue.getPoolLoad(hmStudioPoolKey(key));
      if (load.load > 0) {
        throw { status: 409, message: `${maskApiKey(key.apiKey)} 仍有 ${load.load} 个运行或排队任务，暂时不能删除` };
      }
    }
  }

  for (const entry of entries) {
    const id = Number(entry?.id);
    const concurrencyLimit = parseConcurrencyLimit(entry?.concurrencyLimit);
    const status = entry?.status === 0 ? 0 : 1;

    if (Number.isInteger(id) && id > 0) {
      const current = existing.find(key => key.id === id);
      if (!current) continue;
      db.update(channelApiKeys).set({
        concurrencyLimit,
        status,
        updatedAt: new Date().toISOString(),
      }).where(eq(channelApiKeys.id, id)).run();
      retainedIds.add(id);
      continue;
    }

    const apiKey = String(entry?.apiKey || '').trim();
    if (!apiKey) continue;
    const result = db.insert(channelApiKeys).values({
      channelId,
      apiKey,
      concurrencyLimit,
      status,
    }).run();
    retainedIds.add(Number(result.lastInsertRowid));
  }

  if (replaceExisting) {
    for (const key of existing) {
      if (!retainedIds.has(key.id)) {
        db.delete(channelApiKeys).where(eq(channelApiKeys.id, key.id)).run();
      }
    }
  }
}

export class ChannelService {
  /** 仅返回会频繁变化的运行态，供管理页轻量轮询。 */
  static getRuntimeStatus() {
    const channelRows = db.select({
      id: channels.id,
      type: channels.type,
      status: channels.status,
    }).from(channels).all();
    const hmKeys = allHmKeys();
    syncHmStudioPools(channelRows, hmKeys);

    return channelRows.map(channel => {
      const activeKeys = channel.type === 'hmstudio' && channel.status === 1
        ? hmKeys.filter(key => key.channelId === channel.id && key.status === 1)
        : [];
      const loads = activeKeys.map(key => hmStudioQueue.getPoolLoad(hmStudioPoolKey(key)));
      return {
        id: channel.id,
        concurrencyLimit: activeKeys.reduce((sum, key) => sum + key.concurrencyLimit, 0),
        concurrencyRunning: loads.reduce((sum, load) => sum + load.running, 0),
        concurrencyQueued: loads.reduce((sum, load) => sum + load.queued, 0),
        concurrencyLoad: loads.reduce((sum, load) => sum + load.load, 0),
      };
    });
  }

  /** 获取所有渠道；HM Studio 的 Key 作为渠道下的子项返回。 */
  static getChannels() {
    const rows = db.select().from(channels).orderBy(channels.priority, desc(channels.createdAt)).all();
    const hmKeys = allHmKeys();
    syncHmStudioPools(rows);

    return rows.map(channel => {
      const keys = channel.type === 'hmstudio'
        ? hmKeys.filter(key => key.channelId === channel.id)
        : [];
      const apiKeys = keys.map(key => {
        const poolId = hmStudioPoolKey(key);
        const pool = hmStudioQueue.getPoolLoad(poolId);
        return {
          id: key.id,
          maskedKey: maskApiKey(key.apiKey),
          concurrencyLimit: key.concurrencyLimit,
          status: key.status,
          concurrencyPoolId: poolId,
          concurrencyRunning: pool.running,
          concurrencyQueued: pool.queued,
          concurrencyLoad: pool.load,
        };
      });
      const activeKeys = apiKeys.filter(key => key.status === 1 && channel.status === 1);

      return {
        ...channel,
        ...(channel.type === ZHIYING_CHANNEL_TYPE ? {
          zhiyingPublicNames: Object.fromEntries(Object.keys(parseJsonObject(channel.modelMapping)).map(id => [id, publicApiModelId(id)])),
        } : {}),
        ...(channel.type === 'apipath' ? {
          apipathImageKey: maskApiKey(apipathKeys(channel.id).find(k => k.kind === 'image' && k.status === 1)?.apiKey || ''),
          apipathVideoKey: maskApiKey(apipathKeys(channel.id).find(k => k.kind === 'video' && k.status === 1)?.apiKey || ''),
        } : {}),
        modelMapping: parseJsonObject(channel.modelMapping),
        supportedModels: parseJsonArray(channel.supportedModels),
        apiKey: channel.type === 'hmstudio'
          ? (apiKeys.length > 0 ? `${apiKeys.length} 个 Key` : '')
          : maskApiKey(channel.apiKey),
        apiKeys,
        apiKeyCount: apiKeys.length,
        configuredConcurrencyLimit: activeKeys.reduce((sum, key) => sum + key.concurrencyLimit, 0),
        concurrencyLimit: activeKeys.reduce((sum, key) => sum + key.concurrencyLimit, 0),
        concurrencyRunning: activeKeys.reduce((sum, key) => sum + key.concurrencyRunning, 0),
        concurrencyQueued: activeKeys.reduce((sum, key) => sum + key.concurrencyQueued, 0),
        concurrencyLoad: activeKeys.reduce((sum, key) => sum + key.concurrencyLoad, 0),
      };
    });
  }

  /** 获取渠道执行配置；HM Studio 可锁定到任务创建时选中的 Key。 */
  static getChannelRaw(id: number, apiKeyId?: number | null) {
    const channel = db.select().from(channels).where(eq(channels.id, id)).get();
    if (!channel || !isSupportedChannelType(channel.type)) return undefined;
    if (channel.type === 'apipath' && apiKeyId) {
      const key = apipathKeyForReceipt(id, apiKeyId);
      return key ? { ...channel, apiKey: key.apiKey, apiKeyId: key.id } : undefined;
    }
    if (channel.type !== 'hmstudio') return { ...channel, apiKeyId: null };

    const keys = db.select().from(channelApiKeys)
      .where(eq(channelApiKeys.channelId, channel.id))
      .all();
    syncHmStudioPools();
    const selected = apiKeyId
      ? keys.find(key => key.id === apiKeyId)
      : keys.filter(key => key.status === 1).sort((a, b) => {
          const scoreA = hmPoolScore(a);
          const scoreB = hmPoolScore(b);
          return scoreA[0] - scoreB[0]
            || scoreA[1] - scoreB[1]
            || scoreA[2] - scoreB[2]
            || a.id - b.id;
        })[0];

    return {
      ...channel,
      apiKey: selected?.apiKey || '',
      apiKeyId: selected?.id || null,
      concurrencyLimit: selected?.concurrencyLimit || 0,
    };
  }

  /** 获取所有启用渠道。HM Studio 渠道会按启用 Key 展开为多个执行候选。 */
  static getActiveChannels() {
    const channelRows = db.select().from(channels)
      .where(eq(channels.status, 1))
      .orderBy(channels.priority)
      .all();
    const hmKeys = allHmKeys().filter(key => key.status === 1);
    syncHmStudioPools(channelRows);

    return channelRows.flatMap(channel => {
      if (!isSupportedChannelType(channel.type)) return [];
      const base = {
        ...channel,
        apiKeyId: null as number | null,
        modelMapping: parseJsonObject(channel.modelMapping),
        supportedModels: parseJsonArray(channel.supportedModels),
      };
      if (channel.type === ZHIYING_CHANNEL_TYPE) {
        return [{ ...base, supportedModels: base.supportedModels.filter(isZhiyingVideoModel) }];
      }
      if (channel.type === 'apipath') return apipathExecutions(base);
      if (channel.type !== 'hmstudio') return [base];
      return hmKeys
        .filter(key => key.channelId === channel.id)
        .map(key => ({
          ...base,
          apiKey: key.apiKey,
          apiKeyId: key.id,
          concurrencyLimit: key.concurrencyLimit,
        }));
    });
  }

  /** 根据模型名查找可用渠道（按优先级、Key 池负载和权重选择）。 */
  static findChannelForModel(modelName: string, activeChannels?: any[]) {
    const candidates = this.findChannelsForModel(modelName, activeChannels);
    if (candidates.length === 0) return null;

    const topPriority = candidates[0].priority;
    const topCandidates = candidates.filter(channel => channel.priority === topPriority);

    if (topCandidates.every(channel => channel.type === 'hmstudio')) {
      const loads = topCandidates.map(channel => ({
        channel,
        score: hmPoolScore(channel),
      }));
      loads.sort((a, b) => a.score[0] - b.score[0]
        || a.score[1] - b.score[1]
        || a.score[2] - b.score[2]);
      const bestScore = loads[0].score;
      const leastLoaded = loads
        .filter(item => item.score[0] === bestScore[0] && item.score[1] === bestScore[1] && item.score[2] === bestScore[2])
        .map(item => item.channel);
      const totalWeight = leastLoaded.reduce((sum, channel) => sum + channel.weight, 0);
      let random = Math.random() * totalWeight;
      for (const channel of leastLoaded) {
        random -= channel.weight;
        if (random <= 0) return channel;
      }
      return leastLoaded[0];
    }

    const totalWeight = topCandidates.reduce((sum, channel) => sum + channel.weight, 0);
    let random = Math.random() * totalWeight;
    for (const channel of topCandidates) {
      random -= channel.weight;
      if (random <= 0) return channel;
    }
    return topCandidates[0];
  }

  static findChannelsForModel(modelName: string, activeChannels?: any[]) {
    if (isRetiredVideoModel(modelName)) return [];
    const musicModel = sqlite.prepare("SELECT 1 FROM models WHERE model_id=? AND json_valid(capabilities) AND EXISTS(SELECT 1 FROM json_each(capabilities) WHERE value='music')").get(modelName);
    if(musicModel)return [];
    modelName = canonicalZonghengModelId(modelName);
    const registered = modelName.startsWith(ZONGHENG_MODEL_PREFIX)
      ? db.select().from(models).where(eq(models.modelId, modelName)).get() : undefined;
    return (activeChannels || this.getActiveChannels())
      .filter(channel=>channel.type!==SUNO_CHANNEL_TYPE)
      .filter(channel => !isRetiredVideoModel(channel.modelMapping?.[modelName]))
      .filter(channel => !modelName.startsWith(ZONGHENG_MODEL_PREFIX) || (isZonghengChannel(channel) && registered?.isActive === 1 && Boolean(channel.apiKey)))
      .filter(channel => !HAYA_MODEL_IDS.includes(modelName) || (isHayaChannel(channel) && Boolean(channel.apiKey)))
      .filter(channel => channel.supportedModels.includes(modelName) || (!isHayaChannel(channel) && channel.supportedModels.includes('*')))
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.type === 'hmstudio' && b.type === 'hmstudio') {
          const scoreA = hmPoolScore(a);
          const scoreB = hmPoolScore(b);
          return scoreA[0] - scoreB[0] || scoreA[1] - scoreB[1] || scoreA[2] - scoreB[2];
        }
        return a.id - b.id;
      });
  }

  static findChannelsByType(type: string, activeChannels?: any[]) {
    return (activeChannels || this.getActiveChannels()).filter(channel => channel.type === type);
  }

  static findChannelByType(type: string) {
    return this.findChannelsByType(type)[0] || null;
  }

  /** Legacy failure-reporting callback; automatic errors never change operator switches. */
  static disableExecutionTarget(target: any, reason: string) {
    const detail = String(reason || '上游提交失败').replace(/\s+/g, ' ').slice(0, 240);
    const now = new Date().toISOString();
    if (target?.type === 'hmstudio' && Number(target.apiKeyId) > 0) {
      db.update(channels).set({
        lastTestAt: now,
        lastTestResult: `submission_error:${maskApiKey(String(target.apiKey || ''))}:${detail}`,
        updatedAt: now,
      }).where(eq(channels.id, Number(target.id))).run();
    } else if (Number(target?.id) > 0) {
      db.update(channels).set({
        lastTestAt: now,
        lastTestResult: `submission_error:${detail}`,
        updatedAt: now,
      }).where(eq(channels.id, Number(target.id))).run();
    }
    syncHmStudioPools();
  }

  static setHmStudioKeyStatus(channelId: number, keyId: number, status: number) {
    const channel = db.select().from(channels).where(eq(channels.id, channelId)).get();
    if (!channel || channel.type !== 'hmstudio') throw { status: 404, message: 'HM Studio 渠道不存在' };
    const key = db.select().from(channelApiKeys)
      .where(and(eq(channelApiKeys.id, keyId), eq(channelApiKeys.channelId, channelId)))
      .get();
    if (!key) throw { status: 404, message: 'API Key 不存在' };
    db.update(channelApiKeys).set({
      status: status === 1 ? 1 : 0,
      updatedAt: new Date().toISOString(),
    }).where(eq(channelApiKeys.id, keyId)).run();
    syncHmStudioPools();
  }

  static createChannel(data: any) {
    let { name, type, baseUrl, apiKey, modelMapping, supportedModels, priority, weight, maxRetries, timeout } = data;
    if(type===SUNO_CHANNEL_TYPE){baseUrl=sunoBase(baseUrl||'');apiKey=apiKey?.trim();maxRetries=0;}
    if (type === 'wanfeng') {
      try { baseUrl = wanfengBaseUrl(baseUrl || WANFENG_BASE_URL); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      maxRetries = 0;
    }
    if (type === ZHIYING_CHANNEL_TYPE) {
      baseUrl = zhiyingApiBase(baseUrl);
      maxRetries = 0;
    }
    if (type === 'yinhe') {
      try { baseUrl = yinheBase(baseUrl || '', false); }
      catch (error) { throw { status:400, message:(error as Error).message }; }
      maxRetries = 0;
    }
    if (type === 'muye') {
      try { baseUrl = muyeBase(baseUrl || ''); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      maxRetries = 0;
    }
    if (type === 'pokoo') {
      try { baseUrl = pokooBase(baseUrl || ''); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      maxRetries = 0;
    }
    if (type === 'maxforai') {
      try { baseUrl = maxforaiBase(baseUrl || ''); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      maxRetries = 0;
    }
    if (type === 'xdeal') {
      try { baseUrl = xdealBase(baseUrl || ''); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      maxRetries = 0;
    }
    if (type === 'arunos') {
      try { baseUrl = arunosBase(baseUrl || ''); }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
      if (typeof apiKey === 'string') apiKey = arunosApiKey(apiKey);
      maxRetries = 0;
    }
    if (type === 'apipath') { baseUrl = apipathBase(baseUrl || 'https://online.apipath.top'); maxRetries = 0; }
    if (type === 'blobdraw') {
      const alreadyHuss = isHussChannel({ baseUrl });
      type = HUSS_CHANNEL_TYPE;
      baseUrl = 'https://www.huss.top';
      if (!alreadyHuss) apiKey = '';
    }
    if (!name || (!baseUrl && !isMjChannel({ type }))) throw { status: 400, message: '渠道名称和 Base URL 不能为空' };

    const isWxHaidiYue = type === WX_HAIDIYUE_CHANNEL_TYPE;
    const isLongxia = isLongxiaChannel({ type, baseUrl });
    const isMiaowu = isMiaowuChannel({ type, baseUrl });
    const isHaya = isHayaChannel({ type, baseUrl });
    const miaowuMapping = modelMapping && Object.keys(modelMapping).length > 0
      ? modelMapping
      : Object.fromEntries(MIAOWU_DEFAULT_VIDEO_MODELS.map(modelId => [modelId, modelId]));
    const miaowuModels = Array.isArray(supportedModels) && supportedModels.length > 0
      ? supportedModels
      : [...MIAOWU_DEFAULT_VIDEO_MODELS];
    const result = db.insert(channels).values({
      name: isWxHaidiYue ? WX_HAIDIYUE_CHANNEL_NAME : name,
      type: isMegabyChannel({ type, baseUrl }) ? 'megaby' : isMjChannel({ type }) ? 'mj' : isFunAiChannel({ type, baseUrl }) ? 'funai' : isHussChannel({ type, baseUrl }) ? HUSS_CHANNEL_TYPE : isZonghengChannel({ type, baseUrl }) ? V6K_CHANNEL_TYPE : isHaya ? 'haya' : type || 'openai',
      baseUrl: isMegabyChannel({ type, baseUrl }) ? megabyBaseUrl(baseUrl) : isMjChannel({ type }) ? normalizeMjBaseUrl(baseUrl) : isAsyncVideoChannel({ type }) ? asyncVideoBaseUrl(baseUrl) : isFunAiChannel({ type, baseUrl }) ? funAiBaseUrl(baseUrl) : isHussChannel({ type, baseUrl }) ? hussApiBase(baseUrl) : isZonghengChannel({ type, baseUrl }) ? zonghengBaseUrl(baseUrl) : baseUrl,
      apiKey: type === 'hmstudio' ? '' : (apiKey || ''),
      modelMapping: JSON.stringify(isHaya ? (modelMapping && Object.keys(modelMapping).length ? modelMapping : Object.fromEntries(HAYA_MODEL_IDS.map(id => [id, hayaUpstreamModelId(id)]))) : isWxHaidiYue
        ? Object.fromEntries(WX_HAIDIYUE_MODELS.map(modelId => [modelId, modelId]))
        : isLongxia ? (modelMapping && Object.keys(modelMapping).length ? modelMapping : Object.fromEntries(LONGXIA_MODELS.map(id => [id, id])))
        : isMiaowu ? miaowuMapping : (modelMapping || {})),
      supportedModels: JSON.stringify(isHaya ? (supportedModels?.length ? supportedModels : HAYA_MODEL_IDS) : isWxHaidiYue
        ? [...WX_HAIDIYUE_MODELS]
        : isLongxia ? (supportedModels?.length ? supportedModels : [...LONGXIA_MODELS])
        : isMiaowu ? miaowuModels : (supportedModels || [])),
      priority: priority ?? 0,
      weight: weight ?? 1,
      concurrencyLimit: DEFAULT_HM_CONCURRENCY,
      maxRetries: type === 'image2pro' || type === 'minikey' || isMegabyChannel({ type, baseUrl }) || isHussChannel({ type, baseUrl }) || isMjChannel({ type }) || isAsyncVideoChannel({ type }) || isHaya || isFunAiChannel({ type, baseUrl }) ? 0 : maxRetries ?? 3,
      timeout: timeout ?? 120000,
      ...(type === SUNO_CHANNEL_TYPE ? { status: apiKey && data.status !== 0 ? 1 : 0 } : {}),
      faceSplitEnabled: isWxHaidiYue
        ? (data.faceSplitEnabled === 0 || data.faceSplitEnabled === false ? 0 : 1)
        : 0,
    }).run();
    const channelId = Number(result.lastInsertRowid);

    if (type === 'apipath') {
      try { saveApipathKeys(channelId, data); }
      catch (error) { db.delete(channels).where(eq(channels.id, channelId)).run(); throw error; }
    }

    if (type === 'hmstudio') {
      const entries = Array.isArray(data.apiKeys) ? data.apiKeys : (apiKey ? [{ apiKey, concurrencyLimit: data.concurrencyLimit }] : []);
      try {
        saveHmStudioKeys(channelId, entries, false);
      } catch (error) {
        db.delete(channels).where(eq(channels.id, channelId)).run();
        throw error;
      }
    }

    syncHmStudioPools();
    return channelId;
  }

  static updateChannel(id: number, data: any) {
    const channel = db.select().from(channels).where(eq(channels.id, id)).get();
    if (!channel) throw { status: 404, message: '渠道不存在' };
    if (data.type === 'blobdraw') data = { ...data, type: HUSS_CHANNEL_TYPE, baseUrl: 'https://www.huss.top',
      ...(isHussChannel({ baseUrl: data.baseUrl ?? channel.baseUrl }) ? {} : { apiKey: '' }), maxRetries: 0 };
    const nextType = data.type ?? channel.type;
    if (nextType === 'wanfeng') {
      try { data = { ...data, baseUrl: wanfengBaseUrl(data.baseUrl ?? channel.baseUrl), maxRetries: 0 }; }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (nextType !== channel.type && [nextType, channel.type].includes('wanfeng') && !data.apiKey) {
      data = { ...data, apiKey: '' };
    }
    if (nextType === ZHIYING_CHANNEL_TYPE) {
      data = { ...data, baseUrl: zhiyingApiBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }
    if (nextType !== channel.type && [nextType, channel.type].includes(ZHIYING_CHANNEL_TYPE) && !data.apiKey) {
      data = { ...data, apiKey: '' };
    }
    if (isMegabyChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      data = { ...data, type: 'megaby', baseUrl: megabyBaseUrl(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }
    if (nextType === 'image2pro' || nextType === 'minikey') data = { ...data, maxRetries: 0 };
    if(nextType===SUNO_CHANNEL_TYPE) data={...data,baseUrl:sunoBase(data.baseUrl??channel.baseUrl),maxRetries:0,
      ...(typeof data.apiKey==='string'?{apiKey:data.apiKey.trim()}:{})};

    if (isMjChannel({ type: nextType })) {
      data = { ...data, type: 'mj', baseUrl: normalizeMjBaseUrl(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }

    if (nextType === 'yinhe') {
      try { data = { ...data, baseUrl:yinheBase(data.baseUrl ?? channel.baseUrl, false), maxRetries:0 }; }
      catch (error) { throw { status:400, message:(error as Error).message }; }
    }
    if (nextType === 'muye') {
      try { data = { ...data, baseUrl: muyeBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 }; }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (nextType === 'pokoo') {
      try { data = { ...data, baseUrl: pokooBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 }; }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (nextType === 'maxforai') {
      try { data = { ...data, baseUrl: maxforaiBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 }; }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (nextType === 'xdeal') {
      try { data = { ...data, baseUrl: xdealBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 }; }
      catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (nextType === 'arunos') {
      try {
        data = {
          ...data,
          baseUrl: arunosBase(data.baseUrl ?? channel.baseUrl),
          maxRetries: 0,
          ...(typeof data.apiKey === 'string' ? { apiKey: arunosApiKey(data.apiKey) } : {}),
        };
      } catch (error) { throw { status: 400, message: (error as Error).message }; }
    }
    if (isAsyncVideoChannel({ type: nextType })) {
      data = { ...data, baseUrl: asyncVideoBaseUrl(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }

    if (isFunAiChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      data = { ...data, type: 'funai', baseUrl: funAiBaseUrl(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }
    if (isHussChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      data = { ...data, type: HUSS_CHANNEL_TYPE, baseUrl: hussApiBase(data.baseUrl ?? channel.baseUrl), maxRetries: 0 };
    }

    if (isZonghengChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      data = { ...data, type: V6K_CHANNEL_TYPE, baseUrl: zonghengBaseUrl(data.baseUrl ?? channel.baseUrl) };
    }
    const updates: Record<string, any> = {};
    if (data.name !== undefined) updates.name = data.name;
    if (data.type !== undefined) updates.type = data.type;
    if (data.baseUrl !== undefined) updates.baseUrl = data.baseUrl;
    if (data.apiKey !== undefined && nextType !== 'hmstudio') updates.apiKey = data.apiKey;
    if (nextType === 'hmstudio') updates.apiKey = '';
    if (data.modelMapping !== undefined) updates.modelMapping = JSON.stringify(data.modelMapping);
    if (data.supportedModels !== undefined) updates.supportedModels = JSON.stringify(data.supportedModels);
    if (data.priority !== undefined) updates.priority = data.priority;
    if (data.weight !== undefined) updates.weight = data.weight;
    if (data.maxRetries !== undefined) updates.maxRetries = data.maxRetries;
    if (data.timeout !== undefined) updates.timeout = data.timeout;
    if (data.status !== undefined) updates.status = data.status;
    if (nextType === WX_HAIDIYUE_CHANNEL_TYPE) {
      updates.name = WX_HAIDIYUE_CHANNEL_NAME;
      updates.supportedModels = JSON.stringify(WX_HAIDIYUE_MODELS);
      updates.modelMapping = JSON.stringify(Object.fromEntries(WX_HAIDIYUE_MODELS.map(modelId => [modelId, modelId])));
      updates.faceSplitEnabled = data.faceSplitEnabled !== undefined
        ? (data.faceSplitEnabled === 0 || data.faceSplitEnabled === false ? 0 : 1)
        : (channel.type === WX_HAIDIYUE_CHANNEL_TYPE ? channel.faceSplitEnabled : 1);
    } else if (channel.type === WX_HAIDIYUE_CHANNEL_TYPE) {
      updates.faceSplitEnabled = 0;
    }
    if (isLongxiaChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      const mapping = data.modelMapping ?? JSON.parse(channel.modelMapping || '{}');
      const modelIds = data.supportedModels ?? JSON.parse(channel.supportedModels || '[]');
      if (!mapping || Object.keys(mapping).length === 0) {
        updates.modelMapping = JSON.stringify(Object.fromEntries(LONGXIA_MODELS.map(id => [id, id])));
      }
      if (!Array.isArray(modelIds) || modelIds.length === 0) updates.supportedModels = JSON.stringify(LONGXIA_MODELS);
    }
    if (isMiaowuChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      const nextMapping = data.modelMapping;
      const nextModels = data.supportedModels;
      if (!nextMapping || Object.keys(nextMapping).length === 0) {
        updates.modelMapping = JSON.stringify(Object.fromEntries(MIAOWU_DEFAULT_VIDEO_MODELS.map(modelId => [modelId, modelId])));
      }
      if (!Array.isArray(nextModels) || nextModels.length === 0) {
        updates.supportedModels = JSON.stringify(MIAOWU_DEFAULT_VIDEO_MODELS);
      }
    }
    if (isHayaChannel({ type: nextType, baseUrl: data.baseUrl ?? channel.baseUrl })) {
      updates.type = 'haya'; updates.maxRetries = 0;
      // Empty supportedModels is intentional after discovery returns no available models.
      if (data.supportedModels === undefined && channel.type !== 'haya' && parseJsonArray(channel.supportedModels).length === 0) {
        updates.supportedModels = JSON.stringify(HAYA_MODEL_IDS);
        updates.modelMapping = JSON.stringify(Object.fromEntries(HAYA_MODEL_IDS.map(id => [id, hayaUpstreamModelId(id)])));
      }
    }
    updates.updatedAt = new Date().toISOString();

    if (nextType === 'apipath') { updates.maxRetries = 0; updates.baseUrl = apipathBase(String(data.baseUrl ?? channel.baseUrl)); }
    if (nextType === 'hmstudio') {
      if (Array.isArray(data.apiKeys)) {
        saveHmStudioKeys(id, data.apiKeys, true);
      } else if (data.apiKey) {
        saveHmStudioKeys(id, [{ apiKey: data.apiKey, concurrencyLimit: data.concurrencyLimit }], false);
      }
    }
    sqlite.transaction(() => {
      if (nextType === 'apipath') saveApipathKeys(id, data);
      db.update(channels).set(updates).where(eq(channels.id, id)).run();
    })();
    syncHmStudioPools();
  }

  static deleteChannel(id: number) {
    deleteArunosModelConfig(id);
    db.delete(apipathChannelKeys).where(eq(apipathChannelKeys.channelId, id)).run();
    db.delete(channelApiKeys).where(eq(channelApiKeys.channelId, id)).run();
    db.delete(channels).where(eq(channels.id, id)).run();
    syncHmStudioPools();
  }

  static async testChannel(id: number): Promise<{ success: boolean; message: string; durationMs: number }> {
    const channel = this.getChannelRaw(id);
    if (!channel) throw { status: 404, message: '渠道不存在' };
    if (!channel.apiKey && !(isApipathChannel(channel) && apipathKeys(id).some(k => k.status === 1))) throw { status: 400, message: '请先为渠道添加 API Key' };

    const start = Date.now();
    try {
      if (isApipathChannel(channel)) {
        const catalog = await (await import('./apipathCatalogService.js')).fetchApipathCatalog(channel);
        const message = '通联连接成功；' + catalog.summaries.join('；');
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if (channel.type === 'yinhe') {
        const rows = await (await import('./yinheCatalogService.js')).yinheCatalog(channel);
        const message = '银河鉴权成功，当前可用型号 ' + rows.filter(row => row.availability?.enabled !== false).length + ' 个';
        db.update(channels).set({ lastTestAt:new Date().toISOString(), lastTestResult:message }).where(eq(channels.id,id)).run();
        return { success:true, message, durationMs:Date.now() - start };
      }
      if (channel.type === 'muye') {
        const rows = await muyeCatalog(channel);
        const message = `Muye 鉴权成功，共 ${rows.length} 个视频与图片模型`;
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if (channel.type === 'pokoo') {
        const rows = await pokooCatalog(channel);
        const message = `Pokoo 鉴权成功，共 ${rows.length} 个视频与图片模型`;
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if (channel.type === 'maxforai') {
        const [rows, bal] = await Promise.all([maxforaiCatalog(channel), maxforaiBalance(channel)]);
        const balText = bal ? `，余额 ¥${bal.balance.toFixed(2)}` : '';
        const message = `MaxForAI 鉴权成功，共 ${rows.length} 个可用模型${balText}`;
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if (channel.type === 'xdeal') {
        const rows = await xdealCatalog(channel);
        const message = `Xdeal 鉴权成功，共 ${rows.length} 个视频与图片模型`;
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if (channel.type === 'arunos') {
        const [rows, bal] = await Promise.all([arunosCatalog(channel), arunosBalance(channel)]);
        const hasAstra = rows.some(row => row.id === ARUNOS_GPT63_ASTRA_MODEL_ID);
        const astraText = hasAstra
          ? `已授权 ${ARUNOS_GPT63_ASTRA_MODEL_ID}`
          : `当前 Key 未列出 ${ARUNOS_GPT63_ASTRA_MODEL_ID}`;
        const balText = bal
          ? (bal.unlimited
            ? '，额度不限'
            : `，余额 ¥${bal.balance.toFixed(2)}${bal.available !== null ? `（可用 ¥${bal.available.toFixed(2)}）` : ''}`)
          : '';
        const message = `Arunos 鉴权成功，${astraText}（共 ${rows.length} 个开放模型）${balText}`;
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: message }).where(eq(channels.id, id)).run();
        return { success: true, message, durationMs: Date.now() - start };
      }
      if(channel.type==='image2pro'){const entries=await image2proModels(channel);return {success:true,message:'Image2Pro 鉴权成功，共 '+entries.length+' 个文本、图片及视频模型',durationMs:Date.now()-start};}
      if(channel.type===SUNO_CHANNEL_TYPE) {
        const balance=await getSunoBalance(channel);
        const message='鉴权成功，可用上游余额 ¥'+balance;
        db.update(channels).set({lastTestAt:new Date().toISOString(),lastTestResult:message})
          .where(eq(channels.id,id)).run();
        return {success:true,message,durationMs:Date.now()-start};
      }
      if (channel.type === 'minikey') {
        const { listMinikeyCatalogOptions } = await import('./minikeyModelConfigurationService.js');
        const entries = await listMinikeyCatalogOptions(id);
        return { success:true,message:`miniKey 公开目录可访问，共 ${entries.length} 个型号；此检查不验证 Key 的生成权限。`,durationMs:Date.now()-start };
      }
      if (channel.type === ZHIYING_CHANNEL_TYPE || isMegabyChannel(channel) || isMjChannel(channel) || isAsyncVideoChannel(channel) || isHussChannel(channel) || isFunAiChannel(channel)) {
        let catalogSummary = '';
        if (channel.type === ZHIYING_CHANNEL_TYPE) {
          const { fetchZhiyingVideoModels } = await import('./zhiyingCatalogService.js');
          const { available, warnings } = await fetchZhiyingVideoModels(channel, true);
          if (!available.length) throw new Error(warnings.join(' ') || '智赢模型目录已返回，此 Key 暂无已接入的视频型号');
          catalogSummary = '可用型号：' + available.join('、') + (warnings.length ? '。' + warnings.join(' ') : '');
        } else if (isMegabyChannel(channel)) {
          const bindings = channelCatalogBindings(sqlite, channel);
          if (!(await fetchMegabyVideoModels(channel, fetch, bindings && [...bindings.values()])).length) {
            throw new Error('该 Key 未开放已配置的 Megaby 视频模型，请检查模型授权');
          }
        } else if (isMjChannel(channel)) {
          if (!(await fetchMjModels(channel)).length) throw new Error('该 Key 未提供 mj_imagine 模型，请检查模型授权');
        } else if (isAsyncVideoChannel(channel)) {
          const discovered = await fetchAsyncVideoModels(channel);
          const names = discovered.map(model => model.name);
          const configured = [...new Set(Object.values(parseJsonObject(channel.modelMapping)))];
          const missing = configured.filter(name => !names.includes(name));
          catalogSummary = upstreamDiagnostic('Vx-乐', '模型目录核对', { message:
            '上游返回 name（共 ' + names.length + ' 个，最多展示前 20 个）=' + JSON.stringify(names.slice(0, 20))
            + (missing.length ? '；当前映射未在目录中列出=' + JSON.stringify(missing) : '') }, channel.apiKey);
          if (!names.length || missing.length) throw new AsyncVideoCatalogError(catalogSummary);
        }
        else if (isFunAiChannel(channel)) await fetchFunAiModels(channel); else await fetchHussModelIds(channel);
        const durationMs = Date.now() - start;
        const result = { success: true, message: 'success:' + durationMs + 'ms' + (catalogSummary ? '；' + catalogSummary : ''), durationMs };
        db.update(channels).set({ lastTestAt: new Date().toISOString(), lastTestResult: result.message }).where(eq(channels.id, id)).run();
        return result;
      }
      const isGemini = channel.type === 'gemini';
      const baseUrl = isGemini ? normalizeGeminiBaseUrl(channel.baseUrl) : channel.baseUrl.replace(/\/+$/, '');
      const effectiveKey = isGemini
        ? (getRotatableGeminiKeysForChannel(channel.id, channel.apiKey)[0]?.apiKey || channel.apiKey)
        : channel.apiKey;
      const url = isGemini
        ? `${baseUrl}/v1beta/models?pageSize=200`
        : isZonghengChannel(channel) ? zonghengBaseUrl(channel.baseUrl) + '/v1/models' : isHayaChannel(channel) ? hayaApiBaseUrl(channel.baseUrl) + '/v1/models' : isLongxiaChannel(channel)
        ? longxiaApiBaseUrl(channel.baseUrl) + '/v1/models'
        : isMiaowuChannel(channel)
        ? miaowuVideoModelListUrl(baseUrl)
        : isWxHaidiYueChannel(channel) && /\/v1$/i.test(baseUrl)
          ? `${baseUrl}/models`
          : `${baseUrl}/v1/models`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), channel.timeout || 15000);
      const response = await fetch(url, {
        headers: isGemini ? { 'x-goog-api-key': effectiveKey } : { Authorization: `Bearer ${effectiveKey}` },
        signal: controller.signal,
      });
      clearTimeout(timer);

      const durationMs = Date.now() - start;
      const result = response.ok
        ? { success: true, message: `success:${durationMs}ms`, durationMs }
        : { success: false, message: await responseDiagnostic(channel.type, '测试连接', response, channel.apiKey), durationMs };
      db.update(channels).set({
        lastTestAt: new Date().toISOString(),
        lastTestResult: result.message,
      }).where(eq(channels.id, id)).run();
      return result;
    } catch (error: any) {
      const durationMs = Date.now() - start;
      const message = (isAsyncVideoChannel(channel) && error instanceof AsyncVideoCatalogError) || (channel.type === ZHIYING_CHANNEL_TYPE && error instanceof Error)
        ? error.message : transportDiagnostic(channel.type, '测试连接', error, channel.apiKey);
      db.update(channels).set({
        lastTestAt: new Date().toISOString(),
        lastTestResult: message,
      }).where(eq(channels.id, id)).run();
      return { success: false, message, durationMs };
    }
  }

  static async syncModels(id: number): Promise<{ count: number; added: number; models: string[]; warnings?: string[] }> {
    const original=this.getChannelRaw(id);
    if (original?.type === 'wanfeng') {
      const { wanfengVideoCatalog } = await import('./wanfengCatalogService.js');
      const entries = await wanfengVideoCatalog();
      const models = entries.map(entry => entry.id);
      const missing = [...new Set(Object.values(parseJsonObject(original.modelMapping)))].filter(id => !models.includes(id));
      const warnings = ['晚风公开目录已刷新。请在“模型与参数”选择型号并应用最新参数，原映射、售价和启用状态均已保留。'];
      if (missing.length) warnings.push('公开目录未列出已映射的型号：' + missing.join('、'));
      return { count: models.length, added: 0, models, warnings };
    }
    if(original?.type===SUNO_CHANNEL_TYPE) {
      if(!original.apiKey?.trim())throw {status:400,message:'请先为渠道添加 API Key'};
      const {syncSunoMusicModels}=await import('./musicModelRegistry.js');
      return syncSunoMusicModels(original);
    }
    const result = await this.syncChannelModels(id);
    const saved = this.getChannelRaw(id);
    if (!saved) return result;
    const removed = pruneChannelCatalogBindings(sqlite, saved);
    if (!removed.length) return result;
    const supported: string[] = JSON.parse(this.getChannelRaw(id)!.supportedModels);
    const models = result.models.filter(model => supported.includes(model));
    return { ...result, count: models.length, models, warnings: [...(result.warnings || []),
      `已归档并解除 ${removed.length} 个未接入型号的旧关联：${removed.slice(0, 8).join('、')}${removed.length > 8 ? '等' : ''}`] };
  }

  private static async syncChannelModels(id: number): Promise<{ count: number; added: number; models: string[]; warnings?: string[] }> {
    const channel = this.getChannelRaw(id);
    if (!channel) throw { status: 404, message: '渠道不存在' };
    if (channel.type === 'yinhe') return (await import('./yinheCatalogService.js')).syncYinheModels(channel);
    if (channel.type === 'muye') return (await import('./muyeCatalogService.js')).syncMuyeModels(channel);
    if (channel.type === 'pokoo') return (await import('./pokooCatalogService.js')).syncPokooModels(channel);
    if (channel.type === 'maxforai') return (await import('./maxforaiCatalogService.js')).syncMaxforaiModels(channel);
    if (channel.type === 'xdeal') return (await import('./xdealCatalogService.js')).syncXdealModels(channel);
    if (channel.type === 'arunos') return (await import('./arunosCatalogService.js')).syncArunosModels(channel);
    if (isApipathChannel(channel)) return (await import('./apipathCatalogService.js')).syncApipathModels(channel);
    if (!channel.apiKey) throw { status: 400, message: '请先为渠道添加 API Key' };
    if(channel.type==='image2pro'){const {syncImage2proModels}=await import('./image2proCatalogService.js');return syncImage2proModels(channel);}
    if (channel.type === 'minikey') {
      const { listMinikeyModelConfigurations, listMinikeyCatalogOptions } = await import('./minikeyModelConfigurationService.js');
      await listMinikeyCatalogOptions(id);
      const saved = listMinikeyModelConfigurations(id).map(r=>r.modelId);
      return {count:saved.length,added:0,models:saved,warnings:['请使用“模型与参数”添加或编辑 miniKey 型号。已有图片和视频的规格、售价和开关均保留。']};
    }
    if (channel.type === ZHIYING_CHANNEL_TYPE) {
      const { syncZhiyingModels } = await import('./zhiyingCatalogService.js');
      return syncZhiyingModels(channel);
    }
    // Pidoi's /v1/models endpoint is a general catalog and currently returns video
    // products for the same account. This channel is deliberately image-only; a
    // generic replacement would remove gpt-image-2 and disable image generation.
    if (isDedicatedPidoiImageChannel(channel)) {
      db.update(channels).set({
        supportedModels: JSON.stringify([PIDOI_IMAGE_MODEL]),
        modelMapping: JSON.stringify({ [PIDOI_IMAGE_MODEL]: PIDOI_IMAGE_MODEL }),
        updatedAt: new Date().toISOString(),
      }).where(eq(channels.id, id)).run();
      return {
        count: 1,
        added: 0,
        models: [PIDOI_IMAGE_MODEL],
        warnings: ['Pidoi 图片渠道是独立图片线路，已保留 gpt-image-2，未导入通用视频模型。'],
      };
    }

    if (isZonghengChannel(channel)) return syncV6kVideoModels(channel);

    if (isMegabyChannel(channel)) {
      const { syncMegabyModels } = await import('./megabyCatalogService.js');
      return syncMegabyModels(channel);
    }

    if (isMjChannel(channel)) {
      const { syncMjModels } = await import('./channelCatalogSync.js');
      return syncMjModels(channel);
    }

    if (isAsyncVideoChannel(channel)) {
      const { syncAsyncVideoModels } = await import('./asyncVideoCatalogService.js');
      return syncAsyncVideoModels(channel);
    }

    if (isFunAiChannel(channel)) {
      const { syncFunAiModels } = await import('./channelCatalogSync.js');
      return syncFunAiModels(channel);
    }
    if (isHussChannel(channel)) {
      const { syncHussModels } = await import('./hussCatalogService.js');
      return syncHussModels(channel);
    }

    // 该渠道只暴露本站独立的海底月模型，不允许“同步模型”加入其他上游模型。
    if (isWxHaidiYueChannel(channel)) {
      db.update(channels).set({
        supportedModels: JSON.stringify(WX_HAIDIYUE_MODELS),
        modelMapping: JSON.stringify(Object.fromEntries(WX_HAIDIYUE_MODELS.map(modelId => [modelId, modelId]))),
        updatedAt: new Date().toISOString(),
      }).where(eq(channels.id, id)).run();
      return { count: WX_HAIDIYUE_MODELS.length, added: 0, models: [...WX_HAIDIYUE_MODELS] };
    }

    const isGemini = channel.type === 'gemini';
    const effectiveKey = isGemini
      ? (getRotatableGeminiKeysForChannel(channel.id, channel.apiKey)[0]?.apiKey || channel.apiKey)
      : channel.apiKey;
    const url = isGemini
      ? `${normalizeGeminiBaseUrl(channel.baseUrl)}/v1beta/models?pageSize=200`
      : isHayaChannel(channel) ? hayaApiBaseUrl(channel.baseUrl) + '/v1/models' : isLongxiaChannel(channel)
        ? longxiaApiBaseUrl(channel.baseUrl) + '/v1/models'
        : isMiaowuChannel(channel)
      ? miaowuVideoModelListUrl(channel.baseUrl)
      : channel.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '') + '/v1/models';
    const response = await fetch(url, {
      headers: isGemini ? { 'x-goog-api-key': effectiveKey } : { Authorization: `Bearer ${effectiveKey}` },
      signal: AbortSignal.timeout(channel.timeout || 30_000),
    });
    if (!response.ok) {
      throw { status: 502, upstreamStatus: response.status, message: await responseDiagnostic(channel.type, '同步模型', response, effectiveKey) };
    }

    const payload = await diagnosticJson(channel.type, '同步模型响应', response, effectiveKey);
    if (payload?.error) throw { status: 502, upstreamStatus: response.status, message: upstreamDiagnostic(channel.type, '同步模型', payload, effectiveKey, response.status) };
    const rawModels = Array.isArray(payload) ? payload
      : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.models) ? payload.models
      : [];
    if (channel.type === 'hmstudio') {
      // Do not replace the current catalog on an unrecognized upstream response.
      if (!Array.isArray(payload) && !Array.isArray(payload?.data) && !Array.isArray(payload?.models)) {
        throw { status: 502, message: 'HM Studio 同步模型响应缺少模型列表，原配置未修改' };
      }
      const { registerHmStudioCatalog } = await import('./hmStudioCatalogService.js');
      return registerHmStudioCatalog(channel, rawModels);
    }
    if (!Array.isArray(payload) && !Array.isArray(payload?.data) && !Array.isArray(payload?.models))
      throw { status: 502, message: '同步模型响应缺少模型列表，原配置未修改' };
    const isSiYueTian = isSiYueTianVideoHost(channel.baseUrl);
    const bindings = isSiYueTian ? siYueTianMappedBindings(sqlite, channel.id, channel.modelMapping)
      : channelCatalogBindings(sqlite, channel) ?? configuredSyncBindings(channel);
    let ignored = 0;
    const normalized = rawModels.flatMap((item: any) => {
      const rawValue = typeof item === 'string' ? item : item?.id || item?.model || item?.model_id || (isGemini ? item?.name : '');
      const value = isGemini && typeof rawValue === 'string' ? rawValue.replace(/^models\//, '') : rawValue;
      if (typeof value !== 'string' || !value.trim()) throw { status: 502, message: '同步模型列表包含无效模型标识，原配置未修改' };
      const rawModelId = value.trim();
      const approved = [...bindings].filter(([, upstream]) => upstream === rawModelId);
      if (!approved.length) { ignored++; return []; }
      const modelId = isHayaChannel(channel) ? hayaPublicModelId(rawModelId) : rawModelId;
      const displayName = isHayaChannel(channel) && modelId === HAYA_XG_SEEDANCE_20_MODEL ? modelId
        : String(typeof item === 'string' ? item : item.display_name || item.name || modelId).trim();
      const explicitType = String(typeof item === 'object' ? item.type || item.category || '' : '').toLowerCase();
      const knownVideo = isHayaChannel(channel) || isLongxiaChannel(channel) || isMiaowuChannel(channel)
        || channel.type === 'snumom' && (SNUMOM_VIDEO_MODELS as readonly string[]).includes(modelId);
      const capability = channel.type === 'snumom' && snumomImageLimits(rawModelId) ? 'image' : knownVideo ? 'video' : explicitType.includes('tts') || /tts|speech/i.test(modelId)
        ? 'tts'
        : explicitType.includes('lip') || /lip-sync/i.test(modelId)
        ? 'lip_sync'
        : explicitType.includes('video') || /video|seedance/i.test(modelId)
          ? 'video'
          : explicitType.includes('image') || /image|jimeng|banana/i.test(modelId)
            ? 'image'
            : 'text';
      return approved.map(([id]) => ({ modelId: id, displayName: id === rawModelId ? displayName || id : id, capability }));
    }).filter((item: any) => item.modelId
      && (!isRetiredVideoModel(item.modelId) || isSnumomReconnectChannel(channel) && reconnectedSnumomModels(sqlite).has(item.modelId))
      && (!isHayaChannel(channel) || HAYA_MODEL_IDS.includes(item.modelId) || isBbHssKkEntry(item.modelId)));

    const unique = [...new Map(normalized.map((item: any) => [item.modelId, item])).values()] as Array<{
      modelId: string; displayName: string; capability: string;
    }>;
    const warnings = [`${isSiYueTian ? '仅同步已有有效模型映射的型号' : '仅同步已接入或明确配置的型号'}，忽略其他型号 ${ignored} 个；保留现有价格和启用状态。`];
    if (!unique.length && !isSiYueTian) return { count: 0, added: 0, models: [], warnings };
    return db.transaction(tx => {
      const current = tx.select().from(channels).where(eq(channels.id, id)).get();
      if (!current || current.apiKey !== channel.apiKey || current.baseUrl !== channel.baseUrl || current.type !== channel.type
        || current.supportedModels !== channel.supportedModels || current.modelMapping !== channel.modelMapping)
        throw { status: 409, message: '同步期间渠道配置已变化，原配置未修改，请重新同步' };
      let added = 0;
      if (isSiYueTian) {
        const removed = pruneSiYueTianCatalogBindings(sqlite, channel.id);
        if (removed.length) warnings.push(`已归档并解除 ${removed.length} 个未接入型号的渠道关联：${removed.join('、')}`);
      }
      const skipped = new Set<string>();
      if (isSiYueTianVideoHost(channel.baseUrl)) for (const model of SI_YUE_TIAN_MANAGED_VIDEO_MODELS) {
        if (!unique.some(item => item.modelId === model)) continue;
        try {
          added += ensureSiYueTianMinimaxModel(sqlite, channel.id, model);
        } catch (error) {
          if (!(error instanceof SiYueTianCatalogConflictError)) throw error;
          skipped.add(model);
          warnings.push(`已跳过 ${model}：${error.message}`);
        }
      }
      const synced = unique.filter(item => !skipped.has(item.modelId));
      if (!synced.length) return { count: 0, added: 0, models: [], warnings };
      for (const item of synced) {
        if (isHayaChannel(channel) && item.modelId === HAYA_XG_SEEDANCE_20_MODEL
          && !db.select().from(modelPricing).where(eq(modelPricing.modelPattern, item.modelId)).get()) {
          const spec = getHayaVideoSpec(item.modelId)!;
          db.insert(modelPricing).values({ modelPattern: item.modelId, billingType: spec.billingType, inputPrice: spec.price,
            extraParams: JSON.stringify({ category: 'video' }) }).run();
        }
        const existing = db.select().from(models).where(eq(models.modelId, item.modelId)).get();
        if (!existing) {
          db.insert(models).values({
            provider: channel.type,
            modelId: item.modelId,
            displayName: item.displayName,
            description: `由 ${channel.name} 同步`,
            capabilities: JSON.stringify([item.capability]),
            isActive: 0,
          }).run();
          added++;
        } else if (item.capability === 'tts' && existing.capabilities !== JSON.stringify(['tts'])
          && !(isSiYueTian && existing.provider === 'siyuetian' && JSON.parse(existing.capabilities).includes('video'))) {
          db.update(models).set({ capabilities: JSON.stringify(['tts']) }).where(eq(models.id, existing.id)).run();
        }
      }

      const modelIds = synced.map(item => item.modelId);
      const saved = tx.select().from(channels).where(eq(channels.id, id)).get()!;
      const mapping = JSON.parse(saved.modelMapping || '{}');
      for (const modelId of modelIds) if (!Object.hasOwn(mapping, modelId)) mapping[modelId] = bindings.get(modelId)!;
      db.update(channels).set({
        supportedModels: JSON.stringify([...new Set([...JSON.parse(saved.supportedModels), ...modelIds])]),
        modelMapping: JSON.stringify(mapping),
        updatedAt: new Date().toISOString(),
      }).where(eq(channels.id, id)).run();
      if (isHayaChannel(channel) && modelIds.some(isBbHssKkEntry)) ensureBbHssMoMapping(sqlite, channel.id);
      return { count: modelIds.length, added, models: modelIds, warnings };
    });
  }
}
import { upstreamDiagnostic, responseDiagnostic, transportDiagnostic, diagnosticJson } from './upstreamDiagnostic.js';
