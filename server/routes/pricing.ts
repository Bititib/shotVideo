import { Router, Response } from 'express';
import { authMiddleware, AuthRequest } from '../middleware/auth.js';
import { adminMiddleware } from '../middleware/admin.js';
import { PricingService } from '../services/pricingService.js';
import {
  getPriceMonitorOverview,
  rollbackPriceAdjustment,
  runUpstreamPriceScan,
  savePriceMonitorConfig,
} from '../services/priceMonitorService.js';

const router = Router();
router.use(authMiddleware, adminMiddleware);

router.get('/monitor', (_req: AuthRequest, res: Response) => {
  try { res.json(getPriceMonitorOverview()); }
  catch (err: any) { res.status(err.status || 500).json({ error: err.message || '加载价格监控失败' }); }
});

router.put('/monitor/config', (req: AuthRequest, res: Response) => {
  try { res.json({ config: savePriceMonitorConfig(req.body || {}) }); }
  catch (err: any) { res.status(err.status || 400).json({ error: err.message || '保存价格监控配置失败' }); }
});

router.post('/monitor/scan', async (_req: AuthRequest, res: Response) => {
  try {
    const result = await runUpstreamPriceScan();
    res.json({ result, overview: getPriceMonitorOverview() });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || '执行价格巡检失败' });
  }
});

router.post('/monitor/rollback/:logId', (req: AuthRequest, res: Response) => {
  try {
    const logId = parseInt(req.params.logId, 10);
    if (!Number.isInteger(logId)) return res.status(400).json({ error: '无效记录 ID' });
    res.json({ ...rollbackPriceAdjustment(logId), overview: getPriceMonitorOverview() });
  } catch (err: any) {
    res.status(err.status || 400).json({ error: err.message || '回滚失败' });
  }
});

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const { category, billingType, search, modelId } = req.query;
    res.json(PricingService.getPricingRules({
      scope: req.query.scope === 'models' ? 'models' : 'active',
      modelId: typeof modelId === 'string' ? modelId : undefined,
      category: typeof category === 'string' ? category : undefined,
      billingType: typeof billingType === 'string' ? billingType : undefined,
      search: typeof search === 'string' ? search : undefined,
    }));
  }
  catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post('/', async (req: AuthRequest, res: Response) => {
  try { PricingService.createPricingRule(req.body); res.json({ message: '创建成功' }); }
  catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

router.put('/:id', async (req: AuthRequest, res: Response) => {
  try { PricingService.updatePricingRule(parseInt(req.params.id), req.body); res.json({ message: '更新成功' }); }
  catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

router.delete('/:id', async (req: AuthRequest, res: Response) => {
  try { PricingService.deletePricingRule(parseInt(req.params.id)); res.json({ message: '删除成功' }); }
  catch (err: any) { res.status(err.status || 500).json({ error: err.message }); }
});

export default router;
