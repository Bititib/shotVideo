import { api } from './client';

type Media = {url:string;bytes:number};
type Grant = {enabled:false}|{enabled:true;media?:Media;endpoint?:string;grant?:string};

// Only an explicit disabled response permits a same-origin upload. Never send
// site credentials, cookies, or a raw file to the application in direct mode.
async function sendMedia(input:Blob|string,filename:string,signal?:AbortSignal,musicKey?:string) {
  const session=()=>typeof localStorage==='undefined'?null:localStorage.getItem('token');
  const token=session();
  const check=()=>{
    signal?.throwIfAborted();
    if (session()!==token) throw Error('登录状态已变化，请重新上传');
  };
  let blob:Blob;
  if (typeof input==='string') {
    if (!input.startsWith('data:')) throw Error('素材格式无效');
    blob=await (await fetch(input,{signal})).blob();
  } else blob=input;
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),
    n=>n.toString(16).padStart(2,'0')).join('');
  check();
  const musicTypes:Record<string,string>={aac:'audio/aac',flac:'audio/flac',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',m4a:'audio/mp4'};
  const mime=musicKey?musicTypes[filename.split('.').pop()!.toLowerCase()]:blob.type.split(';')[0].replace('audio/x-wav','audio/wav').replace('audio/mp3','audio/mpeg').replace('image/jpg','image/jpeg');
  const job=await api.post<Grant>('/media/direct',{filename,size:blob.size,digest,mime,musicKey},{signal});
  check();
  if (job?.enabled===false) return null;
  if (job?.enabled!==true) throw Error('R2 直传授权无效');
  if (job.media) return job.media;
  if (!job.grant || !job.endpoint?.startsWith('https://')) throw Error('R2 直传授权无效');
  const uploadSignal=signal && typeof AbortSignal.any==='function' ? AbortSignal.any([signal,AbortSignal.timeout(180000)]) : signal || AbortSignal.timeout(180000);
  const response=await fetch(job.endpoint,{method:'PUT',body:blob,redirect:'error',credentials:'omit',
    headers:{'X-Upload-Ticket':job.grant},signal:uploadSignal});
  const result=await response.json();
  if (!response.ok || !result.receipt) throw Error('R2 直传失败 '+(result.error || response.status));
  check();
  if (musicKey) return {directReceipt:String(result.receipt)};
  const completed=await api.post<Media>('/media/direct/complete',{receipt:result.receipt},{signal});
  check();
  if (!completed?.url) throw Error('素材上传回执无效');
  return completed;
}

export async function directMedia(input:Blob|string,filename:string,signal?:AbortSignal) {
  const result=await sendMedia(input,filename,signal);
  if (result && (!('url' in result) || !/^\/api\/media\/[\w-]+$/.test(result.url))) throw Error('素材上传回执无效');
  return result as Media|null;
}
export async function directMusic(input:File,filename:string,musicKey:string) {
  const result=await sendMedia(input,filename,undefined,musicKey);
  if (!result) return null;
  if (!('directReceipt' in result)) throw Error('音乐上传回执无效');
  return result.directReceipt;
}

// Finish transfers before submitting the generation request. Keep the editor's
// original sources intact for cancellation, session changes and offline edits.
export async function directReferences<T extends object>(params:T,signal:AbortSignal):Promise<T> {
  const body={...params} as Record<string,unknown>;
  const seen=new Map<string,string>();
  const convert=async(value:unknown)=>{
    if (typeof value!=='string' || !/^data:(image|video|audio)\//i.test(value)) return value;
    if (seen.has(value)) return seen.get(value);
    const remote=await directMedia(value,'参考素材',signal);
    const reference=remote?.url ?? value;
    seen.set(value,reference);
    return reference;
  };
  for (const field of ['reference_images','reference_video','reference_videos','audio_url','audio_urls','first_frame','last_frame']) {
    const value=body[field];
    if (Array.isArray(value)) {
      const output=[];
      for (const item of value) output.push(await convert(item));
      body[field]=output;
    } else if (typeof value==='string') body[field]=await convert(value);
  }
  signal.throwIfAborted();
  return body as T;
}
