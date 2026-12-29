import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { directPart, verifyShot } from '../server/reconstruction-demo/director.mjs';
import { requestPrecisionAnalysis } from '../server/services/precisionAnalysis';

// Exercise both website transports with isolated receipts and no provider traffic.
vi.mock('../server/services/channelService.js', () => ({
  ChannelService: { findChannelsForModel: (id:string) => [{
    type:id==='native-reader'?'gemini':'openai', baseUrl:'https://example.invalid',
    apiKey:'fixture', modelMapping:{[id]:'upstream-'+id},
  }] },
}));
vi.mock('../server/services/aiService.js', () => ({
  withGeminiKeyFailover: (_:unknown, callback:Function, channel:object) => callback(channel),
}));
vi.mock('../server/services/reconstructionBilling.js', () => ({
  runWithTextModelBilling: async (_user:number,_id:string,_phase:string,_in:number,_out:number,submit:Function) =>
    (await submit(()=>{})).result,
}));
afterEach(()=>vi.unstubAllGlobals());

const settings={aspectRatio:'9:16',limit:30};
const source={id:'01',start:0,end:2,characters:['actor'],action:'推门',lighting:'玻璃映出街灯',utteranceIds:['u']};
const analysis={shots:[source],characters:[{id:'actor',name:'司机'}],
  lines:[{id:'u',text:'等我一下。',kind:'对白',speaker:'司机',shotIds:['01']}]};
const part={first:1,last:1,title:'进门',start:0,end:2,target:2,lines:['u'],risks:[],bindings:'',
  timeline:[{id:'01',sourceId:'01',start:0,end:2}],text:'旧稿禁止照搬'};
const shot={id:'01',description:'50mm 平视中景，门框在左侧前景，焦点锁定右手握住的把手。',
  beats:[{end:2,action:'右手推门，跨过门槛后松手。'}],sound:'门轴轻响，压低街声。'};
const good={visual:'站在玻璃门外，街灯映在门框右侧。',shots:[shot],continuity:'门扇缓慢回弹，司机已在室内。'};

describe('网站用户选择的分析模型共享同一套导演要求',()=>{
  it.each(['native-reader','compatible-reader'])('passes the same evidence to %s and rejects placeholder takes without retry',async modelId=>{
    const root=mkdtempSync(join(tmpdir(),'director-provider-'));
    const db=createStore(root);
    const worker=createWorker(db,{requestModel:requestPrecisionAnalysis});
    const native=modelId==='native-reader';
    const prompts:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async (url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body));
      expect(url).toContain(native?'/models/upstream-'+modelId+':generateContent':'/chat/completions');
      if(!native)expect(body.model).toBe('upstream-'+modelId);
      prompts.push(native?body.contents[0].parts[0].text:body.messages[0].content[0].text);
      const reply=JSON.stringify(prompts.length===1?good:{...good,shots:[{...shot,sound:'待补充'}]});
      return Response.json(native?{candidates:[{finishReason:'STOP',content:{parts:[{text:reply}]}}]}:
        {choices:[{message:{content:reply}}]});
    }));
    try{
      db.configureModels(()=>({text:[{id:modelId,real:true}]}));
      const id=db.create('测试场景','',{userId:8});
      const doc={...analysis,parts:[part],settings,version:1,mode:'website',stages:[]};
      db.sql.prepare('INSERT INTO delivery_versions(project,version,body) VALUES(?,1,?)').run(id,JSON.stringify(doc));
      db.sql.prepare('UPDATE projects SET plan=? WHERE id=?').run(JSON.stringify({...analysis,delivery:true}),id);
      const newest=()=>JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions WHERE project=? ORDER BY version DESC LIMIT 1').get(id).body);
      const enqueue=(version:number)=>db.enqueueDirector(id,{version,analysisModel:modelId,requestKey:'quality-director-request-'+version,
        director:{strategy:'compose',brief:'门框换成黑色'}},(model:string)=>expect(model).toBe(modelId));
      enqueue(1);
      worker.start();
      await worker.idle();
      expect(db.directorStatus(id)).toMatchObject({modelId,status:'completed'});
      const first=newest();
      expect(first.parts[0].text).toContain(shot.description);
      expect(first.parts[0].text).toContain('司机 “等我一下。”');
      expect(first.parts[0].text).toContain(good.continuity);
      expect(prompts[0]).not.toContain(part.text);
      expect(prompts[0]).toContain('禁止猜测受光侧');
      const evidence=JSON.parse(prompts[0].split('\n输入数据\n').at(-1)!);
      expect(evidence).toMatchObject({brief:'门框换成黑色',source:[source],timeline:part.timeline,dialogue:analysis.lines});
      enqueue(2);
      await worker.tick();
      await worker.idle();
      expect(db.directorStatus(id).status).toBe('result_error');
      expect(newest()).toEqual(first);
      expect(prompts).toHaveLength(2);
      expect(db.sql.prepare("SELECT COUNT(*) AS n FROM precision_steps WHERE status='received'").get().n).toBe(2);
    }finally{
      worker.stop();
      db.sql.close();
      rmSync(root,{recursive:true,force:true});
    }
  });

  it.each([
    {description:'50mm，待核实。'}, {description:'50mm 推进。'}, {description:'50mm 平视中景。'},
    {beats:[{action:'同上',end:2}]}, {sound:'...'}, {sound:'待补充'},
  ])('ignores incomplete direction %j, without creating a paid repair',async patch=>{
    const ask=vi.fn(async()=>({...good,shots:[{...shot,...patch}]}));
    const result=await directPart(analysis,part,0,settings,{},ask,undefined,'',2);
    expect(result.text).toBe(part.text);
    expect(result.risks.join()).toContain('导演编排待核 · S01');
    expect(result.writing).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it('accepts intentional silence and black cuts but refuses repeated placeholder beats',()=>{
    expect(verifyShot({...shot,description:'全黑，停留两秒。',sound:'静音'},part.timeline[0],[],false)).toBeTruthy();
    const beats=[1,2,4].map(end=>({end,action:'抬手'}));
    expect(verifyShot({...shot,beats},{start:0,end:4},[],false)).toBeNull();
  });
  it('requires a complete section around a fresh draft even when using small batches',async()=>{
    const missing=await directPart(analysis,part,0,settings,{},async()=>({...good,visual:'同上'}),undefined,'',2);
    expect(missing.text).toBe(part.text);
    expect(missing.risks.join()).toContain('缺少整段开场构图或收镜衔接');
  });
  it('carries verified lighting and the last action into the next batch and isolates a failed take',async()=>{
    const timeline=['01','02','03','04'].map((id,i)=>({id,sourceId:id,start:i*2,end:(i+1)*2}));
    const doc={...analysis,shots:timeline.map(t=>({...source,...t}))};
    const ask=vi.fn(async (_phase:string,prompt:string)=>{
      const input=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      if(input.batch[0].id==='04'){
        expect(input.opening).toBe(good.visual);
        expect(input.carry).toBe(good.continuity);
        expect(input.lastBeat).toEqual({start:4,end:6,action:'合上雨伞'});
      }
      return {...good,shots:input.batch.map(({id,end}:{id:string,end:number})=>({
        ...shot,id,beats:[{end,action:id==='02'?'同上':id==='03'?'合上雨伞':'抬头'}],
      }))};
    });
    const result=await directPart(doc,{...part,timeline,end:8,target:8,last:4},0,settings,{},ask,undefined,'',2);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(result.writing.origins).toEqual({'01':'compose','02':'pending','03':'compose','04':'compose'});
    expect(result.risks.join()).toContain('S02（节拍缺少有效动作）');
  });
});
