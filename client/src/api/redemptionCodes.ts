import { api } from './client';
import type {
  CreateRedemptionBatchRequest,
  CreateRedemptionBatchResponse,
  RedeemCodeResponse,
  RedemptionCodeListResponse,
  UserRedemptionHistoryItem,
} from '../../../shared/redemptionCodes';

export const redemptionCodesApi = {
  redeem(code: string) {
    return api.post<RedeemCodeResponse>('/redemption-codes/redeem', { code });
  },
  getMyHistory(limit = 30) {
    return api.get<{ items: UserRedemptionHistoryItem[] }>(`/redemption-codes/history?limit=${limit}`);
  },
  adminList(params: { status?: string; search?: string; batchId?: string; page?: number; pageSize?: number } = {}) {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.search) query.set('search', params.search);
    if (params.batchId) query.set('batchId', params.batchId);
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return api.get<RedemptionCodeListResponse>(`/admin/redemption-codes${qs ? `?${qs}` : ''}`);
  },
  adminCreateBatch(payload: CreateRedemptionBatchRequest) {
    return api.post<CreateRedemptionBatchResponse>('/admin/redemption-codes/batch', payload);
  },
  adminVoid(payload: { ids?: number[]; batchId?: string }) {
    return api.post<{ voidedCount: number }>('/admin/redemption-codes/void', payload);
  },
};
