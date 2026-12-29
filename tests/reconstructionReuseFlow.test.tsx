// @vitest-environment jsdom
import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VideoReconstructionApp } from '../client/src/reconstruction-demo/main';

const id = 'reuse-1';
const route = '/app/video-reconstruction/project/' + id;
const project = '/demo/projects/' + id;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('从资产制作直接复用已有画面', () => {
  it('逐镜报价和生成沿用已确认商品或原片，未制作的资产及首帧不会触发生图', async () => {
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    const product = {
      id: 'uploaded-photo', file: '/demo/media/uploaded-photo', confirmed: true, status: 'completed',
      input: { uploaded: true, assetKind: 'product', roleId: 'box' },
    };
    const plan = {
      title: '复用测试', workflow: 'adapt', duration: 10, delivery: true, deliveryVersion: 6,
      characters: [
        { id: 'box', name: '白盒', kind: 'product', appearance: '白底绿字' },
        { id: 'street', name: '街道', kind: 'scene', appearance: '黄昏的街道' },
      ],
      shots: [
        { id: '01', title: '产品展示', characters: ['box'], start: 0, end: 5, caption: '',
          framePrompt: '白色包装', videoPrompt: '微距向白色包装慢推' },
        { id: '02', title: '街景', characters: ['street'], start: 5, end: 10, caption: '',
          framePrompt: '傍晚街口', videoPrompt: '从路边平移至街口' },
      ],
    };
    const videos: Record<string, { id: string; file: string; confirmed: boolean; status: string; input: object }> = {};
    const snapshot = () => ({
      id, title: plan.title, plan, hasSource: true, source: project + '/source', style: 'original',
      analysis: null, film: null, cost: 0, taskCount: 1 + Object.keys(videos).length,
      assets: { role: { box: product }, frame: {}, video: videos },
      versions: { role: { box: [product] }, frame: {},
        video: Object.fromEntries(Object.entries(videos).map(([slot, video]) => [slot, [video]])) },
    });
    const reply = (data: unknown) => ({ ok: true, json: async () => structuredClone(data) });
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
      if (options.method === 'POST') {
        const body = JSON.parse(String(options.body));
        writes.push({ url, body });
        const match = url.match(/\/video\/(01|02)\/(quote|generate|confirm)$/);
        if (!match || !url.startsWith(project + '/')) throw Error('意外提交 ' + url);
        const [, slot, action] = match;
        if (action === 'quote') return reply({ cost: 0 });
        if (action === 'generate') {
          const taskId = 'video-' + slot;
          videos[slot] = { id: taskId, file: '/demo/media/' + taskId, confirmed: false, status: 'completed', input: body };
          return reply({ ...snapshot(), taskIds: [taskId] });
        }
        expect(body.taskId).toBe(videos[slot].id);
        videos[slot].confirmed = true;
        return reply(snapshot());
      }
      if (url === '/demo/analysis-configuration') return reply({ selected: { mode: 'mock' } });
      if (url === '/demo/projects') return reply([{ id, name: plan.title }]);
      if (url === '/demo/styles') return reply([{ id: 'original', name: '原片' }]);
      if (url === '/demo/generation-models') return reply({
        text: [], image: [], video: [{ id: 'kling-2-1', name: '模拟视频', real: false,
          counts: [1], defaultCount: 1, resolutions: ['720p'], allowedSeconds: [5, 10] }],
      });
      if (url === project) return reply(snapshot());
      throw Error('意外读取 ' + url);
    }));

    window.history.replaceState(null, '', route + '/characters');
    render(<BrowserRouter><VideoReconstructionApp/></BrowserRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /直接制作视频/ }));
    await waitFor(() => expect(window.location.pathname).toBe(route + '/videos'));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole('button',{name:'关联资产图 (1)'}));
    expect(screen.getAllByRole('button',{name:'生成视频'})).toHaveLength(1);
    expect(screen.getByRole('button',{name:'批量生成视频 · 1'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'全部 (2)'}));
    expect(screen.getByRole('button',{name:'批量生成视频 · 2'})).toBeTruthy();
    const expected = [
      { frameSource: 'asset', assetId: 'box', prompt: plan.shots[0].videoPrompt },
      { frameSource: 'original', prompt: plan.shots[1].videoPrompt },
    ];
    for (const [index, shot] of plan.shots.entries()) {
      const buttons = screen.getAllByRole('button', { name: '生成视频' });
      expect(buttons).toHaveLength(2 - index);
      expect((buttons[0] as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(buttons[0]);
      await waitFor(() => expect(videos[shot.id]?.confirmed).toBe(true), { timeout: 2500 });
      const endpoint = project + '/video/' + shot.id;
      const requests = writes.filter(w => w.url.startsWith(endpoint + '/'));
      expect(requests.map(w => w.url)).toEqual([endpoint + '/quote', endpoint + '/generate', endpoint + '/confirm']);
      for (const { body } of requests.slice(0, 2)) {
        expect(body).toMatchObject(expected[index]);
        if (shot.id === '02') expect(body.assetId).toBeUndefined();
      }
    }
    expect(writes).toHaveLength(6);
    expect(writes.some(w => /\/(role|frame)\//.test(w.url))).toBe(false);
  });
});
