import fs from 'node:fs/promises';
import path from 'node:path';
import { BACKFILL_MIME_BY_EXT, expireLeases, getR2BackfillStatus, leased, mirrorFileToR2InBackground,
  getR2Config, r2CleanupEnabled, signedOrigin, verifiedFile } from './r2StorageService.js';
import { mirrorPrivate, privateRoots, releasePrivateCopy } from './r2PrivateFiles.js';
import { finishLocalTask, localTasks, sameLocalFile, type LocalTask } from './r2LocalTasks.js';
import { verifyReplica } from './verifiedReplica.js';

const minute = 60_000;
let scanning=false;
const list = (dir:string) => fs.readdir(dir,{withFileTypes:true}).catch(err=>{
  if(err.code==='ENOENT') return [];
  throw err;
});

// Only disposable derivatives with known generated names. Never evict uploads,
// private files or archived posters by age or under disk pressure.
export async function trimMediaCache(now=Date.now(),limit=1024**3) {
  const files=[];
  for (const [directory,pattern] of [
    ['data/video_cache',/^[a-f0-9]{64}\.(?:mp4|webm)(?:\.h264\.mp4)?$/],
    ['data/media-previews',/^[a-f0-9]{64}\.(webp|jpg)$/],
    [process.env.MEDIA_STORAGE_DIR || 'data/private-media',/^[a-f0-9-]{36}\.bin\.h264\.mp4$/],
  ] as const) {
    for (const entry of await list(directory)) {
      if (!entry.isFile() || !pattern.test(entry.name)) continue;
      const file=path.join(directory,entry.name);
      const stat=await fs.lstat(file).catch(()=>null);
      if (stat?.isFile()) files.push({file,size:stat.size,mtime:stat.mtimeMs});
    }
  }
  let size=files.reduce((n,f)=>n+f.size,0);
  for (const item of files.sort((a,b)=>a.mtime-b.mtime)) {
    const age=now-item.mtime;
    if (age < 30*minute || (age < 6*60*minute && size<=limit)) continue;
    const stat=await fs.lstat(item.file).catch(()=>null);
    if (!stat?.isFile() || stat.mtimeMs!==item.mtime) continue;
    await fs.unlink(item.file).then(()=>{size-=item.size;},()=>{});
  }
}

// Never discover uploads by walking the historical directories. Only retry
// registered new writes and release copies created by an authorized read.
async function processTask(task:LocalTask, now:number) {
  const key=task.relative_path;
  const privateRoot=privateRoots().find(r=>key.startsWith(r.prefix) && r.match.test(key.slice(r.prefix.length)));
  const root=privateRoot?.root || (key.startsWith('uploads/') ? 'data/uploads'
    : key.startsWith('reference-assets/') ? process.env.PUBLIC_REFERENCE_DIR || 'data/public-reference-assets'
    : key.startsWith('media-previews/') ? 'data/media-previews/archived' : undefined);
  if (!root || !/^(?:[\w-]+\/)+[\w.-]+$/.test(key) || key.includes('..')) return finishLocalTask(task);
  const file=path.resolve(root,key.slice(key.indexOf('/')+1));
  if (!sameLocalFile(task,file)) return finishLocalTask(task);
  if (leased(key) || now-(await fs.lstat(file)).mtimeMs < (task.kind==='working'?30:10)*minute) return;
  if ((!r2CleanupEnabled() && (task.kind!=='retry' || privateRoot)) || !sameLocalFile(task,file)) return;
  if (task.kind==='retry') {
    if (privateRoot) await mirrorPrivate(file);
    else await mirrorFileToR2InBackground(file,key,BACKFILL_MIME_BY_EXT[path.extname(file).toLowerCase()]);
    return;
  }
  if (privateRoot) return releasePrivateCopy(file,task);
  const record=verifiedFile(key), origin=signedOrigin(key);
  if (!record || !origin) return;
  const remove=await verifyReplica(file,record.public_url,origin);
  await remove(digest=>digest===record.digest && verifiedFile(key)?.digest===digest &&
    r2CleanupEnabled() && !leased(key) && sameLocalFile(task,file));
  finishLocalTask(task);
}

export async function runR2Maintenance(now=Date.now()) {
  if (scanning) return;
  scanning=true;
  try {
    expireLeases();
    await trimMediaCache(now);
    if (!getR2Config().enabled) return;
    for (const task of localTasks()) {
      if (!getR2Config().enabled || getR2BackfillStatus().status==='running') return;
      await processTask(task,now).catch(()=>console.warn('[r2] 文件复核失败，保留本地副本'));
    }
  } finally {scanning=false;}
}

export function startR2Maintenance() {
  const run=()=>void runR2Maintenance().catch(()=>console.warn('[r2] 后台同步扫描中断，下一轮继续'));
  setTimeout(run,30_000).unref();
  setInterval(run,10*minute).unref();
}
