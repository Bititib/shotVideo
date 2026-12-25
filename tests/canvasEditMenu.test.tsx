// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { bounds, newDocument, newNode, newSection, parseDocument, type CanvasDocument } from '../client/src/canvas/model';

const capture = HTMLElement.prototype.setPointerCapture;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.setPointerCapture = capture;
  vi.unstubAllGlobals();
});

function mount(destinations: CanvasDocument[] = []) {
  const end = { ...newNode('image', { x: 100, y: 90 }), title: '尾帧', src: '/end.jpg' };
  const start = { ...newNode('image', { x: 100, y: 410 }), title: '首帧', src: '/start.jpg' };
  const video = { ...newNode('video', { x: 550, y: 220 }), title: '转场', generator: true };
  const note = { ...newNode('text', { x: 100, y: 860 }, '露西走进花园'), title: '笔记' };
  const next = { ...newNode('video', { x: 1660, y: 220 }), title: '下一镜', generator: true };
  const far = { ...newNode('video', { x: 7000, y: 220 }), title: '间接引用', generator: true };
  // Deliberately store the frames in the opposite order to their input edges.
  const board = parseDocument({
    ...newDocument('原画布'), view: { x: 31, y: 53, zoom: .5 }, nodes: [end, start, video, note, next, far],
    edges: [
      { id: 'first', from: start.id, to: video.id }, { id: 'last', from: end.id, to: video.id },
      { id: 'downstream', from: video.id, to: next.id }, { id: 'distant', from: next.id, to: far.id },
    ],
    drafts: { [video.id]: { kind: 'video', model: '', ratio: '16:9', resolution: '720p', seconds: 5,
      prompt: '露西从 @Image1 走到 @Image2', videoMode: 'frames', firstFrameId: start.id, lastFrameId: end.id,
      referenceBindings: { 图片1: start.id, 图片2: end.id } } },
  });
  const projects = [board, ...destinations];
  const before = structuredClone(projects);
  const changes: CanvasDocument[] = [];
  const onSwitch = vi.fn(), onCreate = vi.fn();
  render(<MemoryRouter><CanvasStudio initial={board} projects={projects} status="已保存"
    onCreate={onCreate} onSwitch={onSwitch} onChange={doc => changes.push(doc)} /></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  const card = (name: string) => screen.getByRole('article', { name });
  const item = (name: string) => screen.getByRole('menuitem', { name });
  const clickCard = (name: string) => {
    const pointer = { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 120, clientY: 510 };
    fireEvent.pointerDown(card(name), pointer);
    fireEvent.pointerUp(stage, pointer);
  };
  const current = () => changes.filter(doc => doc.id === board.id).at(-1) ?? board;
  return { board, projects, before, changes, current, onSwitch, onCreate, stage, card, item, clickCard };
}

it('focuses the selected text with Ctrl+Shift+F and restores the original view without losing edits', async () => {
  const { board, stage, clickCard, current } = mount();
  clickCard('笔记');
  const field = screen.getByLabelText('卡片文字');
  const shortcut = { key: 'F', ctrlKey: true, shiftKey: true };
  expect(fireEvent.keyDown(stage, shortcut)).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(screen.getByRole('button', { name: '退出聚焦编辑' })).toBeTruthy();
  expect(current().view.zoom).toBeGreaterThan(board.view.zoom);
  fireEvent.change(field, { target: { value: '露西走进花园，回头微笑' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(screen.queryByLabelText('退出聚焦编辑')).toBeNull();
  expect(document.activeElement).toBe(stage);
  expect(current().view).toEqual(board.view);
  expect(current().nodes).toEqual(board.nodes.map(n => n.kind === 'text' ? { ...n, text: '露西走进花园，回头微笑' } : n));
  expect(current().edges).toEqual(board.edges);
  expect(current().drafts).toEqual(board.drafts);
});

it('supports focus from the node menu and a second shortcut from inside the editor to leave it', async () => {
  const { board, card, item, current } = mount();
  fireEvent.contextMenu(card('笔记'));
  expect((item('查看引用节点') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(item('进入聚焦编辑视图'));
  expect(screen.queryByRole('menu', { name: '节点操作' })).toBeNull();
  const field = screen.getByLabelText('卡片文字');
  await waitFor(() => expect(document.activeElement).toBe(field));
  fireEvent.keyDown(field, { key: 'f', metaKey: true, shiftKey: true });
  expect(screen.queryByLabelText('退出聚焦编辑')).toBeNull();
  expect(current().view).toEqual(board.view);
});

it('reveals hidden wires and fits only the clicked node and its direct inputs and outputs', () => {
  const { board, card, item, current } = mount();
  fireEvent.click(screen.getByRole('button', { name: '更多画布操作' }));
  fireEvent.click(screen.getByRole('button', { name: '隐藏连线' }));
  const paths = () => screen.getByLabelText('素材关联线').querySelectorAll('path');
  expect(paths()).toHaveLength(0);
  fireEvent.contextMenu(card('转场'));
  fireEvent.click(item('查看引用节点'));
  expect(screen.getByText(/「转场」和 3 个直接关联的节点/)).toBeTruthy();
  expect(paths().length).toBeGreaterThanOrEqual(3);
  const { x, y, zoom } = current().view;
  for (const n of board.nodes.filter(n => ['尾帧', '首帧', '转场', '下一镜'].includes(n.title))) {
    expect(x + n.x * zoom).toBeGreaterThanOrEqual(0);
    expect(x + (n.x + n.width) * zoom).toBeLessThanOrEqual(1000);
    expect(y + n.y * zoom).toBeGreaterThanOrEqual(0);
    expect(y + (n.y + n.height) * zoom).toBeLessThanOrEqual(700);
  }
  expect(x + board.nodes.at(-1)!.x * zoom).toBeGreaterThan(1000);
  expect(current()).toMatchObject({ nodes: board.nodes, edges: board.edges, drafts: board.drafts });
});

it('undoes and redoes one node edit through the node and blank-board menus', () => {
  const { board, card, item, stage, current, clickCard } = mount();
  clickCard('笔记');
  fireEvent.keyDown(stage, { key: 'ArrowRight' });
  fireEvent.keyUp(stage, { key: 'ArrowRight' });
  const moved = current().nodes;
  expect(moved).not.toEqual(board.nodes);
  fireEvent.contextMenu(card('笔记'));
  expect((item('重做') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(item('撤销'));
  expect(current().nodes).toEqual(board.nodes);
  expect(screen.queryByRole('menu', { name: '节点操作' })).toBeNull();
  fireEvent.contextMenu(stage);
  expect((item('撤销') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(item('重做'));
  expect(current()).toMatchObject({ nodes: moved, edges: board.edges, drafts: board.drafts });
  expect(screen.queryByRole('menu', { name: '添加节点' })).toBeNull();
});

it('copies only the selected graph into the chosen project without moving originals or changing reference order', () => {
  const image = { ...newNode('image', { x: -320, y: 16 }), src: '/original.jpg' };
  const shot = { ...newNode('video', { x: 80, y: 16 }), generator: true };
  const destination = parseDocument({
    ...newDocument('归档'), nodes: [image, shot], edges: [{ id: 'saved', from: image.id, to: shot.id }],
    drafts: { [shot.id]: { kind: 'video', model: '', prompt: '原有 @Image1', ratio: '16:9', resolution: '720p',
      seconds: 5, referenceBindings: { 图片1: image.id } } },
    sections: [newSection({ x: 100, y: -90 })], view: { x: -99, y: 117, zoom: .8 },
  });
  const { board, before, projects, stage, card, item, onSwitch, onCreate, changes } = mount([newDocument('另一个画布'), destination]);
  const mouse = { button: 0, pointerType: 'mouse', pointerId: 5 };
  fireEvent.pointerDown(stage, { ...mouse, clientX: 50, clientY: 70 });
  fireEvent.pointerMove(stage, { ...mouse, clientX: 465, clientY: 405 });
  fireEvent.pointerUp(stage, { ...mouse, clientX: 465, clientY: 405 });
  fireEvent.contextMenu(card('转场'));
  fireEvent.click(item('保存到其他画布'));
  const picker = within(screen.getByRole('group', { name: '选择目标画布' }));
  expect(picker.queryByText('原画布')).toBeNull();
  expect(picker.getAllByRole('menuitem')).toHaveLength(2);
  fireEvent.click(picker.getByRole('menuitem', { name: /归档/ }));
  expect(onSwitch).not.toHaveBeenCalled();
  expect(onCreate).not.toHaveBeenCalled();
  expect(changes.map(d => d.id)).toEqual([destination.id]);
  expect(projects).toEqual(before);
  const [saved] = changes;
  expect(saved.nodes.slice(0, 2)).toEqual(destination.nodes);
  expect(saved.edges[0]).toEqual(destination.edges[0]);
  expect(saved.drafts![shot.id]).toEqual(destination.drafts![shot.id]);
  expect(saved.view).toEqual(destination.view);
  expect(saved.sections).toEqual(destination.sections);
  const originals = board.nodes.slice(0, 3), copies = saved.nodes.slice(2);
  expect(copies).toHaveLength(3);
  const [end, start, video] = copies;
  const area = bounds(destination.nodes, destination.sections);
  expect(bounds(copies).x).toBeGreaterThan(area.x + area.width);
  const relative = (nodes: typeof copies) => nodes.map(n => [n.kind, n.src, n.x - nodes[0].x, n.y - nodes[0].y, n.width, n.height]);
  expect(relative(copies)).toEqual(relative(originals));
  for (const copy of copies) expect(board.nodes.some(n => n.id === copy.id)).toBe(false);
  expect(saved.edges.slice(1)).toMatchObject([{ from: start.id, to: video.id }, { from: end.id, to: video.id }]);
  expect(saved.drafts![video.id]).toMatchObject({ prompt: '露西从 @Image1 走到 @Image2', videoMode: 'frames',
    firstFrameId: start.id, lastFrameId: end.id, referenceBindings: { 图片1: start.id, 图片2: end.id } });
  expect(Object.keys(saved.drafts!).sort()).toEqual([shot.id, video.id].sort());
});
