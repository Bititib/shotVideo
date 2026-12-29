import { useCallback, type SetStateAction } from 'react';
import { MEDIA_REFERENCE_NAMES, type MediaReferenceKind } from '../../../../shared/mediaReferences';
import { draftMentions, moveNames, namesAfterEdit, slotLabel, slotParts, type NamedReference, type PromptDraft } from '../../../../shared/editorPrompt';
import { usePhoneDraft } from '../../hooks/usePhoneDraft';
import type { SmartAsset, SmartReferenceResult } from '../../utils/smartReferences';
export {readEditorPrompt, submissionPrompt, type PromptDraft, type NamedReference} from '../../../../shared/editorPrompt';
export {removeDraftReference, remapDraftReferences} from '../../utils/videoPromptRefs';

type ReplacedRange = {start: number; end: number};
export function editDraftPrompt(draft: PromptDraft, prompt: string, caret?: number, replaced?: ReplacedRange): PromptDraft {
  const namedReferences = replaced
    ? moveNames(draft.namedReferences, replaced.start, replaced.end, prompt.length - draft.prompt.length)
    : namesAfterEdit(draft.prompt, draft.namedReferences, prompt, caret);
  return {prompt, namedReferences};
}

/** Keep the text and its per-occurrence bindings in one state update, including
 * a phone tab returning from a different screen. A new prompt starts clean. */
export function useGenerationPrompt(key: string | null, initial: PromptDraft, fresh = false) {
  const [draft,setDraft] = usePhoneDraft<PromptDraft>(key, initial, fresh);
  const setPrompt = useCallback((next: SetStateAction<string>) => {
    setDraft(current => ({prompt: typeof next === 'function' ? next(current.prompt) : next}));
  }, [setDraft]);
  const editPrompt = useCallback((value: string, caret?: number, replaced?: ReplacedRange) => {
    setDraft(current => editDraftPrompt(current,value,caret,replaced));
  }, [setDraft]);
  return { draft, setDraft, prompt:draft.prompt, namedReferences:draft.namedReferences, setPrompt, editPrompt };
}

/** Smart matching resolves only the marked ranges. Keep the exact characters
 * and store their final slots separately, even if multiple sources share one name. */
export function bindDraftReferences(result: SmartReferenceResult, draft: PromptDraft,
  label?: (asset: SmartAsset) => string): PromptDraft {
  const bindings = new Map<number, NamedReference>(draft.namedReferences?.map(ref=>[ref.start,ref]));
  const prompt = result.render(label, undefined, (asset, native, start, text) => {
    const slot = slotLabel(asset.kind,Number(native.replace(/^\D+/,'')));
    const labels = bindings.get(start)?.labels ?? [];
    if (!labels.includes(slot)) bindings.set(start, {start, text, labels:[...labels,slot]});
  });
  if (prompt !== draft.prompt) throw new Error('提示词已变化，请重新匹配');
  return {prompt, namedReferences:bindings.size ? [...bindings.values()].sort((a,b)=>a.start-b.start) : undefined};
}

export type ReferenceInput = { value: string; src?: string; title?: string };
export type DraftMedia = Record<MediaReferenceKind, ReferenceInput[]>;

export function missingReferenceError(draft: PromptDraft, image: number, video = 0, audio = 0, location = '提示词') {
  const counts = {image, video, audio};
  const missing = draftMentions(draft).find(ref => ref.labels.some(label => {
    const {kind, index} = slotParts(label);
    return !Number.isSafeInteger(index) || index < 1 || index > counts[kind];
  }));
  return missing ? `${location}中的 ${missing.text} 没有对应素材，请补齐参考素材或修改编号` : '';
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
export function mergeDraftMedia(result: SmartReferenceResult, current: DraftMedia, values: string[], draft: PromptDraft) {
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
  return { ...next, ...bindDraftReferences(result, draft, asset => labels.get(asset.id) || '') };
}
