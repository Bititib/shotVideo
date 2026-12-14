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
  const taskId=raw?.id || raw?.task_id;
  const error=(reason:string)=>upstreamDiagnostic('snumom',stage+' · '+reason,raw?.fail_reason ? {message:raw.fail_reason,code:raw.code}:raw,c.apiKey,res.status,res.headers.get('x-request-id')||undefined);
  if ((raw?.id && raw?.task_id && raw.id!==raw.task_id) || (id && taskId && id!==taskId))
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
  if(raw?.status==='failed') return {taskId:original,status:'failed',error:error('任务失败'),imageUrl:''};
  if(raw?.status==='completed') {
    const url=raw.url || raw.metadata?.url;
    if(url && (typeof url!=='string' || !/^https:\/\//i.test(url))) throw new SnumomImageError(error('成品链接无效'));
    return {taskId:original,status:'completed',imageUrl:url || endpoint(c)+'/'+original+'/content',error:''};
  }
  if(id && !['queued','pending','processing','in_progress','submitted','running'].includes(raw?.status))
    throw new SnumomImageError(error('未识别的查询状态'));
  return {taskId:original,status:'processing',imageUrl:'',error:''};
}
export const pollSnumomImage=(c:Channel,id:string)=>exchange(c,id);
export const submitSnumomImage=(c:Channel,payload:object,accept:(id:string)=>void)=>exchange(c,undefined,payload,accept);

export async function snumomImageData(c:Channel,id:string,source:string) {
  if(!validId(id)) throw new Error('snumom 图片任务编号无效');
  const signal=AbortSignal.timeout(90000), max=32*1024*1024;
  let bytes:Buffer|undefined;
  if(source===endpoint(c)+'/'+id+'/content') {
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
      if(res.status!==302 || !location) throw new Error('snumom 图片下载 HTTP '+res.status+'，未取得成品');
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
