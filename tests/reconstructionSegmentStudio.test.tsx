// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  SegmentStudio, canBatchSegment, type Segment, type SegmentStudioProps,
} from '../client/src/reconstruction-demo/SegmentStudio';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const disabled = (name: string | RegExp) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
const video = (id: string, confirmed = false) => ({ id, status: 'completed', file: '/demo/media/' + id, confirmed });
function fixture(): SegmentStudioProps {
  const first: Segment = {
    id: 'part-1', index: 0, title: '街头相遇', start: 0, end: 30, target: 30, shotIds: ['01', '02'],
    cueCount: 1, signature: 'one', prompt: '【街头相遇】\n@图片1 向前走，经过 @图片2。\n' + '逆光。'.repeat(400),
    references: [
      { id: 'b', kind: 'scene', name: '街角', appearance: '逆光', source: 'original', shotId: '02', shotIds: ['02'], number: 2 },
      { id: 'a', kind: 'person', name: '阿亮', appearance: '黑发', source: 'asset', taskId: 'actor', shotIds: ['01', '02'], number: 1 },
      { id: 'c', kind: 'prop', name: '路灯', appearance: '白色', source: 'original', shotId: '02', shotIds: ['02'], number: 2 },
      { id: 'd', kind: 'product', name: '水杯', appearance: '透明', source: 'text', shotIds: ['01'] },
    ],
  };
  return {
    projectId: 'demo', source: '/movie.mp4', parts: [first, { ...first, id: 'part-2', index: 1, title: '转身',
      start: 30, end: 45.2, target: 15, shotIds: ['03'], prompt: '向右转身。', references: [] }],
    active: 0, settings: <span>清晰度</span>, simulated: false, busy: false, modelNotice: '',
    onSelect: vi.fn(), onGenerate: vi.fn(), onBatch: vi.fn(), onConfirm: vi.fn(),
    onEdit: vi.fn(), onAssets: vi.fn(), onNext: vi.fn(),
  };
}

describe('SegmentStudio', () => {
  it('orders images by prompt number and links all assets sharing a frame', () => {
    const p = fixture();
    render(<SegmentStudio {...p}/>);
    const refs = within(screen.getByLabelText('关联参考图'));
    expect(refs.getAllByRole('presentation').length).toBe(2);
    expect(refs.getAllByRole('button').map(button => button.getAttribute('aria-label')))
      .toEqual(['@图片1 人物 阿亮', '@图片2 场景、道具 街角、路灯', '仅文字 商品 水杯']);
    expect(screen.getByLabelText('本段完整提示词').textContent).toBe(p.parts[0].prompt);
    click('@图片2');
    const details = within(screen.getByRole('dialog'));
    expect(details.getByRole('img').getAttribute('src')).toBe('/demo/projects/demo/original/02?frame=asset');
    expect(details.getByText('道具 · 路灯')).toBeTruthy();
    click('关闭');
    click('@图片1 人物 阿亮');
    expect(within(screen.getByRole('dialog')).getByRole('img').getAttribute('src')).toBe('/demo/media/actor');
    click('关闭');
    click('仅文字 商品 水杯');
    expect(within(screen.getByRole('dialog')).queryByRole('img')).toBeNull();
    expect(screen.getByText('透明')).toBeTruthy();
  });

  it('copies the full director prompt and dispatches one action for a whole segment', async () => {
    const p = fixture();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { rerender } = render(<SegmentStudio {...p}/>);
    click('复制');
    await waitFor(() => expect(screen.getByText('已复制')).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(p.parts[0].prompt);
    click('生成本段视频');
    expect(p.onGenerate).toHaveBeenCalledExactlyOnceWith('part-1');
    click('编辑资产');
    expect(p.onAssets).toHaveBeenCalledTimes(1);
    click(/转身/);
    expect(p.onSelect).toHaveBeenCalledWith(1);
    rerender(<SegmentStudio {...p} active={1}/>);
    click('修改导演稿');
    expect(p.onEdit).toHaveBeenCalledWith(1);
    expect(screen.getByLabelText('本段完整提示词').textContent).toBe('向右转身。');
    click('批量生成 · 2 段');
    expect(p.onBatch).toHaveBeenCalledTimes(1);
  });

  it('limits source playback, scrubbing and replay to the original segment', () => {
    const p = fixture();
    render(<SegmentStudio {...p} active={1}/>);
    const source = screen.getByLabelText('本段原片') as HTMLVideoElement;
    const pause = vi.spyOn(source, 'pause').mockImplementation(() => undefined);
    const play = vi.spyOn(source, 'play').mockResolvedValue(undefined);
    expect(source.getAttribute('src')).toBe('/movie.mp4#t=30,45.2');
    fireEvent.loadedMetadata(source);
    expect(source.currentTime).toBe(30);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '4.5' } });
    expect(source.currentTime).toBe(34.5);
    source.currentTime = 1;
    fireEvent.seeking(source);
    expect(source.currentTime).toBe(30);
    source.currentTime = 45.21;
    fireEvent.timeUpdate(source);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(source.currentTime).toBe(30);
    source.currentTime = 32;
    click('重播本段');
    expect(source.currentTime).toBe(30);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('skips submitted, unresolved, blocked and ready videos in batch mode', () => {
    const p = fixture();
    const base = p.parts[0];
    expect(canBatchSegment(base)).toBe(true);
    expect(canBatchSegment({ ...base, problem: '时长超限' })).toBe(false);
    expect(canBatchSegment({ ...base, prompt: '' })).toBe(false);
    for (const status of ['queued', 'running', 'result_error', 'needs_review', 'completed']) {
      expect(canBatchSegment({ ...base, versions: [{ id: 'task', status }] })).toBe(false);
    }
    expect(canBatchSegment({ ...base, asset: video('one') })).toBe(false);
    expect(canBatchSegment({ ...base, asset: video('two', true) })).toBe(false);
    expect(canBatchSegment({ ...base, asset: { ...video('old', true), outdated: true } })).toBe(true);
    const { rerender } = render(<SegmentStudio {...p} busy progress="准备下一段" simulated/>);
    expect(disabled('批量生成 · 2 段')).toBe(true);
    expect(disabled('生成本段视频')).toBe(true);
    expect(screen.getByText('准备下一段')).toBeTruthy();
    expect(screen.getByText('本地模拟')).toBeTruthy();
    p.parts[0].versions = [{ id: 'task', status: 'needs_review', error: '结果未知' }];
    rerender(<SegmentStudio {...p}/>);
    expect(disabled('等待核实')).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('结果未知');
    expect(disabled('批量生成 · 1 段')).toBe(false);
  });

  it('previews the latest candidate, switches to the original, and confirms only the inspected version', () => {
    const p = fixture();
    p.parts[0].versions = [video('one'), video('two')];
    const { rerender } = render(<SegmentStudio {...p}/>);
    expect(screen.getByLabelText('本段生成视频').getAttribute('src')).toBe('/demo/media/two');
    const change = (value: string) => fireEvent.change(screen.getByLabelText('预览版本'), { target: { value } });
    change('source');
    expect(screen.getByLabelText('本段原片')).toBeTruthy();
    click('查看待确认视频');
    change('one');
    click('确认采用此版');
    expect(p.onConfirm).toHaveBeenCalledExactlyOnceWith('part-1', 'one');
    p.parts[0].asset = video('one', true);
    p.parts[1].asset = video('three', true);
    rerender(<SegmentStudio {...p}/>);
    click('合成成片');
    expect(p.onNext).toHaveBeenCalledTimes(1);
  });

  it('shows stale video and model errors without leaving an enabled generation action', () => {
    const p = fixture();
    p.parts[0].asset = { ...video('old', true), outdated: true };
    p.parts[0].problem = '模型最多支持 15 秒';
    render(<SegmentStudio {...p}/>);
    expect(disabled('重新生成本段')).toBe(true);
    expect(screen.getByText(/旧版视频/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('模型最多支持 15 秒');
  });
});
