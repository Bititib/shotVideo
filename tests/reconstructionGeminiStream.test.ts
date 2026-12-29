import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorialPhase, readGeminiStream, streamLimits } from '../server/reconstruction-demo/gemini-stream.mjs';
import { previewGemini } from '../server/reconstruction-demo/preview-gemini.mjs';
import { requestPrecisionAnalysis } from '../server/services/precisionAnalysis.js';

const transport=vi.hoisted(()=>({
  channel:{type:'gemini',baseUrl:'https://gemini.invalid/v1beta',apiKey:'test-credential'},
  submitted:vi.fn(),usage:vi.fn(),
}));
vi.mock('../server/services/aiService.js',()=>({
  withGeminiKeyFailover:(_:any,execute:Function)=>execute(transport.channel),
}));
vi.mock('../server/services/reconstructionTextAnalysisService.js',()=>({
  findActiveTextChannelsForModel:()=>[transport.channel],
}));
vi.mock('../server/services/reconstructionBilling.js',()=>({
  async runWithTextModelBilling(_user:number,_id:string,_phase:string,_input:number,_output:number,execute:Function) {
    const response=await execute(transport.submitted);
    transport.usage(response.usage);
    return response.result;
  },
}));

const frame=(text:string,finishReason?:string)=>JSON.stringify({
  candidates:[{content:{parts:[{thought:true,text:'ignore'},{text}]},finishReason}],
});
const encoder=new TextEncoder();
const phase='导演编排-12-03';
function openStream() {
  const cancel=vi.fn();
  let stream!:ReadableStreamDefaultController<Uint8Array>;
  const response=new Response(new ReadableStream<Uint8Array>({start(controller){stream=controller;},cancel}));
  return {response,cancel,stream,send:(text:string)=>stream.enqueue(encoder.encode(text))};
}

afterEach(()=>{
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks();
});

describe('incremental Gemini director receipts',()=>{
  it.each(['sse','json','ndjson','array'])('delivers complete %s frames before EOF, including multibyte and escaped characters',async format=>{
    const {response,stream,send}=openStream();
    const prefix='{"shots":[{"id":"01","description":"雨中 } [ \\"你好\\" ☂"}';
    const suffix=']}';
    const partial=vi.fn();
    const read=readGeminiStream(response,{onPartial:partial});
    const item=frame(prefix,format==='json'?'STOP':undefined);
    const first=format==='array'?'[\r\n'+item:format==='sse'?': ping\r\n\r\nevent: message\r\nid: 7\r\ndata: '+item:
      format==='json'?JSON.stringify(JSON.parse(item),null,2):item;
    for(const byte of encoder.encode(first))stream.enqueue(Uint8Array.of(byte));
    await vi.waitFor(()=>expect(partial.mock.calls).toEqual([[prefix]]));
    if(format!=='json') {
      const last=frame(suffix,'STOP');
      if(format==='array') send(',\n'+last+']');
      else if(format==='ndjson') send('\n\n'+last+'\n');
      else send('\r\n\r\ndata: '+last+'\r\n\r\ndata: [DONE]\r\n\r\n');
    }
    if(format!=='sse')stream.close();
    const result=await read;
    expect(partial.mock.calls).toEqual(format==='json'?[[prefix]]:[[prefix],[prefix+suffix]]);
    expect(result.candidates[0].content.parts[0].text).toBe(format==='json'?prefix:prefix+suffix);
  });

  it.each([
    ['\n'+frame('乙','MAX_TOKENS'),'MAX_TOKENS',['甲','甲乙']],
    ['\n'+frame('','SAFETY'),'SAFETY',['甲']],
    ['\ndata: [DONE]\n\n','结束标记',['甲']],
    ['\n{"candidates":[{','截断',['甲']],
    ['\n{"error":{"type":"timeout_error","message":"task expired"}}','timeout_error',['甲']],
  ] as const)('preserves already decoded text for terminal failure %s',async(tail,reason,expected)=>{
    const partial=vi.fn();
    await expect(readGeminiStream(new Response(frame('甲')+tail),{onPartial:partial})).rejects.toThrow(reason);
    expect(partial.mock.calls.map(call=>call[0])).toEqual(expected);
  });

  it('preserves array items before a missing bracket but never treats that response as complete',async()=>{
    const partial=vi.fn();
    await expect(readGeminiStream(new Response('['+frame('甲')+','+frame('乙','STOP')),{onPartial:partial}))
      .rejects.toThrow('截断');
    expect(partial.mock.calls).toEqual([['甲'],['甲乙']]);
  });

  it('retains text from a conflicting receipt without accepting its STOP or treating it as a rejection',async()=>{
    const onPartial=vi.fn();
    const body={...JSON.parse(frame('末行','STOP')),error:{code:503,status:'UNAVAILABLE'}};
    await expect(readGeminiStream(Response.json(body),{onPartial})).rejects.toThrow('UNAVAILABLE / 503');
    expect(onPartial.mock.calls).toEqual([['末行']]);
  });

  it('keeps earlier complete frames when a single transport chunk exceeds the byte limit',async()=>{
    const onPartial=vi.fn();
    const response=new Response(frame('前缀')+'\n:'+' '.repeat(4_000_000));
    await expect(readGeminiStream(response,{onPartial})).rejects.toThrow('大小限制');
    expect(onPartial.mock.calls).toEqual([['前缀']]);
  });

  it('surfaces network disconnects without replaying the preview request or dropping the first row',async()=>{
    const {response,stream,send}=openStream();
    const fetchFn=vi.fn(async()=>response);
    const preview=previewGemini({baseUrl:transport.channel.baseUrl,key:transport.channel.apiKey,fetchFn});
    const mark=vi.fn(),onPartial=vi.fn();
    const read=preview.requestModel({input:{automatic:true,modelId:preview.id}},{phase,prompt:'test',onPartial},mark);
    send('data: '+frame('已收到'));
    await vi.waitFor(()=>expect(onPartial).toHaveBeenCalledWith('已收到'));
    stream.error(new Error('socket closed'));
    await expect(read).rejects.toThrow('socket closed');
    expect(onPartial).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('counts only visible answer text toward progress, never heartbeats, thoughts or usage updates',async()=>{
    vi.useFakeTimers();
    const {response,send,cancel}=openStream();
    const onPartial=vi.fn();
    const read=expect(readGeminiStream(response,{idleMs:21,progressMs:50,deadlineMs:100,onPartial})).rejects.toThrow('持续无正文');
    send(frame('已收到')+'\n');
    for (const control of [': ping\n\n','{"usageMetadata":{"promptTokenCount":3}}\n',
      '{"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden"}]}}]}\n','data: {}\n\n']) {
      await vi.advanceTimersByTimeAsync(10);
      send(control);
    }
    await vi.advanceTimersByTimeAsync(11);
    await read;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(onPartial.mock.calls).toEqual([['已收到']]);
  });

  it('applies a hard deadline even while text keeps arriving',async()=>{
    vi.useFakeTimers();
    const {response,send,cancel}=openStream(),onPartial=vi.fn();
    const read=expect(readGeminiStream(response,{idleMs:20,progressMs:35,deadlineMs:45,onPartial})).rejects.toThrow('总时限');
    for(let i=0;i<4;i++) {
      await vi.advanceTimersByTimeAsync(10);
      send(frame(String(i))+'\n');
    }
    await vi.advanceTimersByTimeAsync(6);
    await read;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(onPartial).toHaveBeenLastCalledWith('0123');
  });

  it('gives director batches a longer bounded wait without extending unrelated requests',async()=>{
    vi.useFakeTimers();
    vi.stubEnv('RECON_DIRECTOR_DEADLINE_MS','900000');
    vi.stubEnv('RECON_DIRECTOR_PROGRESS_MS','600000');
    const {response,send,stream}=openStream();
    const read=readGeminiStream(response,streamLimits(phase));
    for(let i=0;i<7;i++){
      await vi.advanceTimersByTimeAsync(60_000);
      send(': ping\n\n');
    }
    send(frame('迟来的正文','STOP'));
    stream.close();
    expect((await read).candidates[0].content.parts[0].text).toBe('迟来的正文');
    vi.stubEnv('RECON_DIRECTOR_DEADLINE_MS','99999999');
    vi.stubEnv('RECON_DIRECTOR_PROGRESS_MS','bad');
    expect(streamLimits(phase)).toMatchObject({deadlineMs:1_800_000,progressMs:600_000});
    expect(streamLimits('人物归一-01')).toMatchObject({deadlineMs:600_000,progressMs:300_000});
  });

  it.each([phase,'导演审校-12-03','导演审校-12-03-复核'])('routes website %s through the same reader and settles only after STOP with usage',async phase=>{
    vi.stubEnv('RECON_GEMINI_STREAM_ORIGINS','https://gemini.invalid');
    const send=vi.fn(async()=>new Response('data: '+frame('甲')+'\n\ndata: '+frame('乙','STOP')+
      '\n\ndata: {"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":10}}\n\ndata: [DONE]\n\n'));
    vi.stubGlobal('fetch',send);
    const onPartial=vi.fn(),mark=vi.fn();
    const value=await requestPrecisionAnalysis({task:{id:'id',project:'project'},input:{modelId:'gemini'},state:{userId:1}},
      {phase,prompt:'test',images:['data:image/jpeg;base64,eA=='],onPartial},mark);
    expect(value).toBe('甲乙');
    expect(onPartial.mock.calls).toEqual([['甲'],['甲乙']]);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(transport.submitted).toHaveBeenCalledTimes(1);
    expect(transport.usage).toHaveBeenCalledWith({promptTokens:100,completionTokens:10});
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as any)[0]).toContain(':streamGenerateContent?alt=sse');
    expect(JSON.parse((send.mock.calls[0] as any)[1].body).generationConfig.maxOutputTokens).toBe(16384);
  });

  it('gives preview audits the director time budget and output allowance',async()=>{
    vi.stubEnv('RECON_DIRECTOR_DEADLINE_MS','800000');
    vi.stubEnv('RECON_DIRECTOR_PROGRESS_MS','500000');
    const audit='导演审校-03-02-复核';
    expect(editorialPhase('导演编排-03-02-复核')).toBe(false);
    expect(editorialPhase('导演审校-03-02-重试')).toBe(false);
    expect(streamLimits(audit)).toMatchObject({deadlineMs:800000,progressMs:500000});
    const fetchFn=vi.fn(async()=>new Response(frame('{"checked":["03"],"issues":[]}','STOP')));
    const preview=previewGemini({baseUrl:transport.channel.baseUrl,key:transport.channel.apiKey,fetchFn});
    const result=await preview.requestModel({input:{automatic:true,modelId:preview.id}},{phase:audit,prompt:'audit'},vi.fn());
    expect(JSON.parse(result)).toEqual({checked:['03'],issues:[]});
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url,request]=fetchFn.mock.calls[0] as any;
    expect(url.href).toContain(':streamGenerateContent?alt=sse');
    expect(JSON.parse(request.body).generationConfig.maxOutputTokens).toBe(16384);
  });

  it('keeps an in-stream error distinct from a confirmed HTTP rejection and strips credentials',async()=>{
    vi.stubEnv('RECON_GEMINI_STREAM_ORIGINS','https://gemini.invalid');
    const send=vi.fn(async()=>new Response(frame('甲')+'\n'+JSON.stringify({
      error:{code:429,message:'invalid quota '+transport.channel.apiKey+' https://private.invalid/token'},
    })));
    vi.stubGlobal('fetch',send);
    const onPartial=vi.fn(),mark=vi.fn();
    const error=await requestPrecisionAnalysis({task:{id:'id',project:'project'},input:{modelId:'gemini'},state:{userId:1}},
      {phase,prompt:'test',onPartial},mark).catch(e=>e);
    expect(error.message).toContain('429');
    expect(error.message).toContain('invalid quota');
    expect(error.message).not.toContain('test-credential');
    expect(error.message).not.toContain('private.invalid');
    expect(error.confirmedRejection).not.toBe(true);
    expect(onPartial).toHaveBeenCalledWith('甲');
    expect(transport.usage).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('preserves an incomplete ordinary director response without switching origins to the streaming protocol',async()=>{
    vi.stubEnv('RECON_GEMINI_STREAM_ORIGINS','');
    const send=vi.fn(async()=>new Response(frame('前缀','MAX_TOKENS')));
    vi.stubGlobal('fetch',send);
    const onPartial=vi.fn(),mark=vi.fn();
    await expect(requestPrecisionAnalysis({task:{id:'id',project:'project'},input:{modelId:'gemini'},state:{userId:1}},
      {phase,prompt:'test',onPartial},mark)).rejects.toThrow('MAX_TOKENS');
    expect(onPartial.mock.calls).toEqual([['前缀']]);
    expect(transport.usage).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as any)[0]).toMatch(/:generateContent$/);
  });
});
