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
