import { directorPhase, editorialPhase, readGeminiStream, streamLimits } from './gemini-stream.mjs';
import fs from 'node:fs/promises';

// Local Gemini2API preview only. Production always uses the site's channel and ledger.
export function previewGemini({ baseUrl, key, model='gemini-auto', allowHttp=false, fetchFn=fetch }) {
  const endpoint=new URL(baseUrl);
  if (!key?.trim() || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol==='https:' || (allowHttp && endpoint.protocol==='http:')) ||
      !/^[\w.-]+$/.test(model)) throw Error('本机 Gemini 服务配置无效');
  endpoint.pathname=endpoint.pathname.replace(/\/+$/,'').replace(/\/v1beta$/,'')+'/v1beta/models/'+model+':generateContent';
  return {
    id:model, name:model+' · 本机接口'+(endpoint.protocol==='http:'?' (HTTP)':''),
    async requestModel({input},request,mark) {
      if(!input.automatic || input.modelId!==model) throw Error('本机模型仅供自动拉片');
      const parts=[{text:request.prompt}];
      for(const image of request.images || []) parts.push({inlineData:{mimeType:'image/jpeg',data:image.split(',')[1]}});
      if(request.video) parts.push({inlineData:{mimeType:'video/mp4',data:(await fs.readFile(request.video)).toString('base64')}});
      const stream=editorialPhase(request.phase) && !request.video;
      const body=JSON.stringify({contents:[{role:'user',parts}],generationConfig:{
        temperature:0.15,responseMimeType:'application/json',maxOutputTokens:directorPhase(request.phase) ? 16384 : stream ? 8192 : 32768,
      }});
      const url=stream ? new URL(endpoint.href.replace(/:generateContent$/,':streamGenerateContent?alt=sse')) : endpoint;
      const limits=stream ? streamLimits(request.phase) : null;
      mark();
      const response=await fetchFn(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(limits?.deadlineMs??240000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key.trim()}});
      const data=response.ok && stream ? await readGeminiStream(response,{...limits,onPartial:request.onPartial,key:key.trim()}) : await response.json().catch(()=>null);
      if (!response.ok || data?.error) {
        const detail=data?.detail?.error || data?.error;
        const confirmedRejection=response.status===401 && detail?.type==='auth_error' &&
          !data?.id && !data?.task_id && !data?.usageMetadata && !data?.candidates;
        const reason=String(detail?.message || detail?.type || '服务未返回有效结果').replaceAll(key.trim(),'***').slice(0,240);
        throw Object.assign(Error('Gemini2API HTTP '+response.status+' · '+reason),{httpStatus:response.status,confirmedRejection});
      }
      const candidate=data?.candidates?.[0];
      if (!Array.isArray(candidate?.content?.parts)) throw Error('Gemini2API 未返回候选内容，请核实原请求');
      const text=candidate.content.parts.filter(p=>!p?.thought).map(p=>p?.text || '').join('').trim();
      return text || JSON.stringify({emptyResponse:true,finishReason:candidate.finishReason});
    },
  };
}
