// Director requests can carry JPEG references, never the source video.
export function editorialPhase(phase) {
  return /^(人物归一|剧情窗口|段落衔接|对白核对|场记终审|导演精修|导演编排)-\d+(?:-\d+)?$/.test(phase);
}

// The fetch deadline covers connection, headers and body. During generation
// a heartbeat proves liveness but does not count as progress on the answer.
export const STREAM_DEADLINE_MS=600_000;
export async function readGeminiStream(response,{idleMs=90_000,progressMs=300_000,onPartial=undefined}={}) {
  if(!response.body)throw Error('Gemini 流缺少响应体，请核实原请求');
  const decoder=new TextDecoder();
  let buffer='',length=0;
  const reader=response.body.getReader();
  let stalledAt=Date.now()+progressMs;
  try {
    while(true) {
      const remaining=stalledAt-Date.now();
      if(remaining<=0)throw Error('Gemini 流持续无正文，原请求待核实');
      let timer;
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(remaining<=idleMs?'Gemini 流持续无正文，原请求待核实':'Gemini 流连接无响应，原请求待核实')),Math.min(remaining,idleMs));
      });
      const {done,value}=await Promise.race([reader.read(),timeout]).finally(()=>clearTimeout(timer));
      if(done)break;
      length+=value.length;
      if(length>4_000_000)throw Error('Gemini 流超过回执大小限制');
      const chunk=decoder.decode(value,{stream:true});
      buffer+=chunk;
      if(chunk.split(/\r?\n/).some(s=>s.trim() && !s.trimStart().startsWith(':')))stalledAt=Date.now()+progressMs;
    }
  } catch (e) {
    void reader.cancel().catch(()=>{});
    throw e;
  } finally { reader.releaseLock(); }
  buffer=(buffer+decoder.decode()).trim();
  // Gemini2API sends a JSON object per line, even with alt=sse. Other
  // Gemini endpoints send SSE events or a single JSON array.
  let messages;
  try {
    if (buffer.startsWith('['))messages=JSON.parse(buffer);
    else if (buffer.startsWith('{')) {
      try { messages=[JSON.parse(buffer)]; }
      catch { messages=buffer.split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)); }
    } else {
      messages=buffer.split(/\r?\n\r?\n/).map(block=>block.split(/\r?\n/)
        .filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n').trim())
        .filter(data=>data && data!=='[DONE]').map(data=>JSON.parse(data));
    }
  } catch { throw Error('Gemini 流格式异常或被截断，原请求待核实'); }
  let text='',finishReason,usageMetadata;
  for(const item of messages) {
    if(item?.error) {
      if(item.error.type==='timeout_error' && text)onPartial?.(text);
      const status=item.error.type || item.error.status || item.error.code;
      throw Error('Gemini 流中断 · '+(/^[A-Za-z0-9_]{1,48}$/.test(String(status??''))?status:'未知状态'));
    }
    if(item?.usageMetadata)usageMetadata=item.usageMetadata;
    const candidate=item?.candidates?.[0];
    if(!candidate)continue;
    if(candidate.finishReason)finishReason=candidate.finishReason;
    for(const p of candidate.content?.parts || [])if(!p?.thought && typeof p?.text==='string')text+=p.text;
  }
  if(!finishReason)throw Error('Gemini 流未收到结束标记，原请求待核实');
  return {candidates:[{finishReason,content:{parts:[{text:finishReason==='STOP'?text:''}]}}],usageMetadata};
}
