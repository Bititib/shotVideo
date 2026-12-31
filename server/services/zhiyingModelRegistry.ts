import { sqlite } from '../db/index.js';
import { isZhiyingVideoModel, zhiyingVideoSpec } from '../../shared/zhiyingVideo.js';
import type { ZhiyingModelProfile } from '../../shared/zhiyingModelConfiguration.js';
import { zhiyingBindings } from './zhiyingModelBindings.js';
import { getModelSpecification } from './modelRoutingService.js';

export function isConfiguredZhiyingModel(id: unknown): id is string {
  return isZhiyingVideoModel(id) || typeof id === 'string' && id.startsWith('Lx-') && zhiyingBindings(sqlite).some(row => row.modelId === id);
}
export function builtinZhiyingProfile(id: string): ZhiyingModelProfile | undefined {
  if (!isZhiyingVideoModel(id)) return;
  const { limits, promptMax } = zhiyingVideoSpec(id);
  return { limits, promptMax, videoDurationTotal: id === 'sd-2.5-fullblood',
    fileMaxBytes: { image: 20 * 1024 ** 2, video: 100 * 1024 ** 2, audio: 100 * 1024 ** 2 },
    referenceMode: true, directProcessing: true };
}
export function configuredZhiyingProfile(modelId: string, channelId?: number, upstreamModel?: string) {
  const builtin = isZhiyingVideoModel(modelId);
  if (!builtin && (typeof modelId !== 'string' || !modelId.startsWith('Lx-'))) return;
  const bindings = zhiyingBindings(sqlite).filter(row => row.modelId === modelId);
  // A second channel must not change the first route's defaults for a legacy product.
  if (builtin && channelId === undefined && bindings.length) channelId = getModelSpecification(modelId)?.routes[0]?.channelId;
  const binding = bindings.find(row => channelId === undefined || row.channelId === channelId);
  if (binding) return upstreamModel === undefined || upstreamModel === binding.upstreamModel ? binding.profile : undefined;
  // Old installations and ID-only catalogs predate saved profiles.
  if (builtin && (upstreamModel === undefined || upstreamModel === modelId)) return builtinZhiyingProfile(modelId);
}
