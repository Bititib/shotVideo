import {afterEach,describe,expect,it,vi} from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import JSZip from 'jszip';
import {createDemo} from '../server/reconstruction-demo/app.mjs';
import {ffmpeg} from '../server/reconstruction-demo/media.mjs';
import {inspectHighlights,reviewGroups,storyContext,storyResult} from '../server/reconstruction-demo/source-review.mjs';
import {buildStorySegments} from '../server/reconstruction-demo/story-direction.mjs';
import {buildSourceQuality} from '../server/reconstruction-demo/source-quality.mjs';
import {mergeReview} from '../server/reconstruction-demo/source-evidence.mjs';

let demo:Awaited<ReturnType<typeof createDemo>>;
let directory:string;
afterEach(async()=>{
  await demo?.close();
  if(directory)await fs.rm(directory,{recursive:true,force:true});
  demo=undefined as any;
  directory='';
});

async function start(depth?:string,stop=false) {
  const requests:any[]=[];
  directory=await fs.mkdtemp(path.join(os.tmpdir(),'source-review-'));
  await ffmpeg(['-f','lavfi','-i','color=blue:s=96x64:r=10:d=2','-c:v','libx264',path.join(directory,'sample-reference.mp4')]);
  const requestModel=async (_ctx:any,r:any,mark:()=>void)=>{
    mark();
    const data=JSON.parse(r.prompt.split('\n输入数据\n').pop());
    requests.push({...r,data});
    if(r.video)return JSON.stringify({characters:[{id:'A',name:'司机'}],speechStatus:'no_speech',shots:data.grid.map(({n}:any)=>({
      n,title:'司机写字',scene:'路口',characters:['A'],camera:'固定机位',shotSize:'近景',action:'司机手写地址',
      angle:'平视',beats:'0秒 提笔；1秒 落笔',cameraHeight:'与桌面齐平',hand:'右手握笔',stateOut:'放下笔',
      composition:'纸张在右下角',propState:'旧门票在桌面',gaze:'看向纸面',
    }))});
    if(r.phase.startsWith('高清复核')){
      if(stop)throw new Error('lost after sending');
      return JSON.stringify({shots:[{id:'01',frameRefs:[1,2],evidence:'手指有投影',lighting:'左侧暖光',action:'错误的动作',angle:'俯拍'}]});
    }
    if(r.phase.startsWith('人物归一'))return JSON.stringify({identities:[]});
    if(r.phase.startsWith('剧情窗口'))return JSON.stringify({parts:[{lastShot:data.last,title:'写地址',cutReason:'停笔'}]});
    if(r.phase.startsWith('全片连续性'))return JSON.stringify({synopsis:'司机留下地址',scenes:[{index:1,event:'写好地址后停笔'}],
      cast:[{id:data.cast[0][0],role:'司机',arc:'留下地址'}],checks:[{shotId:'01',reason:'检查手部遮挡'}]});
    throw Error('unexpected phase '+r.phase);
  };
  const model='test-reader';
  demo=await createDemo({port:0,frontend:false,directory,previewAnalysis:{id:model,name:'test',requestModel}});
  const base=demo.url+'/demo/projects/';
  const id=(await (await fetch(base+'sample',{method:'POST'})).json()).id;
  const post=(name:string,obj:object)=>fetch(base+id+'/'+name,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(obj)});
  const launch=(tier=depth)=>post('analysis/main/generate',{analysisModel:model,automatic:true,workflow:'analysis',storyWorkflow:true,
    depth:tier,language:'auto',goal:30,limit:60,requestKey:'analysis-'+id});
  const queued=await launch();
  expect(queued.status).toBe(200);
  await demo.worker.idle();
  const state=demo.store.project(id);
  expect(state.analysis.status,state.analysis.error).toBe(stop?'needs_review':'completed');
  const original=()=>demo.store.sql.prepare('select body from delivery_versions where project=? and version=1').get(id).body;
  const get=(name:string)=>fetch(base+id+'/'+name);
  const doc=await (await get('delivery?source=1')).json();
  return {requests,doc,state,id,launch,get,post,original};
}

describe('five-step source analysis',()=>{
  it('keeps the direct video, reviews only stills, then reads the V1 report and follows the source into direction',async()=>{
    const {requests,doc,id,launch,get,post,original}=await start('standard');
    const snapshot=original();
    expect(requests.filter(r=>r.video)).toHaveLength(1);
    expect(requests[0].prompt).toContain('专业逐镜记录');
    const review=requests.find(r=>r.phase.startsWith('高清复核'));
    expect(review.images).toHaveLength(3);
    expect(review.images.every((s:string)=>s.startsWith('data:image/jpeg;base64,'))).toBe(true);
    expect(review.video).toBeUndefined();
    const last=requests.at(-1);
    expect(last.phase).toBe('全片连续性-01');
    expect(last.images).toBeUndefined();
    expect(last.data.scenes[0].shots[0][3]).toContain('左侧暖光');
    expect(last.data.scenes[0].shots[0][5]).toContain('手指有投影');
    expect(doc.sourceQuality).toMatchObject({total:1,reviewed:1,flagged:1});
    expect(doc.sourceQuality.shots[0].reasons).toContain('检查手部遮挡');
    expect(doc.shots[0]).toMatchObject({angle:'平视',lighting:'左侧暖光',hand:'右手握笔',action:'司机手写地址'});
    expect(doc.parts[0].event).toBe('写好地址后停笔');
    expect(doc.storyAnalysis.cast[0].name).toBe('司机');
    expect(doc.settings.depth).toBe('standard');
    expect(JSON.parse(snapshot).sourceQuality).toBeUndefined();
    const zip=await JSZip.loadAsync(await (await get('delivery/archive?version=1')).arrayBuffer());
    expect(JSON.parse(await zip.file('source-quality.json')!.async('string'))).toEqual(doc.sourceQuality);
    const count=requests.length;
    expect((await launch()).status).toBe(200);
    expect((await launch('professional')).status).toBe(409);
    expect((await post('story',{action:'initialize'})).status).toBe(200);
    const {plan,segments}=demo.store.project(id);
    expect(segments[0].directionText).toContain('右手握笔');
    expect(segments[0].directionText).toContain('左侧暖光');
    expect(segments[0].directionText).toContain('固定机位');
    expect(segments[0].directionText).not.toMatch(/微进|极慢向前/);
    plan.screenplay.shots[0].action='拿出新包装';
    const adapted=buildStorySegments(plan,doc,{},'')[0];
    expect(adapted.directionText).toContain('拿出新包装');
    expect(adapted.directionText).not.toMatch(/旧门票|右手握笔/);
    expect(adapted.directionText).toContain('左侧暖光');
    expect(original()).toBe(snapshot);
    expect(requests).toHaveLength(count);
  },20000);

  it.each([undefined,'basic'])('does not opt old or quick requests into extra phases (%s)',async tier=>{
    const {requests,doc}=await start(tier);
    expect(requests.map(r=>r.phase).join(' ')).not.toMatch(/高清复核|全片连续性/);
    expect(requests[0].prompt).not.toContain('专业逐镜记录');
    expect(doc.shots[0].hand).toBeUndefined();
  },20000);

  it('pauses after an ambiguous still receipt without sending subsequent requests',async()=>{
    const {requests,doc,launch}=await start('professional',true);
    expect(requests.map(r=>r.phase)).toEqual(['逐镜分析-01','高清复核-01']);
    expect(doc.shots[0].hdReview.status).toBe('pending');
    await launch();
    await demo.worker.idle();
    expect(requests).toHaveLength(2);
  },20000);
});

describe('source safeguards',()=>{
  const shots=Array.from({length:8},(_,i)=>({id:'0'+(i+1),start:i,end:i+1,action:'手写网址',characters:[],utteranceIds:[]}));
  const analysis={shots,characters:[],lines:[],coverage:[{end:4},{end:8}]};
  it('flags mismatched framing for review without replacing the first observation',()=>{
    const shot={...shots[0],shotSize:'特写',camera:'固定机位',scene:'室内'};
    mergeReview([shot],{shots:[{id:shot.id,evidence:'坐在桌前的人和台灯',observedSize:'中景',frameRefs:[1]}]},
      [{shotId:shot.id,image:1,frame:0}]);
    const report=buildSourceQuality({shots:[shot]});
    expect(shot.shotSize).toBe('特写');
    expect(report.shots[0].reasons).toContain('首轮记录为特写，高清帧为中景，请核对镜号和切点');
  });
  it('limits standard to three per batch and caps each review at three shots',()=>{
    expect(reviewGroups(analysis,'standard').map(g=>g.length)).toEqual([3,3]);
    expect(reviewGroups(analysis,'professional').map(g=>g.length)).toEqual([3,1,3,1]);
    expect(reviewGroups(analysis,'basic')).toEqual([]);
  });
  it('can restore an existing response even if the original image path is offline',async()=>{
    const ask=vi.fn(async()=>({shots:[{id:'01',frameRefs:[1],evidence:'有投影',lighting:'右侧光'}]}));
    const shot={...shots[0],firstFrame:0,endFrame:3};
    await inspectHighlights({shots:[shot],coverage:[{end:1}]},'standard',{m:{pts:[0,1,2,3],count:3,tick:1/3}},
      {ask,receipt:()=> 'received',update:vi.fn(),stages:[]});
    expect(ask).toHaveBeenCalledWith('高清复核-01',null);
    expect(shot).toMatchObject({lighting:'右侧光',hdReview:{status:'reviewed'}});
  });
  it('accepts only mapped cast, ordered threads and matching scenes',()=>{
    const data=storyContext(analysis,[{first:1,last:8}]);
    const response={synopsis:'车站送别',scenes:[{index:1,event:'司机离开'}],cast:[{id:'X',role:'陌生人'}],
      threads:[{setup:'01',payoff:'03',detail:'信件'},{setup:'03',payoff:'01',detail:'反序'}],
      checks:[{shotId:'99',reason:'无此镜'}]};
    expect(storyResult(data,response)).toMatchObject({cast:[],checks:[],threads:[{setup:'01',payoff:'03',detail:'信件'}]});
    expect(storyResult(data,{...response,scenes:[]})).toBeNull();
    expect(storyResult(data,null)).toBeNull();
  });
});
