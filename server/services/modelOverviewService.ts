import { db } from '../db/index.js';
import { channels, modelPricing, models, tierModelAccess, tiers } from '../db/schema.js';
import { archivedApipathModelIds } from './apipathModelArchive.js';
import { getModelSpecifications } from './modelRoutingService.js';
import { getModelSuccessRates } from './modelSuccessRateService.js';
import { resolveRenamedModelId } from './renamedModelIds.js';
import { canonicalZonghengModelId } from '../../shared/zonghengVideo.js';
import type { ModelSpecification } from '../../shared/modelRouting.js';
import type {
  ModelOverviewChannelRef,
  ModelOverviewItem,
  ModelOverviewPricing,
  ModelOverviewResponse,
  ModelOverviewSpecSummary,
  ModelReadinessIssue,
  ModelReadinessStatus,
} from '../../shared/modelOverview.js';

function parseJsonArray<T = string>(raw: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string | null | undefined): Record<string, any> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function primaryKindOf(capabilities: string[]): ModelOverviewItem['primaryKind'] {
  if (capabilities.includes('video')) return 'video';
  if (capabilities.includes('image') || capabilities.includes('image_gen')) return 'image';
  if (capabilities.includes('tts')) return 'tts';
  if (capabilities.includes('music')) return 'music';
  if (capabilities.includes('text')) return 'text';
  return 'other';
}

function formatDurationLabel(spec: ModelSpecification): string | null {
  if (spec.kind !== 'video') return null;
  const d = spec.limits.duration;
  if (!d) return null;
  if (d.mode === 'fixed') return `${d.min}s`;
  if (d.mode === 'options' && d.values.length) {
    const sorted = [...d.values].sort((a, b) => a - b);
    return sorted.length > 4 ? `${sorted[0]}–${sorted[sorted.length - 1]}s` : `${sorted.join('/')}s`;
  }
  return `${d.min}–${d.max}s`;
}

function buildSpecSummary(spec: ModelSpecification | undefined): ModelOverviewSpecSummary {
  if (!spec) {
    return {
      exists: false,
      enabled: false,
      kind: null,
      resolutions: [],
      ratios: [],
      maxImages: null,
      maxVideos: null,
      maxAudios: null,
      durationLabel: null,
      routeCount: 0,
    };
  }
  return {
    exists: true,
    enabled: Boolean(spec.enabled),
    kind: spec.kind,
    resolutions: spec.limits.resolutions || [],
    ratios: spec.limits.ratios || [],
    maxImages: spec.limits.maxImages ?? null,
    maxVideos: spec.limits.maxVideos ?? null,
    maxAudios: spec.limits.maxAudios ?? null,
    durationLabel: formatDurationLabel(spec),
    routeCount: Array.isArray(spec.routes) ? spec.routes.length : 0,
  };
}

export interface ModelOverviewInput {
  models: Array<{
    id: number;
    modelId: string;
    displayName: string;
    provider: string;
    description: string | null;
    capabilities: string;
    isActive: number;
  }>;
  channels: Array<{
    id: number;
    name: string;
    type: string;
    status: number;
    supportedModels: string;
    modelMapping: string;
  }>;
  pricingRules: Array<{
    id: number;
    modelPattern: string;
    billingType: string;
    inputPrice: number;
    outputPrice: number;
    extraParams: string | null;
  }>;
  tiers: Array<{
    id: number;
    name: string;
    displayName: string;
    sortOrder: number;
  }>;
  tierAccessPairs: Array<{ tierId: number; modelId: number }>;
  specs: ModelSpecification[];
  successRates24h: Record<string, { total: number; succeeded: number; failed: number; rate: number | null }>;
  archivedIds?: Set<string>;
  resolveCanonical?: (modelId: string) => string;
}

/** Pure builder so unit tests can verify every readiness check cleanly without needing a full server. */
export function buildModelOverview(input: ModelOverviewInput): ModelOverviewResponse {
  const archived = input.archivedIds || new Set<string>();
  const resolveCanonical = input.resolveCanonical || ((id: string) => id);
  const channelById = new Map(input.channels.map(ch => [ch.id, ch]));
  const channelSupported = new Map<number, Set<string>>();
  const channelMapping = new Map<number, Record<string, any>>();
  for (const ch of input.channels) {
    channelSupported.set(ch.id, new Set(parseJsonArray<string>(ch.supportedModels)));
    channelMapping.set(ch.id, parseJsonObject(ch.modelMapping));
  }

  const ruleByPattern = new Map<string, (typeof input.pricingRules)[number]>();
  let wildcardRule: (typeof input.pricingRules)[number] | undefined;
  for (const rule of input.pricingRules) {
    ruleByPattern.set(rule.modelPattern, rule);
    if (rule.modelPattern === '*') wildcardRule = rule;
  }

  const specByModelId = new Map(input.specs.map(s => [s.modelId, s]));
  const accessByModelId = new Map<number, Set<number>>();
  for (const pair of input.tierAccessPairs) {
    let set = accessByModelId.get(pair.modelId);
    if (!set) {
      set = new Set<number>();
      accessByModelId.set(pair.modelId, set);
    }
    set.add(pair.tierId);
  }

  const sortedTiers = [...input.tiers].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const items: ModelOverviewItem[] = [];

  for (const m of input.models) {
    if (archived.has(m.modelId)) continue;
    const capabilities = parseJsonArray<string>(m.capabilities);
    const primaryKind = primaryKindOf(capabilities);
    const isActive = m.isActive === 1;
    const canonical = resolveCanonical(canonicalZonghengModelId(m.modelId));
    const spec = specByModelId.get(m.modelId) || specByModelId.get(canonical);

    // 1. Channels (both direct channel.supportedModels and specification routes)
    const channelRefsById = new Map<number, ModelOverviewChannelRef>();
    for (const ch of input.channels) {
      const supported = channelSupported.get(ch.id)!;
      if (supported.has(m.modelId)) {
        const mapping = channelMapping.get(ch.id)!;
        channelRefsById.set(ch.id, {
          id: ch.id,
          name: ch.name,
          type: ch.type,
          active: ch.status === 1,
          upstreamModel: typeof mapping[m.modelId] === 'string' ? mapping[m.modelId] : null,
          source: 'channel',
        });
      }
    }
    if (spec?.routes?.length) {
      for (const route of spec.routes) {
        const ch = channelById.get(route.channelId);
        if (!ch) continue;
        const existing = channelRefsById.get(ch.id);
        const active = ch.status === 1 && route.enabled !== false;
        if (!existing) {
          channelRefsById.set(ch.id, {
            id: ch.id,
            name: ch.name,
            type: ch.type,
            active,
            upstreamModel: route.upstreamModel || null,
            source: 'spec_route',
          });
        } else if (!existing.upstreamModel && route.upstreamModel) {
          existing.upstreamModel = route.upstreamModel;
        }
      }
    }
    const boundChannels = Array.from(channelRefsById.values());
    const activeChannelCount = boundChannels.filter(c => c.active).length;

    // 2. Pricing
    const exactRule = ruleByPattern.get(m.modelId) || ruleByPattern.get(canonical);
    let pricing: ModelOverviewPricing;
    if (exactRule) {
      pricing = {
        status: 'configured',
        ruleId: exactRule.id,
        modelPattern: exactRule.modelPattern,
        billingType: exactRule.billingType as ModelOverviewPricing['billingType'],
        inputPrice: Number(exactRule.inputPrice),
        outputPrice: Number(exactRule.outputPrice),
        extraParams: parseJsonObject(exactRule.extraParams),
      };
    } else if (wildcardRule) {
      pricing = {
        status: 'inherited',
        ruleId: wildcardRule.id,
        modelPattern: '*',
        billingType: wildcardRule.billingType as ModelOverviewPricing['billingType'],
        inputPrice: Number(wildcardRule.inputPrice),
        outputPrice: Number(wildcardRule.outputPrice),
        extraParams: parseJsonObject(wildcardRule.extraParams),
      };
    } else {
      pricing = {
        status: 'missing',
        ruleId: null,
        modelPattern: null,
        billingType: null,
        inputPrice: null,
        outputPrice: null,
        extraParams: {},
      };
    }

    // 3. Tier access
    const tierSet = accessByModelId.get(m.id) || new Set<number>();
    const tierAccessList = sortedTiers.map(t => ({
      tierId: t.id,
      name: t.name,
      displayName: t.displayName,
      allowed: tierSet.has(t.id),
    }));
    const authorizedTierCount = tierAccessList.filter(t => t.allowed).length;
    const freeTier = tierAccessList.find(t => t.name === 'free');
    const freeTierAllowed = Boolean(freeTier?.allowed);

    // 4. 24h success rate
    const rateEntry = input.successRates24h[m.modelId] || input.successRates24h[canonical];
    const successRate24h = rateEntry
      ? { total: rateEntry.total, succeeded: rateEntry.succeeded, failed: rateEntry.failed, rate: rateEntry.rate }
      : { total: 0, succeeded: 0, failed: 0, rate: null };

    // 5. Readiness issues
    const issues: ModelReadinessIssue[] = [];
    if (!isActive) {
      issues.push({ code: 'model_disabled', severity: 'info', label: '已停用' });
    }
    if (boundChannels.length === 0) {
      issues.push({ code: 'no_channel', severity: 'error', label: '未绑定渠道' });
    } else if (activeChannelCount === 0) {
      issues.push({ code: 'channel_disabled', severity: 'error', label: '渠道已停用' });
    }
    if (pricing.status === 'missing') {
      issues.push({ code: 'no_price', severity: 'error', label: '未定价' });
    } else if (pricing.status === 'inherited') {
      issues.push({ code: 'inherited_price', severity: 'warning', label: '使用默认价' });
    }
    if (authorizedTierCount === 0) {
      issues.push({ code: 'no_tier', severity: 'error', label: '未授权等级' });
    }
    if ((primaryKind === 'video' || primaryKind === 'image') && !spec) {
      issues.push({ code: 'no_spec', severity: 'warning', label: '未配规格' });
    } else if (spec && !spec.enabled) {
      issues.push({ code: 'spec_disabled', severity: 'warning', label: '规格已停用' });
    }
    if (successRate24h.total >= 3 && successRate24h.rate !== null && successRate24h.rate < 80) {
      issues.push({
        code: 'low_success_rate',
        severity: 'warning',
        label: `24h 成功率 ${successRate24h.rate}%`,
      });
    }

    const hasError = issues.some(i => i.severity === 'error');
    const hasWarning = issues.some(i => i.severity === 'warning');
    const readiness: ModelReadinessStatus = !isActive
      ? 'disabled'
      : hasError
        ? 'blocked'
        : hasWarning
          ? 'warning'
          : 'ready';

    items.push({
      id: m.id,
      modelId: m.modelId,
      displayName: m.displayName,
      provider: m.provider,
      description: m.description || '',
      capabilities,
      primaryKind,
      isActive,
      readiness,
      issues,
      channels: boundChannels,
      activeChannelCount,
      pricing,
      spec: buildSpecSummary(spec),
      tiers: tierAccessList,
      authorizedTierCount,
      freeTierAllowed,
      successRate24h,
    });
  }

  // Sort: blocked first (needs attention), then warning, then ready, then disabled
  const rank: Record<ModelReadinessStatus, number> = { blocked: 0, warning: 1, ready: 2, disabled: 3 };
  items.sort((a, b) => rank[a.readiness] - rank[b.readiness] || a.primaryKind.localeCompare(b.primaryKind) || a.modelId.localeCompare(b.modelId));

  const summary = {
    total: items.length,
    ready: items.filter(i => i.readiness === 'ready').length,
    warning: items.filter(i => i.readiness === 'warning').length,
    blocked: items.filter(i => i.readiness === 'blocked').length,
    disabled: items.filter(i => i.readiness === 'disabled').length,
    missingChannel: items.filter(i => i.activeChannelCount === 0).length,
    missingPrice: items.filter(i => i.pricing.status === 'missing').length,
    missingTier: items.filter(i => i.authorizedTierCount === 0).length,
  };

  return {
    checkedAt: new Date().toISOString(),
    summary,
    tiers: sortedTiers.map(({ id, name, displayName, sortOrder }) => ({ id, name, displayName, sortOrder })),
    items,
  };
}

/** Read-only aggregation for the admin Model Overview page. */
export function getAdminModelOverview(): ModelOverviewResponse {
  const allModels = db.select().from(models).all();
  const allChannels = db.select({
    id: channels.id,
    name: channels.name,
    type: channels.type,
    status: channels.status,
    supportedModels: channels.supportedModels,
    modelMapping: channels.modelMapping,
  }).from(channels).all();
  const pricingRules = db.select({
    id: modelPricing.id,
    modelPattern: modelPricing.modelPattern,
    billingType: modelPricing.billingType,
    inputPrice: modelPricing.inputPrice,
    outputPrice: modelPricing.outputPrice,
    extraParams: modelPricing.extraParams,
  }).from(modelPricing).all();
  const allTiers = db.select({
    id: tiers.id,
    name: tiers.name,
    displayName: tiers.displayName,
    sortOrder: tiers.sortOrder,
  }).from(tiers).all();
  const tierAccessPairs = db.select({
    tierId: tierModelAccess.tierId,
    modelId: tierModelAccess.modelId,
  }).from(tierModelAccess).all();
  const specs = getModelSpecifications();
  const rateResp = getModelSuccessRates('24h');
  const archivedIds = archivedApipathModelIds();

  return buildModelOverview({
    models: allModels,
    channels: allChannels,
    pricingRules,
    tiers: allTiers,
    tierAccessPairs,
    specs,
    successRates24h: rateResp.models,
    archivedIds,
    resolveCanonical: resolveRenamedModelId,
  });
}
