import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { authMiddleware, type AuthRequest } from '../middleware/auth.js';
import { MAX_SOURCE_VIDEO_BYTES, VIDEO_CHUNK_BYTES } from '../../shared/videoUpload.js';

const root = () => path.resolve('data/video-inbox');
const active = new Set<string>();
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const mime = new Set(['video/mp4','video/quicktime','video/webm','video/x-msvideo','video/avi']);
const router = Router();
const filePart = multer({ storage: multer.memoryStorage(), limits: {
  files: 1, fileSize: VIDEO_CHUNK_BYTES + 1, fields: 4, fieldSize: 1024,
} }).single('chunk');

function key(req: AuthRequest) {
  const id = req.body?.uploadId;
  const size = Number(req.body?.total ?? req.body?.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_SOURCE_VIDEO_BYTES) throw fail('原片最大 5 GB', 413);
  if (!req.userId || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw fail('上传编号无效');
  return path.join(root(), req.userId + '-' + id + '-' + size + '.part');
}

async function locked<T>(name: string, run: () => Promise<T>) {
  if (active.has(name)) throw fail('文件正在写入，请稍后续传', 409);
  active.add(name);
  try { return await run(); } finally { active.delete(name); }
}

export async function cleanupVideoUploads(now = Date.now()) {
  const folder = root();
  const files = await fs.readdir(folder).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
  for (const file of files) {
    if (!/^(?:\d+-[a-f0-9]{64}-\d+\.part|[a-f0-9-]{36}\.source)$/.test(file)) continue;
    const name = path.join(folder, file);
    const st = await fs.stat(name).catch(() => null);
    if (st && !active.has(name) && now - st.mtimeMs > 24 * 3600_000) await fs.rm(name, { force: true });
  }
}

router.post('/status', authMiddleware, async (req: AuthRequest, res, next) => {
  try {
    const name = key(req);
    const offset = await locked(name, async () => {
      const size = (await fs.stat(name).catch(e => { if (e.code === 'ENOENT') return null; throw e; }))?.size || 0;
      if (size === Number(req.body.total) || size % VIDEO_CHUNK_BYTES === 0) return size;
      // A killed process may have persisted only the start of a block.
      const complete = size - size % VIDEO_CHUNK_BYTES;
      await fs.truncate(name, complete);
      return complete;
    });
    res.json({ offset });
  } catch (e) { next(e); }
});

router.post('/chunk', authMiddleware, filePart, async (req: AuthRequest, res, next) => {
  try {
    const name = key(req);
    const offset = Number(req.body.offset);
    const total = Number(req.body.total);
    const buf = req.file?.buffer;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % VIDEO_CHUNK_BYTES !== 0
      || !buf?.length || buf.length !== Math.min(total - offset, VIDEO_CHUNK_BYTES)
      || offset + buf.length > total || createHash('sha256').update(buf).digest('hex') !== req.body.digest) {
      throw fail('分片长度或校验值无效');
    }
    const end = await locked(name, async () => {
      await fs.mkdir(root(), { recursive: true });
      const st = await fs.stat(name).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
      if ((st?.size || 0) !== offset) throw fail('分片位置变化，请重新获取上传进度', 409);
      const disk = await fs.statfs(root());
      if (disk.bavail * disk.bsize < total - offset + 256 * 1024 ** 2) throw fail('剩余磁盘空间不足，请联系管理员', 507);
      await fs.appendFile(name, buf, { mode: 0o600 });
      return offset + buf.length;
    });
    res.json({ offset: end });
  } catch (e) { next(e); }
});

// Small files and existing clients keep using multipart. A completed upload is
// atomically consumed once, before any job, charge or third-party call.
const direct = multer({ dest: root(), limits: { files: 1, fileSize: MAX_SOURCE_VIDEO_BYTES + 1 } }).single('file');
export const sourceVideo: RequestHandler = (req: AuthRequest, res, next) => {
  if (req.is('multipart/form-data')) {
    return direct(req, res, err => {
      if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '原片最大 5 GB' });
      if (err) return next(err);
      if (req.file) {
        const filePath = req.file.path;
        res.once('close', () => { void fs.rm(filePath, { force: true }).catch(() => {}); });
      }
      next();
    });
  }
  void (async () => {
    const name = key(req);
    const { size, filename, mimetype } = req.body;
    if (req.body.total !== undefined) throw fail('视频信息无效');
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_SOURCE_VIDEO_BYTES ||
      typeof filename !== 'string' || !mime.has(mimetype)) throw fail('视频信息无效');
    const dest = path.join(root(), randomUUID() + '.source');
    await locked(name, async () => {
      const st = await fs.stat(name).catch(() => null);
      if (st?.size !== size) throw fail('视频上传尚未完成或已使用，请核实任务状态', 409);
      await fs.rename(name, dest);
    });
    req.file = { originalname: path.basename(filename).slice(0,200), path: dest, mimetype, size } as Express.Multer.File;
    res.once('close', () => { void fs.rm(dest, { force: true }).catch(() => {}); });
    next();
  })().catch(next);
};
export default router;
