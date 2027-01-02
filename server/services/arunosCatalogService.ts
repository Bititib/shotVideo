import { eq } from 'drizzle-orm';
import {
  ARUNOS_CHANNEL_TYPE,
  ARUNOS_DEFAULT_SYNC_MODELS,
  ARUNOS_GPT63_ASTRA_CONTEXT_WINDOW,
  ARUNOS_GPT63_ASTRA_DISPLAY_NAME,
  ARUNOS_GPT63_ASTRA_MAX_OUTPUT_TOKENS,
  ARUNOS_GPT63_ASTRA_MODEL_ID,
} from '../../shared/arunos.js';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { arunosApiKey, arunosCatalog } from './arunosAdapter.js';
import { excludedFromCatalog } from './channelModelLifecycle.js';
import { getModelSpecification } from './modelRoutingService.js';
import { resolvePublicModelId } from './publicModelNameService.js';

type Channel = typeof channels.$inferSelect;

export async function syncArunosModels(channel: Channel) {
  if (!arunosApiKey(channel.apiKey)) throw new Error('请先为 Arunos 渠道添加 API Key');
  const discovered = await arunosCatalog(channel);
  const discoveredById = new Map(discovered.map(row => [row.id, row]));

  return sqlite.transaction(() => {
    const existingMapping: Record<string, string> = (() => {
      try {
        const parsed = JSON.parse(channel.modelMapping || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    })();
    const excluded = excludedFromCatalog(channel.id);
    const mapping: Record<string, string> = Object.create(null);
    const warnings: string[] = [];
    let added = 0;

    for (const id of ARUNOS_DEFAULT_SYNC_MODELS) {
      if (excluded.has(id)) {
        warnings.push(`${id} 已被手动解除或删除，本次同步未重新导入`);
        continue;
      }
      const row = discoveredById.get(id);
      if (!row) {
        warnings.push(`当前 Arunos Key 的 GET /v1/models 目录未列出 ${id}，请核对上游模型授权；已有配置已保留`);
        if (Object.hasOwn(existingMapping, id) && existingMapping[id]) {
          mapping[id] = existingMapping[id];
        }
        continue;
      }
      if (resolvePublicModelId(id) !== id) {
        warnings.push(`${id} 已归属重命名模型，已保留现有身份`);
        continue;
      }
      const existing = db.select().from(models).where(eq(models.modelId, id)).get();
      const spec = getModelSpecification(id);
      if ((existing && existing.provider !== ARUNOS_CHANNEL_TYPE) || spec) {
        warnings.push(`${id} 与现有产品重名，已保留原产品和定价`);
        continue;
      }
      if (!existing) {
        const description = id === ARUNOS_GPT63_ASTRA_MODEL_ID
          ? `${ARUNOS_GPT63_ASTRA_DISPLAY_NAME} 文本与视觉对话模型（上下文 ${ARUNOS_GPT63_ASTRA_CONTEXT_WINDOW.toLocaleString('en-US')} / 最大输出 ${ARUNOS_GPT63_ASTRA_MAX_OUTPUT_TOKENS.toLocaleString('en-US')} Tokens，支持 reasoning_effort）；配置百万 Token 售价后启用。`
          : `${row.name || id} 文本对话模型；配置百万 Token 售价后启用。`;
        db.insert(models).values({
          modelId: id,
          provider: ARUNOS_CHANNEL_TYPE,
          displayName: id === ARUNOS_GPT63_ASTRA_MODEL_ID ? ARUNOS_GPT63_ASTRA_DISPLAY_NAME : row.name || id,
          description,
          isActive: 0,
          capabilities: JSON.stringify(['text']),
        }).run();
        added++;
      }
      mapping[id] = id;
    }

    // Preserve manually configured Arunos text models across resync.
    for (const [id, upstream] of Object.entries(existingMapping)) {
      if (excluded.has(id) || Object.hasOwn(mapping, id) || !upstream || upstream === '*') continue;
      const model = db.select().from(models).where(eq(models.modelId, id)).get();
      if (model?.provider === ARUNOS_CHANNEL_TYPE) {
        let caps: string[] = [];
        try { caps = JSON.parse(model.capabilities || '[]'); } catch {}
        if (caps.includes('text')) mapping[id] = upstream;
      }
    }

    const ids = Object.keys(mapping);
    db.update(channels)
      .set({
        modelMapping: JSON.stringify(mapping),
        supportedModels: JSON.stringify(ids),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(channels.id, channel.id))
      .run();

    const otherCount = discovered.filter(item => !ARUNOS_DEFAULT_SYNC_MODELS.includes(item.id as any)).length;
    if (otherCount > 0) {
      warnings.push(`仅默认同步 ${ARUNOS_GPT63_ASTRA_MODEL_ID}（忽略上游目录其余 ${otherCount} 个型号）；如需接入其他 Arunos 文本型号，可在“模型与参数”读取授权目录后手动添加。`);
    }
    return { count: ids.length, added, models: ids, warnings };
  }).immediate();
}
