import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createStore } from '../server/reconstruction-demo/store.mjs';
import { createWorker } from '../server/reconstruction-demo/worker.mjs';
import { ffmpeg } from '../server/reconstruction-demo/media.mjs';
import { fitDirectorGroups } from '../server/reconstruction-demo/director-duration.mjs';

const options={mode:'options',min:5,max:10,values:[5,10]};
const one=(last:number)=>[{first:1,last,title:'相遇',reason:'剧情结束',suggestedTarget:10}];
function fit(durations:number[], rule:object=options, lines:any[]=[], groups:any[]=one(durations.length), pauses:number[][]=[]) {
  let t=0;
  const shots=durations.map((span,i)=>({id:String(i+1).padStart(2,'0'),title:'镜头'+(i+1),start:t,end:t+=span}));
  const before=structuredClone({shots,groups,lines});
  const result=fitDirectorGroups({shots,lines},{pauses},groups,{goal:10,limit:10,durationRule:rule});
  expect({shots,groups,lines}).toEqual(before);
  expect(result.flatMap((g:any)=>shots.slice(g.first-1,g.last))).toEqual(shots);
  return result;
}

describe('选定模型后先编排剧情再写整段导演稿',()=>{
  it('保留合法故事边界，按离散、固定及步进档位写完整时间轴',()=>{
    const groups=[{first:1,last:2,title:'进门',reason:'门关上'}, {first:3,last:4,title:'落座',reason:'椅子停稳'}];
    expect(fit([3,3,4,4],options,[],groups)).toMatchObject([
      {first:1,last:2,title:'进门',sourceDuration:6,suggestedTarget:10},
      {first:3,last:4,title:'落座',sourceDuration:8,suggestedTarget:10},
    ]);
    expect(fit([3,3],{mode:'fixed',min:8,max:8})).toMatchObject([{suggestedTarget:8}]);
    expect(fit([2,3.5],{mode:'range',min:3,max:9,step:2})).toMatchObject([{suggestedTarget:7}]);
  });
  it('过长一段按完整镜头和停顿分开，禁止把全部动作压到一档',()=>{
    const parts=fit([3,3,2,2,3,5],options,[],one(6),[[7.9,8.1]]);
    expect(parts).toMatchObject([{first:1,last:3,suggestedTarget:10},{first:4,last:6,suggestedTarget:10}]);
    expect(parts[0].reason).toContain('停顿');
  });
  it('跨镜对白优先于原建议的段落切点，并保留完整问答',()=>{
    const groups=[{first:1,last:3,reason:'前半场'},{first:4,last:6,reason:'后半场'}];
    const parts=fit([3,3,2,2,3,5],options,[{start:7,end:12,text:'有人在吗？'}],groups);
    expect(parts.some((p:any)=>p.first<=3 && p.last>=5)).toBe(true);
    expect(parts.every((p:any)=>p.suggestedTarget>=p.sourceDuration)).toBe(true);
  });
  it('单镜或整句跨越全部允许切点时保留原片记录，其他部分仍可编排',()=>{
    const parts=fit([2,12,4]);
    expect(parts).toHaveLength(3);
    expect(parts[1]).toMatchObject({sourceDuration:12,sourceOnly:true,durationProblem:expect.stringMatching(/单镜 S02.*12 秒.*10 秒/)});
    expect(parts[0].durationProblem).toBeUndefined();
    expect(parts[2].durationProblem).toBeUndefined();
    const sentence=fit([5,6,5],options,[{start:3,end:12,text:'请留步'}]);
    expect(sentence).toMatchObject([{first:1,last:3,sourceOnly:true,durationProblem:expect.stringMatching(/跨镜对白/)}]);
  });
  it('同镜对白重叠时先选更长的合法档位，所有档位均不足才暂停',()=>{
    const lines=[{start:0,end:3,text:'我在'},{start:0,end:3,text:'这边'}];
    const short=[{first:1,last:1,reason:'原片结束',suggestedTarget:5}];
    expect(fit([3],{mode:'range',min:4,max:9,step:1},lines,short)).toMatchObject([{suggestedTarget:6}]);
    expect(fit([3],{mode:'fixed',min:5,max:5},lines,short)).toMatchObject([
      {sourceOnly:true,durationProblem:expect.stringMatching(/对白与动作至少需要 6 秒/)},
    ]);
  });
  it('无模型规则的既有批次不改变原设置，非法档位不能凭空猜测',()=>{
    const groups=one(4);
    expect(fitDirectorGroups({}, {}, groups, {})).toBe(groups);
    expect(()=>fit([5],{mode:'options',values:[]})).toThrow(/有效的时长档位/);
  });

  it.each([
    {multi:true,upgrade:false,name:'实际队列按受信时长处理全片'},
    {multi:false,upgrade:false,name:'超长单镜不进入付费编排'},
    {multi:false,upgrade:true,name:'切换更长模型后先试算再确认，补写超长单镜无需再次分析原片'},
  ])('$name',async({multi,upgrade})=>{
    const dir=await mkdtemp(join(tmpdir(),'director-duration-'));
    const store=createStore(dir);
    const id=store.create('模型适配');
    const modelId='test-reader';
    const phases:string[]=[];
    const targets:number[]=[];
    const worker=createWorker(store,{requestModel:async(ctx:any,r:any,mark:()=>void)=>{
      expect(ctx.input.modelId).toBe(modelId);
      mark();
      phases.push(r.phase);
      const data=JSON.parse(r.prompt.split('\n输入数据\n').at(-1));
      if(r.video) return JSON.stringify({characters:[],shots:(multi?[0,1,2,3]:[0]).map(start=>({
        start,end:multi?start+1:4,title:'起身',action:'司机侧身转头',scene:'车站',characters:[],
      }))});
      if(r.phase.startsWith('剧情窗口')) return JSON.stringify({parts:[{lastShot:data.last,title:'离开',cutReason:'转身'}]});
      if(r.phase.startsWith('段落衔接')) return JSON.stringify({parts:[{through:4,title:'离开',cutReason:'转身'}]});
      if(r.phase.startsWith('导演编排')) {
        targets.push(data.target);
        return JSON.stringify({visual:'车站侧逆光',continuity:'门仍关着',shots:data.batch.map((t:any)=>({
          id:t.id,description:'50mm 平视中景，焦点跟随司机。',sound:'衣料摩擦声',
          beats:upgrade?[{end:1,action:'停住脚步'},{end:3,action:'侧身抬头'},{end:t.end,action:'视线停在门外'}]:
            [{end:t.end,action:'抬头看向门外'}],
        }))});
      }
      if(r.phase.startsWith('导演审校')) return JSON.stringify({checked:data.ids,issues:[]});
      throw Error('unexpected '+r.phase);
    }});
    try {
      await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=10:d=4','-c:v','libx264',join(dir,id,'source.mp4')]);
      store.configureModels(()=>({text:[{id:modelId,real:true}],segments:[{
        id:'test-video',name:'测试模型',real:true,counts:[1],resolutions:['720p'],
        segmentLimits:{duration:{mode:'fixed',min:2,max:2},maxImages:6,ratios:['9:16'],resolutions:['720p']},
      },{
        id:'long-video',name:'长视频模型',real:true,counts:[1],resolutions:['720p'],
        segmentLimits:{duration:options,maxImages:6,ratios:['9:16'],resolutions:['720p']},
      }]}));
      // A caller cannot inflate its own duration or bypass the selected model's catalog.
      const production={segment:true,video:'test-video',durationRule:{mode:'fixed',min:30,max:30}};
      store.enqueue(id,'analysis','main',{automatic:true,workflow:multi?'adapt':'replicate',production,
        goal:30,limit:30,analysisModel:modelId,director:{auditAfter:true,strategy:'compose'},requestKey:randomUUID()});
      await worker.tick();
      await worker.idle();
      const state=store.project(id);
      expect(state.analysis.status,state.analysis.error).toBe('completed');
      const doc=JSON.parse(store.sql.prepare('SELECT body FROM delivery_versions WHERE project=?').get(id).body);
      expect(doc.settings).toMatchObject({analysisModel:modelId,videoModel:'test-video',goal:2,limit:2,durationRule:{values:[2]}});
      expect(phases.filter(p=>p.startsWith('逐镜分析'))).toHaveLength(1);
      if(multi) {
        expect(doc.parts.map((p:any)=>p.timeline.map((t:any)=>t.id))).toEqual([['01','02'],['03','04']]);
        expect(targets).toEqual([2,2]);
        expect(doc.parts.every((p:any)=>p.writing?.modelId===modelId)).toBe(true);
        expect(doc.parts.every((p:any)=>p.text.includes('2 秒一次生成'))).toBe(true);
      } else {
        expect(doc.parts).toMatchObject([{sourceOnly:true,target:4,errors:[expect.stringContaining('单镜 S01')]}]);
        expect(phases.filter(p=>p.startsWith('导演'))).toEqual([]);
        const part=state.segments[0];
        expect(()=>store.prepare(id,'video',part.id,{segment:true,model:'test-video',signature:part.signature})).toThrow(/单镜 S01/);
      }
      if(upgrade) {
        const selected={model:'long-video',resolution:'720p'};
        const draft=store.fitSegments(id,selected);
        expect(draft.parts).toMatchObject([{rewrite:true,seconds:5,billed:5,problem:''}]);
        const enqueue=()=>store.enqueueDirector(id,{version:1,index:0,analysisModel:modelId,
          director:{strategy:'compose'},requestKey:randomUUID()},()=>{});
        expect(()=>enqueue()).toThrow(/时长/);
        expect(()=>store.fitSegments(id,{...selected,apply:true,token:'stale'})).toThrow(/重新试算/);
        const applied=store.fitSegments(id,{...selected,apply:true,token:draft.token});
        expect(applied.plan.segmentFit).toMatchObject({model:selected.model,rule:{values:[5,10]}});
        expect(applied.segments[0].durationProblem).toContain('已匹配 5 秒档');
        expect(targets).toEqual([]);
        const rewrite=enqueue();
        await worker.tick();
        await worker.idle();
        const status=store.directorStatus(id,rewrite.id);
        expect(status.status,status.error).toBe('completed');
        expect(targets).toEqual([5]);
        expect(phases.filter(p=>p.startsWith('逐镜分析'))).toHaveLength(1);
        const next=JSON.parse(store.sql.prepare('SELECT body FROM delivery_versions WHERE project=? AND version=2').get(id).body);
        expect(next.settings).toMatchObject({videoModel:selected.model,limit:10,durationRule:{values:[5,10]}});
        expect(next.parts).toMatchObject([{target:5,start:0,end:4,writing:{modelId},errors:[]}]);
        expect(next.parts[0].text).toContain('5 秒一次生成');
        expect(next.parts[0].sourceOnly).toBeFalsy();
        expect(next.parts[0].durationProblem).toBeFalsy();
        expect(store.project(id).segments[0].durationProblem).toBeFalsy();
      }
    } finally {
      worker.stop();
      store.sql.close();
      await rm(dir,{recursive:true,force:true});
    }
  },20000);
});
