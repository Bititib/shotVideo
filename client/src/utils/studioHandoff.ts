import { useEffect, useState } from 'react';
import type { SkillCategory } from '../../../shared/skills';
import type { DraftMedia, PromptDraft } from '../pages/analysis/generationDraftReferences';
import { useAuthStore } from '../stores/authStore';

export interface StudioHandoffPayload extends PromptDraft {
  modelId?: string;
  referenceUrl?: string;
  references?: DraftMedia;
  ownerId?: number;
  aspectRatio?: string;
  duration?: number;
  imageCount?: number;
  mode: SkillCategory;
  createdAt: number;
}

export const STUDIO_HANDOFF_KEY = 'lx_studio_handoff';
let memoryHandoff: StudioHandoffPayload | null = null;

export function saveStudioHandoff(payload: StudioHandoffPayload) {
  memoryHandoff = payload;
  try {
    // Keep the entire ordered set together for SPA navigation. Never persist
    // private media (or a partial prompt without its matching files) on disk.
    if (payload.references) {
      window.sessionStorage.removeItem(STUDIO_HANDOFF_KEY);
      return;
    }
    // Avoid exceeding sessionStorage ~5MB limit with large base64 data URLs
    const safePayload =
      payload.referenceUrl && payload.referenceUrl.length > 500_000
        ? { ...payload, referenceUrl: undefined }
        : payload;
    window.sessionStorage.setItem(STUDIO_HANDOFF_KEY, JSON.stringify(safePayload));
  } catch {
    // memoryHandoff still preserves the full payload across SPA navigation
  }
}

function readHandoff(): StudioHandoffPayload | null {
  if (memoryHandoff) return memoryHandoff;
  try {
    return JSON.parse(window.sessionStorage.getItem(STUDIO_HANDOFF_KEY) || 'null');
  } catch {
    return null;
  }
}

function expired(payload: StudioHandoffPayload) {
  return !Number.isFinite(payload.createdAt) || Date.now() - payload.createdAt > 10 * 60 * 1000;
}

export function consumeStudioHandoff(expectedMode?: SkillCategory): StudioHandoffPayload | null {
  const payload = readHandoff();
  if (!payload) return null;
  const stale = expired(payload);
  if (!stale && expectedMode && payload.mode !== expectedMode) return null;
  memoryHandoff = null;
  try { window.sessionStorage.removeItem(STUDIO_HANDOFF_KEY); } catch {}
  return stale ? null : payload;
}

// Read before initializing the phone draft and fetching models. Only consume
// after mount so StrictMode and interrupted renders cannot lose a handoff.
export function useGenerationHandoff(mode: 'video' | 'image', routeModel?: string | null, restoring = false) {
  const owner = useAuthStore(state => state.user?.id);
  const [initial] = useState(() => {
    const pending = readHandoff();
    const requested = routeModel?.trim() || '';
    const payloadModel = typeof pending?.modelId === 'string' ? pending.modelId.trim() : '';
    const handoff = !restoring && pending?.mode === mode && !expired(pending)
      && (pending.ownerId == null || pending.ownerId === owner)
      && (!requested || !payloadModel || requested === payloadModel) ? pending : null;
    return { handoff, modelId: restoring ? '' : requested || (handoff && payloadModel) || '' };
  });
  useEffect(() => { consumeStudioHandoff(mode); }, [mode]);
  return initial;
}
