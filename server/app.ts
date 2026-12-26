import { edgeRecord, requireStorageReady, WorkerUnavailable, checkFallbackSpace } from './services/r2Edge.js';
import { historyImageRead } from './services/historyImageRestore.js';
import { serveReplica } from './services/r2VideoDelivery.js';
import videoUploads from './routes/videoUploads.js';
import { referenceImageRoutes } from './routes/referenceImages.js';
import { sqlite } from './db/index.js';
import musicAdminRoutes from './routes/musicAdmin.js';
import musicRoutes from './routes/music.js';
import { protectUploads } from './middleware/uploadAccess.js';
import { h264Uploads } from './middleware/h264Uploads.js';
import { mediaPreviews } from './middleware/mediaPreviews.js';
import { webUndoMiddleware } from './services/generationUndo.js';
import { privateReferences } from './middleware/privateReferences.js';
import { publicReferences } from './middleware/publicReferences.js';
import mediaRoutes from './routes/media.js';
import billingAdminRoutes from './routes/billingAdmin.js';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { predictionsEnabled } from './services/predictionAccess.js';
import helmet from 'helmet';
import { applicationCors } from './middleware/cors.js';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { createServer as createViteServer } from 'vite';
import { errorHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.js';
import analysisRoutes from './routes/analysis.js';
import proxyRoutes from './routes/proxy.js';
import adminRoutes from './routes/admin.js';
import channelRoutes from './routes/channels.js';
import tokenRoutes from './routes/tokens.js';
import pricingRoutes from './routes/pricing.js';
import v1Routes from './routes/v1.js';
import websiteChatRoutes from './routes/websiteChat.js';
import videoRoutes from './routes/video.js';
import videoBatchRoutes from './routes/videoBatches.js';
import imageGenRoutes from './routes/imageGen.js';
import orgRoutes from './routes/org.js';
import contentRoutes from './routes/content.js';
import userTokenRoutes from './routes/userTokens.js';
import feedbackRoutes from './routes/feedback.js';
import canvasRoutes from './routes/canvas.js';
import videoReconstructionRoutes from './routes/videoReconstruction.js';
import developerRoutes from './routes/developer.js';
import spendingRoutes from './routes/spending.js';
import redemptionCodeRoutes from './routes/redemptionCodes.js';
import redemptionCodeAdminRoutes from './routes/redemptionCodesAdmin.js';
import skillsRoutes from './routes/skills.js';
import showcaseRoutes from './routes/showcase.js';
import { pluginUpdateRouter } from './routes/pluginUpdates.js';

import { AdminService } from './services/adminService.js';
import { verifiedFile, getConfirmedR2ObjectUrl, getR2FallbackUrl } from './services/r2StorageService.js';

// 认证接口限流：提升限流门槛，防止代理 IP 共享导致误封锁
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { error: '登录尝试过于频繁，请稍后再试' },
  standardHeaders: true,
  legacyHeaders: false,
});

export function resolveTrustProxy(raw = process.env.TRUST_PROXY): number | boolean | string {
  const value = (raw ?? '').trim();
  if (!value) return 1;
  const lower = value.toLowerCase();
  if (lower === 'false' || lower === '0') return false;
  // Never allow permissive `trust proxy: true` which lets clients spoof X-Forwarded-For.
  if (lower === 'true') return 1;
  if (/^\d+$/.test(value)) {
    const hops = parseInt(value, 10);
    return hops > 0 ? hops : false;
  }
  return value;
}

export const PRODUCTION_CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  baseUri: ["'none'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'self'"],
  formAction: ["'self'"],
  // 'wasm-unsafe-eval' + blob: required by local ONNX face-processing worker (importScripts(blob:));
  // 'unsafe-eval' required by heic2any (Emscripten embind) for iPhone HEIC/HEIF uploads.
  // Inline <script> and inline event handlers remain strictly blocked.
  scriptSrc: ["'self'", "'wasm-unsafe-eval'", "'unsafe-eval'", 'blob:'],
  scriptSrcAttr: ["'none'"],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
  fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'data:'],
  imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
  mediaSrc: ["'self'", 'data:', 'blob:', 'https:'],
  connectSrc: ["'self'", 'data:', 'blob:', 'https:'],
  workerSrc: ["'self'", 'blob:'],
  childSrc: ["'self'", 'blob:'],
};

export function buildHelmetOptions(nodeEnv = process.env.NODE_ENV): Parameters<typeof helmet>[0] {
  if (nodeEnv !== 'production') {
    return { contentSecurityPolicy: false }; // 开发模式关闭 CSP 以兼容 Vite HMR
  }
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: PRODUCTION_CSP_DIRECTIVES,
    },
  };
}

export async function createApp() {
  const app = express();

  // 精确信任前置反向代理跳数（默认 1 跳，如宿主机 Caddy），防止客户端伪造 X-Forwarded-For 绕过限流
  app.set('trust proxy', resolveTrustProxy());

  // 安全中间件（生产环境启用 CSP）
  app.use(helmet(buildHelmetOptions()));
  app.use(applicationCors());
  // Compress API responses and static assets, skipping SSE streams and binary
  // responses that are already compressed.
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => {
      const accept = String(req.headers.accept || '');
      const contentType = String(res.getHeader('Content-Type') || '');
      if (accept.includes('text/event-stream') || contentType.includes('text/event-stream')) {
        return false;
      }
      return compression.filter(req, res);
    },
  }));
  // Body parsing
  app.use('/api/reference-images', referenceImageRoutes());
  // Fail before a new billable submission if the required transfer path is absent.
  // Existing task polling, history, cancellation and recovery remain accessible.
  app.post(/^\/(?:api\/(?:video\/generate|image-gen\/generate|music|video-batches(?:\/[^/]+\/retry-failed)?)|v1\/(?:videos?|videos?\/generations|images\/(?:generations|edits)|music))\/?$/,async (req,res,next)=>{
    try {await requireStorageReady();next();}
    catch(error) {
      if (error instanceof WorkerUnavailable && !req.path.includes('music')) {
        try {
          await checkFallbackSpace((req.path.includes('image')?40:1024)*1024**2);
          next(); return;
        } catch (disk) { error=disk; }
      }
      res.status(503).json({error:(error as Error).message});
    }
  });
  app.use(express.json({ limit: '150mb' }));
  app.get('/api/health', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      sqlite.prepare('SELECT 1 FROM contents LIMIT 1').get();
      const disk = await fs.promises.statfs(path.resolve('data'));
      if (disk.bavail * disk.bsize < 256 * 1024 ** 2) return res.status(503).json({ status: 'low_disk' });
      res.json({ status: 'ok' });
    } catch { res.status(503).json({ status: 'storage_unavailable' }); }
  });
  app.use('/api/video-uploads', videoUploads);
  app.use('/reference-assets', publicReferences());
  app.use('/plugin-updates/video_plugin_site_api', pluginUpdateRouter());

  // Static uploads directory serving
  const uploadDir = path.resolve(process.cwd(), 'data/uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  const r2PreferredRedirect: express.RequestHandler = async (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || (req.query.local === '1' && !edgeRecord('uploads'+req.path))) {
      next();
      return;
    }
    const cleanPath = req.path.replace(/^\/+/, '');
    if (cleanPath && !cleanPath.includes('..') && !cleanPath.includes('\\')) {
      if (/\.(mp4|webm|mov|mkv|m4v)$/i.test(cleanPath)) {
        if (!await serveReplica(req, res, '/uploads/' + cleanPath)) next();
        return;
      }
      const key='uploads/'+cleanPath;
      if (edgeRecord(key) || verifiedFile(key)) {
        try {
          const {redirectMedia}=await import('./services/r2Delivery.js');
          if (await redirectMedia(req,res,key)) return;
          await (await import('./services/r2WorkingFiles.js')).ensureWorkingFile('/'+key);
          next();
        } catch { res.status(503).end(); }
        return;
      }
      const confirmedUrl = getConfirmedR2ObjectUrl(`uploads/${cleanPath}`);
      if (confirmedUrl) {
        res.setHeader('Cache-Control', 'private, no-store');
        res.redirect(302, confirmedUrl);
        return;
      }
    }
    next();
  };
  const r2UploadFallback: express.RequestHandler = (req, res) => {
    const cleanPath = req.path.replace(/^\/+/, '');
    if (cleanPath && !cleanPath.includes('..') && !cleanPath.includes('\\')) {
      const r2Url = getR2FallbackUrl(`uploads/${cleanPath}`);
      if (r2Url) { res.redirect(302, r2Url); return; }
    }
    res.status(404).end();
  };
  // Completed video results are public; other uploads still require authorization.
  // Only authorized requests reach R2 delivery, including previews and Range reads.
  app.use('/uploads', protectUploads, mediaPreviews(uploadDir), historyImageRead, r2PreferredRedirect, h264Uploads(uploadDir), express.static(uploadDir, { fallthrough:true, cacheControl:false }), r2UploadFallback);
  app.use('/api/uploads', protectUploads, mediaPreviews(uploadDir), historyImageRead, r2PreferredRedirect, h264Uploads(uploadDir), express.static(uploadDir, { fallthrough:true, cacheControl:false }), r2UploadFallback);

  // OpenAI 兼容代理层（不走 /api 前缀）
  app.use('/v1', privateReferences, v1Routes);

  // API 路由（认证接口额外加严格限流）
  app.use('/api/auth', authLimiter, authRoutes);
  if (predictionsEnabled()) {
    const { predictionRouter, startPredictions } = await import('./routes/prediction.js');
    startPredictions();
    app.use('/api/predictions', predictionRouter);
  }
  app.use('/api/analysis', privateReferences, analysisRoutes);
  app.use('/api/proxy', proxyRoutes);
  app.use('/api/admin/billing-reservations', billingAdminRoutes);
  app.use('/api/admin/redemption-codes', redemptionCodeAdminRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/admin/channels', channelRoutes);
  app.use('/api/admin/tokens', tokenRoutes);
  app.use('/api/admin/pricing', pricingRoutes);
  app.use('/api/music', musicRoutes);
  app.use('/api/admin/music',musicAdminRoutes);
  app.use('/api/video', privateReferences, webUndoMiddleware, videoRoutes);
  app.use('/api/video-batches', videoBatchRoutes);
  app.use('/api/image-gen', privateReferences, webUndoMiddleware, imageGenRoutes);
  app.use('/api/tokens', userTokenRoutes);
  app.use('/api/developer', developerRoutes);
  app.use('/api/chat', websiteChatRoutes);
  app.use('/api/org', orgRoutes);
  app.use('/api/contents', contentRoutes);
  app.use('/api/feedback', feedbackRoutes);
  app.use('/api/canvas', canvasRoutes);
  app.use('/api/media', mediaRoutes);
  app.use('/api/spending', spendingRoutes);
  app.use('/api/skills', skillsRoutes);
  app.use('/api/showcase', showcaseRoutes);
  app.use('/api/redemption-codes', redemptionCodeRoutes);
  app.use('/demo', videoReconstructionRoutes);
  app.use('/api/video-reconstruction', videoReconstructionRoutes);

  // 公开设置接口（联系方式等）
  app.get('/api/settings', (req, res) => {
    try {
      res.json(AdminService.getPublicSettings());
    } catch { res.json({}); }
  });

  // Vite 中间件 (开发模式) or 静态文件 (生产模式)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      root: path.resolve(process.cwd(), 'client'),
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'client', 'dist');
    // Vite asset filenames contain a content hash and can be cached forever.
    app.use('/assets', express.static(path.join(distPath, 'assets'), {
      immutable: true,
      maxAge: '1y',
    }));
    // Cache static imagery and large local ONNX face-processing models so
    // repeat visits skip re-downloading ~21 MB of static assets.
    for (const dir of ['brand', 'showcase', 'comic-styles']) {
      app.use(`/${dir}`, express.static(path.join(distPath, dir), {
        maxAge: '7d',
      }));
    }
    app.use('/face-processing', express.static(path.join(distPath, 'face-processing'), {
      maxAge: '30d',
    }));
    // Keep index.html and other unhashed files revalidatable so deployments
    // are picked up without leaving users on an old application shell.
    app.use(express.static(distPath, { maxAge: 0 }));
    // SPA fallback：仅非 API 路径返回 index.html
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/v1')) {
        return res.status(404).json({ error: 'Not found' });
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // 全局错误处理
  app.use(errorHandler);

  return app;
}
