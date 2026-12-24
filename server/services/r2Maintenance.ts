import fs from 'node:fs/promises';
import path from 'node:path';
import { BACKFILL_MIME_BY_EXT, collectUploadFiles, expireLeases, getR2BackfillStatus, isR2ActiveForReferences,
  isR2ActiveForUploads, leased, mirrorFileToR2InBackground, r2CleanupEnabled } from './r2StorageService.js';
import { mirrorPrivate, privateRoots } from './r2PrivateFiles.js';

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
    ['data/video_cache',/^[a-f0-9]{64}\.mp4(?:\.h264\.mp4)?$/],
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

// The immutable local file is the retry queue. Restarting never resubmits a
// generation. Yield to new work after every item, including long migrations.
export async function runR2Maintenance(now=Date.now()) {
  if (scanning) return;
  scanning=true;
  try {
    expireLeases();
    await trimMediaCache(now);
    if (!r2CleanupEnabled() || getR2BackfillStatus().status==='running') return;
    for (const {root,prefix,match} of privateRoots()) {
      for (const entry of await list(root)) {
        if (!r2CleanupEnabled() || getR2BackfillStatus().status==='running') return;
        if (!entry.isFile()) continue;
        // Only abandoned ciphertext scratch files, never the plaintext input.
        const temp=entry.name.match(/^(.+)\.[a-f0-9-]{36}\.sealed$/);
        if (temp && match.test(temp[1])) {
          const file=path.join(root,entry.name);
          const stat=await fs.lstat(file).catch(()=>null);
          if (stat?.isFile() && now-stat.mtimeMs>24*60*minute) await fs.rm(file,{force:true});
          continue;
        }
        if (!match.test(entry.name) || leased(prefix+entry.name)) continue;
        const file=path.join(root,entry.name);
        const stat=await fs.stat(file).catch(()=>null);
        if (stat && now-stat.mtimeMs>=10*minute) await mirrorPrivate(file);
      }
    }
    for (const [root,prefix] of [
      [process.env.PUBLIC_REFERENCE_DIR || 'data/public-reference-assets','reference-assets/'],
      ['data/media-previews/archived','media-previews/'],
      ['data/uploads','uploads/'],
    ]) {
      if (!(prefix==='reference-assets/' ? isR2ActiveForReferences() : isR2ActiveForUploads())) continue;
      const files=await collectUploadFiles(path.resolve(root));
      for (const {fullPath,relPath,mtimeMs} of files) {
        if (!r2CleanupEnabled() || getR2BackfillStatus().status==='running') return;
        const name=relPath.slice('uploads/'.length);
        if (now-mtimeMs<10*minute || !/^(?:[\w-]+\/)*[\w.-]+$/.test(name)) continue;
        if (prefix==='reference-assets/' && !/^[a-f0-9-]{36}\.\w+$/.test(name)) continue;
        if (prefix==='media-previews/' && !/^[a-f0-9]{64}\.(webp|jpg)$/.test(name)) continue;
        const key=prefix+name;
        if (leased(key)) continue;
        await mirrorFileToR2InBackground(fullPath,key,BACKFILL_MIME_BY_EXT[path.extname(name).toLowerCase()]);
      }
    }
  } finally {scanning=false;}
}

export function startR2Maintenance() {
  const run=()=>void runR2Maintenance().catch(()=>console.warn('[r2] 后台同步扫描中断，下一轮继续'));
  setTimeout(run,30_000).unref();
  setInterval(run,10*minute).unref();
}
