import { MEDIA_REFERENCE_NAMES, parseMediaReferences, renderMediaReferences, type MediaReferenceKind } from '../../../shared/mediaReferences';
import { draftMentions, slotLabel, slotParts, type PromptDraft, type NamedReference } from '../../../shared/editorPrompt';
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
  return renderMediaReferences(targetPrompt,{syntax:'history',include:ref=>ref.syntax==='legacy'});
}

export type VideoPromptReferenceLabel = '图' | '视频' | '音频';

const referenceKinds = { 图: 'image', 视频: 'video', 音频: 'audio' } as const;

/** Rewrite from the original offsets once. A swap must never collapse two labels.
 * Named and numbered occurrences sharing a slot are moved or removed together. */
function rewriteDraft(draft: PromptDraft, kind: MediaReferenceKind,
  resolve: (index:number)=>number|null|undefined): PromptDraft {
  const names: NamedReference[]=[];
  let prompt='', cursor=0;
  for (const ref of draftMentions(draft)) {
    prompt+=draft.prompt.slice(cursor,ref.start);
    cursor=ref.start+ref.text.length;
    const labels=ref.labels.flatMap(label=>{
      const slot=slotParts(label);
      if (slot.kind!==kind || slot.index<1 || !Number.isSafeInteger(slot.index)) return [label];
      const next=resolve(slot.index);
      if (next===null) return [];
      return next && Number.isSafeInteger(next) && next>0 ? [slotLabel(kind,next)] : [label];
    });
    if (!labels.length) {
      if (/[ \t]/.test(draft.prompt.charAt(cursor))) cursor++;
      continue;
    }
    if (ref.named) {
      names.push({start:prompt.length,text:ref.text,labels});
      prompt+=ref.text;
    } else if (ref.labels[0]===labels[0]) {
      prompt+=ref.text;
    } else {
      const {index}=slotParts(labels[0]);
      if (ref.legacy) {
        const file=ref.text.match(/\.[^.\]]+\]$/)?.[0] ?? ']';
        prompt+=ref.text[0]+(kind==='image'?'[ref_'+(index-1)+file:'[ref_'+kind+'_'+index+']');
      } else {
        prompt+=ref.text.replace(/\d*$/, String(index));
      }
    }
  }
  return {prompt:prompt+draft.prompt.slice(cursor),namedReferences:names.length ? names : undefined};
}

export function remapDraftReferences(draft: PromptDraft, kind: MediaReferenceKind, slots: readonly (number|null)[]): PromptDraft {
  if (slots.every((next,i)=>next===i+1)) return {prompt:draft.prompt,namedReferences:draft.namedReferences};
  return rewriteDraft(draft,kind,index=>slots[index-1]);
}

export function removeDraftReference(draft: PromptDraft, kind: MediaReferenceKind, removedIndex: number): PromptDraft {
  if (!Number.isSafeInteger(removedIndex) || removedIndex<1) return {prompt:draft.prompt,namedReferences:draft.namedReferences};
  return rewriteDraft(draft,kind,index=>index===removedIndex ? null : index>removedIndex ? index-1 : index);
}

export function remapVideoPromptReferences(prompt: string, label: VideoPromptReferenceLabel, slots: readonly (number|null)[]) {
  return remapDraftReferences({prompt},referenceKinds[label],slots).prompt;
}

export function removeVideoPromptReference(prompt: string, label: VideoPromptReferenceLabel, removedIndex: number) {
  return removeDraftReference({prompt},referenceKinds[label],removedIndex).prompt;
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
