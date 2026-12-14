import { excludedFromCatalog } from './channelModelLifecycle.js';
import { APIPATH_MANUAL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models, apipathChannelKeys, modelPricing } from '../db/schema.js';
import { APIPATH_SUNBURST, APIPATH_LEGACY_IMAGE_IDS } from '../../shared/apipathImageSizes.js';
import { archiveApipathModels } from './apipathModelArchive.js';
import { APIPATH_MODELS, APIPATH_SYNC_MODEL_IDS } from '../../shared/apipathModels.js';
import { apipathRequest, type ApipathChannel } from './apipathAdapter.js';
import { getModelSpecification, getModelSpecifications, saveModelSpecification } from './modelRoutingService.js';
import type { ModelRoute } from '../../shared/modelRouting.js';
import { apipathAuthorizedCatalog } from './apipathModelConfiguration.js';
import { apipathKeys } from './apipathKeyService.js';

export async function fetchApipathCatalog(channel: ApipathChannel & { id: number }) {
  const allKeys = apipathKeys(channel.id), keys = allKeys.filter(k => k.status === 1);
  const sources = allKeys.length ? keys : channel.apiKey ? [{ id: null, kind: 'legacy', apiKey: channel.apiKey }] : [];
  if (!sources.length) throw new Error('请先填写通联 API Key');
  const entries: (typeof APIPATH_MODELS[number] & {apipath?: ModelRoute['apipath']})[] = [], summaries: string[] = [];
  const warnings: string[] = [];
  const bindings: { id: number; models: string[] }[] = [];
  const sourceCatalogs: {id:number|null;label:string;names:Set<string>}[]=[];
  const specs = getModelSpecifications();
  const configured = specs.flatMap(spec => spec.routes.filter(route =>
    route.channelId === channel.id && route.id.startsWith('admin-channel-model-apipath-')).map(route => ({spec, route})));
  const managedIds = new Set(configured.map(({spec}) => spec.modelId));
  const mappedUpstream = new Set(configured.map(({route}) => route.upstreamModel));
  const existingIds = new Set(specs.filter(spec => spec.routes.some(route => route.channelId === channel.id)).map(spec => spec.modelId));
  const catalogs = new Map<string, any>();
  // Resolve every configured key before mutating the catalog. One failed lookup leaves all bindings intact.
  for (const source of sources) {
    const label = source.kind === 'image' ? '图片 Key' : source.kind === 'video' ? '视频 Key' : '原有 Key';
    let raw: any;
    try {
      raw = catalogs.get(source.apiKey) ?? await apipathRequest({ ...channel, apiKey: source.apiKey }, '/v1/models');
      catalogs.set(source.apiKey, raw);
    }
    catch (error: any) { throw new Error('通联' + label + '目录查询失败：' + error.message); }
    if (!Array.isArray(raw?.data) || raw.data.some((x: any) => typeof x?.id !== 'string')) throw new Error('通联' + label + '目录 data/id 格式无效');
    const names = new Set<string>(raw.data.map((x: any) => x.id));
    const allowed = APIPATH_MODELS.filter(x => APIPATH_SYNC_MODEL_IDS.some(id => id === x.id)
      && !managedIds.has(x.id) && (!mappedUpstream.has(x.upstreamModel || x.id) || existingIds.has(x.id))
      && names.has(x.upstreamModel || x.id) && (source.kind === 'legacy' || x.kind === source.kind));
    entries.push(...allowed);
    if (source.id !== null) bindings.push({ id: source.id, models: allowed.map(x => x.id) });
    sourceCatalogs.push({id:source.id,label,names});
  }

  if (configured.length) {
    const authorized = configured.some(({route}) => !route.id.startsWith(APIPATH_MANUAL_ROUTE_PREFIX)) ? await apipathAuthorizedCatalog(channel) : [];
    for (const {spec,route} of configured) {
      if (route.id.startsWith(APIPATH_MANUAL_ROUTE_PREFIX)) {
        const key = keys.find(key => key.kind === spec.kind);
        const binding = bindings.find(binding => binding.id === key?.id);
        if (!binding && allKeys.length) { warnings.push('手动型号缺少对应类型的 Key：' + spec.modelId); continue; }
        if (binding && !binding.models.includes(spec.modelId)) binding.models.push(spec.modelId);
        if (!entries.some(entry => entry.id === spec.modelId)) entries.push({ id: spec.modelId, name: spec.modelId,
          upstreamModel: route.upstreamModel, kind: spec.kind, limits: route.limits, description: '' });
        continue;
      }
      const entry=authorized.find(e=>e.id===route.upstreamModel && e.kind===spec.kind);
      if(!entry){warnings.push('已添加型号未通过当前文档或对应 Key 授权核对，未开放新任务：'+spec.modelId);continue;}
      if(!entries.some(e=>e.id===spec.modelId)) entries.push({...entry,id:spec.modelId,upstreamModel:route.upstreamModel});
      for(const binding of bindings) if(entry.keyIds.includes(binding.id)&&!binding.models.includes(spec.modelId))binding.models.push(spec.modelId);
    }
  }
  const importedUpstream=new Set(entries.map(entry=>entry.upstreamModel||entry.id));
  for(const source of sourceCatalogs){
    const count=source.id===null?entries.filter(entry=>source.names.has(entry.upstreamModel||entry.id)).length:bindings.find(binding=>binding.id===source.id)!.models.length;
    summaries.push(source.label+'已绑定 '+count+' 个');
    if(!count)warnings.push(source.label+'没有已选择且通过核验的对应类型模型；可在“模型与参数”读取授权目录后添加');
    const unselected=[...source.names].filter(id=>!importedUpstream.has(id));
    if(unselected.length)warnings.push(source.label+'未自动导入未选择或规格尚未核实的型号：'+unselected.join('、'));
  }
  return { entries, warnings, bindings, summaries, keyIds: keys.map(k => k.id) };
}

export async function syncApipathModels(channel: ApipathChannel & { id: number; priority: number }) {
  const { entries, warnings, bindings, keyIds } = await fetchApipathCatalog(channel);
  return sqlite.transaction(() => {
    if (JSON.stringify(apipathKeys(channel.id).filter(k => k.status === 1).map(k => k.id)) !== JSON.stringify(keyIds)) {
      throw new Error('同步期间通联 Key 已变更，请重新同步');
    }
    let added = 0;
    const imported: string[] = [];
    const upstreamMapping: Record<string, string> = {};
    const excluded = excludedFromCatalog(channel.id);
    for (const entry of entries) {
      if (excluded.has(entry.id)) continue;
      const occupied = db.select().from(models).where(eq(models.modelId, entry.id)).get();
      if (occupied && occupied.provider !== 'apipath') {
        warnings.push('公开 ID 已被其他产品使用，未合并或改名：' + entry.id); continue;
      }
      const legacyDescription = entry.imageFamily ? `通联 Sunburst 图片 ${entry.limits.resolutions[0]}；最多 4 张参考图；尺寸按上游档位映射。配置售价后启用。` : entry.kind === 'image' ? '通联图片；默认输出规格；本站暂限 1 张参考图。配置售价后启用。' : '通联视频；规格按独立模型配置。配置售价后启用。';
      if (!occupied) {
        db.insert(models).values({ provider: 'apipath', modelId: entry.id, displayName: entry.name,
          description: entry.description || legacyDescription,
          capabilities: JSON.stringify([entry.kind]), isActive: 0 }).run(); added++;
      } else if (entry.description && (!occupied.description?.trim() || occupied.description === legacyDescription
        || (entry.id === APIPATH_SUNBURST && occupied.description === '通联 Sunburst 图片 1K；最多 4 张参考图；尺寸按上游档位映射。配置售价后启用。'))) {
        // Upgrade only our placeholder copy; retain administrator-authored descriptions and all other model settings.
        db.update(models).set({ description: entry.description }).where(eq(models.id, occupied.id)).run();
      }
      imported.push(entry.id);
      upstreamMapping[entry.id] = entry.upstreamModel || entry.id;
      let existing = getModelSpecification(entry.id);
      if (entry.id === APIPATH_SUNBURST && existing?.limits.resolutions.join() === 'default') {
        existing = saveModelSpecification({ ...existing, limits: entry.limits, routes: existing.routes.map(r =>
          r.channelId === channel.id ? { ...r, limits: entry.limits } : r) });
      }
      if (existing?.routes.some(r => r.channelId === channel.id)) continue;
      const route = { id: 'apipath-' + channel.id + '-' + entry.id, channelId: channel.id, executionModel: entry.id,
        ...(entry.apipath?{apipath:entry.apipath}:{}),
        upstreamModel: entry.upstreamModel || entry.id, enabled: true, limits: structuredClone(entry.limits), cost: null,
        costUnit: 'unknown' as const, resolutionCosts: {}, priority: channel.priority };
      saveModelSpecification(existing ? { ...existing, routes: [...existing.routes, route] }
        : { modelId: entry.id, kind: entry.kind, ...(entry.imageFamily ? { imageFamily: entry.imageFamily } : {}), enabled: true, aliases: [], limits: entry.limits, routes: [route] });
    }
    const saved = db.select().from(channels).where(eq(channels.id, channel.id)).get();
    if (!saved || saved.type !== 'apipath' || saved.apiKey !== channel.apiKey || saved.baseUrl !== channel.baseUrl) throw new Error('同步期间通联渠道配置已变更，请重新同步');
    for (const binding of bindings) {
      db.update(apipathChannelKeys).set({ supportedModels: JSON.stringify(binding.models.filter(id => imported.includes(id))) })
        .where(eq(apipathChannelKeys.id, binding.id)).run();
    }
    const mapping = JSON.parse(saved?.modelMapping || '{}');
    db.update(channels).set({ supportedModels: JSON.stringify(imported),
      modelMapping: JSON.stringify(Object.fromEntries(imported.map(id => [id, mapping[id] || upstreamMapping[id]]))),
      maxRetries: 0, updatedAt: new Date().toISOString() }).where(eq(channels.id, channel.id)).run();
    if (imported.includes(APIPATH_SUNBURST)) mergeLegacySunburst(channel.id, warnings);
    return { count: imported.length, added, models: imported, warnings };
  })();
}

// Run within the sync transaction, after both key catalogs and new bindings succeeded.
function mergeLegacySunburst(channelId: number, warnings: string[]) {
  const oldModels = db.select().from(models).all().filter(m => m.provider === 'apipath' && APIPATH_LEGACY_IMAGE_IDS.includes(m.modelId));
  if (!oldModels.length) return;
  const prices = db.select().from(modelPricing).all();
  if (!prices.some(p => p.modelPattern === APIPATH_SUNBURST)) {
    const tierPrices: Record<string, number> = {};
    for (const old of oldModels) {
      const matching = prices.filter(p => p.modelPattern === old.modelId);
      const rule = matching[0], tier = old.modelId.split('-').at(-1)!.toUpperCase();
      if (matching.length !== 1 || rule.billingType !== 'per_call') continue;
      const extra = JSON.parse(rule.extraParams);
      const value = Object.entries(extra).find(([k]) => k.toUpperCase() === tier)?.[1] ?? rule.inputPrice;
      if (Number.isFinite(Number(value)) && Number(value) >= 0) tierPrices[tier] = Number(value);
    }
    if (Object.keys(tierPrices).length === 3) {
      db.insert(modelPricing).values({ modelPattern: APIPATH_SUNBURST, billingType: 'per_call', inputPrice: tierPrices['1K'],
        outputPrice: 0, extraParams: JSON.stringify({ category: 'image', ...tierPrices }) }).run();
    } else if (prices.some(p => APIPATH_LEGACY_IMAGE_IDS.includes(p.modelPattern))) {
      warnings.push('Sunburst 旧分档售价不完整或计费类型不一致，原价已保留；请为合并模型配置 1K、2K、4K 售价。');
    }
  }
  const others = db.select().from(channels).all().filter(c => c.id !== channelId);
  const archived: string[] = [];
  for (const old of oldModels) {
    if (others.some(c => (JSON.parse(c.supportedModels) as string[]).includes(old.modelId))) {
      warnings.push(old.modelId + '仍被其他渠道绑定，保留该旧入口，当前渠道已使用合并模型。');
      continue;
    }
    // Preserve records, per-user permissions/prices and receipts; retire new submissions only.
    db.update(models).set({ isActive: 0 }).where(eq(models.id, old.id)).run();
    archived.push(old.modelId);
  }
  if (archived.length) archiveApipathModels(archived);
}
