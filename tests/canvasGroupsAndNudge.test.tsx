// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, parseDocument, type CanvasDocument } from '../client/src/canvas/model';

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

function mount(grouped = true) {
  const group = grouped ? 'saved' : undefined;
  const image = { ...newNode('image', { x: 93, y: 111 }), title: '首图', src: '/source.jpg', group };
  const video = { ...newNode('video', { x: 515, y: 137 }), title: '下游', generator: true, group };
  const note = { ...newNode('text', { x: 117, y: 470 }, '小溪'), title: '正文' };
  const board = parseDocument({ ...newDocument(), nodes: [image, video, note], view: { x: 0, y: 0, zoom: .5 },
    edges: [{ id: 'ref', from: image.id, to: video.id }],
    drafts: { [video.id]: { kind: 'video', model: '', prompt: '溪边的露西 @图片1', videoMode: 'frames',
      resolution: '720p', ratio: '16:9', seconds: 5, firstFrameId: image.id, referenceBindings: { 图片1: image.id } } },
  });
  let latest: CanvasDocument = board;
  render(<MemoryRouter><CanvasStudio initial={board} projects={[board]} status="已保存"
    onChange={next => { latest = next; }} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  const card = (name: string) => screen.getByRole('article', { name });
  const picked = () => [...stage.querySelectorAll('article.is-selected')].map(n => n.getAttribute('aria-label'));
  const drag = (source: Element, dx = 0, dy = 0, extra: Record<string, boolean> = {}) => {
    const p = { button: 0, pointerId: 3, pointerType: 'mouse', clientX: 40, clientY: 45, ...extra };
    const end = { ...p, clientX: p.clientX + dx, clientY: p.clientY + dy };
    fireEvent.pointerDown(source, p);
    if (dx || dy) fireEvent.pointerMove(stage, end);
    fireEvent.pointerUp(stage, end);
  };
  const positions = () => latest.nodes.map(n => [n.x, n.y]);
  const intact = () => {
    expect(latest.edges).toEqual(board.edges);
    expect(latest.drafts).toEqual(board.drafts);
    expect(latest.nodes.map(n => n.id)).toEqual(board.nodes.map(n => n.id));
  };
  return { board, stage, card, picked, drag, positions, intact, current: () => latest };
}

const undo = () => fireEvent.keyDown(window, { key: 'z', ctrlKey: true });

it('selects the entire saved group by any member or a partial marquee, and toggles groups atomically', () => {
  const { stage, card, picked, drag, positions, intact } = mount();
  drag(card('下游'));
  expect(picked()).toEqual(['首图', '下游']);
  drag(card('正文'), 0, 0, { shiftKey: true });
  expect(picked()).toEqual(['首图', '下游', '正文']);
  drag(card('首图'), 0, 0, { shiftKey: true });
  expect(picked()).toEqual(['正文']);
  drag(stage, 30, 30, { shiftKey: true });
  expect(picked()).toEqual(['首图', '下游', '正文']);
  drag(stage, 30, 30);
  expect(picked()).toEqual(['首图', '下游']);
  expect(positions()).toEqual([[93, 111], [515, 137], [117, 470]]);
  intact();
});

it('moves grouped members by one common snapped offset, leaves an axis locked and preserves all references', () => {
  const { card, drag, positions, intact } = mount();
  fireEvent.click(screen.getByRole('button', { name: '更多画布操作' }));
  fireEvent.click(screen.getByRole('button', { name: /自动吸附/ }));
  drag(card('下游'), 30, 6, { shiftKey: true });
  expect(positions()).toEqual([[144, 111], [566, 137], [117, 470]]);
  intact();
  undo();
  expect(positions()).toEqual([[93, 111], [515, 137], [117, 470]]);
  intact();
});

it('groups and ungroups with shortcuts, preserving a single member drag after ungrouping', () => {
  const { stage, card, drag, current, positions, intact } = mount(false);
  drag(stage, 300, 55);
  fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
  const id = current().nodes[0].group;
  expect(id).toBeTruthy();
  expect(current().nodes[1].group).toBe(id);
  drag(stage);
  drag(card('首图'), 2, 4);
  expect(positions()).toEqual([[97, 119], [519, 145], [117, 470]]);
  fireEvent.keyDown(window, { key: 'G', shiftKey: true, metaKey: true });
  expect(current().nodes.every(n => !n.group)).toBe(true);
  drag(stage);
  drag(card('下游'), 10, 4);
  expect(positions()).toEqual([[97, 119], [539, 153], [117, 470]]);
  intact();
});

it('nudges by document units at any zoom and undoes each held key once', () => {
  const { card, drag, positions, intact } = mount();
  drag(card('首图'));
  const right = { key: 'ArrowRight' };
  expect(fireEvent.keyDown(window, right)).toBe(false);
  fireEvent.keyDown(window, { ...right, repeat: true });
  fireEvent.keyDown(window, { ...right, repeat: true });
  fireEvent.keyUp(window, right);
  expect(positions()).toEqual([[96, 111], [518, 137], [117, 470]]);
  fireEvent.keyDown(window, { key: 'ArrowUp', shiftKey: true });
  expect(positions()).toEqual([[96, 101], [518, 127], [117, 470]]);
  intact();
  undo();
  expect(positions()).toEqual([[96, 111], [518, 137], [117, 470]]);
  undo();
  expect(positions()).toEqual([[93, 111], [515, 137], [117, 470]]);
  intact();
});

it('allows keyboard group selection and starts a fresh undo step after a released key', () => {
  const { positions, picked, intact } = mount();
  fireEvent.click(screen.getByRole('button', { name: /素材分组/ }), { detail: 0 });
  expect(picked()).toEqual(['首图', '下游']);
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyUp(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'ArrowDown' });
  fireEvent.keyUp(window, { key: 'ArrowDown' });
  fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
  expect(positions()).toEqual([[83, 113], [505, 139], [117, 470]]);
  undo();
  undo();
  expect(positions()).toEqual([[93, 112], [515, 138], [117, 470]]);
  intact();
});

it('leaves arrow keys to editors, input methods, native shortcuts and open menus', () => {
  const { card, drag, positions } = mount();
  drag(card('下游'));
  const left = { key: 'ArrowLeft' };
  for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    expect(fireEvent.keyDown(window, { ...left, ...mod })).toBe(true);
  }
  fireEvent.keyDown(screen.getByLabelText('卡片文字'), left);
  fireEvent.keyDown(screen.getAllByLabelText('素材名称')[0], left);
  fireEvent.contextMenu(card('下游'));
  fireEvent.keyDown(window, left);
  expect(positions()).toEqual([[93, 111], [515, 137], [117, 470]]);
});

it('drags a grouped text body as a unit, then allows editing without moving its group', () => {
  const { stage, drag, picked, positions, current } = mount(false);
  drag(stage, 60, 240);
  fireEvent.keyDown(window, { key: 'g', ctrlKey: true });
  drag(stage);
  const field = screen.getByLabelText('卡片文字');
  drag(field, 3, 5);
  expect(picked()).toEqual(['首图', '正文']);
  drag(field);
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: '小溪与月亮' } });
  fireEvent.keyDown(field, { key: 'ArrowLeft' });
  expect(current().nodes[2].text).toBe('小溪与月亮');
  expect(positions()).toEqual([[99, 121], [515, 137], [123, 480]]);
});

it('remaps group and internal references on Alt drag, including the frame binding, without touching original drafts', () => {
  const { board, card, current, drag, intact } = mount();
  drag(card('下游'), 20, 30, { altKey: true });
  const [, , , image, video] = current().nodes;
  expect(image.group).toBeTruthy();
  expect(image.group).not.toBe('saved');
  expect(image.group).toBe(video.group);
  expect(current().edges).toMatchObject([...board.edges, { from: image.id, to: video.id }]);
  expect(current().drafts?.[video.id]).toMatchObject({
    prompt: '溪边的露西 @图片1', firstFrameId: image.id, referenceBindings: { 图片1: image.id },
  });
  undo();
  intact();
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(current().drafts?.[video.id]?.firstFrameId).toBe(image.id);
});
