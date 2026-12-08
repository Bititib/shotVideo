import { defaultRoutingLimits, type ModelInputLimits } from './modelRouting.js';

export const XDEAL_CHANNEL_TYPE = 'xdeal' as const;
export const XDEAL_BASE_URL = 'https://api.xdeal.dev';
export const XDEAL_MODEL_ROUTE_PREFIX = 'admin-channel-model-xdeal-';

export const XDEAL_IMAGE_MODELS = new Set([
  'nano-banana2',
  'nano-banana-pro',
  'gpt-image-2-official',
]);

export const XDEAL_DOUBAO_MODELS = new Set([
  'doubao-seedance-2-0-fast',
  'doubao-seedance-2-0',
  'doubao-seedance-2-5',
  'doubao-seedance-2-0-mini',
]);

export const XDEAL_GOOGLE_VIDEO_MODELS = new Set([
  'veo3.1',
  'omni-flash',
  'veo3.1-fast',
  'veo3.1-lite',
]);

const SEEDANCE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const ADAPTIVE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'];
const GOOGLE_VIDEO_RATIOS = ['16:9', '9:16'];
const BANANA_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
const GPT_IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'];

function rangeVideo(
  resolutions: string[],
  min: number,
  max: number,
  ratios: string[],
  maxImages: number,
  maxVideos: number,
  maxAudios: number,
  maxReferences?: number,
  frames = true,
): ModelInputLimits {
  return {
    ...defaultRoutingLimits(),
    resolutions,
    ratios,
    duration: { mode: 'range', min, max, step: 1, values: [] },
    maxImages,
    maxVideos,
    maxAudios,
    ...(maxReferences !== undefined ? { maxReferences } : {}),
    firstFrame: frames,
    lastFrame: frames,
    maxOutputs: 1,
  };
}

function optionsVideo(
  resolutions: string[],
  values: number[],
  ratios: string[],
  maxImages: number,
  frames = true,
): ModelInputLimits {
  return {
    ...defaultRoutingLimits(),
    resolutions,
    ratios,
    duration: { mode: 'options', min: values[0], max: values[values.length - 1], step: 1, values },
    maxImages,
    maxVideos: 0,
    maxAudios: 0,
    firstFrame: frames,
    lastFrame: frames,
    maxOutputs: 1,
  };
}

function fixedImage(resolution: string, ratios: string[], maxImages: number): ModelInputLimits {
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

const KNOWN_LIMITS: Record<string, ModelInputLimits> = {
  // Seedance per-sec & per-call
  'seedance2.5': rangeVideo(['480p', '720p', '1080p'], 4, 30, SEEDANCE_RATIOS, 30, 10, 10, 50),
  'seedance2.5-flash': rangeVideo(['480p', '720p'], 4, 30, SEEDANCE_RATIOS, 10, 5, 5, 20),
  'seedance2.0': rangeVideo(['480p', '720p'], 4, 15, SEEDANCE_RATIOS, 9, 3, 3, 12),
  'seedance2.0-fast': rangeVideo(['480p', '720p'], 4, 15, SEEDANCE_RATIOS, 9, 3, 3, 12),
  'seedance2.0-mini': rangeVideo(['480p', '720p'], 4, 15, SEEDANCE_RATIOS, 9, 3, 3, 12),
  'seedance2.5-pcs': rangeVideo(['480p', '720p'], 4, 30, SEEDANCE_RATIOS, 30, 10, 10, 50),
  'seedance2.0-pcs': rangeVideo(['720p'], 4, 15, SEEDANCE_RATIOS, 9, 3, 3, 12),
  // Doubao official passthrough
  'doubao-seedance-2-0-fast': rangeVideo(['480p', '720p'], 4, 15, ADAPTIVE_RATIOS, 9, 3, 3, 12),
  'doubao-seedance-2-0': rangeVideo(['480p', '720p', '1080p', '4K'], 4, 15, ADAPTIVE_RATIOS, 9, 3, 3, 12),
  'doubao-seedance-2-5': rangeVideo(['480p', '720p', '1080p'], 4, 30, ADAPTIVE_RATIOS, 30, 10, 10, 50),
  'doubao-seedance-2-0-mini': rangeVideo(['480p', '720p'], 4, 15, ADAPTIVE_RATIOS, 9, 3, 3, 12),
  // Wan & MiniMax
  happywan: rangeVideo(['480p', '720p', '1080p'], 4, 45, ADAPTIVE_RATIOS, 50, 10, 10),
  'minimax-h3': rangeVideo(['768p', '2k'], 4, 15, SEEDANCE_RATIOS, 9, 3, 3, 12),
  // Google Video
  'veo3.1': optionsVideo(['720p', '1080p', '4k'], [4, 6, 8], GOOGLE_VIDEO_RATIOS, 2),
  'omni-flash': optionsVideo(['720p', '1080p', '4k'], [4, 6, 8, 10], GOOGLE_VIDEO_RATIOS, 3),
  'veo3.1-fast': optionsVideo(['720p', '1080p', '4k'], [4, 6, 8], GOOGLE_VIDEO_RATIOS, 3),
  'veo3.1-lite': optionsVideo(['720p'], [4, 6, 8], GOOGLE_VIDEO_RATIOS, 3),
  // Image models (async via POST /v1/videos)
  'nano-banana2': fixedImage('2K', BANANA_RATIOS, 6),
  'nano-banana-pro': fixedImage('2K', BANANA_RATIOS, 6),
  'gpt-image-2-official': fixedImage('2K', GPT_IMAGE_RATIOS, 10),
};

export function xdealModelKind(id: string): 'video' | 'image' {
  return XDEAL_IMAGE_MODELS.has(id) || /banana|gpt-image/i.test(id) ? 'image' : 'video';
}

export function xdealKnownModelLimits(id: string): ModelInputLimits {
  if (KNOWN_LIMITS[id]) return structuredClone(KNOWN_LIMITS[id]);
  return xdealModelKind(id) === 'image'
    ? fixedImage('2K', BANANA_RATIOS, 6)
    : rangeVideo(['480p', '720p', '1080p'], 4, 30, SEEDANCE_RATIOS, 10, 5, 5);
}
