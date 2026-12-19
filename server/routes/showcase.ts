import { Router } from 'express';
import { authMiddleware, optionalAuthMiddleware, type AuthRequest } from '../middleware/auth.js';
import { adminMiddleware, isSuperAdmin } from '../middleware/admin.js';
import { ShowcaseService } from '../services/showcaseService.js';

const router = Router();

/** 公开广场成片流 */
router.get('/', optionalAuthMiddleware, (req: AuthRequest, res) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const works = ShowcaseService.listPublic(req.userId, { category, limit });
    res.json({ works });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '加载社区成片失败' });
  }
});

/** 我发布的成片列表 */
router.get('/mine', authMiddleware, (req: AuthRequest, res) => {
  try {
    res.json({ works: ShowcaseService.listMine(req.userId!) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '加载我的发布失败' });
  }
});

/** 管理员：全部社区成片 */
router.get('/admin/list', authMiddleware, adminMiddleware, (_req: AuthRequest, res) => {
  try {
    res.json({ works: ShowcaseService.listAllForAdmin() });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '加载社区作品失败' });
  }
});

/** 管理员：审核 / 精选 / 下架 */
router.put('/admin/:id', authMiddleware, adminMiddleware, (req: AuthRequest, res) => {
  try {
    const work = ShowcaseService.adminModerate(String(req.params.id), {
      reviewStatus: req.body?.reviewStatus,
      isFeatured: typeof req.body?.isFeatured === 'boolean' ? req.body.isFeatured : undefined,
    });
    res.json({ work });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '操作失败' });
  }
});

/** 发布成片到广场 */
router.post('/', authMiddleware, (req: AuthRequest, res) => {
  try {
    const work = ShowcaseService.publish(req.userId!, req.body || {});
    res.status(201).json({ work });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '发布到广场失败' });
  }
});

/** 点赞 / 取消点赞 */
router.post('/:id/like', authMiddleware, (req: AuthRequest, res) => {
  try {
    const result = ShowcaseService.toggleLike(String(req.params.id), req.userId!);
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message || '点赞失败' });
  }
});

/** 记录做同款次数 */
router.post('/:id/remix', optionalAuthMiddleware, (req: AuthRequest, res) => {
  try {
    ShowcaseService.recordRemix(String(req.params.id));
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

/** 撤回/删除已发布作品 */
router.delete('/:id', authMiddleware, (req: AuthRequest, res) => {
  try {
    ShowcaseService.delete(String(req.params.id), req.userId!, isSuperAdmin(req.userRole));
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '撤回失败' });
  }
});

export default router;
