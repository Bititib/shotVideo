import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authMiddleware, optionalAuthMiddleware, type AuthRequest } from '../middleware/auth.js';
import { adminMiddleware, isSuperAdmin } from '../middleware/admin.js';
import { SkillService } from '../services/skillService.js';
import { sqlite } from '../db/index.js';
import { getEnabledPublicModels } from '../services/modelCatalogService.js';
import { filterUserModels } from '../services/userModelAccessService.js';
import { findActiveTextChannelsForModel } from '../services/reconstructionTextAnalysisService.js';
import { runTextCompletion } from '../services/studioSkillService.js';

const router = Router();

const enhanceLimiter = rateLimit({
  windowMs: 60_000, max: 10, standardHeaders: true, legacyHeaders: false,
  skip: (req: AuthRequest) => !req.userId,
  keyGenerator: (req: AuthRequest) => 'enhance-user-' + req.userId,
  message: { error: '润色请求过于频繁，请稍后再试' },
});

function promptModel(userId: number) {
  // Optional authentication also permits stale tokens. Only active accounts may call a model.
  const user = sqlite.prepare('SELECT tier_id,tier_expires_at FROM users WHERE id=? AND is_active=1').get(userId) as
    { tier_id: number; tier_expires_at: string | null } | undefined;
  if (!user) return;
  const tier = user.tier_expires_at && Date.parse(user.tier_expires_at) < Date.now()
    ? (sqlite.prepare("SELECT id FROM tiers WHERE name='free'").get() as {id:number} | undefined)?.id : user.tier_id;
  if (!tier) return;
  const access = sqlite.prepare('SELECT model_id FROM tier_model_access WHERE tier_id=?').pluck().all(tier) as number[];
  const allowed = filterUserModels(userId, getEnabledPublicModels('text', userId), access)
    .filter(model => {
      const caps = JSON.parse(model.capabilities);
      return !caps.includes('image_gen') && !caps.includes('video');
    });
  // Prefer Gemini when configured, without taking a caller-supplied channel or model.
  return allowed.sort((a, b) => Number(/gemini/i.test(b.modelId)) - Number(/gemini/i.test(a.modelId)))
    .find(model => findActiveTextChannelsForModel(model.modelId).length)?.modelId;
}

/** AI 提示词深度润色（优先调用已配置的分析文本模型，未配置时回退至专业导演级模板润色） */
router.post('/enhance-prompt', optionalAuthMiddleware, enhanceLimiter, async (req: AuthRequest, res) => {
  const idea = typeof req.body?.idea === 'string' ? req.body.idea.trim() : '';
  const style = typeof req.body?.style === 'string' && req.body.style.trim() || '电影大片';
  const camera = typeof req.body?.camera === 'string' && req.body.camera.trim() || '缓慢推镜';
  const mode = req.body?.mode === 'image' ? 'image' : 'video';

  if (!idea) {
    return res.status(400).json({ error: '请先输入一句画面想法' });
  }
  if (idea.length > 6000 || style.length > 200 || camera.length > 200) {
    return res.status(400).json({ error: '画面想法限 6,000 字，风格和运镜各限 200 字' });
  }

  const framing = mode === 'image' ? '突出主体与构图' : camera;
  const fallbackPrompt = `${idea}，${framing}，${style}质感；主体细节与边缘轮廓清晰稳定，层次分明的主逆光与柔和环境反射，浅景深电影级构图，细腻材质与自然动态光影，8K 商业成片画质`;

  try {
    const modelId = req.userId && promptModel(req.userId);
    if (!modelId) return res.json({ prompt: fallbackPrompt, source: 'template' });
    const systemPrompt = [
      `你是顶级商业${mode === 'image' ? '平面视觉' : '短视频与广告'}提示词导演。`,
      '请将用户的简短创意扩写成一段可直接用于 AI 生成的高质感中文提示词（80~140字），不要输出任何解释、标题或引号。',
    ].join('\n');
    const userPrompt = [
      `用户想法：${idea}`,
      `目标风格：${style}`,
      mode === 'video' ? `运镜节奏：${camera}` : '构图与光影：突出主体与高转化商业构图',
    ].join('\n');

    const { text } = await runTextCompletion({ modelId, systemPrompt, userPrompt, maxTokens: 512 });
    const cleaned = text.trim().replace(/^["「『]+|["」』]+$/g, '');
    if (cleaned.length >= 12) {
      return res.json({ prompt: cleaned, source: 'ai' });
    }
  } catch {
    // Keep the local result available without returning the provider error or retrying the request.
  }

  return res.json({ prompt: fallbackPrompt, source: 'template' });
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
