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
    stage:vi.fn(),launch:vi.fn(),productionReady:true});
  const source={id:'sample',title:'clip.mp4',source:'/demo/projects/sample/source'};
  const choose=(name:string)=>fireEvent.click(screen.getByRole('radio',{name}));
  const upload=(file:File)=>fireEvent.change(screen.getByLabelText('上传原片'),{target:{files:[file]}});
  const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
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

  it('一条已上传的原片切换三种流程、进入剧本再返回均不重传，提交前独立确认费用',()=>{
    const desk=props();
    const panel=(ready:boolean,script=false)=><div hidden={script}>
      <CreationDesk {...desk} source={ready?source:null}/>
    </div>;
    const {rerender}=render(panel(false));
    expect(button('开始拉片分析').disabled).toBe(true);
    upload(new File(['source'],'clip.mp4',{type:'video/mp4'}));
    rerender(panel(true));
    const player=screen.getByLabelText('原片预览');
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('开始拉片分析').disabled).toBe(false);
    choose('拉片改编精修');
    expect(button('开始改编精修').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'保留中文对白'}});
    rerender(panel(true,true));
    expect(screen.queryByRole('radiogroup',{name:'创作方式'})).toBeNull();
    rerender(panel(true));
    expect(screen.getByDisplayValue('保留中文对白')).toBeTruthy();
    expect(screen.getByLabelText('原片预览')).toBe(player);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('checkbox'));
    choose('全自动复刻');
    expect(button('开始全自动复刻').disabled).toBe(true);
    expect(screen.queryByLabelText('改编要求')).toBeNull();
    choose('仅拉片分析');
    expect(desk.stage).toHaveBeenCalledTimes(1);
    expect(desk.launch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('原片预览').getAttribute('src')).toBe(source.source);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch.mock.calls).toEqual([[{workflow:'analysis',analysisModel:'gemini-auto',language:'auto',goal:30,limit:60}]]);
    expect(desk.stage).toHaveBeenCalledTimes(1);
  });

  it('成片需具备素材生成条件，变更成片设置后重置费用确认，不提交其他流程的参考图或审校',()=>{
    const desk={...props(),embedded:true,source};
    const {rerender}=render(<CreationDesk {...desk} productionReady={false}/>);
    choose('拉片改编精修');
    fireEvent.change(screen.getByLabelText('改编要求'),{target:{value:'保留中文对白'}});
    fireEvent.click(screen.getByRole('switch'));
    choose('全自动复刻');
    expect(button('开始全自动复刻').disabled).toBe(true);
    rerender(<CreationDesk {...desk} productionNotice="模型 A"/>);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(button('开始全自动复刻').disabled).toBe(false);
    rerender(<CreationDesk {...desk} productionNotice="模型 B"/>);
    expect(button('开始全自动复刻').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始全自动复刻'));
    expect(desk.launch.mock.calls).toEqual([[{workflow:'replicate',analysisModel:'gemini-auto',language:'auto',goal:30,limit:60}]]);
    expect(desk.stage).not.toHaveBeenCalled();
  });

  it('原声语言和参考段长跨流程共用，导演稿上限仅用于改编，更换原片前不能沿用旧确认',()=>{
    const desk=props();
    const {rerender}=render(<CreationDesk {...desk} source={source} initialMode="adapt"/>);
    const control=screen.getByRole('button',{name:/智能分段.*每段约 30 秒/});
    expect(control.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    fireEvent.click(control);
    expect(screen.getByText(/不会删减或加速原片。时长上限只影响导演稿/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('原声语言'),{target:{value:'en'}});
    fireEvent.change(screen.getByLabelText('每段约多少秒'),{target:{value:'23'}});
    fireEvent.change(screen.getByLabelText('单段导演稿最长多少秒'),{target:{value:'15'}});
    fireEvent.click(control);
    expect(screen.getByText('每段约 23 秒')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始改编精修'));
    expect(desk.launch.mock.calls[0][0]).toMatchObject({workflow:'adapt',language:'en',goal:23,limit:15});
    choose('仅拉片分析');
    expect(screen.queryByLabelText('单段导演稿最长多少秒')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('更换原片'));
    expect(button('开始拉片分析').disabled).toBe(true);
    upload(new File(['new'],'other.mp4',{type:'video/mp4'}));
    rerender(<CreationDesk {...desk} source={{id:'next',title:'other.mp4',source:'/demo/projects/next/source'}}/>);
    expect(button('开始拉片分析').disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(button('开始拉片分析'));
    expect(desk.launch.mock.calls[1][0]).toMatchObject({workflow:'analysis',language:'en',goal:23,limit:60});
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
