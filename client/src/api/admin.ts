import { api as client } from './client';
import { invalidateVideoModelCache } from './video';
import type { MinikeyModelConfiguration, MinikeyModelDraft, MinikeyCatalogOption } from '../../../shared/minikeyModelConfiguration';
import { api as contentApiClient } from './client';
import {
  cachedAdminGet,
  DEFAULT_CACHE_TTL_MS,
  invalidateAdminCache,
  SHORT_CACHE_TTL_MS,
} from './adminCache';
import type { UserModelSetting } from '../../../shared/userModelSettings';
import type { ZhiyingModelConfiguration, ZhiyingModelDraft, ZhiyingCatalogOption } from '../../../shared/zhiyingModelConfiguration';
import type { V6kModelConfiguration, V6kModelDraft, V6kRequestSample } from '../../../shared/v6kModelConfiguration';
import type { ChannelModelCatalogEntry, ChannelModelConfigurations, ChannelModelDraft, ChannelModelRequestPreview } from '../../../shared/channelModelConfiguration';

const LONG_TTL_EXACT = new Set([
  '/admin/models?view=config',
  '/admin/pricing?scope=models',
  '/admin/models',
  '/admin/channels',
  '/admin/pricing',
  '/admin/tiers',
  '/admin/settings',
  '/admin/orgs',
  '/admin/model-specifications',
  '/admin/model-specifications/suggestions',
]);

const SHORT_TTL_PREFIXES = [
  '/admin/dashboard',
  '/admin/model-overview',
  '/admin/gemini-keys',
  '/admin/models/statistics',
  '/admin/channels/routing-stats',
];

function resolveCacheTtl(endpoint: string): number | null {
  if (LONG_TTL_EXACT.has(endpoint) || endpoint.startsWith('/admin/pricing?modelId=')) {
    return DEFAULT_CACHE_TTL_MS;
  }
  if (SHORT_TTL_PREFIXES.some(prefix => endpoint.startsWith(prefix))) {
    return SHORT_CACHE_TTL_MS;
  }
  return null;
}

async function mutate<T>(request: () => Promise<T>, invalidatePrefixes?: string[]) {
  invalidateAdminCache(invalidatePrefixes);
  try { return await request(); } finally { invalidateAdminCache(invalidatePrefixes); }
}

const api = {
  get<T>(endpoint: string, options?: { force?: boolean; requestOptions?: RequestInit }) {
    const ttlMs = resolveCacheTtl(endpoint);
    if (ttlMs !== null) {
      return cachedAdminGet(
        endpoint,
        () => client.get<T>(endpoint, options?.requestOptions),
        { ttlMs, force: options?.force },
      );
    }
    return client.get<T>(endpoint, options?.requestOptions);
  },
  post<T>(endpoint: string, body?: any, invalidatePrefixes?: string[]) { return mutate(() => client.post<T>(endpoint, body), invalidatePrefixes); },
  put<T>(endpoint: string, body?: any, invalidatePrefixes?: string[]) { return mutate(() => client.put<T>(endpoint, body), invalidatePrefixes); },
  delete<T>(endpoint: string, invalidatePrefixes?: string[]) { return mutate(() => client.delete<T>(endpoint), invalidatePrefixes); },
};

export const adminApi = {
  getVideoSources(id: string) { return api.get<any>('/admin/model-specifications/' + encodeURIComponent(id) + '/video-sources'); },
  getKkRouting() { return api.get<any>('/admin/model-specifications/kkseadanco2.5/kk-routing'); },
  saveKkRouting(routing: import('../../../shared/kkVideoRouting').KkVideoRouting, version: string) { return api.post<any>('/admin/model-specifications/kkseadanco2.5/kk-routing', { routing, version }); },
  switchVideoSource(id: string, source: string, channelId: number) { return api.post<any>('/admin/model-specifications/' + encodeURIComponent(id) + '/video-sources', {source,channelId}); },
  getModelSpecificationSuggestions() { return api.get<any[]>('/admin/model-specifications/suggestions'); },
  switchHssSource(source: 'A' | 'B') { return api.post<any>('/admin/model-specifications/hss-2.5-301010/hss-source', {source}); },
  getModelSpecifications() { return api.get<any[]>('/admin/model-specifications'); },
  saveModelSpecification(data: any) { return api.put<any>('/admin/model-specifications/' + encodeURIComponent(data.modelId), data); },
  deleteModelSpecification(id: string) { return api.delete<any>('/admin/model-specifications/' + encodeURIComponent(id)); },
  simulateModelRoutes(id: string, data: any) { return api.post<any>('/admin/model-specifications/' + encodeURIComponent(id) + '/simulate', data); },
  resetModelRouteHealth(id: string, key: string) { return api.post<any>('/admin/model-specifications/' + encodeURIComponent(id) + '/reset-health', { key }); },
  getDashboard(days = 14, options?: { force?: boolean }) { return api.get<any>(`/admin/dashboard?days=${days}`, options); },

  getUsers(params: { page?: number; pageSize?: number; search?: string; tierId?: number; isActive?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.search) qs.set('search', params.search);
    if (params.tierId !== undefined) qs.set('tierId', String(params.tierId));
    if (params.isActive !== undefined) qs.set('isActive', String(params.isActive));
    return api.get<any>(`/admin/users?${qs.toString()}`);
  },
  createUser(data: { email: string; username?: string; password: string; tierId?: string }) { return api.post<any>('/admin/users', data); },
  updateUser(id: number, data: any) { return api.put<any>(`/admin/users/${id}`, data); },
  deleteUser(id: number) { return api.delete<any>(`/admin/users/${id}`); },
  getUserModels(id: number) { return api.get<UserModelSetting[]>(`/admin/users/${id}/models`); },
  updateUserModel(userId: number, modelId: number, data: any) { return api.put<UserModelSetting>(`/admin/users/${userId}/models/${modelId}`, data); },
  updateUserModels(userId: number, changes: any[]) { return api.put<UserModelSetting[]>(`/admin/users/${userId}/models`, { changes }); },

  getTiers() { return api.get<any>('/admin/tiers'); },
  createTier(data: any) { return api.post<any>('/admin/tiers', data); },
  updateTier(id: number, data: any) { return api.put<any>(`/admin/tiers/${id}`, data); },
  deleteTier(id: number) { return api.delete<any>(`/admin/tiers/${id}`); },

  getModels(options?: { force?: boolean }) { return api.get<any>('/admin/models?view=config', options); },
  getModelOverview(options?: { force?: boolean }) {
    return api.get<import('../../../shared/modelOverview').ModelOverviewResponse>('/admin/model-overview', {
      force: options?.force,
      requestOptions: { cache: 'no-store' },
    });
  },
  getModelStatistics(options?: { force?: boolean }) { return api.get<{ items: any[] }>('/admin/models/statistics', options); },
  createModel(data: any) { return api.post<any>('/admin/models', data); },
  updateModel(id: number, data: any) { return api.put<any>(`/admin/models/${id}`, data); },
  deleteModel(id: number) { return api.delete<any>(`/admin/models/${id}`); },

  // 渠道管理
  getChannels() { return api.get<any[]>('/admin/channels'); },
  getChannelRuntimeStatus(signal?: AbortSignal) { return client.get<any[]>('/admin/channels/runtime-status', { signal }); },
  getVideoRoutingStats(period: 'all' | '24h' | '7d' | '30d' = 'all') {
    return api.get<any>(`/admin/channels/routing-stats?period=${period}`);
  },
  createChannel(data: any) { return api.post<any>('/admin/channels', data); },
  updateChannel(id: number, data: any) { return api.put<any>(`/admin/channels/${id}`, data); },
  setChannelApiKeyStatus(channelId: number, keyId: number, status: number) { return api.put<any>(`/admin/channels/${channelId}/api-keys/${keyId}/status`, { status }); },
  deleteChannel(id: number) { return api.delete<any>(`/admin/channels/${id}`); },
  configureSunoChannel(id: number, apiKey: string) {
    return api.put<{
      balance: number; message: string; models: string[]; warnings: string[];
      modelStatus: { model: string; enabled: boolean; priced: boolean }[];
    }>(`/admin/channels/${id}/suno-setup`, { apiKey });
  },
  testChannel(id: number) { return api.post<any>(`/admin/channels/${id}/test`); },
  syncChannelModels(id: number) { return api.post<any>(`/admin/channels/${id}/sync-models`); },

  // Gemini 免费层 Key 池
  getGeminiKeys(options?: { force?: boolean }) { return api.get<any>('/admin/gemini-keys', options); },
  addGeminiKeys(data: { rawText?: string; apiKey?: string; label?: string; baseUrl?: string }) {
    return api.post<any>('/admin/gemini-keys', data);
  },
  updateGeminiKey(id: number, data: { status?: number; label?: string }) {
    return api.put<any>(`/admin/gemini-keys/${id}`, data);
  },
  deleteGeminiKey(id: number) { return api.delete<any>(`/admin/gemini-keys/${id}`); },
  testGeminiKey(id: number) { return api.post<any>(`/admin/gemini-keys/${id}/test`); },
  testAllGeminiKeys() { return api.post<any>('/admin/gemini-keys/test-all'); },
  syncGeminiPoolModels() { return api.post<any>('/admin/gemini-keys/sync-models'); },
  getChannelModelConfigurations(id: number) { return client.get<ChannelModelConfigurations>(`/admin/channels/${id}/model-configurations`, { cache: 'no-store' }); },
  getAuthorizedChannelModels(id: number) { return client.get<ChannelModelCatalogEntry[]>(`/admin/channels/${id}/model-configurations/catalog`, { cache: 'no-store' }); },
  previewChannelModelRequest(id: number, draft: ChannelModelDraft, sample: V6kRequestSample) {
    return api.post<ChannelModelRequestPreview>(`/admin/channels/${id}/model-configurations/preview`, { draft, sample });
  },
  removeChannelModelConfiguration(id: number, modelId: string, action: 'detach' | 'delete', version: string) {
    return api.post<ChannelModelConfigurations>(`/admin/channels/${id}/model-configurations/remove`, { modelId, action, version });
  },
  saveChannelModelConfiguration(id: number, draft: ChannelModelDraft, version: string) {
    return api.put<ChannelModelConfigurations>(`/admin/channels/${id}/model-configurations`, { draft, version });
  },
  getV6kModelConfigurations(id: number) { return api.get<V6kModelConfiguration[]>(`/admin/channels/${id}/v6k-models`); },
  getSiYueTianModelConfigurations(id: number) { return api.get<V6kModelConfiguration[]>(`/admin/channels/${id}/siyuetian-models`); },
  getSiYueTianVideoCatalog(id: number) { return api.get<{ id: string }[]>(`/admin/channels/${id}/siyuetian-models/catalog`); },
  previewSiYueTianModel(id: number, draft: V6kModelDraft, sample: V6kRequestSample) {
    return client.post<{ method: string; path: string; body: object }>(`/admin/channels/${id}/siyuetian-models/preview`, { draft, sample });
  },
  saveSiYueTianModel(id: number, draft: V6kModelDraft, version: string | null, originalModelId?: string) {
    return api.put<V6kModelConfiguration>(`/admin/channels/${id}/siyuetian-models`, { draft, version, originalModelId });
  },
  previewV6kModel(id: number, draft: V6kModelDraft, sample: V6kRequestSample) {
    return client.post<{ method: string; path: string; body: object }>(`/admin/channels/${id}/v6k-models/preview`, { draft, sample });
  },
  saveV6kModel(id: number, draft: V6kModelDraft, version: string | null) {
    return api.put<V6kModelConfiguration>(`/admin/channels/${id}/v6k-models`, { draft, version });
  },

  getZhiyingModelConfigurations(id: number) { return api.get<ZhiyingModelConfiguration[]>(`/admin/channels/${id}/zhiying-models`); },
  async renameZhiyingModel(id: number, body: { modelId: string; version: string; publicName: string }) {
    const saved = await api.put<ZhiyingModelConfiguration>(`/admin/channels/${id}/zhiying-models/name`, body);
    invalidateVideoModelCache();
    return saved;
  },
  getMinikeyModelConfigurations(id: number) { return api.get<MinikeyModelConfiguration[]>(`/admin/channels/${id}/minikey-models`); },
  getMinikeyModelCatalog(id: number) { return api.get<MinikeyCatalogOption[]>(`/admin/channels/${id}/minikey-models/catalog`); },
  previewMinikeyModel(id: number, draft: MinikeyModelDraft) { return client.post<object>(`/admin/channels/${id}/minikey-models/preview`, {draft}); },
  saveMinikeyModel(id: number, draft: MinikeyModelDraft, version: string | null) { return api.put<MinikeyModelConfiguration>(`/admin/channels/${id}/minikey-models`, {draft,version}); },
  getZhiyingModelCatalog(id: number, signal?: AbortSignal) {
    return client.get<{options: ZhiyingCatalogOption[]; warnings: string[]}>(`/admin/channels/${id}/zhiying-models/catalog`, { cache: 'no-store', signal });
  },
  previewZhiyingModel(id: number, draft: ZhiyingModelDraft) { return client.post<{method: string; path: string; body: object}>(`/admin/channels/${id}/zhiying-models/preview`, { draft }); },
  saveZhiyingModel(id: number, draft: ZhiyingModelDraft, version: string | null) { return api.put<ZhiyingModelConfiguration>(`/admin/channels/${id}/zhiying-models`, { draft, version }); },

  // Token 管理
  getTokens(params: { page?: number; pageSize?: number; search?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.search) qs.set('search', params.search);
    return api.get<any>(`/admin/tokens?${qs.toString()}`);
  },
  createToken(data: any) { return api.post<any>('/admin/tokens', data); },
  updateToken(id: number, data: any) { return api.put<any>(`/admin/tokens/${id}`, data); },
  deleteToken(id: number) { return api.delete<any>(`/admin/tokens/${id}`); },

  // 计费管理
  getPricing(params?: { category?: string; billingType?: string; search?: string; modelId?: string; scope?: 'models' }) {
    const query = new URLSearchParams();
    if (params?.modelId) query.set('modelId', params.modelId);
    if (params?.scope) query.set('scope', params.scope);
    if (params?.category && params.category !== 'all') query.set('category', params.category);
    if (params?.billingType && params.billingType !== 'all') query.set('billingType', params.billingType);
    if (params?.search) query.set('search', params.search);
    return api.get<any[]>(`/admin/pricing${query.size ? `?${query.toString()}` : ''}`);
  },
  createPricing(data: any) { return api.post<any>('/admin/pricing', data); },
  updatePricing(id: number, data: any) { return api.put<any>(`/admin/pricing/${id}`, data); },
  deletePricing(id: number) { return api.delete<any>(`/admin/pricing/${id}`); },
  getPriceMonitor() { return api.get<any>('/admin/pricing/monitor'); },
  updatePriceMonitorConfig(data: any) { return api.put<any>('/admin/pricing/monitor/config', data); },
  scanUpstreamPrices() { return api.post<any>('/admin/pricing/monitor/scan', {}); },
  rollbackPriceAdjustment(logId: number) { return api.post<any>(`/admin/pricing/monitor/rollback/${logId}`, {}); },

  getSettings() { return api.get<any[]>('/admin/settings'); },
  updateSettings(items: { key: string; value: string }[]) {
    return api.put<any>('/admin/settings', { items });
  },

  // 组织管理
  getOrgs() { return api.get<any[]>('/admin/orgs'); },
  createOrg(data: { name: string; slug: string; ownerId: number; tierId?: number; balance?: number; maxMembers?: number }) {
    return api.post<any>('/admin/orgs', data);
  },
  updateOrg(id: number, data: any) { return api.put<any>(`/admin/orgs/${id}`, data); },
  deleteOrg(id: number) { return api.delete<any>(`/admin/orgs/${id}`); },

  // 内容管理
  getContents(params: { page?: number; pageSize?: number; type?: string; status?: string; search?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.type) qs.set('type', params.type);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    // Avoid reusing a cached redirect for the previous list URL.
    qs.set('_check', Date.now().toString());
    return contentApiClient.get<any>(`/admin/contents?${qs.toString()}`, { cache: 'no-store' });
  },
  getContent(id: number) { return api.get<any>(`/admin/contents/${id}`); },
  recoverMjImages(id: number, resultUrls: string[]) { return api.post<{status:string;message:string}>(`/admin/contents/${id}/recover-mj-images`, { resultUrls, confirmedOriginalResult: true }); },
  recheckPidoiImage(id: number) { return api.post<{message:string}>(`/admin/contents/${id}/image-recheck`); },
  supplementPidoiImageTask(id: number, taskId: string) { return api.post<{message:string}>(`/admin/contents/${id}/image-supplement-task`, {taskId}); },
  supplementPidoiImageResults(id: number, urls: string[]) {
    return mutate(() => client.post<{message:string;alreadyResolved:boolean}>(`/admin/contents/${id}/image-supplement-result`, {urls}, {timeoutMs:660000}));
  },
  confirmPidoiImageFailure(id: number, note: string) { return api.post<{refundedAmount:number;alreadyResolved:boolean}>(`/admin/contents/${id}/image-confirm-failure`, {confirmedFailure:true,note}); },
  cancelLegacyPidoiImage(id: number) { return api.post<{refundedAmount:number;alreadyResolved:boolean}>(`/admin/contents/${id}/image-cancel-legacy`); },
  previewRecentFailedVideoRecovery(days = 3) { return api.get<any>(`/admin/contents/recovery/preview?days=${days}`); },
  recoverRecentFailedVideos(days = 3) { return api.post<any>('/admin/contents/recovery/run', { days }); },
  recheckContentUpstream(id: number) { return api.post<any>(`/admin/contents/${id}/recheck-upstream`); },
  confirmContentNotAccepted(id: number, note: string) { return api.post<{id:number;status:string;refundedAmount:number;alreadyResolved:boolean}>(`/admin/contents/${id}/confirm-not-accepted`, {confirmedNotAccepted:true,note}); },
  failReviewedContentAndRefund(id: number, forceAdminRefund = false) { return api.post<{id:number;status:string;refundedAmount:number;refundTarget?:string;alreadyResolved:boolean}>(`/admin/contents/${id}/fail-and-refund`, {confirmedFailureRefund:true, forceAdminRefund}); },
  recoverContentUpstream(id: number) { return api.post<any>(`/admin/contents/${id}/recover-upstream`); },
  saveContentRecoveryTaskId(id: number, taskId: string) { return api.put<{message:string;taskId:string}>(`/admin/contents/${id}/recovery-task-id`, { taskId }); },
  downloadContentOriginalV6k(id: number, taskId: string) {
    return client.get<Blob>(`/admin/contents/${id}/v6k-original-video?taskId=${encodeURIComponent(taskId)}`,
      { responseType: 'blob', timeoutMs: 330_000, cache: 'no-store' });
  },
  withdrawContentRecoveryTaskId(id: number, taskId: string) { return api.post<{message:string}>(`/admin/contents/${id}/withdraw-recovery-task-id`, { taskId }); },

  // 模型故障反馈
  getFeedback(params: { page?: number; pageSize?: number; status?: string; modelId?: string; search?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.status) qs.set('status', params.status);
    if (params.modelId) qs.set('modelId', params.modelId);
    if (params.search) qs.set('search', params.search);
    return api.get<any>(`/admin/feedback?${qs.toString()}`);
  },
  updateFeedback(id: number, data: { status?: string; adminNote?: string }) {
    return api.put<any>(`/admin/feedback/${id}`, data);
  },

  // Cloudflare R2 存储配置
  getR2StorageConfig() {
    return api.get<R2StoragePublicConfig>('/admin/storage/r2');
  },
  updateR2StorageConfig(data: UpdateR2StorageInput) {
    return api.put<{ message: string; config: R2StoragePublicConfig }>('/admin/storage/r2', data);
  },
  testR2StorageConfig(data: UpdateR2StorageInput & { bucketId?: number }) {
    return api.post<R2ConnectionTestResult>('/admin/storage/r2/test', data);
  },
  createR2Bucket(data: UpsertR2BucketInput) {
    return api.post<{ message: string; bucket: R2BucketPublic; config: R2StoragePublicConfig }>('/admin/storage/r2/buckets', data);
  },
  updateR2Bucket(id: number, data: UpsertR2BucketInput) {
    return api.put<{ message: string; bucket: R2BucketPublic; config: R2StoragePublicConfig }>(`/admin/storage/r2/buckets/${id}`, data);
  },
  reorderR2Buckets(bucketIds: number[]) {
    return api.put<{ message: string; config: R2StoragePublicConfig }>('/admin/storage/r2/buckets/reorder', { bucketIds });
  },
  deleteR2Bucket(id: number) {
    return api.delete<{ message: string; config: R2StoragePublicConfig }>(`/admin/storage/r2/buckets/${id}`);
  },
  testR2Bucket(id: number, data: UpsertR2BucketInput = {}) {
    return api.post<R2ConnectionTestResult>(`/admin/storage/r2/buckets/${id}/test`, data);
  },
  refreshR2BucketUsage(id: number) {
    return api.post<{ usage: R2BucketUsageResult; config: R2StoragePublicConfig }>(`/admin/storage/r2/buckets/${id}/refresh-usage`, {});
  },
  refreshAllR2BucketsUsage() {
    return api.post<{ results: Array<{ bucketId: number; ok: boolean; error?: string }>; config: R2StoragePublicConfig }>('/admin/storage/r2/refresh-all-usage', {});
  },
  getR2SyncStatus() {
    return api.get<{ job: R2BackfillJobStatus; localSummary: { fileCount: number; totalBytes: number } }>('/admin/storage/r2/sync-status');
  },
  startR2Sync(data: { deleteLocalAfterUpload?: boolean; minAgeHours?: number }) {
    return api.post<{ message: string; job: R2BackfillJobStatus }>('/admin/storage/r2/sync-start', data);
  },
  stopR2Sync() {
    return api.post<{ message: string; job: R2BackfillJobStatus }>('/admin/storage/r2/sync-stop');
  },
};

export interface R2BackfillJobStatus {
  status: 'idle' | 'running' | 'completed' | 'stopped' | 'failed';
  deleteLocalAfterUpload: boolean;
  minAgeHours: number;
  total: number;
  scanned: number;
  uploaded: number;
  skipped: number;
  deletedLocal: number;
  failed: number;
  bytesUploaded: number;
  bytesFreed: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
}

export interface R2BucketPublic {
  id: number;
  name: string;
  accountId: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  secretAccessKeyMasked: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  quotaGb: number;
  quotaBytes: number;
  usedBytes: number;
  remainingBytes: number;
  usagePercent: number;
  objectCount: number;
  lastUsageCheckedAt: string | null;
  isActive: boolean;
  configured: boolean;
  priority: number;
  inCooldown?: boolean;
  cooldownUntil?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertR2BucketInput {
  name?: string;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  publicBaseUrl?: string;
  keyPrefix?: string;
  quotaGb?: number;
  isActive?: boolean;
  priority?: number;
}

export interface R2BucketUsageResult {
  bucketId: number;
  usedBytes: number;
  objectCount: number;
  quotaBytes: number;
  remainingBytes: number;
  usagePercent: number;
  truncated: boolean;
  checkedAt: string;
}

export type R2AllocationStrategy = 'lowest_usage_ratio' | 'most_free' | 'priority_fill';

export interface R2StoragePublicConfig {
  enabled: boolean;
  configured: boolean;
  activeSource: 'db' | 'env' | 'none';
  accountId: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  secretAccessKeyMasked: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  storeReferences: boolean;
  storeUploads: boolean;
  deleteLocalAfterUpload: boolean;
  allocationStrategy: R2AllocationStrategy;
  safetyThresholdPercent: number;
  autoFailover: boolean;
  recommendedBucketId: number | null;
  updatedAt: string | null;
  buckets: R2BucketPublic[];
  totalQuotaBytes: number;
  totalUsedBytes: number;
  totalRemainingBytes: number;
}

export interface UpdateR2StorageInput {
  enabled?: boolean;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  publicBaseUrl?: string;
  keyPrefix?: string;
  storeReferences?: boolean;
  storeUploads?: boolean;
  deleteLocalAfterUpload?: boolean;
  allocationStrategy?: R2AllocationStrategy;
  safetyThresholdPercent?: number;
  autoFailover?: boolean;
}

export interface R2ConnectionTestResult {
  ok: boolean;
  bucketOk: boolean;
  uploadOk: boolean;
  publicUrlOk: boolean | null;
  latencyMs: number;
  message: string;
  publicTestUrl?: string;
}

/** 公开接口 - 不需要登录 */
export async function getPublicSettings(): Promise<Record<string, string>> {
  const res = await fetch('/api/settings');
  return res.json();
}
