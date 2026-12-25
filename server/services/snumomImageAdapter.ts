import { localResultImage, transferMedia, edgeEnabled } from './r2Edge.js';
import { mediaFetch } from './mediaTransport.js';
import { createHash } from 'node:crypto';
import { diagnosticJson, transportDiagnostic, upstreamDiagnostic } from './upstreamDiagnostic.js';
import { downloadPublicMedia } from './publicImageDownload.js';
import { isSnumomSubmissionRejection } from './snumomSubmissionRejection.js';

type Channel = { baseUrl:string; apiKey:string; type:string };
const endpoint = (c:Channel) => c.baseUrl.replace(/\/+$/, '').replace(/\/v1$/i,'') + '/v1/images';
export const snumomImageCredential = (c:Channel) => createHash('sha256').update(JSON.stringify([endpoint(c),c.apiKey])).digest('hex');
export class SnumomImageError extends Error {
  constructor(message:string,readonly rejected=false,readonly status=0) { super(message); }
}
const validId = (id:unknown):id is string => typeof id==='string' && /^[a-zA-Z0-9_-]{1,256}$/.test(id);
async function exchange(c:Channel, id?:string, payload?:object, accept?:(id:string)=>void) {
  const stage=id?'图片查询 '+id:'图片提交';
  if(id !== undefined && !validId(id)) throw new Error('snumom 图片任务编号无效');
  let res:Response;
  try {
    res=await fetch(endpoint(c)+(id?'/'+id:''),{
      method:id?'GET':'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},
      body:id?undefined:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(60000)
    });
  } catch(e) { throw new SnumomImageError(transportDiagnostic('snumom',stage,e,c.apiKey)); }
  const raw=await diagnosticJson('snumom',stage,res,c.apiKey);
  // The gateway wraps the provider's native image result. Its numeric row id
  // and data.data.id are not the public task handle used for polling.
  const wrapped = raw?.code === 'success' && validId(raw?.data?.task_id);
  const task = wrapped ? raw.data : raw;
  const taskId = wrapped ? task.task_id : raw?.id || raw?.task_id;
  const error=(reason:string)=>upstreamDiagnostic('snumom',stage+' · '+reason,raw?.fail_reason ? {message:raw.fail_reason,code:raw.code}:raw,c.apiKey,res.status,res.headers.get('x-request-id')||undefined);
  if ((!wrapped && raw?.id && raw?.task_id && raw.id!==raw.task_id)
    || (wrapped && raw.task_id && raw.task_id !== taskId) || (id && taskId && id!==taskId))
    throw new SnumomImageError(error('任务编号不一致'));
  if(!id && validId(taskId)) accept!(taskId);
  if(!res.ok || (!id && !validId(taskId))) {
    const rejected=!id && !taskId && !raw?.status && !raw?.data && !raw?.submission_id && !raw?.url && !raw?.metadata &&
      !['location','x-task-id','task-id'].some(h=>res.headers.has(h)) &&
      (isSnumomSubmissionRejection(res.status,JSON.stringify(raw),c,res.headers) ||
       ([400,401,402,403,422].includes(res.status) && typeof raw?.error?.message==='string' && !!raw.error.message.trim()));
    throw new SnumomImageError(error(id?'查询异常':rejected?'明确拒绝':'受理待核实'),rejected,res.status);
  }
  const original=id || taskId;
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new SnumomImageError(error('查询回执格式无效'));
  const status = typeof task.status === 'string' ? task.status.trim().toLowerCase() : '';
  const image = wrapped ? task.data : task;
  const inner = wrapped && typeof image?.status === 'string' ? image.status.trim().toLowerCase() : '';
  const done = status === 'completed' || (wrapped && status === 'success');
  if (wrapped && inner && ((done && inner !== 'completed') || (status === 'failed' && inner !== 'failed'))) {
    throw new SnumomImageError(error('内外层任务状态不一致'));
  }
  if (status === 'failed') {
    const detail = wrapped ? upstreamDiagnostic('snumom',stage+' · 任务失败',{
      message:task.fail_reason || image?.fail_reason || task.message, error:image?.error || task.error,
      code:task.error_code || image?.error_code,
    },c.apiKey,res.status,res.headers.get('x-request-id') || undefined) : error('任务失败');
    return {taskId:original,status:'failed',error:detail,imageUrl:''};
  }
  if (done) {
    // A successful gateway row can also contain a URL in fail_reason. Never use it.
    const links = [image?.url, image?.metadata?.url, image?.result_url,
      Array.isArray(image?.urls) && image.urls[0], Array.isArray(image?.metadata?.urls) && image.metadata.urls[0],
      task.result_url];
    const url = links.find(link => typeof link === 'string' && /^https:\/\//i.test(link));
    if (!url && links.some(Boolean)) throw new SnumomImageError(error('成品链接无效'));
    return {taskId:original,status:'completed',imageUrl:url || endpoint(c)+'/'+original+'/content',error:''};
  }
  if(id && !['queued','pending','processing','in_progress','submitted','running'].includes(status))
    throw new SnumomImageError(error('未识别的查询状态'));
  return {taskId:original,status:'processing',imageUrl:'',error:''};
}
export const pollSnumomImage=(c:Channel,id:string)=>exchange(c,id);
export const submitSnumomImage=(c:Channel,payload:object,accept:(id:string)=>void)=>exchange(c,undefined,payload,accept);

export async function snumomImageData(c:Channel,id:string,source:string,prefix?:string) {
  if(!validId(id)) throw new Error('snumom 图片任务编号无效');
  const signal=AbortSignal.timeout(90000), max=32*1024*1024;
  let bytes:Buffer|undefined;
  const content = endpoint(c)+'/'+id+'/content';
  if (prefix && edgeEnabled()) {
    const path=await transferMedia({kind:'image',identity:prefix,prefix:'uploads/'+prefix,max,
      fallback:async()=>{
        const data=await snumomImageData(c,id,source);
        return localResultImage(prefix,Buffer.from(data.split(',')[1],'base64'));
      }},async()=>{
      if (source!==content) {
        const res=await mediaFetch(source,{signal});
        if (res.ok) return;
        if (![400,401,403,404,410].includes(res.status)) throw Error('snumom 图片下载 HTTP '+res.status);
      }
      const res=await mediaFetch(content,{headers:{Authorization:'Bearer '+c.apiKey},signal});
      if (!res.ok) throw Error('snumom 图片下载 HTTP '+res.status+'，未取得成品');
    });
    return (await import('./uploadAccess.js')).registerUpload('/'+path);
  }
  if (source !== content) {
    try { bytes = await downloadPublicMedia(source,signal,max,'image',true); }
    catch (error:any) {
      if (![400,401,403,404,410].includes(error?.httpStatus)) throw error;
      source = content;
    }
  }
  if(source===content) {
    const res=await fetch(source,{headers:{Authorization:'Bearer '+c.apiKey},redirect:'manual',signal});
    const location=res.headers.get('location');
    if(res.status===200 && res.body) {
      const chunks:Buffer[]=[]; let size=0;
      for await(const chunk of res.body as any) {
        size+=chunk.length;
        if(size>max) throw new Error('snumom 图片超过 32 MiB');
        chunks.push(Buffer.from(chunk));
      }
      bytes=Buffer.concat(chunks);
    } else {
      await res.body?.cancel();
      if(![301,302,303,307,308].includes(res.status) || !location) throw new Error('snumom 图片下载 HTTP '+res.status+'，未取得成品');
      source=new URL(location,source).href;
    }
  }
  bytes ??= await downloadPublicMedia(source,signal,max,'image',true);
  const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
    bytes.subarray(0,3).toString('hex')==='ffd8ff'?'jpeg':
    bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP'?'webp':null;
  if(!mime) throw new Error('snumom 返回的成品不是 PNG、JPEG 或 WebP 图片');
  return 'data:image/'+mime+';base64,'+bytes.toString('base64');
}
