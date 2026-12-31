import { FUNAI_MODEL_PREFIX } from '../../shared/funAi.js';
import { zhiyingVideoDisplayName, ZHIYING_CHANNEL_TYPE } from '../../shared/zhiyingVideo.js';
import { ZHIYING_PUBLIC_NAME } from '../../shared/zhiyingModelConfiguration.js';
import { publicApiModelId } from './publicApiModelId.js';
import { isRetiredVideoModel } from '../../shared/retiredVideoModels.js';
import { canonicalZonghengModelId } from '../../shared/zonghengVideo.js';
import { normalizeMjModelId } from '../../shared/mj.js';
import { createVideoAliasChecker } from './modelSaleService.js';
import { getModelSpecifications } from './modelRoutingService.js';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { zhiyingBindings } from './zhiyingModelBindings.js';
import { models, settings } from '../db/schema.js';

const ALIAS_KEY = 'public_model_name_aliases_v1';
type Model = typeof models.$inferSelect;

function fixedPublicName(model: Model) {
  return model.provider === ZHIYING_CHANNEL_TYPE ? zhiyingVideoDisplayName(model.modelId) : undefined;
}

function aliases(database = db): Record<string, number> {
  const row = database.select().from(settings).where(eq(settings.key, ALIAS_KEY)).get();
  const value = JSON.parse(row?.value || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid model aliases');
  return Object.assign(Object.create(null), value);
}

export function forgetPublicModelNames(id: number) {
  const saved = aliases();
  if (!Object.values(saved).includes(id)) return;
  const value = JSON.stringify(Object.fromEntries(Object.entries(saved).filter(([, owner]) => owner !== id)));
  db.update(settings).set({value}).where(eq(settings.key, ALIAS_KEY)).run();
}

/** A restricted token may have been issued under any previous public ID. */
export function zhiyingTokenAllows(allowed: string[], model: Model): boolean {
  if (model.provider !== ZHIYING_CHANNEL_TYPE) return false;
  const initialName = fixedPublicName(model);
  if (allowed.includes(model.modelId) || allowed.includes(publicApiModelId(model.modelId, model))
    || initialName && allowed.includes(initialName)) return true;
  const saved = aliases();
  return allowed.some(name => ZHIYING_PUBLIC_NAME.test(name) && saved[name] === model.id);
}

/** Only normalize confirmed Zhiying public IDs for pre-routing operations such as request deduplication. */
export function resolveZhiyingAlias(value: string): string {
  if (typeof value !== 'string' || !ZHIYING_PUBLIC_NAME.test(value)) return value;
  const modelId = resolvePublicModelId(value);
  if (modelId === value) return value;
  const model = db.select({ provider: models.provider }).from(models).where(eq(models.modelId, modelId)).get();
  return model?.provider === ZHIYING_CHANNEL_TYPE ? modelId : value;
}

export class PublicModelNameError extends Error {
  status = 409;
}

/** Resolve before permissions, pricing and routing; unknown legacy IDs retain their old behavior. */
export function resolvePublicModelId(value: string, input: { resolution?: unknown; output_resolution?: unknown; quality?: unknown } = {}): string {
  if (isRetiredVideoModel(value)) return value;
  value = normalizeMjModelId(value);
  const rows = db.select().from(models).all();
  const oldAlias = aliases()[value];
  let matches = rows.filter(row => row.modelId === value || row.modelId === canonicalZonghengModelId(value)
    || row.displayName === value || fixedPublicName(row) === value || row.id === oldAlias);
  // Existing names own their namespace; only resolve an unclaimed public name.
  if (!matches.length && !value.startsWith(FUNAI_MODEL_PREFIX)) {
    matches = rows.filter(row => row.modelId === FUNAI_MODEL_PREFIX + value);
  }
  if (matches.length > 1) throw new PublicModelNameError(`模型名称“${value}”存在冲突，请管理员设置唯一名称`);
  const id = matches[0]?.modelId || value;
  if (isRetiredVideoModel(id)) return id;
  const specs = getModelSpecifications();
  if (specs.some(spec => spec.modelId === id)) return id;
  const checkAlias = createVideoAliasChecker();
  const linked = specs.filter(spec => spec.aliases.includes(id) && !checkAlias(spec, id));
  if (!linked.some(spec => spec.imageFamily)) return linked[0]?.modelId || id;
  const explicit = input.output_resolution || input.resolution;
  const resolution = String(explicit || (id === 'gpt-image-2' ? input.quality === 'low' ? '1K' : '4K' : '2K'));
  const match = linked.find(spec => spec.limits.resolutions.some(r => r.toLowerCase() === resolution.toLowerCase()));
  if (!match) throw Object.assign(new PublicModelNameError('该模型的 ' + resolution + ' 规格尚未配置，请使用已开放的分辨率或对应 API 模型 ID'), { status:400 });
  return match.modelId;
}

export function publicModelName(model: Pick<Model, 'modelId' | 'displayName'>): string {
  const name = model.displayName || model.modelId;
  if (resolvePublicModelId(name) !== model.modelId) {
    throw new PublicModelNameError(`模型名称“${name}”与其他模型 ID 冲突`);
  }
  return name;
}

export function validatePublicModelName(modelId: string, name: string, excludeId?: number) {
  if (typeof name !== 'string' || !name.trim()) throw new PublicModelNameError('模型名称必须是非空文本');
  if (name !== modelId && modelId.startsWith('Lx-') && zhiyingBindings(sqlite).some(row => row.modelId === modelId)
    && name !== publicApiModelId(modelId))
    throw new PublicModelNameError('智赢后台添加的模型名称必须与本站 API 模型 ID 一致');
  const rows = db.select().from(models).all();
  const saved = aliases();
  for (const value of new Set([modelId, name])) {
    if (rows.some(row => row.id !== excludeId && (row.modelId === value || row.displayName === value || fixedPublicName(row) === value))
      || (saved[value] !== undefined && saved[value] !== excludeId)) {
      throw new PublicModelNameError(`名称或 ID“${value}”已被其他模型或历史别名使用`);
    }
  }
}

/** Persist old names in the same transaction as an admin rename; no upstream mappings are changed. */
export function rememberPublicModelNames(model: Model, database = db) {
  const saved = aliases(database);
  const otherModels = database.select().from(models).all().filter(row => row.id !== model.id);
  for (const value of [model.modelId, model.displayName]) {
    if (!value) continue;
    // Let administrators repair an existing duplicate name without reserving it for the wrong model.
    if (otherModels.some(row => row.modelId === value || row.displayName === value)) continue;
    if (saved[value] !== undefined && saved[value] !== model.id) {
      throw new PublicModelNameError(`历史名称“${value}”存在冲突`);
    }
    saved[value] = model.id;
  }
  database.insert(settings).values({ key: ALIAS_KEY, value: JSON.stringify(saved), label: 'API 模型历史名称映射' })
    .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(saved) } }).run();
}

/** External API input only: downstream services still use stored routing IDs. */
export function resolveApiModelId(value: string, input: Parameters<typeof resolvePublicModelId>[1] = {}): string {
  if (value.startsWith(FUNAI_MODEL_PREFIX)) {
    throw Object.assign(new PublicModelNameError('模型 ID 已停用，请使用不带 funai- 前缀的模型 ID：' + value.slice(FUNAI_MODEL_PREFIX.length)), { status: 400 });
  }
  return resolvePublicModelId(value, input);
}
