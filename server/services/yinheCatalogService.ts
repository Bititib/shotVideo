import { excludedFromCatalog } from './channelModelLifecycle.js';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { defaultRoutingLimits, type ModelInputLimits } from '../../shared/modelRouting.js';
import { YINHE_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import { getModelSpecification, getModelSpecifications, saveModelSpecification } from './modelRoutingService.js';
import { yinheJson } from './yinheVideoAdapter.js';

type Channel = typeof channels.$inferSelect;
export async function yinheCatalog(channel: Channel) {
  const raw = await yinheJson(channel, 'models', '模型目录');
  const rows = raw?.data ?? raw?.models;
  if (!Array.isArray(rows) || rows.some(r => typeof r?.id !== 'string' || !r.id.trim()) ||
      new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('银河模型目录格式无效，原配置已保留');
  return rows;
}
export function yinheInputLimits(id: string, caps: any): ModelInputLimits {
  const list = (v: unknown) => Array.isArray(v) && v.length && v.every(s => typeof s === 'string' && s.trim());
  if (!list(caps?.resolutions) || !list(caps?.ratios)) throw new Error('目录缺少分辨率或画幅');
  const values = caps.duration?.values ?? [];
  if (!Array.isArray(values) || values.some(n => !Number.isSafeInteger(n) || n < 1)) throw new Error('目录时长选项无效');
  const min = values.length ? Math.min(...values) : caps.duration?.min;
  const max = values.length ? Math.max(...values) : caps.duration?.max;
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) throw new Error('目录时长范围无效');
  const count = (n: unknown) => {
    if (!Number.isSafeInteger(n) || Number(n) < 0) throw new Error('目录素材数量无效');
    return Number(n);
  };
  return { ...defaultRoutingLimits(), resolutions: caps.resolutions.map((s: string) => s.toLowerCase()), ratios: caps.ratios,
    duration: { mode: values.length ? 'options' : 'range', min, max, step: 1, values },
    ...(id === 'sd2.5-g' && min <= 30 && max >= 30 && (!values.length || values.includes(30)) && { defaultSeconds:30 }),
    maxImages: count(caps.max_images ?? 0), maxVideos: count(caps.max_videos ?? 0),
    maxAudios: count(caps.max_audios ?? caps.reference_limits?.audio?.max_count ?? 0) };
}
export async function syncYinheModels(channel: Channel) {
  if (!channel.apiKey.trim()) throw new Error('请先为银河渠道添加 API Key');
  const rows = await yinheCatalog(channel);
  return sqlite.transaction(() => {
    const mapping: Record<string,string> = Object.create(null);
    const warnings: string[] = [];
    let added = 0;
    const excluded = excludedFromCatalog(channel.id);
    for (const row of rows) {
      if (excluded.has(row.id)) continue;
      const id = row.id;
      if (row.availability?.enabled === false) { warnings.push(id + ' 已暂停'); continue; }
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || Object.hasOwn(Object.prototype,id) || isRetiredVideoModel(id)) {
        warnings.push(id + ' 型号未接入'); continue;
      }
      const existing = db.select().from(models).where(eq(models.modelId,id)).get();
      const spec = getModelSpecification(id);
      if ((existing && existing.provider !== 'yinhe') || spec && (spec.modelId !== id || spec.kind !== 'video')) {
        warnings.push(id + ' 与现有产品重名，已保留原产品和定价'); continue;
      }
      let limits: ModelInputLimits;
      try { limits = yinheInputLimits(id, row.capabilities); }
      catch (e) { warnings.push(id + '：' + (e as Error).message); continue; }
      if (!existing) {
        db.insert(models).values({ modelId:id, provider:'yinhe', displayName:row.name || id, isActive:0, capabilities:'["video"]' }).run();
        added++;
      }
      const route = { id:'yinhe-' + channel.id + '-' + randomUUID(), channelId:channel.id, executionModel:id, upstreamModel:id,
        enabled:true, limits, priority:channel.priority, cost:null, costUnit:'unknown' as const, resolutionCosts:{} };
      if (!spec) saveModelSpecification({ modelId:id, kind:'video', enabled:true, aliases:[], limits, routes:[route] });
      else {
        const previous = spec.routes.find(r => r.channelId === channel.id);
        const usesChannelLimits = previous && spec.routes.length === 1 && JSON.stringify(spec.limits) === JSON.stringify(previous.limits);
        saveModelSpecification({ ...spec, limits:usesChannelLimits ? limits : spec.limits,
          routes:previous ? spec.routes.map(r => r === previous ? { ...r, limits } : r) : [...spec.routes,route] });
      }
      mapping[id] = id;
    }
    for (const spec of getModelSpecifications()) {
      const manualRoute = spec.routes.find(r => r.channelId === channel.id && r.id.startsWith(YINHE_MODEL_ROUTE_PREFIX));
      if (manualRoute && !Object.hasOwn(mapping, spec.modelId)) {
        mapping[spec.modelId] = manualRoute.upstreamModel;
      }
    }
    const ids = Object.keys(mapping);
    db.update(channels).set({ modelMapping:JSON.stringify(mapping), supportedModels:JSON.stringify(ids) }).where(eq(channels.id,channel.id)).run();
    return { count:ids.length, added, models:ids, warnings };
  }).immediate();
}
