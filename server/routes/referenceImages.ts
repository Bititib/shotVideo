import { raw, Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { REFERENCE_IMAGE_CHUNK_BYTES, REFERENCE_IMAGE_FAST_CHUNK, REFERENCE_IMAGE_INPUT_BYTES } from '../../shared/referenceImage.js';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { compressReferenceImage } from '../services/referenceImageCompression.js';

// Never expose original files through /uploads or include them in generation JSON.
const inbox = path.resolve('data/reference-image-inbox');
const reserveBytes = 256 * 1024 ** 2;
const expiry = 20 * 60_000;
const maxUploadsPerUser = 3;
const inFlight = new Set<string>();
const chunk = raw({ type: 'application/octet-stream', limit: REFERENCE_IMAGE_FAST_CHUNK, inflate: false });
const numberParam = (value: unknown) => typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const part = /^\d+-[a-f0-9-]{36}-\d+-\d+-\d+\.part$/;

export async function cleanupReferenceImageUploads(now = Date.now(), root = inbox) {
  const names = await fs.readdir(root).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
  for (const name of names) {
    if (!part.test(name)) continue;
    const file = path.join(root, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat && now - stat.mtimeMs > expiry && !inFlight.has(file)) await fs.rm(file, { force: true });
  }
}

function rasterHeader(bytes: Buffer) {
  const prefix = bytes.toString('hex', 0, 4);
  return prefix.startsWith('ffd8ff') || prefix === '89504e47' || prefix === '47494638'
    || prefix === '49492a00' || prefix === '4d4d002a'
    || (prefix === '52494646' && bytes.toString('ascii', 8, 12) === 'WEBP')
    || bytes.toString('ascii', 4, 8) === 'ftyp';
}

export function referenceImageRoutes(root = inbox) {
  const router = Router();
  const cancelled = new Set<string>();
  type Result = Awaited<ReturnType<typeof compressReferenceImage>>;
  const ready = new Map<string, { result: Result; offset: number; timer: NodeJS.Timeout }>();
  function remember(file: string, offset: number, result: Result) {
    const entry = { result, offset, timer: setTimeout(() => ready.delete(file), 120000).unref() };
    clearTimeout(ready.get(file)?.timer);
    ready.set(file, entry);
    let bytes = 0;
    for (const [key, value] of [...ready].reverse()) {
      bytes += value.result.data.length;
      if (bytes > 32 * 1024 ** 2 || ready.size > 128 && key === ready.keys().next().value) {
        clearTimeout(value.timer);
        ready.delete(key);
      }
    }
  }
  router.route('/chunk').post(authMiddleware, handle).delete(authMiddleware, handle);
  async function handle(req: AuthRequest, res: import('express').Response, next: import('express').NextFunction) {
    res.set('Cache-Control', 'no-store');
    const { uploadId } = req.query;
    const total = numberParam(req.query.total);
    const offset = numberParam(req.query.offset);
    const maxDimension = numberParam(req.query.maxDimension);
    const maxBytes = numberParam(req.query.maxBytes);
    if (!req.userId || !Number.isSafeInteger(req.userId) || typeof uploadId !== 'string' || !uuid.test(uploadId)) {
      return res.status(400).json({ error: '参考图上传编号无效' });
    }
    if (!(total > 0 && total <= REFERENCE_IMAGE_INPUT_BYTES)) {
      return res.status(413).json({ error: '单张参考图须在 500 MB 以内' });
    }
    if (!(offset >= 0 && offset < total) || offset % REFERENCE_IMAGE_CHUNK_BYTES !== 0
      || !(maxDimension >= 1 && maxDimension <= 4096) || !(maxBytes >= 1 && maxBytes <= 10 * 1024 ** 2)) {
      return res.status(400).json({ error: '参考图分片位置或压缩参数无效' });
    }
    // This is the local spool, before galleries, R2 publication or billing.
    const trace = uploadId.slice(0, 8).toLowerCase();
    const requiredBytes = total - offset + reserveBytes;
    let stage = 'receive', reason = '';
    let availableBytes: number | undefined, freeInodes: number | undefined;
    const started = Date.now();
    const log = (event: string, status?: number) => {
      const record = JSON.stringify({ at: new Date().toISOString(), trace, event, stage, status, reason,
        total, offset, reserveBytes, requiredBytes, availableBytes, freeInodes, elapsedMs: Date.now() - started });
      if (status && status >= 400) console.warn('[reference-upload]', record);
      else console.info('[reference-upload]', record);
    };
    const checkSpace = async () => {
      const disk = await fs.statfs(root);
      availableBytes = disk.bavail * disk.bsize;
      freeInodes = disk.ffree;
      return availableBytes >= requiredBytes;
    };
    res.set('X-Upload-Trace', trace);
    res.once('finish', () => {
      if (res.statusCode >= 400) log('failed', res.statusCode);
      else if (req.method === 'DELETE') log('cancelled', res.statusCode);
      else if (res.get('X-Image-Width')) log('completed', res.statusCode);
    });
    res.once('close', () => { if (!res.writableFinished) log('disconnected'); });
    const owner = req.userId + '-';
    const file = path.join(root, [owner + uploadId.toLowerCase(), total, maxDimension, maxBytes].join('-') + '.part');
    if (req.method === 'DELETE') {
      clearTimeout(ready.get(file)?.timer);
      ready.delete(file);
      if (inFlight.has(file)) cancelled.add(file);
      else await fs.rm(file, { force: true });
      return res.sendStatus(204);
    }
    if (!req.is('application/octet-stream')) return res.status(415).json({ error: '请使用二进制图片分片' });
    const size = req.query.fast === '1' ? REFERENCE_IMAGE_FAST_CHUNK : REFERENCE_IMAGE_CHUNK_BYTES;
    const send = (result: Result) => {
      res.set({ 'X-Image-Width': String(result.info.width), 'X-Image-Height': String(result.info.height) });
      res.type('image/jpeg').send(result.data);
    };
    if (inFlight.has(file)) return res.status(409).json({ busy: true, error: '此图片分片正在处理，请勿重复上传' });
    if (inFlight.size >= 16 || [...inFlight].filter(name => path.basename(name).startsWith(owner)).length >= maxUploadsPerUser) {
      return res.status(429).json({ error: '同时上传的图片过多，请稍后再试' });
    }
    inFlight.add(file);
    try {
      await new Promise<void>((resolve, reject) => chunk(req, res, e => e ? reject(e) : resolve()));
      const bytes: Buffer = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length !== Math.min(total - offset, size)) {
        return res.status(400).json({ error: '参考图分片长度不正确' });
      }
      const saved = ready.get(file);
      if (saved && saved.offset === offset && offset + bytes.length === total) return send(saved.result);
      stage = 'staging';
      if (offset === 0) {
        if (!rasterHeader(bytes)) return res.status(415).json({ error: '无法识别参考图格式，请选择有效图片' });
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        // Count files and concurrent reservations together, including abandoned
        // uploads from before a restart. Prevent one client filling the disk.
        const names = new Set((await fs.readdir(root)).filter(name => part.test(name)));
        for (const active of inFlight) if (path.dirname(active) === root) names.add(path.basename(active));
        if (names.size > 32 || [...names].filter(name => name.startsWith(owner)).length > maxUploadsPerUser) {
          return res.status(429).json({ error: '未完成的参考图上传过多，请稍后再试' });
        }
      }
      const stat = await fs.stat(file).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
      if (stat ? stat.size !== offset : offset !== 0) {
        return res.status(409).json({ offset: stat?.size, error: '图片上传已过期或分片顺序不正确，请重新选择图片' });
      }
      stage = 'space';
      if (!await checkSpace()) {
        log('low-space-recheck');
        // Never delete a live partial upload on a single low reading.
        await cleanupReferenceImageUploads(Date.now(), root).catch(() => log('cleanup-failed'));
        await delay(350);
        if (!await checkSpace()) {
          reason = 'LOW_LOCAL_SPACE';
          await fs.rm(file, { force: true });
          return res.status(507).json({ code: reason, trace,
            error: '服务器本地暂存空间不足，请稍后重新上传（诊断号 ' + trace + '）' });
        }
        log('space-recovered');
      }
      if (offset === 0) log('started');
      stage = 'write';
      await fs.appendFile(file, bytes, { flag: offset === 0 ? 'wx' : 'a', mode: 0o600 });
      const end = offset + bytes.length;
      if (end < total) return res.json({ offset: end });

      if (cancelled.has(file)) return res.sendStatus(204);
      stage = 'compress';
      let result: Result;
      try {
        result = await compressReferenceImage(file, maxDimension, maxBytes);
      } catch (e) {
        if (['ENOSPC','EDQUOT'].includes((e as NodeJS.ErrnoException).code || '')) throw e;
        const message = String((e as Error).message);
        const error = /pixel limit/.test(message) ? '图片像素总数过大，请缩小到 2.68 亿像素以内'
          : /heif|heic|hevc/i.test(message) ? '无法解码此 HEIC/HEIF 照片，请先另存为 JPG'
          : /byte limit/.test(message) ? '图片无法压缩到指定的大小，请降低分辨率'
          : /timeout/i.test(message) ? '图片解码耗时过长，请降低分辨率'
          : '无法解码参考图，请检查图片内容或另存为 JPG、PNG 后重试';
        reason = error;
        return res.status(422).json({ error });
      } finally {
        await fs.rm(file, { force: true });
      }
      if (cancelled.has(file)) return res.sendStatus(204);
      if (req.query.resume === '1') remember(file, offset, result);
      send(result);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code || '';
      reason = /^[A-Z_]{2,24}$/.test(code) ? code : 'UPLOAD_ERROR';
      if (!res.headersSent && (code === 'ENOSPC' || code === 'EDQUOT')) {
        await checkSpace().catch(() => {});
        await fs.rm(file, { force: true }).catch(() => {});
        return res.status(507).json({ code, trace,
          error: '服务器本地磁盘写入空间或配额不足，请联系管理员（诊断号 ' + trace + '）' });
      }
      if (!res.headersSent) next(e);
    } finally {
      if (cancelled.delete(file)) await fs.rm(file, { force: true }).catch(() => {});
      inFlight.delete(file);
    }
  }
  return router;
}
