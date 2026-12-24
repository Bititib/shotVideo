import { registerLocalTask, finishLocalTask, sameLocalFile, type LocalTask } from './r2LocalTasks.js';
import { edgeReadUrl, edgeRecord, readEdgeBytes, forgetMusicSource } from './r2Edge.js';
import type { Response } from 'express';
import { withRestoreSlot } from './r2WorkingFiles.js';
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sqlite } from '../db/index.js';
import { confirmedReplica, isR2ActiveForUploads, isR2ActiveForReferences, leased, mappedBucket, indexEncryptedCopy,
  r2CleanupEnabled, retainWorkingCopy, signedOrigin, uploadBufferToR2, deleteObjectFromR2 } from './r2StorageService.js';

// Private inputs and Suno recordings must remain private even on CDN-enabled buckets.
// Keep per-object keys exclusively in the existing persistent database.
type RecordInfo = {object_key:string; secret:Buffer; digest:string; verified:number};
const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
export const privateRoots = () => [
  {root:path.resolve(process.env.MEDIA_STORAGE_DIR || 'data/private-media'),prefix:'media/',match:/^[a-f0-9-]{36}\.bin$/},
  {root:path.resolve('data/private-music/results'),prefix:'results/',match:/^[\w-]+\.mp3$/},
  {root:path.resolve('data/private-music/sources'),prefix:'sources/',match:/^[a-f0-9-]{36}$/},
];

function localKey(file:string) {
  const root = privateRoots().find(r=>path.dirname(path.resolve(file))===r.root && r.match.test(path.basename(file)));
  if (!root) throw Error('私有素材路径无效');
  return root.prefix + path.basename(file);
}
function lookup(key:string) {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='r2_private_files'").get()) return;
  return sqlite.prepare('SELECT * FROM r2_private_files WHERE local_key=?').get(key) as RecordInfo|undefined;
}
function decrypt(bytes:Buffer,info:RecordInfo,key:string) {
  const cipher = createDecipheriv('aes-256-gcm',info.secret,bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(key));
  cipher.setAuthTag(bytes.subarray(12,28));
  const plain = Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);
  if (hash(plain)!==info.digest) throw Error('私有素材内容不一致');
  return plain;
}

async function download(info:RecordInfo,key:string) {
  const signed = signedOrigin(info.object_key);
  const mapped = confirmedReplica(info.object_key);
  if (!signed || !mapped || mapped.size_bytes>101*1024**2) throw Error('私有素材存储不可用');
  for (const source of [signed,{url:mapped.public_url,headers:{}}]) {
    try {
      const result = await fetch(source.url,{headers:source.headers,signal:AbortSignal.timeout(120000),redirect:'error'});
      if (result.status!==200 || Number(result.headers.get('content-length'))!==mapped.size_bytes) {
        await result.body?.cancel();
        continue;
      }
      return decrypt(Buffer.from(await result.arrayBuffer()),info,key);
    } catch { /* retry the encrypted CDN object */ }
  }
  throw Error('私有素材读取或校验失败');
}

// Recheck a working copy against its original location without uploading it.
export async function releasePrivateCopy(file:string, task:LocalTask) {
  const key=localKey(file);
  const remote=edgeRecord(key);
  const info=lookup(key);
  if (remote) {
    const head=await fetch(edgeReadUrl(key)!,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(8000)});
    if (!head.ok || Number(head.headers.get('content-length'))!==remote.size ||
        hash(await fs.readFile(file))!==remote.digest || edgeRecord(key)?.object_key!==remote.object_key) return;
  } else if (info?.verified) {
    if (hash(await download(info,key))!==info.digest || hash(await fs.readFile(file))!==info.digest ||
        lookup(key)?.object_key!==info.object_key) return;
  } else return;
  if (r2CleanupEnabled() && !leased(key) && sameLocalFile(task,file)) {
    await fs.unlink(file);
    finishLocalTask(task);
  }
}

let queue = Promise.resolve();
export function mirrorPrivate(file:string) {
  const key=localKey(file);
  const enabled=key.startsWith('results/') ? isR2ActiveForUploads : isR2ActiveForReferences;
  if (!enabled() || edgeRecord(key) || lookup(key)?.verified) return Promise.resolve();
  const pending=registerLocalTask(file,key,'retry');
  const task=queue.then(async()=>{
    if (!pending || !enabled() || !sameLocalFile(pending,file) || edgeRecord(key) || lookup(key)?.verified) return;
    const before=await fs.lstat(file);
    if (!before.isFile() || !before.size || before.size>100*1024**2) return;
    const plain=await fs.readFile(file);
    const digest=hash(plain);
    sqlite.prepare('INSERT OR IGNORE INTO r2_private_files(local_key,object_key,secret,digest) VALUES(?,?,?,?)')
      .run(key,'sealed/'+randomUUID()+'.bin',randomBytes(32),digest);
    const info=lookup(key)!;
    if (digest!==info.digest) throw Error('文件发生变化');
    // Reuse the same nonce only for an identical immutable plaintext/key pair.
    const nonce=createHash('sha256').update(info.object_key).digest().subarray(0,12);
    const cipher=createCipheriv('aes-256-gcm',info.secret,nonce);
    cipher.setAAD(Buffer.from(key));
    const encrypted=cipher.update(plain);
    cipher.final();
    const bytes=Buffer.concat([nonce,cipher.getAuthTag(),encrypted]);
    const temp=file+'.'+randomUUID()+'.sealed';
    try {
      await fs.writeFile(temp,bytes,{flag:'wx',mode:0o600});
      const url=confirmedReplica(info.object_key)?.public_url || await uploadBufferToR2(bytes,info.object_key,
        'application/octet-stream',{createOnly:true,deferIndex:true,timeoutMs:120000});
      await indexEncryptedCopy(temp,info.object_key,url,bytes.length);
      decrypt(bytes,info,key);
      if (!enabled() || !sameLocalFile(pending,file) || !signedOrigin(info.object_key)) return;
      const saved=sqlite.prepare('UPDATE r2_private_files SET verified=1 WHERE local_key=? AND object_key=? AND digest=?')
        .run(key,info.object_key,digest);
      if (!saved.changes) return;
      const now=await fs.lstat(file);
      if (now.ino===before.ino && now.ctimeMs===before.ctimeMs && now.mtimeMs===before.mtimeMs &&
          now.size===before.size && r2CleanupEnabled() && enabled() && sameLocalFile(pending,file) && !leased(key) &&
          lookup(key)?.object_key===info.object_key) await fs.unlink(file);
    } finally { await fs.rm(temp,{force:true}); }
    finishLocalTask(pending);
  }).catch(error=>{
    if (error?.code!=='ENOENT') console.warn('[r2-private] 私有文件未完成校验，保留本地原件等待重试');
  });
  queue=task;
  return task;
}

const restoring=new Map<string,Promise<void>>();
export async function ensurePrivateFile(file:string) {
  if (!privateRoots().some(r=>path.dirname(path.resolve(file))===r.root && r.match.test(path.basename(file)))) return file;
  const key=localKey(file);
  retainWorkingCopy(key);
  if (await fs.stat(file).then(s=>s.isFile(),()=>false)) return file;
  const info=lookup(key);
  const remote=edgeRecord(key);
  if (!info?.verified && !remote) return file;
  if (!restoring.has(key)) {
    const work=withRestoreSlot(async()=>{
      await fs.mkdir(path.dirname(file),{recursive:true});
      const disk=await fs.statfs(path.dirname(file));
      const size=remote?.size || (info && confirmedReplica(info.object_key)?.size_bytes) || 0;
      if (disk.bavail*disk.bsize < size+256*1024**2) throw Error('素材暂存空间不足');
      const plain=remote?await readEdgeBytes(key):await download(info!,key);
      if (!plain) throw Error('私有素材读取失败');
      const temp=file+'.'+randomUUID()+'.tmp';
      try {
        await fs.writeFile(temp,plain,{flag:'wx',mode:0o600});
        if (remote ? edgeRecord(key)?.digest!==remote.digest : lookup(key)?.object_key!==info!.object_key) throw Error('素材已变更');
        await fs.link(temp,file).then(async () => {
          await fs.unlink(temp);
          registerLocalTask(file,key,'working');
        },e=>{if(e.code!=='EEXIST') throw e;});
      } finally {await fs.rm(temp,{force:true});}
    }).finally(()=>restoring.delete(key));
    restoring.set(key,work);
  }
  await restoring.get(key);
  return file;
}

export async function forgetPrivateFile(file:string) {
  if (!privateRoots().some(r=>path.dirname(path.resolve(file))===r.root && r.match.test(path.basename(file)))) return;
  const key=localKey(file);
  await forgetMusicSource(key);
  const info=lookup(key);
  if (!info) return;
  const bucket=mappedBucket(info.object_key);
  sqlite.prepare('DELETE FROM r2_private_files WHERE local_key=?').run(key);
  if (bucket) await deleteObjectFromR2(info.object_key,{...bucket,enabled:true,storeUploads:true,storeReferences:true})
    .catch(()=>console.warn('[r2-private] 已移除解密密钥，密文尚未移除'));
}

export async function musicDeliveryFile(file:string) {
  if (path.dirname(file)===path.resolve('data/uploads/music')) {
    await (await import('./r2WorkingFiles.js')).ensureWorkingFile('/uploads/music/'+path.basename(file));
    return file;
  }
  return ensurePrivateFile(file);
}

export function redirectMusic(res:Response,file:string,download?:string) {
  const key=path.dirname(file)===path.resolve('data/uploads/music')?'uploads/music/'+path.basename(file):localKey(file);
  const url=edgeReadUrl(key,download);
  if (!url) return false;
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).redirect(302,url);
  return true;
}
