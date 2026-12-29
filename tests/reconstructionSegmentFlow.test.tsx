// @vitest-environment jsdom
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VideoReconstructionApp } from '../client/src/reconstruction-demo/main';

const id = 'segment-workflow';
const route = '/app/video-reconstruction/project/' + id;
const project = '/demo/projects/' + id;
const clip = (id: string, input: object, confirmed = false) =>
  ({ id, status: 'completed', file: '/demo/media/' + id, input, confirmed });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function openProject({ firstDone = false, paid = false } = {}) {
  const writes: { url: string; body: Record<string, unknown> }[] = [];
  const product = clip('uploaded', { uploaded: true, assetKind: 'product', roleId: 'box' }, true);
  const characters = [
    { id: 'actor', name: '阿亮', kind: 'person', appearance: '深色风衣' },
    { id: 'street', name: '街角', kind: 'scene', appearance: '黄昏' },
    { id: 'box', name: '礼盒', kind: 'product', appearance: '绿色包装' },
    { id: 'umbrella', name: '雨伞', kind: 'prop', appearance: '透明' },
  ];
  const shots = [['actor', 'street'], ['box', 'umbrella'], ['street'], ['umbrella']].map((roles, i) => ({
    id: '0' + (i + 1), title: '原片镜头 ' + (i + 1), characters: roles,
    start: i * 5, end: (i + 1) * 5, caption: '', framePrompt: '原片首帧', videoPrompt: '单镜旧稿',
  }));
  const plan = { title: '剧情分段测试', workflow: 'adapt', duration: 20, delivery: true, deliveryVersion: 6, characters, shots };
  const segments = [
    {
      id: 'part-01', index: 0, title: '街头相遇', start: 0, end: 10, target: 10,
      shotIds: ['01', '02'], cueCount: 2, signature: 'signature-first',
      prompt: '【精修】@图片1 走到 @图片2，拿起 @图片3 礼盒，收起透明雨伞。',
      references: [
        { ...characters[0], source: 'original', shotId: '01', number: 1, shotIds: ['01'] },
        { ...characters[1], source: 'original', shotId: '02', number: 2, shotIds: ['01'] },
        { ...characters[2], source: 'asset', taskId: product.id, number: 3, shotIds: ['02'] },
        { ...characters[3], source: 'text', shotIds: ['02'] },
      ],
    },
    {
      id: 'part-02', index: 1, title: '雨后', start: 10, end: 20, target: 10,
      shotIds: ['03', '04'], cueCount: 2, signature: 'signature-second',
      prompt: '【精修】黄昏街角的雨停了，透明雨伞靠在墙边。',
      references: [
        { ...characters[1], source: 'text', shotIds: ['03'] },
        { ...characters[3], source: 'text', shotIds: ['04'] },
      ],
    },
  ];
  const videos: Record<string, ReturnType<typeof clip>> = {};
  if (firstDone) videos['part-01'] = clip('prior-video', { segment: true, signature: segments[0].signature }, true);
  let film: ReturnType<typeof clip> | null = null;
  const snapshot = () => ({
    id, title: plan.title, plan, segments, hasSource: true, source: project + '/source', style: 'original',
    analysis: null, film, audioMode: 'original', aspectRatio: '9:16', cost: 0, taskCount: 1 + Object.keys(videos).length,
    assets: { role: { box: product }, frame: {}, video: videos },
    versions: { role: { box: [product] }, frame: {},
      video: Object.fromEntries(Object.entries(videos).map(([slot, video]) => [slot, [video]])) },
  });
  const model = paid ? {
    id: 'paid-test', name: '测试模型', real: true, resolutions: ['720p'],
    segmentLimits: { duration: { mode: 'options', values: [10], max: 10 }, maxImages: 8, minImages: 0 },
  } : { id: 'local-segment-preview', name: '分段预演', real: false, resolutions: ['原片'] };
  const reply = (data: unknown) => ({ ok: true, json: async () => structuredClone(data) });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(String(options.body));
      writes.push({ url, body });
      if (url === project + '/film/main/generate') {
        if (!segments.every(part => videos[part.id]?.confirmed)) throw Error('尚未确认所有剧情视频');
        film = clip('film', body);
        return reply(snapshot());
      }
      const match = url.match(/\/video\/(part-01|part-02)\/(quote|generate|confirm)$/);
      if (!match || !url.startsWith(project + '/')) throw Error('意外提交 ' + url);
      const [, slot, action] = match;
      if (action === 'quote') return reply({ cost: paid ? 2 : 0, input: { real: paid, duration: 10 } });
      if (action === 'generate') {
        videos[slot] = clip('video-' + slot, body);
        return reply({ ...snapshot(), taskIds: [videos[slot].id] });
      }
      if (body.taskId !== videos[slot].id) throw Error('确认了其他视频');
      videos[slot].confirmed = true;
      return reply(snapshot());
    }
    if (url === '/demo/analysis-configuration') return reply({ selected: { mode: 'mock' } });
    if (url === '/demo/projects') return reply([{ id, name: plan.title }]);
    if (url === '/demo/styles') return reply([{ id: 'original', name: '原片' }]);
    if (url === '/demo/generation-models') return reply({ text: [], image: [], video: [], segments: [model] });
    if (url === project) return reply(snapshot());
    throw Error('意外读取 ' + url);
  }));
  window.history.replaceState(null, '', route + '/characters');
  render(<BrowserRouter><VideoReconstructionApp/></BrowserRouter>);
  return { writes, segments, confirm, model, videos };
}

describe('按剧情制作视频', () => {
  it('资产直接进入分段视频，每段仅提交一次；所有段确认后仅提交分段合成', async () => {
    const { writes, segments, model, confirm } = openProject();
    fireEvent.click(await screen.findByRole('button', { name: '制作分段视频' }));
    const studio = within(await screen.findByRole('region', { name: '按剧情分段生成视频' }));
    expect(window.location.pathname).toBe(route + '/videos');
    expect(writes).toEqual([]);
    expect(studio.getByLabelText('本段完整提示词').textContent).toBe(segments[0].prompt);
    expect(studio.getByRole('button', { name: '@图片3 商品 礼盒' })).toBeTruthy();
    fireEvent.click(studio.getByRole('button', { name: /雨后/ }));
    expect(studio.getByLabelText('本段完整提示词').textContent).toBe(segments[1].prompt);
    expect(studio.getByRole('button', { name: '仅文字 道具 雨伞' })).toBeTruthy();
    fireEvent.click(studio.getByRole('button', { name: '批量生成 · 2 段' }));
    const next = await studio.findByRole('button', { name: '合成成片' }, { timeout: 3000 });
    expect(writes).toHaveLength(6);
    expect(confirm).not.toHaveBeenCalled();
    for (const part of segments) {
      const url = project + '/video/' + part.id;
      const requests = writes.filter(write => write.url.startsWith(url + '/'));
      expect(requests.map(write => write.url)).toEqual([url + '/quote', url + '/generate', url + '/confirm']);
      for (const { body } of requests.slice(0, 2)) {
        expect(body).toMatchObject({ segment: true, signature: part.signature, count: 1, model: model.id });
        expect(body).not.toHaveProperty('frameSource');
        expect(body).not.toHaveProperty('prompt');
      }
      expect(requests[1].body.requestKey).toBeTruthy();
    }
    fireEvent.click(next);
    const compose = await screen.findByRole('button', { name: '合成最终成片' });
    expect(window.location.pathname).toBe(route + '/film');
    expect(writes).toHaveLength(6);
    fireEvent.click(compose);
    await screen.findByRole('region', { name: '成片预览' }, { timeout: 2500 });
    expect(writes).toHaveLength(7);
    expect(writes[6]).toMatchObject({ url: project + '/film/main/generate', body: { segment: true, audioMode: 'original' } });
  });

  it('按段自动出片跳过已确认的段，纯文字段无需补图，最后按段合成', async () => {
    const { writes, videos } = openProject({ firstDone: true });
    fireEvent.click(await screen.findByRole('button', { name: '按段自动出片' }));
    await screen.findByRole('region', { name: '成片预览' }, { timeout: 3500 });
    expect(window.location.pathname).toBe(route + '/film');
    expect(videos['part-01'].id).toBe('prior-video');
    expect(writes.map(write => write.url)).toEqual([
      project + '/video/part-02/quote', project + '/video/part-02/generate',
      project + '/video/part-02/confirm', project + '/film/main/generate',
    ]);
    expect(writes[3].body.segment).toBe(true);
  });

  it('计费模型先按段报价，取消后不生成图片或视频', async () => {
    const { writes, confirm } = openProject({ paid: true });
    fireEvent.click(await screen.findByRole('button', { name: '制作分段视频' }));
    fireEvent.click(await screen.findByRole('button', { name: '批量生成 · 2 段' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('¥4'));
    expect(writes.map(write => write.url)).toEqual([project + '/video/part-01/quote', project + '/video/part-02/quote']);
  });
});
