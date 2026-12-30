import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { directUploadAlias, getPrivateMedia, type PrivateMedia } from './privateMediaStore.js';
import { sqlite } from '../db/index.js';
import { r2Session, type EdgeBucket } from './r2Session.js';
import * as storage from './r2StorageService.js';
import { edgeTransport, mediaFetch } from './mediaTransport.js';

import { registerLocalTask } from './r2LocalTasks.js';
import { readDiskCapacity } from './diskCapacity.js';
import fs from 'node:fs/promises';
import path from 'node:path';

const MB = 1024**2;
const limits = {video: 1024*MB, image: 40*MB, audio: 150*MB};
type Kind = keyof typeof limits;
type FileInfo = {key:string; digest:string; mime:string; size:number};
type Receipt = {id:string; file:FileInfo; preview?:FileInfo; previewUnavailable?:boolean; playback?:FileInfo};
type Stored = Omit<FileInfo,'key'> & {path:string; object_key:string; bucket:string; prefix:string; private:number};
type Destination = {id:string; stem:string; kind:Kind; max:number; private:boolean; bucket:string; prefix:string; cdn:string};
const hash=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const sign=(data:string)=>createHmac('sha256',settings().secret).update(data).digest('hex');

export function edgeEnabled() {
  return storage.getR2Config().enabled;
}
function settings() {
  const url=process.env.R2_WORKER_URL?.trim().replace(/\/+$/,'') || '';
  const secret=process.env.R2_WORKER_SECRET || '';
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(url) || secret.length<32) throw Error('已启用 R2，尚未配置直传 Worker，已停止本地存储');
  return {url,secret};
}
export class WorkerUnavailable extends Error {}
export async function checkFallbackSpace(bytes:number) {
  if ((await readDiskCapacity()).free < bytes+256*MB) throw Error('成品暂存空间不足，保留原任务等待保存');
}

let readiness:{fingerprint:string;until:number;pending:Promise<void>}|undefined;
type ProposedBucket = EdgeBucket & {replaces?:number};
const bucketName=(b:EdgeBucket)=>b.accountId+'/'+b.bucket;
const objectPrefix=(b:EdgeBucket)=>b.keyPrefix?b.keyPrefix+'/':'';

async function probeBucket(bucket:EdgeBucket) {
  const {url,secret}=settings();
  const reason=storage.validateR2ConfigInput({...bucket,enabled:true});
  if (reason) throw Error(reason);
  const prefix=objectPrefix(bucket);
  const id=randomUUID();
  if (!/^https:\/\/[^/?#]+$/i.test(bucket.publicBaseUrl) || /[\\?#]|(?:^|\/)\.{1,2}(?:$|\/)/.test(prefix))
    throw Error('请填写独立的 HTTPS 公开域名和有效路径前缀');
  const body=JSON.stringify({action:'probe',id,until:Date.now()+60000,bucket:bucketName(bucket),prefix,
    cdn:bucket.publicBaseUrl,session:r2Session(bucket,secret,'probe',prefix+'_healthcheck/worker-'+id+'.txt')});
  let result;
  try {
    const res=await fetch(url+'/probe',{method:'POST',body,redirect:'error',
      headers:{'X-Job-Signature':sign(body)},signal:AbortSignal.timeout(30000)});
    result=await res.json() as {proof?:string;error?:string};
    if (res.ok && result.proof===sign('probe:'+id)) return;
  } catch { throw Error('Worker 连接测试超时或响应无效，请检查直传服务'); }
  if (result?.error==='CDN integrity check failed') throw Error('公开域名未返回相同的测试文件，请核对域名绑定和缓存规则');
  if (result?.error==='missing R2 session') throw Error('请核对 Cloudflare 账号 ID 和 R2 桶名');
  const detail=/^R2 (HEAD|GET|PUT|DELETE|POST) HTTP \d{3}$/.test(result?.error || '')?'（'+result.error+'）':'';
  throw Error('Worker 读写校验失败'+detail+'，请核对桶名、访问密钥、对象读写权限和公开域名');
}

export async function testEdgeConnection(input:storage.UpsertR2BucketInput & {bucketId?:number}):Promise<storage.R2ConnectionTestResult> {
  const started=Date.now();
  try {
    if (input.bucketId!==undefined && !storage.listR2Buckets().some(b=>b.id===input.bucketId))
      throw Error('R2 存储桶不存在');
    const bucket=storage.r2ConnectionConfig(input);
    await probeBucket(bucket);
    return {ok:true,bucketOk:true,uploadOk:true,publicUrlOk:true,latencyMs:Date.now()-started,
      message:'Worker 已验证存储桶读写、公开域名和测试文件清理'};
  } catch(error) {
    return {ok:false,bucketOk:false,uploadOk:false,publicUrlOk:null,latencyMs:Date.now()-started,message:(error as Error).message};
  }
}

export async function requireStorageReady(change?:{target?:ProposedBucket;enableAll?:boolean}) {
  if (!change && !edgeEnabled()) return;
  const {url}=settings();
  const target=change?.target;
  const candidates:EdgeBucket[]=storage.getOrderedWritableR2Buckets().filter(b=>b.id!==target?.replaces);
  if (target) candidates.push(target);
  const buckets=[...new Set(candidates.map(bucketName))].sort();
  if (!buckets.length) throw Error('R2 没有可写存储桶');
  const fingerprint=sign(JSON.stringify([url,buckets]));
  // A proposed configuration gets a fresh probe, isolated from the running site's cache.
  if (!change && readiness?.fingerprint===fingerprint && readiness.until>Date.now()) return readiness.pending;
  const id=randomUUID();
  const body=JSON.stringify({id,action:'ready',v:2,buckets,until:Date.now()+60000});
  const pending=(async()=>{
    try {
      const res=await fetch(url+'/ready',{method:'POST',body,headers:{'X-Job-Signature':sign(body)},
        redirect:'error',signal:AbortSignal.timeout(8000)});
      if (!change && (res.status===429 || res.status===503 || res.status===504 || (res.status>=500 && !res.headers.get('content-type')?.includes('application/json')))) {
        await res.body?.cancel();
        throw new WorkerUnavailable('R2 Worker HTTP '+res.status);
      }
      if (res.ok && (await res.json() as any).proof===sign('ready-v2:'+id)) return;
    } catch (error) {
      if (!change && readiness?.fingerprint===fingerprint) readiness=undefined;
      if (error instanceof WorkerUnavailable) throw error;
      if (!(error instanceof SyntaxError)) throw new WorkerUnavailable('R2 Worker 连接暂不可用');
    }
    if (!change && readiness?.fingerprint===fingerprint) readiness=undefined;
    throw Error('R2 直传服务未就绪，请检查 Worker 地址、签名和版本');
  })();
  if (!change) readiness={fingerprint,until:Date.now()+30000,pending};
  await pending;
  if (change?.enableAll) {
    for (const candidate of candidates) await probeBucket(candidate);
  } else if (target) await probeBucket(target);
}
function ticket(fields:object) {
  const data=Buffer.from(JSON.stringify(fields)).toString('base64url');
  return data+'.'+sign(data);
}
function unpack(receipt:string) {
  const [data,sig]=String(receipt).split('.');
  if (!/^[a-f0-9]{64}$/.test(sig || '') || !timingSafeEqual(Buffer.from(sign(data)),Buffer.from(sig))) throw Error('R2 回执签名无效');
  const result=JSON.parse(Buffer.from(data,'base64url').toString());
  if (result.action!=='receipt' || !(result.until>Date.now())) throw Error('R2 回执已过期');
  return result;
}
export function edgeRecord(path:string) {
  // Old databases without the new index are supported until the storage migration.
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='r2_edge_objects'").get()) return;
  return sqlite.prepare('SELECT * FROM r2_edge_objects WHERE path=?').get(path) as Stored|undefined;
}
export function edgeReadUrl(path:string,download?:string) {
  const row=edgeRecord(path);
  if (!row) return;
  return readUrlForRecord(row, download);
}
function readUrlForRecord(row: Stored, download?: string) {
  // Resolve by the recorded bucket ID, never by the current write preference.
  // Older native records still work even if they have no S3 index.
  const bucket=row.private?undefined:storage.mappedBucket(row.object_key);
  const session=bucket && bucketName(bucket)===row.bucket && objectPrefix(bucket)===row.prefix
    ? r2Session(bucket,settings().secret,'read',row.prefix+row.object_key) : undefined;
  const grant=ticket({action:'read',until:Date.now()+3600_000,private:!!row.private,bucket:row.bucket,session,
    prefix:row.prefix,key:row.object_key,mime:row.mime,download:download?.replace(/[\r\n/\\]/g,'_').slice(0,160)});
  return settings().url+'/read?ticket='+grant;
}
export function playbackKey(key:string) {
  return /\.(?:mp4|webm|bin)$/.test(key) && edgeRecord(key+'.play.mp4')?key+'.play.mp4':key;
}
export const edgePreview=(key:string,video:boolean)=>'media-previews/'+hash(key)+(video?'.jpg':'.webp');

function validate(job:Destination, result:Receipt) {
  const valid=(file:FileInfo,max:number)=>file && Number.isSafeInteger(file.size) && file.size>0 && file.size<=max &&
    /^[a-f0-9]{64}$/.test(file.digest);
  const {file,preview,playback}=result;
  if (playback && (job.kind!=='video' || playback.key!==job.stem+'_play.mp4' ||
      !valid(playback,limits.video) || playback.mime!=='video/mp4')) throw Error('R2 兼容版校验回执不匹配');
  if (result.id!==job.id || !valid(file,job.max) || !file.key.startsWith(job.stem+'.') ||
      !/^[a-z0-9]{2,5}$/.test(file.key.slice(job.stem.length+1)) || !file.mime.startsWith(job.kind+'/'))
    throw Error('R2 原件校验回执不匹配');
  if (!preview && result.previewUnavailable===true && job.kind!=='audio') return;
  if (job.kind==='audio' ? !!preview : !preview || !valid(preview,8*MB) ||
      preview.key!==edgePreview(file.key,job.kind==='video') || preview.mime!==(job.kind==='video'?'image/jpeg':'image/webp'))
    throw Error('R2 预览校验回执不匹配');
}
function index(job:Destination,result:Receipt,logical:string|null,alias?:string,bucket?:ReturnType<typeof storage.selectWritableR2Bucket>) {
  validate(job,result);
  const save=(file:FileInfo,path:string,identity:string|null)=>{
    if (bucket) storage.indexEdgeObject(bucket,file.key,file.size,file.digest);
    sqlite.prepare('INSERT INTO r2_edge_objects(path,logical,object_key,bucket,prefix,mime,private,size,digest) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(path,identity,file.key,job.bucket,job.prefix,file.mime,Number(job.private),file.size,file.digest);
  };
  const path=alias || result.file.key;
  save(result.file,path,logical);
  if (result.playback) save(result.playback,path+'.play.mp4',null);
  if (result.preview) save(result.preview,result.preview.key,null);
  return path;
}

type Transfer = {kind:Kind; identity:string; prefix:string; privatePath?:string; max?:number; validateAudio?:boolean; fallback?:()=>Promise<string>};
function transferIdentity({kind,identity,privatePath}:Pick<Transfer,'kind'|'identity'|'privatePath'>) {
  return hash(JSON.stringify([kind,identity,privatePath]));
}

// A repeated provider callback or a read of an older remote video should reuse
// the original receipt even after the administrator switches to local writes.
export function existingTransfer(options:Pick<Transfer,'kind'|'identity'|'privatePath'>) {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='r2_edge_objects'").get()) return;
  return (sqlite.prepare('SELECT path FROM r2_edge_objects WHERE logical=?')
    .get(transferIdentity(options)) as {path:string}|undefined)?.path;
}
const active=new Map<string,Promise<string>>();
export async function transferMedia(options:Transfer, download:(()=>Promise<unknown>)|Buffer) {
  const {kind,prefix,privatePath}=options;
  const logical=transferIdentity(options);
  const old=()=> (sqlite.prepare('SELECT path FROM r2_edge_objects WHERE logical=?').get(logical) as {path:string}|undefined)?.path;
  if (active.has(logical)) return active.get(logical)!;
  // Provider adapters can wrap transport exceptions (e.g. V6K 307). Track the
  // Worker failure separately, never infer storage failure from provider text.
  let unavailable:string|undefined;
  async function send(url:string,init:RequestInit) {
    let res:Response;
    try { res=await fetch(url,init); }
    catch (error) { unavailable='network'; throw error; }
    if (res.status===429 || res.status>=500) {
      // Worker returns structured 502 for validation, integrity and auth failures.
      const detail=res.status===502 && /application\/json/i.test(res.headers.get('content-type') || '')
        ? await res.clone().json().catch(()=>null) as any : null;
      if (!detail || detail.error==='edge transfer failed' || /^R2 \w+ HTTP (429|5\d\d)$/.test(detail.error))
        unavailable=String(res.status)+(detail?.error?' '+detail.error:'');
    }
    return res;
  }
  const start=async()=>{
    const {url}=settings();
    storage.ensureR2StorageTable();
    const exists=old();
    if (exists) return exists;
    const isBufferDownload = Buffer.isBuffer(download);
    const orderedBuckets = privatePath
      ? [null]
      : storage.getOrderedWritableR2Buckets(isBufferDownload ? download.length : 0);
    if (!privatePath && orderedBuckets.length === 0) { unavailable='capacity'; throw Error('R2 没有可写存储桶'); }
    // Inline buffer uploads can safely fail over across healthy buckets without
    // re-pulling an external upstream provider URL.
    const candidates = !privatePath && isBufferDownload && storage.isR2AutoFailoverEnabled()
      ? orderedBuckets
      : orderedBuckets.slice(0, 1);

    let lastError: unknown;
    for (let i = 0; i < candidates.length; i++) {
      const bucket = candidates[i];
      const id = randomUUID();
      const job:Destination={id,stem:prefix+'_'+id,kind,max:options.max || limits[kind],private:!!privatePath,
        bucket:bucket?bucket.accountId+'/'+bucket.bucket:'',prefix:bucket?.keyPrefix?bucket.keyPrefix+'/':'',cdn:bucket?.publicBaseUrl || ''};
      const session=bucket?r2Session(bucket,settings().secret,'write',job.prefix+job.stem+'.'):undefined;
      const isBucketError=(detail:string)=>Boolean(bucket && /^(R2 |CDN |invalid R2 session|missing R2 session)/.test(detail));
      const storageError=(detail:string)=>{
        if (isBucketError(detail) && bucket) storage.noteEdgeStorageFailure(bucket.id);
        return Object.assign(Error('R2 直存失败 '+detail), { bucketError: isBucketError(detail) });
      };
      let receipt:Receipt|undefined;
      try {
        if (isBufferDownload) {
          // Inline-only providers have already returned this data in the generation response.
          const grant=ticket({...job,session,action:'upload',until:Date.now()+300_000,size:download.length,digest:hash(download)});
          const res=await send(url+'/upload',{method:'PUT',body:new Uint8Array(download),headers:{'X-Upload-Ticket':grant},
            redirect:'error',signal:AbortSignal.timeout(300_000)});
          const result=await res.json() as any;
          if (!res.ok) throw storageError(result.error || String(res.status));
          receipt=unpack(result.receipt);
        } else {
          const transport:typeof fetch=async(input,init)=>{
            if (receipt || (init?.method || 'GET')!=='GET') throw Error('R2 下载请求无效');
            const source=input instanceof Request?input.url:String(input);
            const authorization=new Headers(init?.headers).get('authorization') || undefined;
            const body=JSON.stringify({...job,session,action:'ingest',until:Date.now()+90_000,mp3:kind==='audio',validateAudio:options.validateAudio,
              source,authorization,redirect:init?.redirect || 'follow'});
            const res=await send(url+'/ingest',{method:'POST',redirect:'error',body,
              headers:{'Content-Type':'application/json','X-Job-Signature':sign(body)},signal:options.validateAudio?AbortSignal.timeout(240_000):init?.signal || AbortSignal.timeout(300_000)});
            if (!/application\/json/i.test(res.headers.get('content-type') || '')) {
              await res.body?.cancel();
              throw Error('R2 Worker 响应异常 HTTP '+res.status);
            }
            const result=await res.json() as any;
            if (!res.ok) throw storageError(result.error || String(res.status));
            if (result.upstream) {
              const headers=new Headers();
              if (result.location) headers.set('location',result.location);
              if (result.retry) headers.set('retry-after',result.retry);
              if (result.requestId) headers.set('x-request-id',result.requestId);
              return new Response(result.error || null,{status:result.upstream,headers});
            }
            validate(job,result);
            receipt=result;
            return new Response(null,{status:200,headers:{'content-type':result.file.mime}});
          };
          await edgeTransport.run(transport,download);
        }
        if (!receipt) throw Error('R2 未收到完整校验回执');
        if (bucket && bucket.id > 0) storage.clearBucketCooldown(bucket.id);
        const verified=receipt;
        return sqlite.transaction(()=>old() || index(job,verified,logical,privatePath,bucket)).immediate();
      } catch (err: any) {
        lastError = err;
        if (i + 1 < candidates.length && err?.bucketError) {
          unavailable = undefined;
          console.warn(`[r2-edge-failover] 桶 #${bucket?.id} (${bucket?.bucket}) 直传失败，自动顺延下一个健康桶: ${err.message}`);
          continue;
        }
        throw err;
      }
    }
    throw lastError || Error('R2 直存失败');
  };
  const work=start().catch(async error=>{
    if (!unavailable || !options.fallback || privatePath) throw error;
    const saved=old();
    if (saved) return saved;
    console.warn('[r2] Worker unavailable, saving original locally',kind,unavailable,logical.slice(0,12));
    await checkFallbackSpace(Buffer.isBuffer(download)?download.length:options.max || limits[kind]);
    const key=await options.fallback().catch(reason=>{
      const detail=reason instanceof Error?reason.message:'本地写入失败';
      throw Error('R2 Worker '+unavailable+'，本地保存失败：'+detail,{cause:reason});
    });
    if (storage.getR2Config().enabled && storage.getR2Config().storeUploads)
      registerLocalTask(path.resolve('data',key),key,'retry');
    return key;
  }).finally(()=>active.delete(logical));
  active.set(logical,work);
  return work;
}

export async function localResultImage(prefix:string,bytes:Buffer) {
  if (!/^(?:[\w-]+\/)*[\w-]+$/.test(prefix) || !bytes.length || bytes.length>limits.image) throw Error('图片文件无效');
  const sharp=(await import('sharp')).default;
  const img=sharp(bytes,{failOn:'warning'});
  const {format}=await img.metadata();
  if (!['jpeg','png','webp','gif','heif','tiff'].includes(format)) throw Error('图片格式无效');
  await img.resize(32,32,{withoutEnlargement:true}).toBuffer();
  const key='uploads/'+prefix+'_'+randomUUID()+'.'+(format==='heif'?'avif':format);
  const file=path.resolve('data',key);
  await fs.mkdir(path.dirname(file),{recursive:true});
  try {
    await fs.writeFile(file+'.part',bytes,{flag:'wx'});
    await fs.rename(file+'.part',file);
  } finally { await fs.rm(file+'.part',{force:true}); }
  return key;
}

async function originalBytes(source:string|Buffer,headers:HeadersInit) {
  if (Buffer.isBuffer(source)) return source;
  const signal=AbortSignal.timeout(60000);
  if (!new Headers(headers).has('authorization'))
    return (await import('./publicImageDownload.js')).downloadPublicReferenceImage(source,signal,limits.image);
  const res=await fetch(source,{headers,signal,redirect:'error'});
  if (res.status!==200 || !res.body || res.headers.has('content-range')) {
    await res.body?.cancel(); throw Error('原图下载异常 HTTP '+res.status);
  }
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of res.body as any) {
    size+=chunk.length;
    if (size>limits.image) throw Error('原图过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function transferImage(prefix:string,source:string|Buffer,headers:HeadersInit={}) {
  return '/'+await transferMedia({kind:'image',identity:prefix,prefix:'uploads/'+prefix,
    fallback:async()=>localResultImage(prefix,await originalBytes(source,headers))},
    Buffer.isBuffer(source)?source:async()=>{
      const res=await mediaFetch(source,{headers,signal:AbortSignal.timeout(180_000)});
      if (!res.ok) throw Error('图片直存时上游返回 HTTP '+res.status);
    });
}

type DirectInput={size:number;mime:string;digest:string;filename?:string;musicKey?:string};
function mediaByDigest(owner:number,digest:string) {
  return sqlite.prepare('SELECT * FROM private_media WHERE user_id=? AND digest=?').get(owner,digest) as PrivateMedia|undefined;
}
function checkQuota(owner:number,size:number,digest:string,mime:string) {
  const existing=mediaByDigest(owner,digest);
  if (existing) {
    if (existing.bytes!==size || existing.mime!==mime) throw Error('上传素材与原件的大小或类型不匹配');
    return existing;
  }
  const used=sqlite.prepare('SELECT COALESCE(SUM(bytes),0) AS total FROM private_media WHERE user_id=?').get(owner) as {total:number};
  if (used.total+size>Number(process.env.MEDIA_USER_QUOTA_MB||2048)*MB) throw Error('账号素材空间已满，请联系管理员扩容');
}
function mediaResult(file:{id:string;mime:string;bytes:number}) {
  return {url:'/api/media/'+file.id,id:file.id,bytes:file.bytes,mime:file.mime};
}
export function directGrant(owner:number,{size,mime,digest,filename,musicKey}:DirectInput) {
  if (!edgeEnabled()) return {enabled:false};
  const {url}=settings();
  const kind=String(mime).split('/')[0] as Kind;
  const max=(kind==='image'?20:40)*MB;
  if (!/^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|mp4|webm|ogg|aac|flac))$/.test(mime)
      || !Number.isSafeInteger(size) || size<4 || size>max || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('不支持的素材内容，图片限 20 MB，视频和音频限 40 MB');
  if (musicKey!==undefined && (kind!=='audio' || typeof musicKey!=='string' || !/^[A-Za-z0-9_-]{8,64}$/.test(musicKey)))
    throw Error('音乐上传请求编号无效');
  const existing=musicKey?undefined:checkQuota(owner,size,digest,mime);
  const direct=existing && directCopy(existing);
  if (direct) return {enabled:true,media:mediaResult(direct)};
  const id=randomUUID();
  const grant=ticket({action:'upload',owner,until:Date.now()+600_000,id,kind,max,size,mime,digest,musicKey,
    filename:String(filename||'素材').split(/[\\/]/).pop()?.slice(0,160),private:true,prefix:'',stem:(musicKey?'private/sources/':'private/media/')+id});
  return {enabled:true,endpoint:url+'/upload',grant};
}

export function completeDirect(owner:number,token:string) {
  const result=unpack(token);
  if (result.owner!==owner || !Number.isSafeInteger(owner) || !/^[a-f0-9-]{36}$/.test(result.id)) throw Error('上传账号不匹配');
  const file=result.file as FileInfo;
  const kind=file.mime.split('/')[0] as Kind;
  const job:Destination={id:result.id,private:true,bucket:'',prefix:'',cdn:'',kind,max:(kind==='image'?20:40)*MB,stem:'private/media/'+result.id};
  validate(job,result);
  return sqlite.transaction(()=>{
    const existing=checkQuota(owner,file.size,file.digest,file.mime);
    const direct=existing && directCopy(existing);
    if (direct) return mediaResult(direct);
    const id=result.id;
    const path='media/'+id+'.bin';
    // Never register a new edge path against a pre-existing local URL.
    if (getPrivateMedia(sqlite,id) || edgeRecord(path)) throw Error('上传素材编号已使用，请重新上传');
    if (!existing) sqlite.prepare('INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,?,?,?,?,?)')
      .run(id,owner,file.mime,file.size,result.filename || '素材',file.digest);
    index(job,result,existing?directUploadAlias(existing.id):null,path);
    return mediaResult({id,mime:file.mime,bytes:file.size});
  }).immediate();
}

type PrivateOriginal = { mime: string; bytes: number; digest: string };
function matchesPrivateOriginal(row: Stored, media: PrivateOriginal) {
  return row.private===1 && row.digest===media.digest && row.size===media.bytes && row.mime===media.mime;
}
function checkPrivateOriginal(row: Stored, media: PrivateOriginal) {
  if (!matchesPrivateOriginal(row,media)) throw Error('R2 参考素材与原件记录不匹配');
}
function hasMediaIndex() {
  return sqlite.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('private_media','r2_edge_objects')").pluck().get()===2;
}
// Check the requested URL itself. Historical local IDs never become direct
// references just because the owner later uploaded identical bytes to R2.
export function verifiedDirectMedia(id:string,owner:number): (PrivateOriginal & {id:string}) | undefined {
  if (!owner || !hasMediaIndex()) return;
  const media=getPrivateMedia(sqlite,id);
  if (!media || media.user_id!==owner) return;
  const row=edgeRecord('media/'+id+'.bin');
  if (row && matchesPrivateOriginal(row,media)) return {id,mime:media.mime,bytes:media.bytes,digest:media.digest};
}
function directCopy(media:PrivateMedia) {
  const original=edgeRecord('media/'+media.id+'.bin');
  if (original && matchesPrivateOriginal(original,media)) return media;
  if (!hasMediaIndex()) return;
  const alias=sqlite.prepare('SELECT path FROM r2_edge_objects WHERE logical=?').get(directUploadAlias(media.id)) as {path:string}|undefined;
  const id=alias && /^media\/([a-f0-9-]{36})\.bin$/.exec(alias.path)?.[1];
  const copy=id ? verifiedDirectMedia(id,media.user_id) : undefined;
  if (copy?.digest===media.digest) return copy;
}

// Reuse the owner's verified R2 reference for validation or multipart submission.
export function existingDirectInput(owner:number|undefined,digest:string) {
  if (!owner || !hasMediaIndex()) return;
  const media=mediaByDigest(owner,digest);
  const direct=media && directCopy(media);
  if (direct) return '/api/media/'+direct.id;
}

// Resolve the original, never a thumbnail, playback transcode or the active
// write bucket. A signed read grant is for the outgoing request only.
export function upstreamMediaReadUrl(id: string, owner: number | undefined, kind?: Kind, maxBytes?: number) {
  if (!owner || !/^[a-f0-9-]{36}$/.test(id)) throw Error('参考素材不存在或无权访问，请重新选择');
  const media = getPrivateMedia(sqlite,id);
  if (!media || media.user_id!==owner) throw Error('参考素材不存在或无权访问，请重新选择');
  if (kind && !media.mime.startsWith(kind + '/')) throw Error('参考素材类型不匹配');
  if (maxBytes && media.bytes > maxBytes) throw Error('参考素材超过 ' + maxBytes / MB + 'MB');
  const key = 'media/' + id + '.bin';
  const original = edgeRecord(key);
  if (!original) return; // The local media route already serves the file directly.
  checkPrivateOriginal(original, media);
  return readUrlForRecord(original);
}

// Used only for protocols that require the actual bytes, e.g. an explicit
// b64_json response or a multipart-only reference. No disk cache is created.
export async function readEdgeBytes(path:string, expected?: PrivateOriginal) {
  const row=edgeRecord(path);
  if (!row) return;
  if (expected) checkPrivateOriginal(row, expected);
  if (row.size>100*MB) throw Error('R2 素材超出处理上限');
  const response=await fetch(readUrlForRecord(row),{signal:AbortSignal.timeout(120000),redirect:'error'});
  if (response.status!==200 || Number(response.headers.get('content-length'))!==row.size) {
    await response.body?.cancel();
    throw Error('R2 素材读取失败');
  }
  const bytes=Buffer.from(await response.arrayBuffer());
  if (bytes.length!==row.size || hash(bytes)!==row.digest) throw Error('R2 素材校验失败');
  return bytes;
}

// Bind a voice sample to this request only. It must never enter the canvas
// media library or share a lifecycle with another upload of the same bytes.
export function acceptMusicSource(owner:number,musicKey:string,receipt:string) {
  const result=unpack(receipt);
  if (!owner || !musicKey || result.owner!==owner || result.musicKey!==musicKey || !/^[a-f0-9-]{36}$/.test(result.id))
    throw Error('音乐直传回执与请求不匹配');
  const job:Destination={id:result.id,private:true,bucket:'',prefix:'',cdn:'',kind:'audio',max:40*MB,stem:'private/sources/'+result.id};
  validate(job,result);
  const alias='sources/'+job.id;
  if (edgeRecord(alias)) throw Error('音乐直传回执已使用，请查询原请求');
  index(job,result,null,alias);
  return {id:job.id,size:result.file.size,originalname:String(result.filename),alias};
}
export async function forgetMusicSource(alias:string) {
  const file=edgeRecord(alias);
  if (!file || !alias.startsWith('sources/') || !file.private) return;
  const grant=ticket({action:'forget',until:Date.now()+60000,key:file.object_key});
  const res=await fetch(settings().url+'/forget',{method:'POST',headers:{'X-Delete-Ticket':grant},
    redirect:'error',signal:AbortSignal.timeout(30000)});
  if (!res.ok || !(await res.json() as any).removed) throw Error('私有音频尚未移除');
  sqlite.prepare('DELETE FROM r2_edge_objects WHERE path=? AND object_key=?').run(alias,file.object_key);
}
