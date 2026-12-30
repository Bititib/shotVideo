import { edgeEnabled, requireStorageReady, testEdgeConnection } from '../services/r2Edge.js';
import { readDiskCapacity } from '../services/diskCapacity.js';
import fundLedgerRoutes from './fundLedger.js';
import { withFundContext } from '../db/fundLedger.js';
import { sqlite as ledgerDb } from '../db/index.js';
import { attachAdminSiYueTianTraces } from '../services/siYueTianSubmissionAudit.js';
import modelSpecificationRoutes from './modelSpecifications.js';
import pidoiImageAdminRoutes from './pidoiImageAdmin.js';
import { canCancelLegacyPidoiImage } from '../services/legacyPidoiImageCancellation.js';
import { Router, Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { adminMiddleware } from '../middleware/admin.js';
import { AdminService } from '../services/adminService.js';
import {
  createR2Bucket,
  deleteR2Bucket,
  getLocalUploadsSummary,
  getR2BackfillStatus,
  getR2PublicConfig,
  listR2Buckets,
  refreshAllR2BucketsUsage,
  refreshR2BucketUsage,
  reorderR2Buckets,
  saveR2Config,
  startR2BackfillJob,
  stopR2BackfillJob,
  hasStoredObjects,
  normalizeKeyPrefix,
  normalizePublicBaseUrl,
  updateR2Bucket,
  type R2BucketRecord,
  type UpsertR2BucketInput,
} from '../services/r2StorageService.js';
import { UserModelSettingsService } from '../services/userModelSettingsService.js';
import { OrgService } from '../services/orgService.js';
import { FeedbackService } from '../services/feedbackService.js';
import { ChannelService } from '../services/channelService.js';
import { hmStudioQueue } from '../services/hmStudioQueueService.js';
import { getAdminModelOverview } from '../services/modelOverviewService.js';
import {
  addGeminiKeys,
  deleteGeminiKey,
  getOrCreateGeminiPoolChannel,
  listGeminiKeys,
  testAllGeminiKeys,
  testGeminiKey,
  updateGeminiKey,
} from '../services/geminiKeyPool.js';

const router = Router();

// 所有管理路由都需要登录 + 管理员权限
router.use(authMiddleware, adminMiddleware);
router.use('/fund-ledger', fundLedgerRoutes);
router.use('/model-specifications', modelSpecificationRoutes);
router.use('/contents', pidoiImageAdminRoutes);

router.post('/contents/:id/recover-mj-images', async (req: AuthRequest, res: Response) => {
  try {
    if (req.body?.confirmedOriginalResult !== true) throw { status: 400, message: '请先核对上游日志，确认原任务成功及图片地址' };
    const { recoverMjSpecificationImages } = await import('../services/specificationGenerationService.js');
    res.json(await recoverMjSpecificationImages(Number(req.params.id), req.body?.resultUrls, req.userId!, req));
  } catch (error: any) { res.status(error.status || 502).json({ error: error.message || '取回 MJ 原任务图片失败' }); }
});

router.get('/users/:id/models', (req: AuthRequest, res: Response) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(UserModelSettingsService.list(Number(req.params.id))); }
  catch (error: any) { res.status(error.status || 500).json({ error: error.message }); }
});
router.put('/users/:id/models', (req: AuthRequest, res: Response) => {
  try { res.json(UserModelSettingsService.saveMany(Number(req.params.id), req.userId!, req.body?.changes)); }
  catch (error: any) { res.status(error.status || 500).json({ error: error.message }); }
});
router.put('/users/:id/models/:modelId', (req: AuthRequest, res: Response) => {
  try { res.json(UserModelSettingsService.save(Number(req.params.id), Number(req.params.modelId), req.userId!, req.body)); }
  catch (error: any) { res.status(error.status || 500).json({ error: error.message }); }
});

// 内部队列诊断：仅管理员登录态可访问，不暴露在公开 /v1 API。
router.get('/hm-queue', (_req: AuthRequest, res: Response) => {
  ChannelService.getActiveChannels();
  const limits = hmStudioQueue.getLimits();
  res.json({
    object: 'queue_status',
    provider: 'hmstudio',
    strategy: 'round_robin_by_user_fifo_within_user',
    running: limits.running,
    queued: limits.queued,
    concurrency_limit: limits.concurrencyLimit,
    pool_count: limits.poolCount,
    per_key_concurrency_limit: limits.poolConcurrencyLimit,
    user_concurrency_limit: null,
    user_concurrency_unlimited: true,
    max_user_queue: limits.maxUserQueue,
    max_queue: limits.maxQueue,
    pools: hmStudioQueue.getPoolStats(),
  });
});

// ============ 仪表盘 ============
router.get('/dashboard', async (req: AuthRequest, res: Response) => {
  try {
    const rawDays = Number(req.query.days);
    const stats = AdminService.getDashboardStats(Number.isFinite(rawDays) ? rawDays : 14);
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取统计失败' });
  }
});

// ============ 用户管理 ============
router.get('/users', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', pageSize = '20', search, tierId, isActive } = req.query;
    const result = AdminService.getUsers({
      page: Math.max(1, parseInt(page as string) || 1),
      pageSize: Math.min(100, Math.max(1, parseInt(pageSize as string) || 20)),
      search: search as string,
      tierId: tierId ? parseInt(tierId as string) : undefined,
      isActive: isActive !== undefined ? parseInt(isActive as string) : undefined,
    });
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取用户列表失败' });
  }
});

// 管理员创建用户
router.post('/users', async (req: AuthRequest, res: Response) => {
  try {
    const { email, username, password, tierId } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: '邮箱和密码不能为空' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: '密码至少6位' });
    }
    const { AuthService } = await import('../services/authService.js');
    const result = await AuthService.register({
      email,
      username: username || email.split('@')[0],
      password,
    });
    // 如果指定了等级，更新
    if (tierId) {
      AdminService.updateUser(result.user.id, { tierId: parseInt(tierId) });
    }
    res.json({ message: '用户创建成功', user: result.user });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '创建用户失败' });
  }
});

router.put('/users/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = parseInt(req.params.id);
    const updates = req.body;
    withFundContext(ledgerDb, {kind:'adjustment',actorId:req.userId,operation:'admin_user_balance'}, () => AdminService.updateUser(userId, updates));
    res.json({ message: '更新成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新失败' });
  }
});

router.delete('/users/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = parseInt(req.params.id);
    // 不允许删除自己
    if (userId === req.userId) {
      return res.status(400).json({ error: '不能删除自己的账号' });
    }
    AdminService.deleteUser(userId);
    res.json({ message: '删除成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '删除失败' });
  }
});

// ============ 等级管理 ============
router.get('/tiers', async (req: AuthRequest, res: Response) => {
  try {
    const result = AdminService.getTiers();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取等级列表失败' });
  }
});

router.post('/tiers', async (req: AuthRequest, res: Response) => {
  try {
    AdminService.createTier(req.body);
    res.json({ message: '创建成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '创建失败' });
  }
});

router.put('/tiers/:id', async (req: AuthRequest, res: Response) => {
  try {
    const tierId = parseInt(req.params.id);
    AdminService.updateTier(tierId, req.body);
    res.json({ message: '更新成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新失败' });
  }
});

router.delete('/tiers/:id', async (req: AuthRequest, res: Response) => {
  try {
    const tierId = parseInt(req.params.id);
    AdminService.deleteTier(tierId);
    res.json({ message: '删除成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '删除失败' });
  }
});

// ============ 模型管理 ============
router.get('/model-overview', (_req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try { res.json(getAdminModelOverview()); }
  catch (err: any) { res.status(500).json({ error: err.message || '获取模型总览失败' }); }
});

router.get('/models/statistics', (req: AuthRequest, res: Response) => {
  try { res.json({ items: AdminService.getModelStatistics(), cachedForSeconds: 30 }); }
  catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get('/models', async (req: AuthRequest, res: Response) => {
  try {
    const result = AdminService.getModels(req.query.view !== 'config');
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取模型列表失败' });
  }
});

router.post('/models', async (req: AuthRequest, res: Response) => {
  try {
    AdminService.invalidateModelStatistics();
    AdminService.createModel(req.body);
    res.json({ message: '创建成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '创建失败' });
  }
});

router.put('/models/:id', async (req: AuthRequest, res: Response) => {
  try {
    const modelId = parseInt(req.params.id);
    AdminService.invalidateModelStatistics();
    AdminService.updateModel(modelId, req.body);
    res.json({ message: '更新成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新失败' });
  }
});

router.delete('/models/:id', async (req: AuthRequest, res: Response) => {
  try {
    const modelId = parseInt(req.params.id);
    AdminService.invalidateModelStatistics();
    AdminService.deleteModel(modelId);
    res.json({ message: '删除成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '删除失败' });
  }
});

// ============ 系统设置 ============
router.get('/settings', async (req: AuthRequest, res: Response) => {
  try {
    const result = AdminService.getSettings();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取设置失败' });
  }
});

router.put('/settings', async (req: AuthRequest, res: Response) => {
  try {
    const { items } = req.body; // [{ key, value }]
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: '参数格式错误' });
    }
    AdminService.updateSettings(items);
    res.json({ message: '更新成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新失败' });
  }
});

// ============ Cloudflare R2 存储配置 ============
router.get('/storage/disk', async (_req, res) => {
  res.set('Cache-Control','no-store');
  try { res.json(await readDiskCapacity()); }
  catch { res.status(503).json({error:'暂时无法读取本地磁盘容量'}); }
});

router.get('/storage/r2', async (_req: AuthRequest, res: Response) => {
  try {
    res.json(getR2PublicConfig());
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取 R2 存储配置失败' });
  }
});

// Do not publish a new destination until the Worker has verified it.
// Disabled configurations and pure quota edits need no network access.
async function checkBucketChange(input: UpsertR2BucketInput, current?: R2BucketRecord, enabling=false) {
  // A disabled write switch must not let an invalid key replace the key
  // still needed for historical reads. Other buckets can be staged offline.
  const readOnly = !enabling && !edgeEnabled();
  if (readOnly && (!current || !hasStoredObjects(current.id))) return;
  const active=input.isActive===undefined ? current?.isActive ?? true : Boolean(input.isActive);
  const value=(v:unknown,old?:string)=>String(v===undefined?old||'':v).trim();
  const proposed={
    accountId:value(input.accountId,current?.accountId),
    bucket:value(input.bucket,current?.bucket),
    accessKeyId:value(input.accessKeyId,current?.accessKeyId),
    secretAccessKey:typeof input.secretAccessKey==='string' && input.secretAccessKey.trim() || current?.secretAccessKey || '',
    publicBaseUrl:normalizePublicBaseUrl(value(input.publicBaseUrl,current?.publicBaseUrl)),
    keyPrefix:normalizeKeyPrefix(value(input.keyPrefix,current?.keyPrefix)),
  };
  const fields=Object.keys(proposed) as Array<keyof typeof proposed>;
  const changed=!current?.isActive || fields.some(k=>current[k]!==proposed[k]);
  if (!enabling && (!active || !changed)) return;
  const target=active && (current || proposed.bucket || proposed.accountId) ? {...proposed,replaces:current?.id} : undefined;
  try {
    if (readOnly && current) {
      if (proposed.accessKeyId === current.accessKeyId && proposed.secretAccessKey === current.secretAccessKey) return;
      const result = await testEdgeConnection({...proposed, bucketId:current.id});
      if (!result.ok) throw Error(result.message);
    } else {
      await requireStorageReady({target,enableAll:enabling});
    }
  } catch (error) {
    throw Object.assign(error as Error, {status:400});
  }
  if (current && !listR2Buckets().some(b=>b.id===current.id && b.updatedAt===current.updatedAt && b.isActive===current.isActive &&
      fields.every(k=>b[k]===current[k]))) {
    throw Object.assign(Error('校验期间存储桶配置已变化，请刷新后重试'),{status:409});
  }
}

router.put('/storage/r2', async (req: AuthRequest, res: Response) => {
  try {
    const input = req.body || {};
    const enabling = Boolean(input.enabled) && !edgeEnabled();
    // The legacy single-bucket endpoint updates the first bucket by priority.
    if (enabling || ['accountId','bucket','accessKeyId','secretAccessKey','publicBaseUrl','keyPrefix'].some(k=>input[k]!==undefined)) {
      await checkBucketChange({...input,isActive:undefined},listR2Buckets()[0],enabling);
    }
    const updated = saveR2Config(input);
    res.json({ message: 'R2 存储配置已保存', config: updated });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '保存 R2 存储配置失败' });
  }
});

router.post('/storage/r2/test', async (req: AuthRequest, res: Response) => {
  try {
    const result = await testEdgeConnection(req.body || {});
    res.status(result.ok ? 200 : 400).json(result.ok ? result : {...result,error:result.message});
  } catch (err: any) {
    res.status(500).json({ ok: false, message: err.message || 'R2 连接测试失败' });
  }
});

router.post('/storage/r2/buckets', async (req: AuthRequest, res: Response) => {
  try {
    await checkBucketChange(req.body || {});
    const bucket = createR2Bucket(req.body || {});
    res.status(201).json({ message: 'R2 存储桶已添加', bucket, config: getR2PublicConfig() });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '添加 R2 存储桶失败' });
  }
});

router.put('/storage/r2/buckets/reorder', async (req: AuthRequest, res: Response) => {
  try {
    const bucketIds = Array.isArray(req.body?.bucketIds) ? req.body.bucketIds : [];
    const config = reorderR2Buckets(bucketIds);
    res.json({ message: 'R2 存储桶优先级顺序已更新', config });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '调整 R2 存储桶优先级失败' });
  }
});

router.put('/storage/r2/buckets/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: '无效的桶 ID' });
    const existing = listR2Buckets().find(b => b.id === id);
    if (!existing) return res.status(404).json({error: 'R2 存储桶不存在'});
    await checkBucketChange(req.body || {}, existing);
    const bucket = updateR2Bucket(id, req.body || {});
    res.json({ message: 'R2 存储桶已更新', bucket, config: getR2PublicConfig() });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新 R2 存储桶失败' });
  }
});

router.delete('/storage/r2/buckets/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: '无效的桶 ID' });
    deleteR2Bucket(id);
    res.json({ message: 'R2 存储桶已删除', config: getR2PublicConfig() });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '删除 R2 存储桶失败' });
  }
});

router.post('/storage/r2/buckets/:id/test', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ ok: false, message: '无效的桶 ID' });
    const result = await testEdgeConnection({ ...(req.body || {}), bucketId: id });
    res.status(result.ok ? 200 : 400).json(result.ok ? result : {...result,error:result.message});
  } catch (err: any) {
    res.status(500).json({ ok: false, message: err.message || 'R2 桶连接测试失败' });
  }
});

router.post('/storage/r2/buckets/:id/refresh-usage', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: '无效的桶 ID' });
    const usage = await refreshR2BucketUsage(id);
    res.json({ usage, config: getR2PublicConfig() });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '查询 R2 空间失败' });
  }
});

router.post('/storage/r2/refresh-all-usage', async (_req: AuthRequest, res: Response) => {
  try {
    const summary = await refreshAllR2BucketsUsage();
    res.json({ ...summary, config: getR2PublicConfig() });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '批量刷新 R2 空间失败' });
  }
});

router.get('/storage/r2/sync-status', async (_req: AuthRequest, res: Response) => {
  try {
    const [localSummary] = await Promise.all([getLocalUploadsSummary()]);
    res.json({ job: getR2BackfillStatus(), localSummary });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取同步状态失败' });
  }
});

router.post('/storage/r2/sync-start', async (req: AuthRequest, res: Response) => {
  try {
    const deleteLocalAfterUpload = Boolean(req.body?.deleteLocalAfterUpload);
    const minAgeHours = req.body?.minAgeHours !== undefined ? Number(req.body.minAgeHours) : 24;
    const job = startR2BackfillJob({ deleteLocalAfterUpload, minAgeHours });
    res.json({ message: '历史文件同步任务已启动', job });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '启动历史同步失败' });
  }
});

router.post('/storage/r2/sync-stop', async (_req: AuthRequest, res: Response) => {
  try {
    res.json({ message: '已请求停止同步任务', job: stopR2BackfillJob() });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '停止同步失败' });
  }
});

// ============ 组织管理（超级管理员） ============
router.get('/orgs', async (req: AuthRequest, res: Response) => {
  try {
    const orgs = OrgService.getAll();
    res.json(orgs);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取组织列表失败' });
  }
});

router.post('/orgs', async (req: AuthRequest, res: Response) => {
  try {
    const { name, slug, ownerId, tierId, balance, maxMembers } = req.body;
    if (!name || !slug || !ownerId) {
      return res.status(400).json({ error: '组织名称、标识和拥有者不能为空' });
    }
    const result = OrgService.create({ name, slug, ownerId, tierId, balance, maxMembers });
    res.json({ message: '组织创建成功', orgId: result.orgId });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '创建组织失败' });
  }
});

router.put('/orgs/:id', async (req: AuthRequest, res: Response) => {
  try {
    const orgId = parseInt(req.params.id);
    withFundContext(ledgerDb, {kind:'adjustment',actorId:req.userId,operation:'admin_org_balance'}, () => OrgService.update(orgId, req.body));
    res.json({ message: '更新成功' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新失败' });
  }
});

router.delete('/orgs/:id', async (req: AuthRequest, res: Response) => {
  try {
    const orgId = parseInt(req.params.id);
    OrgService.delete(orgId);
    res.json({ message: '组织已删除' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '删除失败' });
  }
});

// ============ 内容管理（管理员查看所有用户生成内容） ============
router.get('/contents', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', pageSize = '20', type, userId, modelId, status, search } = req.query;
    const { ContentService } = await import('../services/contentService.js');
    const result = ContentService.getAllContents({
      page: Math.max(1, parseInt(page as string) || 1),
      pageSize: Math.min(100, Math.max(1, parseInt(pageSize as string) || 20)),
      type: type as string,
      userId: userId ? parseInt(userId as string) : undefined,
      modelId: modelId as string,
      status: status as string,
      search: search as string,
    });
    attachAdminSiYueTianTraces(ledgerDb, result.items);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '获取内容列表失败' });
  }
});

router.get('/contents/recovery/preview', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(VideoRecoveryService.previewRecentFailed(req.query.days || 3));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '统计近期失败任务失败' });
  }
});

router.post('/contents/recovery/run', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(await VideoRecoveryService.recoverRecentFailed(req.body?.days || 3));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '批量恢复近期失败任务失败' });
  }
});

router.get('/contents/:id', async (req: AuthRequest, res: Response) => {
  try {
    const contentId = parseInt(req.params.id);
    const { ContentService, withAdminChannelName } = await import('../services/contentService.js');
    const item = ContentService.getById(contentId);
    if (item.type === 'video') attachAdminSiYueTianTraces(ledgerDb, [item]);
    res.json({ ...withAdminChannelName(item),
      canCancelLegacyPidoiImage: item.type === 'image' && canCancelLegacyPidoiImage(contentId),
    });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '获取内容失败' });
  }
});

router.post('/contents/:id/recheck-upstream', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(await VideoRecoveryService.inspect(parseInt(req.params.id)));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '重新查询上游任务失败' });
  }
});

router.post('/contents/:id/confirm-not-accepted', async (req: AuthRequest, res: Response) => {
  try {
    const { confirmZonghengNotAccepted } = await import('../services/zonghengSubmissionResolutionService.js');
    res.json(confirmZonghengNotAccepted(Number(req.params.id), req.userId!, req.body?.confirmedNotAccepted, req.body?.note));
  } catch (err: any) { res.status(err.status || 500).json({error:err.message || '确认未接单退款失败'}); }
});

router.post('/contents/:id/fail-and-refund', async (req: AuthRequest, res: Response) => {
  try {
    const { confirmReviewedVideoFailureAndRefund } = await import('../services/zonghengSubmissionResolutionService.js');
    res.json(confirmReviewedVideoFailureAndRefund(Number(req.params.id), req.userId!, req.body?.confirmedFailureRefund, Boolean(req.body?.forceAdminRefund)));
  } catch (err: any) { res.status(err.status || 500).json({ error: err.message || '标记失败并退款失败' }); }
});

router.post('/contents/:id/recover-upstream', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(await VideoRecoveryService.recover(parseInt(req.params.id)));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '恢复上游任务失败' });
  }
});

router.put('/contents/:id/recovery-task-id', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(await VideoRecoveryService.supplementTaskId(Number(req.params.id), req.userId!, req.body?.taskId));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '补录上游任务 ID 失败' });
  }
});

router.get('/contents/:id/v6k-original-video', async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { downloadV6kAdminOriginalVideo } = await import('../services/v6kAdminOriginalVideo.js');
    const { body, contentType } = await downloadV6kAdminOriginalVideo(id, req.query.taskId);
    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="original-video-${id}.mp4"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    await pipeline(Readable.fromWeb(body as any), res);
  } catch (err: any) {
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    res.status(err.status || 502).json({ error: err.status ? err.message : '原视频传输失败，请核对上游成品是否可下载' });
  }
});

// ============ 模型故障反馈 ============
router.post('/contents/:id/withdraw-recovery-task-id', async (req: AuthRequest, res: Response) => {
  try {
    const { VideoRecoveryService } = await import('../services/videoRecoveryService.js');
    res.json(VideoRecoveryService.withdrawTaskId(Number(req.params.id), req.userId!, req.body?.taskId));
  } catch (err: any) { res.status(err.status || 500).json({error:err.message || '撤销补录失败'}); }
});

router.get('/feedback', (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', pageSize = '20', status, modelId, search } = req.query;
    const result = FeedbackService.getAdminList({
      page: Math.max(1, parseInt(page as string) || 1),
      pageSize: Math.min(100, Math.max(1, parseInt(pageSize as string) || 20)),
      status: status as string,
      modelId: modelId as string,
      search: search as string,
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '获取反馈列表失败' });
  }
});

router.put('/feedback/:id', (req: AuthRequest, res: Response) => {
  try {
    FeedbackService.update(parseInt(req.params.id), req.body || {});
    res.json({ message: '反馈已更新' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '更新反馈失败' });
  }
});

// ============ Gemini 免费层 Key 池管理 ============
router.get('/gemini-keys', (_req: AuthRequest, res: Response) => {
  try {
    res.json(listGeminiKeys());
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '获取 Gemini Key 池失败' });
  }
});

router.post('/gemini-keys', async (req: AuthRequest, res: Response) => {
  try {
    const entries: Array<{ apiKey: string; label?: string }> = [];
    if (Array.isArray(req.body?.entries)) {
      for (const item of req.body.entries) {
        if (item?.apiKey) entries.push({ apiKey: String(item.apiKey), label: item.label ? String(item.label) : undefined });
      }
    } else if (typeof req.body?.rawText === 'string') {
      for (const line of req.body.rawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const hashIdx = trimmed.indexOf('#');
        const commaIdx = trimmed.indexOf(',');
        const sepIdx = hashIdx >= 0 ? hashIdx : commaIdx;
        if (sepIdx > 0) {
          entries.push({ apiKey: trimmed.slice(0, sepIdx).trim(), label: trimmed.slice(sepIdx + 1).trim() });
        } else {
          entries.push({ apiKey: trimmed, label: req.body?.label ? String(req.body.label) : undefined });
        }
      }
    } else if (typeof req.body?.apiKey === 'string') {
      entries.push({ apiKey: req.body.apiKey, label: req.body?.label ? String(req.body.label) : undefined });
    }
    const result = addGeminiKeys(entries, req.body?.baseUrl ? String(req.body.baseUrl) : undefined);
    res.json(result);
  } catch (err: any) {
    res.status(err.status || 400).json({ error: err.message || '添加 Gemini Key 失败' });
  }
});

router.put('/gemini-keys/:id', (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: '无效 Key ID' });
    res.json(updateGeminiKey(id, {
      status: req.body?.status !== undefined ? Number(req.body.status) : undefined,
      label: req.body?.label !== undefined ? String(req.body.label) : undefined,
    }));
  } catch (err: any) {
    res.status(err.status || 400).json({ error: err.message || '更新 Gemini Key 失败' });
  }
});

router.delete('/gemini-keys/:id', (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: '无效 Key ID' });
    res.json(deleteGeminiKey(id));
  } catch (err: any) {
    res.status(err.status || 400).json({ error: err.message || '删除 Gemini Key 失败' });
  }
});

router.post('/gemini-keys/test-all', async (_req: AuthRequest, res: Response) => {
  try {
    res.json(await testAllGeminiKeys());
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '批量检测 Gemini Key 失败' });
  }
});

router.post('/gemini-keys/:id/test', async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: '无效 Key ID' });
    const result = await testGeminiKey(id);
    res.json({ result, pool: listGeminiKeys() });
  } catch (err: any) {
    res.status(err.status || 400).json({ error: err.message || '检测 Gemini Key 失败' });
  }
});

router.post('/gemini-keys/sync-models', async (_req: AuthRequest, res: Response) => {
  try {
    const channel = getOrCreateGeminiPoolChannel();
    const synced = await ChannelService.syncModels(channel.id);
    res.json({ synced, pool: listGeminiKeys() });
  } catch (err: any) {
    res.status(err.status || 502).json({ error: err.message || '同步 Gemini 模型失败' });
  }
});

export default router;
