import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { sqlite } from '../db/index.js';
import { uploadPath } from './uploadAccess.js';
import { isCompatible } from './videoCompatibilityService.js';
import { buildR2ObjectKey, buildR2PublicUrl, historyBuckets, signR2Request } from './r2StorageService.js';
import { verifyReplica } from './verifiedReplica.js';
import { findVideoSubmissionReceipt } from './videoSubmissionReceiptService.js';
import { isTaskIdPlaceholder } from '../../shared/upstreamTaskId.js';

type Row = {id:number; result_url:string; metadata:string; model_id:string; user_id:number};
const pending = new Map<string,Promise<void>>();
const retryAfter = new Map<string,number>();
const waiting: Array<() => void> = [];
let running = 0;

async function scheduledRestore(source:string,target:string) {
  if (running >= 3) await new Promise<void>(resolve => waiting.push(resolve));
  else running++;
  try {
    if (!fs.existsSync(target)) await restore(source,target);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function original(source:string) {
  const rows = sqlite.prepare("SELECT id,result_url,user_id,metadata,model_id FROM contents WHERE type='video' AND status='completed' AND result_url LIKE ?")
    .all('%/' + path.basename(source) + '%') as Row[];
  const matches = rows.filter(r => uploadPath(r.result_url) === source);
  return matches.length === 1 ? matches[0] : undefined;
}

async function fromBucket(key:string, dir:string, current:()=>boolean) {
  const buckets = historyBuckets();
  if (!buckets.length) return;
  const mapping = sqlite.prepare('SELECT bucket_id,size_bytes,public_url FROM r2_object_locations WHERE relative_path=?')
    .get(key) as {bucket_id:number;size_bytes:number;public_url:string}|undefined;
  for (const b of buckets) {
    const objectKey = buildR2ObjectKey(key,b.keyPrefix);
    const url = buildR2PublicUrl(b.publicBaseUrl,objectKey);
    if (mapping && (mapping.bucket_id !== b.id || mapping.public_url !== url)) continue;
    const file = path.join(dir,'origin-'+b.id+path.extname(key));
    try {
      const signed = signR2Request({method:'GET',accountId:b.accountId,bucket:b.bucket,
        accessKeyId:b.accessKeyId,secretAccessKey:b.secretAccessKey,objectKey});
      const res = await fetch(signed.url,{headers:signed.headers,redirect:'error',signal:AbortSignal.timeout(120000)});
      const length = Number(res.headers.get('content-length'));
      const disk = fs.statfsSync(dir);
      if (res.status !== 200 || !res.body || res.headers.has('content-range') ||
          !Number.isSafeInteger(length) || length <= 0 || (mapping && mapping.size_bytes !== length)
          || length > disk.bavail * disk.bsize - 256*1024**2) {
        await res.body?.cancel();
        continue;
      }
      await pipeline(Readable.fromWeb(res.body as any),fs.createWriteStream(file,{flags:'wx'}));
      if (fs.statSync(file).size !== length) continue;
      await isCompatible(file); // ffprobe must find a video stream, any codec is accepted
      if (!mapping) {
        try {
          // Only verify. Never invoke the removal callback for a restored file.
          await verifyReplica(file,url,signed);
          if (current() && historyBuckets().includes(b)) {
            sqlite.prepare("INSERT OR IGNORE INTO r2_object_locations(relative_path,bucket_id,public_url,size_bytes,created_at) VALUES(?,?,?,?,datetime('now'))")
              .run(key,b.id,url,length);
          }
        } catch { console.warn('[history-video] public verification failed, retaining local copy', b.id); }
      }
      return file;
    } catch { console.warn('[history-video] origin unavailable',b.id); }
  }
}

async function fromTask(row:Row,dir:string) {
  const m = JSON.parse(row.metadata || '{}');
  const receipt = findVideoSubmissionReceipt(row.id);
  const task = [m.videoId,m.upstreamTaskId,m.upstream_task_id,m.taskId,m.task_id,receipt?.upstreamTaskId]
    .map(id => typeof id === 'string' || typeof id === 'number' ? String(id).trim() : '')
    .find(id => id && !isTaskIdPlaceholder(id));
  const channelId = Number(m.channelId || receipt?.channelId);
  const key = Number(m.channelApiKeyId || receipt?.channelApiKeyId) || null;
  if (!task || !channelId || (receipt && (receipt.upstreamTaskId !== task ||
      (receipt.channelId && receipt.channelId !== channelId) ||
      (receipt.channelApiKeyId && receipt.channelApiKeyId !== key)))) return;
  const { ChannelService } = await import('./channelService.js');
  const channel = ChannelService.getChannelRaw(channelId,key);
  if (!channel || (key && channel.apiKeyId !== key)) return;
  // Reuse only read-only polling, never the recovery/settlement workers.
  let url:string | undefined;
  if (['huss','minikey','funai','image2pro','wanfeng','pokoo','maxforai','xdeal'].includes(channel.type)) {
    if (channel.type === 'funai' && m.funAiCredential &&
        (await import('./funAiAdapter.js')).funAiCredential(channel) !== m.funAiCredential) return;
    if (channel.type === 'minikey' && m.minikeyCredential &&
        (await import('./minikeyAdapter.js')).minikeyCredential(channel) !== m.minikeyCredential) return;
    if (channel.type === 'wanfeng' &&
        !(await import('./wanfengVideoAdapter.js')).matchesWanfengCredential(channel,m.wanfengCredential)) return;
    if (channel.type === 'image2pro' &&
        (await import('./image2proAdapter.js')).image2proCredential(channel) !== m.image2proRequest?.credential) return;
    const { pollSpecificationVideo } = await import('./specificationAdapters.js');
    const result = await pollSpecificationVideo(channel,task,m.actualModel);
    if (result.status !== 'completed' || ('taskId' in result && result.taskId && result.taskId !== task)) return;
    url = result.resultUrl;
  } else {
    const { VideoRecoveryService } = await import('./videoRecoveryService.js');
    const result = await VideoRecoveryService.inspect(row.id,task,true);
    if (result.status !== 'completed' || result.videoId !== task || result.channelId !== channel.id ||
        (key && result.channelApiKeyId !== key)) return;
    url = result.upstreamResultUrl;
  }
  if (!url) return;
  const { downloadAndLocalizeVideo } = await import('./videoLocalizationService.js');
  return downloadAndLocalizeVideo(url,task,m.upstreamModel || m.actualModel || row.model_id,
    channel.id,key,undefined,m.zhiyingCredential,m.minikeyCredential,m.siYueTianVideoCredential,
    m.wanfengCredential,m.yinheCredential,m.zhiyingTransport,dir);
}

async function restore(source:string,target:string) {
  const row = original(source);
  if (!row) return;
  const current = () => {
    const latest = original(source);
    return latest?.id === row.id && latest.metadata === row.metadata && latest.user_id === row.user_id;
  };
  const parent = path.dirname(target);
  fs.mkdirSync(parent,{recursive:true});
  if (fs.realpathSync(parent) !== path.join(fs.realpathSync('data'),'uploads','videos')) return;
  const disk = fs.statfsSync(parent);
  if (disk.bavail * disk.bsize < 512*1024**2) return;
  const dir = fs.mkdtempSync(path.resolve('data','.video-restore-'));
  let stage = 'R2';
  try {
    let file = await fromBucket(source.slice(1),dir,current);
    if (!file && current()) {
      stage = 'original-task';
      file = await fromTask(row,dir);
    }
    if (!file) {
      console.warn('[history-video]',row.id,stage,'no verified result');
      return;
    }
    if (path.dirname(fs.realpathSync(file)) !== fs.realpathSync(dir)) return;
    await isCompatible(file);
    if (current()) fs.linkSync(file,target); // atomic, cannot overwrite a concurrent writer
  } catch (error) {
    console.warn('[history-video]', row.id,stage,error instanceof Error ? error.name : 'unavailable');
  } finally {
    await fs.promises.rm(dir,{recursive:true,force:true});
  }
}

// Called after normal access checks and a failed replica lookup. Never scan the library on startup.
export async function restoreMissingVideo(source:string) {
  if (!/^\/uploads\/videos\/[a-zA-Z0-9_.-]+\.(mp4|webm|mov|mkv|m4v)$/i.test(source)) return;
  const target = path.resolve('data',source.slice(1));
  if (fs.existsSync(target)) return;
  const active = pending.get(source);
  if (active) return active;
  if (waiting.length >= 24 || (retryAfter.get(source) || 0) > Date.now()) return;
  const work = scheduledRestore(source,target).finally(()=>{
    pending.delete(source);
    if (!fs.existsSync(target)) {
      if (retryAfter.size >= 500) retryAfter.delete(retryAfter.keys().next().value!);
      retryAfter.set(source,Date.now()+30000);
    }
  });
  pending.set(source,work);
  return work;
}
