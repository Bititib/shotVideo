import { defaultRoutingLimits, type ModelInputLimits } from './modelRouting.js';

export const POKOO_CHANNEL_TYPE = 'pokoo' as const;
export const POKOO_BASE_URL = 'https://pokoo.wiki/v1';
export const POKOO_MODEL_ROUTE_PREFIX = 'admin-channel-model-pokoo-';

const VIDEO_RATIOS_ALL = ['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const VIDEO_RATIOS_5 = ['16:9', '9:16', '1:1', '4:3', '3:4'];
const IMAGE_RATIOS_6 = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'];
const IMAGE_RATIOS_7 = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '21:9'];

function videoLimits(
  resolutions: string[],
  min: number,
  max: number,
  ratios: string[],
  maxImages: number,
  maxVideos: number,
  maxAudios: number,
): ModelInputLimits {
  return {
    ...defaultRoutingLimits(),
    resolutions,
    ratios,
    duration: min === max
      ? { mode: 'fixed', min, max, step: 1, values: [min] }
      : { mode: 'range', min, max, step: 1, values: [] },
    maxImages,
    maxVideos,
    maxAudios,
    maxOutputs: 1,
  };
}

function imageLimits(resolution: string, ratios: string[], maxImages: number): ModelInputLimits {
  return {
    ...defaultRoutingLimits(),
    resolutions: [resolution],
    ratios,
    duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] },
    maxImages,
    maxVideos: 0,
    maxAudios: 0,
    maxOutputs: 1,
  };
}

const KNOWN_VIDEO_LIMITS: Record<string, ModelInputLimits> = {
  'Mdseedance2.5特价': videoLimits(['720p'], 4, 30, VIDEO_RATIOS_5, 10, 5, 5),
  'VVseedance2.5满血满参': videoLimits(['720p'], 5, 30, VIDEO_RATIOS_ALL, 30, 10, 10),
  'By2.5满血满参1080p': videoLimits(['1080p'], 30, 30, ['16:9', '9:16', '1:1', '3:4', '4:3', '21:9'], 10, 10, 0),
  'VV2.5falsh': videoLimits(['1080p'], 4, 30, VIDEO_RATIOS_ALL, 10, 5, 5),
  'VW2.5falsh': videoLimits(['720p'], 4, 30, VIDEO_RATIOS_ALL, 10, 5, 5),
  'VVseedance2.0fast': videoLimits(['720p'], 4, 15, VIDEO_RATIOS_ALL, 9, 0, 0),
  'koko-sd25-pro': videoLimits(['720p'], 5, 30, VIDEO_RATIOS_ALL, 30, 10, 10),
  'MMseedance2.5-max': videoLimits(['720p'], 5, 30, VIDEO_RATIOS_ALL, 30, 10, 10),
};

const KNOWN_IMAGE_LIMITS: Record<string, ModelInputLimits> = {
  'koko-img-26-pro': imageLimits('2K', IMAGE_RATIOS_6, 16),
  'koko-img-26-max': imageLimits('2K', IMAGE_RATIOS_6, 16),
  'koko-img-25-pro': imageLimits('2K', IMAGE_RATIOS_6, 16),
  'koko-img-25-max': imageLimits('2K', IMAGE_RATIOS_6, 16),
  'koko-img-20': imageLimits('2K', IMAGE_RATIOS_6, 16),
  'koko-seedream-55': imageLimits('2K', IMAGE_RATIOS_6, 10),
  'koko-seedream-50-pro': imageLimits('2K', IMAGE_RATIOS_6, 10),
  'koko-seedream-45': imageLimits('2K', IMAGE_RATIOS_6, 10),
  'koko-banana-pro': imageLimits('2K', IMAGE_RATIOS_7, 16),
  'koko-banana-21': imageLimits('2K', IMAGE_RATIOS_7, 14),
  'koko-mj-v6': imageLimits('2K', IMAGE_RATIOS_6, 5),
  'koko-muse-img': imageLimits('2K', ['auto'], 4),
};

export function pokooKnownModelLimits(id: string, kind: 'video' | 'image'): ModelInputLimits {
  if (kind === 'image') {
    return structuredClone(KNOWN_IMAGE_LIMITS[id] ?? imageLimits('2K', IMAGE_RATIOS_7, 16));
  }
  return structuredClone(KNOWN_VIDEO_LIMITS[id] ?? videoLimits(['480p', '720p', '1080p'], 4, 30, VIDEO_RATIOS_ALL, 10, 5, 5));
}
