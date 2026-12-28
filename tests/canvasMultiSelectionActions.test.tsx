// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import JSZip from 'jszip';
import MultiSelectionActions, { arrangeSelection, downloadSelection } from '../client/src/canvas/MultiSelectionActions';
import { newDocument, newNode, newSection, nodesInSection, type CanvasNode } from '../client/src/canvas/model';
import { arrangeSection } from '../client/src/canvas/selectionLayout';

const story = { ...newNode('text', { x: 150, y: 100 }, '原始人物名\n@图片1'), title: '分镜' };
const picture = { ...newNode('image', { x: 430, y: 500 }), title: '图.jpg', src: '/api/media/one' };
const clip = { ...newNode('video', { x: 600, y: 600 }), title: '视频', src: 'https://media.invalid/raw.mp4' };
const voice = { ...newNode('audio', { x: 1150, y: 340 }), title: '人声', src: 'data:audio/mpeg;base64,AQID' };
const blank = newNode('image', { x: 310, y: 900 });

const saved: Blob[] = [];
const names: string[] = [];
beforeEach(() => {
  localStorage.setItem('token', 'signed-in-test');
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL(blob: Blob) { saved.push(blob); return 'blob:test'; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) {
    names.push(this.download);
  });
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request'); }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  saved.length = names.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function actions(selection: CanvasNode[], grouped = false) {
  const callbacks = { onGroup: vi.fn(), onUngroup: vi.fn(), onLayout: vi.fn(), onNotice: vi.fn() };
  render(<MultiSelectionActions selection={selection} grouped={grouped} {...callbacks} above={false}/>);
  return callbacks;
}
const button = (name: string) => screen.getByRole('button', { name });
const readSaved = async () => {
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const file = new FileReader();
    file.onload = () => resolve(file.result as ArrayBuffer);
    file.onerror = () => reject(file.error);
    file.readAsArrayBuffer(saved[0]);
  });
  return new Uint8Array(bytes);
};

it('exposes direct grouping, layout and download actions and isolates the layout menu from the stage', () => {
  const { onGroup, onLayout } = actions([story, picture]);
  const onKey = vi.fn();
  window.addEventListener('keydown', onKey);
  try {
    fireEvent.click(button('编组'));
    expect(onGroup).toHaveBeenCalledOnce();
    fireEvent.click(button('布局'));
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onKey).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: '选择布局' })).toBeNull();
    expect(onLayout).not.toHaveBeenCalled();
    fireEvent.click(button('布局'));
    fireEvent.click(button('宫格布局'));
    fireEvent.click(button('布局'));
    fireEvent.click(button('智能布局'));
    expect(onLayout.mock.calls).toEqual([['grid'], ['smart']]);
    expect((button('批量下载') as HTMLButtonElement).disabled).toBe(false);
  } finally { window.removeEventListener('keydown', onKey); }
});

it('ungroups through the same button and disables download for an empty selection', () => {
  const { onUngroup } = actions([blank, { ...story, text: ' ' }], true);
  fireEvent.click(button('取消编组'));
  expect(onUngroup).toHaveBeenCalledOnce();
  expect((button('批量下载') as HTMLButtonElement).disabled).toBe(true);
});

it.each(['smart', 'grid'] as const)('keeps unaffected nodes and rigid groups stable using %s layout', mode => {
  const nodes = [{ ...story, group: 'duo' }, { ...picture, group: 'duo' }, voice, clip];
  const ids = nodes.slice(0, 3).map(n => n.id);
  const arranged = arrangeSelection(nodes, ids, mode);
  expect(arranged[3]).toBe(clip);
  expect(arranged.map(({x, y, ...rest}) => rest)).toEqual(nodes.map(({x, y, ...rest}) => rest));
  expect(arranged[0].x - arranged[1].x).toBe(story.x - picture.x);
  expect(arranged[0].y - arranged[1].y).toBe(story.y - picture.y);
  expect(arrangeSelection(arranged, ids, mode)).toBe(arranged);
  const inside = arrangeSelection(nodes, [story.id, picture.id], mode);
  expect(inside[1].x !== picture.x || inside[1].y !== picture.y).toBe(true);
});

it('uses actual widths in smart layout and keeps a consistent pitch in grid layout', () => {
  const nodes = [story, { ...clip, width: 520 }, picture, voice];
  const ids = nodes.map(n => n.id);
  const grid = arrangeSelection(nodes, ids, 'grid');
  const smart = arrangeSelection(nodes, ids, 'smart');
  expect(grid[1].x - grid[0].x).toBe(520 + 48);
  expect(smart[1].x - smart[0].x).toBe(story.width + 48);
  expect(smart[2].y).toBeGreaterThan(smart[0].y + story.height);
});

it('wraps mixed card sizes within a roomy section and keeps a group together without changing its members', () => {
  const section = newSection({x:0,y:0},{width:1000,height:1200});
  const nodes = [{...story,group:'duo'}, {...picture,group:'duo'}, {...clip,x:300,y:200,width:430}];
  const doc = {...newDocument(),nodes,sections:[section]};
  const arranged = arrangeSection(doc,section)!;
  expect(arranged.sections).toBe(doc.sections);
  expect(arranged.nodes).toEqual([{...nodes[0],x:36,y:48}, {...nodes[1],x:316,y:448}, {...nodes[2],x:36,y:798}]);
  expect(arrangeSection(arranged,section)).toBe(arranged);
});

it('avoids enlarging a section over nearby nodes and keeps its membership after a second click', () => {
  const section = newSection({x:0,y:0});
  const outside = newNode('text',{x:550,y:20});
  const nodes = [newNode('image',{x:30,y:50}),newNode('image',{x:40,y:40}),outside];
  const doc = {...newDocument(),nodes,sections:[section]};
  const placed = arrangeSection(doc,section)!;
  expect(placed.sections![0]).toEqual({...section,height:704});
  expect(placed.nodes[1]).toMatchObject({x:36,y:398});
  expect(placed.nodes[2]).toBe(outside);
  expect(nodesInSection(placed.sections![0],placed.nodes)).toHaveLength(2);
  expect(arrangeSection(placed,placed.sections![0])).toBe(placed);
  const below = newNode('text',{x:35,y:430});
  expect(arrangeSection({...doc,nodes:[...nodes,below]},section)).toBeUndefined();
});

it('does not record a second layout after dragging the section to fractional coordinates', () => {
  const section = {...newSection({x:0,y:0}),x:0.1,y:0.3,width:720};
  const nodes = [newNode('image',{x:322,y:80}),newNode('image',{x:40,y:112})];
  const placed = arrangeSection({...newDocument(),nodes,sections:[section]},section)!;
  expect(arrangeSection(placed,placed.sections![0])).toBe(placed);
});

it('leaves empty sections and singletons unchanged and never writes beyond the section size limit', () => {
  const section = newSection({x:0,y:0});
  const doc = {...newDocument(),sections:[section]};
  expect(arrangeSection(doc,section)).toBe(doc);
  const one = {...doc,nodes:[story]};
  expect(arrangeSection(one,section)).toBe(one);
  const crowded = {...doc,nodes:Array.from({length:150},()=>({...newNode('image',{x:-200,y:-200}),width:1000,height:1000}))};
  expect(arrangeSection(crowded,section)).toBeUndefined();
});

it('packages text, originals, private media and audio in a single readable ZIP', async () => {
  const { onNotice } = actions([story, picture, voice, clip, { ...picture, src: '/uploads/photo.png' }, blank]);
  const request = vi.mocked(fetch);
  for (const type of ['image/jpeg', 'audio/mpeg', 'video/mp4', 'image/png']) {
    request.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': type } }));
  }
  fireEvent.click(button('批量下载'));
  await waitFor(() => expect(names).toEqual(['画布素材.zip']));
  const zip = await JSZip.loadAsync(await readSaved(), { checkCRC32: true });
  expect(Object.keys(zip.files)).toEqual(['001-分镜.txt', '002-图.jpg', '003-人声.mp3', '004-视频.mp4', '005-图.png']);
  expect(await zip.file('001-分镜.txt')!.async('text')).toBe(story.text);
  expect(await zip.file('004-视频.mp4')!.async('uint8array')).toEqual(new Uint8Array([1, 2, 3]));
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    picture.src, voice.src, expect.stringMatching(/^\/api\/video\/download\?url=/), expect.stringMatching(/^\/api\/image-gen\/download\?url=/),
  ]);
  expect(request.mock.calls[0][1]?.headers).toEqual({ Authorization: 'Bearer signed-in-test' });
  expect(request.mock.calls[1][1]?.headers).toBeUndefined();
  expect(onNotice).toHaveBeenLastCalledWith(expect.stringContaining('跳过 1 个空节点'));
});

it('saves one text node directly and leaves its original contents unchanged', async () => {
  await downloadSelection([story], vi.fn());
  expect(names).toEqual(['分镜.txt']);
  expect(new TextDecoder().decode(await readSaved())).toBe(story.text);
  expect(fetch).not.toHaveBeenCalled();
});

it('skips failed or non-media responses and reports partial downloads', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response('error', { status: 403 }))
    .mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
  const notice = vi.fn();
  await downloadSelection([picture, clip, story], notice);
  const zip = await JSZip.loadAsync(await readSaved());
  expect(Object.keys(zip.files)).toEqual(['003-分镜.txt']);
  expect(notice).toHaveBeenLastCalledWith(expect.stringMatching(/2 项失败.*HTTP 403/));
});

it('keeps site credentials off external audio and cancels saving after account switches', async () => {
  const notice = vi.fn();
  vi.mocked(fetch).mockImplementationOnce(async () => {
    localStorage.setItem('token', 'changed');
    return new Response('content', { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  await downloadSelection([{ ...voice, src: 'https://external.invalid/sound.mp3' }, picture], notice);
  expect(vi.mocked(fetch).mock.calls[0][1]?.headers).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
  expect(names).toEqual([]);
  expect(notice).toHaveBeenLastCalledWith(expect.stringMatching(/登录状态已变化/));
});
