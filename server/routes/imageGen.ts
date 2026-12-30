import { createHash } from 'node:crypto';
import { edgeEnabled, existingTransfer, transferImage } from '../services/r2Edge.js';
import { publishUpstreamReference } from '../services/publicReferenceService.js';
import { activeWebImages, finishWebImages, openAiImageReceipt, webImageCredential, type WebImageSlot } from '../services/webImageResults.js';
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
import { mirrorFileToR2InBackground } from '../services/r2StorageService.js';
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
import { ContentService, materializeContentMetadataAssets } from '../services/contentService.js';
import { prepareMediaSubmission } from '../../shared/mediaReferences.js';
import { takeEditorPrompt } from '../../shared/editorPrompt.js';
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
  if (!strict) {
    if (/^data:/i.test(dataUrl) && !/^data:image\//i.test(dataUrl)) throw new Error('参考图格式无效');
    return publishUpstreamReference(dataUrl, process.env.BACKEND_URL || publicBaseUrl(req));
  }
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
    mirrorFileToR2InBackground(destPath, `uploads/${filename}`, mimeType);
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

export function imageSourceHeaders(absoluteSource:URL,channel?:{baseUrl?:string;apiKey?:string;type?:string}) {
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

  return headers;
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
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  const original = existingTransfer({kind:'image',identity:safePrefix});
  if (original) {
    const url=registerUpload('/'+original);
    return options?.relative ? '/api'+url : siteBase+url;
  }
  const direct = async (source:string|Buffer, headers?:HeadersInit) => {
    const uploaded = registerUpload(await transferImage(safePrefix,source,headers));
    return options?.relative ? uploaded.replace(/^\/uploads\//,'/api/uploads/') : siteBase+uploaded;
  };
  if (sourceUrl.startsWith('data:')) {
    if (edgeEnabled()) {
      const match=/^data:image\/[\w.+-]+;base64,([a-zA-Z0-9+/=\s]+)$/.exec(sourceUrl);
      if (!match) throw Error('上游图片编码无效');
      return direct(Buffer.from(match[1],'base64'));
    }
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
  const headers = imageSourceHeaders(absoluteSource,channel);
  if (edgeEnabled()) return direct(absoluteSource.href,headers);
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
  const filename = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const uploadDir = path.join(process.cwd(), 'data/uploads');
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  const destFile = path.join(uploadDir, filename);
  await fs.promises.writeFile(destFile, buffer);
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
    const resource=uploadPath(rawUrl);
    if (resource) {
      const {imageResource,deliverImage}=await import('../services/historyImageRestore.js');
      if (imageResource(resource)) {
        const name=typeof req.query.filename==='string' ? path.basename(req.query.filename).replace(/[^\w.\-\u4e00-\u9fff]/g,'_') : '';
        if (await (await import('../services/r2Delivery.js')).redirectMedia(req,res,resource.slice(1),name || 'generated-image'+path.extname(resource))) return;
        try { await deliverImage(resource,res,name || 'generated-image.png'); }
        catch { if (!res.headersSent) res.status(502).json({error:'图片原件暂不可用，请稍后重试'}); else res.destroy(); }
        return;
      }
    }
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

    if (!resource && requestUrl.protocol==='https:') {
      const key=createHash('sha256').update(JSON.stringify([req.userId,rawUrl])).digest('hex');
      // Older downloads may already have an indexed copy. Reading an unindexed
      // provider URL must never copy it into a newly selected bucket.
      const file=existingTransfer({kind:'image',identity:'original_image_'+key});
      if (file) {
        const name=typeof req.query.filename==='string'?path.basename(req.query.filename):'generated-image'+path.extname(file);
        if (await (await import('../services/r2Delivery.js')).redirectMedia(req,res,file,name)) return;
        throw Error('R2 图片暂不可用');
      }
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
  const editorPrompt = takeEditorPrompt(req.body);
  if (await handleSpecificationGeneration(req, res, 'image', undefined, undefined, editorPrompt)) return;
  if (typeof req.body?.model === 'string') req.body.model = canonicalZonghengModelId(req.body.model);
  const {
    prompt: rawPrompt,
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

  if (typeof rawPrompt !== 'string' || !rawPrompt.trim()) {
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
  let prompt: string;
  try {
    prompt = prepareMediaSubmission(rawPrompt, { images: reference_images, videos: [], audios: [] }, 0, true).prompt;
  } catch (error: any) {
    return res.status(400).json({ error: error.message });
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
    ...(editorPrompt && {editorPrompt}),
    // Keep the original inputs in submission order for history. Only the
    // history copy is materialized; the channel still receives original bytes.
    ...materializeContentMetadataAssets({ reference_images }, { ownerId: req.userId }).metadata,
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
    upstreamImageCredential: webImageCredential(channel),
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
        if (resumed.metadata.channelId !== channel.id || resumed.metadata.upstreamImageCredential &&
          resumed.metadata.upstreamImageCredential !== persistedMetadata.upstreamImageCredential)
          throw new Error('原图片渠道已变化，未向其他渠道重发');
        contentId=resumed.id;
        Object.assign(persistedMetadata,resumed.metadata);
        return resumed.charge;
      }
      contentId=ContentService.save({
        userId: req.userId!,
        orgId: req.orgId || null,
        type: 'image',
        title: (prompt as string).slice(0, 200),
        inputText: rawPrompt,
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
    if (persistedMetadata.upstreamWebImages) {
      // A manual resolution or another process finishing recovery wins over a late callback.
      const written = sqlite.prepare(`UPDATE contents SET status=?, metadata=?
        WHERE id=? AND status='processing' AND json_extract(metadata,'$.billingReservationId')=?
        AND EXISTS (SELECT 1 FROM billing_reservations WHERE id=? AND state IN ('reserved','review'))`)
        .run(status, JSON.stringify(persistedMetadata), contentId, reservation.id, reservation.id);
      if (!written.changes) throw new Error('原图片任务或预扣状态已改变，已阻止覆盖');
      return;
    }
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
  const persistFailure = sqlite.transaction((message: string) => {
    reservation.cancel();
    db.update(contents).set({cost:0}).where(eq(contents.id, contentId)).run();
    persistJob({
      progressText: message, failureReason: message, failedAt: new Date().toISOString(),
      billingStatus: 'refunded', refundAmount: estimatedCost, requiresReview: false,
    }, 'failed');
  });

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
        if ((confirmedFailure || (shouldAutoRefundUnconfirmedSubmission() && !e.upstreamTaskId)) && !persistedMetadata.pidoiImageJobs.length) persistFailure(message);
        else if (confirmedFailure || (shouldAutoRefundUnconfirmedSubmission() && !e.upstreamTaskId)) {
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
        const keepReview = (accepted && upstreamImages.length > 0)
          || (!shouldAutoRefundUnconfirmedSubmission() && (accepted || submitted && (!(e instanceof ZonghengSubmissionError) || e.uncertain)));
        if (keepReview) {
          reservation.review(); persistJob({ billingStatus:'review',requiresReview:true,progressText:e.message,upstreamImageUrls:upstreamImages }, 'review');
          sendEvent({type:'error',message:'图片提交或保存结果待核实，费用保留，请勿重复提交',contentId});
        } else { persistFailure(e.message); sendEvent({type:'error',message:e.message}); }
      }
      finishStream(); return;
    }
    const mingFei = isMingFeiImageChannel(channel) && isMingFeiImageModel(model);
    const siYueTian = isSiYueTianImageChannel(channel, model);
    const direct = !mingFei && !siYueTian;
    const stream = direct && !hasRef && !model.startsWith('gpt-image');
    const referenceUrls = !direct && hasRef
      ? reference_images.map((image: string, i: number) => convertBase64ToPublicUrl(image, 'image_ref_' + i, req))
      : [];
    const refBlobs: Blob[] = [];
    if (direct && hasRef) {
      for (const refImg of reference_images) {
        try {
          if (refImg.startsWith('data:')) {
            const match = refImg.match(/^data:(image\/[\w.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/);
            if (!match) throw new Error('图片数据格式无效');
            const buf = Buffer.from(match[2], 'base64');
            if (!buf.length) throw new Error('图片内容为空');
            refBlobs.push(new Blob([buf], { type: match[1] }));
          } else if (refImg.startsWith('http')) {
            const dl = await fetch(refImg);
            if (!dl.ok) throw new Error('图片下载失败');
            refBlobs.push(await dl.blob());
          } else throw new Error('图片地址格式无效');
        } catch {
          const message = `参考图 ${refBlobs.length + 1} 读取失败，请重新上传`;
          persistFailure(message);
          sendEvent({ type: 'error', message });
          finishStream();
          return;
        }
      }
      if (model !== 'gpt-image-2') sendEvent({ type: 'status', message: '检测到参考图，已自动切换为 GPT Image 2 模式生成...', total: count });
    }

    // One slot per paid POST. Write the original receipt before polling and the
    // actual download source before localization, independently of SSE delivery.
    const slots: WebImageSlot[] = Array.from({ length: count }, () => ({}));
    activeWebImages.add(contentId);
    persistJob({ upstreamWebImages: slots, imageSubmissionStarted: new Date().toISOString(),
      publicBaseUrl: publicBaseUrl(req), upstreamImageRetryAt: Date.now() + 30_000 });
    const saveSlots = () => {
      const ids = slots.map(slot => slot.taskId).filter(Boolean);
      persistJob({
        ...(ids.length ? { upstreamTaskId: ids[0], taskId: ids[0], upstreamTaskIds: ids } : {}),
        imageUrls: slots.map(s => s.localUrl || ''),
      });
    };

    const runSingle = async (slot: WebImageSlot, index: number) => {
      const diagnostic: ImageRequestContext = { stage: 'submit', contentId, channelId: channel.id, index };
      const progress = (value: number, status?: string) => {
        if (status === 'failed' && !direct) slot.rejected = true;
        persistedMetadata.progresses[index] = value;
        persistJob({ progressText: '图片生成中 ' + Math.max(...persistedMetadata.progresses) + '%' });
        sendEvent({ type: 'progress', progress: value, status, index, total: count, contentId });
      };
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), imageGenerationTimeout(channel));
      try {
        if (mingFei || siYueTian) {
          const input = {
            baseUrl, apiKey: channel.apiKey, prompt: prompt.trim(), model, signal: controller.signal, aspectRatio: aspect_ratio,
            resolution, referenceImages: referenceUrls, quality, onProgress: progress,
            onWebReceipt: (receipt: WebImageSlot) => {
              Object.assign(slot, receipt);
              if (slot.taskId) { diagnostic.taskId = slot.taskId; diagnostic.stage = 'poll'; }
              saveSlots();
            },
          };
          const result = mingFei ? await generateMingFeiImage(input) : await generateSiYueTianImage({
            ...input, maxAttempts: 1,
            onRetry: (_attempt, _maxAttempts, delayMs, message) => {
              const retryMessage = `上游查询暂时繁忙，${Math.ceil(delayMs / 1000)} 秒后继续查询`;
              persistJob({ progressText: retryMessage, lastRetryReason: message });
              sendEvent({ type: 'status', message: retryMessage, index, total: count, contentId });
            },
          });
          slot.sourceUrl = result.imageUrl;
        } else {
          const signal = controller.signal;
          const options = { n: 1, size, response_format: 'url',
            ...((stream ? quality : effectiveQuality) ? { quality: stream ? quality : effectiveQuality } : {}),
            ...(output_format ? { output_format } : {}),
            ...(background ? { background } : {}),
            ...(typeof output_compression === 'number' ? { output_compression } : {}),
          };
          const form = new FormData();
          if (hasRef) {
            form.append('model', 'gpt-image-2');
            form.append('prompt', prompt.trim());
            form.append('n', '1');
            form.append('size', size);
            form.append('response_format', 'url');
            if (effectiveQuality) form.append('quality', effectiveQuality);
            if (output_format) form.append('output_format', output_format);
            refBlobs.forEach((blob, i) => form.append('image[]', blob, 'ref_' + i + '.png'));
          }
          const endpoint = hasRef ? '/v1/images/edits' : stream ? '/v1/chat/completions' : '/v1/images/generations';
          progress(15);
          const response = await fetch(baseUrl + endpoint, {
            method: 'POST', signal, headers: hasRef ? { Authorization: 'Bearer ' + channel.apiKey } : headers,
            body: hasRef ? form : JSON.stringify(stream
              ? { model, messages: [{ role: 'user', content: prompt }], stream: true, image_config: options }
              : { model, prompt, ...options }),
          });
          const taskHeader = response.headers.get('x-task-id');
          if (taskHeader && !stream) slot.taskId = taskHeader;
          captureResponse(index, response);
          if (!stream || !response.ok) {
            const result = await diagnosticJson(channel.type, '图片响应', response, channel.apiKey);
            Object.assign(slot, openAiImageReceipt(result, response));
            captureResponse(index, response, result, 'response_without_id');
            diagnostic.taskId = slot.taskId;
            if (!response.ok || !slot.sourceUrl) {
              throw new Error(upstreamDiagnostic(channel.type, (hasRef ? '图片编辑' : '图片生成') + ' #' + (index + 1),
                result, channel.apiKey, response.status, response.headers.get('x-request-id') || undefined));
            }
          } else {
            const reader = response.body?.getReader();
            if (!reader) throw new Error('图片响应流为空');
            const decoder = new TextDecoder();
            let buffer = '';
            while (true) {
              const { done, value } = await reader.read();
              buffer += decoder.decode(value, { stream: !done });
              const lines = buffer.split('\n');
              buffer = done ? '' : lines.pop() || '';
              for (const line of lines) {
                if (!line.startsWith('data: ') || line.trim() === 'data: [DONE]') continue;
                const data = JSON.parse(line.slice(6));
                if (data.error) {
                  if (!slot.sourceUrl) slot.rejected = openAiImageReceipt(data, response).rejected;
                  throw new Error(upstreamDiagnostic(channel.type, '图片流事件 #' + (index + 1), data, channel.apiKey, response.status));
                }
                const delta = data.choices?.[0]?.delta || {};
                const pct = delta.reasoning_content?.match(/(\d+)%/);
                if (pct && Number(pct[1]) !== persistedMetadata.progresses[index]) progress(Number(pct[1]));
                const text = delta.content || data.choices?.[0]?.message?.content || '';
                const markdown = text.match(/!\[[^\]]*\]\(([^)]+)\)/);
                const local = text.match(/(\/v1\/files\/image[^\s"'<>]*)/);
                const url = markdown?.[1] || local?.[1] || text.match(/src="([^"]+)"/)?.[1] || text.match(/https?:\/\/[^\s"'<>]+/)?.[0];
                if (url) {
                  slot.sourceUrl = url.startsWith('/') ? baseUrl + url : url;
                  saveSlots();
                }
              }
              if (done) break;
            }
            if (!slot.sourceUrl) throw new Error('图片响应流未返回结果');
          }
        }

        diagnostic.stage = 'download';
        saveSlots();
        slot.localUrl = await localizeGeneratedImage(slot.sourceUrl!, 'web_image_' + contentId + '_' + index, req, channel, { relative: true });
        diagnostic.stage = 'persist';
        saveSlots();
        progress(100);
        sendEvent({ type: 'image_ready', imageUrl: slot.localUrl, index, total: count });
      } catch (err: any) {
        const stage = diagnostic.stage === 'download' ? '图片保存' : diagnostic.stage === 'poll' ? '图片查询' : '图片请求';
        slot.error = transportDiagnostic(channel.type, stage, err, channel.apiKey);
        if (direct) captureResponse(index);
        logImageRequestFailure(diagnostic, err);
        if (slot.rejected) sendEvent({ type: 'image_error', index, message: `图片 #${index + 1}: ${slot.error}` });
        else saveSlots();
      } finally { clearTimeout(timeout); }
    };

    // Wait for every slot, including failures in a DB write or event callback.
    void Promise.allSettled(slots.map(runSingle)).then(() => {
      const elapsed = Date.now() - startTime;
      const outcome = finishWebImages(contentId, slots, elapsed);
      if (outcome.pending) {
        sendEvent({ type: 'status', background: true, contentId, status: outcome.saving ? 'saving' : 'processing',
          message: outcome.message + '；原预扣保留，请勿重复提交' });
      } else {
        const actualCount = outcome.urls.length;
        for (let i = 0; i < actualCount; i++) {
          try { logUsage(req.userId!, 'generate_image', undefined, elapsed); } catch { /* accounting already committed */ }
        }
        if (actualCount) {
          const remaining = reservation.receipt.source === 'org' ? BalanceService.getOrgBalance(reservation.receipt.orgId!) : BalanceService.getBalance(req.userId!);
          const unitCost = estimatedCost / count;
          sendEvent({ type: 'billing', cost: Math.round(unitCost * actualCount * 1e6) / 1e6, count: actualCount, unitCost, remainingBalance: remaining ?? 0 });
        }
        sendEvent({ type: 'complete', imageUrls: outcome.urls, total: count });
      }
    }).catch(err => {
      // A settlement or stream error must never cancel an accepted job.
      const msg = transportDiagnostic(channel.type, '图片结算', err, channel.apiKey);
      const latest = db.select().from(contents).where(eq(contents.id, contentId)).get();
      if (latest?.status === 'processing') {
        reservation.review();
        persistJob({ billingStatus: 'review', requiresReview: true, reviewKind: 'settlement', progressText: msg }, 'review');
      }
      sendEvent({ type: 'error', message: msg });
    }).finally(() => {
      activeWebImages.delete(contentId);
      finishStream();
    }).catch(error => logImageRequestFailure({ stage: 'persist', contentId, channelId: channel.id }, error));
  } catch (err: any) {
    activeWebImages.delete(contentId);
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
import { upstreamDiagnostic, transportDiagnostic, diagnosticJson } from '../services/upstreamDiagnostic.js';
import { shouldAutoRefundUnconfirmedSubmission } from '../services/submissionReviewPolicy.js';
