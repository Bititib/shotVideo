import { eq } from 'drizzle-orm';
import { CHANNEL_MODEL_ROUTE_PREFIX } from '../../shared/channelModelConfiguration.js';
import { db, sqlite } from '../db/index.js';
import { channels, settings, apipathChannelKeys } from '../db/schema.js';
import { getModelSpecifications } from './modelRoutingService.js';

const key = 'internal_channel_model_ownership_v1';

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
