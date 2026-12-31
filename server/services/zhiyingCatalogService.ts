import { originalZhiyingTransport } from './zhiyingTransport.js';
import { eq } from 'drizzle-orm';
import {
  isZhiyingVideoModel, ZHIYING_CHANNEL_TYPE, ZHIYING_VIDEO_MODELS, zhiyingApiBase, zhiyingVideoSpec,
} from '../../shared/zhiyingVideo.js';
import { db, sqlite } from '../db/index.js';
import { channels, models } from '../db/schema.js';
import { getModelSpecification, saveModelSpecification } from './modelRoutingService.js';
import { resolveApiModelId, validatePublicModelName } from './publicModelNameService.js';
import { transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';

import { saveZhiyingBinding, zhiyingBindings } from './zhiyingModelBindings.js';
import { zhiyingCatalogProfile } from './zhiyingCatalogProfile.js';
import type { ZhiyingModelProfile } from '../../shared/zhiyingModelConfiguration.js';
import { builtinZhiyingProfile } from './zhiyingModelRegistry.js';
import { allowsDuration } from '../../shared/modelRouting.js';

type Channel = typeof channels.$inferSelect;
const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

export async function fetchZhiyingVideoModels(channel: Pick<Channel, 'baseUrl' | 'apiKey' | 'timeout'> & Partial<Pick<Channel, 'id'>>, includeAll = false) {
  const url = zhiyingApiBase(channel.baseUrl) + '/v1/models';
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store', headers: { Authorization: 'Bearer ' + channel.apiKey },
      redirect: 'error', signal: AbortSignal.timeout(channel.timeout || 30_000) });
  } catch (error) {
    throw Object.assign(new Error(transportDiagnostic('智赢', '读取模型目录', error, channel.apiKey)), { status: 502 });
  }
  const failure = (detail: unknown, requestId?: string) => Object.assign(new Error(upstreamDiagnostic('智赢',
    '读取模型目录', detail, channel.apiKey, response.status, requestId || response.headers.get('x-request-id') || undefined)), { status: 502 });
  const raw = await response.json().catch(() => { throw failure('响应不是完整的 JSON 模型目录'); });
  if (!response.ok || raw?.error) {
    const error = raw?.error;
    throw failure({ code: error?.code, message: typeof error?.message === 'string' ? error.message : '上游未提供错误详情',
      detail: typeof error?.type === 'string' ? error.type : undefined }, error?.request_id);
  }
  if (!Array.isArray(raw?.data)) throw failure('响应缺少 data 模型列表，原配置未修改');
  if (raw.unavailable !== undefined && !Array.isArray(raw.unavailable)) {
    throw failure('unavailable 不是列表，原配置未修改');
  }
  const available = new Set<string>();
  const blocked = new Map<string, string>();
  for (const row of raw.data) {
    if (typeof row?.id !== 'string' || !row.id.trim()) throw failure('模型目录含无效 ID，原配置未修改');
    if (!includeAll && !isZhiyingVideoModel(row.id)) continue;
    // The provider defines data as the available list. An explicit non-available
    // status or a mismatched media type overrides membership in that list.
    if (row.media_type !== 'video' || row.available === false || (row.status !== undefined && row.status !== 'available')) {
      const field = (value: unknown) => typeof value === 'string' ? JSON.stringify(value.slice(0, 80)) : '缺失或格式异常';
      blocked.set(row.id, `data 返回 media_type=${field(row.media_type)}、status=${field(row.status)}`);
      continue;
    }
    available.add(row.id);
  }
  for (const row of raw.unavailable ?? []) {
    if (typeof row?.id !== 'string' || !includeAll && !isZhiyingVideoModel(row.id)) continue;
    blocked.set(row.id, available.has(row.id) ? '同时出现在 data 和 unavailable' : '出现在 unavailable 列表');
  }
  // A mixed catalog normally includes images and unopened products. Those are
  // not failed video routes. Diagnose only built-in or configured video models,
  // while keeping every blocked ID excluded from authorization below.
  const bindings = channel.id === undefined ? [] : zhiyingBindings(sqlite).filter(row => row.channelId === channel.id);
  const managed = new Set<string>([...ZHIYING_VIDEO_MODELS.filter(id => !bindings.some(row => row.modelId === id)),
    ...bindings.map(row => row.upstreamModel)]);
  const warnings = [...blocked].filter(([id]) => managed.has(id))
    .map(([id, reason]) => failure(`${id} ${reason}，暂不接收该线路的新任务`).message);
  return { available: (includeAll ? [...available] : [...ZHIYING_VIDEO_MODELS]).filter(id => available.has(id) && !blocked.has(id)), warnings, rows: raw.data as Record<string, any>[] };
}

function checkSavedProfile(saved: ZhiyingModelProfile, live: ZhiyingModelProfile) {
  const d = saved.limits.duration;
  const seconds = d.mode === 'options' ? d.values : d.mode === 'fixed' ? [d.min]
    : Array.from({ length: Math.floor((d.max - d.min) / d.step) + 1 }, (_, i) => d.min + i * d.step);
  const missingCombination = live.durationsByResolution && saved.limits.resolutions.some(resolution => {
    const advertised = new Set(live.durationsByResolution?.[resolution]);
    const previous = new Set(saved.durationsByResolution?.[resolution] ?? seconds);
    return seconds.some(n => previous.has(n) && !advertised.has(n));
  });
  const mixedBudgetShrank = live.promptMaxNonAscii !== undefined && saved.promptMax > live.promptMaxNonAscii
    && ((saved.promptMaxNonAscii ?? saved.promptMax) > live.promptMaxNonAscii
      || (saved.promptMaxAscii ?? saved.promptMax) > (live.promptMaxAscii ?? live.promptMax));
  if (missingCombination || mixedBudgetShrank || seconds.some(n => !allowsDuration(live.limits.duration, n)) || !live.localPromptLimit && saved.promptMax > live.promptMax
    || live.adaptiveRequiresVideo && !saved.adaptiveRequiresVideo && saved.limits.ratios.includes('adaptive')
    || (saved.promptMin ?? 1) < (live.promptMin ?? 1)
    || JSON.stringify(originalZhiyingTransport(saved.transport)) !== JSON.stringify(live.transport)
    || saved.supportsAudioSwitch && !live.supportsAudioSwitch || live.distinctReferences && !saved.distinctReferences
    || (['videoFormats','audioFormats','imageFormats'] as const).some(k => live[k] && (!saved[k] || saved[k]!.some(f => !live[k]!.includes(f))))
    || (live.audioDurationMin ?? 0) > (saved.audioDurationMin ?? 0)
    || !saved.limits.resolutions.every(r => live.limits.resolutions.includes(r)) || !saved.limits.ratios.every(r => live.limits.ratios.includes(r))
    || (['maxImages', 'maxVideos', 'maxAudios', 'maxReferences'] as const).some(k => saved.limits[k]! > live.limits[k]!)
    || (['image', 'video', 'audio'] as const).some(k => saved.fileMaxBytes[k] > live.fileMaxBytes[k])
    || live.avDurationMax !== undefined && (saved.avDurationMax === undefined || saved.avDurationMax > live.avDurationMax)
    || live.videoDurationMin !== undefined && (saved.videoDurationMin === undefined || saved.videoDurationMin < live.videoDurationMin)
    || (['videoDurationMax', 'videoDurationTotalMax', 'audioDurationMax', 'audioDurationTotalMax', 'totalBytes', 'imagesTotalBytes'] as const).some(k => live[k] !== undefined && (saved[k] === undefined || saved[k]! > live[k]!))
    || saved.limits.maxVideos > 0 && saved.videoDurationTotal !== live.videoDurationTotal || saved.referenceMode && !live.referenceMode || saved.directProcessing && !live.directProcessing)
    throw new Error('上游参数已变化，请重新核对并保存模型配置');
}

export async function syncZhiyingModels(channel: Channel) {
  const channelBindings = () => zhiyingBindings(sqlite).filter(row => row.channelId === channel.id);
  const bindings = channelBindings();
  const { available: upstreamAvailable, warnings, rows } = await fetchZhiyingVideoModels(channel, true);
  return sqlite.transaction(() => {
    const current = db.select().from(channels).where(eq(channels.id, channel.id)).get();
    if (!current || current.type !== ZHIYING_CHANNEL_TYPE || current.apiKey !== channel.apiKey || current.baseUrl !== channel.baseUrl
      || current.modelMapping !== channel.modelMapping || current.supportedModels !== channel.supportedModels
      || JSON.stringify(channelBindings()) !== JSON.stringify(bindings)) {
      throw conflict('读取智赢目录期间渠道配置已变更，请重新同步');
    }
    const mapping: Record<string, string> = JSON.parse(current.modelMapping || '{}');
    const previous: string[] = JSON.parse(current.supportedModels || '[]');
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.values(mapping).some(v => typeof v !== 'string')
      || !Array.isArray(previous) || previous.some(v => typeof v !== 'string')) throw conflict('渠道模型关联格式无效，原配置未修改');
    let added = 0;
    const available: string[] = [];
    for (const id of ZHIYING_VIDEO_MODELS) {
      // An explicitly mapped built-in follows its saved upstream, even if its former ID returns.
      if (!upstreamAvailable.includes(id) || bindings.some(binding => binding.modelId === id)) continue;
      const matches = rows.filter(row => row.id === id);
      let profile: ZhiyingModelProfile | undefined;
      // Only the historical identity-only response can use the old contract. Never
      // treat malformed capability data or a new endpoint as an old catalog.
      if (matches.some(row => Object.keys(row).some(key =>
        /^(?:resolutions|aspect_ratios|prompt_|reference_|default_|generate_audio|recommended_status_poll|create_endpoint|status_endpoint|content_endpoint)/.test(key)))) {
        try {
          if (matches.length !== 1) throw new Error('目录存在重复 ID');
          profile = zhiyingCatalogProfile(matches[0]);
        } catch (error) {
          warnings.push(`${id}：${(error as Error).message}，暂停接收新任务，请在模型与参数中核对上游配置`);
          continue;
        }
      }
      const builtin = zhiyingVideoSpec(id);
      const displayName = builtin.displayName, limits = profile?.limits ?? builtin.limits;
      const existing = db.select().from(models).where(eq(models.modelId, id)).get();
      if (existing && (existing.provider !== ZHIYING_CHANNEL_TYPE || !JSON.parse(existing.capabilities).includes('video'))) {
        throw conflict(`公开模型 ID ${id} 已被其他产品占用，原配置未修改`);
      }
      validatePublicModelName(id, displayName, existing?.id);
      if (!existing && (resolveApiModelId(id) !== id || resolveApiModelId(displayName) !== displayName || getModelSpecification(id))) {
        throw conflict(`公开模型 ID ${id} 已由原有别名或规格使用，原配置未修改`);
      }
      if (Object.hasOwn(mapping, id) && mapping[id] !== id) throw conflict(`${id} 已有不同的上游映射，原配置未修改`);
      if (!existing) {
        db.insert(models).values({ provider: ZHIYING_CHANNEL_TYPE, modelId: id, displayName, capabilities: '["video"]',
          description: `由 ${current.name} 同步；请配置本站售价后启用。`, isActive: 0 }).run();
        added++;
      }
      mapping[id] = id;
      const spec = getModelSpecification(id);
      const routes = spec?.routes.filter(r => r.channelId === channel.id) || [];
      if (routes.some(r => r.upstreamModel !== id || r.executionModel !== id)) throw conflict(`${id} 已有不同线路映射，原配置未修改`);
      if (routes.length && profile) {
        // Old installations have an implicit contract. Do not silently switch their
        // endpoints or expand a live product when the first complete catalog arrives.
        try {
          const legacy = builtinZhiyingProfile(id)!;
          for (const route of routes) checkSavedProfile({ ...legacy, limits: route.limits }, profile);
        } catch (error) {
          warnings.push(`${id}：${(error as Error).message}，保留配置并暂停接收新任务`);
          continue;
        }
      }
      available.push(id);
      if (routes.length) continue;
      const route = { id: `zhiying-${channel.id}-${id}`, channelId: channel.id, executionModel: id, upstreamModel: id,
        enabled: true, limits, cost: null, costUnit: 'unknown' as const, resolutionCosts: {}, priority: current.priority };
      saveModelSpecification(spec ? { ...spec, routes: [...spec.routes, route] }
        : { kind: 'video', modelId: id, enabled: true, aliases: [], limits, routes: [route] });
      if (profile) saveZhiyingBinding(sqlite, { channelId: channel.id, modelId: id, upstreamModel: id, profile });
    }
    const manualAvailable = bindings.filter(binding => {
      if (!upstreamAvailable.includes(binding.upstreamModel)) return false;
      try {
        const matches = rows.filter(row => row.id === binding.upstreamModel);
        if (matches.length !== 1) throw new Error('目录存在重复 ID');
        checkSavedProfile(binding.profile, zhiyingCatalogProfile(matches[0]));
        return true;
      } catch (error) {
        warnings.push(`${binding.modelId}：${(error as Error).message}，保留配置并暂停接收新任务`); return false;
      }
    }).map(row => row.modelId);
    const managedIds = new Set([...ZHIYING_VIDEO_MODELS, ...bindings.map(row => row.modelId)]);
    // Only available IDs may receive new work. Keep the mapping and original route for already accepted tasks.
    const synced = [...ZHIYING_VIDEO_MODELS.filter(id => available.includes(id) || manualAvailable.includes(id)),
      ...manualAvailable.filter(id => !isZhiyingVideoModel(id))];
    const supported = [...new Set([...previous.filter(id => !managedIds.has(id)), ...synced])];
    db.update(channels).set({ supportedModels: JSON.stringify(supported), modelMapping: JSON.stringify(mapping),
      updatedAt: new Date().toISOString() }).where(eq(channels.id, current.id)).run();
    return { count: synced.length, added, models: synced, ...(warnings.length ? { warnings } : {}) };
  }).immediate();
}
