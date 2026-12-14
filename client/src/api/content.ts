import { api } from './client';

export const contentApi = {
  /** 获取我的生成内容 */
  getMyContents(params: { source?: 'web'; page?: number; pageSize?: number; type?: string; status?: string; search?: string; dateFrom?: string; dateTo?: string } = {}, signal?: AbortSignal) {
    const qs = new URLSearchParams();
    if (params.source) qs.set('source',params.source);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.type) qs.set('type', params.type);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    return api.get<any>(`/contents?${qs.toString()}`, { signal });
  },

  /** 获取当前 API Key 用户的调用生成记录 */
  getMyApiHistory(params: { page?: number; pageSize?: number; type?: string; status?: string; search?: string; dateFrom?: string; dateTo?: string } = {}, signal?: AbortSignal) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.type) qs.set('type', params.type);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params.dateTo) qs.set('dateTo', params.dateTo);
    return api.get<any>(`/contents/api-history?${qs.toString()}`, { signal });
  },

  getMyApiHistoryById(id: number) { return api.get<any>(`/contents/api-history/${id}`); },

  deleteMyApiHistory(id: number) { return api.delete<any>(`/contents/api-history/${id}`); },

  /** 获取组织内容（管理员） */
  getOrgContents(params: { page?: number; pageSize?: number; type?: string; userId?: number; search?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.type) qs.set('type', params.type);
    if (params.userId) qs.set('userId', String(params.userId));
    if (params.search) qs.set('search', params.search);
    return api.get<any>(`/contents/org?${qs.toString()}`);
  },

  /** 获取内容详情 */
  getById(id: number, signal?: AbortSignal) { return api.get<any>(`/contents/${id}`, { signal }); },
  update(id: number, data: { detailPage: import('../../../shared/copywriting').ProductDetailCopy }) { return api.put<any>(`/contents/${id}`, data); },

  /** 图片地址失效时，根据上游任务 ID 重新获取并保存到本站。 */
  recoverImage(id: number) { return api.post<any>(`/contents/${id}/recover-image`); },

  /** 取消尚未提交上游的视频任务并退回预扣。 */
  cancelVideo(id: number) { return api.post<any>(`/contents/${id}/cancel`); },

  /** 删除已结束的内容 */
  delete(id: number) { return api.delete<any>(`/contents/${id}`); },
};
