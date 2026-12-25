import { edgeReadUrl, playbackKey, edgeRecord } from './r2Edge.js';
import type { Request, Response } from 'express';
import path from 'node:path';
import { buildR2ObjectKey, mappedBucket, signR2Request, verifiedFile } from './r2StorageService.js';
import { isPublicVideoResult } from './uploadAccess.js';

// Call only after source authorization. Never expose a permanent CDN link for
// protected originals. A fetch without explicit opt-in stays same-origin.
export async function redirectMedia(req:Request,res:Response,key:string,filename?:string) {
  const media=playbackKey(key);
  let edge;
  try { edge=edgeReadUrl(media,filename && media!==key?path.parse(filename).name+'.mp4':filename); } catch { return false; }
  if (edge && ['GET','HEAD'].includes(req.method)) {
    const direct=!filename && req.get?.('Sec-Fetch-Dest')==='video' && req.get?.('Sec-Fetch-Mode')!=='cors' &&
      req.query.proxy!=='1' && isPublicVideoResult('/'+key) && verifiedFile(edgeRecord(media)!.object_key)?.public_url;
    // A browser cannot fall back after a redirect to a failed Worker.
    if (!direct && !edgeRecord(media)?.private) {
      try {
        const probe=await fetch(edge,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(3000)});
        await probe.body?.cancel();
        if (probe.status!==200 || Number(probe.headers.get('content-length'))!==edgeRecord(media)?.size) return false;
      } catch { return false; }
    }
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).redirect(302,direct || edge);
    return true;
  }
  if (req.method!=='GET' || req.query.local==='1' || req.query.proxy==='1') return false;
  const destination = req.get('Sec-Fetch-Dest') || '';
  const direct = req.query.direct==='1';
  const download = filename && ['navigate','no-cors'].includes(req.get('Sec-Fetch-Mode') || '');
  if (!direct && !download && !['video','image','audio','document'].includes(destination)) return false;
  if (!direct && req.get('Sec-Fetch-Mode')==='cors') return false;
  const verified = verifiedFile(key);
  const bucket = verified && mappedBucket(key);
  if (!verified || !bucket) return false;
  const publicVideo = !filename && destination==='video' && isPublicVideoResult('/'+key);
  const file = filename && path.basename(filename,path.extname(filename)).replace(/[^\w.\-\u4e00-\u9fff]/g,'_').slice(0,110)+path.extname(key);
  const url = publicVideo ? verified.public_url : signR2Request({
    ...bucket, method:'GET', objectKey:buildR2ObjectKey(key,bucket.keyPrefix), presignGet:true,
    queryParams: file ? {'response-content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file)} : undefined,
  }).url;
  try {
    // An endpoint ignoring attachment overrides would open the video instead of saving it.
    const probe = await fetch(url,{headers:{Range:'bytes=0-0'},signal:AbortSignal.timeout(3000),redirect:'error'});
    await probe.body?.cancel();
    if (probe.status!==206 || probe.headers.get('content-range')!=='bytes 0-0/'+verified.size_bytes
        || (file && !/^attachment\b/i.test(probe.headers.get('content-disposition') || ''))) return false;
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'}).redirect(302,url);
    return true;
  } catch { return false; }
}
