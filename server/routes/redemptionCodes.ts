import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { getRedemptionStoreConfig, listUserRedemptions, redeemPersonalBalanceCode } from '../services/redemptionCodeService.js';

const router = Router();
router.use(authMiddleware);

const redeemLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: req => `redeem-user-${(req as AuthRequest).userId ?? 'anonymous'}`,
  message: { error: '兑换尝试过于频繁，请 15 分钟后再试' },
});

router.post('/redeem', redeemLimiter, (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const result = redeemPersonalBalanceCode(req.userId!, code);
    res.json(result);
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '兑换失败，请稍后重试' });
  }
});

router.get('/config', (_req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    res.json(getRedemptionStoreConfig());
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '获取购卡配置失败' });
  }
});

router.get('/history', (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const limit = Number(req.query.limit) || 30;
    res.json({ items: listUserRedemptions(req.userId!, limit) });
  } catch (error: any) {
    res.status(error?.status || 500).json({ error: error?.message || '获取兑换记录失败' });
  }
});

export default router;
