import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { sqlite } from '../db/index.js';
import { buildR2ObjectKey, buildR2PublicUrl, historyBuckets, signR2Request } from './r2StorageService.js';
import { verifyReplica } from './verifiedReplica.js';

export async function readHistoryReplica(key:string, dir:string, current:()=>boolean, validate:(file:string)=>Promise<unknown>) {
  const mapping = sqlite.prepare('SELECT bucket_id,size_bytes,public_url FROM r2_object_locations WHERE relative_path=?')
    .get(key) as {bucket_id:number;size_bytes:number;public_url:string}|undefined;
  for (const b of historyBuckets(!mapping)) {
    if (!mapping && b.isActive===false) continue;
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
      await validate(file);
      if (!mapping) {
        try {
          // Only verify. Never invoke the removal callback for a restored file.
          await verifyReplica(file,url,signed);
          if (current() && historyBuckets(true).some(now=>now.isActive!==false && now.id===b.id && now.accountId===b.accountId &&
              now.bucket===b.bucket && now.publicBaseUrl===b.publicBaseUrl && now.keyPrefix===b.keyPrefix)) {
            sqlite.prepare("INSERT OR IGNORE INTO r2_object_locations(relative_path,bucket_id,public_url,size_bytes,created_at) VALUES(?,?,?,?,datetime('now'))")
              .run(key,b.id,url,length);
          }
        } catch { console.warn('[history-replica] public verification failed, retaining local copy', b.id); }
      }
      return file;
    } catch { console.warn('[history-replica] origin unavailable',b.id); }
  }
}
