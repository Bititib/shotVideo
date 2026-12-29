import { describe,expect,it,vi } from 'vitest';
import { applyRewrites, directPart, batchTimeline } from '../server/reconstruction-demo/director.mjs';
import { auditPart } from '../server/reconstruction-demo/director-audit.mjs';
import { completeRows, remainingShots } from '../server/reconstruction-demo/director-rewrite.mjs';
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

function mixedScript() {
  const {a,p}=script(4);
  const intro='@图1 乘客\n【连续分镜】\n0.000-1.000 | S01a 先前独立成稿\n抬眼看车门。\n\n';
  const kept='6.000–9.000｜S03 保留精修镜头\n  窗玻璃映出人影。\n这一行是已采用的增补。\n\n';
  const footer='【声音与防穿帮】\n末尾只留刹车声。';
  const text=intro+'1.000–3.000｜S01b 本机待改\n甲 “The last stop.”\n3.000–6.000｜S02 衔接待改\n'+
    kept+'9.000–13.000｜S04 旧稿待改\n'+footer;
  const part={...p,text,baseline:text,target:13,directorGuide:{text:'旧版导演稿不得发送'},writing:{
    mode:'director',origins:{'01a':'compose','01b':'local','02':'pending','03':'supplement','04':'original'},
    geminiIds:['01a','03'],localIds:['01b'],continuity:'过期收镜动作',
    shots:[{id:'01a',description:'先前独立成稿'},{id:'01b',description:'本机待改'},{id:'03',description:'已采用的增补'}],
  }};
  expect(checkPart(part,a)).toEqual([]);
  return {a,part,intro,kept,footer};
}
const newRows=(batch:any[])=>reply(batch).shots.map(row=>row.id==='04'?{...row,beats:[
  {end:10,action:'抬头'},{end:11.5,action:'跨过台阶'},{end:13,action:'脚跟站稳'},
]}:row);

describe('manual per-source shot direction',()=>{
  it('scopes the user note to the requested takes, preserves evidence and bounds long notes without new requests',async()=>{
    const {a,part}=mixedScript();
    Object.assign(a.shots[0],{manualPrompt:'  将车门换成木门  '});
    Object.assign(a.shots[1],{manualPrompt:'  '});
    Object.assign(a.shots[3],{manualPrompt:'远'.repeat(1999)+'🎬'+'景'.repeat(17999)});
    const adjacent={...a.shots[2],manualPrompt:'邻段专属指令'};
    a.shots.unshift({...adjacent,id:'00'});
    a.shots.push({...adjacent,id:'05'});
    part.first++;part.last++;
    const before=structuredClone(a);
    const ask=vi.fn(async(_phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(prompt).not.toContain('邻段专属指令');
      expect(data.source.map((s:any)=>s.action)).toEqual(a.shots.slice(1,-1).map(s=>s.action));
      expect(data.source.every((s:any)=>!('manualPrompt' in s))).toBe(true);
      expect(data.dialogue).toEqual(a.lines);
      expect(data.brief).toBe('保留门框');
      if(data.batch[0].id==='01a'){
        expect(data.manualPrompts).toEqual([{sourceId:'01',ids:['01a','01b'],text:'将车门换成木门'}]);
        expect(prompt.match(/将车门换成木门/g)).toHaveLength(1);
        expect(prompt).not.toContain('远远远');
      }else{
        expect(data.manualPrompts).toEqual([{sourceId:'04',ids:['04'],text:'远'.repeat(1999),truncated:true}]);
        expect(prompt).not.toContain('将车门换成木门');
      }
      return {...reply(data.batch),shots:newRows(data.batch)};
    });
    const result=await directPart(a,part,1,settings,{strategy:'compose',brief:'保留门框'},ask,undefined,'',2);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(a).toEqual(before);
    expect(result.errors).toEqual([]);
    expect(result.text).not.toContain('将车门换成木门');
  });

  it('does not send manual notes for completed takes when finishing a partial draft',async()=>{
    const {a,part}=mixedScript();
    Object.assign(a.shots[0],{manualPrompt:'加上门把手特写'});
    Object.assign(a.shots[2],{manualPrompt:'已完成镜头的要求'});
    const ask=vi.fn(async(_phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(prompt).not.toContain('已完成镜头的要求');
      expect(data.manualPrompts).toEqual([{sourceId:'01',ids:['01b'],text:'加上门把手特写'}]);
      return {shots:newRows(data.batch)};
    });
    const result=await directPart(a,part,0,settings,{strategy:'remaining'},ask);
    expect(result.errors).toEqual([]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('limits second-pass verification to the flagged take, even when other takes share the source or appear as context',async()=>{
    const {a,part}=mixedScript();
    Object.assign(a.shots[0],{manualPrompt:'突出门框反光'});
    Object.assign(a.shots[1],{manualPrompt:'只给下一镜的要求'});
    const ask=vi.fn(async(phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      if(phase.endsWith('复核')){
        expect(data.manualPrompts).toEqual([{sourceId:'01',ids:['01b'],text:'突出门框反光'}]);
        expect(prompt).not.toContain('只给下一镜的要求');
        return {checked:data.ids,issues:[]};
      }
      expect(data.manualPrompts).toHaveLength(2);
      return {checked:data.ids,issues:[{id:'01b',reason:'核对门框的反光方向'}]};
    });
    const result=await auditPart({...a,parts:[part]},part,0,{},ask);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(result.text).toBe(part.text);
  });
});

describe('compose only remaining director shots',()=>{
  it('rewrites only local, pending and original takes and keeps the other blocks byte-for-byte',async()=>{
    const {a,part,intro,kept,footer}=mixedScript();
    const before=structuredClone(part);
    const targets:string[]=[];
    const ask=vi.fn(async(_phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      targets.push(...data.batch.map((t:any)=>t.id));
      return {shots:newRows(data.batch)};
    });
    const result=await directPart(a,part,0,settings,{strategy:'remaining'},ask);
    expect(targets).toEqual(['01b','02','04']);
    expect(result.text.startsWith(intro)).toBe(true);
    expect(result.text).toContain(kept);
    expect(result.text.endsWith(footer)).toBe(true);
    expect(result.text).not.toMatch(/本机待改|衔接待改|旧稿待改/);
    expect(result.text.match(/The last stop\./g)).toHaveLength(1);
    expect(result.text).toMatch(/S01b[\s\S]*甲画外（不对口型） “The last stop\.”[\s\S]*S02[\s\S]*承接甲画外（不对口型）上一镜尾音，不重复起句。/);
    expect(result.text).toContain('11.5–13秒　脚跟站稳');
    expect(result.errors).toEqual([]);
    expect(result.writing.origins).toEqual({'01a':'compose','01b':'compose','02':'compose','03':'supplement','04':'compose'});
    expect(result.writing.geminiIds).toEqual(['01a','01b','02','03','04']);
    expect(result.writing.localIds).toEqual([]);
    expect(result.directorGuide).toBeUndefined();
    expect(result.baseline).toBe(result.text);
    expect(part).toEqual(before);
    const never=vi.fn();
    expect(await directPart(a,result,0,settings,{strategy:'remaining'},never)).toBe(result);
    expect(never).not.toHaveBeenCalled();
  });

  it('sends original shot evidence, approved dialogue and references without any older draft text',async()=>{
    const {a,part}=mixedScript();
    Object.assign(a.shots[0],{framePrompt:'废弃首帧稿',videoPrompt:'废弃视频稿'});
    Object.assign(part.timeline[1],{text:'过期时间轴正文',writing:{description:'旧节拍'}});
    Object.assign(a.characters[0],{prompt:'废弃定妆稿'});
    Object.assign(a.lines[0],{targetShot:'01b',original:'旧对白'});
    const ask=vi.fn(async(_phase:string,prompt:string,media:any)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(data.guide).toBeUndefined();
      expect(data.source.map((s:any)=>s.action)).toEqual(a.shots.map(s=>s.action));
      expect(data.dialogue).toMatchObject([{text:'The last stop.',shotIds:['01','02']}]);
      expect(data.brief).toBe('实景车站');
      expect(data.images).toEqual([{tag:'@站台',description:'背景'}]);
      expect(media.images).toEqual(['private-bytes']);
      expect(media.video).toBeUndefined();
      expect(prompt).not.toMatch(/旧版导演稿|先前独立成稿|本机待改|衔接待改|已采用的增补|旧稿待改|废弃|过期|旧节拍|旧对白|private-bytes/);
      return {shots:newRows(data.batch)};
    });
    const result=await directPart(a,part,0,settings,{strategy:'remaining',brief:'实景车站',
      images:[{tag:'@站台',description:'背景',dataUrl:'private-bytes'}]},ask);
    expect(ask).toHaveBeenCalled();
    expect(result.errors).toEqual([]);
    expect(result.text.match(/The last stop\./g)).toHaveLength(1);
  });

  it.each(['missing-beat','non-increasing','overrun','incomplete'])('retains a previous long shot on %s but accepts valid neighboring takes',async issue=>{
    const {a,part}=mixedScript();
    const ask=async(_phase:string,prompt:string)=>{
      const {batch}=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      const shots=newRows(batch);
      const beats=shots.find(row=>row.id==='04')?.beats;
      if(beats){
        if(issue==='missing-beat')beats.shift();
        if(issue==='non-increasing')beats[1].end=beats[0].end;
        if(issue==='overrun')beats[2].end=13.01;
        if(issue==='incomplete')beats[2].end=12.99;
      }
      return {shots};
    };
    const result=await directPart(a,part,0,settings,{strategy:'remaining'},ask);
    expect(remainingShots(result).map((t:any)=>t.id)).toEqual(['04']);
    expect(result.text).toContain('9.000–13.000｜S04 旧稿待改');
    expect(result.text).not.toContain('本机待改');
    expect(result.risks.join('')).toContain('S04');
    expect(result.errors).toEqual([]);
  });

  it('validates the previous timeline before dispatch, and preserves tags used only in rewritten blocks',async()=>{
    const {a,part}=mixedScript();
    const ask=vi.fn(async(_phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      return {shots:newRows(data.batch)};
    });
    const options={strategy:'remaining',images:[{tag:'@站台',description:'栏杆',dataUrl:'jpeg'}]};
    await expect(directPart(a,{...part,text:part.text.replace('S04','S05')},0,settings,options,ask))
      .rejects.toThrow(/镜号或时间轴/);
    expect(ask).not.toHaveBeenCalled();
    const text=part.text.replace('S04 旧稿待改','S04 旧稿待改 @手提箱');
    const result=await directPart(a,{...part,text,bindings:part.bindings+'\n@手提箱 棕色皮箱'},0,settings,options,ask);
    expect(result.errors).toEqual([]);
    expect(result.text).toContain('@手提箱 棕色皮箱');
    expect(result.text).toContain('@站台 栏杆');
    expect(result.text).not.toContain('旧稿待改');
    expect(result.writing.comparisonText).toBe(text);
    expect(result.writing.rewrittenIds).toEqual(['01b','02','04']);
  });

  it('refuses out-of-scope IDs, repeated IDs and mismatched cut markers',()=>{
    const {a,part}=mixedScript();
    const first=newRows(remainingShots(part))[0];
    expect(()=>applyRewrites(a,part,[{...first,id:'03'}])).toThrow(/范围/);
    expect(()=>applyRewrites(a,part,[first,first])).toThrow(/重复/);
    for(const text of [part.text.replace('S01b','S01c'),part.text.replace('1.000–3.000','1.000–3.100')]){
      expect(()=>applyRewrites(a,{...part,text},[first])).toThrow(/镜号或时间轴/);
    }
  });

  it('keeps only the fully received prefix after disconnection and requests only the unfinished takes next time',async()=>{
    const {a,part,kept}=mixedScript();
    const ask=vi.fn(async(_phase:string,prompt:string,media:any)=>{
      const {batch}=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      const first=newRows(batch)[0];
      const stream='{"shots":['+JSON.stringify(first)+',{"id":"02","beats":[{"end":4,"action":"未完';
      const receipt=media.onPartial(stream);
      expect(JSON.parse(receipt)).toEqual({shots:[first]});
      expect(media.onPartial(stream+'整')).toBeUndefined();
      throw Object.assign(Error('disconnect'),{taskStatus:'needs_review'});
    });
    const error=await directPart(a,part,0,settings,{strategy:'remaining'},ask).catch(e=>e);
    expect(error.taskStatus).toBe('needs_review');
    expect(ask).toHaveBeenCalledTimes(1);
    const partial=error.partialPart;
    expect(partial.text).toContain(kept);
    expect(partial.text).toContain('S02 衔接待改');
    expect(partial.text).not.toContain('本机待改');
    expect(remainingShots(partial).map((t:any)=>t.id)).toEqual(['02','04']);
    expect(partial.errors).toEqual([]);
  });

  it('extracts contiguous complete rows across nested beats, escaped punctuation and every cut within the next row',()=>{
    const batch=[{id:'01a'},{id:'01b'},{id:'02'}];
    const first={id:'S01a',description:'括号 } ]，转义 " 与 \\',beats:[{end:1,action:'身后{玻璃门}关上'}]};
    const next={id:'01b',beats:[{end:2,action:'踏过台阶'},{end:3,action:'回身看 "站台"'}]};
    const head='{"shots":[\n'+JSON.stringify(first)+',\n';
    const tail=JSON.stringify(next);
    for(let i=0;i<tail.length;i++)expect(completeRows(head+tail.slice(0,i),batch)).toEqual([first]);
    expect(completeRows(head+tail,batch)).toEqual([first,next]);
    expect(completeRows(head+'{"id":"02"},'+tail,batch)).toEqual([first]);
    expect(completeRows(head+JSON.stringify(first)+','+tail,batch)).toEqual([first]);
  });
});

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
    Object.assign(a.shots[0],{manualPrompt:'留意车门声音'});
    const ask=vi.fn(async(_phase:string,prompt:string)=>{
      const data=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(data.guide).toBe(text);
      expect(data.manualPrompts).toEqual([{sourceId:'01',ids:['01'],text:'留意车门声音'}]);
      return {shots:[{id:'01',sound:'车门撞击声'},{id:'02',description:'焦点沿栏杆后移'}]};
    });
    const saved=await directPart(a,{...p,text},0,settings,{strategy:'supplement'},ask);
    expect(saved.directorGuide.text).toBe(text);
    expect(saved.text).toContain('车门撞击声');
    expect(saved.text).toContain('车门背面');
    Object.assign(a.shots[0],{manualPrompt:''});
    const fresh=await directPart(a,saved,0,settings,{strategy:'compose'},async(_phase:string,prompt:string)=>{
      expect(prompt).not.toMatch(/manualPrompt|留意车门声音/);
      return reply(p.timeline);
    });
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
