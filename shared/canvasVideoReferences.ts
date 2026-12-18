import { siYueTianManagedVideoSpec } from './siYueTianManagedVideo';
import { getZonghengVideoReferenceLimits } from './zonghengVideo';
import { isSnumomWanVideoModel } from './snumomWanNsfw';
import { SNUMOM_MUSE_MODEL } from './snumomMuse';
import { getHayaVideoSpec } from './hayaVideo';
import { getSiYueTianC2Model } from './siYueTianVideoC2';
import { getHmStudioAdditionalVideoModel } from './hmStudioVideo';

// Explicitly supported by the existing video route/adapters. Unknown models
// remain usable in other modes; never infer multimodal support from a name.
export type VideoReferenceLimits = { images: number; videos: number; audios: number; wavOnly?: boolean };
// Only legacy models without a managed routing profile use these defaults.
const legacyMultimodal = new Set([
  'nd-seedance-2.0-480p','nd-seedance-2.0-720p','cd-seedance-2.0-720p',
  'ld-sdas-cvk-pro-933-720p','sdas-mj-minimax-h3-2k','sdas-bl-sd2.0-933-pro-720p','sdas-bl-sd2.0-933-pro-noface-720p',
]);
export function directVideoReferenceLimits(model: string): VideoReferenceLimits | undefined {
  if (legacyMultimodal.has(model)) return {images:9,videos:3,audios:3};
  if (['sd2-mini','seedance2.0-933','seedance2.0 933'].includes(model)) return {images:9,videos:0,audios:3};
  if (model==='sora-v4-fast'||model==='sora-v4-pro') return {images:4,videos:1,audios:0};
}
export function canvasVideoReferenceLimits(model: string): VideoReferenceLimits | undefined {
  const managed = siYueTianManagedVideoSpec(model);
  if (managed) return { images: managed.limits.maxImages, videos: managed.limits.maxVideos, audios: managed.limits.maxAudios };
  const spec = getHayaVideoSpec(model) ?? getHmStudioAdditionalVideoModel(model);
  if (spec) return { images: spec.maxImages, videos: spec.maxVideos, audios: spec.maxAudios };
  const direct = directVideoReferenceLimits(model);
  if (direct) return direct;
  const zongheng = getZonghengVideoReferenceLimits(model);
  if (zongheng) return zongheng;
  const c2 = getSiYueTianC2Model(model);
  if (c2) return { images: c2.images, videos: c2.videos, audios: c2.audios };
  if (['ad-seedance-2.5-480p', 'td-seedance-2.5-720p'].includes(model)) return { images: 30, videos: 10, audios: 10 };
  if (['vd-seedance-2.5-480p', 'vd-seedance-2.5-720p'].includes(model)) return { images: 9, videos: 3, audios: 0 };
  if (['Minimax-H3-768p-933-10s-15s', 'sd-mini'].includes(model)) return { images: 9, videos: 3, audios: 3 };
  if (model === SNUMOM_MUSE_MODEL) return {images:8,videos:0,audios:0,wavOnly:false};
  if (model === 'wan3.0th' || isSnumomWanVideoModel(model)) return { images: 10, videos: 5, audios: 5, wavOnly: model === 'wan3.0th' };
}
