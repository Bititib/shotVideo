import { directorPhase, editorialPhase, readGeminiStream, streamLimits } from '../reconstruction-demo/gemini-stream.mjs';
import { emptyStop, qualityPhase } from '../reconstruction-demo/director-recovery.mjs';
import fs from 'node:fs/promises';
import { withGeminiKeyFailover } from './aiService.js';
import { textSubmissionError } from './reconstructionTextResponse.js';
import { runWithTextModelBilling } from './reconstructionBilling.js';
import { buildOpenAiChatUrl, callOpenAiCompatibleAnalysis, findActiveTextChannelsForModel } from './reconstructionTextAnalysisService.js';
import { resolveArunosModelConfig } from './arunosModelConfigService.js';

const BATCH_TIMEOUT_MS = 240_000;

type Request = { phase:string; prompt:string; video?:string; images?:string[]; onPartial?:(text:string)=>void };
export async function requestPrecisionAnalysis(
  { task, input, state }: any, request: Request, mark: () => void,
) {
  const modelId = input.modelId;
  const channel = findActiveTextChannelsForModel(modelId)[0];
  if (!channel) throw new Error('所选分析模型没有可用渠道');
  const upstreamModel = channel.modelMapping?.[modelId] || modelId;
  const images = request.images || [];
  return runWithTextModelBilling<string>(state.userId, modelId, '自动拉片 · '+request.phase, 20000, 4000, async submitted => {
    const markSending = () => { mark(); submitted(); };
    if (channel.type !== 'gemini') {
      const arunosCfg = channel.type === 'arunos' ? resolveArunosModelConfig(channel.id, modelId, upstreamModel) : undefined;
      const response = await callOpenAiCompatibleAnalysis({
        url: buildOpenAiChatUrl(channel.baseUrl, channel.type), apiKey: channel.apiKey, upstreamModel,
        protocol: channel.type === 'arunos' ? 'Arunos' : 'OpenAI-compatible',
        ...(arunosCfg?.defaultReasoningEffort ? { reasoningEffort: arunosCfg.defaultReasoningEffort } : {}),
        ...(arunosCfg ? { maxTokens: Math.min(32768, arunosCfg.maxOutputTokens) } : {}),
        contentParts: [{type:'text',text:request.prompt}, ...images.map(url=>({type:'image_url',image_url:{url}}))],
        videoPath: channel.type === 'arunos' ? undefined : request.video, markSending, timeoutMs: BATCH_TIMEOUT_MS,
      });
      return {result:response.text,usage:response.usage};
    }
    const parts: any[] = images.map(url=>({inlineData:{mimeType:'image/jpeg',data:url.split(',')[1]}}));
    if (request.video) {
      if ((await fs.stat(request.video)).size > 18 * 1024 ** 2) throw new Error('精确分析批次超过内联体积限制');
      parts.push({inlineData:{mimeType:'video/mp4',data:(await fs.readFile(request.video)).toString('base64')}});
    }
    parts.push({text:request.prompt});
    let dispatched=false;
    return withGeminiKeyFailover({modelId:upstreamModel,apiKey:channel.apiKey}, async ({baseUrl,apiKey}) => {
      if (dispatched) throw new Error('Gemini 请求已发出，已阻止重复提交，请核对原回执');
      const base = (baseUrl || channel.baseUrl).replace(/\/+$/, '').replace(/\/v1beta$/i,'');
      const quality=qualityPhase(input,request);
      // Only use streaming on explicitly configured, compatible Gemini origins.
      const stream=editorialPhase(request.phase) && !request.video &&
        (process.env.RECON_GEMINI_STREAM_ORIGINS || '').split(',').map(s=>s.trim()).includes(new URL(base).origin);
      const url = base+'/v1beta/models/'+encodeURIComponent(upstreamModel)+(stream?':streamGenerateContent?alt=sse':':generateContent');
      const body = JSON.stringify({contents:[{role:'user',parts}],generationConfig:{
        temperature:0.15,responseMimeType:'application/json',maxOutputTokens:quality || directorPhase(request.phase) ? 16384 : editorialPhase(request.phase) ? 8192 : 32768,
      }});
      // Non-streaming Gemini origins keep generateContent and may not send
      // heartbeats. Validate their single director envelope just as strictly.
      const limits=stream || quality || (!request.video && directorPhase(request.phase)) ? streamLimits(request.phase) : null;
      markSending();
      dispatched=true;
      const res = await fetch(url,{method:'POST',redirect:'error',body,headers:{
        'Content-Type':'application/json','x-goog-api-key':apiKey,
      },signal:AbortSignal.timeout(limits?.deadlineMs??BATCH_TIMEOUT_MS)});
      if (!res.ok) throw await textSubmissionError(res,'Gemini',apiKey);
      const json:any = limits ? await readGeminiStream(res,{
        ...limits,...(stream?{}:{idleMs:limits.deadlineMs,progressMs:limits.deadlineMs}),
        onPartial:request.onPartial,key:apiKey,
      }) : await res.json();
      const text = json.candidates?.[0]?.content?.parts?.filter((p:any)=>!p.thought).map((p:any)=>p.text||'').join('');
      const stoppedEmpty=quality && !text?.trim() && json.candidates?.[0]?.finishReason==='STOP';
      if (!text && !stoppedEmpty) throw new Error('Gemini 未返回可核对的内容');
      const u=json.usageMetadata;
      return {result:stoppedEmpty ? emptyStop() : text as string,usage:u ? {promptTokens:u.promptTokenCount,completionTokens:u.candidatesTokenCount}:undefined};
    }, channel);
  }, {taskId:task.id+':'+request.phase,projectId:task.project});
}
