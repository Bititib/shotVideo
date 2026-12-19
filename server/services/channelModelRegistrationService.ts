import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import type { ModelRoute, ModelSpecification } from '../../shared/modelRouting.js';
import { getModelSpecification, getModelSpecifications, saveModelSpecification } from './modelRoutingService.js';
import { excludedFromCatalog } from './channelModelLifecycle.js';

export interface ChannelModelRegistrationItem {
  /** Public model ID exposed to users & API callers (stored in models.modelId). */
  modelId: string;
  /** Upstream model ID sent to the provider (stored in channels.modelMapping[modelId]). */
  upstreamModel: string;
  /** Human-readable display name used only when inserting a new model row. */
  displayName: string;
  /** Default description used only when inserting a new model row. */
  description: string;
  /** Capabilities list (e.g. ['video'], ['image'], ['tts'], ['text']). */
  capabilities: string[];
  /** Optional ModelSpecification route binding (for channels that register routing specs). */
  spec?: {
    kind: ModelSpecification['kind'];
    routeId: string;
    limits: ModelSpecification['limits'];
    imageFamily?: string;
    huss?: ModelRoute['huss'];
    /** Optional hook when a route for this channelId already exists in the spec. */
    onExistingRoute?: (existing: ModelSpecification) => ModelSpecification | null;
    /** Optional hook when adding a new route to an existing spec (to update top-level limits, etc.). */
    onAppendRoute?: (existing: ModelSpecification, route: ModelRoute) => ModelSpecification;
  };
  /** Optional hook when the model row already exists in `models` (e.g. capability migration). */
  onExistingModel?: (existing: typeof models.$inferSelect) => Partial<typeof models.$inferInsert> | null;
}

export interface RegisterChannelModelsOptions {
  channel: { id: number; name: string; type: string; priority: number };
  /** Provider name stored on newly created `models` rows (defaults to channel.type). */
  provider?: string;
  /** Optional normalized channel.type to persist on the channel row. */
  normalizeChannelType?: string;
  /** A catalog refresh can supply reconciled bindings independently of the new model entries. */
  bindingMode?: 'replace' | 'merge' | { supportedModels: string[]; modelMapping: Record<string, string> };
  /** Normalized model entries to register and bind. */
  entries: ChannelModelRegistrationItem[];
  /** Optional callback executed inside the same SQLite transaction after models & bindings are saved. */
  afterRegister?: () => void;
}

export interface RegisterChannelModelsResult {
  count: number;
  added: number;
  models: string[];
}

function parseJsonArray(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function parseJsonRecord(raw: string | null | undefined): Record<string, string> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Atomic unit for registering discovered/configured models of any channel:
 * 1. Idempotently upserts `models` rows (new models always start with `isActive = 0`, never overwriting admin edits).
 * 2. Updates `channels.supportedModels` & `channels.modelMapping` (`replace` or `merge`).
 * 3. Idempotently attaches/updates `ModelSpecification` routes without clobbering admin limits, switches, or costs.
 * All writes execute inside one atomic SQLite transaction.
 */
export function registerChannelModels(options: RegisterChannelModelsOptions): RegisterChannelModelsResult {
  const {
    channel,
    provider = channel.type,
    normalizeChannelType,
    bindingMode = 'replace',
    entries,
    afterRegister,
  } = options;

  // Deduplicate by public modelId while preserving order (first entry wins).
  const seen = new Map<string, ChannelModelRegistrationItem>();
  for (const item of entries) {
    if (!seen.has(item.modelId)) seen.set(item.modelId, item);
  }
  const uniqueEntries = [...seen.values()];

  return sqlite.transaction(() => {
    let added = 0;

    // 1. Idempotently ensure model catalog rows
    for (const entry of uniqueEntries) {
      const existing = db.select().from(models).where(eq(models.modelId, entry.modelId)).get();
      if (!existing) {
        db.insert(models).values({
          provider,
          modelId: entry.modelId,
          displayName: entry.displayName,
          description: entry.description,
          capabilities: JSON.stringify(entry.capabilities),
          isActive: 0,
        }).run();
        added++;
      } else if (entry.onExistingModel) {
        const patch = entry.onExistingModel(existing);
        if (patch && Object.keys(patch).length > 0) {
          db.update(models).set(patch).where(eq(models.id, existing.id)).run();
        }
      }
    }

    // 2. Bind supportedModels & modelMapping on the channel
    const savedChannel = bindingMode === 'merge'
      ? db.select().from(channels).where(eq(channels.id, channel.id)).get()
      : null;

    const entryModelIds = uniqueEntries.map(e => e.modelId);
    const entryMapping = Object.fromEntries(uniqueEntries.map(e => [e.modelId, e.upstreamModel]));

    const supportedModels = typeof bindingMode === 'object' ? bindingMode.supportedModels : bindingMode === 'merge'
      ? [...new Set([...parseJsonArray(savedChannel?.supportedModels), ...entryModelIds])]
      : entryModelIds;

    const modelMapping = typeof bindingMode === 'object' ? bindingMode.modelMapping : bindingMode === 'merge'
      ? { ...parseJsonRecord(savedChannel?.modelMapping), ...entryMapping }
      : entryMapping;

    const channelPatch: Partial<typeof channels.$inferInsert> = {
      supportedModels: JSON.stringify(supportedModels),
      modelMapping: JSON.stringify(modelMapping),
      updatedAt: new Date().toISOString(),
    };
    if (normalizeChannelType) {
      channelPatch.type = normalizeChannelType;
    }
    db.update(channels).set(channelPatch).where(eq(channels.id, channel.id)).run();

    // 3. Idempotently attach/update ModelSpecification routes
    for (const entry of uniqueEntries) {
      if (!entry.spec) continue;
      const existingSpec = getModelSpecification(entry.modelId);
      if (existingSpec?.routes.some(route => route.channelId === channel.id)) {
        if (entry.spec.onExistingRoute) {
          const updated = entry.spec.onExistingRoute(existingSpec);
          if (updated && JSON.stringify(updated) !== JSON.stringify(existingSpec)) {
            saveModelSpecification(updated);
          }
        }
        continue;
      }

      const route: ModelRoute = {
        id: entry.spec.routeId,
        channelId: channel.id,
        executionModel: entry.modelId,
        upstreamModel: entry.upstreamModel,
        ...(entry.spec.huss ? { huss: entry.spec.huss } : {}),
        enabled: true,
        limits: structuredClone(entry.spec.limits),
        cost: null,
        costUnit: 'unknown',
        resolutionCosts: {},
        priority: channel.priority,
      };

      const nextSpec: ModelSpecification = existingSpec
        ? (entry.spec.onAppendRoute
          ? entry.spec.onAppendRoute(existingSpec, route)
          : { ...existingSpec, routes: [...existingSpec.routes, route] })
        : {
          modelId: entry.modelId,
          kind: entry.spec.kind,
          enabled: true,
          aliases: [],
          limits: structuredClone(entry.spec.limits),
          routes: [route],
          ...(entry.spec.imageFamily ? { imageFamily: entry.spec.imageFamily } : {}),
        };

      saveModelSpecification(nextSpec);
    }

    afterRegister?.();

    return {
      count: entryModelIds.length,
      added,
      models: entryModelIds,
    };
  })();
}

type CatalogState = {
  channel: typeof channels.$inferSelect;
  specs: ModelSpecification[];
  mapping: Record<string, string>;
  excluded: Set<string>;
};
type CatalogPlan = {
  entries: ChannelModelRegistrationItem[];
  // Withdraw authorization without deleting the saved mapping or editing a route.
  unavailable?: Set<string>;
  warnings?: string[];
};

/** Discover without a transaction. Re-read mutable configuration under the write lock. */
export async function refreshAuthorizedModels<T>(
  id: number, provider: 'mj' | 'funai' | 'huss', discover: () => Promise<T>,
  plan: (catalog: T, state: CatalogState) => CatalogPlan,
) {
  const read = () => db.select().from(channels).where(eq(channels.id, id)).get();
  const before = read();
  if (!before) throw new Error('渠道不存在');
  const catalog = await discover();
  return sqlite.transaction(() => {
    const channel = read();
    if (!channel || before.apiKey !== channel.apiKey || before.baseUrl !== channel.baseUrl || before.type !== channel.type) {
      throw Object.assign(new Error('同步期间渠道地址、类型或 Key 已变更，请重新同步'), { status: 409 });
    }
    const mapping = JSON.parse(channel.modelMapping || '{}');
    const supported = JSON.parse(channel.supportedModels || '[]');
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.values(mapping).some(v => typeof v !== 'string')
      || !Array.isArray(supported) || supported.some(v => typeof v !== 'string')) {
      throw new Error('渠道模型关联格式无效，原配置未修改');
    }
    const excluded = excludedFromCatalog(id);
    const specs = getModelSpecifications();
    if (!Array.isArray(specs) || specs.some(spec => !Array.isArray(spec?.routes) || !Array.isArray(spec?.aliases))) {
      throw new Error('模型规格配置格式无效，原配置未修改');
    }
    const {entries, unavailable, warnings = []} = plan(catalog, {channel, specs, mapping, excluded});
    const keep = new Set<string>(supported.filter(key => !excluded.has(key) && !unavailable?.has(key)));
    for (const key of excluded) delete mapping[key];
    const eligible = entries.filter(entry => !excluded.has(entry.modelId));
    for (const entry of eligible) {
      keep.add(entry.modelId);
      // Explicit mappings take precedence. Provider-specific legacy upgrades happen in plan().
      if (!Object.hasOwn(mapping, entry.modelId)) mapping[entry.modelId] = entry.upstreamModel;
    }
    const result = registerChannelModels({
      channel, provider, normalizeChannelType: provider, entries: eligible,
      bindingMode: {supportedModels: [...keep], modelMapping: mapping},
    });
    return warnings.length ? { ...result, warnings } : result;
  }).immediate();
}
