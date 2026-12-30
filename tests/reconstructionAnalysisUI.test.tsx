// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AutoDelivery } from '../client/src/reconstruction-demo/AutoDelivery';

const endpoint='/projects/solo/delivery';
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const models=[{id:'gemini-auto',name:'Gemini',real:true,billingType:'per_call',rate:0.12}];
function sample(version=1,workflow='analysis'){
  return {
    workflow,version,mode:'website',settings:{limit:60},media:{duration:12,count:360},
    coverage:[],screenText:[],stages:[],summary:'下车后进店。',
    characters:[{id:'r1',name:'小何',appearance:'黑发'}],
    lines:[{id:'L1',start:2,end:7,text:'你好，有人吗？',speaker:'小何',shotIds:['01','02','03']}],
    shots:[
      {id:'01',characters:['r1'],title:'下车',action:'他打开车门',start:0,end:4,camera:'auto',lighting:'逆光'},
      {id:'02',characters:[],title:'街角',start:4,end:6,shotSize:'远景'},
      {id:'03',characters:['r1'],title:'门前',start:6,end:12,scene:'街边小店'},
    ],
    parts:[
      {first:1,last:2,title:'抵达',start:0,end:6,errors:[],risks:[],target:4,check:{frames:180},text:'分镜记录'},
      {first:3,last:3,title:'进店',start:6,end:12,errors:[],risks:[],target:4,check:{frames:180},
        text:workflow==='analysis'?'待继续改编':'新导演稿'},
    ],
  };
}
afterEach(()=>{
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  window.history.replaceState(null,'','/');
});

describe('仅拉片分析的交付视图',()=>{
  it('整段编辑器沿用逐镜手改，撤销和保存时不会无声覆盖单镜内容',async()=>{
    const data=sample(2,'adapt');
    Object.assign(data.shots[0],{manualPrompt:'改为左手缓慢推开车门'});
    Object.assign(data.parts[0],{
      timeline:[{id:'01'},{id:'02'}],
      text:'0–2｜S01\n原先的右手动作\n小何 “你好，有人吗？”\n2–4｜S02\n街角远景',
    });
    const edits:any[]=[];
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url!==endpoint)return {status:'idle'};
      if(body)edits.push(body);
      return data;
    });
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    fireEvent.click(await screen.findByRole('button',{name:'提示词'}));
    const editor=await screen.findByLabelText('本段导演稿') as HTMLTextAreaElement;
    expect(editor.value).toContain('改为左手缓慢推开车门');
    expect(editor.value).toContain('你好，有人吗？');
    expect(editor.value).not.toContain('原先的右手动作');
    const revised=editor.value.replace('街角远景','街角全景');
    fireEvent.change(editor,{target:{value:revised}});
    fireEvent.click(button('撤销'));
    expect(editor.value).toContain('改为左手缓慢推开车门');
    expect(button('保存并保护').disabled).toBe(true);
    fireEvent.change(editor,{target:{value:revised}});
    vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(button('保存并保护'));
    expect(edits).toHaveLength(0);
    fireEvent.click(button('保存并保护'));
    await waitFor(()=>expect(edits).toEqual([{action:'text',index:0,version:2,text:revised,includeShotEdits:true}]));
  });
  it('逐镜输入、切换、保留未保存内容和单镜保存，刷新后沿用项目版本，清除后恢复分析原文',async()=>{
    const data=sample();
    Object.assign(data.shots[0],{videoPrompt:'原始车门动作'});
    let current=data;
    const changes:any[]=[];
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url!==endpoint)return {status:'idle'};
      if(body){
        changes.push(body);
        current={...current,version:current.version+1,shots:current.shots.map(s=>
          s.id===body.id?{...s,manualPrompt:body.text||undefined}:s)};
      }
      return current;
    });
    const mount=()=>render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    const view=mount();
    const editor=(id:string)=>screen.getByLabelText('S'+id+' 镜头提示词') as HTMLTextAreaElement;
    const original=await screen.findByLabelText('S01 镜头提示词');
    expect(editor('01').value).toBe('原始车门动作');
    fireEvent.change(original,{target:{value:'先开门，再下车'}});
    fireEvent.click(button('选择镜头 S02'));
    expect(editor('02').value).toContain('远景');
    fireEvent.change(editor('02'),{target:{value:'街角全景'}});
    expect(button('继续改编精修').disabled).toBe(true);
    expect(button('导出本镜提示词').disabled).toBe(false);
    fireEvent.keyDown(editor('02'),{key:'s',ctrlKey:true});
    await screen.findByText(/S02 已保存/);
    expect(editor('02').value).toBe('街角全景');
    expect(changes).toEqual([{action:'shotPrompt',index:0,version:1,id:'02',text:'街角全景'}]);
    view.unmount();mount();
    await screen.findByLabelText('S01 镜头提示词');
    expect(editor('01').value).toBe('先开门，再下车');
    fireEvent.click(button('保存本镜'));
    await screen.findByText(/S01 已保存/);
    expect(button('继续改编精修').disabled).toBe(false);
    fireEvent.click(button('恢复原文'));
    expect(editor('01').value).toBe('原始车门动作');
    fireEvent.click(button('保存本镜'));
    await screen.findByText(/S01 已恢复/);
    expect(changes[2]).toEqual({action:'shotPrompt',index:0,version:3,id:'01',text:''});
    fireEvent.click(button('选择镜头 S02'));
    expect(editor('02').value).toBe('街角全景');
    expect(api.mock.calls.filter(([url,body])=>url!==endpoint&&body)).toHaveLength(0);
  });

  it('直达分镜使用同一原镜的最新拆镜正文，保存失败保留手改稿，可撤销',async()=>{
    const data=sample(2,'adapt');
    Object.assign(data.parts[0],{
      timeline:[{id:'01'},{id:'02a',sourceId:'02'},{id:'02b',sourceId:'02'}],
      text:'0–4｜S01 开车门\n4–5｜S02a 最新正文甲\n5–6｜S02b 最新正文乙',
      writing:{shots:[{id:'02a',description:'旧版'}]},
    });
    window.history.replaceState(null,'','/script?view=delivery&part=1&tab=shots&shot=02');
    const api=vi.fn(async(url:string,body?:any)=>{
      if(body)throw new Error('进度已更新');
      return url===endpoint?data:{status:'idle'};
    });
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    const editor=await screen.findByLabelText('S02 镜头提示词') as HTMLTextAreaElement;
    expect(editor.value).toContain('最新正文甲');
    expect(editor.value).toContain('最新正文乙');
    expect(editor.value).not.toMatch(/开车门|旧版/);
    fireEvent.change(editor,{target:{value:'手改稿'}});
    fireEvent.click(button('保存本镜'));
    await screen.findByText('进度已更新');
    expect(editor.value).toBe('手改稿');
    fireEvent.click(button('撤销修改'));
    expect(editor.value).toContain('最新正文甲');
    expect(button('保存本镜').disabled).toBe(true);
  });

  it('本机单段仅展示实有信息，卡片、播放器和时间轴同步定位并循环当前镜头',async()=>{
    const data=sample();
    data.mode='local';
    data.characters=[]; data.lines=[]; data.summary='';
    data.shots=data.shots.map(({id,start,end})=>({
      id,start,end,title:'镜头 S'+id,characters:[],camera:'auto',
      action:'按原片 '+start+'–'+end+' 秒的构图与动作复现，具体动作待核。',
    }));
    data.parts=[{...data.parts[0],title:'镜头 S01',last:3,end:12}];
    const api=vi.fn(async(url:string)=>url===endpoint?data:{status:'idle'});
    vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText(/本机仅检测到镜头切换/);
    expect(screen.queryByRole('navigation',{name:'剧情段'})).toBeNull();
    expect(screen.queryByText(/具体动作待核/)).toBeNull();
    expect(screen.queryByRole('button',{name:'人物'})).toBeNull();
    expect(screen.queryByRole('button',{name:'逐句对白'})).toBeNull();
    expect(within(screen.getByRole('complementary',{name:'分镜列表'})).getAllByRole('button',{name:/选择镜头/})).toHaveLength(3);
    expect((screen.getByLabelText('S01 镜头提示词') as HTMLTextAreaElement).value).toBe('');
    const player=screen.getByLabelText('已生成的原速片段') as HTMLVideoElement;
    Object.defineProperty(player,'paused',{value:false});
    expect(button('上一镜').disabled).toBe(true);
    fireEvent.click(button('下一镜'));
    expect(player.currentTime).toBe(4);
    expect(button('定位 S02').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('单镜循环'));
    player.currentTime=6.03;
    fireEvent.timeUpdate(player);
    expect(player.currentTime).toBe(4);
    fireEvent.click(button('单镜循环'));
    player.currentTime=6.01;
    fireEvent.timeUpdate(player);
    expect(button('播放 S03 对应原片').getAttribute('aria-pressed')).toBe('true');
    expect(button('下一镜').disabled).toBe(true);
    fireEvent.click(button('定位 S01'));
    expect(player.currentTime).toBe(0);
    fireEvent.click(button('继续改编精修'));
    expect(screen.getByText(/不会重新识别原片画面/)).toBeTruthy();
    expect(api.mock.calls.filter(c=>c.length>1)).toHaveLength(0);
  });

  it('审校对照自动定位到拆分镜的原始画面，保持暂停',async()=>{
    const data=sample(3,'adapt');
    Object.assign(data.parts[0],{
      timeline:[{id:'01'},{id:'02a',sourceId:'02'}],
      directorReview:{baseVersion:2,checkedIds:['01','02a'],unreviewedIds:[],flags:[],
        changes:[{id:'02a',category:'光影',reason:'方向',before:'逆光',after:'侧光'}]},
    });
    window.history.replaceState(null,'','/script?view=delivery&tab=audit');
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    const api=vi.fn(async(url:string)=>url===endpoint?data:{status:'idle'});
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByRole('article',{name:'S02a 审校记录'});
    expect((screen.getByLabelText('已生成的原速片段') as HTMLVideoElement).currentTime).toBe(4);
    expect(play).not.toHaveBeenCalled();
    expect(api.mock.calls.filter(c=>c.length>1)).toHaveLength(0);
  });

  it('导演稿可直接打开原片分镜，跨段仍能看原片并按片段起点播放',async()=>{
    window.history.replaceState(null,'','/script?view=delivery&part=1&tab=shots');
    const api=vi.fn(async(url:string)=>url===endpoint?sample(2,'adapt'):{status:'idle'});
    vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByRole('article',{name:'S01 分镜记录'});
    fireEvent.click(button('单镜循环'));
    fireEvent.click(button('下一段'));
    expect(button('单镜循环').getAttribute('aria-pressed')).toBe('false');
    expect(button('分镜速览').getAttribute('aria-pressed')).toBe('true');
    expect(window.location.search).toContain('part=2');
    expect(window.location.search).toContain('tab=shots');
    fireEvent.click(button('播放 S03 对应原片'));
    expect((screen.getByLabelText('已生成的原速片段') as HTMLVideoElement).currentTime).toBe(0);
    fireEvent.click(button('提示词'));
    expect(window.location.search).not.toContain('tab=shots');
    expect(screen.getByDisplayValue('新导演稿')).toBeTruthy();
    expect(api.mock.calls.filter(c=>c.length>1)).toHaveLength(0);
  });

  it('直接展示分镜、人物和原片对白，跨镜对白不重列，切到下一段能查看续句并按原片时间定位',async()=>{
    window.history.replaceState(null,'','/script?view=delivery&tab=audit');
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    const api=vi.fn(async(url:string)=>url===endpoint?sample():{status:'idle'});
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    const first=within(await screen.findByRole('article',{name:'S01 分镜记录'}));
    expect(button('分镜速览').getAttribute('aria-pressed')).toBe('true');
    await waitFor(()=>expect(window.location.search).not.toContain('tab=audit'));
    expect(screen.queryByText('提示词')).toBeNull();
    expect(screen.queryByText('审校对照')).toBeNull();
    expect(screen.queryByLabelText('本段导演稿')).toBeNull();
    expect(first.getByText('他打开车门')).toBeTruthy();
    expect(first.getByText('逆光')).toBeTruthy();
    expect(first.getByText('你好，有人吗？').textContent).toContain('小何');
    expect(screen.getAllByText('你好，有人吗？')).toHaveLength(1);
    expect(screen.queryByText(/auto/)).toBeNull();
    const player=screen.getByLabelText('已生成的原速片段') as HTMLVideoElement;
    fireEvent.click(button('播放 S02 对应原片'));
    expect(player.currentTime).toBe(4);
    expect(play).toHaveBeenCalledOnce();
    fireEvent.click(button('第2段 进店'));
    expect(screen.getByText('（续）你好，有人吗？')).toBeTruthy();
    fireEvent.click(button('逐句对白'));
    expect(screen.getByDisplayValue('你好，有人吗？')).toBeTruthy();
    fireEvent.click(button('人物'));
    expect(screen.getByText('黑发')).toBeTruthy();
    fireEvent.click(button('镜头与切点'));
    expect(button('合并下一段').disabled).toBe(true);
    expect(api.mock.calls.filter(c=>c.length>1)).toHaveLength(0);
  });

  it('明示同意后才能按选定片段精修，无需重传原片，生成后显示新版导演稿，恢复旧版回到分镜',async()=>{
    let current=sample();
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint){
        if(body?.action==='restore')current=sample(3);
        return current;
      }
      if(body){current=sample(2,'adapt');return {status:'queued'};}
      return current.version===2?{status:'completed',version:1}:{status:'idle'};
    });
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText('分镜速览');
    fireEvent.click(button('第2段 进店'));
    fireEvent.click(button('继续改编精修'));
    expect(screen.getByText(/无需重传原片/)).toBeTruthy();
    expect(screen.queryByLabelText('编写方式')).toBeNull();
    expect((screen.getByLabelText('生成范围') as HTMLSelectElement).value).toBe('all');
    fireEvent.change(screen.getByLabelText('生成范围'),{target:{value:'part'}});
    expect(screen.queryByLabelText('导演稿模式')).toBeNull();
    expect(button('生成本段导演稿').disabled).toBe(true);
    expect(api.mock.calls.filter(([,body])=>body)).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成本段导演稿'));
    await screen.findByDisplayValue('新导演稿');
    expect(api.mock.calls.filter(([,body])=>body)).toEqual([[endpoint+'/director',{
      version:1,index:1,analysisModel:'gemini-auto',requestKey:expect.any(String),
      director:{strategy:'compose',brief:'',bindings:'',images:[]},
    }]]);
    vi.spyOn(window,'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByText('版本与进度 · V2'));
    fireEvent.change(screen.getByLabelText('历史版本'),{target:{value:'1'}});
    fireEvent.click(button('恢复'));
    await waitFor(()=>expect(button('分镜速览').getAttribute('aria-pressed')).toBe('true'));
    expect(screen.queryByLabelText('本段导演稿')).toBeNull();
  });

  it('从原片记录默认全片统筹，明确授权才改编对白且重新确认费用，断网恢复只读原任务',async()=>{
    const original=sample();
    original.parts.forEach(p=>Object.assign(p,{sourceOnly:true}));
    let writes=0,reads=0;
    const api=vi.fn(async(url:string,body?:any)=>{
      if(url===endpoint)return original;
      if(body){writes++;return {status:'queued'};}
      if(!writes)return {status:'idle'};
      if(!reads++)throw Error('网络断开');
      return {status:'running',quality:true,modelId:'gemini-auto',progressMessage:'全片统筹进行中'};
    });
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText('分镜速览');
    fireEvent.click(button('继续改编精修'));
    expect((screen.getByLabelText('导演稿模式') as HTMLSelectElement).value).toBe('quality');
    expect((screen.getByLabelText('精修模型') as HTMLSelectElement).value).toBe('gemini-auto');
    const dialogue=screen.getByRole('switch',{name:'允许改编对白'}) as HTMLInputElement;
    expect(dialogue.checked).toBe(false);
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'产品在结尾出现'}});
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('生成全片导演稿').disabled).toBe(false);
    fireEvent.click(dialogue);
    expect(button('生成全片导演稿').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成全片导演稿'));
    await screen.findByText(/网络断开/);
    await screen.findByText('全片统筹进行中',{}, {timeout:3500});
    expect(api.mock.calls.filter(([,body])=>body)).toEqual([[endpoint+'/director',{
      version:1,analysisModel:'gemini-auto',requestKey:expect.any(String),
      director:{brief:'产品在结尾出现',bindings:'',images:[],strategy:'compose',quality:true,adaptDialogue:true,auditAfter:true},
    }]]);
  });

  it('已人工确认的对白不参与改编，常规模式不追加高质量参数或费用',async()=>{
    const original=sample();
    original.parts.forEach(p=>Object.assign(p,{sourceOnly:true}));
    Object.assign(original.lines[0],{approved:true});
    const api=vi.fn(async(url:string,body?:any)=>url===endpoint?original:{status:body?'queued':'idle'});
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText('分镜速览');
    fireEvent.click(button('继续改编精修'));
    expect(screen.queryByRole('switch',{name:'允许改编对白'})).toBeNull();
    expect(screen.getByText(/原声台词未经手动确认/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('导演稿模式'),{target:{value:'standard'}});
    expect(button('生成全片导演稿').disabled).toBe(true);
    expect(screen.getByRole('switch',{name:'生成后自动审校'})).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('生成全片导演稿'));
    await waitFor(()=>expect(api.mock.calls.filter(([,body])=>body)).toEqual([[endpoint+'/director',{
      version:1,analysisModel:'gemini-auto',requestKey:expect.any(String),
      director:{brief:'',bindings:'',images:[],strategy:'compose'},
    }]]));
  });

  it('高质量结果展示统筹与未完成台词，保留整段导演稿和审校记录',async()=>{
    const adapted=sample(2,'adapt');
    Object.assign(adapted,{
      director:{quality:true,adaptDialogue:true,images:[]},
      directorPlan:{continuity:'进店前先下车，人物始终是小何。',scenes:['开门下车','走到门前'],dialogueChanges:0,unresolved:['L1']},
    });
    Object.assign(adapted.parts[0],{directorReview:{baseVersion:1,checkedIds:['01','02'],unreviewedIds:[],flags:[],changes:[]}});
    const api=vi.fn(async(url:string)=>url===endpoint?adapted:{status:'completed',quality:true,auditAfter:true,version:1});
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText('高质量导演稿 · 二次审校');
    fireEvent.click(screen.getByText(/全片统筹 · 2 段剧情/));
    expect(screen.getByText('进店前先下车，人物始终是小何。')).toBeTruthy();
    expect(screen.getByText(/以下台词保留原声，需核对/).textContent).toContain('L1');
    expect(screen.getByLabelText('本段导演稿')).toBeTruthy();
    expect(button('查看审校结果')).toBeTruthy();
    expect(api.mock.calls.filter(call=>call.length>1)).toHaveLength(0);
  });

  it('单段升级后其余原片记录仍可回看，切到混合范围时不把已有导演稿重新生成或审校拉片记录',async()=>{
    const mixed=sample(2,'adapt');
    Object.assign(mixed.parts[0],{sourceOnly:true});
    Object.assign(mixed.parts[1],{writing:{mode:'director',geminiIds:['03']}});
    const api=vi.fn(async(url:string)=>url===endpoint?mixed:{status:'idle'});
    render(<AutoDelivery id="solo" api={api as any} models={models}/>);
    await screen.findByText('分镜速览');
    fireEvent.click(button('继续改编精修'));
    expect(screen.queryByLabelText('编写方式')).toBeNull();
    fireEvent.change(screen.getByLabelText('生成范围'),{target:{value:'all'}});
    expect((screen.getByLabelText('编写方式') as HTMLSelectElement).value).toBe('remaining');
    expect(screen.queryByLabelText('导演稿模式')).toBeNull();
    expect(screen.queryByRole('option',{name:/二次审校/})).toBeNull();
    expect(screen.queryByRole('option',{name:/保留底稿/})).toBeNull();
    fireEvent.click(button('取消'));
    fireEvent.click(button('第2段 进店'));
    expect(screen.getByDisplayValue('新导演稿')).toBeTruthy();
    fireEvent.click(button('精修导演稿'));
    fireEvent.change(screen.getByLabelText('编写方式'),{target:{value:'audit'}});
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('生成范围'),{target:{value:'all'}});
    expect(screen.queryByRole('button',{name:'审校全片'})).toBeNull();
    expect(button('生成全片导演稿').disabled).toBe(true);
    expect(api.mock.calls.filter(call=>call.length>1)).toHaveLength(0);
  });
});
