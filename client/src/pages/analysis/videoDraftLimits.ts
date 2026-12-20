import type { VideoModel } from '../../api/video';
import { directVideoReferenceLimits } from '../../../../shared/canvasVideoReferences';
import { getZonghengVideoReferenceLimits } from '../../../../shared/zonghengVideo';
import {
  getHmStudioAdditionalVideoModel, HM_STUDIO_SEEDANCE_V20_933_MODEL,
  HM_STUDIO_SEEDANCE_V25_101010_MODEL, HM_STUDIO_SEEDANCE_V25_301010_MODEL,
} from '../../../../shared/hmStudioVideo';
import { getSiYueTianC2Model } from '../../../../shared/siYueTianVideoC2';
import { getHayaVideoSpec } from '../../../../shared/hayaVideo';
import { isLongxiaModel } from '../../../../shared/longxiaVideo';
import { isSnumomWanVideoModel } from '../../../../shared/snumomWanNsfw';
import { isOmniVideoEditModel, isSnumomGrokImagineVideoModel, SNUMOM_SD_MINI_MODEL, WX_HAIDIYUE_FACE_SPLIT_MODEL, WX_HAIDIYUE_MULTIMODAL_MODEL } from '../../utils/videoModelCapabilities';

export const JULUN_MINIMAX_H3_MODEL = 'Minimax-H3-768p-933-10s-15s';
export const isWan30Model = (id: string) => id === 'wan3.0th' || isSnumomWanVideoModel(id);
const refs = (image: number, video = 0, audio = 0, total?: number) => ({ image, video, audio, total });

// Home and the full video editor must count the same ordinary reference slots.
// Dedicated first/last frames are accounted for separately by the editor.
export function videoDraftLimits(id: string, model?: VideoModel) {
  const managed = model?.routingLimits;
  if (managed) return refs(managed.maxImages, managed.maxVideos, managed.maxAudios, managed.maxReferences);
  const direct = directVideoReferenceLimits(id) || getZonghengVideoReferenceLimits(id);
  if (direct) return refs(direct.images, direct.videos, direct.audios);
  const hm = getHmStudioAdditionalVideoModel(id);
  if (hm) return refs(hm.maxImages, hm.maxVideos, hm.maxAudios);
  const c2 = getSiYueTianC2Model(id);
  if (c2) return refs(c2.images, c2.videos, c2.audios);
  const haya = getHayaVideoSpec(id);
  if (haya) return refs(haya.maxImages, haya.maxVideos, haya.maxAudios);
  if (['seedance-2.5-480p', 'seedance-2.5-720p', 'seedance-2.5-1080p', 'seedance-2.5-deal'].includes(id) || isLongxiaModel(id)) return refs(30, 0, 10);
  if (isWan30Model(id)) return refs(10, 5, 5);
  if (isSnumomGrokImagineVideoModel(id)) return refs(7);
  if ([JULUN_MINIMAX_H3_MODEL, SNUMOM_SD_MINI_MODEL, HM_STUDIO_SEEDANCE_V20_933_MODEL].includes(id)) return refs(9, 3, 3);
  if (id === 'seedance_v2.5') return refs(10);
  if (id === HM_STUDIO_SEEDANCE_V25_101010_MODEL) return refs(10, 10, 10);
  if ([HM_STUDIO_SEEDANCE_V25_301010_MODEL,
    'seedance-2.5-c1', 'seedance-2.5-pro', 'ad-seedance-2.5-480p', 'td-seedance-2.5-720p', WX_HAIDIYUE_MULTIMODAL_MODEL].includes(id)) return refs(30, 10, 10);
  if (['vd-seedance-2.5-480p', 'vd-seedance-2.5-720p'].includes(id)) return refs(9, 3);
  if (id === 'sd2-c7') return refs(10);
  if (['xd-seedance-2.5-720p', WX_HAIDIYUE_FACE_SPLIT_MODEL, 'sd2-c6', 'seedance-2.0-fast', 'veo-3-1'].includes(id)) return refs(9);
  if (id === 'tejiasd2' || id === 'sd2.0-fast-480p' || /^(sd-|sd2-|seedance-|lg-)/.test(id) || id.includes('sdas-')) return refs(9, 3, 3);
  if (id === 'veo-omni-flash') return refs(6);
  return refs(model?.requireRef ? 1 : 5, isOmniVideoEditModel(id) ? 1 : 0);
}
