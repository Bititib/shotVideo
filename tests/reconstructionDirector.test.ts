import { describe,expect,it,vi } from 'vitest';
import { directPart, batchTimeline } from '../server/reconstruction-demo/director.mjs';
import { checkPart } from '../server/reconstruction-demo/story.mjs';

function script(n=2) {
  const lines=[{id:'v1',speaker:'甲',kind:'旁白',text:'The last stop.',shotIds:['01','02'],original:'Stop.'}];
  const shots=Array.from({length:n},(_,i)=>({id:String(i+1).padStart(2,'0'),action:'越过站台边缘'.repeat(50)+'走进车厢',
    stateOut:'背向车窗',utteranceIds:i<2?['v1']:[],characters:['a'],start:i*3,end:i*3+3}));
  const a={shots,lines,characters:[{id:'a',name:'甲'}]};
  const p={first:1,last:n,lines:['v1'],text:'上版',risks:[],target:n*3,
    timeline:shots.map(({id,start,end})=>({id,sourceId:id,start,end})),bindings:'@图1 乘客'};
  return {a,p};
}
const settings={aspectRatio:'9:16'};
const camera='50mm，隔着门框向前微进8厘米。玻璃把日光反射到左手背上，人物收住脚步，先看窗外再低头。近处手背从右下方滑出，门框沿左侧退出，远景站名牌保持在肩线以上。';
const reply=(items:any[])=>({visual:'隔着门框拍摄',continuity:'脚尖落在台阶内侧',
  shots:items.map(({id,end})=>({id,description:camera,sound:'闸门合拢',beats:[{end,action:'站稳'}]}))});

describe('director screenplay',()=>{
  it('sends all evidence, but requests distinct shot subsets and never sends a video',async()=>{
    const {a,p}=script(9);
    const ask=vi.fn(async(phase:string,prompt:string,media:any)=>{
      const d=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(d.source).toEqual(a.shots);
      expect(d.dialogue).toEqual(a.lines);
      expect(d.images).toEqual([{tag:'@图2',description:'车站'}]);
      expect(d.brief).toEqual('保留门框');
      expect(media).toEqual({images:['image-bytes']});
      expect(prompt).not.toContain('image-bytes');
      expect(phase).toMatch(/^导演编排-01-0[12]$/);
      if(phase.endsWith('02'))expect(d.carry).toBe('脚尖落在台阶内侧');
      return reply(d.batch);
    });
    const result=await directPart(a,p,0,settings,{brief:'保留门框',images:[{tag:'@图2',description:'车站',dataUrl:'image-bytes'}]},ask);
    expect(result.writing.geminiIds).toEqual(a.shots.map(s=>s.id));
    expect(result.text).toContain(camera);
    expect(result.text).toContain('旁白（不对口型） “The last stop.”');
    expect(result.text.match(/The last stop/g)).toHaveLength(1);
    expect(result.text).not.toContain('Stop.');
    expect(result.text).toContain('@图2 车站');
    expect(result.errors).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(result)).not.toContain('image-bytes');
    expect(batchTimeline([{start:0,end:24},{start:24,end:27}])).toHaveLength(2);
  });
  it.each(['wrong-order','lens','duration','timing','duplicate-line','empty-audio','too-few-beats'])('rejects %s without counting it as AI output',async bad=>{
    const {a,p}=script();
    const r=reply(p.timeline);
    const s=r.shots[0];
    if(bad==='wrong-order')r.shots.reverse();
    if(bad==='lens')s.description='镜头轻推';
    if(bad==='duration')s.beats[0].end-=1;
    if(bad==='timing')s.beats.unshift({end:3,action:'抬头'});
    if(bad==='duplicate-line')s.description+='The last stop.';
    if(bad==='empty-audio')s.sound='';
    if(bad==='too-few-beats'){
      p.timeline[0].end=5;p.timeline[1].start=5;
      s.beats[0].end=5;
    }
    const result=await directPart(a,p,0,settings,{},async()=>r);
    expect(result.writing?.geminiIds||[]).not.toContain('01');
    expect(result.risks.join()).toContain('待核');
    expect(result.text).not.toContain('The last stop.The last stop.');
  });
  it('lets a user keep a saved draft or explicitly compose a fresh script',async()=>{
    const {a,p}=script();
    const text='@图1 乘客\n0-3 | S01 车门背面\n甲 “The last stop.”\n3-6 | S02 站台';
    const ask=vi.fn(async()=>({shots:[{id:'01',sound:'车门撞击声'},{id:'02',description:'焦点沿栏杆后移'}]}));
    const saved=await directPart(a,{...p,text},0,settings,{strategy:'supplement'},ask);
    expect(saved.directorGuide.text).toBe(text);
    expect(saved.text).toContain('车门撞击声');
    expect(saved.text).toContain('车门背面');
    const fresh=await directPart(a,saved,0,settings,{strategy:'compose'},async()=>reply(p.timeline));
    expect(fresh.directorGuide).toBeUndefined();
    expect(fresh.text).not.toContain('车门背面');
    expect(fresh.text).toContain(camera);
  });
  it('keeps the validated batch on interruption without silently finishing later batches',async()=>{
    const {a,p}=script(16);
    const ask=vi.fn().mockResolvedValueOnce(reply(p.timeline.slice(0,6))).mockRejectedValueOnce(Object.assign(Error('pending'),{taskStatus:'needs_review'}));
    await expect(directPart(a,p,0,settings,{},ask)).rejects.toMatchObject({taskStatus:'needs_review',
      partialPart:{writing:{geminiIds:['01','02','03','04','05','06']},errors:[]}});
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it('places model cues at split shots, reuses references and never doubles earlier additions',async()=>{
    const {a,p}=script();
    const guide='@图1 乘客\n0.000–1.500｜S01a 起身\n甲 “The last stop.”\n1.500–3.000｜S01b 转身\n@图1 左手离开椅背。\n3.000–6.000｜S02 空镜\n不重复起句。\n【声音与防穿帮】\n无字幕';
    const part={...p,text:guide,directorGuide:{text:guide}};
    expect(checkPart(part,a)).toEqual([]);
    const ask=vi.fn(async()=>({shots:[{id:'01a',description:'目光向左'},{id:'01b',sound:'衣摆摩擦'},{id:'02',description:'前景落焦'}]}));
    const once=await directPart(a,part,0,settings,{},ask);
    const twice=await directPart(a,once,0,settings,{},ask);
    expect(twice.text).toBe(once.text);
    expect(twice.text).toMatch(/甲 “The last stop.”\n目光向左[\s\S]*S01b[\s\S]*衣摆摩擦[\s\S]*S02[\s\S]*前景落焦[\s\S]*【声音/);
    expect(checkPart({...part,text:guide+'@图2'},a)).toContain('素材标签与绑定表不一致');
  });
});
