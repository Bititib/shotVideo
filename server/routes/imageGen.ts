import { publicGenerationError, publicGenerationEvent } from '../../shared/generationMessages.js';
import { generationErrorResponse } from '../middleware/generationErrorResponse.js';
import { startSseHeartbeat } from '../services/sseHeartbeat.js';
import { imageGenerationTimeout } from '../services/imageGenerationTimeout.js';
import { canonicalZonghengModelId } from '../../shared/zonghengVideo.js';
import { legacyImageReferenceLimit } from '../../shared/imageCapabilities.js';
import { isZonghengChannel, ZonghengSubmissionError, buildZonghengImagePayload, validateZonghengImageReferences, zonghengImageSize } from '../services/zonghengAdapter.js';
import { generateZonghengImages } from '../services/zonghengImageService.js';
import { handleSpecificationGeneration } from '../services/specificationGenerationService.js';
import { getModelSpecification, specificationAvailability } from '../services/modelRoutingService.js';
import { issueUploadUrl, registerUpload, ownsUpload, uploadPath } from '../services/uploadAccess.js';
import { holdGeneration, isUndoRecovery, resumeHeld, waitForUndo } from '../services/generationUndo.js';
import { reserveUserCharge } from '../services/billingReservation.js';
import { canvasRequestMiddleware, recordCanvasEvent } from '../middleware/canvasRequest.js';
import { getEnabledPublicModels } from '../services/modelCatalogService.js';
import { Router, Request, Response } from 'express';
import { authMiddleware, optionalAuthMiddleware, type AuthRequest } from '../middleware/auth.js';
import { userModelMiddleware } from '../middleware/userModel.js';
import { filterUserModels } from '../services/userModelAccessService.js';
import { tierMiddleware, TierRequest } from '../middleware/tier.js';
import { quotaMiddleware, logUsage } from '../middleware/quota.js';
import { PricingService } from '../services/pricingService.js';
import { imageResponseEvidence } from '../services/imageTaskMetadataService.js';
import { ChannelService } from '../services/channelService.js';
import { BalanceService } from '../services/balanceService.js';
import { ContentService } from '../services/contentService.js';
import { env } from '../config/env.js';
import { db, sqlite } from '../db/index.js';
import { contents, models } from '../db/schema.js';
import { eq, like, and } from 'drizzle-orm';
import fs from 'fs';
import path from 'path';
import {
  generateSiYueTianImage,
  isSiYueTianImageChannel,
  isSiYueTianImageModel,
  SI_YUE_TIAN_IMAGE_CONTENT_BASE_URL,
} from '../services/siYueTianImageAdapter.js';
import {
  generateMingFeiImage,
  isMingFeiImageChannel,
  isMingFeiImageModel,
  MINGFEI_IMAGE_MODEL,
  normalizeMingFeiResolution,
} from '../services/mingFeiImageAdapter.js';

const router = Router();
router.use('/generate', generationErrorResponse);

/**
 * 将 base64 数据转换并存储为本地静态文件，返回可外网访问的公网 URL
 */
function convertBase64ToPublicUrl(dataUrl: string, prefix: string, req: Request, strict = false): string {
  if (!dataUrl) return '';
  if (uploadPath(dataUrl)) return issueUploadUrl(dataUrl, process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`);
  if (dataUrl.startsWith('http://') || dataUrl.startsWith('https://')) {
    return dataUrl;
  }

  try {
    const matches = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!matches) return dataUrl;

    const mimeType = matches[1];
    const base64Data = matches[2];
    const buffer = Buffer.from(base64Data, 'base64');

    // 获取后缀名
    let ext = mimeType.split('/')[1] || 'jpg';
    if (mimeType === 'audio/mpeg') {
      ext = 'mp3';
    } else if (mimeType.includes('wav')) {
      ext = 'wav';
    }
    const filename = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;
    const destPath = path.join(process.cwd(), 'data/uploads', filename);

    // 确保 uploads 目录存在
    const dir = path.dirname(destPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(destPath, buffer);
    // Generated outputs need durable storage paths, not temporary reference grants.
    if (strict) return registerUpload(`/uploads/${filename}`);

    // 优先使用环境变量配置的公网基准 URL
    const baseUrl = process.env.BACKEND_URL || `${req.headers?.['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    return issueUploadUrl(`${baseUrl.replace(/\/+$/, '')}/uploads/${filename}`);
  } catch (err: any) {
    console.error('[imageGen] convertBase64ToPublicUrl 失败:', err.message);
    if (strict) throw err;
    return dataUrl;
  }
}

const RATIO_TO_SIZE: Record<string, string> = {
  '16:9': '1280x720',
  '9:16': '720x1280',
  '1:1': '1024x1024',
  '4:3': '1024x768',
  '3:4': '768x1024',
  '3:2': '1080x720',
  '2:3': '720x1080',
  '21:9': '1680x720',
};

const DEFAULT_IMAGE_MODELS = [
  { id: 'gpt-image-2', name: 'gpt-image-2 · Pidoi 原生 4K', description: 'Pidoi 原生 4K 文生图/图生图', icon: '🤖' },
  { id: 'gpt-image-2-siyuetian', name: 'gpt-image-2 · 四月天', description: '四月天 GPT Image 2 异步文生图/图生图', icon: '🤖' },
  { id: MINGFEI_IMAGE_MODEL, name: 'gpt-image-2 · MingFei', description: 'MingFei GPT Image 2 异步文生图/图生图', icon: '🤖' },
  { id: 'gpt-image-2.5-flare', name: 'gpt-image-2.5-flare', description: 'OpenAI GPT Image 2.5 Flare 快速通用图像（异步）', icon: '🤖' },
  { id: 'gpt-image-2.5-sunburst', name: 'gpt-image-2.5-sunburst', description: 'OpenAI GPT Image 2.5 Sunburst 高质量图像（异步）', icon: '🤖' },
  { id: 'nano-banana-2', name: 'nano-banana-2', description: 'Google Gemini 3.1 Flash 图像（异步）', icon: '🍌' },
  { id: 'nano-banana-2.1', name: 'nano-banana-2.1', description: 'Google Nano Banana 2.1 图像（四月天，异步）', icon: '🍌' },
  { id: 'nano-banana-2-lite', name: 'nano-banana-2-lite', description: 'Google Gemini 3.1 Flash Lite 轻量图像（异步）', icon: '🍌' },
  { id: 'nano-banana-pro', name: 'nano-banana-pro', description: 'Google Gemini 3 Pro 高级图像（异步）', icon: '🍌' },
  { id: 'gemini-3.1-flash-image-preview', name: '🍌 nabanana flash', description: '2k高清画质，极速生成', icon: '☄️' },
  { id: 'gemini-3-pro-image-preview', name: '🍌 nabanana pro', description: '2k高清画质，极致细节', icon: '🪐' },
];

export function storedImageUrls(record: { resultUrl?: string | null; metadata?: unknown }): string[] {
  const urls = new Set<string>();
  if (record.resultUrl) urls.add(String(record.resultUrl));
  let metadata: Record<string, any> = {};
  try {
    metadata = typeof record.metadata === 'string'
      ? JSON.parse(record.metadata || '{}')
      : ((record.metadata && typeof record.metadata === 'object') ? record.metadata as Record<string, any> : {});
  } catch { /* ignore malformed legacy metadata */ }
  if (Array.isArray(metadata.imageUrls)) {
    metadata.imageUrls.filter((url: unknown) => typeof url === 'string' && url).forEach((url: string) => urls.add(url));
  }
  if (typeof metadata.imageUrl === 'string' && metadata.imageUrl) urls.add(metadata.imageUrl);
  return [...urls];
}

function publicBaseUrl(req: Request): string {
  return (process.env.BACKEND_URL || `${req.headers?.['x-forwarded-proto'] || req.protocol}://${req.get('host')}`)
    .replace(/\/+$/, '');
}

function imageExtension(contentType: string, sourceUrl: string): string {
  const normalized = contentType.toLowerCase().split(';')[0].trim();
  const byMime: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
  };
  if (byMime[normalized]) return byMime[normalized];
  try {
    const ext = path.extname(new URL(sourceUrl).pathname).slice(1).toLowerCase();
    if (/^(png|jpe?g|webp|gif|avif)$/.test(ext)) return ext === 'jpeg' ? 'jpg' : ext;
  } catch { /* data URLs and relative URLs may not parse */ }
  return 'png';
}

function detectedImageExtension(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'gif';
  if (buffer.length >= 12 && ['avif', 'avis'].includes(buffer.subarray(8, 12).toString('ascii'))) return 'avif';
  return null;
}

export async function localizeGeneratedImage(
  sourceUrl: string,
  prefix: string,
  req: Request,
  channel?: { baseUrl?: string; apiKey?: string; type?: string },
  options?: { relative?: boolean },
): Promise<string> {
  if (!sourceUrl) throw new Error('上游未返回图片 URL');
  const siteBase = publicBaseUrl(req);
  if (sourceUrl.startsWith('data:')) {
    const publicUrl = convertBase64ToPublicUrl(sourceUrl, prefix, req, true);
    const pathname = new URL(publicUrl, siteBase).pathname;
    return options?.relative ? pathname.replace(/^\/uploads\//, '/api/uploads/') : `${siteBase}${pathname}`;
  }
  if (sourceUrl.startsWith('/api/uploads/')) {
    return options?.relative ? sourceUrl : `${siteBase}${sourceUrl.replace(/^\/api/, '')}`;
  }
  if (sourceUrl.startsWith('/uploads/')) {
    return options?.relative ? sourceUrl.replace(/^\/uploads\//, '/api/uploads/') : `${siteBase}${sourceUrl}`;
  }
  try {
    const existing = new URL(sourceUrl);
    if ((existing.pathname.startsWith('/uploads/') || existing.pathname.startsWith('/api/uploads/'))
      && existing.origin === new URL(siteBase).origin) {
      const pathname = existing.pathname.replace(/^\/api\/uploads\//, '/uploads/');
      return options?.relative ? pathname.replace(/^\/uploads\//, '/api/uploads/') : `${siteBase}${pathname}`;
    }
  } catch { /* resolve relative upstream URLs below */ }

  const absoluteSource = new URL(sourceUrl, channel?.baseUrl || siteBase);
  if (!['http:', 'https:'].includes(absoluteSource.protocol)) throw new Error('不支持的图片 URL 协议');
  const headers: Record<string, string> = {};
  if (channel?.apiKey && channel.baseUrl && channel.type !== 'muye' && channel.type !== 'image2pro' && !isPidoiImageChannel(channel)) {
    try {
      const channelOrigin = new URL(channel.baseUrl).origin;
      const authorizedOrigins = new Set([channelOrigin]);
      if (isSiYueTianImageChannel(channel)) {
        authorizedOrigins.add(new URL(SI_YUE_TIAN_IMAGE_CONTENT_BASE_URL).origin);
      }
      if (authorizedOrigins.has(absoluteSource.origin)) {
        headers.Authorization = `Bearer ${channel.apiKey}`;
      }
    } catch { /* signed CDN URLs generally require no channel header */ }
  }

  const response = await fetch(absoluteSource, {
    headers,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`下载上游图片失败 (HTTP ${response.status})`);
  const contentType = response.headers.get('content-type') || 'application/octet-stream';
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) throw new Error('上游图片内容为空');
  const detectedExtension = detectedImageExtension(buffer);
  if (!detectedExtension) {
    const preview = buffer.subarray(0, 80).toString('utf8').replace(/\s+/g, ' ').trim();
    throw new Error(`上游返回的不是有效图片 (Content-Type: ${contentType}${preview ? `, 内容: ${preview.slice(0, 60)}` : ''})`);
  }

  const ext = detectedExtension || imageExtension(contentType, absoluteSource.toString());
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const uploadDir = path.join(process.cwd(), 'data/uploads');
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  await fs.promises.writeFile(path.join(uploadDir, filename), buffer);
  const localUrl = registerUpload(`/uploads/${filename}`);
  return options?.relative ? localUrl.replace(/^\/uploads\//, '/api/uploads/') : `${siteBase}${localUrl}`;
}

/** Authenticated download proxy so cross-origin image URLs are saved instead of opened. */
router.get('/download', authMiddleware, async (req: TierRequest, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl) return res.status(400).json({ error: 'Missing url parameter' });

  const ownedRecords = db.select({
    resultUrl: contents.resultUrl,
    metadata: contents.metadata,
    modelId: contents.modelId,
  }).from(contents).where(and(
    eq(contents.userId, req.userId!),
    eq(contents.type, 'image'),
  )).all();
  const ownedRecord = ownedRecords.find(record => storedImageUrls(record).includes(rawUrl));
  if (!ownedRecord) return res.status(403).json({ error: 'Image does not belong to the current user' });

  try {
    const requestUrl = new URL(rawUrl, `${req.protocol}://${req.get('host')}`);
    if (!['http:', 'https:'].includes(requestUrl.protocol)) {
      return res.status(400).json({ error: 'Unsupported image URL protocol' });
    }

    const headers: Record<string, string> = {};
    const channel = ownedRecord.modelId ? ChannelService.findChannelForModel(ownedRecord.modelId) : null;
    if (channel?.apiKey && channel.type !== 'muye' && channel.type !== 'image2pro') {
      try {
        if (new URL(channel.baseUrl).origin === requestUrl.origin) {
          headers.Authorization = `Bearer ${channel.apiKey}`;
        }
      } catch { /* public signed URLs do not require the channel key */ }
    }

    const upstream = await fetch(uploadPath(rawUrl) ? issueUploadUrl(rawUrl,publicBaseUrl(req)) : requestUrl, {
      headers,
      signal: AbortSignal.timeout(60_000),
    });
    if (!upstream.ok) throw new Error(`Image source returned HTTP ${upstream.status}`);

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const requestedName = typeof req.query.filename === 'string' ? req.query.filename : 'generated-image.png';
    const filename = path.basename(requestedName).replace(/[^\w.\-\u4e00-\u9fff]/g, '_') || 'generated-image.png';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="generated-image"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const reader = upstream.body?.getReader();
    if (!reader) throw new Error('Image source returned an empty body');
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } finally {
      reader.releaseLock();
    }
    return res.end();
  } catch (error: any) {
    console.error('[imageGen/download] failed:', error.message);
    if (!res.headersSent) return res.status(502).json({ error: `Image download failed: ${error.message}` });
    return res.end();
  }
});

/** 查找支持指定图片模型的渠道 */
function findImageChannel(modelId: string) {
  // HM Studio currently exposes video generation only. Never select an HM
  // channel for an image model even if an administrator accidentally adds an
  // overlapping model id to its supported-model list.
  const candidates = ChannelService.findChannelsForModel(modelId)
    .filter(candidate => candidate.type !== 'hmstudio');
  const pidoiImageChannel = modelId === 'gpt-image-2'
    ? candidates.find(candidate => (
      /pidoi/i.test(candidate.name || '')
      || /pidoi\.com/i.test(candidate.baseUrl || '')
    ))
    : null;
  const channel = (isMingFeiImageModel(modelId)
    ? candidates.find(candidate => isMingFeiImageChannel(candidate))
    : isSiYueTianImageModel(modelId)
    ? candidates.find(candidate => isSiYueTianImageChannel(candidate, modelId))
    : pidoiImageChannel) || candidates[0];
  if (channel) return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    baseUrl: channel.baseUrl,
    apiKey: channel.apiKey,
    timeout: channel.timeout,
    modelMapping: channel.modelMapping,
  };
  return null;
}

/** GET /api/image-gen/models — 可用的图片模型列表（公开，不需要登录） */
router.get('/models', optionalAuthMiddleware, (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', req.userId ? 'private, no-store' : 'no-cache');
  const sourceModels = filterUserModels(req.userId, getEnabledPublicModels('image'))
    .map(m => ({ id: m.modelId, name: m.displayName }));

  const publicPricing = new Map(
    PricingService.getPublicPricingForModels(sourceModels.map(model => model.id), req.userId ?? null)
      .map(pricing => [pricing.model, pricing]),
  );

  const result = sourceModels.map(m => {
    const preset = DEFAULT_IMAGE_MODELS.find(d => d.id === m.id);
    const pricing = publicPricing.get(m.id);
    const rate = pricing?.unit_price ?? PricingService.calculateCost(m.id, 0, 0);
    return {
      id: m.id,
      name: m.name || preset?.name || m.id,
      description: getModelSpecification(m.id)?.imageFamily ? '输出 ' + getModelSpecification(m.id)!.limits.resolutions[0] + '；按参考图数量匹配可用线路' : preset?.description || 'AI 图片生成服务',
      routingLimits: getModelSpecification(m.id)?.limits,
      maxReferenceImages: getModelSpecification(m.id)?.limits.maxImages ?? legacyImageReferenceLimit(m.id),
      ...(getModelSpecification(m.id) ? specificationAvailability(getModelSpecification(m.id)!) : { available: findImageChannel(m.id) !== null }),
      rate,
      resolutionPrices: pricing?.resolution_prices || {},
    };
  });

  res.json(result);
});

/** POST /api/image-gen/generate — 图片生成（支持多图 + 参考图） */
router.post('/generate', authMiddleware, canvasRequestMiddleware, tierMiddleware('generate_image'), userModelMiddleware('gpt-image-2'), quotaMiddleware, async (req: TierRequest, res: Response) => {
  if (await handleSpecificationGeneration(req, res, 'image')) return;
  if (typeof req.body?.model === 'string') req.body.model = canonicalZonghengModelId(req.body.model);
  const {
    prompt,
    model = 'gpt-image-2',
    aspect_ratio = '1:1',
    resolution = '2K',
    n = 1,                       // 生成数量 1~4
    reference_images = [],       // base64 数据 URL 数组
    quality,
    output_format,
    background,
    output_compression,
  } = req.body;

  if (!prompt?.trim()) {
    return res.status(400).json({ error: '请输入图片描述' });
  }

  const count = Number(n);
  if (!Number.isInteger(count) || count < 1 || count > 4) return res.status(400).json({error:'生成数量必须为 1 到 4 的整数'});

  const channel = findImageChannel(model);
  if (!channel) {
    return res.status(503).json({ error: '未配置图片生成渠道。请在管理后台添加渠道。' });
  }

  if (!Array.isArray(reference_images) || !reference_images.every(image => typeof image === 'string' && image.trim())) {
    return res.status(400).json({ error: '参考图必须是有效的图片数组' });
  }
  const maxReferenceImages = isZonghengChannel(channel) ? 0 : legacyImageReferenceLimit(model);
  if (reference_images.length > maxReferenceImages) {
    return res.status(400).json({ error: maxReferenceImages === 0
      ? '当前模型不支持图生图，请选择支持参考图的模型'
      : `当前模型最多支持 ${maxReferenceImages} 张参考图，请减少图片后重试` });
  }

  if (isZonghengChannel(channel)) {
    try {
      validateZonghengImageReferences(req.body);
      buildZonghengImagePayload({ model: channel.modelMapping?.[model] || model, prompt, n: count,
        size: req.body.size || zonghengImageSize(aspect_ratio, resolution), aspectRatio: aspect_ratio, quality, referenceImages: reference_images });
      if (PricingService.quote(model, {count:1,resolution}, false, req.userId).billingType !== 'per_call') throw new Error('请先配置模型价格');
    } catch (e: any) { return res.status(400).json({ error: e.message }); }
  }
  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const stopHeartbeat = startSseHeartbeat(res);

  const sendEvent = (data: Record<string, any>) => {
    if (data.type === 'image_error') {
      const errors = { ...(persistedMetadata.imageErrors || {}), [data.index ?? 0]: data.message };
      persistJob({ imageErrors: errors, failureReason: Object.values(errors).join('；'),
        failedIndexes: Object.keys(errors).map(Number) });
    }
    recordCanvasEvent(req, data);
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(publicGenerationEvent(data))}\n\n`);
  };
  const finishStream = () => {
    stopHeartbeat();
    if (res.writableEnded || res.destroyed) return;
    res.write('data: [DONE]\n\n');
    res.end();
  };

  const size = RATIO_TO_SIZE[aspect_ratio] || '1024x1024';
  const baseUrl = channel.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (channel.apiKey) headers['Authorization'] = `Bearer ${channel.apiKey}`;
  // Pidoi gpt-image-2 uses quality to select its output tier: low=1K,
  // high=native 4K. Default to the advertised native 4K tier when an older
  // client does not send the field. Siyuetian has a separate public model ID.
  const effectiveQuality = model === 'gpt-image-2'
    ? (quality === 'low' ? 'low' : 'high')
    : quality;

  // 判断是否有参考图
  const hasRef = Array.isArray(reference_images) && reference_images.length > 0;

  const startTime = Date.now();

  // 预估费用并检查余额
  const billingResolution = isMingFeiImageModel(model) ? normalizeMingFeiResolution(resolution) : String(resolution || '');
  const pricingQuote = PricingService.quote(model, { resolution: billingResolution, count }, false, req.userId);
  const estimatedCost = Math.round(pricingQuote.cost * 1_000_000) / 1_000_000;
  const { sufficient, balance: currentBalance } = BalanceService.checkBalance(req.userId!, estimatedCost);
  if (!sufficient && !isUndoRecovery(req)) {
    sendEvent({ type: 'error', message: `余额不足，预估费用 ¥${estimatedCost.toFixed(2)}，当前余额 ¥${currentBalance.toFixed(2)}` });
    finishStream();
    return;
  }

  const persistedMetadata: Record<string, any> = {
    pricingSnapshot: pricingQuote.pricingSnapshot,
    aspect_ratio,
    aspectRatio: aspect_ratio,
    resolution,
    count,
    imageUrls: [],
    upstreamImageUrls: [],
    progresses: new Array(count).fill(0),
    channelId: channel.id,
    channelName: channel.name,
    actualChannel: isMingFeiImageChannel(channel)
      ? 'mingfei'
      : isSiYueTianImageChannel(channel, model) ? 'siyuetian' : channel.type,
    upstreamModel: channel.modelMapping?.[model] || model,
    requestTimeoutMs: imageGenerationTimeout(channel),
    upstreamResponses: !isMingFeiImageChannel(channel) && !isSiYueTianImageChannel(channel, model) && (hasRef || model.startsWith('gpt-image'))
      ? Array.from({ length: count }, () => ({ id: '', state: 'awaiting_response' })) : [],
    upstreamTaskId: '',
    taskId: '',
    upstreamTaskIds: [],
    progressText: '图片任务已提交，正在生成',
  };
  let contentId:number;
  let reservation:ReturnType<typeof reserveUserCharge>;
  try {
    reservation=sqlite.transaction(()=>{
      const resumed=resumeHeld(req,'image',req.userId!,model,estimatedCost);
      if(resumed){
        contentId=resumed.id;
        Object.assign(persistedMetadata,resumed.metadata);
        return resumed.charge;
      }
      contentId=ContentService.save({
        userId: req.userId!,
        orgId: req.orgId || null,
        type: 'image',
        title: (prompt as string).slice(0, 200),
        inputText: (prompt as string).slice(0, 500),
        modelId: model,
        metadata: persistedMetadata,
        status: 'processing',
      });
      const charge = reserveUserCharge(req.userId!, estimatedCost, 'generate_image', {contentId, model, pricingSnapshot: pricingQuote.pricingSnapshot});
      Object.assign(persistedMetadata, { billingReservationId: charge.id, billingStatus: 'reserved', reservedCost: estimatedCost, billingBalanceSource: charge.receipt.source, billingOrgId: charge.receipt.orgId });
      db.update(contents).set({cost: estimatedCost, metadata: JSON.stringify(persistedMetadata)}).where(eq(contents.id, contentId)).run();
      holdGeneration(req,contentId,'image');
      return charge;
    })();
  } catch (error: any) {
    sendEvent({type:'error',message:publicGenerationError(error.message)}); finishStream(); return;
  }
  if(!await waitForUndo(req,contentId,sendEvent)){finishStream();return}
  sendEvent({ type: 'status', message: '图片任务已提交，正在后台生成...', contentId, total: count });

  const persistJob = (patch: Record<string, any>, status = 'processing') => {
    Object.assign(persistedMetadata, patch);
    db.update(contents).set({
      status,
      metadata: JSON.stringify(persistedMetadata),
    }).where(eq(contents.id, contentId)).run();
  };
  const captureResponse = (index: number, response?: { headers: Headers; status: number }, payload?: unknown,
    stage: 'headers_received' | 'response_without_id' | 'response_unreadable' = 'headers_received') => {
    const entries = [...persistedMetadata.upstreamResponses];
    const evidence = response ? imageResponseEvidence(payload, response.headers, response.status, stage)
      : { ...entries[index], state: entries[index]?.id ? 'captured' : entries[index]?.httpStatus ? 'response_unreadable' : 'no_response' };
    const taskEvidence = isPidoiImageChannel(channel) ? pidoiTaskEvidence(payload) : undefined;
    if (taskEvidence) Object.assign(evidence, { id: taskEvidence.taskId, pollPath: taskEvidence.pollPath, state: 'captured' });
    entries[index] = evidence;
    const ids = entries.map(entry => entry.id).filter(Boolean);
    persistJob({ upstreamResponses: entries, upstreamTaskIds: ids, upstreamTaskId: ids[0] || '', taskId: ids[0] || '' });
    return evidence.id || '';
  };
  const persistFailure = (message: string) => { reservation.cancel(); db.update(contents).set({cost:0}).where(eq(contents.id,contentId)).run(); persistJob({
    progressText: message,
    failureReason: message,
    failedAt: new Date().toISOString(), billingStatus: 'refunded', refundAmount: estimatedCost, requiresReview: false,
  }, 'failed'); };

  /** 生成完成后统一计费 + 保存内容 */
  const billUsage = (actualCount: number, imageUrls?: string[], extraMetadata: Record<string, any> = {}) => {
    const duration = Date.now() - startTime;
    for (let i = 0; i < actualCount; i++) {
      logUsage(req.userId!, 'generate_image', undefined, duration);
    }
    const unitCost = estimatedCost / count;
    const totalCost = Math.min(estimatedCost, Math.round(unitCost * actualCount * 1_000_000) / 1_000_000);
    reservation.settle(totalCost);
    if (totalCost > 0) {
      const remaining = reservation.receipt.source === 'org' ? BalanceService.getOrgBalance(reservation.receipt.orgId!) : BalanceService.getBalance(req.userId!);
      sendEvent({ type: 'billing', cost: totalCost, count: actualCount, unitCost, remainingBalance: remaining ?? 0 });
    }
    Object.assign(persistedMetadata, { billingStatus: totalCost ? 'settled' : 'refunded', refundAmount: Math.max(0,estimatedCost-totalCost) });
    // 完成持久化任务；即使浏览器刷新，结果也会保留在内容库。
    try {
      Object.assign(persistedMetadata, {
        imageUrls: imageUrls || [],
        progresses: new Array(count).fill(actualCount > 0 ? 100 : 0),
        progressText: actualCount > 0 ? '图片生成完成' : '图片生成失败',
        durationMs: duration,
        completedAt: actualCount > 0 ? new Date().toISOString() : undefined,
        failedAt: actualCount > 0 ? undefined : new Date().toISOString(),
        ...extraMetadata,
      });
      db.update(contents).set({
        resultUrl: imageUrls?.[0] || undefined,
        cost: totalCost,
        metadata: JSON.stringify(persistedMetadata),
        status: actualCount > 0 ? 'completed' : 'failed',
      }).where(eq(contents.id, contentId)).run();
    } catch (e) { console.error('[content] 图片保存失败:', e); }
  };

  try {
    if (isPidoiImageChannel(channel)) {
      const diagnostic: ImageRequestContext = { stage: 'submit', contentId, channelId: channel.id };
      const requestMode = pidoiImageRequestMode();
      pidoiImageActive.add(contentId);
      persistJob({ imageProtocol: 'pidoi-async-v1', pidoiRequestMode: requestMode, asyncStartedAt: Date.now(), pidoiImageJobs: [], publicBaseUrl: process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}` });
      sendEvent({ type: 'status', contentId, background: true, message: '图片任务已保存，正在后台生成', total: count });
      finishStream();
      // Keep the website async even when this channel only exposes OpenAI's
      // synchronous compatibility endpoint. Database polling drives the browser.
      void (async () => {
      try {
        const images = (reference_images || []).map((source: string) => convertBase64ToPublicUrl(source, 'pidoi_ref', req));
        for (let index = 0; index < count; index++) {
          Object.assign(diagnostic, { stage: 'submit', index, taskId: undefined });
          const task = await submitPidoiImage(channel, { model: persistedMetadata.upstreamModel, prompt, n: 1,
            size, resolution, aspect_ratio, quality: effectiveQuality, images, response_format: 'url',
            output_format, background }, fetch, {
              referenceImages: reference_images,
              mode: requestMode,
              onResponse: (response, payload) => captureResponse(index, response, payload, 'response_without_id'),
              onCompatibility: () => persistJob({ pidoiSubmissionProtocol: 'openai-compatible', progressText: '图片正在后台生成，请稍候' }),
              onFallback: state => {
                const fallbacks = { ...(persistedMetadata.pidoiFallbacks || {}) };
                if (state.status === 'submitting' && fallbacks[index]) throw new Error('备用已执行，请核对原任务');
                fallbacks[index] = { ...fallbacks[index], ...state, updatedAt: new Date().toISOString() };
                persistJob({ pidoiFallbacks: fallbacks, progressText: state.status === 'submitting'
                  ? '同步接口不可用，正在使用异步备用' : '异步备用结果已记录' });
              },
            });
          Object.assign(diagnostic, { stage: 'persist', taskId: task.taskId });
          persistedMetadata.pidoiImageJobs.push({ index, taskId: task.taskId, pollPath: task.pollPath, status: task.status, sourceUrl: task.imageUrl, protocol: task.protocol, error: task.error });
          const ids = persistedMetadata.pidoiImageJobs.map((job: any) => job.taskId).filter(Boolean);
          persistJob({ upstreamTaskId: ids[0], taskId: ids[0], upstreamTaskIds: ids,
            pidoiSubmissionProtocol: task.protocol, upstreamImageUrls: persistedMetadata.pidoiImageJobs.map((job: any) => job.sourceUrl).filter(Boolean),
            progressText: task.status === 'completed' ? '图片已生成，正在保存' : '任务已受理，正在后台生成' });
        }
      } catch (e: any) {
        logImageRequestFailure(diagnostic, e);
        const message = String(e?.message || '图片提交失败');
        const confirmedFailure = e.confirmedFailure === true && diagnostic.stage === 'submit';
        persistJob({ submissionFailure: { stage: diagnostic.stage, index: diagnostic.index, httpStatus: e.status,
          upstreamCode: e.upstreamCode, taskId: e.upstreamTaskId, confirmedFailure, message, at: new Date().toISOString() } });
        if (confirmedFailure && !persistedMetadata.pidoiImageJobs.length) persistFailure(message);
        else if (confirmedFailure) {
          // The remaining sequential POSTs were never sent. Mark only these slots
          // failed, then settle accepted jobs individually without resubmission.
          for (let index = Number(diagnostic.index); index < count; index++) {
            if (!persistedMetadata.pidoiImageJobs.some((job: any) => job.index === index))
              persistedMetadata.pidoiImageJobs.push({ index, status: 'failed', error: message });
          }
          persistJob({ progressText: '部分请求被拒绝，正在核对已提交任务' });
        }
        else {
          reservation.review();
          persistJob({ billingStatus: 'review', failureReason: message,
            progressText: confirmedFailure ? message : '提交结果待核对，不会自动重新提交' }, 'review');
        }
      } finally { pidoiImageActive.delete(contentId); }
      await recoverPidoiImage(contentId);
      })().catch(error => logImageRequestFailure({ stage: 'persist', contentId, channelId: channel.id }, error));
      return;
    }
    if (isZonghengChannel(channel)) {
      let submitted = false, accepted = false;
      let upstreamImages: string[] = [];
      try {
        const images = await generateZonghengImages(channel.baseUrl, channel.apiKey, {
          model: channel.modelMapping?.[model] || model, prompt, n: count, size: req.body.size || zonghengImageSize(aspect_ratio, resolution),
          aspectRatio: aspect_ratio, quality, referenceImages: reference_images }, () => {
            persistJob({ zonghengSubmissionStarted: new Date().toISOString() }); submitted = true;
          }, channel.timeout);
        accepted = true; upstreamImages = images.map((i: any) => i.url);
        persistJob({ upstreamImageUrls: upstreamImages, progressText: '图片已生成，正在保存到本站存储' });
        const urls = await Promise.all(images.map((item: any, index: number) => localizeGeneratedImage(item.url, 'zongheng_' + contentId + '_' + index, req,
          { ...channel, apiKey: '' }, {relative:true})));
        billUsage(urls.length, urls, { upstreamImageUrls: upstreamImages });
        urls.forEach((imageUrl: string, index: number) => sendEvent({type:'image_ready',imageUrl,index,total:count}));
        sendEvent({type:'complete',imageUrls:urls,total:count});
      } catch (e: any) {
        if (accepted || submitted && (!(e instanceof ZonghengSubmissionError) || e.uncertain)) {
          reservation.review(); persistJob({ billingStatus:'review',requiresReview:true,progressText:e.message,upstreamImageUrls:upstreamImages }, 'review');
          sendEvent({type:'error',message:'图片提交或保存结果待核实，费用保留，请勿重复提交',contentId});
        } else { persistFailure(e.message); sendEvent({type:'error',message:e.message}); }
      }
      finishStream(); return;
    }
    if (isMingFeiImageChannel(channel) && isMingFeiImageModel(model)) {
      const referenceUrls = hasRef
        ? reference_images.map((image: string, index: number) => convertBase64ToPublicUrl(image, `mingfei_ref_${index}`, req))
        : [];
      const completedImages: string[] = new Array(count).fill('');
      const upstreamTaskIds: string[] = new Array(count).fill('');
      const upstreamImageUrls: string[] = new Array(count).fill('');
      sendEvent({ type: 'status', message: `正在提交 ${count} 个 MingFei 图片任务...`, total: count });

      await Promise.all(Array.from({ length: count }, async (_, index) => {
        try {
          const result = await generateMingFeiImage({
            baseUrl,
            apiKey: channel.apiKey,
            prompt: prompt.trim(),
            aspectRatio: aspect_ratio,
            resolution,
            referenceImages: referenceUrls,
            quality,
            onSubmitted: (taskId) => {
              upstreamTaskIds[index] = taskId;
              persistJob({
                upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
                taskId: upstreamTaskIds.find(Boolean) || '',
                upstreamTaskIds: upstreamTaskIds.filter(Boolean),
                progressText: 'MingFei 图片任务生成中',
              });
            },
            onProgress: (progress, status) => {
              const progresses = [...persistedMetadata.progresses];
              progresses[index] = progress;
              persistJob({ progresses, progressText: `图片生成中 ${Math.max(...progresses)}%` });
              sendEvent({ type: 'progress', progress, status, index, total: count, contentId });
            },
          });
          const localizedUrl = await localizeGeneratedImage(result.imageUrl, `mingfei_image_${index}`, req, channel, { relative: true });
          completedImages[index] = localizedUrl;
          upstreamTaskIds[index] = result.taskId;
          upstreamImageUrls[index] = result.reportedImageUrl || result.imageUrl;
          const progresses = [...persistedMetadata.progresses];
          progresses[index] = 100;
          persistJob({
            imageUrls: [...completedImages],
            upstreamImageUrls: [...upstreamImageUrls],
            progresses,
            upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
            taskId: upstreamTaskIds.find(Boolean) || '',
            upstreamTaskIds: upstreamTaskIds.filter(Boolean),
          });
          sendEvent({ type: 'image_ready', imageUrl: localizedUrl, index, total: count });
        } catch (error: any) {
          const message = error?.name === 'AbortError' ? '生成超时或已取消' : (error?.message || '生成失败');
          const failedIndexes = Array.isArray(persistedMetadata.failedIndexes) ? [...persistedMetadata.failedIndexes] : [];
          if (!failedIndexes.includes(index)) failedIndexes.push(index);
          persistJob({ failedIndexes, progressText: message });
          sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${message}` });
        }
      }));

      const imageUrls = completedImages.filter(Boolean);
      const taskIds = upstreamTaskIds.filter(Boolean);
      sendEvent({ type: 'complete', imageUrls, total: count });
      billUsage(imageUrls.length, imageUrls, {
        upstreamImageUrls: upstreamImageUrls.filter(Boolean),
        upstreamTaskId: taskIds[0] || '',
        taskId: taskIds[0] || '',
        upstreamTaskIds: taskIds,
      });
      finishStream();
      return;
    }

    if (isSiYueTianImageChannel(channel, model)) {
      const referenceUrls = hasRef
        ? reference_images.map((image: string, index: number) => convertBase64ToPublicUrl(image, `image_ref_${index}`, req))
        : [];
      const completedImages: string[] = new Array(count).fill('');
      const upstreamTaskIds: string[] = new Array(count).fill('');
      const upstreamImageUrls: string[] = new Array(count).fill('');
      sendEvent({
        type: 'status',
        message: hasRef ? '正在提交参考图并等待四月天生成...' : `正在提交 ${count} 个四月天图片任务...`,
        total: count,
      });

      await Promise.all(Array.from({ length: count }, async (_, index) => {
        try {
          const result = await generateSiYueTianImage({
            baseUrl,
            apiKey: channel.apiKey,
            model,
            prompt: prompt.trim(),
            aspectRatio: aspect_ratio,
            resolution,
            referenceImages: referenceUrls,
            quality,
            maxAttempts: 3,
            onSubmitted: (taskId) => {
              upstreamTaskIds[index] = taskId;
              persistJob({
                upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
                taskId: upstreamTaskIds.find(Boolean) || '',
                upstreamTaskIds: upstreamTaskIds.filter(Boolean),
                progressText: '四月天图片任务生成中',
              });
            },
            onProgress: (progress, status) => {
              const progresses = [...persistedMetadata.progresses];
              progresses[index] = progress;
              persistJob({ progresses, progressText: `图片生成中 ${Math.max(...progresses)}%` });
              sendEvent({ type: 'progress', progress, status, index, total: count, contentId });
            },
            onRetry: (attempt, maxAttempts, delayMs, message) => {
              const retryMessage = maxAttempts > 0
                ? `上游繁忙，${Math.ceil(delayMs / 1000)} 秒后自动重试（${attempt}/${maxAttempts}）`
                : `上游查询暂时繁忙，${Math.ceil(delayMs / 1000)} 秒后继续查询`;
              persistJob({ progressText: retryMessage, lastRetryReason: message });
              sendEvent({ type: 'status', message: retryMessage, index, total: count, contentId });
            },
          });
          const localizedUrl = await localizeGeneratedImage(result.imageUrl, `siyuetian_image_${index}`, req, channel, { relative: true });
          completedImages[index] = localizedUrl;
          upstreamTaskIds[index] = result.taskId;
          upstreamImageUrls[index] = result.reportedImageUrl || result.imageUrl;
          const progresses = [...persistedMetadata.progresses];
          progresses[index] = 100;
          persistJob({
            imageUrls: [...completedImages],
            upstreamImageUrls: [...upstreamImageUrls],
            progresses,
            upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
            taskId: upstreamTaskIds.find(Boolean) || '',
            upstreamTaskIds: upstreamTaskIds.filter(Boolean),
          });
          sendEvent({ type: 'image_ready', imageUrl: localizedUrl, index, total: count });
        } catch (error: any) {
          const message = error?.name === 'AbortError' ? '生成超时或已取消' : (error?.message || '生成失败');
          console.error(`[imageGen/siyuetian] #${index} 失败:`, message);
          const failedIndexes = Array.isArray(persistedMetadata.failedIndexes)
            ? [...persistedMetadata.failedIndexes]
            : [];
          if (!failedIndexes.includes(index)) failedIndexes.push(index);
          persistJob({ failedIndexes, progressText: message });
          sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${message}` });
        }
      }));

      const imageUrls = completedImages.filter(Boolean);
      const taskIds = upstreamTaskIds.filter(Boolean);
      sendEvent({ type: 'complete', imageUrls, total: count });
      billUsage(imageUrls.length, imageUrls, {
        upstreamImageUrls: upstreamImageUrls.filter(Boolean),
        upstreamTaskId: taskIds[0] || '',
        taskId: taskIds[0] || '',
        upstreamTaskIds: taskIds,
      });
      finishStream();
      return;
    }

    const isEditModel = model === 'gpt-image-2';
    let editModel = model;
    if (hasRef && !isEditModel) {
      editModel = 'gpt-image-2';
      sendEvent({ type: 'status', message: `检测到参考图，已自动切换为 GPT Image 2 模式生成...`, total: count });
    } else {
      sendEvent({ type: 'status', message: hasRef ? '正在上传参考图并生成...' : `正在生成 ${count} 张图片...`, total: count });
    }

    if (hasRef) {
      // ===== 有参考图：走 POST /v1/images/edits (multipart/form-data) =====
      const upstreamUrl = baseUrl + '/v1/images/edits';
      const completedImages: string[] = new Array(count).fill('');
      const upstreamImageUrls: string[] = new Array(count).fill('');
      const upstreamTaskIds: string[] = new Array(count).fill('');
      let completedCount = 0;

      // 将 base64 data URI 转为 Blob
      const refBlobs: Blob[] = [];
      for (const refImg of reference_images) {
        try {
          if (typeof refImg === 'string' && refImg.startsWith('data:')) {
            const match = refImg.match(/^data:(image\/[\w.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/);
            if (!match) throw new Error('图片数据格式无效');
            const mime = match[1];
            const buf = Buffer.from(match[2], 'base64');
            if (!buf.length) throw new Error('图片内容为空');
            refBlobs.push(new Blob([buf], { type: mime }));
          } else if (typeof refImg === 'string' && refImg.startsWith('http')) {
            // URL 类型：下载后转 Blob
            const dl = await fetch(refImg);
            if (!dl.ok) throw new Error('图片下载失败');
            refBlobs.push(await dl.blob());
          } else {
            throw new Error('图片地址格式无效');
          }
        } catch (e) {
          console.error('[imageGen/edit] 参考图处理失败:', e);
          const message = `参考图 ${refBlobs.length + 1} 读取失败，请重新上传`;
          sendEvent({ type: 'error', message });
          persistFailure(message);
          finishStream();
          return;
        }
      }

      if (refBlobs.length === 0) {
        sendEvent({ type: 'error', message: '参考图解析失败，请重新上传' });
        persistFailure('参考图解析失败，请重新上传');
        finishStream();
        return;
      }

      console.log(`[imageGen/edit] 参考图 ${refBlobs.length} 张, 并发 ${count} 个请求, model=${editModel}`);

      const runSingle = async (index: number) => {
        const diagnostic: ImageRequestContext = { stage: 'submit', contentId, channelId: channel.id, index };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), imageGenerationTimeout(channel));

        try {
          // 发送生成中进度
          sendEvent({ type: 'progress', progress: 10, index });

          const formData = new FormData();
          formData.append('model', editModel);
          formData.append('prompt', prompt.trim());
          formData.append('n', '1');
          formData.append('size', size);
          formData.append('response_format', 'url');
          if (effectiveQuality) formData.append('quality', effectiveQuality);
          if (output_format) formData.append('output_format', output_format);
          // 添加所有参考图
          for (let ri = 0; ri < refBlobs.length; ri++) {
            formData.append('image[]', refBlobs[ri], `ref_${ri}.png`);
          }

          sendEvent({ type: 'progress', progress: 30, index });

          const upstream = await fetch(upstreamUrl, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${channel.apiKey}` },
            body: formData,
            signal: controller.signal,
          });
          upstreamTaskIds[index] = captureResponse(index, upstream);
          sendEvent({ type: 'progress', progress: 70, index });

          if (!upstream.ok) {
            const errText = await upstream.text();
            let errorPayload: unknown; try { errorPayload = JSON.parse(errText); } catch {}
            upstreamTaskIds[index] = captureResponse(index, upstream, errorPayload, 'response_without_id');
            logImageRequestFailure({ ...diagnostic, taskId: upstreamTaskIds[index] }, { status: upstream.status });
            sendEvent({ type: 'image_error', index, message: upstreamDiagnostic(channel.type, '图片编辑请求 #' + (index + 1), errorPayload || errText, channel.apiKey, upstream.status, upstream.headers.get('x-request-id') || undefined) });
            return;
          }

          const result = await diagnosticJson(channel.type, '图片生成响应', upstream, channel.apiKey);
          const taskId = captureResponse(index, upstream, result, 'response_without_id');
          diagnostic.taskId = taskId;
          diagnostic.stage = 'persist';
          if (taskId) {
            upstreamTaskIds[index] = taskId;
            persistJob({
              upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
              taskId: upstreamTaskIds.find(Boolean) || '',
              upstreamTaskIds: upstreamTaskIds.filter(Boolean),
            });
          }
          const imageUrl = result?.data?.[0]?.url || '';
          console.log(`[imageGen/edit] #${index} 完成, url=${imageUrl ? '有' : '无'}`);

          sendEvent({ type: 'progress', progress: 100, index });

          if (imageUrl) {
            diagnostic.stage = 'download';
            const localizedUrl = await localizeGeneratedImage(imageUrl, `edited_image_${index}`, req, channel, { relative: true });
            diagnostic.stage = 'persist';
            completedImages[index] = localizedUrl;
            upstreamImageUrls[index] = imageUrl;
            sendEvent({ type: 'image_ready', imageUrl: localizedUrl, index, total: count });
          } else {
            sendEvent({ type: 'image_error', index, message: upstreamDiagnostic(channel.type, '图片编辑未返回结果 #' + (index + 1), result, channel.apiKey, upstream.status, upstream.headers.get('x-request-id') || undefined) });
          }
        } catch (err: any) {
          clearTimeout(timer);
          const msg = transportDiagnostic(channel.type, '图片请求', err, channel.apiKey);
          upstreamTaskIds[index] = captureResponse(index);
          logImageRequestFailure({ ...diagnostic, taskId: upstreamTaskIds[index] }, err);
          sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${msg}` });
        } finally {
          clearTimeout(timer);
          completedCount++;
          if (completedCount === count) {
            const allUrls = completedImages.filter(Boolean);
            sendEvent({ type: 'complete', imageUrls: allUrls, total: count });
            const taskIds = upstreamTaskIds.filter(Boolean);
            billUsage(allUrls.length, allUrls, {
              upstreamImageUrls: upstreamImageUrls.filter(Boolean),
              upstreamTaskId: taskIds[0] || '',
              taskId: taskIds[0] || '',
              upstreamTaskIds: taskIds,
            });
            finishStream();
          }
        }
      };

      // 并发启动
      for (let i = 0; i < count; i++) {
        runSingle(i);
      }
    } else {
      const isGptImageModel = model.startsWith('gpt-image');
      if (isGptImageModel) {
        // ===== GPT Image 2 无参考图：并发 n 个独立的 v1/images/generations 请求 =====
        const upstreamUrl = baseUrl + '/v1/images/generations';
        const completedImages: string[] = new Array(count).fill('');
        const upstreamImageUrls: string[] = new Array(count).fill('');
        const upstreamTaskIds: string[] = new Array(count).fill('');
        let completedCount = 0;

        const runSingle = async (index: number) => {
          const diagnostic: ImageRequestContext = { stage: 'submit', contentId, channelId: channel.id, index };
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), imageGenerationTimeout(channel));

          const requestBody: Record<string, any> = {
            model,
            prompt,
            n: 1,
            size,
            response_format: 'url',
          };
          if (effectiveQuality) requestBody.quality = effectiveQuality;
          if (output_format) requestBody.output_format = output_format;
          if (background) requestBody.background = background;
          if (typeof output_compression === 'number') {
            requestBody.output_compression = output_compression;
          }

          try {
            sendEvent({ type: 'progress', progress: 15, index });

            const upstream = await fetch(upstreamUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(requestBody),
              signal: controller.signal,
            });
            upstreamTaskIds[index] = captureResponse(index, upstream);
            sendEvent({ type: 'progress', progress: 60, index });

            if (!upstream.ok) {
              const errText = await upstream.text();
              let errorPayload: unknown; try { errorPayload = JSON.parse(errText); } catch {}
              upstreamTaskIds[index] = captureResponse(index, upstream, errorPayload, 'response_without_id');
              logImageRequestFailure({ ...diagnostic, taskId: upstreamTaskIds[index] }, { status: upstream.status });
              const safeMessage = upstreamDiagnostic(channel.type, '图片生成请求 #' + (index + 1), errorPayload || errText, channel.apiKey, upstream.status, upstream.headers.get('x-request-id') || undefined);
              sendEvent({
                type: 'image_error',
                index,
                message: safeMessage,
              });
              return;
            }

            const result = await diagnosticJson(channel.type, '图片生成响应', upstream, channel.apiKey);
            const taskId = captureResponse(index, upstream, result, 'response_without_id');
            diagnostic.taskId = taskId;
            diagnostic.stage = 'persist';
            if (taskId) {
              upstreamTaskIds[index] = taskId;
              persistJob({
                upstreamTaskId: upstreamTaskIds.find(Boolean) || '',
                taskId: upstreamTaskIds.find(Boolean) || '',
                upstreamTaskIds: upstreamTaskIds.filter(Boolean),
              });
            }
            let imageUrl = result?.data?.[0]?.url || '';

            // 兼容 b64_json 返回格式
            if (!imageUrl && result?.data?.[0]?.b64_json) {
              const b64 = result.data[0].b64_json;
              const mime = 'image/png';
              imageUrl = `data:${mime};base64,${b64}`;
            }

            sendEvent({ type: 'progress', progress: 100, index });

             if (imageUrl) {
               diagnostic.stage = 'download';
               const localizedUrl = await localizeGeneratedImage(imageUrl, `gpt_image_${index}`, req, channel, { relative: true });
               diagnostic.stage = 'persist';
               completedImages[index] = localizedUrl;
               upstreamImageUrls[index] = imageUrl;
               sendEvent({ type: 'image_ready', imageUrl: localizedUrl, index, total: count });
            } else {
              sendEvent({ type: 'image_error', index, message: upstreamDiagnostic(channel.type, '图片生成未返回结果 #' + (index + 1), result, channel.apiKey, upstream.status, upstream.headers.get('x-request-id') || undefined) });
            }
          } catch (err: any) {
            clearTimeout(timer);
            const msg = transportDiagnostic(channel.type, '图片请求', err, channel.apiKey);
            upstreamTaskIds[index] = captureResponse(index);
            logImageRequestFailure({ ...diagnostic, taskId: upstreamTaskIds[index] }, err);
            sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${msg}` });
          } finally {
            clearTimeout(timer);
            completedCount++;
            if (completedCount === count) {
              const allUrls = completedImages.filter(Boolean);
              sendEvent({ type: 'complete', imageUrls: allUrls, total: count });
              const taskIds = upstreamTaskIds.filter(Boolean);
              billUsage(allUrls.length, allUrls, {
                upstreamImageUrls: upstreamImageUrls.filter(Boolean),
                upstreamTaskId: taskIds[0] || '',
                taskId: taskIds[0] || '',
                upstreamTaskIds: taskIds,
              });
              finishStream();
            }
          }
        };

        for (let i = 0; i < count; i++) {
          runSingle(i);
        }
      } else {
        // ===== 无参考图：并发 n 个独立的 chat/completions SSE 请求 =====
        const upstreamUrl = baseUrl + '/v1/chat/completions';
        const completedImages: string[] = new Array(count).fill('');
        const upstreamImageUrls: string[] = new Array(count).fill('');
        let completedCount = 0;

        const runSingle = async (index: number) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), imageGenerationTimeout(channel));

          const requestBody: Record<string, any> = {
            model,
            messages: [{ role: 'user', content: prompt }],
            stream: true,
            image_config: { n: 1, size, response_format: 'url' },
          };
          if (quality) requestBody.image_config.quality = quality;
          if (output_format) requestBody.image_config.output_format = output_format;
          if (background) requestBody.image_config.background = background;
          if (typeof output_compression === 'number') {
            requestBody.image_config.output_compression = output_compression;
          }

          try {
            const upstream = await fetch(upstreamUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(requestBody),
              signal: controller.signal,
            });
            if (!upstream.ok) {
              sendEvent({ type: 'image_error', index, message: await responseDiagnostic(channel.type, '图片流请求 #' + (index + 1), upstream, channel.apiKey) });
              return;
            }

            const reader = upstream.body?.getReader();
            if (!reader) return;

            const decoder = new TextDecoder();
            let buffer = '';
            let imageUrl = '';
            let lastProgress = -1;

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;

                try {
                  const data = JSON.parse(line.slice(6));
                  if (data.error) throw new Error(upstreamDiagnostic(channel.type, '图片流事件 #' + (index + 1), data, channel.apiKey, upstream.status));
                  const delta = data.choices?.[0]?.delta || {};
                  const msg = data.choices?.[0]?.message || {};

                  // 提取进度
                  const reasoning = delta.reasoning_content || '';
                  if (reasoning) {
                    const m = reasoning.match(/(\d+)%/);
                    if (m) {
                      const p = parseInt(m[1]);
                      if (p !== lastProgress) {
                        lastProgress = p;
                        sendEvent({ type: 'progress', progress: p, index });
                      }
                    }
                  }

                  // 提取图片 URL
                  const content = delta.content || msg.content || '';
                  if (content) {
                    const urlMatch = content.match(/https?:\/\/[^\s"'<>]+/);
                    if (urlMatch) imageUrl = urlMatch[0];
                    const srcMatch = content.match(/src="([^"]+)"/);
                    if (srcMatch) imageUrl = srcMatch[1];
                    const localMatch = content.match(/(\/v1\/files\/image[^\s"'<>]*)/);
                    if (localMatch) imageUrl = baseUrl + localMatch[1];
                    const mdMatch = content.match(/!\[[^\]]*\]\(([^)]+)\)/);
                    if (mdMatch) {
                      imageUrl = mdMatch[1];
                      if (imageUrl.startsWith('/')) imageUrl = baseUrl + imageUrl;
                    }
                  }
                } catch (error: any) { throw new Error(transportDiagnostic(channel.type, '图片流响应解析', error, channel.apiKey)); }
              }
            }

            // 流结束但未通过 [DONE] 发送的情况
            if (imageUrl) {
              const localizedUrl = await localizeGeneratedImage(imageUrl, `stream_image_${index}`, req, channel, { relative: true });
              completedImages[index] = localizedUrl;
              upstreamImageUrls[index] = imageUrl;
              sendEvent({ type: 'image_ready', imageUrl: localizedUrl, index, total: count });
            } else {
              sendEvent({ type: 'image_error', index, message: `图片 #${index + 1} 未返回结果` });
            }
          } catch (err: any) {
            clearTimeout(timer);
            const msg = transportDiagnostic(channel.type, '图片请求', err, channel.apiKey);
            sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${msg}` });
          } finally {
            clearTimeout(timer);
            completedCount++;
            // 所有任务完成后发送 complete
            if (completedCount === count) {
              const allUrls = completedImages.filter(Boolean);
              sendEvent({ type: 'complete', imageUrls: allUrls, total: count });
              billUsage(allUrls.length, allUrls, { upstreamImageUrls: upstreamImageUrls.filter(Boolean) });
              finishStream();
            }
          }
        };

        // 并发启动所有请求
        for (let i = 0; i < count; i++) {
          runSingle(i);
        }
      }
    }
  } catch (err: any) {
    const msg = transportDiagnostic(channel.type, '图片请求', err, channel.apiKey);
    persistFailure(msg);
    sendEvent({ type: 'error', message: msg });
    finishStream();
  }
});

export default router;
import { isPidoiImageChannel, submitPidoiImage, pidoiImageRequestMode } from '../services/pidoiImageAdapter.js';
import { pidoiTaskEvidence } from '../services/pidoiImageEvidence.js';
import { pidoiImageActive, recoverPidoiImage } from '../services/pidoiImageWorker.js';
import { logImageRequestFailure, type ImageRequestContext } from '../services/imageRequestDiagnostics.js';
import { upstreamDiagnostic, responseDiagnostic, transportDiagnostic, diagnosticJson } from '../services/upstreamDiagnostic.js';
