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
  if (!key) return false;
  const {redirectMedia}=await import('./r2Delivery.js');
  if (await redirectMedia(req,res,key,filename)) return true;
  if (req.query.local === '1') return false;
  const replica = confirmedReplica(key);
  const url = replica?.public_url;
  if (!url?.startsWith('https://')) return false;
  if (await streamReplica(req,res,key,url,replica.size_bytes,filename)) return true;
  if (replica.bucket_id==null || res.destroyed) return false;
  const { signedOrigin }=await import('./r2StorageService.js');
  const origin=signedOrigin(key,req.method==='HEAD'?'HEAD':'GET');
  return origin ? streamReplica(req,res,key,origin.url,replica.size_bytes,filename,origin.headers) : false;
}

async function streamReplica(req:Request,res:Response,key:string,url:string,expected:number,filename?:string,headers:Record<string,string>={}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  const range = req.headers.range;
  let timer = setTimeout(abort, 4500);
  try {
    const response = await fetch(url, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET', signal: controller.signal, redirect: 'error',
      headers: { ...headers, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
    });
    const type = response.headers.get('content-type')?.split(';')[0];
    const length = Number(response.headers.get('content-length'));
    const part = response.headers.get('content-range');
    const bounds = part?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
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
    if (root===path.resolve('data/uploads') && videoKey(local)) {
      (await import('./r2StorageService.js')).retainWorkingCopy(videoKey(local));
    }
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

// Legacy remote result URLs and the token API still need a stable storage key.
// This runs only after the route has authorized the original source.
export async function redirectRemoteVideo(req:Request,res:Response,url:string,headers:Record<string,string>,filename?:string) {
  if (!/^https?:\/\//i.test(url)) return false;
  const {edgeEnabled,transferMedia}=await import('./r2Edge.js');
  if (!edgeEnabled()) return false;
  const {mediaFetch}=await import('./mediaTransport.js');
  const key=await transferMedia({kind:'video',identity:JSON.stringify(['remote',url,headers]),prefix:'uploads/videos/video_remote'},async()=>{
    const reply=await mediaFetch(url,{headers});
    if (!reply.ok) throw Error('上游视频读取 HTTP '+reply.status);
  });
  if (!await serveReplica(req,res,'/'+key,filename)) throw Error('R2 视频暂不可用');
  return true;
}
