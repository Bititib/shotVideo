import { eq } from 'drizzle-orm';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import type { ModelRoute, ModelSpecification } from '../../shared/modelRouting.js';
import { getModelSpecification, saveModelSpecification } from './modelRoutingService.js';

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
  /** 'replace' overwrites supportedModels & modelMapping; 'merge' unions with existing bindings. */
  bindingMode?: 'replace' | 'merge';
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

    const supportedModels = bindingMode === 'merge'
      ? [...new Set([...parseJsonArray(savedChannel?.supportedModels), ...entryModelIds])]
      : entryModelIds;

    const modelMapping = bindingMode === 'merge'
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
