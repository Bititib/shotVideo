// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { compose, importWork, inspect, mergePlans, split } from '../client/src/reconstruction-demo/deliveryEngine';
import { AutoImport } from '../client/src/reconstruction-demo/AutoDelivery';
import { Delivery } from '../client/src/reconstruction-demo/Delivery';

const batch = (n: number, offset = 0) => ({
  aspectRatio: '16:9', style: '水彩插画',
  shots: Array.from({ length: n }, (_, i) => ({
    title: '分镜' + i, start: offset + i * 2, end: offset + i * 2 + 2, caption: 'Line ' + i,
  })),
});
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

describe('segment delivery', () => {
  it('stages the original locally, requires consent and keeps an upload id across reconnects',()=>{
    const submit=vi.fn();
    vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:()=> 'blob:preview',revokeObjectURL:vi.fn()}));
    try {
      const {container}=render(<AutoImport models={[{id:'gemini-auto',name:'Gemini',real:true}]} busy={false} submit={submit}/>);
      const file=new File(['source'],'clip.mp4',{type:'video/mp4'});
      fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[file]}});
      const start=screen.getByRole('button',{name:'上传并开始拉片'});
      fireEvent.click(start);
      expect(submit).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(start);
      const [source,fields]=submit.mock.calls[0];
      expect(source).toBe(file);
      expect(fields).toMatchObject({analysisModel:'gemini-auto',automatic:'true'});
      expect(fields.operationId.length).toBeGreaterThan(15);
      fireEvent.click(start);
      expect(submit.mock.calls[1][1].operationId).toEqual(fields.operationId);
      fireEvent.change(container.querySelector('input[type=file]')!,{target:{files:[new File(['new'],'other.mp4',{type:'video/mp4'})]}});
      expect((start as HTMLButtonElement).disabled).toBe(true);
    }finally{vi.unstubAllGlobals();}
  });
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
