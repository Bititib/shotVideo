import { registerLocalTask } from './r2LocalTasks.js';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { confirmedReplica, verifiedFile, signedOrigin, retainWorkingCopy } from './r2StorageService.js';

const pending = new Map<string,Promise<void>>();
const waiting: Array<()=>void> = [];
let active=0;
export async function withRestoreSlot<T>(run:()=>Promise<T>) {
  if (active >= 3) {
    if (waiting.length>=64) throw Error('素材读取繁忙，请稍后重试');
    await new Promise<void>(resolve=>waiting.push(resolve));
  } else active++;
  try { return await run(); }
  finally {
    const next=waiting.shift();
    if (next) next(); else active--;
  }
}

/** Only call after authorization. Restore the exact indexed bytes; never fetch a caller URL. */
export async function ensureWorkingFile(resource:string) {
  const key = resource.replace(/^\/(?:api\/)?/, '');
  if (!/^(uploads|reference-assets)\/(?:[\w-]+\/)*[\w.-]+$/.test(key) || key.includes('..')) return;
  retainWorkingCopy(key);
  const bound = verifiedFile(key);
  const replica = bound || confirmedReplica(key);
  if (!replica) return;
  const root = key.startsWith('reference-assets/')
    ? path.resolve(process.env.PUBLIC_REFERENCE_DIR || 'data/public-reference-assets') : path.resolve('data/uploads');
  const file = path.resolve(root, key.slice(key.indexOf('/') + 1));
  if (fs.existsSync(file)) return;
  if (pending.has(key)) return pending.get(key);
  const work = withRestoreSlot(async () => {
    const signed = signedOrigin(key);
    if (!signed && !bound) return;
    await fs.promises.mkdir(root,{recursive:true});
    const base = await fs.promises.realpath(root);
    let parent = base;
    for (const segment of key.split('/').slice(1,-1)) {
      const dir = path.join(parent,segment);
      await fs.promises.mkdir(dir).catch(e => { if (e.code!=='EEXIST') throw e; });
      parent = await fs.promises.realpath(dir);
      if (!parent.startsWith(base+path.sep)) throw Error('素材目录无效');
    }
    const disk = await fs.promises.statfs(parent);
    if (replica.size_bytes <= 0 || disk.bavail*disk.bsize < replica.size_bytes+256*1024**2) throw Error('素材暂存空间不足');
    const tmp = path.join(parent,'.'+randomUUID()+'.part');
    for (const source of [signed, bound && {url:bound.public_url,headers:{}}]) {
      if (!source) continue;
      try {
        const response = await fetch(source.url,{headers:source.headers,redirect:'error',signal:AbortSignal.timeout(120000)});
        if (response.status!==200 || response.headers.has('content-range') || !response.body) {
          await response.body?.cancel();
          continue;
        }
        const hash = createHash('sha256');
        let bytes = 0;
        await pipeline(Readable.fromWeb(response.body as any),async function*(chunks) {
          for await (const chunk of chunks) {
            bytes += chunk.length;
            if (bytes > replica.size_bytes) throw Error('素材长度不符');
            hash.update(chunk);
            yield chunk;
          }
        },fs.createWriteStream(tmp,{flags:'wx',mode:0o600}));
        if (bytes!==replica.size_bytes || (bound && hash.digest('hex')!==bound.digest)
            || confirmedReplica(key)?.public_url!==replica.public_url) continue;
        await fs.promises.link(tmp,file).then(async () => {
          // Dropping the temporary hard link changes ctime. Record the final inode.
          await fs.promises.unlink(tmp);
          if (bound) registerLocalTask(file,key,'working');
        },e=>{if(e.code!=='EEXIST') throw e;});
        retainWorkingCopy(key);
        return;
      } catch { /* retry the verified CDN replica */ }
      finally { await fs.promises.rm(tmp,{force:true}); }
    }
    throw Error('R2 素材读取或校验失败，请稍后重试');
  });
  pending.set(key,work);
  try { await work; } finally { pending.delete(key); }
}

export async function prepareStoredReference(resource:string) {
  const {ensureHistoryImage,imageResource} = await import('./historyImageRestore.js');
  if (imageResource(resource)) {
    retainWorkingCopy(resource.slice(1));
    if (verifiedFile(resource.slice(1))) {
      try { await ensureWorkingFile(resource); return; } catch { /* allow historical recovery */ }
    }
    await ensureHistoryImage(resource);
  } else await ensureWorkingFile(resource);
}

export async function restorePreview(key:string,res:import('express').Response,kind:string) {
  const meta = verifiedFile(key);
  const origin = signedOrigin(key);
  if (!meta || meta.size_bytes>8*1024**2) return false;
  for (const source of [origin,{url:meta.public_url,headers:{}}]) {
    if (!source) continue;
    try {
      const response=await fetch(source.url,{headers:source.headers,redirect:'error',signal:AbortSignal.timeout(8000)});
      if (response.status!==200 || Number(response.headers.get('content-length'))!==meta.size_bytes) {
        await response.body?.cancel();
        continue;
      }
      const bytes=Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex')!==meta.digest) continue;
      res.type(kind==='image'?'image/webp':'image/jpeg').send(bytes);
      return true;
    } catch { /* try verified public URL */ }
  }
  return false;
}
