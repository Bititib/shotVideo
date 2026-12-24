import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { sqlite } from '../db/index.js';
import * as storage from './r2StorageService.js';
import { edgeTransport, mediaFetch } from './mediaTransport.js';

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
let readiness:{fingerprint:string;until:number;pending:Promise<void>}|undefined;
type ProposedBucket = {accountId:string;bucket:string;replaces?:number};
export async function requireStorageReady(change?:{target?:ProposedBucket}) {
  if (!change && !edgeEnabled()) return;
  const {url}=settings();
  const target=change?.target;
  const names=storage.getOrderedWritableR2Buckets()
    .filter(b=>b.id!==target?.replaces).map(b=>b.accountId+'/'+b.bucket);
  if (target) names.push(target.accountId+'/'+target.bucket);
  const buckets=[...new Set(names)].sort();
  if (!buckets.length) throw Error('R2 没有可写存储桶');
  const fingerprint=sign(JSON.stringify([url,buckets]));
  // A proposed configuration gets a fresh probe, isolated from the running site's cache.
  if (!change && readiness?.fingerprint===fingerprint && readiness.until>Date.now()) return readiness.pending;
  const id=randomUUID();
  const body=JSON.stringify({id,action:'ready',buckets,until:Date.now()+60000});
  const pending=(async()=>{
    try {
      const res=await fetch(url+'/ready',{method:'POST',body,headers:{'X-Job-Signature':sign(body)},
        redirect:'error',signal:AbortSignal.timeout(8000)});
      if (res.ok && (await res.json() as any).proof===sign('ready:'+id)) return;
    } catch { /* Do not expose endpoint details or transfer credentials to clients. */ }
    if (!change && readiness?.fingerprint===fingerprint) readiness=undefined;
    throw Error('R2 直传服务未就绪，请检查 Worker 地址、签名、存储桶绑定和 BUCKETS 映射');
  })();
  if (!change) readiness={fingerprint,until:Date.now()+30000,pending};
  await pending;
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
  const grant=ticket({action:'read',until:Date.now()+3600_000,private:!!row.private,bucket:row.bucket,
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

type Transfer = {kind:Kind; identity:string; prefix:string; privatePath?:string; max?:number; validateAudio?:boolean};
const active=new Map<string,Promise<string>>();
export async function transferMedia(options:Transfer, download:(()=>Promise<unknown>)|Buffer) {
  const {kind,identity,prefix,privatePath}=options;
  const logical=hash(JSON.stringify([kind,identity,privatePath]));
  const old=()=> (sqlite.prepare('SELECT path FROM r2_edge_objects WHERE logical=?').get(logical) as {path:string}|undefined)?.path;
  if (active.has(logical)) return active.get(logical)!;
  const start=async()=>{
    const {url}=settings();
    storage.ensureR2StorageTable();
    const exists=old();
    if (exists) return exists;
    const bucket=privatePath?null:storage.selectWritableR2Bucket(Buffer.isBuffer(download)?download.length:0);
    if (!privatePath && !bucket) throw Error('R2 没有可写存储桶');
    const id=randomUUID();
    const job:Destination={id,stem:prefix+'_'+id,kind,max:options.max || limits[kind],private:!!privatePath,
      bucket:bucket?bucket.accountId+'/'+bucket.bucket:'',prefix:bucket?.keyPrefix?bucket.keyPrefix+'/':'',cdn:bucket?.publicBaseUrl || ''};
    let receipt:Receipt|undefined;
    if (Buffer.isBuffer(download)) {
      // Inline-only providers have already returned this data in the generation response.
      const grant=ticket({...job,action:'upload',until:Date.now()+300_000,size:download.length,digest:hash(download)});
      const res=await fetch(url+'/upload',{method:'PUT',body:new Uint8Array(download),headers:{'X-Upload-Ticket':grant},
        redirect:'error',signal:AbortSignal.timeout(300_000)});
      const result=await res.json() as any;
      if (!res.ok) throw Error('R2 直存失败 '+(result.error || res.status));
      receipt=unpack(result.receipt);
    } else {
      const transport:typeof fetch=async(input,init)=>{
        if (receipt || (init?.method || 'GET')!=='GET') throw Error('R2 下载请求无效');
        const source=input instanceof Request?input.url:String(input);
        const authorization=new Headers(init?.headers).get('authorization') || undefined;
        const body=JSON.stringify({...job,action:'ingest',until:Date.now()+90_000,mp3:kind==='audio',validateAudio:options.validateAudio,
          source,authorization,redirect:init?.redirect || 'follow'});
        const res=await fetch(url+'/ingest',{method:'POST',redirect:'error',body,
          headers:{'Content-Type':'application/json','X-Job-Signature':sign(body)},signal:options.validateAudio?AbortSignal.timeout(240_000):init?.signal || AbortSignal.timeout(300_000)});
        if (!/application\/json/i.test(res.headers.get('content-type') || '')) {
          await res.body?.cancel();
          throw Error('R2 Worker 响应异常 HTTP '+res.status);
        }
        const result=await res.json() as any;
        if (!res.ok) throw Error('R2 直存失败 '+(result.error || res.status));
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
    const verified=receipt;
    return sqlite.transaction(()=>old() || index(job,verified,logical,privatePath,bucket)).immediate();
  };
  const work=start().finally(()=>active.delete(logical));
  active.set(logical,work);
  return work;
}

export async function transferImage(prefix:string,source:string|Buffer,headers:HeadersInit={}) {
  return '/'+await transferMedia({kind:'image',identity:prefix,prefix:'uploads/'+prefix},
    Buffer.isBuffer(source)?source:async()=>{
      const res=await mediaFetch(source,{headers,signal:AbortSignal.timeout(180_000)});
      if (!res.ok) throw Error('图片直存时上游返回 HTTP '+res.status);
    });
}

type DirectInput={size:number;mime:string;digest:string;filename?:string;musicKey?:string};
function checkQuota(owner:number,size:number,digest:string) {
  const existing=sqlite.prepare('SELECT * FROM private_media WHERE user_id=? AND digest=?').get(owner,digest) as
    {id:string;mime:string;bytes:number}|undefined;
  if (existing) return existing;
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
  const existing=musicKey?undefined:checkQuota(owner,size,digest);
  if (existing && edgeRecord('media/'+existing.id+'.bin')) return {enabled:true,media:mediaResult(existing)};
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
    const existing=checkQuota(owner,file.size,file.digest);
    const id=existing?.id || result.id;
    const path='media/'+id+'.bin';
    if (existing && edgeRecord(path)) return mediaResult(existing);
    if (!existing) sqlite.prepare('INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,?,?,?,?,?)')
      .run(id,owner,file.mime,file.size,result.filename || '素材',file.digest);
    index(job,result,null,path);
    return mediaResult({id,mime:file.mime,bytes:file.size});
  }).immediate();
}

// A channel may need bytes for validation or multipart submission. Reuse the
// owner's verified R2 reference instead of storing a second copy.
export function existingDirectInput(owner:number|undefined,digest:string) {
  if (!owner || !edgeEnabled() || !sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_media'").get()) return;
  const row=sqlite.prepare("SELECT m.id FROM private_media m JOIN r2_edge_objects e ON e.path='media/'||m.id||'.bin' AND e.digest=m.digest WHERE m.user_id=? AND m.digest=?")
    .get(owner,digest) as {id:string}|undefined;
  if (row) return '/api/media/'+row.id;
}

// Used only for protocols that require the actual bytes, e.g. an explicit
// b64_json response or a multipart-only reference. No disk cache is created.
export async function readEdgeBytes(path:string) {
  const row=edgeRecord(path);
  if (!row) return;
  if (row.size>100*MB) throw Error('R2 素材超出处理上限');
  const response=await fetch(edgeReadUrl(path)!,{signal:AbortSignal.timeout(120000),redirect:'error'});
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
