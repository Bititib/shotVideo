import {describe,expect,it,vi} from 'vitest';
import {applyReview,auditPart,reviewWindows} from '../server/reconstruction-demo/director-audit.mjs';
import {checkPart} from '../server/reconstruction-demo/story.mjs';

function fixture(){
  const line={id:'D1',speaker:'旅客',text:'At the gate.',kind:'对白',shotIds:['01']};
  const shots=[{id:'01',action:'旅客提箱',utteranceIds:['D1']},{id:'02',action:'转身',utteranceIds:[]}];
  const text=['@图1 红箱','【连续分镜】','0–1｜S01a','旅客 “At the gate.”',
    '1–2｜S01b','50mm，右手提蓝箱，左手轻碰门框。','1–2秒　旅客抬手。','同期声与衔接　金属响。',
    '2–4｜S02','85mm。旅客看向人群。','【声音与防穿帮】','保持红箱。'].join('\n');
  const p:any={first:1,last:2,target:4,title:'登车',bindings:'@图1 红箱',text,baseline:text,lines:['D1'],risks:[],
    writing:{origins:{'01a':'supplement','01b':'compose','02':'local'},shots:[
      {id:'01b',description:'50mm，右手提蓝箱，左手轻碰门框。',beats:[{start:1,end:2,action:'旅客抬手。'}],sound:'金属响。'}]},
    directorGuide:{text:'旧底稿绝不能发出'}};
  const d:any={version:4,director:{brief:'全程红箱',images:[{tag:'@图1',description:'红箱',dataUrl:'PRIVATE'}]},
    shots,lines:[line],parts:[p],characters:[{name:'旅客'}]};
  expect(checkPart(p,d)).toEqual([]);
  return {d,p};
}
const ids=['01a','01b','02'];
const issue={id:'01b',category:'道具',reason:'绑定表规定红箱，镜内为蓝箱',before:'右手提蓝箱',after:'右手提红箱'};
const receipt=(issues:any[],checked=ids)=>({checked,issues});
const edit=(p:any,d:any,items:any[])=>applyReview(d,p,[{ids,reply:receipt(items)}]);

describe('director second pass',()=>{
  it('preserves every unflagged block, sends only current text and limits confirmation to flagged takes',async()=>{
    const {d,p}=fixture(),initial=structuredClone(d);
    const calls=vi.fn(async(phase:string,prompt:string,media:any)=>{
      const fields=JSON.parse(prompt.split('\n输入数据\n').at(-1)!);
      expect(prompt).not.toMatch(/旧底稿|PRIVATE|jpeg-bytes/);
      expect(prompt).toContain('全程红箱');
      expect(media).toEqual({images:['jpeg-bytes']});
      expect(fields.shots.find((s:any)=>s.id==='01b').body.startsWith('\n50mm')).toBe(true);
      if(phase.endsWith('复核')){
        expect(fields.ids).toEqual(['01b']);
        expect(fields.candidates).toHaveLength(1);
        return receipt([issue],['01b']);
      }
      expect(fields.ids).toEqual(ids);
      expect(phase).toBe('导演审校-01-01');
      return receipt([issue]);
    });
    const result=await auditPart(d,p,0,{images:[{tag:'@图2',description:'站台',dataUrl:'jpeg-bytes'}]},calls);
    expect(result.text).toBe(p.text.replace(issue.before,issue.after));
    expect(result.writing.shots[0].description).toContain(issue.after);
    expect(result.writing.origins).toEqual(p.writing.origins);
    expect(result.directorReview).toEqual({baseVersion:4,checkedIds:ids,unreviewedIds:[],flags:[],changes:[issue]});
    expect(calls).toHaveBeenCalledTimes(2);
    expect(d).toEqual(initial);
  });
  it('does not invent findings or call the verifier for a clean or locked part',async()=>{
    const {d,p}=fixture();
    const ask=vi.fn(async()=>receipt([]));
    const clean=await auditPart(d,p,0,{},ask);
    expect(clean.text).toBe(p.text);
    expect(clean.directorReview.changes).toEqual([]);
    const locked={...p,locked:true};
    expect(await auditPart(d,locked,0,{},ask)).toBe(locked);
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it('withdraws unsubstantiated corrections and isolates out-of-scope verification results',async()=>{
    const {d,p}=fixture();
    for(const issues of [[],[{...issue,id:'02',before:'人群',after:'银行'}]]){
      const ask=vi.fn().mockResolvedValueOnce(receipt([issue])).mockResolvedValueOnce(receipt(issues,['01b']));
      const result=await auditPart(d,p,0,{},ask);
      expect(result.text).toBe(p.text);
      expect(result.directorReview.unreviewedIds).toEqual(issues.length?['01b']:[]);
    }
  });
  it.each([
    ['01a','At the gate.','Wrong.'],['01b','1–2秒','1–3秒'],['01b','蓝箱','@另一个图'],
    ['01b','右手','右手\n2–3｜S01c'],['01b','不存在','红箱'],['02','旅客',''],
    ['01b','手','指尖'],['01b','蓝箱','建议红箱'],['99','蓝箱','另一个箱子'],
  ])('holds unsafe or ambiguous edits for review %s %s', (id,before,after)=>{
    const {d,p}=fixture();
    const n=edit(p,d,[{...issue,id,before,after}]);
    expect(n.text).toBe(p.text);
    expect(n.directorReview.changes).toEqual([]);
    expect(n.directorReview.flags.length).toBeGreaterThan(0);
  });
  it('rejects overlapping proposals and applies disjoint changes once in original order',()=>{
    const {d,p}=fixture();
    const second={...issue,category:'动作',before:'旅客抬手',after:'旅客抬起左手'};
    const sound={...issue,before:'金属响',after:'箱扣声'};
    const result=edit(p,d,[sound,issue,second,issue,{...issue,before:'蓝箱',after:'红箱'}]);
    expect(result.directorReview.changes).toEqual([second,sound]);
    expect(result.directorReview.flags).toHaveLength(2);
    expect(result.writing.shots[0].sound).toBe('箱扣声。');
    expect(result.writing.shots[0].beats[0].action).toBe('旅客抬起左手。');
  });
  it('does not credit malformed or incomplete coverage',async()=>{
    const {d,p}=fixture();
    for(const response of [null,{},receipt([],['01a']),receipt([issue],['01a','01a','02'])]){
      const result=await auditPart(d,p,0,{},async()=>response);
      expect(result.text).toBe(p.text);
      expect(result.directorReview.checkedIds).toEqual([]);
      expect(result.directorReview.unreviewedIds).toEqual(ids);
    }
  });
  it('owns each take once with a read-only boundary and no video when the input is large',()=>{
    const {d,p}=fixture();
    p.text=p.text.replace('50mm','画面细节'.repeat(2300)+'50mm');
    const windows=reviewWindows(d,p,0,{});
    expect(windows).toHaveLength(3);
    expect(windows.flatMap((w:any)=>w.ids)).toEqual(ids);
    expect(JSON.parse(windows[0].prompt.split('\n输入数据\n').at(-1)).shots.map((s:any)=>s.id)).toEqual(ids.slice(0,2));
  });
});

describe('continuity safeguards found in real director drafts',()=>{
  it('checks an overlooked palms vs knuckles contradiction without allowing an automatic heuristic edit',async()=>{
    const {d,p}=fixture();
    p.text=p.text.replace('旅客抬手。','掌心拍在上臂，焦点移到手背接触点。');
    const ask=vi.fn().mockResolvedValueOnce(receipt([])).mockResolvedValueOnce(receipt([],['01b']));
    const reviewed=await auditPart(d,p,0,{},ask);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1][0]).toBe('导演审校-01-01-复核');
    expect(reviewed.text).toBe(p.text);
  });
  it('holds ambiguous anatomical light direction, and does not write a spoken line twice',()=>{
    const {d,p}=fixture();
    p.text=p.text.replace('旅客 “','画左照亮右侧脸颊。点头。旅客 “');
    const result=edit(p,d,[{...issue,id:'01a',before:'画左照亮右侧脸颊',after:'画左照亮左侧脸颊'},
      {...issue,id:'01a',before:'点头。',after:'点头并说出At the gate。'}]);
    expect(result.directorReview.flags[0].reason).toContain('受光侧');
    expect(result.text).toContain('画左照亮右侧脸颊。点头并说出本镜对白。');
    expect(result.text.match(/At the gate/g)).toHaveLength(1);
  });
  it('separates an exact action and sound replacement, retaining the time and label',()=>{
    const {d,p}=fixture();
    const before='1–2秒　旅客抬手。\n同期声与衔接　金属响。';
    const after='1–2秒　旅客扶栏。\n同期声与衔接　手套摩擦。';
    const result=edit(p,d,[{...issue,before,after}]);
    expect(result.text).toBe(p.text.replace(before,after));
    expect(result.directorReview.changes).toHaveLength(2);
    expect(result.writing.shots[0].beats[0].action).toBe('旅客扶栏。');
    expect(edit(p,d,[{...issue,before,after:after.replace('2秒','5秒')}]).text).toBe(p.text);
  });
  it('skips a script with an invalid quote before any model request',async()=>{
    const {d,p}=fixture();
    const ask=vi.fn();
    const result=await auditPart(d,{...p,text:p.text.replace('At the gate.','Wrong')},0,{},ask);
    expect(ask).not.toHaveBeenCalled();
    expect(result.directorReview.unreviewedIds).toEqual(ids);
  });
});
