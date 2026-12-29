import { describe,expect,it,vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { previewGemini } from '../server/reconstruction-demo/preview-gemini.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { autoEnqueue, uploadOnce } from '../server/reconstruction-demo/delivery-api.mjs';
import { alignBatch, decodeReceipt, reconcileCast } from '../server/reconstruction-demo/batch-result.mjs';
import { ffmpeg,probe } from '../server/reconstruction-demo/media.mjs';
import { assembleAnalysis,validateBatch,mergeSeamSpeech,draftPart } from '../server/reconstruction-demo/story.mjs';

const m={duration:6,count:180,tick:1/30,pts:Array.from({length:181},(_,i)=>i),candidates:[],audio:true};
const range={left:45,start:90,end:135,right:180};
describe('single source video pipeline',()=>{
  it('keeps the local provider private and separates empty candidates from uncertain transport',async()=>{
    const request=vi.fn().mockResolvedValueOnce(Response.json({candidates:[{content:{parts:[]},finishReason:'STOP'}]}))
      .mockResolvedValueOnce(Response.json({detail:{error:{type:'auth_error',message:'bad mock-secret'}}},{status:401}))
      .mockResolvedValueOnce(Response.json({error:{message:'upstream timeout'}},{status:502}));
    const config={baseUrl:'https://example.invalid/',key:'mock-secret',fetchFn:request};
    expect(()=>previewGemini({...config,baseUrl:'http://example.invalid'})).toThrow();
    const provider=previewGemini(config);
    expect(JSON.stringify(provider)).not.toContain('mock-secret');
    const mark=vi.fn();
    const run=()=>provider.requestModel({input:{automatic:true,modelId:'gemini-auto'}},{prompt:'test'},mark);
    expect(JSON.parse(await run())).toMatchObject({emptyResponse:true,finishReason:'STOP'});
    expect(request.mock.calls[0][0].pathname).toBe('/v1beta/models/gemini-auto:generateContent');
    expect(request.mock.calls[0][1].redirect).toBe('error');
    await expect(run()).rejects.toMatchObject({confirmedRejection:true,message:'Gemini2API HTTP 401 · bad ***'});
    await expect(run()).rejects.toMatchObject({confirmedRejection:false});
    expect(mark).toHaveBeenCalledTimes(3);
  });
  it('preserves quoted punctuation and refuses partial JSON',()=>{
    const value={title:'他说 “,]” "} \\"',shots:[{n:1}]};
    expect(decodeReceipt('正文\n'+JSON.stringify(value).replace('}]','},]')+'\n备注 {other}')).toEqual(value);
    expect(decodeReceipt('{"shots":[{"n":1},')).toBeNull();
    const fence='\x60\x60\x60';
    const partial=fence+'json\n{"shots":[{"id":"01","description":"unfinished';
    expect(decodeReceipt(partial+fence+'json\n{"shots":[{"id":"02"}]}\n'+fence)).toEqual({shots:[{id:'02'}]});
    expect(decodeReceipt(partial+fence+'json\n{"shots":[{"id":"02"}\n'+fence)).toBeNull();
    expect(decodeReceipt('{"shots":['+' '.repeat(50000))).toBeNull();
  });
  it('recovers a restarted fenced director answer after a truncated bare object without joining old rows',()=>{
    const fence='\x60\x60\x60';
    const broken='  {"shots":[{"id":"01","description":"废弃首稿"},{"id":"02","beats":[{"end":3,"action":"未完';
    const clean={shots:[{id:'01',description:'50mm 靠近玻璃门',beats:[{end:1.5,action:'站定'},{end:3,action:'回头'}],sound:'关门声'}]};
    const body=JSON.stringify(clean,null,2);
    const restart='\n'+fence+'JSON\r\n'+body+'\r\n'+fence;
    expect(decodeReceipt(broken+restart)).toEqual(clean);
    expect(decodeReceipt(broken+'\n'+fence+'json\n'+body)).toBeNull();
    expect(decodeReceipt(broken+'\n'+fence+'json\n'+body.slice(0,-1)+'\n'+fence)).toBeNull();
    const first={shots:[{id:'01',description:'完整首稿'}]};
    expect(decodeReceipt(JSON.stringify(first)+restart)).toEqual(first);
  });
  it('aligns clip seconds and discards overlapping context, without repairing holes',()=>{
    const batch=alignBatch(m,range,{shots:[{start:0,end:2.5},{start:2.5,end:4.5}],utterances:[{start:1.7,end:2.5}]});
    expect(batch.shots).toEqual([{start:3,end:4},{start:4,end:4.5}]);
    expect(batch.utterances[0].start).toBe(3.2);
    expect(validateBatch(m,range,batch)).toBe('');
    expect(validateBatch(m,range,alignBatch(m,range,{shots:[{start:0,end:1},{start:2,end:4.5}]}))).toBeTruthy();
    expect(validateBatch(m,range,alignBatch(m,range,{shots:[{n:2}]}))).toBeTruthy();
  });
  it('removes a repeated boundary tail but preserves an answer by a different speaker',()=>{
    const a={start:4,end:6,text:'Read the number 126 over 80.',speaker:'医生'};
    const b={start:6,end:7,text:'126 over 80.',speaker:'医生'};
    expect(mergeSeamSpeech([a,b],[{start:6}])).toMatchObject([{start:4,end:7,text:a.text,review:true}]);
    expect(mergeSeamSpeech([a,{...b,speaker:'病人'}],[{start:6}])).toHaveLength(2);
    expect(mergeSeamSpeech([a,b],[{start:0}])).toHaveLength(2);
  });
  it('preserves evidence when two consecutive ASR lines repeat a model utterance',()=>{
    const a={source:'音视频模型',start:1,end:4,speaker:'甲',text:'I appreciate your kindness. Thank you so much. Goodbye.'};
    const b={source:'Whisper',start:4.6,end:6,speaker:'待辨认',text:'I appreciate your kindness.'};
    const c={...b,start:6,end:7.5,text:'Thank you so much.'};
    const merge=(last:any)=>mergeSeamSpeech([a,b,last].map(l=>({...l,original:l.text})),[{start:0}]);
    expect(merge(c)).toMatchObject([{text:a.text,end:7.5,seamEvidence:[a.text,b.text,c.text]}]);
    expect(merge({...c,speaker:'乙'})).toHaveLength(3);
  });
  it('resolves batch-specific role IDs and keeps spoken words out of sound effects',()=>{
    const m={pts:[0,1,2,3],tick:1,duration:3,count:3,candidates:[],audio:true};
    const a=assembleAnalysis(m,[{range:{start:0,end:3},data:{characters:[{id:'A',name:'乘客'}],
      shots:[{start:0,end:1,action:'A关车门',audio:'Drive'},{start:1,end:3,audio:'引擎声'}],
      utterances:[{start:1,end:1.5,text:'Drive.',speaker:'A'}]}}],{lines:[]});
    const p=draftPart(a,{first:1,last:2},3,{aspectRatio:'9:16',limit:10});
    expect(p.text).toContain('乘客关车门');
    expect(p.text).toContain('乘客 “Drive.”');
    expect(p.text).not.toContain('SFX Drive');
    expect(p.text).toContain('SFX 引擎声');
  });
  it('unifies role aliases only with evidence, keeps simultaneous cast and deduplicates seam speech',()=>{
    const batches=['老先生','摊主'].map((name,i)=>({
      range:{start:i*90,end:i*90+90},transport:'video',
      data:{characters:[{id:'A',name},{id:'B',name:'司机'}],
        shots:[{start:i*3,end:i*3+3,characters:['A','B']}],
        utterances:[{speaker:'司机',text:'Drive',start:2.8+i*0.2,end:3.3+i*0.2}]}
    }));
    const a=assembleAnalysis(m,batches,{lines:[]});
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0].end).toBe(3.5);
    reconcileCast(a,[{ids:['role_1','role_2'],evidence:'同车'},{ids:['role_1','role_3'],evidence:'同一衣着与摊位'}]);
    expect(a.characters.map((c:any)=>c.name)).toEqual(['老先生','司机']);
    expect(a.shots[1].characters).toEqual(['role_1','role_2']);
  });
  it.each(['ok','audit','audit-timeout','invalid','unknown','story-timeout','director-timeout'] as const)('drives queue and upload idempotency with %s response',async outcome=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'recon-batch-'));
    const db=createStore(dir);
    db.configureModels(()=>({text:[{id:'gemini-auto',real:true}]}));
    const auditAfter=outcome.startsWith('audit');
    const send=vi.fn(async (_:any,r:any,mark:()=>void)=>{
      mark();
      const data=JSON.parse(r.prompt.split('\n输入数据\n').pop());
      if(r.phase.endsWith('证据复核')){
        expect(r.images).toHaveLength(1);
        return 'invalid';
      }
      if(r.video) {
        const info=await probe(r.video);
        expect(info.streams.some((s:any)=>s.codec_type==='audio')).toBe(true);
        expect(r.images).toBeUndefined();
        if(outcome==='invalid')return '{"shots":[{"n":1}';
        if(outcome==='unknown')throw Error('timeout');
        return JSON.stringify({characters:[{id:'A',name:'路人',kind:'person'}],
          shots:data.grid.map((s:any)=>({n:s.n,title:'测试',action:'走动',characters:['A']})),speechStatus:'no_speech'});
      }
      if(r.phase.startsWith('导演审校-')){
        expect(auditAfter).toBe(true);
        expect(data.shots[0].body).toContain('50mm');
        if(outcome==='audit-timeout')throw Error('audit timeout');
        return JSON.stringify({checked:data.ids,issues:[]});
      }
      if(r.phase.startsWith('导演编排-')){
        if(outcome==='director-timeout')throw Error('timeout');
        expect(data.brief).toBe('保留原来的方向与节奏');
        expect(data.batch.length).toBeGreaterThan(0);
        return JSON.stringify({visual:'晨光斜射入车站，地面还留着雨水',continuity:'脚尖停在右侧石阶前',
          shots:data.batch.map(({id,start,end}:any)=>({
            id,description:'50mm 平视，人物位于画面右侧，镜头缓缓向前推进，前景的雨伞滑出画面，焦点从伞尖移到人物脸上。人物原地走动，晃动的衣摆落下后，剪到下一镜。',sound:'风吹过身侧的布料',
            beats:['抬起右脚','目光转向右前方','鞋底轻轻落地'].map((action,i)=>({
              end:i===2?end:Number((start+(end-start)*(i+1)/3).toFixed(3)),action,
            })),
          }))});
      }
      expect(r.images).toBeUndefined();
      if(r.phase==='人物归一-01'){
        expect(data.rows[0][1]).toBe('路人');
        return JSON.stringify({identities:[{ids:['role_1'],name:'行人',evidence:'两镜同装束'}]});
      }
      if(r.phase.startsWith('段落衔接') && outcome==='story-timeout')throw Error('timeout');
      if(r.phase.startsWith('段落衔接')){
        expect(data.events.length).toBeGreaterThan(1);
        return JSON.stringify({summary:'人物走动',parts:[{through:data.events.length,title:'动作',cutReason:'结束'}]});
      }
      return JSON.stringify({shots:data.shots.map((s:any)=>({id:s[0],description:'原地走动'}))});
    });
    const worker=createWorker(db,{requestModel:send});
    try {
      const body={operationId:'single-upload-test-0001',automatic:'true',analysisModel:'gemini-auto',
        director:JSON.stringify({brief:'保留原来的方向与节奏',...(auditAfter?{auditAfter:true}:{})})};
      const create=vi.fn(async()=>{
        const id=db.create('sample');
        await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=5:d=33','-f','lavfi','-i','anullsrc=r=16000:cl=mono',
          '-t','33','-c:v','libx264','-c:a','aac',path.join(dir,id,'source.mp4')]);
        return autoEnqueue(db,worker,db.project(id),body,()=>{});
      });
      const [a,b]=await Promise.all([uploadOnce(db,0,body,create),uploadOnce(db,0,body,create)]);
      expect(a.id).toEqual(b.id);expect(create).toHaveBeenCalledTimes(1);
      await worker.idle();
      const project=db.project(a.id);
      expect(project.analysis.input.pipeline).toBe(4);
      expect(project.analysis.input.director).toBeUndefined();
      expect(project.analysis.status).toBe(outcome==='ok'||outcome==='audit'?'completed':outcome==='invalid'?'result_error':'needs_review');
      if(outcome==='ok'||auditAfter){
        expect(send.mock.calls.filter(c=>c[1].video)).toHaveLength(2);
        expect(project.plan.characters[0].name).toBe('行人');
        expect(project.plan.continuity).toBe('人物走动');
        const delivered=JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(a.id).body);
        const batches=delivered.parts.reduce((sum:number,p:any)=>sum+p.writing.batches,0);
        expect(send.mock.calls.filter(c=>c[1].phase.startsWith('导演编排-'))).toHaveLength(batches);
        const audits=send.mock.calls.filter(c=>c[1].phase.startsWith('导演审校-'));
        expect(audits).toHaveLength(auditAfter?1:0);
        expect(send.mock.calls).toHaveLength(4+batches+audits.length);
        expect(delivered.version).toBe(1);
        if(outcome==='audit'){
          expect(delivered.parts[0].directorReview).toMatchObject({baseVersion:0,changes:[],unreviewedIds:[]});
          expect(delivered.parts[0].directorReview.checkedIds).toEqual(delivered.shots.map((s:any)=>s.id));
        }
        if(outcome==='audit-timeout')expect(delivered.stages.at(-1).status).toContain('待核实');
        expect(delivered.parts.flatMap((p:any)=>p.writing.geminiIds)).toEqual(delivered.shots.map((s:any)=>s.id));
        expect(delivered.parts[0].text).toContain('原地走动');
        expect(delivered.parts[0].method).toBe('剧情模型');
        expect(project.plan.shots.at(-1).end).toBe(33);
        expect(project.plan.delivery).toBe(true);
      }else if(outcome.endsWith('-timeout')){
        expect(send.mock.calls).toHaveLength(outcome==='story-timeout'?4:5);
        expect(project.analysis.input.progressPercent).toBeNull();
        expect(project.plan.delivery).toBe(true);
        const result=JSON.parse(db.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(a.id).body);
        expect(result.parts.at(-1).end).toBe(33);
        expect(result.stages.at(-1).status).toContain('待核实');
        expect(result.parts.at(-1).risks.join('')).toContain('本地提示词草稿');
      }else{
        expect(project.analysis.input.progressPercent).toBeNull();
        expect(send).toHaveBeenCalledTimes(outcome==='invalid'?2:1);
        expect(()=>db.enqueue(a.id,'analysis','main',{...body,automatic:true,requestKey:'attempt-another-request'})).toThrow(/原分析/);
        const record=db.sql.prepare('select * from precision_steps').get();
        expect(record.status).toBe(outcome==='invalid'?'received':'sending');
      }
    }finally{worker.stop();await worker.idle();db.sql.close();await fs.rm(dir,{recursive:true,force:true});}
  },30000);
});
