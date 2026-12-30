// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CreationDesk } from '../client/src/reconstruction-demo/CreationDesk';

afterEach(cleanup);

const controls=<label>视频模型<select aria-label="分段视频模型"><option>Video</option></select></label>;
const resolution=<label>分辨率<select aria-label="分段视频分辨率"><option>1080p</option></select></label>;
const timing={label:'5 / 10 秒',seconds:[10,5,5],real:true,controls,resolution};
const props=()=>({
  models:[{id:'gemini-auto',name:'Gemini',real:true},{id:'other',name:'另一模型',real:true}],
  busy:'',embedded:true,stage:vi.fn(),launch:vi.fn(),segmented:true,productionReady:true,
  production:<label>画面风格<select><option>写实</option></select></label>,videoTiming:timing,
  source:{id:'sample',title:'clip.mp4',source:'/demo/projects/sample/source'},
});
const choose=(name:string)=>fireEvent.click(screen.getByRole('radio',{name}));
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const advanced=()=>screen.getByRole('button',{name:/高级设置/});
const target=()=>screen.getByRole('combobox',{name:'导演稿每段目标时长'}) as HTMLSelectElement;
const consent=()=>fireEvent.click(screen.getByRole('checkbox'));

describe('根据选中模型编排整段导演稿',()=>{
  it.each([['adapt','开始改编精修'],['replicate','开始全自动复刻']] as const)(
    '%s 保持高级设置收起时自动选用最大可用时长并开启全片统筹和审校', (mode,action)=>{
      const desk=props();
      render(<CreationDesk {...desk} initialMode={mode}/>);
      expect(advanced().getAttribute('aria-expanded')).toBe('false');
      expect(screen.getByRole('combobox',{name:'分段视频模型'})).toBeTruthy();
      expect(screen.queryByRole('spinbutton')).toBeNull();
      expect(screen.queryByRole('switch')).toBeNull();
      consent();
      fireEvent.click(button(action));
      expect(desk.launch).toHaveBeenCalledTimes(1);
      const submitted=desk.launch.mock.calls[0][0];
      expect(submitted).toMatchObject({workflow:mode,goal:10,limit:10,language:'auto',analysisModel:'gemini-auto'});
      const director=JSON.parse(submitted.director);
      expect(director).toMatchObject({quality:true,auditAfter:true,strategy:'compose'});
      expect(director.adaptDialogue).toBeFalsy();
      expect(desk.stage).not.toHaveBeenCalled();
    });

  it('仅拉片不请求导演稿，切换改编可选时长且沿用实际分析模型，不重传原片',()=>{
    const desk=props();
    render(<CreationDesk {...desk}/>);
    expect(screen.getByText(/不生成导演稿或视频/)).toBeTruthy();
    expect(screen.queryByLabelText('分段视频模型')).toBeNull();
    expect(screen.queryByRole('combobox',{name:'分析模型'})).toBeNull();
    expect(screen.queryByRole('combobox',{name:'原声语言'})).toBeNull();
    expect(advanced().getAttribute('aria-expanded')).toBe('false');
    consent();
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch).toHaveBeenCalledWith(expect.objectContaining({workflow:'analysis',goal:30,limit:60}));
    expect(desk.launch.mock.calls[0][0].director).toBeUndefined();
    choose('拉片改编精修');
    expect(screen.getByRole('combobox',{name:'分段视频模型'})).toBeTruthy();
    expect(screen.queryByRole('combobox',{name:'分段视频分辨率'})).toBeNull();
    expect(screen.queryByRole('combobox',{name:'导演稿每段目标时长'})).toBeNull();
    expect(screen.queryByRole('combobox',{name:'导演稿模式'})).toBeNull();
    expect(screen.queryByRole('switch',{name:'允许改编对白'})).toBeNull();
    expect(screen.getByText(/5 \/ 10 秒/)).toBeTruthy();
    fireEvent.click(advanced());
    expect(advanced().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('combobox',{name:'分段视频分辨率'})).toBeTruthy();
    expect(screen.getByText(/单段最长 10 秒/)).toBeTruthy();
    const analysis=screen.getByRole('combobox',{name:'分析模型'}) as HTMLSelectElement;
    expect(analysis.selectedOptions[0].textContent).toContain('Gemini');
    expect(screen.getByText(/Gemini 将用于音画分析和整段导演稿编写/)).toBeTruthy();
    expect(screen.queryByLabelText('单段导演稿最长多少秒')).toBeNull();
    expect(Array.from(target().options,o=>o.value)).toEqual(['5','10']);
    expect(target().value).toBe('10');
    fireEvent.change(analysis,{target:{value:'other'}});
    expect(analysis.selectedOptions[0].textContent).toContain('另一模型');
    expect(screen.getByText(/另一模型 将用于音画分析和整段导演稿编写/)).toBeTruthy();
    consent();
    fireEvent.change(target(),{target:{value:'5'}});
    expect(button('开始改编精修').disabled).toBe(true);
    consent();
    fireEvent.click(button('开始改编精修'));
    expect(desk.launch).toHaveBeenLastCalledWith(expect.objectContaining({
      workflow:'adapt',analysisModel:'other',goal:5,limit:10,
    }));
    expect(desk.stage).not.toHaveBeenCalled();
  });

  it('全自动不重复渲染制作控件，规格变化自动切到固定时长并再次确认',()=>{
    const desk=props();
    const {rerender}=render(<CreationDesk {...desk} initialMode="replicate"/>);
    expect(screen.getAllByLabelText('分段视频模型')).toHaveLength(1);
    expect(screen.getByRole('combobox',{name:'分段视频模型'})).toBeTruthy();
    expect(screen.queryByRole('combobox',{name:'画面风格'})).toBeNull();
    expect(screen.queryByRole('combobox',{name:'分段视频分辨率'})).toBeNull();
    fireEvent.click(advanced());
    expect(screen.getByRole('combobox',{name:'画面风格'})).toBeTruthy();
    expect(screen.getByRole('combobox',{name:'分段视频分辨率'})).toBeTruthy();
    fireEvent.change(target(),{target:{value:'5'}});
    consent();
    expect(button('开始全自动复刻').disabled).toBe(false);
    rerender(<CreationDesk {...desk} videoTiming={{...timing,label:'8 秒',seconds:[8]}}/>);
    expect(target().disabled).toBe(true);
    expect(target().value).toBe('8');
    expect(button('开始全自动复刻').disabled).toBe(true);
    consent();
    fireEvent.click(button('开始全自动复刻'));
    expect(desk.launch).toHaveBeenCalledWith(expect.objectContaining({workflow:'replicate',goal:8,limit:8}));
    expect(JSON.parse(desk.launch.mock.calls[0][0].director)).toMatchObject({quality:true,strategy:'compose',auditAfter:true});
  });

  it('真实模型无合法时长时禁用改编和复刻，仍可仅分析',()=>{
    const desk=props();
    render(<CreationDesk {...desk} initialMode="adapt"
      videoTiming={{...timing,label:'当前规格无可用时长',seconds:[]}}/>);
    expect(screen.getByRole('alert').textContent).toContain('没有可用时长');
    expect(button('开始改编精修').disabled).toBe(true);
    choose('全自动复刻');
    expect(button('开始全自动复刻').disabled).toBe(true);
    choose('仅拉片分析');
    consent();
    expect(button('开始拉片分析').disabled).toBe(false);
    expect(desk.launch).not.toHaveBeenCalled();
  });

  it('本地预演不虚构视频模型档位，保留自定义分段',()=>{
    const desk=props();
    render(<CreationDesk {...desk} initialMode="adapt"
      videoTiming={{...timing,real:false,seconds:[],label:'原稿时长 · 本地预演'}}/>);
    expect(screen.getByText(/本地预演/)).toBeTruthy();
    expect(screen.queryByLabelText('导演稿每段目标时长')).toBeNull();
    fireEvent.click(advanced());
    fireEvent.change(screen.getByLabelText('每段约多少秒'),{target:{value:'17'}});
    consent();
    fireEvent.click(button('开始改编精修'));
    expect(desk.launch).toHaveBeenCalledWith(expect.objectContaining({workflow:'adapt',goal:17,limit:60}));
  });
});
