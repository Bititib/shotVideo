import { MEDIA_REFERENCE_NAMES, parseMediaReferences, renderMediaReferences } from '../../../shared/mediaReferences';
export interface VideoReferenceCounts {
  images: number;
  videos: number;
  audios: number;
}

export interface VideoReferenceAssets {
  images: string[];
  videos: string[];
  audios: string[];
}

export function getVideoReferenceFrames(meta: Record<string, unknown>): { first: string | null; last: string | null } {
  const read = (keys: string[]) => keys.map(key => meta[key]).find(value => typeof value === 'string' && value.length > 0) as string | undefined;
  return { first: read(['first_frame', 'first_frame_url', 'firstFrame']) || null,
    last: read(['last_frame', 'last_frame_url', 'end_frame_url', 'lastFrame']) || null };
}

function firstAssetList(meta: Record<string, unknown>, arrayKeys: string[], scalarKeys: string[]): string[] {
  for (const key of arrayKeys) {
    const value = meta[key];
    if (Array.isArray(value)) {
      const assets = value.filter((item): item is string => typeof item === 'string' && item.length > 0);
      if (assets.length > 0) return assets;
    }
  }
  for (const key of scalarKeys) {
    const value = meta[key];
    if (typeof value === 'string' && value.length > 0) return [value];
  }
  return [];
}

/** Normalize reference fields written by the web UI, API and older records. */
export function getVideoReferenceAssets(metadata: unknown): VideoReferenceAssets {
  let meta: Record<string, unknown> = {};
  try {
    meta = typeof metadata === 'string' ? JSON.parse(metadata || '{}') : ((metadata || {}) as Record<string, unknown>);
  } catch { }
  return {
    images: firstAssetList(meta, ['reference_images', 'image_urls', 'images', 'image_refs', 'referenceImages'], ['reference_image', 'image_url']),
    videos: firstAssetList(meta, ['reference_videos', 'video_urls', 'videos', 'video_refs', 'referenceVideos'], ['reference_video', 'video_url']),
    audios: firstAssetList(meta, ['audio_urls', 'reference_audios', 'audios', 'audio_refs', 'referenceAudios'], ['audio_url', 'reference_audio']),
  };
}

/** Include counts retained by compact list responses when inline media is omitted. */
export function getVideoReferenceCounts(metadata: unknown): VideoReferenceCounts {
  let meta: Record<string, any> = {};
  try {
    meta = typeof metadata === 'string' ? JSON.parse(metadata || '{}') : ((metadata || {}) as Record<string, any>);
  } catch { }
  const assets = getVideoReferenceAssets(meta);
  const compacted = meta.referenceAssetCounts && typeof meta.referenceAssetCounts === 'object'
    ? meta.referenceAssetCounts
    : {};
  const count = (key: keyof VideoReferenceCounts, fallback: number) => {
    const value = Number(compacted[key]);
    return Math.max(fallback, Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  };
  return {
    images: count('images', assets.images.length),
    videos: count('videos', assets.videos.length),
    audios: count('audios', assets.audios.length),
  };
}

export function restoreVideoPromptRefs(targetPrompt: string): string {
  if (!targetPrompt) return '';
  return renderMediaReferences(targetPrompt,{syntax:'history'});
}

export type VideoPromptReferenceLabel = '图' | '视频' | '音频';

const referenceKinds = { 图: 'image', 视频: 'video', 音频: 'audio' } as const;

/** Rewrite from the original offsets once, so swapping 1 and 2 cannot collapse both onto 1. */
function rewriteReferenceIndices(
  prompt: string, label: VideoPromptReferenceLabel, resolve: (index: number) => number | null | undefined,
): string {
  let result = '', cursor = 0;
  for (const ref of parseMediaReferences(prompt)) {
    if (ref.kind !== referenceKinds[label] || !Number.isSafeInteger(ref.index) || ref.index < 1) continue;
    const next = resolve(ref.index);
    // An out-of-range handwritten reference is not an asset to silently discard.
    if (next === undefined || next !== null && (!Number.isSafeInteger(next) || next < 1)) continue;
    result += prompt.slice(cursor, ref.start);
    cursor = ref.start + ref.text.length;
    // Keep inserted Chinese labels in the editor when files move or are
    // removed. Legacy shorthand still normalizes to its canonical form.
    if (next !== null) result += /^@(图片|视频|音频)\d+$/.test(ref.text)
      ? ref.text.replace(/\d+$/, String(next)) : '@' + MEDIA_REFERENCE_NAMES[ref.kind] + next;
    else if (/[ \t]/.test(prompt.charAt(cursor))) cursor++;
  }
  return result + prompt.slice(cursor);
}

/** Entry i describes old slot i+1. Values are one-based new slots, null means deleted. */
export function remapVideoPromptReferences(
  prompt: string, label: VideoPromptReferenceLabel, originalToNext: readonly (number | null)[],
): string {
  if (!prompt || originalToNext.every((next, i) => next === i + 1)) return prompt;
  return rewriteReferenceIndices(prompt, label, index => originalToNext[index - 1]);
}

/** Remove one visible reference mention and keep later numbered mentions aligned with the asset list. */
export function removeVideoPromptReference(
  prompt: string,
  label: VideoPromptReferenceLabel,
  removedIndex: number,
): string {
  if (!prompt || !Number.isSafeInteger(removedIndex) || removedIndex < 1) return prompt;
  return rewriteReferenceIndices(prompt, label, index => index === removedIndex ? null : index > removedIndex ? index - 1 : index);
}

export function buildReplicatedVideoPrompt(rawPrompt: string, counts: VideoReferenceCounts): string {
  const restored = restoreVideoPromptRefs(rawPrompt);
  const present = new Set(parseMediaReferences(restored)
    .map(ref => MEDIA_REFERENCE_NAMES[ref.kind] + ref.index));
  const missing: string[] = [];
  for (const [kind, count] of [['Image',counts.images],['Video',counts.videos],['Audio',counts.audios]] as const) {
    for (let index = 1; index <= count; index++) {
      if (!present.has(kind + index)) missing.push(`@${kind}${index}`);
    }
  }
  return missing.length ? `${missing.join(' ')}${restored.trim() ? '\n\n' : ''}${restored.trimStart()}` : restored;
}
