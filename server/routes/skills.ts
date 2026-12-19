import { Router } from 'express';
import { authMiddleware, optionalAuthMiddleware, type AuthRequest } from '../middleware/auth.js';
import { adminMiddleware, isSuperAdmin } from '../middleware/admin.js';
import { SkillService } from '../services/skillService.js';

const router = Router();

/** This public endpoint has no model selection, quota or paid reservation. Keep it template-only. */
router.post('/enhance-prompt', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  const idea = String(req.body?.idea || '').trim();
  const style = String(req.body?.style || '电影大片').trim();
  const camera = String(req.body?.camera || '缓慢推镜').trim();
  const mode = req.body?.mode === 'image' ? 'image' : 'video';

  if (!idea) {
    return res.status(400).json({ error: '请先输入一句画面想法' });
  }

  const framing = mode === 'image' ? '突出主体与构图' : camera;
  const prompt = `${idea}，${framing}，${style}质感，主体细节与边缘轮廓清晰稳定，层次分明的主逆光与柔和环境反射，浅景深电影级构图，细腻材质与自然动态光影，8K 商业成片画质`;
  return res.json({ prompt, source: 'template' });
});

/** 列表：公开广场 + 当前用户的个人 Skill */
router.get('/', optionalAuthMiddleware, (req: AuthRequest, res) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const data = SkillService.listForUser(req.userId, { category, q });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '加载 Skill 列表失败' });
  }
});

/** 管理员：获取全站所有 Skill（含私有/下架） */
router.get('/admin/list', authMiddleware, adminMiddleware, (req: AuthRequest, res) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const reviewStatus = typeof req.query.reviewStatus === 'string' ? req.query.reviewStatus : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    res.json({ skills: SkillService.listAllForAdmin({ category, reviewStatus, q }) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '加载全站 Skill 失败' });
  }
});

/** 管理员：审核 / 精选 / 上下架 */
router.put('/admin/:id', authMiddleware, adminMiddleware, (req: AuthRequest, res) => {
  try {
    const updated = SkillService.adminModerate(String(req.params.id), {
      reviewStatus: req.body?.reviewStatus,
      isFeatured: typeof req.body?.isFeatured === 'boolean' ? req.body.isFeatured : undefined,
      visibility: req.body?.visibility,
    });
    res.json({ skill: updated });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '操作失败' });
  }
});

/** 获取单个 Skill 详情 */
router.get('/:id', optionalAuthMiddleware, (req: AuthRequest, res) => {
  try {
    const skill = SkillService.getById(String(req.params.id));
    if (!skill) return res.status(404).json({ error: 'Skill 不存在' });
    const canView =
      (skill.visibility === 'public' && skill.reviewStatus === 'approved') ||
      (req.userId && skill.authorId === req.userId) ||
      isSuperAdmin(req.userRole);
    if (!canView) return res.status(403).json({ error: '无权查看此 Skill' });
    res.json({ skill });
  } catch (err: any) {
    res.status(500).json({ error: err.message || '读取 Skill 失败' });
  }
});

/** 新建 Skill（登录用户或管理员） */
router.post('/', authMiddleware, (req: AuthRequest, res) => {
  try {
    const skill = SkillService.create(req.userId!, req.body || {}, isSuperAdmin(req.userRole));
    res.status(201).json({ skill });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '创建 Skill 失败' });
  }
});

/** 编辑 Skill */
router.put('/:id', authMiddleware, (req: AuthRequest, res) => {
  try {
    const skill = SkillService.update(
      String(req.params.id),
      req.userId!,
      req.body || {},
      isSuperAdmin(req.userRole),
    );
    res.json({ skill });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '更新 Skill 失败' });
  }
});

/** 发布到广场 / 撤回私有 */
router.post('/:id/publish', authMiddleware, (req: AuthRequest, res) => {
  try {
    const visibility = req.body?.visibility === 'private' ? 'private' : 'public';
    const skill = SkillService.setVisibility(
      String(req.params.id),
      req.userId!,
      visibility,
      isSuperAdmin(req.userRole),
    );
    res.json({ skill });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '更新发布状态失败' });
  }
});

/** 克隆公开 Skill 到个人库 */
router.post('/:id/fork', authMiddleware, (req: AuthRequest, res) => {
  try {
    const skill = SkillService.fork(String(req.params.id), req.userId!);
    res.status(201).json({ skill });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '克隆 Skill 失败' });
  }
});

/** 记录一次使用 */
router.post('/:id/use', optionalAuthMiddleware, (req: AuthRequest, res) => {
  try {
    SkillService.incrementUsage(String(req.params.id));
    res.json({ ok: true });
  } catch {
    res.json({ ok: false });
  }
});

/** 删除 Skill */
router.delete('/:id', authMiddleware, (req: AuthRequest, res) => {
  try {
    SkillService.delete(String(req.params.id), req.userId!, isSuperAdmin(req.userRole));
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message || '删除 Skill 失败' });
  }
});

export default router;
