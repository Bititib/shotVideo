import { api } from './client';
import type {
  SkillCategory,
  SkillParams,
  SkillRecord,
  SkillReviewStatus,
  SkillVariable,
  SkillVisibility,
} from '../../../shared/skills';

export interface SaveSkillPayload {
  name: string;
  command?: string;
  description?: string;
  category: SkillCategory;
  modelId?: string | null;
  promptTemplate: string;
  skillMarkdown?: string;
  params?: SkillParams;
  variables?: SkillVariable[];
  coverUrl?: string;
  referenceUrls?: string[];
  tags?: string[];
  visibility?: SkillVisibility;
}

export const skillsApi = {
  list(params?: { category?: string; q?: string }) {
    const query = new URLSearchParams();
    if (params?.category && params.category !== 'all') query.set('category', params.category);
    if (params?.q?.trim()) query.set('q', params.q.trim());
    const qs = query.toString();
    return api.get<{ publicSkills: SkillRecord[]; mySkills: SkillRecord[] }>(
      `/skills${qs ? `?${qs}` : ''}`,
    );
  },

  getById(id: string) {
    return api.get<{ skill: SkillRecord }>(`/skills/${encodeURIComponent(id)}`);
  },

  create(payload: SaveSkillPayload) {
    return api.post<{ skill: SkillRecord }>('/skills', payload);
  },

  update(id: string, payload: Partial<SaveSkillPayload>) {
    return api.put<{ skill: SkillRecord }>(`/skills/${encodeURIComponent(id)}`, payload);
  },

  publish(id: string, visibility: SkillVisibility) {
    return api.post<{ skill: SkillRecord }>(`/skills/${encodeURIComponent(id)}/publish`, { visibility });
  },

  fork(id: string) {
    return api.post<{ skill: SkillRecord }>(`/skills/${encodeURIComponent(id)}/fork`, {});
  },

  recordUse(id: string) {
    return api.post<{ ok: boolean }>(`/skills/${encodeURIComponent(id)}/use`, {}).catch(() => ({ ok: false }));
  },

  remove(id: string) {
    return api.delete<{ ok: boolean }>(`/skills/${encodeURIComponent(id)}`);
  },

  adminList(params?: { category?: string; reviewStatus?: string; q?: string }) {
    const query = new URLSearchParams();
    if (params?.category && params.category !== 'all') query.set('category', params.category);
    if (params?.reviewStatus && params.reviewStatus !== 'all') query.set('reviewStatus', params.reviewStatus);
    if (params?.q?.trim()) query.set('q', params.q.trim());
    const qs = query.toString();
    return api.get<{ skills: SkillRecord[] }>(`/skills/admin/list${qs ? `?${qs}` : ''}`);
  },

  adminModerate(
    id: string,
    patch: { reviewStatus?: SkillReviewStatus; isFeatured?: boolean; visibility?: SkillVisibility },
  ) {
    return api.put<{ skill: SkillRecord }>(`/skills/admin/${encodeURIComponent(id)}`, patch);
  },

  enhancePrompt(payload: { idea: string; style?: string; camera?: string; mode?: 'video' | 'image' }) {
    return api.post<{ prompt: string; source: 'ai' | 'template' }>('/skills/enhance-prompt', payload);
  },
};
