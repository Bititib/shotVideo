import { Router, Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { adminMiddleware } from '../middleware/admin.js';
import {
  createRedemptionCodeBatch,
  exportUnusedRedemptionCodes,
  getRedemptionStoreConfig,
  listRedemptionCodes,
  saveRedemptionStoreConfig,
  voidRedemptionCodes,
} from '../services/redemptionCodeService.js';

const router = Router();
router.use(authMiddleware, adminMiddleware);

router.get('/', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const data = listRedemptionCodes({
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      batchId: typeof req.query.batchId === 'string' ? req.query.batchId : undefined,
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 30,
    });
    res.json(data);
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '获取兑换码列表失败' });
  }
});

router.post('/batch', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = createRedemptionCodeBatch(req.userId!, {
      count: Number(req.body?.count),
      amount: Number(req.body?.amount),
      prefix: typeof req.body?.prefix === 'string' ? req.body.prefix : undefined,
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
      expiresAt: req.body?.expiresAt ?? null,
    });
    res.status(201).json(result);
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '批量生成兑换码失败' });
  }
});

router.get('/settings', (_req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    res.json(getRedemptionStoreConfig());
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '读取店铺配置失败' });
  }
});

router.put('/settings', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const saved = saveRedemptionStoreConfig({
      storeUrl: typeof req.body?.storeUrl === 'string' ? req.body.storeUrl : '',
      storeNotice: typeof req.body?.storeNotice === 'string' ? req.body.storeNotice : '',
    });
    res.json(saved);
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '保存店铺配置失败' });
  }
});

router.get('/export', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = exportUnusedRedemptionCodes({
      batchId: typeof req.query.batchId === 'string' ? req.query.batchId : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    if (!result.codes.length) {
      return res.status(404).json({ error: '当前筛选条件下没有可导出的未使用兑换码' });
    }
    const suffix = result.batchId ? result.batchId.replace(/[^A-Za-z0-9_-]/g, '') : 'unused-all';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="redemption-${suffix}.txt"`);
    res.send(result.codes.join('\n'));
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '导出兑换码失败' });
  }
});

router.post('/void', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = voidRedemptionCodes(req.userId!, {
      ids: Array.isArray(req.body?.ids) ? req.body.ids : undefined,
      batchId: typeof req.body?.batchId === 'string' ? req.body.batchId : undefined,
    });
    res.json(result);
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '作废兑换码失败' });
  }
});

export default router;
