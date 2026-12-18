import { api } from './client';
import type {
  CreateRedemptionBatchRequest,
  CreateRedemptionBatchResponse,
  RedeemCodeResponse,
  RedemptionCodeListResponse,
  RedemptionStoreConfig,
  UserRedemptionHistoryItem,
} from '../../../shared/redemptionCodes';
import { getAuthSession } from './authSession';

export const redemptionCodesApi = {
  redeem(code: string) {
    return api.post<RedeemCodeResponse>('/redemption-codes/redeem', { code });
  },
  getStoreConfig() {
    return api.get<RedemptionStoreConfig>('/redemption-codes/config');
  },
  getMyHistory(limit = 30) {
    return api.get<{ items: UserRedemptionHistoryItem[] }>(`/redemption-codes/history?limit=${limit}`);
  },
  adminGetStoreConfig() {
    return api.get<RedemptionStoreConfig>('/admin/redemption-codes/settings');
  },
  adminSaveStoreConfig(payload: RedemptionStoreConfig) {
    return api.put<RedemptionStoreConfig>('/admin/redemption-codes/settings', payload);
  },
  async adminExportUnusedTxt(params: { batchId?: string; search?: string } = {}): Promise<{ text: string; filename: string; count: number }> {
    const query = new URLSearchParams();
    if (params.batchId) query.set('batchId', params.batchId);
    if (params.search) query.set('search', params.search);
    const qs = query.toString();
    const session = getAuthSession();
    const resp = await fetch(`/api/admin/redemption-codes/export${qs ? `?${qs}` : ''}`, {
      headers: session.token ? { Authorization: `Bearer ${session.token}` } : {},
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => null);
      throw new Error(body?.error || `导出失败（HTTP ${resp.status}）`);
    }
    const text = await resp.text();
    const lines = text.split(/\r?\n/).filter(Boolean);
    const suffix = params.batchId ? params.batchId.replace(/[^A-Za-z0-9_-]/g, '') : 'unused-all';
    return { text, filename: `redemption-${suffix}.txt`, count: lines.length };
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
