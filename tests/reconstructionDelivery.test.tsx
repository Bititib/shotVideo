// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { compose, importWork, inspect, mergePlans, split } from '../client/src/reconstruction-demo/deliveryEngine';
import { CreationDesk } from '../client/src/reconstruction-demo/CreationDesk';
import { Delivery } from '../client/src/reconstruction-demo/Delivery';

const batch = (n: number, offset = 0) => ({
  aspectRatio: '16:9', style: '水彩插画',
  shots: Array.from({ length: n }, (_, i) => ({
    title: '分镜' + i, start: offset + i * 2, end: offset + i * 2 + 2, caption: 'Line ' + i,
  })),
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

describe('视频创作工作台',()=>{
  const props=()=>({models:[{id:'gemini-auto',name:'Gemini',real:true}],busy:'',embedded:false,
    stage:vi.fn(),launch:vi.fn()});
  const source={id:'sample',title:'clip.mp4',source:'/demo/projects/sample/source'};
  const upload=(file:File)=>fireEvent.change(screen.getByLabelText('上传原片'),{target:{files:[file]}});
  const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
  const settings=()=>screen.getByRole('button',{name:/高级设置/});
  it('已有分析的预览直接链接到结果，隐藏更换原片、上传和启动任务入口',()=>{
    const desk=props();
    const models=[{...desk.models[0],billingType:'preview-only',previewSourceId:source.id,previewProjectId:'saved-analysis'}];
    const {rerender}=render(<CreationDesk {...desk} models={models} source={source}/>);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button',{name:'更换原片'})).toBeNull();
    expect(screen.queryByRole('button',{name:'开始拉片分析'})).toBeNull();
    expect(screen.queryByLabelText('上传原片')).toBeNull();
    expect(screen.getByRole('link',{name:'查看已有拉片结果'}).getAttribute('href'))
      .toBe('/app/video-reconstruction/project/saved-analysis/script?view=delivery');
    rerender(<CreationDesk {...desk} models={[{...models[0],previewProjectId:undefined}]} source={source}/>);
    expect(button('查看已有拉片结果').disabled).toBe(true);
    fireEvent.click(button('查看已有拉片结果'));
    expect(desk.launch).not.toHaveBeenCalled();
    expect(desk.stage).not.toHaveBeenCalled();
  });

  it('上传中禁用启动，同一文件在上传中断后沿用操作编号，更换文件则使用新编号',()=>{
    const desk=props();
    const {rerender}=render(<CreationDesk {...desk}/>);
    const file=new File(['source'],'clip.mp4',{type:'video/mp4'});
    upload(file);
    const [input]=desk.stage.mock.calls[0];
    expect(input.file).toBe(file);
    expect(input.kind).toBe('file');
    expect(input.operationId.length).toBeGreaterThan(15);
    rerender(<CreationDesk {...desk} busy="正在上传原片 36%"/>);
    expect(button('正在上传原片 36%').disabled).toBe(true);
    rerender(<CreationDesk {...desk} error="连接中断"/>);
    expect(desk.stage).toHaveBeenCalledTimes(1);
    fireEvent.click(button('重试上传'));
    expect(desk.stage.mock.calls[1][0].operationId).toEqual(input.operationId);
    upload(new File(['new'],'other.mp4',{type:'video/mp4'}));
    expect(desk.stage.mock.calls[2][0].operationId).not.toEqual(input.operationId);
    expect(desk.launch).not.toHaveBeenCalled();
  });

  it('上传后只显示拉片入口，展开高级设置也没有复刻、改编或资产生成参数',()=>{
    const desk=props();
    const {rerender}=render(<CreationDesk {...desk}/>);
    expect(button('开始拉片分析').disabled).toBe(true);
    upload(new File(['source'],'clip.mp4',{type:'video/mp4'}));
    rerender(<CreationDesk {...desk} source={source}/>);
    expect(screen.getByLabelText('原片预览',{selector:'video'}).getAttribute('src')).toBe(source.source);
    expect(screen.getByRole('heading',{name:'拉片分析'})).toBeTruthy();
    expect(screen.getByText(/识别人物、场景、商品和道具/)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(button('开始拉片分析').disabled).toBe(true);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(settings());
    expect(screen.queryByLabelText('改编要求')).toBeNull();
    expect(screen.queryByRole('button',{name:/替换人物|替换商品/})).toBeNull();
    expect(screen.queryByLabelText(/视频模型/)).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
    expect((screen.getByLabelText('分析深度') as HTMLSelectElement).value).toBe('standard');
    expect(desk.launch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch.mock.calls).toEqual([[{workflow:'analysis',analysisModel:'gemini-auto',language:'auto',goal:30,limit:60,depth:'standard'}]]);
    expect(desk.stage).toHaveBeenCalledTimes(1);
  });

  it('切换本机检测后不承诺识别资产，不要求付费或携带创作参数',()=>{
    const desk=props();
    render(<CreationDesk {...desk} source={source}/>);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(settings());
    fireEvent.change(screen.getByLabelText('分析模型'),{target:{value:'mock-local'}});
    expect(screen.getByText(/本机检测不识别人物和剧情/)).toBeTruthy();
    expect(screen.queryByLabelText('分析深度')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch.mock.calls).toEqual([[{workflow:'analysis',analysisModel:'mock-local',language:'auto',goal:30,limit:60}]]);
    fireEvent.change(screen.getByLabelText('分析模型'),{target:{value:'gemini-auto'}});
    expect(button('开始拉片分析').disabled).toBe(true);
    expect(desk.stage).not.toHaveBeenCalled();
  });

  it('调整原声语言或参考段长、更换原片后均需重新确认费用，不允许无效时长',()=>{
    const desk=props();
    const {rerender}=render(<CreationDesk {...desk} source={source}/>);
    const control=settings();
    expect(control.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(control);
    expect((screen.getByRole('spinbutton',{name:'每段约多少秒'}) as HTMLInputElement).value).toBe('30');
    fireEvent.change(screen.getByLabelText('原声语言'),{target:{value:'en'}});
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    for(const value of ['0','601','2.5','']){
      fireEvent.change(screen.getByLabelText('每段约多少秒'),{target:{value}});
      expect(screen.getByRole('alert').textContent).toContain('1 到 600 秒');
      expect(button('开始拉片分析').disabled).toBe(true);
    }
    fireEvent.change(screen.getByLabelText('每段约多少秒'),{target:{value:'23'}});
    fireEvent.click(control);
    expect(control.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('更换原片'));
    expect(button('开始拉片分析').disabled).toBe(true);
    upload(new File(['new'],'other.mp4',{type:'video/mp4'}));
    rerender(<CreationDesk {...desk} source={{id:'next',title:'other.mp4',source:'/demo/projects/next/source'}}/>);
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch.mock.calls).toEqual([[{workflow:'analysis',analysisModel:'gemini-auto',language:'en',goal:23,limit:60,depth:'standard'}]]);
    expect(desk.stage).toHaveBeenCalledTimes(1);
  });
});

describe('segment delivery', () => {
  it('joins relative and absolute batches, keeps every shot and only retimes the script', () => {
    const plan = mergePlans([batch(80), batch(66)]);
    expect(mergePlans([batch(80), batch(66, 160)])).toEqual(plan);
    const work = split(plan, 30, '16,27,36,48,56,65,72,78,95,108,123,135,146');
    expect(work.parts).toHaveLength(13);
    expect(work.parts.every(p => !inspect(p).errors.length)).toBe(true);
    const p = compose(plan, { ...work.parts[2], target: 34 }, 2);
    expect(p).toMatchObject({ start: 54, end: 72, target: 34 });
    expect(p.text).toContain('16:9，水彩插画');
    expect(p.text).toContain('–34｜S36');
    const saved = importWork([{ format: 'segment-project-v1', ...work }], 292);
    expect(saved.parts.map(p => p.lines)).toEqual(work.parts.map(p => p.lines));
    expect(() => importWork([{ format: 'segment-project-v1', ...work }], 45)).toThrow(/时长/);
    expect(() => split(plan, 30, '16,12')).toThrow(/递增/);
    expect(() => mergePlans([batch(2), batch(3, 6)])).toThrow(/连续/);
    expect(() => compose(plan, { ...p, target: 0.02 }, 2)).toThrow(/一帧/);
    expect(inspect({ ...p, text: p.text.replace('0–', '1–') }).errors).toContain('S28 时间不连续');
  });
  it('loads standalone progress without a shot table and keeps the original lock', () => {
    const [original] = split(mergePlans([batch(1)])).parts;
    const legacy = { format: 'segment-project-v1', parts: [
      { ...original, end: 2.0333333333333, text: original.text.replace('Line 0', 'Edited line') },
    ] };
    const work = importWork([legacy], 2.033);
    expect(work.plan).toBeNull();
    expect(work.parts[0].lines).toEqual(['Line 0']);
    expect(inspect(work.parts[0]).errors.join()).toContain('锁定文案');
  });
  it('guards edited dialogue, restores per-project drafts and preserves a draft on a changed shot list', () => {
    const props = { input: batch(17), projectId: 'a', duration: 34, source: '' };
    const mount = () => render(<Delivery {...props} />);
    const original = mount();
    expect(screen.queryByText('下载原片 MP4')).toBeNull();
    const editor = () => screen.getByLabelText('本段提示词') as HTMLTextAreaElement;
    const changed = editor().value.replace('Line 0', 'edited');
    fireEvent.change(editor(), { target: { value: changed } });
    expect((screen.getByText('导出 TXT') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('全部 TXT 打包') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('分镜15'));
    expect(editor().value).toContain('Line 15');
    fireEvent.click(screen.getByText('分镜0'));
    original.unmount();
    const second = render(<Delivery {...props} projectId="b" />);
    expect(editor().value).not.toBe(changed);
    second.unmount();
    const restored = mount();
    expect(editor().value).toBe(changed);
    restored.rerender(<Delivery {...props} input={batch(16)} />);
    expect(screen.getByText('按最新分镜重建')).toBeTruthy();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByText('按最新分镜重建'));
    expect(editor().value).toBe(changed);
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByText('恢复本段原稿'));
    expect((screen.getByText('导出 TXT') as HTMLButtonElement).disabled).toBe(false);
  });
});
