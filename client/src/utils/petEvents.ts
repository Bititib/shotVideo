export type PetLifecycleEventType = 'generating' | 'completed' | 'failed';

export interface PetLifecycleDetail {
  type: PetLifecycleEventType;
  kind: 'video' | 'image' | 'audio' | 'copy';
  label?: string;
}

export const PET_LIFECYCLE_EVENT = 'lx:pet-lifecycle';
export const PET_INSERT_PROMPT_EVENT = 'lx:pet-insert-prompt';

export function emitPetEvent(
  type: PetLifecycleEventType,
  kind: PetLifecycleDetail['kind'],
  label?: string,
) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<PetLifecycleDetail>(PET_LIFECYCLE_EVENT, {
      detail: { type, kind, label },
    }),
  );
}

export function emitPetInsertPrompt(prompt: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ prompt: string }>(PET_INSERT_PROMPT_EVENT, { detail: { prompt } }));
}
