// Text-only editorial phases. Keep the media transport unchanged.
export function editorialPhase(phase) {
  return /^(人物归一|剧情窗口|段落衔接|对白核对|场记终审|导演精修)-\d+(?:-\d+)?$/.test(phase);
}

export async function readGeminiStream(response) {
  if(!response.body)throw Error('Gemini 流缺少响应体，请核实原请求');
  const decoder=new TextDecoder();
  let buffer='',length=0;
  for await (const bytes of response.body) {
    length+=bytes.length;
    if(length>4_000_000)throw Error('Gemini 流超过回执大小限制');
    buffer+=decoder.decode(bytes,{stream:true});
  }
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
    if(item?.error) throw Error('Gemini 流中断 · '+String(item.error.status || item.error.code || '未知状态').slice(0,60));
    if(item?.usageMetadata)usageMetadata=item.usageMetadata;
    const candidate=item?.candidates?.[0];
    if(!candidate)continue;
    if(candidate.finishReason)finishReason=candidate.finishReason;
    for(const p of candidate.content?.parts || [])if(!p?.thought && typeof p?.text==='string')text+=p.text;
  }
  if(!finishReason)throw Error('Gemini 流未收到结束标记，原请求待核实');
  return {candidates:[{finishReason,content:{parts:[{text:finishReason==='STOP'?text:''}]}}],usageMetadata};
}
