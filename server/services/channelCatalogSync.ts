import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channels } from '../db/schema.js';
import { FUNAI_MODEL_PREFIX, funAiModelKind, funAiModelLimits } from '../../shared/funAi.js';
import { imageSpecificationId } from '../../shared/modelRouting.js';
import { BB_25_301010_MODEL } from '../../shared/hussVideo.js';
import { MJ_FAMILY, MJ_MODEL_ID, MJ_UPSTREAM_MODEL, mjLimits } from '../../shared/mj.js';
import { fetchFunAiModels, type FunAiChannel } from './funAiAdapter.js';
import { fetchHussVideoModels, hussBbModelLimits, type HussChannel } from './hussVideoAdapter.js';
import { fetchMjModels, type MjChannel } from './mjAdapter.js';
import { registerChannelModels, type ChannelModelRegistrationItem } from './channelModelRegistrationService.js';

type BaseChannelMeta = { id: number; name: string; priority: number };

export async function syncFunAiModels(channel: FunAiChannel & BaseChannelMeta) {
  const discovered = await fetchFunAiModels(channel);
  const valid = discovered
    .filter(id => funAiModelKind(id))
    .map(upstream => ({
      upstream,
      execution: FUNAI_MODEL_PREFIX + upstream,
      kind: funAiModelKind(upstream)!,
      limits: funAiModelLimits(upstream),
    }));

  const entries: ChannelModelRegistrationItem[] = valid.flatMap(entry =>
    (entry.kind === 'image' ? entry.limits.resolutions : ['']).map(resolution => {
      const saleId = resolution ? imageSpecificationId(entry.execution, resolution) : entry.execution;
      const limits = { ...structuredClone(entry.limits), ...(resolution ? { resolutions: [resolution] } : {}) };
      return {
        modelId: saleId,
        upstreamModel: entry.upstream,
        displayName: 'FunAI · ' + entry.upstream + (resolution ? ' · ' + resolution : ''),
        description: '由 ' + channel.name + ' 同步；请配置售价后启用。',
        capabilities: [entry.kind],
        spec: {
          kind: entry.kind,
          routeId: 'funai-' + channel.id + '-' + entry.upstream + (resolution ? '-' + resolution.toLowerCase() : ''),
          limits,
          ...(resolution ? { imageFamily: entry.execution } : {}),
        },
      };
    }),
  );

  const result = registerChannelModels({
    channel: { id: channel.id, name: channel.name, type: 'funai', priority: channel.priority },
    provider: 'funai',
    normalizeChannelType: 'funai',
    entries,
  });

  return { ...result, skipped: discovered.filter(id => !funAiModelKind(id)).length };
}

/** HUSS BB keeps the existing public model ID so API users do not need to migrate. */
export async function syncHussModels(channel: HussChannel & BaseChannelMeta) {
  const upstream = await fetchHussVideoModels(channel);
  const oldChannel = db.select().from(channels).where(eq(channels.id, channel.id)).get();
  const previousMapping: Record<string, string> = JSON.parse(oldChannel?.modelMapping || '{}');

  const entries: ChannelModelRegistrationItem[] = upstream.map(model => {
    const limits = hussBbModelLimits();
    return {
      modelId: BB_25_301010_MODEL,
      upstreamModel: model.id,
      displayName: BB_25_301010_MODEL,
      description: '由 ' + channel.name + '（HUSS）同步；请配置本站售价后启用。',
      capabilities: ['video'],
      spec: {
        kind: 'video',
        routeId: 'huss-' + channel.id + '-' + model.id,
        limits,
        onExistingRoute: (existingSpec) => ({
          ...existingSpec,
          limits: structuredClone(limits),
          routes: existingSpec.routes.map(route =>
            route.channelId === channel.id
              && route.executionModel === BB_25_301010_MODEL
              && route.upstreamModel === previousMapping[BB_25_301010_MODEL]
              ? { ...route, upstreamModel: model.id, limits: structuredClone(limits) }
              : route,
          ),
        }),
        onAppendRoute: (existingSpec, route) => ({
          ...existingSpec,
          limits: structuredClone(limits),
          routes: [...existingSpec.routes, route],
        }),
      },
    };
  });

  return registerChannelModels({
    channel: { id: channel.id, name: channel.name, type: 'huss', priority: channel.priority },
    provider: 'huss',
    normalizeChannelType: 'huss',
    entries,
  });
}

/** Only the requested MJ model is imported, even when the key exposes other models. */
export async function syncMjModels(channel: MjChannel & BaseChannelMeta) {
  const available = (await fetchMjModels(channel)).includes(MJ_UPSTREAM_MODEL);
  const entries: ChannelModelRegistrationItem[] = available
    ? [{
      modelId: MJ_MODEL_ID,
      upstreamModel: MJ_UPSTREAM_MODEL,
      displayName: 'MJ · 1K',
      description: 'MJ 图片生成；1K，完整保留上游图片，按次计费，最多 6 张参考图。请配置按次售价后启用。',
      capabilities: ['image'],
      spec: {
        kind: 'image',
        routeId: 'mj-' + channel.id,
        limits: mjLimits(),
        imageFamily: MJ_FAMILY,
        onExistingRoute: (existing) => ({
          ...existing,
          limits: { ...existing.limits, maxOutputs: 4, outputsPerTask: 4 },
          routes: existing.routes.map(route =>
            route.channelId === channel.id
              ? { ...route, limits: { ...route.limits, maxOutputs: 4, outputsPerTask: 4 } }
              : route,
          ),
        }),
        onAppendRoute: (existing, route) => ({
          ...existing,
          limits: { ...existing.limits, maxOutputs: 4, outputsPerTask: 4 },
          routes: [...existing.routes, route],
        }),
      },
    }]
    : [];

  return registerChannelModels({
    channel: { id: channel.id, name: channel.name, type: 'mj', priority: channel.priority },
    provider: 'mj',
    entries,
  });
}
