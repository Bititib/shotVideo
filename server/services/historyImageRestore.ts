import type {RequestHandler, Response as HttpResponse} from 'express';
import {resolvePreviewSource} from './mediaPreviewService.js';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { sqlite } from '../db/index.js';
import { uploadPath } from './uploadAccess.js';
import { createHash } from 'node:crypto';
import { confirmedReplica, verifiedFile } from './r2StorageService.js';
import { readHistoryReplica } from './historyReplica.js';
import { downloadPublicReferenceImage } from './publicImageDownload.js';
import { isTaskIdPlaceholder } from '../../shared/upstreamTaskId.js';

export const imageResource = (p:string) => /^\/uploads\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|webp|gif|avif|tiff?)$/i.test(p);
const pending = new Map<string,Promise<void>>();
const failed = new Map<string,number>();
const queue:Array<()=>void> = [];
let active = 0;
const max = 100*1024**2;

async function checkImage(file:string,key?:string) {
  const bound=key && verifiedFile(key);
  if (bound) {
    const hash=createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex')!==bound.digest) throw Error('Image checksum mismatch');
  }
  const image = sharp(file,{failOn:'warning'});
  const info = await image.metadata();
  if (!info.width || !info.height || !['png','jpeg','gif','webp','heif','tiff'].includes(info.format)) throw Error('Invalid image');
  await image.resize(32,32,{withoutEnlargement:true}).toBuffer();
}

type Row = {id:number;user_id:number;result_url:string;metadata:string};
const recordIdCache = new Map<string, { id: number | null; expires: number }>();

function candidateImageResultUrls(resource: string): string[] {
  const urls = [resource, '/api' + resource];
  const rawBase = process.env.BACKEND_URL;
  if (rawBase) {
    try {
      const origin = new URL(rawBase).origin;
      urls.push(origin + resource, origin + '/api' + resource);
    } catch { /* ignore invalid BACKEND_URL */ }
  }
  return urls;
}

function rowMatchesImageResource(row: Row, resource: string): boolean {
  let m: any;
  try { m = JSON.parse(row.metadata || '{}'); } catch { return false; }
  return [row.result_url, m.imageUrl, ...(Array.isArray(m.imageUrls) ? m.imageUrls : [])]
    .some(url => typeof url === 'string' && uploadPath(url) === resource);
}

function setRecordCache(resource: string, id: number | null, ttlMs: number) {
  if (recordIdCache.size >= 2000 && !recordIdCache.has(resource)) {
    const oldest = recordIdCache.keys().next().value;
    if (oldest !== undefined) recordIdCache.delete(oldest);
  }
  recordIdCache.set(resource, { id, expires: Date.now() + ttlMs });
}

function record(resource:string) {
  // New generated filenames encode the record ID. Avoid scanning large metadata on normal R2 reads.
  const id = path.basename(resource).match(/^(?:web|spec)_image_(\d+)_/)?.[1];
  const query = "SELECT id,user_id,result_url,metadata FROM contents WHERE type='image' AND status='completed' AND ";
  if (id) {
    const rows = sqlite.prepare(query + 'id=?').all(Number(id)) as Row[];
    const matches = rows.filter(row => rowMatchesImageResource(row, resource));
    return matches.length === 1 ? matches[0] : undefined;
  }

  // Fast path: indexed exact match on result_url avoids scanning 1GB+ metadata blobs.
  const candidates = candidateImageResultUrls(resource);
  const placeholders = candidates.map(() => '?').join(',');
  const byUrl = sqlite.prepare(query + `result_url IN (${placeholders})`).all(...candidates) as Row[];
  const urlMatches = byUrl.filter(row => rowMatchesImageResource(row, resource));
  if (urlMatches.length === 1) return urlMatches[0];
  if (urlMatches.length > 1) return undefined;

  // Bounded cache for legacy multi-image filenames only stored inside metadata.
  const cached = recordIdCache.get(resource);
  if (cached && cached.expires > Date.now()) {
    if (cached.id === null) return undefined;
    const row = sqlite.prepare(query + 'id=?').get(cached.id) as Row | undefined;
    if (row && rowMatchesImageResource(row, resource)) return row;
    recordIdCache.delete(resource);
  }

  const basename = path.basename(resource);
  const rows = sqlite.prepare(query + '(instr(result_url,?) OR instr(metadata,?))').all(basename, basename) as Row[];
  const matches = rows.filter(row => rowMatchesImageResource(row, resource));
  const matched = matches.length === 1 ? matches[0] : undefined;
  setRecordCache(resource, matched ? matched.id : null, matched ? 10 * 60_000 : 5 * 60_000);
  return matched;
}

async function originalImage(row:Row,resource:string,file:string) {
  const m=JSON.parse(row.metadata || '{}');
  const local:string[]=Array.isArray(m.imageUrls) && m.imageUrls.length ? m.imageUrls : [row.result_url];
  const index=local.findIndex(url=>url && uploadPath(url)===resource);
  if (index<0) return false;
  const slots = m.imageJobs || m.imageResultSlots || m.upstreamWebImages || [];
  const matches = slots.filter((job:any)=>job?.localUrl && uploadPath(job.localUrl)===resource);
  if (matches.length>1) return false;
  const job=matches[0];
  // Never zip independently filtered arrays when a partial multi-image task lost its slot mapping.
  const complete = !m.failedIndexes?.length && (!m.count || Number(m.count)===local.length);
  const paired = (list:any)=>complete && Array.isArray(list) && list.length===local.length ? list[index] : undefined;
  const id=String(job?.taskId || paired(m.upstreamTaskIds) || (complete && local.length===1 && m.upstreamTaskId) || '');
  const saved=job?.sourceUrl || (Number.isInteger(job?.sourceIndex) ? m.upstreamImageUrls?.[job.sourceIndex] : paired(m.upstreamImageUrls));
  const {ChannelService}=await import('./channelService.js');
  const key=job?.apiKeyId || m.channelApiKeyId || null;
  const channelId=job?.channelId || m.channelId;
  const channel=channelId && ChannelService.getChannelRaw(channelId,key);
  const {webImageCredential,queryOriginal}=await import('./webImageResults.js');
  if (m.upstreamImageCredential && (!channel || webImageCredential(channel)!==m.upstreamImageCredential)) return false;
  if (key && channel?.apiKeyId!==key) return false;
  if (job?.snumomCredential && (!channel || (await import('./snumomImageAdapter.js')).snumomImageCredential(channel)!==job.snumomCredential)) return false;
  if (job?.funAiCredential && (!channel || (await import('./funAiAdapter.js')).funAiCredential(channel)!==job.funAiCredential)) return false;
  if (job?.minikeyCredential && (!channel || (await import('./minikeyAdapter.js')).minikeyCredential(channel)!==job.minikeyCredential)) return false;
  if (channel?.type==='muye' && (await import('./muyeAdapter.js')).muyeCredential(channel)!==m.muyeImageRequest?.credential) return false;
  if (channel?.type==='image2pro' && (await import('./image2proAdapter.js')).image2proCredential(channel)!==m.image2proRequests?.[job?.index]?.credential) return false;

  async function save(source:string) {
    if (!source || typeof source!=='string') return false;
    if (channel?.type==='snumom' && id && !source.startsWith('data:'))
      source=await (await import('./snumomImageAdapter.js')).snumomImageData(channel,id,source);
    if (/^data:image\/[\w+.-]+;base64,/i.test(source)) {
      if (source.length>max*1.4) return false;
      await fs.promises.writeFile(file,Buffer.from(source.slice(source.indexOf(',')+1),'base64'));
    } else {
      const url=new URL(source,channel?.baseUrl);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || uploadPath(url.href)===resource) return false;
      const {imageSourceHeaders}=await import('../routes/imageGen.js');
      const headers=imageSourceHeaders(url,channel);
      if (headers.Authorization) {
        const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(60000)});
        await writeImage(res,file);
      } else {
        await fs.promises.writeFile(file,await downloadPublicReferenceImage(url.href,AbortSignal.timeout(60000),max));
      }
    }
    await checkImage(file);
    return true;
  }
  try { if (await save(saved)) return true; } catch { /* signed result may have expired */ }
  if (!channel || !id || isTaskIdPlaceholder(id) || m.nativeImageBatch) return false;
  if (job?.channelId) {
    const {pollSpecificationImage}=await import('./specificationAdapters.js');
    const task=await pollSpecificationImage(channel,id);
    if (task.status!=='completed' || ('taskId' in task && task.taskId && task.taskId!==id)) return false;
    return save(task.imageUrl || '');
  }
  if (!m.upstreamImageCredential) return false;
  const slot={taskId:id,pollPath:job?.pollPath,sourceUrl:''};
  await queryOriginal(channel,m.actualChannel,slot);
  return save(slot.sourceUrl);
}

async function writeImage(res:Response,file:string,expected?:number) {
  const size=Number(res.headers.get('content-length'));
  if (res.status!==200 || !res.body || res.headers.has('content-range') || size>max || (expected && size!==expected)) {
    await res.body?.cancel(); throw Error('Incomplete image');
  }
  await pipeline(Readable.fromWeb(res.body as any),async function*(chunks){
    let n=0;
    for await(const chunk of chunks) {
      n+=chunk.length;
      if(n>max) throw Error('Image too large');
      yield chunk;
    }
    if (!n || (size && n!==size)) throw Error('Incomplete image');
  },fs.createWriteStream(file));
}

async function restore(resource:string,target:string,skipPublic:boolean) {
  const root=await fs.promises.realpath('data/uploads');
  const parent=await fs.promises.realpath(path.dirname(target));
  if (parent!==root && !parent.startsWith(root+path.sep)) throw Error('Invalid path');
  const disk=await fs.promises.statfs(root);
  if (disk.bavail*disk.bsize<max+256*1024**2) throw Error('Low disk');
  const key=resource.slice(1);
  const mapping=confirmedReplica(key);
  const row=mapping ? undefined : record(resource);
  if (!mapping && !row) throw Error('No image record');
  const current=()=> {
    if (!row) return confirmedReplica(key)?.public_url===mapping?.public_url;
    const latest=sqlite.prepare("SELECT user_id,result_url,metadata FROM contents WHERE id=? AND type='image' AND status='completed'").get(row.id) as Row|undefined;
    return latest?.user_id===row.user_id && latest.result_url===row.result_url && latest.metadata===row.metadata;
  };
  const dir=await fs.promises.mkdtemp(path.resolve('data','.image-restore-'));
  try {
    const tmp=path.join(dir,'image'+path.extname(resource));
    let source:string|undefined;
    if(!skipPublic && mapping?.public_url.startsWith('https://')) {
      try {
        await writeImage(await fetch(mapping.public_url,{redirect:'error',signal:AbortSignal.timeout(15000)}),tmp,mapping.size_bytes);
        await checkImage(tmp,key);
        source=tmp;
      } catch { /* try signed origin */ }
    }
    source ||= await readHistoryReplica(key,dir,current,file=>checkImage(file,key));
    if (!source) {
      const original=row || record(resource);
      if (original && await originalImage(original,resource,tmp)) {
        await checkImage(tmp,key);
        const latest = sqlite.prepare("SELECT id,user_id,result_url,metadata FROM contents WHERE id=? AND type='image' AND status='completed'")
          .get(original.id) as Row | undefined;
        if (latest?.id===original.id && latest.user_id===original.user_id && latest.metadata===original.metadata) source=tmp;
      }
    }
    if (!source || !current()) throw Error('No verified image');
    await fs.promises.link(source,target).catch(e=>{if(e.code!=='EEXIST') throw e;});
  } finally { await fs.promises.rm(dir,{recursive:true,force:true}); }
}

// Only for previously authorized upload paths. No generation or settlement workers.
export async function ensureHistoryImage(resource:string,skipPublic=false) {
  if (!imageResource(resource)) return;
  const target=path.resolve('data',resource.slice(1));
  if (fs.existsSync(target)) return;
  // Archived inputs may have no generated content record.
  if (resource.startsWith('/uploads/history-assets/') && !confirmedReplica(resource.slice(1))) return;
  if (pending.has(resource)) return pending.get(resource);
  if (queue.length>=64 || (failed.get(resource)||0)>Date.now()) throw Error('图片原件暂不可用，请稍后重试');
  const work=(async()=>{
    if (active>=3) await new Promise<void>(resolve=>queue.push(resolve)); else active++;
    try { await restore(resource,target,skipPublic); }
    catch (error) {
      if (failed.size>=500) failed.delete(failed.keys().next().value!);
      const reason = error instanceof Error && /^(Low disk|No image record|No verified image|Image checksum mismatch)$/.test(error.message) ? error.message : 'read failure';
      const cooldownMs = reason === 'No verified image' || reason === 'No image record' ? 10 * 60_000 : 60_000;
      failed.set(resource,Date.now()+cooldownMs);
      console.warn('[history-image] original unavailable',path.basename(resource).match(/^(?:web|spec)_image_(\d+)_/)?.[1] || createHash('sha256').update(resource).digest('hex').slice(0,12),
        reason);
      throw Error('图片原件暂不可用，请稍后重试');
    } finally {
      pending.delete(resource);
      const next=queue.shift(); if(next) next(); else active--;
    }
  })();
  pending.set(resource,work);
  return work;
}


// Ordinary R2 reads use a private, short-lived file. Never expose a signed URL or re-encode the original.
const reads:Array<()=>void>=[];
let reading=0;
export async function withImageFile(resource:string,use:(file:string)=>Promise<void>) {
  if(!imageResource(resource)) throw Error('Invalid image path');
  let acquired=false;
  const root=path.resolve('data/uploads');
  let dir:string|undefined;
  let file:string|undefined;
  try {
    if(!fs.existsSync(path.resolve('data',resource.slice(1)))) {
      const replica=confirmedReplica(resource.slice(1));
      if(replica?.public_url.startsWith('https://') && replica.size_bytes>0 && replica.size_bytes<=max) {
        try {
          if(reads.length>=96) throw Error('Image queue full');
          if(reading>=4) await new Promise<void>(resolve=>reads.push(resolve)); else reading++;
          acquired=true;
          const disk=await fs.promises.statfs(root);
          if(disk.bavail*disk.bsize<256*1024**2+4*replica.size_bytes) throw Error('Low disk');
          dir=await fs.promises.mkdtemp(path.resolve('data','.image-read-'));
          const tmp=path.join(dir,'image'+path.extname(resource));
          await writeImage(await fetch(replica.public_url,{redirect:'error',signal:AbortSignal.timeout(30000)}),tmp,replica.size_bytes);
          await checkImage(tmp,resource.slice(1));
          file=tmp;
        } catch(error) { if(!dir) throw error; /* signed origin or original task below */ }
      }
    }
    if(!file) {
      await ensureHistoryImage(resource,!!dir);
      file=await resolvePreviewSource(root,resource.slice('/uploads'.length));
    }
    await use(file);
  } finally {
    if(acquired) {
      const next=reads.shift(); if(next) next(); else reading--;
    }
    if(dir) await fs.promises.rm(dir,{recursive:true,force:true});
  }
}

export async function deliverImage(resource:string,res:HttpResponse,filename?:string) {
  await withImageFile(resource,async file=>{
    res.setHeader('Cache-Control','private, no-store');
    if(filename) res.attachment(path.basename(filename,path.extname(filename))+path.extname(resource));
    res.type(path.extname(resource));
    await new Promise<void>((resolve,reject)=>res.sendFile(file,{cacheControl:false},err=>err?reject(err):resolve()));
  });
}

export const historyImageRead:RequestHandler=async(req,res,next)=>{
  if(!['GET','HEAD'].includes(req.method)) return next();
  const resource=uploadPath(req.originalUrl);
  if(!resource || !imageResource(resource)) return next();
  try {
    if (await (await import('./r2Delivery.js')).redirectMedia(req,res,resource.slice(1))) return;
    await deliverImage(resource,res);
  }
  catch { if(!res.headersSent) res.status(404).end(); else res.destroy(); }
};
