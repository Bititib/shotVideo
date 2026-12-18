import { Router, Response } from 'express';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { adminMiddleware } from '../middleware/admin.js';
import {
  createRedemptionCodeBatch,
  listRedemptionCodes,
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
