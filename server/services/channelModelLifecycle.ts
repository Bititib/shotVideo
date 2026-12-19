import { eq } from 'drizzle-orm';
import { CHANNEL_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { db, sqlite } from '../db/index.js';
import { channels, settings, models, apipathChannelKeys } from '../db/schema.js';
import { getModelSpecifications } from './modelRoutingService.js';

import { MANUAL_KEY as v6kKey } from './v6kApprovedBindings.js';
import { KEY as zhiyingKey } from './zhiyingModelBindings.js';
import { isZhiyingVideoModel } from '../../shared/zhiyingVideo.js';
import { isSiYueTianManagedVideoModel } from '../../shared/siYueTianManagedVideo.js';
import { isSiYueTianVideoHost } from '../../shared/siYueTianMinimax.js';
import { V6K_SYNC_UPSTREAM_MODELS } from '../../shared/v6kSyncModels.js';
import { zonghengPublicModelId } from '../../shared/zonghengVideo.js';

const key = 'internal_channel_model_ownership_v1';
export const miniKeyPrefix = 'minikey_model_configurations_';
const builtInV6k = new Set(V6K_SYNC_UPSTREAM_MODELS.map(id => zonghengPublicModelId(id)));

type Binding = { modelId:string; channelId?:number; kind?:string };
function bindingRows(name:string): Binding[] {
  const row = db.select().from(settings).where(eq(settings.key,name)).get();
  return JSON.parse(row?.value || '[]');
}

// A manual edit to a built-in does not turn it into a removable model.
export function panelOwnership(c:typeof channels.$inferSelect, specs = getModelSpecifications()) {
  const ids = new Set<string>();
  if (c.type === 'openai' && isSiYueTianVideoHost(c.baseUrl)) {
    for (const s of specs) if (!isSiYueTianManagedVideoModel(s.modelId) &&
      s.routes.some(r => r.channelId === c.id && r.siYueTianVideo && r.executionModel === s.modelId)) ids.add(s.modelId);
    return {provider:'siyuetian', ids};
  }
  const name = c.type === 'minikey' ? miniKeyPrefix+c.id : c.type === 'zhiying' ? zhiyingKey
    : c.type === 'zongheng-v6k' ? v6kKey : undefined;
  if (!name) return;
  for (const row of bindingRows(name)) {
    if (c.type === 'minikey' ? row.kind !== 'video' && row.kind !== 'image' : row.channelId !== c.id) continue;
    if (c.type === 'zhiying' && isZhiyingVideoModel(row.modelId)) continue;
    if (c.type === 'zongheng-v6k' && builtInV6k.has(row.modelId)) continue;
    ids.add(row.modelId);
  }
  return {provider:c.type, ids};
}

function clearPanelBindings(id:string, onlyChannel?:number) {
  const names = [v6kKey,zhiyingKey];
  if (onlyChannel !== undefined) names.push(miniKeyPrefix+onlyChannel);
  else for (const row of sqlite.prepare('SELECT key FROM settings WHERE key GLOB ?').all(miniKeyPrefix+'*') as {key:string}[]) names.push(row.key);
  for (const name of names) {
    const rows = bindingRows(name);
    const keep = rows.filter(r => r.modelId !== id || (onlyChannel !== undefined && !name.startsWith(miniKeyPrefix) && r.channelId !== onlyChannel));
    if (rows.length !== keep.length) db.update(settings).set({value:JSON.stringify(keep)}).where(eq(settings.key,name)).run();
  }
}

export function detachedPanelModel(model: typeof models.$inferSelect | undefined, provider:string,
    spec: ReturnType<typeof getModelSpecifications>[number] | undefined) {
  return Boolean(model && model.provider === provider && !model.isActive && spec?.modelId === model.modelId
    && !spec.routes.length && manualModels().get(model.modelId) === model.id
    && !db.select().from(channels).all().some(c => JSON.parse(c.supportedModels).includes(model.modelId)
      || Object.hasOwn(JSON.parse(c.modelMapping),model.modelId)));
}

// An unlink is scoped to one channel. Deletion remains global until an explicit add.
const detachKey = (channelId:number) => 'internal_channel_model_detached_' + channelId;
function savedIds(name:string):string[] {
  const row = db.select().from(settings).where(eq(settings.key,name)).get();
  const ids = JSON.parse(row?.value ?? '[]');
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error(name === 'deleted_model_ids'
    ? '已删除模型记录格式异常，已停止同步' : '模型移除记录格式无效，已停止同步');
  return ids;
}
export function excludedFromCatalog(channelId:number) {
  return new Set([...savedIds('deleted_model_ids'), ...savedIds(detachKey(channelId))]);
}
export function setChannelDetached(channelId:number, id:string, detached:boolean) {
  const key = detachKey(channelId);
  const ids = new Set(savedIds(key));
  if (ids.has(id) === detached) return;
  if (detached) ids.add(id); else ids.delete(id);
  const value = JSON.stringify([...ids]);
  db.insert(settings).values({key,value,label:'手动解除关联的模型'})
    .onConflictDoUpdate({target:settings.key,set:{value}}).run();
}

export function restoreExplicitAddition(id:string) {
  const row = db.select().from(settings).where(eq(settings.key,'deleted_model_ids')).get();
  if (!row) return;
  const deleted = savedIds(row.key);
  if (deleted.includes(id)) db.update(settings).set({value:JSON.stringify(deleted.filter(x => x !== id))})
    .where(eq(settings.key,row.key)).run();
}

// Numeric row IDs distinguish a manual addition from a built-in with a reused name.
// A null entry permits explicit re-creation, never automatic catalog restoration.
export function manualModels(): Map<string, number | null> {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  return new Map(JSON.parse(row?.value ?? '[]'));
}

export function markManualModel(id: string, rowId: number | null) {
  const entries = manualModels();
  entries.set(id, rowId);
  const value = JSON.stringify([...entries]);
  db.insert(settings).values({key, value, label:'渠道自定义模型来源'})
    .onConflictDoUpdate({target:settings.key, set:{value}}).run();
}

export function customModelIds(specs = getModelSpecifications()) {
  return new Set(specs.filter(s => s.routes.some(r =>
    r.executionModel === s.modelId && r.id.startsWith(CHANNEL_MODEL_ROUTE_PREFIX))).map(s => s.modelId));
}

export function checkModelIdle(id: string, aliases: string[]) {
  const ids = [id, ...aliases];
  const placeholders = ids.map(() => '?').join(',');
  const task = sqlite.prepare(`SELECT id FROM contents WHERE
    (status NOT IN ('completed','failed','cancelled','canceled')
      OR (status='failed' AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.requiresReview') END = 1))
    AND (model_id IN (${placeholders}) OR CASE WHEN json_valid(metadata)
      THEN json_extract(metadata,'$.requestedModel') END IN (${placeholders})
      OR CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.actualModel') END = ?) LIMIT 1`)
    .get(...ids, ...ids, id) as {id:number}|undefined;
  if (task) throw Object.assign(new Error('模型仍有进行中或待核实的任务 #' + task.id + '，请处理完成后再操作'), {status:409});
}

// Caller owns the transaction. Only public IDs are keys; other aliases may use
// the same upstream value and must continue to work.
export function removeBindings(id: string, onlyChannel?: number) {
  clearPanelBindings(id,onlyChannel);
  let remaining = false;
  for (const c of db.select().from(channels).all()) {
    const supported: string[] = JSON.parse(c.supportedModels);
    const mapping = JSON.parse(c.modelMapping);
    if (!supported.includes(id) && !Object.hasOwn(mapping,id)) continue;
    if (onlyChannel !== undefined && c.id !== onlyChannel) { remaining = true; continue; }
    delete mapping[id];
    db.update(channels).set({
      supportedModels: JSON.stringify(supported.filter(x => x !== id)),
      modelMapping: JSON.stringify(mapping), updatedAt: new Date().toISOString(),
    }).where(eq(channels.id,c.id)).run();
    if (c.type === 'apipath') {
      for (const k of db.select().from(apipathChannelKeys).where(eq(apipathChannelKeys.channelId,c.id)).all()) {
        const ids: string[] = JSON.parse(k.supportedModels);
        if (ids.includes(id)) db.update(apipathChannelKeys).set({supportedModels:JSON.stringify(ids.filter(x=>x!==id))})
          .where(eq(apipathChannelKeys.id,k.id)).run();
      }
    }
  }
  return remaining;
}
