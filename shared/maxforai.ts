import { defaultRoutingLimits, type ModelInputLimits } from './modelRouting.js';

export const MAXFORAI_CHANNEL_TYPE = 'maxforai' as const;
export const MAXFORAI_BASE_URL = 'https://maxforai.top';
export const MAXFORAI_MODEL_ROUTE_PREFIX = 'admin-channel-model-maxforai-';

export type MaxforaiModelKind = 'video' | 'image' | 'text';

const VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'];
const IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', 'auto'];

export function inferMaxforaiKind(id: string, rawCategory?: string): MaxforaiModelKind {
  const cat = String(rawCategory || '').toLowerCase();
  if (cat === 'video') return 'video';
  if (cat === 'image') return 'image';
  if (cat === 'text' || cat === 'chat') return 'text';
  const lower = id.toLowerCase();
  if (/(gpt-image|nanobanana|seedream|midjourney|images-2|flux|imagen|banana)/i.test(lower)) {
    return 'image';
  }
  if (/(seedance|sd2\.|sd-2\.|wan3|wan-3|kling|muse-video|happywan|veo|sora|minimaxh3|dola-2|omni|视频|超分|去字幕)/i.test(lower)) {
    return 'video';
  }
  if (/(claude|gpt-4|gpt-5|gpt-6|gemini-[0-9]|o1|o3|o4|deepseek|qwen|codex)/i.test(lower)) {
    return 'text';
  }
  return 'video';
}

export function maxforaiDefaultLimits(kind: 'video' | 'image'): ModelInputLimits {
  if (kind === 'image') {
    return {
      ...defaultRoutingLimits(),
      resolutions: ['2K'],
      ratios: [...IMAGE_RATIOS],
      duration: { mode: 'fixed', min: 1, max: 1, step: 1, values: [] },
      maxImages: 16,
      maxVideos: 0,
      maxAudios: 0,
      maxOutputs: 1,
    };
  }
  return {
    ...defaultRoutingLimits(),
    resolutions: ['480p', '720p', '1080p'],
    ratios: [...VIDEO_RATIOS],
    duration: { mode: 'range', min: 4, max: 30, step: 1, values: [] },
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxOutputs: 1,
  };
}
