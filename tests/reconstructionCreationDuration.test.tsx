// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AfterAnalysis } from '../client/src/reconstruction-demo/AfterAnalysis';

afterEach(cleanup);

const controls=<label>视频模型<select aria-label="分段视频模型"><option>Video</option></select></label>;
const resolutionPicker=<label>分辨率<select aria-label="分段视频分辨率"><option>720p</option></select></label>;
const timing={name:'Video',model:'video',resolution:'720p',label:'5 / 10 秒',seconds:[5,10],real:true,controls,resolutionPicker};
const props=()=>({
  project:{id:'sample',hasSource:true,plan:{
    characters:[
      {id:'hero',kind:'person' as const,name:'阿亮',appearance:'黑衣'},
      {id:'extra',kind:'person' as const,name:'路人',appearance:'白衣'},
      {id:'coffee',kind:'product' as const,name:'罐装咖啡',appearance:'银色易拉罐'},
      {id:'street',kind:'scene' as const,name:'街头',appearance:'阳光'},
      {id:'watch',kind:'prop' as const,name:'手表',appearance:'金色'},
    ],
    shots:[{id:'01',characters:['hero','watch','street']},{id:'02',characters:['hero','coffee']}],
  }},
  models:[{id:'gemini-auto',name:'Gemini',real:true},{id:'other',name:'另一模型',real:true}],
  version:1,disabled:false,allowDialogue:true,preview:false,videoTiming:timing,onStart:vi.fn(),
});
const choose=(name:string)=>fireEvent.click(screen.getByRole('radio',{name}));
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const advanced=()=>screen.getByRole('button',{name:/高级设置/});
const consent=()=>fireEvent.click(screen.getByRole('checkbox'));
const category=(name:string)=>fireEvent.click(screen.getByRole('button',{name:new RegExp('^'+name)}));
const replace=(name:string,to:string)=>{
  fireEvent.click(button('替换'+name));
  fireEvent.change(screen.getByLabelText('替换后的'+name),{target:{value:to}});
};

describe('先拉片，再按原片资产与视频模型编排整段导演稿',()=>{
  it.each([
    ['改编','开始改编精修','adapt'],
    ['复刻','开始全自动复刻','replicate'],
  ])('%s沿用分析时的模型，默认自动审校和保留对白，不重新提交原片', (mode,action,workflow)=>{
    const desk=props();
    render(<AfterAnalysis {...desk} analysisModel="other"/>);
    choose(mode);
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.getByRole('combobox',{name:'分段视频模型'})).toBeTruthy();
    expect(screen.queryByLabelText('分段视频分辨率')).toBeNull();
    expect(screen.queryByLabelText('导演稿模型')).toBeNull();
    expect(button(action).disabled).toBe(true);
    fireEvent.click(advanced());
    expect(screen.getByLabelText('分段视频分辨率')).toBeTruthy();
    expect((screen.getByLabelText('导演稿模型') as HTMLSelectElement).value).toBe('other');
    expect((screen.getByRole('switch',{name:'允许改编对白'}) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(advanced());
    consent();
    fireEvent.click(button(action));
    expect(desk.onStart).toHaveBeenCalledTimes(1);
    const body=desk.onStart.mock.calls[0][0];
    expect(body).toMatchObject({version:1,workflow,analysisModel:'other',
      production:{segment:true,video:'video',resolution:'720p'},
      director:{strategy:'compose',quality:true,auditAfter:true,brief:'',bindings:'',images:[]},
    });
    expect(body.director.adaptDialogue).toBeUndefined();
    expect(body.director.replacements).toBeUndefined();
    expect(body.file).toBeUndefined();
  });

  it('从已关联的原片资产选择人物和商品，按源 ID 绑定替换，场景道具仅展示',()=>{
    const desk=props();
    render(<AfterAnalysis {...desk}/>);
    expect(button('替换路人').disabled).toBe(true);
    expect(screen.getByRole('img',{name:'阿亮原片画面'}).getAttribute('src')).toBe('/demo/projects/sample/original/01');
    replace('阿亮','女店长');
    category('商品');
    replace('罐装咖啡','绿茶');
    category('场景');
    expect(screen.getByText('街头')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'替换街头'})).toBeNull();
    category('道具');
    expect(screen.getByText('手表')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'替换手表'})).toBeNull();
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'保留窗边光影'}});
    consent();
    fireEvent.click(button('开始改编精修'));
    const director=desk.onStart.mock.calls[0][0].director;
    expect(director).toMatchObject({quality:true,auditAfter:true,adaptDialogue:true,images:[]});
    expect(director.replacements).toEqual([
      {kind:'person',sourceRoleId:'hero',from:'阿亮',to:'女店长',tag:''},
      {kind:'product',sourceRoleId:'coffee',from:'罐装咖啡',to:'绿茶',tag:''},
    ]);
    for(const name of ['保留窗边光影','阿亮','女店长','罐装咖啡','绿茶'])expect(director.brief).toContain(name);
  });

  it('缺少新设定和图时阻止提交，取消替换后不残留绑定或对白权限',()=>{
    const desk=props();
    render(<AfterAnalysis {...desk}/>);
    fireEvent.click(button('替换阿亮'));
    expect(screen.getByRole('alert').textContent).toContain('填写新设定或添加参考图');
    expect(button('开始改编精修').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('替换后的阿亮'),{target:{value:'李亮'}});
    consent();
    fireEvent.click(button('取消替换阿亮'));
    expect(button('开始改编精修').disabled).toBe(true);
    consent();
    fireEvent.click(button('开始改编精修'));
    const director=desk.onStart.mock.calls[0][0].director;
    expect(director.replacements).toBeUndefined();
    expect(director.adaptDialogue).toBeUndefined();
    expect(director.brief).toBe('');
  });

  it('复刻沿用所选资产，尊重手动保留对白，不带改编要求，切回改编时保留已填表单',()=>{
    const desk=props();
    render(<AfterAnalysis {...desk}/>);
    replace('阿亮','李亮');
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'改成冬季'}});
    fireEvent.click(advanced());
    const toggle=screen.getByRole('switch',{name:'允许改编对白'}) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    consent();
    choose('复刻');
    expect(button('开始全自动复刻').disabled).toBe(true);
    expect(screen.queryByLabelText('改编要求')).toBeNull();
    expect(screen.getByDisplayValue('李亮')).toBeTruthy();
    consent();
    fireEvent.click(button('开始全自动复刻'));
    const director=desk.onStart.mock.calls[0][0].director;
    expect(director.replacements).toEqual([{kind:'person',sourceRoleId:'hero',from:'阿亮',to:'李亮',tag:''}]);
    expect(director.brief).not.toContain('改成冬季');
    expect(director.adaptDialogue).toBeUndefined();
    choose('改编');
    expect(screen.getByDisplayValue('改成冬季')).toBeTruthy();
  });

  it('变更视频规格或导演稿模型须重新确认费用，真实模型无有效时长时阻止提交',()=>{
    const desk=props();
    const {rerender}=render(<AfterAnalysis {...desk}/>);
    consent();
    expect(button('开始改编精修').disabled).toBe(false);
    const next={...timing,model:'other-video',resolution:'1080p',seconds:[8],label:'8 秒'};
    rerender(<AfterAnalysis {...desk} videoTiming={next}/>);
    expect(button('开始改编精修').disabled).toBe(true);
    consent();
    fireEvent.click(advanced());
    fireEvent.change(screen.getByLabelText('导演稿模型'),{target:{value:'other'}});
    expect(button('开始改编精修').disabled).toBe(true);
    consent();
    fireEvent.click(button('开始改编精修'));
    expect(desk.onStart.mock.calls[0][0]).toMatchObject({
      analysisModel:'other',production:{segment:true,video:'other-video',resolution:'1080p'},
    });
    rerender(<AfterAnalysis {...desk} videoTiming={{...timing,seconds:[]}}/>);
    expect(screen.getByRole('alert').textContent).toContain('画幅或分辨率');
    expect(button('开始改编精修').disabled).toBe(true);
    choose('复刻');
    expect(button('开始全自动复刻').disabled).toBe(true);
  });

  it('本地预览可调整已有资产和创作方式，变更后清除预览，绝不提交模型',()=>{
    const desk=props();
    render(<AfterAnalysis {...desk} preview/>);
    category('商品');
    replace('罐装咖啡','红茶');
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(button('预览创作方案'));
    expect(screen.getByText(/罐装咖啡 → 红茶/)).toBeTruthy();
    expect(screen.getByText(/未运行模型/)).toBeTruthy();
    choose('复刻');
    expect(screen.queryByText(/罐装咖啡 → 红茶/)).toBeNull();
    fireEvent.click(button('预览创作方案'));
    expect(screen.getByText(/罐装咖啡 → 红茶/)).toBeTruthy();
    expect(desk.onStart).not.toHaveBeenCalled();
  });
});
