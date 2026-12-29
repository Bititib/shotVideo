import { describe,expect,it,vi } from 'vitest';
import { previewGemini } from '../server/reconstruction-demo/preview-gemini.mjs';
import { readGeminiStream } from '../server/reconstruction-demo/gemini-stream.mjs';
import { unifyPeople,segmentStory,joinEvents,identifyVoices,refineShots,proofStory } from '../server/reconstruction-demo/editorial.mjs';

const fixture=(n:number)=>({
  shots:Array.from({length:n},(_,i)=>({id:String(i+1).padStart(2,'0'),title:'街头相遇',action:'顾客抬头',speaker:'',
    start:2*i,end:2*(i+1),characters:[] as string[],utteranceIds:[] as string[]})),
  lines:[] as any[],characters:[] as any[],issues:[] as any[],
});
const row=(text:string,finishReason?:string)=>JSON.stringify({candidates:[{content:{parts:[{thought:true,text:'ignored'},{text}]},finishReason}]});
describe('Gemini editorial workflow',()=>{
  it.each(['sse','lines','array'])('decodes %s, heartbeats and split Chinese text',async format=>{
    const items=[row('{"title":"公'),row('园"}','STOP')];
    const wire=format==='sse'?items.map(i=>'data: '+i+'\n\n').join('')+'data: [DONE]\n\n':
      format==='lines'?'\n'+items.join('\r\n\n'):'['+items.join(',')+']';
    const bytes=new TextEncoder().encode(wire);
    const response=new Response(new ReadableStream({start(c){
      for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.slice(i,i+7));
      c.close();
    }}));
    const send=vi.fn(async()=>response);
    const provider=previewGemini({baseUrl:'https://example.invalid',key:'test',fetchFn:send});
    const mark=vi.fn();
    const result=await provider.requestModel({input:{automatic:true,modelId:provider.id}},
      {phase:'导演精修-02-01',prompt:'shots'},mark);
    expect(result).toBe('{"title":"公园"}');
    expect(mark).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    const [url,request]=send.mock.calls[0] as any;
    expect(url.pathname).toMatch(/:streamGenerateContent$/);
    expect(JSON.parse(request.body).contents[0].parts).toEqual([{text:'shots'}]);
  });
  it('does not accept HTTP success as a completed generation when the stream is partial',async()=>{
    await expect(readGeminiStream(new Response(row('{}')))).rejects.toThrow('结束标记');
    await expect(readGeminiStream(new Response(row('{}')+'\n{"error":{"code":504}}'))).rejects.toThrow('504');
    await expect(readGeminiStream(new Response(row('{}')+'\n{'))).rejects.toThrow('截断');
  });
  it('preserves complete director rows on a provider timeout without claiming acceptance',async()=>{
    const a=fixture(3);
    const partial='{"shots":[{"id":"01","description":"近景递物"},{"id":"02","description":"残';
    const stream=new Response(row(partial)+'\n'+JSON.stringify({error:{type:'timeout_error'}}));
    const call=vi.fn(async(_:any,_text:any,options:any)=>{
      try{await readGeminiStream(stream,options);}
      catch(e){throw Object.assign(e as Error,{taskStatus:'needs_review'});}
    });
    await expect(refineShots(a,{first:1,last:3,timeline:a.shots},0,call)).rejects.toMatchObject({
      taskStatus:'needs_review',partialWriting:{shots:[{id:'01',description:'近景递物'}]},
    });
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('separates loss of connection from endless keepalives and cancels stalled reads',async()=>{
    vi.useFakeTimers();
    try {
      const cancel=vi.fn();
      const idle=new Response(new ReadableStream({cancel}));
      const disconnected=expect(readGeminiStream(idle,{idleMs:20,progressMs:50})).rejects.toThrow('连接无响应');
      await vi.advanceTimersByTimeAsync(21);
      await disconnected;
      let send:()=>void;
      const heartbeat=new Response(new ReadableStream({start(c){
        send=()=>c.enqueue(new TextEncoder().encode('\n: ping\n\n'));
      },cancel}));
      const stalled=expect(readGeminiStream(heartbeat,{idleMs:20,progressMs:50})).rejects.toThrow('持续无正文');
      for(let i=0;i<4;i++){
        await vi.advanceTimersByTimeAsync(10);
        send!();
      }
      await vi.advanceTimersByTimeAsync(11);
      await stalled;
      expect(cancel).toHaveBeenCalledTimes(2);
    }finally{vi.useRealTimers();}
  });
  it('keeps only coherent aliases, never changes the transcript or merges co-occurring people',async()=>{
    const a=fixture(3);
    a.characters=['顾客','白衣顾客','店主'].map((name,i)=>({name,id:'r'+i,kind:'person'}));
    a.shots[0].characters=['r0','r2']; a.shots[1].characters=['r1'];
    a.lines=[{id:'U01',speaker:'白衣顾客',text:'顾客',shotIds:['02']},{id:'U02',speaker:'待辨认',text:'请问',shotIds:['03']}];
    await unifyPeople(a,async()=>({identities:[
      {ids:['r0','r2'],name:'同人',evidence:'在场'},
      {ids:['r0','r1'],name:'小李',evidence:'同一顾客换装'}]}));
    expect(a.characters.map(c=>c.name)).toEqual(['小李','店主']);
    expect(a.shots[0].action).toBe('小李抬头');
    expect(a.lines[0]).toMatchObject({speaker:'小李',text:'顾客'});
    await identifyVoices(a,async()=>({voices:{U01:'店主',U02:'不存在的人'}}));
    expect(a.lines[1].speaker).toBe('待辨认');
  });
  it('uses only event indices for a 147-shot story and rejects any uncovered tail',async()=>{
    const a=fixture(147);
    const events=a.shots.map((s,i)=>({firstShot:i+1,lastShot:i+1,title:s.title,cutReason:''}));
    const parts=Array.from({length:10},(_,i)=>({through:Math.min(147,15*(i+1)),title:'相遇',cutReason:'动作落稳'}));
    const request=vi.fn(async(_phase:string,prompt:string)=>{
      expect(prompt.length).toBeLessThan(6000);
      expect(prompt).not.toContain('顾客抬头');
      return {summary:'街头相遇',parts};
    });
    const result=await joinEvents(a,events,{goal:30,limit:60},request);
    expect(result).toHaveLength(10);
    expect(result.at(-1)).toMatchObject({firstShot:136,lastShot:147});
    parts.pop();
    expect(await joinEvents(a,events,{goal:30,limit:60},request)).toBe(events);
  });
  it('applies only bounded continuity edits and protects dialogue, speaker and shot numbers',async()=>{
    const a={...fixture(6),summary:'旧版'};
    a.lines=a.shots.map((s,i)=>({id:'U'+i,shotIds:[s.id],speaker:'顾客',text:'原话',kind:i===2?'旁白':'对白'}));
    const parts=[{first:1,last:3,title:'进店'},{first:4,last:6,title:'回家'}];
    const judge=async()=>({summary:'顾客进店',corrections:[{part:1,first:2,last:5,title:'顾客进店',reason:'来客停下'}],narration:['U3','U100']});
    await proofStory(a,parts,judge);
    expect(parts[0]).toMatchObject({first:1,last:3,title:'顾客进店'});
    expect(a.lines[3]).toMatchObject({speaker:'顾客',text:'原话',kind:'旁白'});
    expect(a.summary).toBe('顾客进店');
  });
  it('hands off open events to the next window and bounds director batches',async()=>{
    const a=fixture(85);
    const scopes:number[]=[];
    const groups=await segmentStory(a,{goal:30},async(_:string,text:string)=>{
      const {first,last}=JSON.parse(text.split('\n输入数据\n')[1]);
      scopes.push(first);
      return {parts:[last-4,last].map(lastShot=>({lastShot,title:'街头',cutReason:'反应结束'}))};
    });
    expect(scopes).toEqual([1,39,77]);
    expect(groups.flatMap((g:any)=>Array.from({length:g.lastShot-g.firstShot+1},(_,i)=>i+g.firstShot)))
      .toEqual(a.shots.map(s=>Number(s.id)));
    const part={first:1,last:18,timeline:a.shots};
    const calls:string[]=[];
    const result=await refineShots(a,part,0,async(phase:string,text:string)=>{
      calls.push(phase);
      const {shots}=JSON.parse(text.split('\n输入数据\n')[1]);
      expect(shots.length).toBeLessThanOrEqual(16);
      return {shots:shots.map(([id]:string[])=>({id,description:'转身'}))};
    });
    expect(result?.shots).toHaveLength(18);
    expect(calls).toEqual(['导演精修-01-01','导演精修-01-02']);
    expect(await refineShots(a,part,0,async()=>({shots:[]}))).toBeUndefined();
  });
});
