import { validateSnumomImage } from '../../shared/snumomImage.js';
import { validateSnumomConfiguration } from '../../shared/snumomConfiguration.js';
import { isSiYueTianManagedVideoModel, siYueTianManagedVideoInputErrors } from '../../shared/siYueTianManagedVideo.js';
import { isSiYueTianVideoHost } from '../../shared/siYueTianMinimax.js';
import { CHANNEL_MODEL_ROUTE_PREFIX, FUNAI_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { validateFunAiConfiguration, FUNAI_MODEL_PREFIX } from '../../shared/funAi.js';
import { KK_VIDEO_MODEL, KK_VIDEO_SOURCES } from '../../shared/kkVideoRouting.js';
import { HUSS_MJ_MODEL } from '../../shared/hussMidjourney.js';
import { bbHssKkManaged } from './bbHssKkMigration.js';
import { matchesBbHssSource } from './bbHssSourcePolicy.js';
import type { ModelAvailability } from '../../shared/upstreamAvailability.js';
import { isRetiredVideoModel, isReconnectedSnumomRoute, isSnumomReconnectChannel, RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { isBlockedRetiredVideoModel } from './snumomReconnectedModels.js';
import { APIPATH_SUNBURST } from '../../shared/apipathImageSizes.js';
import { APIPATH_VIDEO_FIELDS, APIPATH_VIDEO_MODES } from './apipathAdapter.js';
import { createVideoAliasChecker } from './modelSaleService.js';
import { MJ_OVERFLOW_VIDEO_MODEL } from './videoFailoverService.js';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models, settings } from '../db/schema.js';
import { ChannelService } from './channelService.js';
import { allowsChannelModelConfigurationRoute } from './channelCatalogBindings.js';
import { resolveRenamedModelId } from './renamedModelIds.js';
import { allowsDuration, routingMismatches, routeRequestCost, canShareImageAliases, type ModelSpecification, type ModelRoute, type RoutingInput, type ModelInputLimits } from '../../shared/modelRouting.js';

const CONFIG_KEY = 'model_specification_routes_v1';
const HEALTH_KEY = 'model_specification_health_v1';
export type RouteHealth = { failures: number; successes: number; generationFailures: number; state: 'healthy' | 'cooldown' | 'blocked'; retryAt: number; probeUntil?: number; lastError: string; updatedAt: string };
export type RouteCandidate = { route: ModelRoute; channel: any; cost: number | null; healthKey: string };
const error = (message: string, status = 400) => Object.assign(new Error(message), { status });
function read<T>(key: string, fallback: T): T {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  return row ? JSON.parse(row.value) : fallback;
}
function write(key: string, value: unknown) {
  db.insert(settings).values({ key, value: JSON.stringify(value), label: key === CONFIG_KEY ? '模型规格与渠道线路' : '模型线路健康状态' })
    .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(value), updatedAt: new Date().toISOString() } }).run();
}
export function getModelSpecifications(): ModelSpecification[] { return read(CONFIG_KEY, []); }
export function getModelSpecification(modelId: string) {
  const specs = getModelSpecifications();
  const exact = specs.find(spec => spec.modelId === modelId);
  if (exact) return exact;
  const canonical = resolveRenamedModelId(modelId);
  return specs.find(spec => spec.modelId === canonical);
}
export function hiddenRouteModelIds(): Set<string> {
  const specs = getModelSpecifications(), publicIds = new Set(specs.map(spec => spec.modelId));
  const check = createVideoAliasChecker();
  return new Set(specs.flatMap(spec => spec.aliases.filter(id => !check(spec, id))).filter(id => !publicIds.has(id)));
}
export function validateLimits(l: ModelInputLimits) {
  if (!l || typeof l !== 'object') throw error('必须填写输入限制');
  if (l.maxReferences !== undefined && (!Number.isInteger(l.maxReferences) || l.maxReferences < 0 || l.maxReferences > 300)) throw error('素材合计上限必须为 0–300 的整数');
  if (l.outputsPerTask !== undefined && (!Number.isInteger(l.outputsPerTask) || l.outputsPerTask < 1 || l.outputsPerTask > 4 || l.maxOutputs !== l.outputsPerTask)) throw error('原生图片任务的输出数量必须为 1–4，且与输出上限一致');
  for (const key of ['maxImages', 'maxVideos', 'maxAudios', 'maxOutputs', 'minImages'] as const) {
    if (!Number.isInteger(l[key]) || l[key] < 0 || l[key] > 100 || (key === 'maxOutputs' && l[key] < 1)) throw error(key + ' 必须是有效数量');
  }
  if (l.minImages > l.maxImages) throw error('最少图片数不能超过上限');
  for (const key of ['resolutions', 'ratios', 'qualities'] as const) {
    if (!Array.isArray(l[key]) || l[key].length > 50 || (key !== 'qualities' && !l[key].length) || !l[key].every(v => typeof v === 'string' && v.trim() && v.length <= 80)) throw error(key + ' 必须是文本数组');
  }
  if (typeof l.firstFrame !== 'boolean' || typeof l.lastFrame !== 'boolean') throw error('首尾帧选项必须是布尔值');
  const d = l.duration;
  if (!d || !['range', 'fixed', 'options'].includes(d.mode) || ![d.min, d.max, d.step].every(Number.isFinite)
    || (d.max - d.min) / d.step > 3600 || d.min <= 0 || d.max < d.min || d.max > 3600 || d.step <= 0 || !Array.isArray(d.values)
    || !d.values.every(v => Number.isFinite(v) && v > 0 && v <= 3600) || (d.mode === 'options' && !d.values.length)) throw error('时长规则无效');
  if (l.defaultSeconds !== undefined && !allowsDuration(d, l.defaultSeconds)) throw error('默认时长必须属于允许的时长范围');
}
export function saveModelSpecification(value: ModelSpecification): ModelSpecification {
  if (!value || typeof value.modelId !== 'string' || !['image', 'video'].includes(value.kind) || typeof value.enabled !== 'boolean') throw error('规格定义无效');
  const rows = db.select().from(models).all(), model = rows.find(m => m.modelId === value.modelId);
  if (!model || !JSON.parse(model.capabilities).some((cap: string) => cap === value.kind || (value.kind === 'image' && cap === 'image_gen'))) throw error('请先创建对应的图片或视频模型');
  validateLimits(value.limits);
  const multiResolutionSunburst = value.routes?.length > 0 && value.routes.every(route => route.upstreamModel === APIPATH_SUNBURST) && model.provider === 'apipath'
    && value.limits.resolutions.length > 0 && value.limits.resolutions.every(r => ['1K', '2K', '4K'].includes(r));
  const manualFunAiImage = model.provider === 'funai' && value.routes?.length > 0
    && value.routes.every(r => r.funai && typeof r.id === 'string' && r.id.startsWith(FUNAI_MODEL_ROUTE_PREFIX));
  if (value.kind === 'image' && model.provider !== 'muye' && model.provider !== 'image2pro' && model.provider !== 'snumom' && value.limits.resolutions.length !== 1 && !manualFunAiImage && !multiResolutionSunburst && !(value.modelId === HUSS_MJ_MODEL && model.provider === 'huss' && value.limits.resolutions.length > 0 && value.limits.resolutions.every(r => ['1K','2K'].includes(r)))) throw error('图片入口必须固定一个输出分辨率，请为不同分辨率分别创建规格');
  if (value.imageFamily !== undefined && (value.kind !== 'image' || typeof value.imageFamily !== 'string' || !value.imageFamily.trim() || value.imageFamily !== value.imageFamily.trim() || value.imageFamily.length > 100)) throw error('所属图片模型无效');
  if (value.limits.maxOutputs > (value.kind === 'image' ? 4 : 1)) throw error('图片每次最多 4 张，视频每次只支持 1 条');
  if (!Array.isArray(value.aliases) || !value.aliases.every(id => typeof id === 'string' && rows.some(m => m.modelId === id && JSON.parse(m.capabilities).includes(value.kind)))) throw error('关联的旧模型不存在或生成类型不一致');
  const checkAlias = createVideoAliasChecker();
  for (const id of value.aliases) { const reason = checkAlias(value, id); if (reason) throw error('旧入口 ' + id + '：' + reason); }
  if (!Array.isArray(value.routes) || value.routes.length > 100) throw error('线路列表无效');
  const specs = getModelSpecifications(), previous = specs.find(s => s.modelId === value.modelId), other = specs.filter(s => s.modelId !== value.modelId);
  if (previous?.imageFamily && (previous.imageFamily !== value.imageFamily || previous.limits.resolutions[0].toLowerCase() !== value.limits.resolutions[0].toLowerCase())) throw error('已保存图片规格的所属模型与输出分辨率不能修改，请创建另一规格');
  if (other.some(s => s.aliases.includes(value.modelId) || value.aliases.includes(s.modelId) || s.aliases.some(id => value.aliases.includes(id)) && !canShareImageAliases(s, value))) throw error('模型已被其他规格关联');
  if (value.imageFamily && other.some(s => s.imageFamily === value.imageFamily && s.limits.resolutions[0].toLowerCase() === value.limits.resolutions[0].toLowerCase())) throw error('该图片模型的此分辨率规格已存在');
  const channelRows = db.select().from(channels).all(), ids = new Set<string>();
  const routes = value.routes.map(r => {
    validateLimits(r.limits);
    const ch = channelRows.find(c => c.id === r.channelId);
    if (r.funai || typeof r.id === 'string' && r.id.startsWith(FUNAI_MODEL_ROUTE_PREFIX)) {
      if (ch?.type !== 'funai' || !r.funai || typeof r.id !== 'string' || !r.id.startsWith(FUNAI_MODEL_ROUTE_PREFIX)
        || r.executionModel !== value.modelId || value.modelId.startsWith(FUNAI_MODEL_PREFIX)) throw error('FunAI 模型与渠道线路不匹配');
      try {
        validateFunAiConfiguration(r.upstreamModel, value.kind, r.funai, r.limits);
        if (value.routes.length === 1) validateFunAiConfiguration(r.upstreamModel, value.kind, r.funai, value.limits);
      } catch (e: any) { throw error(e.message); }
    }
    if (r.muye && (ch?.type !== 'muye' || !Array.isArray(r.muye.capabilities) || !r.muye.modes || !Array.isArray(r.muye.ratios))) throw error('牧野渠道或规格配置无效');
    if (r.huss && (ch?.type!=='huss'||value.kind!=='video'||r.huss.protocol!=='unified-v1')) throw error('HUSS 统一视频协议配置无效');
    if(r.apipath && (ch?.type!=='apipath'||value.kind!=='video'||!Array.isArray(r.apipath.fields)||!Array.isArray(r.apipath.modes)
      || !r.apipath.modes.length && !(r.apipath.modeOptional===true && !r.apipath.fields.includes('generation_mode'))
      || r.apipath.modeOptional!==undefined && typeof r.apipath.modeOptional!=='boolean'
      || r.apipath.maxPromptChars!==undefined && (!Number.isSafeInteger(r.apipath.maxPromptChars)||r.apipath.maxPromptChars<1||r.apipath.maxPromptChars>100000)
      ||r.apipath.fields.some(v=>!APIPATH_VIDEO_FIELDS.includes(v))||r.apipath.modes.some(v=>!APIPATH_VIDEO_MODES.includes(v))||typeof r.apipath.checkedAt!=='string'))throw error('Vx-魅影视频协议配置无效');
    if (value.kind === 'image' && ch?.type==='snumom') {
      try { validateSnumomImage(r.upstreamModel,r.limits); } catch(e:any) { throw error(e.message); }
    }
    if (r.snumom) {
      if (ch?.type !== 'snumom' || value.kind !== 'video') throw error('snumom 配置只能关联 snumom 视频线路');
      validateSnumomConfiguration(r.limits, r.snumom);
    }
    if (r.siYueTianVideo !== undefined && (r.siYueTianVideo !== true || value.kind !== 'video'
      || ch?.type !== 'openai' || !isSiYueTianVideoHost(ch.baseUrl))) throw error('四月天异步视频线路配置无效');
    if (r.minikey && (ch?.type !== 'minikey' || !['banana','size'].includes(r.minikey.imageProtocol)
      || r.minikey.upstreamChannel !== null && (!Number.isSafeInteger(r.minikey.upstreamChannel) || r.minikey.upstreamChannel <= 0))) throw error('miniKey 线路参数无效');
    if(bbHssKkManaged(sqlite,value.modelId)&&!matchesBbHssSource(sqlite,value.modelId,r,ch?.type))throw error('BB/HSS 线路与当前来源不一致，请先使用来源切换保存');
    if (!ch || typeof r.executionModel !== 'string' || !r.executionModel.trim() || typeof r.upstreamModel !== 'string' || !r.upstreamModel.trim()) throw error('线路渠道、执行模型和上游模型不能为空');
    if (typeof r.enabled !== 'boolean' || !Number.isFinite(r.priority)) throw error('线路开关或顺序无效');
    if (!['per_call', 'per_second', 'per_image', 'unknown'].includes(r.costUnit) || (r.cost !== null && (!Number.isFinite(r.cost) || r.cost < 0))) throw error('线路成本无效');
    if (!r.resolutionCosts || typeof r.resolutionCosts !== 'object' || Array.isArray(r.resolutionCosts) || !Object.values(r.resolutionCosts).every(v => Number.isFinite(v) && v >= 0)) throw error('分辨率成本无效');
    if (value.kind === 'video' && r.costUnit === 'per_image' || value.kind === 'image' && r.costUnit === 'per_second') throw error('上游成本单位与生成类型不一致');
    if (r.costUnit === 'unknown' && (r.cost !== null || Object.keys(r.resolutionCosts).length)) throw error('请先确认上游成本单位，再填写成本金额');
    if (r.id && (typeof r.id !== 'string' || r.id.length > 100)) throw error('线路 ID 无效');
    const id = r.id || randomUUID();
    if (ids.has(id)) throw error('线路 ID 重复');
    ids.add(id); return { ...r, id };
  });
  if (JSON.stringify(value.kkRouting) !== JSON.stringify(previous?.kkRouting)) throw error('请使用 KK 分流设置修改首选线路和分流开关');
  const result: ModelSpecification = { ...(previous?.kkRouting ? { kkRouting: previous.kkRouting } : {}), ...(value.imageFamily ? { imageFamily: value.imageFamily.trim() } : {}), modelId: value.modelId, kind: value.kind, enabled: value.enabled, limits: value.limits, aliases: [...new Set(value.aliases)].filter(id => id !== value.modelId), routes };
  sqlite.transaction(() => write(CONFIG_KEY, [...other, result]))(); return result;
}
export function detachModelRoutes(modelId: string, channelId: number) {
  const specs = getModelSpecifications();
  const spec = specs.find(s => s.modelId === modelId);
  if (!spec) return false;
  spec.routes = spec.routes.filter(route => route.channelId !== channelId);
  write(CONFIG_KEY, specs);
  return spec.routes.length > 0;
}
export function deleteModelSpecification(modelId: string) { write(CONFIG_KEY, getModelSpecifications().filter(s => s.modelId !== modelId)); }
export function getRouteHealth() {
  const health = read<Record<string, RouteHealth>>(HEALTH_KEY, {});
  let changed = false;
  // Automatic failures are diagnostic only. Release historical cooldowns and locks.
  for (const item of Object.values(health)) if (item.state !== 'healthy' || item.retryAt || item.probeUntil) {
    item.state = 'healthy';
    item.retryAt = 0;
    item.probeUntil = 0;
    changed = true;
  }
  if (changed) write(HEALTH_KEY, health);
  return health;
}
export function routeHealthKey(route: ModelRoute, apiKeyId?: number | null) { return route.channelId + ':' + (apiKeyId || 0) + ':' + route.upstreamModel; }
export function resetRouteHealth(key: string) { const health = getRouteHealth(); delete health[key]; write(HEALTH_KEY, health); }
export function noteRouteResult(key: string, ok: boolean, message = '', _blocked = false, generation = false) {
  const health = getRouteHealth();
  const old = health[key] || { failures: 0, successes: 0, generationFailures: 0, state: 'healthy', retryAt: 0, lastError: '', updatedAt: '' };
  const failures = ok ? 0 : old.failures + 1;
  health[key] = { ...old, failures, successes: old.successes + Number(ok), generationFailures: old.generationFailures + Number(generation && !ok),
    state: 'healthy', retryAt: 0,
    probeUntil: 0, lastError: ok ? '' : message.replace(/sk-[\w-]+/g, '[REDACTED]').slice(0, 300), updatedAt: new Date().toISOString() };
  write(HEALTH_KEY, health);
}
export function claimRouteProbe(_key: string): boolean {
  return true;
}
export function inspectModelRoutes(spec: ModelSpecification, input?: RoutingInput, activeChannels = ChannelService.getActiveChannels()) {
  const health = getRouteHealth(), registry = db.select().from(models).all(), model = registry.find(m => m.modelId === spec.modelId);
  return spec.routes.map(route => {
    const retired = [spec.modelId,route.executionModel,route.upstreamModel].some(isRetiredVideoModel)
      && !(spec.kind === 'video' && !spec.aliases.length && spec.routes.length === 1
        && isReconnectedSnumomRoute(spec.modelId, route) && activeChannels.some(c => isSnumomReconnectChannel(c)
          && c.supportedModels.includes(spec.modelId) && c.modelMapping?.[spec.modelId] === spec.modelId));
    const executions = activeChannels.filter(c => c.id === route.channelId && Boolean(String(c.apiKey || '').trim())
      && (c.supportedModels.includes(route.executionModel) || c.supportedModels.includes('*'))
      && (!route.muye || c.type === 'muye' && c.modelMapping?.[route.executionModel] === route.upstreamModel)
      && (!route.siYueTianVideo || c.type === 'openai' && isSiYueTianVideoHost(c.baseUrl) && c.modelMapping?.[route.executionModel] === route.upstreamModel)
      && (!route.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX)
        || c.modelMapping?.[route.executionModel] === route.upstreamModel
        && allowsChannelModelConfigurationRoute(sqlite, { ...c, modelMapping: JSON.stringify(c.modelMapping) }, route.id)));
    const execution = registry.find(m => m.modelId === route.executionModel);
    const reason = execution?.isActive === 0 && execution.modelId !== MJ_OVERFLOW_VIDEO_MODEL ? ['执行模型已禁用'] : !spec.enabled || model?.isActive !== 1 ? ['规格已禁用'] : !route.enabled ? ['模型线路已禁用'] : !executions.length ? ['渠道或 Key 已禁用 / 未配置'] : [];
    if (spec.modelId === KK_VIDEO_MODEL && spec.kkRouting) {
      const policy = spec.kkRouting;
      if (route.channelId !== policy.channelId || route.executionModel !== KK_VIDEO_MODEL || !Object.values(KK_VIDEO_SOURCES).includes(route.upstreamModel as any)) reason.push('线路不属于当前 KK 分流配置');
      else if (!policy.fallback && route.upstreamModel !== KK_VIDEO_SOURCES[policy.primary]) reason.push('自动分流已关闭，仅使用首选线路');
    }
    if (retired) reason.push(RETIRED_VIDEO_MODEL_MESSAGE);
    if(bbHssKkManaged(sqlite,spec.modelId)&&!matchesBbHssSource(sqlite,spec.modelId,route,activeChannels.find(c=>c.id===route.channelId)?.type))reason.push('线路与当前选择的生成来源不一致');
    const matches = input ? routingMismatches(route.limits, input, spec.kind) : [];
    if (input && isSiYueTianManagedVideoModel(route.executionModel)) matches.push(...siYueTianManagedVideoInputErrors(route.executionModel, input));
    const targets = executions.map(channel => ({ route, channel, cost: input ? routeRequestCost(route, input) : null, healthKey: routeHealthKey(route, channel.apiKeyId) }));
    return { route, reasons: [...reason, ...matches],
      cost: input ? routeRequestCost(route, input) : null, health: targets.map(t => ({ key: t.healthKey, ...(health[t.healthKey] || { state: 'healthy' }) })), candidates: targets };
  });
}
export function selectModelRoutes(spec: ModelSpecification, input: RoutingInput): RouteCandidate[] {
  const reasons = routingMismatches(spec.limits, input, spec.kind);
  if (isSiYueTianManagedVideoModel(spec.modelId)) reasons.push(...siYueTianManagedVideoInputErrors(spec.modelId, input));
  if (reasons.length) throw error(reasons.join('；'));
  return inspectModelRoutes(spec, input).filter(item => !item.reasons.length).flatMap(item => item.candidates)
    .sort((a, b) => (spec.modelId === KK_VIDEO_MODEL && spec.kkRouting
      ? Number(a.route.upstreamModel !== KK_VIDEO_SOURCES[spec.kkRouting.primary]) - Number(b.route.upstreamModel !== KK_VIDEO_SOURCES[spec.kkRouting.primary]) : 0)
      || (a.cost ?? Infinity) - (b.cost ?? Infinity) || a.route.priority - b.route.priority || a.channel.priority - b.channel.priority || a.channel.id - b.channel.id);
}
export function specificationAvailability(spec: ModelSpecification): ModelAvailability {
  const routes = inspectModelRoutes(spec);
  if (routes.some(item => !item.reasons.length)) return { available: true };
  return { available: false, unavailableReason: 'configuration' };
}
export function specificationAvailable(spec: ModelSpecification) { return specificationAvailability(spec).available; }


/** Re-check operator switches and capability edits after any queue wait, without releasing a claimed probe. */
export function routeUnavailableReason(modelId: string, target: RouteCandidate, input: RoutingInput): string {
  if ([modelId,target.route.executionModel,target.route.upstreamModel].some(isRetiredVideoModel)
    && !(isSnumomReconnectChannel(target.channel) && isReconnectedSnumomRoute(modelId, target.route)
      && !isBlockedRetiredVideoModel(sqlite, modelId))) return RETIRED_VIDEO_MODEL_MESSAGE;
  const spec = getModelSpecification(modelId), route = spec?.routes.find(r => r.id === target.route.id);
  if (!spec) return '提交前检查：模型规格不存在';
  if (!spec.enabled) return '提交前检查：模型规格已禁用';
  if (!route) return '提交前检查：原线路已删除';
  if (!route.enabled) return '提交前检查：模型线路已禁用';
  if (modelId === KK_VIDEO_MODEL && spec.kkRouting) {
    if (route.channelId !== spec.kkRouting.channelId || route.executionModel !== KK_VIDEO_MODEL || !Object.values(KK_VIDEO_SOURCES).includes(route.upstreamModel as any)) return '提交前检查：KK 分流配置已变更';
    if (!spec.kkRouting.fallback && route.upstreamModel !== KK_VIDEO_SOURCES[spec.kkRouting.primary]) return '提交前检查：自动分流已关闭';
  }
  const originalRoute = target.route.siYueTianVideo
    ? { ...target.route, executionModel: resolveRenamedModelId(target.route.executionModel) } : target.route;
  if (JSON.stringify(route) !== JSON.stringify(originalRoute)) return '提交前检查：线路配置已变更，请重新核对参数';
  const mismatches = [...routingMismatches(spec.limits, input, spec.kind), ...routingMismatches(route.limits, input, spec.kind)];
  if (isSiYueTianManagedVideoModel(route.executionModel)) mismatches.push(...siYueTianManagedVideoInputErrors(route.executionModel, input));
  if (mismatches.length) return '提交前检查：' + [...new Set(mismatches)].join('；');
  const registry = db.select().from(models).all();
  if (registry.find(m => m.modelId === spec.modelId)?.isActive !== 1) return '提交前检查：对外模型已禁用';
  const execution = registry.find(m => m.modelId === route.executionModel);
  if (execution?.isActive === 0 && execution.modelId !== MJ_OVERFLOW_VIDEO_MODEL) return '提交前检查：执行模型已禁用';
  const candidates = ChannelService.getActiveChannels().filter(c => c.id === target.channel.id);
  if (!candidates.length) return '提交前检查：渠道已禁用或没有启用的 Key';
  const original = candidates.find(c => c.apiKeyId === target.channel.apiKeyId);
  if(bbHssKkManaged(sqlite,modelId)&&!matchesBbHssSource(sqlite,modelId,route,original?.type))return '提交前检查：生成来源已切换';
  if (!original || !original.apiKey) return '提交前检查：原 Key 已禁用或未配置';
  if (original.apiKey !== target.channel.apiKey || original.baseUrl !== target.channel.baseUrl) return '提交前检查：原渠道地址或 Key 已变更';
  if (!original.supportedModels.includes(route.executionModel) && !original.supportedModels.includes('*')) return '提交前检查：渠道不再关联当前执行模型';
  if (route.muye && (original.type !== 'muye' || original.modelMapping?.[route.executionModel] !== route.upstreamModel))
    return '提交前检查：牧野上游模型映射已变更';
  if (route.siYueTianVideo && (original.type !== 'openai' || original.modelMapping?.[route.executionModel] !== route.upstreamModel))
    return '提交前检查：四月天上游模型映射已变更';
  if (route.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX)
    && (original.modelMapping?.[route.executionModel] !== route.upstreamModel
      || !allowsChannelModelConfigurationRoute(sqlite, { ...original, modelMapping: JSON.stringify(original.modelMapping) }, route.id)))
    return '提交前检查：渠道模型映射已变更';
  return '';
}
export function routeStillEnabled(modelId: string, target: RouteCandidate, input: RoutingInput): boolean {
  return !routeUnavailableReason(modelId, target, input);
}
