import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import { excludedFromCatalog } from './channelModelLifecycle.js';
import { getModelSpecification, getModelSpecifications, saveModelSpecification, validateLimits } from './modelRoutingService.js';
import { validatePublicModelName } from './publicModelNameService.js';
import { muyeCatalog } from './muyeAdapter.js';

export async function syncMuyeModels(channel: typeof channels.$inferSelect) {
  const rows = await muyeCatalog(channel);
  if (!rows.length) throw new Error('牧野授权目录没有可接入的图片或视频，已保留原配置');
  return sqlite.transaction(() => {
    const live = db.select().from(channels).where(eq(channels.id,channel.id)).get();
    if (live?.type !== 'muye' || channel.apiKey !== live.apiKey || channel.baseUrl !== live.baseUrl)
      throw new Error('同步期间牧野渠道已变化，请重新同步');
    const excluded = excludedFromCatalog(channel.id);
    const mapping: Record<string,string> = Object.create(null);
    const warnings: string[] = [];
    const authorized = new Map(rows.map(row => [row.id,row]));
    const bound = new Set<string>();
    for (const spec of getModelSpecifications()) {
      const existing = spec.routes.find(route => route.channelId === channel.id);
      if (!existing || excluded.has(spec.modelId)) continue;
      bound.add(existing.upstreamModel);
      const entry = authorized.get(existing.upstreamModel);
      if (entry?.kind === spec.kind) {
        mapping[spec.modelId] = existing.upstreamModel;
        if (JSON.stringify(existing.muye) !== JSON.stringify(entry.muye)) {
          saveModelSpecification({...spec,routes:spec.routes.map(r=>r === existing ? {...r,muye:entry.muye} : r)});
        }
      }
      else warnings.push(spec.modelId + ' 未获当前 Key 授权，移出可用列表，保留原规格和售价');
    }
    let added = 0;
    for (const {id, name, kind, limits, muye} of rows) {
      if (bound.has(id) || excluded.has(id) || isRetiredVideoModel(id)) continue;
      if (getModelSpecification(id) || db.select().from(models).where(eq(models.modelId,id)).get()) {
        warnings.push(id + ' 已被占用，请通过新增模型选择其他本站 ID');
        continue;
      }
      try { validateLimits(limits); }
      catch { warnings.push(id + ' 目录规格异常，未导入'); continue; }
      let displayName = name || id;
      try { validatePublicModelName(id,displayName); }
      catch {
        displayName = id;
        try { validatePublicModelName(id,id); }
        catch { warnings.push(id + ' 与现有名称或历史别名冲突，未导入'); continue; }
      }
      db.insert(models).values({ modelId:id, provider:'muye', displayName, isActive:0, capabilities:JSON.stringify([kind]) }).run();
      saveModelSpecification({ modelId:id, kind, enabled:true, aliases:[], limits, routes:[{
        id:'muye-' + channel.id + '-' + randomUUID(), channelId:channel.id, executionModel:id, upstreamModel:id,
        enabled:true, muye, limits, priority:channel.priority, cost:null, costUnit:'unknown', resolutionCosts:{},
      }] });
      mapping[id] = id;
      added++;
    }
    const ids = Object.keys(mapping);
    db.update(channels).set({modelMapping:JSON.stringify(mapping),supportedModels:JSON.stringify(ids)})
      .where(eq(channels.id,channel.id)).run();
    return {count:ids.length, added, models:ids, warnings};
  }).immediate();
}
