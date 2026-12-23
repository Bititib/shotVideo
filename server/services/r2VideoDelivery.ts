import type { Request, Response } from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { confirmedReplica, getConfirmedR2ObjectUrl } from './r2StorageService.js';
import { resolveBatchArchiveFile } from './videoBatchArchive.js';
import { cacheVideoForDelivery, prepareVideoForDelivery } from './videoCompatibilityService.js';

export function videoKey(source: string) {
  const key = source.replace(/^\/(?:api\/)?uploads\//, 'uploads/');
  return /^uploads\/.+\.(mp4|webm|mov|mkv|m4v)$/i.test(key)
    && !/[\\?#\0]/.test(key) && !key.split('/').some(p => !p || p === '.' || p === '..') ? key : '';
}

// Called only AFTER protectUploads / protectVideoSource. The client cannot choose
// the remote host. Never forward session headers, cookies or resolve redirects.
export async function serveReplica(req: Request, res: Response, source: string, filename?: string) {
  const key = videoKey(source);
  if (!key || req.query.local === '1') return false;
  const replica = confirmedReplica(key);
  const url = replica?.public_url;
  if (!url?.startsWith('https://')) return false;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  const range = req.headers.range;
  let timer = setTimeout(abort, 4500);
  try {
    const response = await fetch(url, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET', signal: controller.signal, redirect: 'error',
      headers: { 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
    });
    const type = response.headers.get('content-type')?.split(';')[0];
    const length = Number(response.headers.get('content-length'));
    const part = response.headers.get('content-range');
    const bounds = part?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const expected = replica?.size_bytes;
    if (!expected || (!range && length !== expected) || (range && (!bounds || Number(bounds[3]) !== expected
        || Number(bounds[2]) - Number(bounds[1]) + 1 !== length || Number(bounds[2]) >= expected
        || (range.match(/^bytes=(\d+)-/) && Number(range.slice(6).split('-')[0]) !== Number(bounds[1]))))) return false;
    if (response.status !== (range ? 206 : 200) || !length || !(type?.startsWith('video/') || type === 'application/octet-stream')) return false;
    const reader = response.body?.getReader();
    const first = await reader?.read();
    if (req.method !== 'HEAD' && (!first || first.done || !reader)) return false;
    clearTimeout(timer);
    if (filename) res.attachment(filename.replace(/\.(mp4|webm|mov|mkv|m4v)$/i,'') + path.extname(key));
    res.status(response.status).type(type === 'application/octet-stream' ? path.extname(key) : type);
    res.set('Content-Length', String(length)).set('Accept-Ranges','bytes');
    if (range && part) res.set('Content-Range', part);
    if (!first || first.done || !reader) { res.end(); return true; }
    async function* stream() {
      yield first!.value;
      for (;;) {
        timer = setTimeout(abort, 30000);
        const chunk = await reader!.read();
        clearTimeout(timer);
        if (chunk.done) return;
        yield chunk.value;
      }
    }
    await pipeline(Readable.from(stream()), res);
    return true;
  } catch {
    // Never splice a second source into a partially sent response.
    if (res.headersSent || res.destroyed) { res.destroy(); return true; }
    return false;
  } finally {
    clearTimeout(timer);
    res.off('close', abort);
    abort();
  }
}

export async function videoForArchive(source: string, root: string) {
  const local = source.replace(/^\/api\/uploads\//, '/uploads/');
  try {
    return await prepareVideoForDelivery(resolveBatchArchiveFile(local, root));
  } catch (error) {
    const { uploadPath } = await import('./uploadAccess.js');
    const key = videoKey(uploadPath(local) || local);
    const url = key && getConfirmedR2ObjectUrl(key);
    if (url?.startsWith('https://')) {
      try { return await cacheVideoForDelivery(url, {}); } catch { /* try original below */ }
    }
    if (!key || root !== path.resolve('data/uploads')) throw error;
    const { restoreMissingVideo } = await import('./historyVideoRestore.js');
    await restoreMissingVideo('/' + key);
    return prepareVideoForDelivery(resolveBatchArchiveFile(local, root));
  }
}
