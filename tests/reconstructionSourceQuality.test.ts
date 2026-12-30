import { describe, expect, it } from 'vitest';
import { buildSourceQuality } from '../server/reconstruction-demo/source-quality.mjs';

const frame=(index:number,patch:object={})=>({
  id:String(index).padStart(2,'0'),start:index-1,end:index,
  scene:'餐厅',action:'拿起杯子',camera:'固定机位',shotSize:'特写',angle:'俯拍',
  ...patch,
});
const count=(report:ReturnType<typeof buildSourceQuality>,key:string)=>
  report.fields.find(f=>f.key===key)!.count;

describe('read-only source quality report',()=>{
  it('reads legacy V1 without inferring visual detail from prose, rewriting it or claiming a new run',()=>{
    const doc={version:1,mode:'website',coverage:[],shots:[
      frame(1,{evidence:'Gemini 原片画格复核 · 4 帧',lighting:'右侧入光',cameraHeightM:1.2}),
      frame(2,{action:'在右侧逆光下转头',angle:'待核',lighting:'未知',composition:null}),
    ],lines:[{start:0,end:1,shotIds:['01'],source:'原声',speaker:'哥哥',text:'下午好'}]};
    const original=structuredClone(doc);
    const report=buildSourceQuality(doc);
    expect(report).toMatchObject({total:2,reviewed:0,flagged:1,parts:[{index:1,total:2,reviewed:0,flagged:1}]});
    expect(report.shots[0]).toMatchObject({id:'01',part:1,source:'已有拉片记录 · 原帧复核',voice:'原声',hd:'未复核',reasons:[]});
    expect(report.shots[1].missing).toEqual(expect.arrayContaining(['机位角度','光影','构图']));
    expect(report.shots[1].reasons.join('')).toContain('光影');
    expect(count(report,'cameraHeight')).toBe(1);
    expect(count(report,'lighting')).toBe(1);
    expect(report.notes.join('')).toContain('已有拉片记录');
    expect(doc).toEqual(original);
    expect(buildSourceQuality(doc)).toEqual(report);
  });

  it('excludes cut-only placeholders, camera defaults and unknown values from independent field coverage',()=>{
    const report=buildSourceQuality({mode:'local',shots:[frame(1,{
      action:'按原片 0–1 秒的构图与动作复现，具体动作待核。',scene:'未识别画面',
      camera:'auto',shotSize:'N/A',angle:'机位角度未知',cameraHeight:'无法判断',hand:'无',emotion:'',gaze:'未知',
      transition:'候选切点',beats:'待补充',lighting:'null',composition:'—',stateIn:'待核',stateOut:'不确定',
    })],lines:[{speaker:'待辨认',start:0,end:1,source:'Whisper'}]});
    expect(report.fields.every(f=>f.count===0)).toBe(true);
    expect(report.shots[0]).toMatchObject({source:'本机切点检测',voice:'Whisper'});
    expect(report.shots[0].reasons.join('')).toMatch(/本机.*Whisper/);
    expect(report.parts[0].method).toContain('估算');
  });

  it('counts actual HD reviews per scene, preserves review reasons and isolates failed batches',()=>{
    const quality=buildSourceQuality({
      settings:{depth:'professional'},
      shots:[
        frame(1,{hdReview:{status:'reviewed'},hand:'右手持杯',propState:'杯子半满',beats:'拿起再放下'}),
        frame(2,{hdReview:{status:'missing',reason:'帧图证据不足'}}),
        frame(3,{hdReview:{status:'pending'}}),
      ],
      parts:[{first:1,last:1,method:'剧情模型'},{first:2,last:3,method:'镜头与停顿估算'}],
      coverage:[{start:0,end:2,source:'原片音视频直读'},{start:2,end:3,source:'本机切镜',reason:'画面缺失'}],
      issues:[{start:2,end:3,reason:'画面缺失'},{start:0,end:3,reason:'剧情边界待确认'}],
      audit:{uncovered:[{start:2,end:3,reason:'画面缺失'}]},
      storyAnalysis:{checks:[{shotId:'S02',reason:'道具衔接待核'},{shotId:'02',reason:'道具衔接待核'}]},
    });
    expect(quality).toMatchObject({total:3,reviewed:1,flagged:2,parts:[
      {index:1,total:1,reviewed:1,flagged:0,method:'剧情模型'},
      {index:2,total:2,reviewed:0,flagged:2,method:'镜头与停顿估算'}]});
    expect(quality.shots[0]).toMatchObject({source:'原片音视频直读',hd:'已复核',reasons:[]});
    expect(quality.shots[1].reasons).toEqual(['道具衔接待核','帧图证据不足']);
    expect(quality.shots[2].source).toContain('本机');
    expect(quality.shots[2].reasons).toEqual(['画面缺失','高清待复核']);
    expect(quality.notes).toContain('剧情边界待确认');
    expect(count(quality,'beats')).toBe(1);
    expect(quality.parts[0].fields.find(f=>f.key==='hand')?.count).toBe(1);
    expect(quality.parts[1].fields.find(f=>f.key==='propState')?.count).toBe(0);
  });

  it('accepts ordinary cross-shot dialogue but locates a line crossing a scene break or pointing at the wrong shot',()=>{
    const doc={shots:[frame(1),frame(2),frame(3)],parts:[{first:1,last:2},{first:3,last:3}],
      lines:[{shotIds:['01','02'],start:0.7,end:1.7,source:'音视频模型',speaker:'妈妈'}]};
    expect(buildSourceQuality(doc).flagged).toBe(0);
    const next=buildSourceQuality({...doc,lines:[...doc.lines,
      {shotIds:['02','03'],start:1.8,end:2.5,source:'音视频模型',kind:'旁白'}]});
    expect(next.flagged).toBe(1);
    expect(next.shots[2].reasons[0]).toContain('跨越剧情段');
    const wrong=buildSourceQuality({...doc,lines:[{...doc.lines[0],shotIds:['03']}]});
    expect(wrong.shots.every(s=>s.reasons.includes('对白时间与镜号归属不一致'))).toBe(true);
  });

  it('flags a continuity break only for a stable actor and prop in the same space',()=>{
    const characters=[{id:'a',name:'主角',kind:'person'},{id:'b',name:'同事',kind:'person'},{id:'c',name:'纸箱',kind:'prop'}];
    const review=(patch:object={})=>buildSourceQuality({characters,shots:[
      frame(1,{characters:['a','c'],stateOut:'右手托着纸箱，封口完好',action:'站定'}),
      frame(2,{characters:['a','c'],stateIn:'左手托着纸箱',action:'看向对面',...patch}),
    ]}).shots[1].reasons.join('');
    expect(review()).toMatch(/S01.*右手.*左手/);
    expect(review({action:'换手后看向对面'})).toBe('');
    expect(review({scene:'另一个房间'})).toBe('');
    expect(review({characters:['b','c']})).toBe('');
    expect(review({stateIn:'纸箱已打开'})).toContain('开合状态');
  });

  it('reports temporal gaps, overlaps and orphan coverage without marking quick analysis for optional fields',()=>{
    const result=buildSourceQuality({settings:{depth:'basic'},shots:[
      frame(1,{angle:''}),frame(2,{start:1.1}),frame(3,{start:1.95}),frame(4,{start:3.6,end:3.4})],
      coverage:[{start:0,end:2,source:'原片音视频直读',speech:'无人声'}]});
    expect(result.shots[0]).toMatchObject({reasons:[],voice:'无人声'});
    expect(result.shots[1].reasons.join('')).toContain('时间码有缺口');
    expect(result.shots[2].reasons.join('')).toContain('时间码重叠');
    expect(result.shots[3].reasons.join('')).toMatch(/倒序.*分析批次/);
    expect(buildSourceQuality({})).toMatchObject({total:0,flagged:0,reviewed:0,shots:[],parts:[]});
  });

  it('separates recorded continuity from warnings and counts merged cuts with mixed evidence only once',()=>{
    const report=buildSourceQuality({
      shots:[
        frame(1,{firstFrame:0,endFrame:24,continuityNote:'视线延续，保持在画面右侧'}),
        frame(2,{firstFrame:26,endFrame:48,continuityNote:'需复核道具方向'}),
      ],
      coverage:[{start:0,end:1.1,source:'原片音视频直读'},{start:1.1,end:2,source:'原片帧图复核'}],
    });
    expect(report.shots[1].source).toBe('原片音视频直读、原片帧图复核');
    expect(report.shots[1].reasons).toEqual(['与 S01 的帧边界不连续','需复核道具方向']);
    expect(report.flagged).toBe(1);
    expect(count(report,'continuityNote')).toBe(2);
  });
});
