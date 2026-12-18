import { MEDIA_REFERENCE_NAMES, missingMediaReferences, type MediaReferenceKind } from '../../../../shared/mediaReferences';
import type { SmartReferenceResult } from '../../utils/smartReferences';

export type ReferenceInput = { value: string; src?: string; title?: string };
export type DraftMedia = Record<MediaReferenceKind, ReferenceInput[]>;

export function missingReferenceError(prompt: string, image: number, video = 0, audio = 0) {
  const [missing] = missingMediaReferences(prompt, { image, video, audio }, ref => ref.syntax !== 'bare');
  return missing ? `提示词中的 ${missing.text} 没有对应素材，请补齐参考素材或修改编号` : '';
}

/** History with a missing slot must never shift later images to a different token. */
export function restoredImageSources(meta: Record<string, any>): string[] | undefined {
  const values = meta.reference_images ?? meta.referenceImages ?? meta.image_urls;
  if (meta.listAssetsCompacted || Number(meta.referenceAssetCounts?.images) > (values?.length || 0) ||
    (values != null && (!Array.isArray(values) || values.some(item => typeof item !== 'string' || !item.trim()))))
    throw new Error('原任务参考图片不完整，请重新读取详情或补齐原图');
  return values;
}

/** An original library URL can resolve to an already attached inline image.
 * Number the final per-kind arrays, keeping every pre-existing slot in place. */
export function mergeDraftMedia(result: SmartReferenceResult, current: DraftMedia, values: string[]) {
  const next: DraftMedia = { image: [...current.image], video: [...current.video], audio: [...current.audio] };
  const labels = new Map<string, string>();
  for (const kind of ['image', 'video', 'audio'] as const) {
    current[kind].forEach((_, index) => labels.set(kind + '-' + index, MEDIA_REFERENCE_NAMES[kind] + (index + 1)));
  }
  const selected = new Set<string>();
  result.additions.forEach((asset, index) => {
    const { kind, src, title } = asset;
    const value = values[index];
    if (!value) throw new Error('素材读取失败，请重新选择');
    const list = next[kind];
    let at = list.findIndex(item => item.value === value || (item.src || item.value) === src);
    if (at < 0) {
      at = list.length;
      list.push({ value, title, src });
    }
    const label = MEDIA_REFERENCE_NAMES[kind] + (at + 1);
    if (selected.has(label)) throw new Error(`多个名称指向同一素材 @${label}，请核对后再引用`);
    selected.add(label);
    labels.set(asset.id, label);
  });
  const prompt = result.render(asset => labels.get(asset.id) || '');
  return { ...next, prompt };
}
