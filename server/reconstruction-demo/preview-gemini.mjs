import { directorPhase, editorialPhase, readGeminiStream, streamLimits } from './gemini-stream.mjs';
import fs from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { emptyStop, qualityPhase, unavailableAccount, rejectedTextRequest, gatewayTimeout } from './director-recovery.mjs';

// Local Gemini2API preview only. Production always uses the site's channel and ledger.
export function previewGemini({ baseUrl, key, model='gemini-auto', allowHttp=false, fetchFn=fetch, sleep=wait }) {
  const endpoint=new URL(baseUrl);
  if (!key?.trim() || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol==='https:' || (allowHttp && endpoint.protocol==='http:')) ||
      !/^[\w.-]+$/.test(model)) throw Error('本机 Gemini 服务配置无效');
  endpoint.pathname=endpoint.pathname.replace(/\/+$/,'').replace(/\/v1beta$/,'')+'/v1beta/models/'+model+':generateContent';
  const preview={
    id:model, name:model+' · 本机接口'+(endpoint.protocol==='http:'?' (HTTP)':''),
    async requestModel({input},request,mark) {
      if(!input.automatic || input.modelId!==model) throw Error('本机模型仅供自动拉片');
      const parts=[{text:request.prompt}];
      for(const image of request.images || []) parts.push({inlineData:{mimeType:'image/jpeg',data:image.split(',')[1]}});
      if(request.video) parts.push({inlineData:{mimeType:'video/mp4',data:(await fs.readFile(request.video)).toString('base64')}});
      const quality=qualityPhase(input,request);
      const stream=!quality && editorialPhase(request.phase) && !request.video;
      const body=JSON.stringify({contents:[{role:'user',parts}],generationConfig:{
        temperature:0.15,responseMimeType:'application/json',maxOutputTokens:quality || directorPhase(request.phase) ? 16384 : stream ? 8192 : 32768,
      }});
      const url=stream ? new URL(endpoint.href.replace(/:generateContent$/,':streamGenerateContent?alt=sse')) : endpoint;
      const limits=stream ? streamLimits(request.phase) : null;
      const adaptive=quality && input.director?.integrityRevision>=3;
      let data;
      let hold=request.deferred;
      const backoff=adaptive?[20000,45000,60000,90000,120000]:[20000,45000,60000];
      for(;;){
        if(hold) await sleep(Math.max(0,hold.resumeAt-Date.now()));
        mark();
        let response;
        try{
          response=await fetchFn(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(limits?.deadlineMs??240000),
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+key.trim()}});
        }catch(error){
          // Native fetch rejected during DNS/TCP establishment. A read
          // timeout, socket reset, AbortError or generic 5xx is ambiguous.
          const cause=error?.cause;
          const beforeConnect=(cause?.syscall==='getaddrinfo'&&['EAI_AGAIN','ENOTFOUND'].includes(cause.code))||
            (cause?.syscall==='connect'&&['ECONNREFUSED','ETIMEDOUT'].includes(cause.code))||
            (cause?.code==='UND_ERR_CONNECT_TIMEOUT'&&cause.name==='ConnectTimeoutError');
          const attempt=hold?.attempt??0;
          if(!adaptive || !beforeConnect || !request.onDeferred || attempt>=backoff.length)throw error;
          hold={attempt:attempt+1,resumeAt:Date.now()+backoff[attempt],reason:'连接未建立 · '+cause.code,connect:true};
          request.onDeferred(hold);
          continue;
        }
        data=response.ok && stream ? await readGeminiStream(response,{...limits,onPartial:request.onPartial,key:key.trim()}) : await response.json().catch(()=>null);
        if(response.ok && !data?.error && !data?.detail?.error)break;
        const detail=data?.detail?.error || data?.error;
        const unavailable=unavailableAccount(response.status,data);
        const rejected=quality && input.director?.integrityRevision===4 && !input.director.images?.length &&
          !request.images?.length && rejectedTextRequest(response.status,data);
        const confirmedRejection=unavailable || rejected || (response.status===401 && detail?.type==='auth_error' &&
          !data?.id && !data?.task_id && !data?.taskId && !data?.data && !data?.usageMetadata && !data?.candidates && !data?.usage);
        const reason=String(detail?.message || detail?.type || '服务未返回有效结果').replaceAll(key.trim(),'***')
          .replace(/(?:https?:\/\/|data:image\/|bearer\s+|cookie:\s*)\S+/gi,'***').slice(0,240);
        const attempt=hold?.attempt??0;
        if(quality && (unavailable || rejected) && request.onDeferred && attempt<backoff.length){
          const delay=response.headers.get('retry-after')?.trim();
          const retryMs=!delay?0:/^\d+$/.test(delay)?Number(delay)*1000:Math.max(0,Date.parse(delay)-Date.now());
          if(!Number.isFinite(retryMs)||retryMs>180000)
            throw Object.assign(Error('Gemini2API HTTP 503 · '+reason),{httpStatus:503,confirmedRejection});
          hold={attempt:attempt+1,resumeAt:Date.now()+Math.max(retryMs,backoff[attempt]),reason:'HTTP 503 · '+reason,
            ...(rejected?{rejected:true}:{})};
          request.onDeferred(hold);
          continue;
        }
        // Only the local director queue provides this callback. Exhaustion
        // saves the fingerprint but does not schedule more automatic work.
        if(adaptive && input.director.integrityRevision>=4 && (unavailable||rejected) && attempt>=backoff.length &&
           request.onExhausted && !response.headers.get('retry-after')){
          request.onExhausted({attempt,resumeAt:0,reason:'HTTP 503 · '+reason,rejected});
          throw Object.assign(Error('模型服务暂不可用，已达到自动重试上限。服务恢复后可继续上次任务。'),{taskStatus:'failed'});
        }
        const isolated=quality && response.status===504 && !request.images?.length && gatewayTimeout(reason) &&
          Object.keys(data||{}).every(k=>k==='detail'||k==='error') && !(data.detail&&data.error) &&
          (!data.detail||Object.keys(data.detail).every(k=>k==='error')) &&
          Object.keys(detail).every(k=>['message','type','param','code'].includes(k) &&
            (detail[k]==null||['string','number'].includes(typeof detail[k])));
        throw Object.assign(Error('Gemini2API HTTP '+response.status+' · '+reason),{httpStatus:response.status,confirmedRejection,isolated});
      }
      const candidate=data?.candidates?.[0];
      if (!Array.isArray(candidate?.content?.parts)) throw Error('Gemini2API 未返回候选内容，请核实原请求');
      const text=candidate.content.parts.filter(p=>!p?.thought).map(p=>p?.text || '').join('').trim();
      if(quality && candidate.finishReason==='STOP' && !text)return emptyStop();
      if(quality && !candidate.finishReason)throw Error('Gemini2API 未返回结束标记，请核实原请求');
      return text || JSON.stringify({emptyResponse:true,finishReason:candidate.finishReason});
    },
  };
  preview.requestModel.localQualityParallel=true;
  preview.requestModel.localPreviewModel=model;
  preview.requestModel.localPreviewName=preview.name;
  return preview;
}
