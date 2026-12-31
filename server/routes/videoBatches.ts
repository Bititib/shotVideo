import { videoForArchive } from '../services/r2VideoDelivery.js';
import { verifiedEditorPrompt } from '../../shared/editorPrompt.js';
import { isConfiguredZhiyingModel as isZhiyingVideoModel } from '../services/zhiyingModelRegistry.js';
import { getModelSpecification } from '../services/modelRoutingService.js';
import { resolveZhiyingAlias } from '../services/publicModelNameService.js';
import { RETIRED_VIDEO_MODEL_MESSAGE } from '../../shared/retiredVideoModels.js';
import { isBlockedRetiredVideoModel } from '../services/snumomReconnectedModels.js';
import type { PricingSnapshot } from '../services/pricingService.js';
import { SNUMOM_WAN_NSFW_MODEL } from '../../shared/snumomWanNsfw.js';
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { resolveBatchArchiveFile, streamVideoZip } from '../services/videoBatchArchive.js';
import { prepareVideoForDelivery, videoDeliveryExtension } from '../services/videoCompatibilityService.js';
import type { Response, NextFunction } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { tierMiddleware, type TierRequest } from '../middleware/tier.js';
import { quotaMiddleware } from '../middleware/quota.js';
import { sqlite } from '../db/index.js';
import { env } from '../config/env.js';
import { undoSeconds } from '../services/generationUndo.js';
import { batchStore, tickVideoBatches } from '../services/videoBatchService.js';
import { materializeContentMetadataAssets } from '../services/contentService.js';
import { validateVideoPrompt } from '../services/videoPromptValidation.js';
import type { VideoBatchInput } from '../../shared/videoBatch.js';
import { WX_HAIDIYUE_MULTIMODAL_MAX_IMAGES, WX_HAIDIYUE_MULTIMODAL_MODEL } from '../services/wxHaidiYueAdapter.js';

const router = Router();
// Short-lived, single-use capabilities: no account JWT in a URL or browser memory
// buffering. A browser can stream this archive straight to its download manager.
const downloadTickets = new Map<string, { expires: number; batchId: number; userId: number; files: { path: string; name: string }[] }>();
router.get('/download/:ticket', async (req, res) => {
  const ticket = downloadTickets.get(req.params.ticket);
  downloadTickets.delete(req.params.ticket);
  if (!ticket || ticket.expires < Date.now()) { res.status(410).send('下载链接已失效，请重新点击打包下载'); return; }
  const owner = sqlite.prepare('SELECT is_active FROM users WHERE id=?').get(ticket.userId) as any;
  if (!owner?.is_active) { res.status(403).end(); return; }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Disposition', `attachment; filename="batch-${ticket.batchId}.zip"`);
  try { await pipeline(Readable.from(streamVideoZip(ticket.files)), res); }
  catch (error) { console.warn('[video-batch] archive interrupted:', error); if (!res.destroyed) res.destroy(); }
});
router.use(authMiddleware);
const handle = (fn: (req: TierRequest, res: Response) => any) => (req: TierRequest, res: Response, next: NextFunction) => {
  Promise.resolve().then(() => fn(req, res)).catch(error => {
    if (res.headersSent) return next(error);
    res.status(error.status || 400).json({ error: error.message || '批量任务操作失败' });
  });
};

export function validateBatchInput(body: any): VideoBatchInput {
  if (!body || typeof body.model !== 'string' || !body.model) throw new Error('请选择视频模型');
  body = { ...body, model: resolveZhiyingAlias(body.model) };
  // Preserve typed extras through quote, durable batch settings and worker dispatch.
  // The normal /video/validate preflight checks the current model schema before reservation.
  const zhiying = isZhiyingVideoModel(body.model);
  if (zhiying) {
    const allowed = ['name','model','aspect_ratio','video_length','resolution','autoRetry','maxRetries','model_parameters','creatives','requestKey','expectedUnitCost'];
    const unsupported = Object.keys(body).find(key => !allowed.includes(key));
    if (unsupported) throw new Error('此批量入口不支持参数：' + unsupported);
  }
  const extras = body.model_parameters;
  if (extras !== undefined && (!extras || typeof extras !== 'object' || Array.isArray(extras) || Object.keys(extras).length > 48
    || Object.values(extras).some(v => !['string','number','boolean'].includes(typeof v) || typeof v === 'number' && !Number.isFinite(v)))) throw new Error('model_parameters 必须为标量参数对象');
  if (isBlockedRetiredVideoModel(sqlite, body.model)) throw Object.assign(new Error(RETIRED_VIDEO_MODEL_MESSAGE),{status:410});
  const limits = getModelSpecification(body.model)?.limits;
  if (!(limits?.ratios || ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']).includes(body.aspect_ratio)) throw new Error('请选择正确画面比例');
  if (!Number.isFinite(body.video_length) || (!limits && !Number.isInteger(body.video_length)) || body.video_length < 1 || body.video_length > (limits ? 3600 : 120)) throw new Error('视频时长必须为 1–120 秒的整数');
  if (!(limits?.resolutions || ['480p', '720p', '1080p', '2k', '4k']).includes(body.resolution)) throw new Error('请选择正确分辨率');
  if (typeof body.autoRetry !== 'boolean' || !Number.isInteger(body.maxRetries) || body.maxRetries < 0 || body.maxRetries > 3) throw new Error('自动重试最多 3 次');
  if (!Array.isArray(body.creatives) || body.creatives.length < 1 || body.creatives.length > 20) throw new Error('每个批次支持 1–20 组创意');
  const media = (value: unknown, max: number, kind: 'image' | 'video' | 'audio'): string[] => {
    if (value === undefined) return [];
    if (Array.isArray(value)) value = value.filter(v => typeof v !== 'string' || v.trim()).map(v => typeof v === 'string' ? v.trim() : v);
    const accepts = (v: unknown) => typeof v === 'string' && v.length <= 20_000_000 && (
      /^https?:\/\//i.test(v) || /^\/(?:api\/)?uploads\//.test(v)
      || ((kind === 'image' || zhiying) && v.slice(0, kind.length + 6).toLowerCase() === 'data:' + kind + '/')
      || /^\/api\/media\/[a-f0-9-]{36}$/.test(v));
    if (!Array.isArray(value) || value.length > max || !value.every(accepts)) throw new Error('素材格式或数量不正确，请使用支持的文件或可访问的素材链接');
    return value;
  };
  const creatives = body.creatives.map((c: any, index: number) => {
    if (zhiying && c) {
      const unsupported = Object.keys(c).find(key => !['prompt','editorPrompt','count','reference_images','reference_videos','audio_urls'].includes(key));
      if (unsupported) throw new Error(`创意 ${index + 1} 不支持参数：${unsupported}`);
    }
    const error = validateVideoPrompt(c?.prompt);
    if (error) throw new Error(`创意 ${index + 1}：${error}`);
    if (!Number.isInteger(c.count) || c.count < 1 || c.count > 100) throw new Error('每组生成数量需为 1–100 的整数');
    const maxImages = limits?.maxImages ?? (body.model === WX_HAIDIYUE_MULTIMODAL_MODEL ? WX_HAIDIYUE_MULTIMODAL_MAX_IMAGES : 10);
    const editorPrompt = verifiedEditorPrompt(c.editorPrompt, c.prompt);
    return { prompt: c.prompt, ...(editorPrompt && {editorPrompt}), count: c.count, reference_images: media(c.reference_images, maxImages, 'image'),
      reference_videos: media(c.reference_videos, limits?.maxVideos ?? 10, 'video'), audio_urls: media(c.audio_urls, limits?.maxAudios ?? 10, 'audio') };
  });
  if (creatives.reduce((n, c) => n + c.count, 0) > 100) throw new Error('单批次最多生成 100 条视频');
  return { name: typeof body.name === 'string' ? body.name.slice(0, 80) || '批量视频' : '批量视频',
    model: body.model, aspect_ratio: body.aspect_ratio, video_length: body.video_length, resolution: body.resolution,
    ...(extras !== undefined ? { model_parameters: { ...extras } } : {}),
    autoRetry: body.autoRetry, maxRetries: body.maxRetries, creatives };
}

const originFor = (req: TierRequest) => (process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

async function preflight(req: TierRequest, input: VideoBatchInput) {
  const model = sqlite.prepare('SELECT * FROM models WHERE model_id=? AND is_active=1').get(input.model) as any;
  if (!model || !JSON.parse(model.capabilities || '[]').includes('video')) throw new Error('该视频模型已下架或不可用');
  let unitCost = -1;
  let pricingSnapshot: PricingSnapshot | undefined;
  const { creatives, ...config } = input;
  for (let index = 0; index < creatives.length; index++) {
    const { name, autoRetry, maxRetries, ...generationConfig } = config;
    const { count, ...creative } = creatives[index];
    const payload = isZhiyingVideoModel(config.model) ? { ...generationConfig, ...creative } : { ...config, ...creatives[index] };
    const response = await fetch(`http://127.0.0.1:${env.PORT}/api/video/validate`, {
      method: 'POST', headers: { Authorization: req.headers.authorization!, 'Content-Type': 'application/json',
        Host: new URL(originFor(req)).host, 'X-Forwarded-Proto': new URL(originFor(req)).protocol.slice(0, -1) },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(120000),
    });
    const result: any = await response.json();
    if (!response.ok) throw new Error(`创意 ${index + 1}：${result.error || '参数校验失败'}`);
    if (!Number.isFinite(result.unitCost) || result.unitCost < 0) throw new Error('费用配置异常');
    if (unitCost >= 0 && unitCost !== result.unitCost) throw new Error(input.model === SNUMOM_WAN_NSFW_MODEL ? '不同创意的参考视频时长导致单条费用不同，请分批提交，本次未扣费' : '价格正在调整，请重新预估');
    unitCost = result.unitCost;
    pricingSnapshot = result.pricingSnapshot;
    // Store preflight's published images before reservation, not temporary URLs.
    if (Array.isArray(result.reference_images)) {
      if (result.reference_images.length !== creatives[index].reference_images.length
        || result.reference_images.some((value: unknown) => typeof value !== 'string')) throw new Error('参考图片校验结果不完整');
      creatives[index].reference_images = result.reference_images;
    }
  }
  const total = input.creatives.reduce((n, c) => n + c.count, 0);
  return { unitCost, total, totalCost: Math.round(unitCost * total * 1e6) / 1e6, pricingSnapshot };
}

router.post('/quote', tierMiddleware('video'), quotaMiddleware, handle(async (req, res) => {
  const { pricingSnapshot: _snapshot, ...quote } = await preflight(req, validateBatchInput(req.body));
  res.json(quote);
}));
router.post('/', tierMiddleware('video'), quotaMiddleware, handle(async (req, res) => {
  const key = req.body?.requestKey;
  if (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key)) throw new Error('缺少有效的提交标识，请刷新页面');
  const old = batchStore.existing(req.userId!, key);
  if (old) return res.json(batchStore.detail(old.id, req.userId!));
  const input = validateBatchInput(req.body);
  const quote = await preflight(req, input);
  if (req.body.expectedUnitCost !== quote.unitCost) throw new Error('价格已变化，请重新预估并确认费用');
  const active = sqlite.prepare("SELECT count(*) AS n FROM video_batch_items WHERE user_id=? AND billing_state='reserved'").get(req.userId!) as any;
  if (active.n + quote.total > 200) throw new Error('您尚有较多未完成任务，请等待现有批次完成（最多 200 条）');
  // Store each creative's assets once instead of duplicating base64 for 100 tasks.
  input.creatives = input.creatives.map(c => ({ ...c, ...materializeContentMetadataAssets(c, { publicBaseUrl: originFor(req), ownerId:req.userId }).metadata }));
  const delay=undoSeconds();
  const id = batchStore.create(req.userId!, key, input, quote.unitCost, originFor(req), quote.pricingSnapshot, delay);
  res.json(batchStore.detail(id, req.userId!));
  if(delay)setTimeout(tickVideoBatches,delay*1000).unref();
  else tickVideoBatches();
}));
router.get('/', handle((req, res) => {
  res.json(sqlite.prepare(`SELECT id,name,model,total,created_at FROM video_batches WHERE user_id=? ORDER BY id DESC LIMIT 100`).all(req.userId!));
}));
router.get('/:id', handle((req, res) => { res.json(batchStore.detail(Number(req.params.id), req.userId!)); }));
router.post('/:id/items/:item/cancel',handle((req,res)=>{
  const id = Number(req.params.id), item = Number(req.params.item);
  batchStore.control(id, req.userId!, 'cancel-' + item, req.body?.requestKey, () =>
    batchStore.cancelItem(id, item, req.userId!, req.body?.expectedItem));
  res.json(batchStore.detail(Number(req.params.id),req.userId!));
}));
router.post('/:id/cancel-pending', handle((req, res) => {
  const id = Number(req.params.id);
  batchStore.control(id, req.userId!, 'cancel-pending', req.body?.requestKey, () =>
    batchStore.cancelPending(id, req.userId!, req.body?.expectedPending));
  res.json(batchStore.detail(Number(req.params.id), req.userId!));
}));
router.post('/:id/stop-retries', handle((req, res) => {
  const id = Number(req.params.id);
  batchStore.control(id, req.userId!, 'stop-retries', req.body?.requestKey, () =>
    batchStore.stopRetries(id, req.userId!));
  res.json(batchStore.detail(Number(req.params.id), req.userId!));
}));
router.post('/:id/retry-failed', tierMiddleware('video'), quotaMiddleware, handle(async (req, res) => {
  const key = req.body?.requestKey;
  if (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key)) throw new Error('缺少有效操作标识');
  const batchId = Number(req.params.id);
  const batch = batchStore.batch(batchId, req.userId!);
  const previous = sqlite.prepare('SELECT batch_id FROM video_batch_commands WHERE user_id=? AND request_key=?').get(req.userId!, key) as any;
  if (previous) {
    if (previous.batch_id !== batchId) throw new Error('操作标识已用于其他批次');
    return res.json(batchStore.detail(batchId, req.userId!));
  }
  // For older clients, at least pin the list before any asynchronous HM preflight.
  const initial = batchStore.detail(batchId, req.userId!).items.filter(i => i.status === 'failed' && i.billing_state === 'refunded');
  const expected = req.body?.expectedRetry ?? {
    items: initial.map(({ id, attempts }) => ({ id, attempts })),
    amount: Math.round(initial.reduce((sum, i) => sum + i.unit_cost, 0) * 1e6) / 1e6,
  };
  const input = JSON.parse(batch.payload) as VideoBatchInput;
  const model = sqlite.prepare('SELECT * FROM models WHERE model_id=?').get(input.model) as any;
  const spec = getModelSpecification(input.model);
  const hasHm = model?.provider === 'hmstudio' || spec?.routes.some(route =>
    (sqlite.prepare('SELECT type FROM channels WHERE id=?').get(route.channelId) as any)?.type === 'hmstudio');
  let prepared: { expectedPayload: string; images: Record<number, string[]> } | undefined;
  if (hasHm) {
    const failed = sqlite.prepare("SELECT DISTINCT creative_index FROM video_batch_items WHERE batch_id=? AND status='failed' AND billing_state='refunded'").all(batchId) as { creative_index: number }[];
    if (failed.length) {
      const selected = { ...input, creatives: failed.map(item => ({ ...input.creatives[item.creative_index] })) };
      await preflight(req, selected);
      prepared = { expectedPayload: batch.payload, images: Object.fromEntries(failed.map((item, index) => [item.creative_index, selected.creatives[index].reference_images])) };
    }
  }
  const delay=undoSeconds();
  batchStore.retryFailed(batchId, req.userId!, key, prepared, delay, expected);
  res.json(batchStore.detail(Number(req.params.id), req.userId!));
  if(delay)setTimeout(tickVideoBatches,delay*1000).unref();
  else tickVideoBatches();
}));
router.post('/:id/download', handle(async (req, res) => {
  const detail = batchStore.detail(Number(req.params.id), req.userId!);
  const completed = detail.items.filter(i => i.status === 'completed' && i.result_url);
  if (!completed.length) throw new Error('暂无已成功的视频');
  let totalBytes = 0;
  const files: { path: string; name: string }[] = [];
  for (const i of completed) {
    let file: string;
    try { file = await videoForArchive(i.result_url, path.resolve('data/uploads')); }
    catch { throw new Error(`视频 #${i.content_id} 缓存已过期或尚未本地保存，请先在资产管理中心恢复后下载`); }
    totalBytes += fs.statSync(file).size;
    files.push({ path: file, name: `creative-${i.creative_index + 1}-video-${i.ordinal}${videoDeliveryExtension(file)}` });
  }
  if (totalBytes > 3 * 1024 ** 3) throw new Error('视频合计超过 3 GB，请分批单独下载');
  for (const [key, value] of downloadTickets) if (value.expires < Date.now() || value.userId === req.userId) downloadTickets.delete(key);
  const key = randomBytes(32).toString('hex');
  downloadTickets.set(key, { expires: Date.now() + 60000, userId: req.userId!, batchId: detail.id, files });
  res.json({ url: `/api/video-batches/download/${key}` });
}));
export default router;
