import { readHistoryReplica } from './historyReplica.js';
import fs from 'node:fs';
import path from 'node:path';
import { sqlite } from '../db/index.js';
import { uploadPath } from './uploadAccess.js';
import { isCompatible } from './videoCompatibilityService.js';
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
    let file = await readHistoryReplica(source.slice(1),dir,current,isCompatible);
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
