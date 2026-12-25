import { REFERENCE_IMAGE_DEFAULT_OUTPUT } from '../../shared/referenceImage.js';
import { upstreamMediaReadUrl, verifiedDirectMedia } from './r2Edge.js';
import type { ZonghengMediaKind } from './zonghengMediaService.js';

type Input = { images:string[]; videos:string[]; audios:string[]; firstFrame?:string; lastFrame?:string };
export class CanvasReferenceError extends Error {}
const label = {image:'参考图',video:'参考视频',audio:'参考音频'};
const v6kTypes = /^(?:image\/(?:jpeg|png|gif|webp)|video\/(?:mp4|webm)|audio\/(?:mpeg|mp4|aac|flac|ogg|wav))$/;
type Protocol = 'v6k' | 'url';

// A browser can request the direct path, but cannot select an arbitrary R2 key,
// owner, preview, signed URL or mislabelled object. Repeat this check at dispatch.
function original(owner:number,source:string,kind:ZonghengMediaKind,protocol:Protocol) {
  const id=/^\/api\/media\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(source)?.[1];
  const media=id && verifiedDirectMedia(id,owner);
  if (!media) throw Error('R2 原件不存在、未完成直传或无权访问');
  if (!media.mime.startsWith(kind+'/') || (protocol==='v6k' && !v6kTypes.test(media.mime))) throw Error('文件类型不符或当前渠道不支持');
  const limit=kind==='image' ? REFERENCE_IMAGE_DEFAULT_OUTPUT : (protocol==='v6k'?25:40)*1024*1024;
  if (media.bytes<4 || media.bytes>limit) throw Error('文件大小不符合限制，上限为 '+(limit/1024/1024)+' MB');
  return media;
}

// Run before a content record or reservation is created. Do not persist a
// one-hour read grant in the canvas/undo queue.
export function validateCanvasR2References(owner:number,refs:Input,protocol:Protocol='v6k') {
  const unique=new Set<string>();
  let total=0;
  const check=(items:string[],kind:ZonghengMediaKind)=>{
    items.forEach((source,index)=>{
      try {
        const file=original(owner,source,kind,protocol);
        if (!unique.has(file.id)) total+=file.bytes;
        unique.add(file.id);
      } catch (error:any) { throw Error(label[kind]+(index+1)+'：'+error.message); }
    });
  };
  check([...refs.images,...[refs.firstFrame,refs.lastFrame].filter((v):v is string=>!!v)],'image');
  check(refs.videos,'video');
  check(refs.audios,'audio');
  if (total>120*1024*1024) throw Error('参考素材总量超过 120 MB，请减少素材');
}

async function prepareOne(owner:number,source:string,kind:ZonghengMediaKind,protocol:Protocol) {
  const media=original(owner,source,kind,protocol);
  // Sign the original immediately before submission. Only HEAD is permitted
  // here. Never download the file, follow a redirect or publish a local copy.
  const url=upstreamMediaReadUrl(media.id,owner,kind);
  if (!url) throw Error('未取得 R2 原件读取授权');
  const check=await fetch(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(15_000)})
    .catch(()=>{throw Error('Worker 原件检查连接失败或超时');});
  if (check.status!==200 || Number(check.headers.get('content-length'))!==media.bytes ||
    check.headers.get('content-type')?.split(';')[0]!==media.mime)
    throw Error('Worker 原件检查失败，HTTP '+check.status+'，请核对文件大小和类型');
  return url;
}

export async function canvasR2Urls(owner:number,sources:string[],kind:ZonghengMediaKind,protocol:Protocol='v6k') {
  const unique=[...new Set(sources)];
  const prepared=new Map<string,string>();
  // Limit concurrent checks, preserve slot order, and check duplicates once.
  for (let i=0;i<unique.length;i+=2) {
    const pair=unique.slice(i,i+2);
    const results=await Promise.allSettled(pair.map(source=>prepareOne(owner,source,kind,protocol)));
    for (const [slot,result] of results.entries()) {
      const source=pair[slot];
      if (result.status==='rejected') {
        const message=result.reason instanceof Error ? result.reason.message : '原件检查失败';
        throw new CanvasReferenceError(label[kind]+(sources.indexOf(source)+1)+'：'+message+'。生成请求尚未发送。');
      }
      prepared.set(source,result.value);
    }
  }
  return sources.map(source=>prepared.get(source)!);
}

// Only the throwaway dispatch copy contains usable read grants. Original
// fields and the persisted request body keep the stable private media IDs.
export async function signCanvasInputs<T extends Input>(owner:number,request:T):Promise<T> {
  const images=await canvasR2Urls(owner,[...request.images,...[request.firstFrame,request.lastFrame].filter((s):s is string=>!!s)],'image','url');
  return {...request,images:images.slice(0,request.images.length),
    firstFrame:request.firstFrame && images[request.images.length],
    lastFrame:request.lastFrame && images[request.images.length+Number(!!request.firstFrame)],
    videos:await canvasR2Urls(owner,request.videos,'video','url'),
    audios:await canvasR2Urls(owner,request.audios,'audio','url')};
}
