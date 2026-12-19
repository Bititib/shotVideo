import { api } from './client';

export type ShowcaseCategory = 'ecom' | 'drama' | 'other';
export type ShowcaseMediaType = 'video' | 'image';
export type ShowcaseReviewStatus = 'approved' | 'hidden' | 'rejected';

export interface ShowcaseWork {
  id: string;
  contentId: number | null;
  userId: number;
  authorName: string;
  title: string;
  mediaType: ShowcaseMediaType;
  mediaUrl: string;
  coverUrl: string;
  category: ShowcaseCategory;
  prompt: string;
  modelId?: string;
  aspectRatio: string;
  allowRemix: boolean;
  reviewStatus: ShowcaseReviewStatus;
  isFeatured: boolean;
  likesCount: number;
  remixCount: number;
  likedByMe: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublishShowcasePayload {
  contentId?: number;
  title?: string;
  mediaType?: ShowcaseMediaType;
  mediaUrl?: string;
  coverUrl?: string;
  category?: ShowcaseCategory;
  prompt?: string;
  modelId?: string;
  aspectRatio?: string;
  allowRemix?: boolean;
}

export const showcaseApi = {
  list(params?: { category?: string; limit?: number }) {
    const query = new URLSearchParams();
    if (params?.category && params.category !== 'all') query.set('category', params.category);
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    return api.get<{ works: ShowcaseWork[] }>(`/showcase${qs ? `?${qs}` : ''}`);
  },

  listMine() {
    return api.get<{ works: ShowcaseWork[] }>('/showcase/mine');
  },

  publish(payload: PublishShowcasePayload) {
    return api.post<{ work: ShowcaseWork }>('/showcase', payload);
  },

  toggleLike(id: string) {
    return api.post<{ liked: boolean; likesCount: number }>(`/showcase/${encodeURIComponent(id)}/like`, {});
  },

  recordRemix(id: string) {
    return api.post<{ ok: boolean }>(`/showcase/${encodeURIComponent(id)}/remix`, {}).catch(() => ({ ok: false }));
  },

  remove(id: string) {
    return api.delete<{ ok: boolean }>(`/showcase/${encodeURIComponent(id)}`);
  },

  adminList() {
    return api.get<{ works: ShowcaseWork[] }>('/showcase/admin/list');
  },

  adminModerate(id: string, patch: { reviewStatus?: ShowcaseReviewStatus; isFeatured?: boolean }) {
    return api.put<{ work: ShowcaseWork }>(`/showcase/admin/${encodeURIComponent(id)}`, patch);
  },
};
