// Director requests can carry JPEG references, never the source video.
export function editorialPhase(phase) {
  return directorPhase(phase) || /^(人物归一|剧情窗口|段落衔接|对白核对|场记终审|全片连续性|导演精修)-\d+(?:-\d+)?$/.test(phase);
}

export function directorPhase(phase) {
  return /^导演编排-\d+(?:-\d+)?$/.test(phase) || /^导演审校-\d+-\d+(?:-复核)?$/.test(phase);
}

export const STREAM_DEADLINE_MS=600_000;
const MAX_BYTES=4_000_000;
const boundedMs=(raw,fallback)=>Number.isSafeInteger(Number(raw)) && Number(raw)>0
  ? Math.max(1000,Math.min(1_800_000,Number(raw))) : fallback;

// The deadline begins before fetch, so even a connection that takes most of
// the budget cannot start a second full timeout after receiving headers.
export function streamLimits(phase) {
  const director=directorPhase(phase);
  const deadlineMs=director ? boundedMs(process.env.RECON_DIRECTOR_DEADLINE_MS,900_000) : STREAM_DEADLINE_MS;
  const progressMs=director ? boundedMs(process.env.RECON_DIRECTOR_PROGRESS_MS,600_000) : 300_000;
  return {deadlineMs,progressMs:Math.min(progressMs,deadlineMs),expiresAt:Date.now()+deadlineMs};
}

const malformed=()=>Error('Gemini 流格式异常或被截断，原请求待核实');
const deadlineError=()=>Error('Gemini 流超过总时限，原请求待核实');

// Gemini2API may return NDJSON even with alt=sse. Decode complete JSON
// envelopes as soon as their closing brace arrives, without waiting for
// another line, the enclosing array's closing bracket, or a graceful EOF.
function frameDecoder(emit) {
  let line='start',field='',root='start',marker='',needsLine=false;
  let object='',depth=0,quoted=false,escaped=false;
  function jsonChar(c) {
    if (depth) {
      object+=c;
      if (escaped) escaped=false;
      else if (quoted && c==='\\') escaped=true;
      else if (c==='"') quoted=!quoted;
      else if (!quoted && (c==='{' || c==='[')) depth++;
      else if (!quoted && (c==='}' || c===']') && --depth===0) {
        let item;
        try { item=JSON.parse(object); } catch { throw malformed(); }
        object='';
        root=root==='array'?'comma':'lines';
        needsLine=true;
        emit(item);
      }
      return;
    }
    if (marker) {
      marker+=c;
      if (!'[DONE]'.startsWith(marker)) throw malformed();
      if (marker==='[DONE]') { root='done'; marker=''; }
      return;
    }
    if (/\s/.test(c)) return;
    if (c==='[' && root==='start') { root='first'; return; }
    if (c==='[' && !needsLine && (root==='lines'||root==='closed')) { marker='['; return; }
    if (c==='D' && root==='first') { marker='[D'; return; }
    if (c===',' && root==='comma') { root='next'; return; }
    if (c===']' && (root==='first'||root==='comma')) { root='closed'; return; }
    if (c!=='{' || !['start','lines','first','next'].includes(root) || (root==='lines' && needsLine)) throw malformed();
    if (root==='first'||root==='next') root='array';
    depth=1;
    object='{';
  }
  return {
    push(chunk) {
      for (const c of chunk) {
        if (c==='\n'||c==='\r') {
          if (line==='field') throw malformed();
          if (depth && line==='data') jsonChar('\n');
          line='start'; needsLine=false;
          continue;
        }
        if (line==='ignored') continue;
        if (line==='start') {
          if (/\s/.test(c)) continue;
          if (c===':') { line='ignored'; continue; }
          if ('deir'.includes(c)) { line='field'; field=''; }
          else line='data';
        }
        if (line==='field') {
          if (c===':' && field==='data') line='data';
          else if (c===':' && ['event','id','retry'].includes(field)) line='ignored';
          else if (field.length<5) field+=c;
          else throw malformed();
          continue;
        }
        jsonChar(c);
      }
    },
    get done() { return root==='done'; },
    finish() {
      if (line==='field'||depth||marker||!['lines','closed','done','start'].includes(root)) throw malformed();
    },
  };
}

const safeCode=value=>/^[\w.-]{1,64}$/.test(String(value??''))?String(value):'';
function streamFailure(error,key) {
  const status=[...new Set([error.type,error.status,error.code].map(safeCode).filter(Boolean))].join(' / ');
  let detail=typeof error.message==='string'?error.message:'';
  if (key) detail=detail.replaceAll(key,'***');
  detail=detail.replace(/(?:https?:\/\/|data:image\/)\S+|(?:bearer|cookie:|authorization:)\s*\S+/gi,'***')
    .replace(/\s+/g,' ').trim().slice(0,240);
  return Error('Gemini 流中断 · '+(status||'未知状态')+(detail?' · '+detail:''));
}

export async function readGeminiStream(response,{
  idleMs=90_000,progressMs=300_000,deadlineMs=STREAM_DEADLINE_MS,expiresAt=Date.now()+deadlineMs,
  onPartial=undefined,key='',
}={}) {
  if (!response.body) throw Error('Gemini 流缺少响应体，请核实原请求');
  const decoder=new TextDecoder();
  const reader=response.body.getReader();
  let idleAt=Date.now()+idleMs, stalledAt=Date.now()+progressMs;
  let length=0,text='',finishReason,usageMetadata;
  const frames=frameDecoder(item=>{
    const error=item.error||item.detail?.error;
    if (item.usageMetadata) usageMetadata=item.usageMetadata;
    const candidate=item.candidates?.[0];
    const parts=candidate?.content?.parts??[];
    if (!Array.isArray(parts)) throw malformed();
    const addition=parts.filter(p=>!p?.thought && typeof p?.text==='string').map(p=>p.text).join('');
    if (finishReason && addition) throw malformed();
    if (addition) {
      text+=addition;
      if (addition.trim()) stalledAt=Date.now()+progressMs;
      // Synchronous consumer receives the cumulative text, including a final
      // non-STOP fragment. Only the caller can verify complete storyboard rows.
      onPartial?.(text);
    }
    if (error) throw streamFailure(error,key);
    if (candidate?.finishReason) {
      finishReason=candidate.finishReason;
      if (finishReason!=='STOP') throw Error('Gemini 流未完整结束 · '+(safeCode(finishReason)||'未知结束标记'));
    }
  });
  try {
    while (!frames.done) {
      const next=Math.min(expiresAt,stalledAt,idleAt);
      const remaining=next-Date.now();
      const timeoutError=()=>next===expiresAt?deadlineError():Error(next===stalledAt
        ? 'Gemini 流持续无正文，原请求待核实' : 'Gemini 流连接无响应，原请求待核实');
      if (remaining<=0) throw timeoutError();
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(timeoutError()),remaining);});
      const {done,value}=await Promise.race([reader.read(),timeout]).finally(()=>clearTimeout(timer));
      if (done) break;
      if (!value.length) continue;
      idleAt=Date.now()+idleMs;
      const available=MAX_BYTES-length;
      frames.push(decoder.decode(value.subarray(0,available),{stream:true}));
      length+=value.length;
      if (length>MAX_BYTES) throw Error('Gemini 流超过回执大小限制');
    }
    frames.push(decoder.decode());
    frames.finish();
    if (Date.now()>expiresAt) throw deadlineError();
    if (!finishReason) throw Error('Gemini 流未收到结束标记，原请求待核实');
    if (frames.done) void reader.cancel().catch(()=>{});
    return {candidates:[{finishReason,content:{parts:[{text}]}}],usageMetadata};
  } catch (e) {
    void reader.cancel().catch(()=>{});
    if (e?.name==='TimeoutError'||(e?.name==='AbortError' && Date.now()>=expiresAt)) throw deadlineError();
    throw e;
  } finally { reader.releaseLock(); }
}
