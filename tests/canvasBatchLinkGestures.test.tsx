// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, type CanvasDocument } from '../client/src/canvas/model';
import { streamGeneration } from '../client/src/canvas/generation';

vi.mock('../client/src/canvas/useCanvasModels', () => ({
  useCanvasModels: () => ({ models: [], loading: false, refreshing: false, error: '', refresh: vi.fn() }),
}));
vi.mock('../client/src/canvas/generation', async original => ({
  ...await original<typeof import('../client/src/canvas/generation')>(), streamGeneration: vi.fn(),
}));

const capture = HTMLElement.prototype.setPointerCapture;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.setPointerCapture = capture;
  vi.unstubAllGlobals();
  expect(streamGeneration).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

function setup(view = { x: 0, y: 0, zoom: 1 }) {
  const photo = { ...newNode('image', { x: 30, y: 30 }), src: '/input.jpg', title: '图像' };
  const voice = { ...newNode('audio', { x: 30, y: 330 }), src: '/voice.wav', title: '配音' };
  const empty = { ...newNode('image', { x: 30, y: 550 }), title: '待填充' };
  const target = { ...newNode('video', { x: 540, y: 30 }), generator: true, title: '目标' };
  const other = { ...newNode('image', { x: 540, y: 330 }), src: '/other.jpg', title: '选区外' };
  const existing = { id: 'existing', from: photo.id, to: target.id };
  const doc = { ...newDocument(), nodes: [voice, photo, empty, target, other], edges: [existing], view };
  let current: CanvasDocument = doc;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={next => { current = next; }} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  const at = (x: number, y: number) => ({
    clientX: view.x + view.zoom * x, clientY: view.y + view.zoom * y,
    button: 0, pointerId: 2, pointerType: 'mouse',
  });
  fireEvent.pointerDown(stage, at(5, 5));
  fireEvent.pointerMove(stage, at(370, 590));
  fireEvent.pointerUp(stage, at(370, 590));
  expect(screen.getByText('3 项已选')).toBeTruthy();
  const start = () => fireEvent.pointerDown(screen.getByLabelText('从 图像 连接'), at(330, 165));
  const startBatch = () => fireEvent.pointerDown(screen.getByRole('button', { name: '从选区批量连线' }), at(380, 390));
  return { doc, photo, voice, empty, target, other, start, startBatch, stage, at, current: () => current };
}

const undo = () => fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));

it.each(['node output', 'selection plus'])('creates one undoable video batch from the %s at the zoomed drop point', origin => {
  const { doc, voice, photo, start, startBatch, stage, at, current } = setup({ x: 20, y: 30, zoom: .5 });
  expect(screen.getByTestId('selection-frame')).toBeTruthy();
  if (origin === 'selection plus') startBatch();
  else start();
  fireEvent.pointerMove(stage, at(1000, 300));
  expect(screen.getAllByTestId('connection-preview')).toHaveLength(2);
  fireEvent.pointerUp(stage, at(1000, 300));
  expect(screen.getByText('将连接 2 项素材')).toBeTruthy();
  if (origin === 'selection plus') {
    for (const name of ['添加图像节点','添加音频节点']) {
      expect((screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  }
  expect(current().nodes).toHaveLength(doc.nodes.length);
  fireEvent.click(screen.getByRole('menuitem', { name: '添加视频节点' }));
  expect(screen.queryByTestId('selection-frame')).toBeNull();
  const added = current().nodes.at(-1)!;
  expect(added).toMatchObject({ kind: 'video', generator: true, x: 1000 });
  expect(added.y + added.height / 2).toBe(300);
  expect(current().edges).toMatchObject([...doc.edges, { from: voice.id, to: added.id }, { from: photo.id, to: added.id }]);
  expect(current().drafts?.[added.id]).toMatchObject({ videoMode: 'multimodal',
    referenceBindings: { 图片1: photo.id, 音频1: voice.id } });
  undo();
  expect(current().nodes.map(n => n.id)).toEqual(doc.nodes.map(n => n.id));
  expect(screen.queryByLabelText('创作面板')).toBeNull();
  expect(screen.queryByText(/已自动连线/)).toBeNull();
  expect(current().edges).toEqual(doc.edges);
  expect(current().drafts?.[added.id]).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: '重做', exact: true }));
  expect(current().edges).toHaveLength(3);
  expect(current().drafts?.[added.id]?.videoMode).toBe('multimodal');
});

it.each([
  { origin: 'node', mode: 'card' }, { origin: 'node', mode: 'port' }, { origin: 'node', mode: 'click' },
  { origin: 'plus', mode: 'card' }, { origin: 'plus', mode: 'port' },
])('adds only missing inputs to the video by $origin → $mode, even when the starting source is already linked', ({ origin, mode }) => {
  const { doc, target, voice, stage, at, start, startBatch, current } = setup();
  const attach = () => {
    if (mode === 'click') {
      fireEvent.click(screen.getByLabelText('从 图像 连接'));
      fireEvent.click(screen.getByLabelText('连接到 目标'));
    } else {
      if (origin === 'plus') startBatch();
      else start();
      const drop = at(mode === 'card' ? 690 : 540, 165);
      fireEvent.pointerMove(stage, drop);
      const previews = screen.getAllByTestId('connection-preview');
      if (current().edges.length === doc.edges.length) expect(previews).toHaveLength(1);
      for (const path of previews) expect(path.getAttribute('d')).toMatch(/ 540,165$/);
      fireEvent.pointerUp(stage, drop);
      if (origin === 'plus') {
        // A captured drag also dispatches a click on release. It must not open a second menu.
        fireEvent.click(screen.getByRole('button', { name: '从选区批量连线' }), { detail: 1 });
        expect(screen.queryByRole('menuitem', { name: '添加视频节点' })).toBeNull();
      }
    }
  };
  attach();
  expect(current().edges).toMatchObject([...doc.edges, { from: voice.id, to: target.id }]);
  attach();
  expect(current().edges).toHaveLength(2);
  expect(screen.getByText(/2 项素材已连接到「目标」，未重复添加/)).toBeTruthy();
  undo();
  expect(current().edges).toEqual(doc.edges);
});

it('uses the updated selection after a Shift-click and attaches both new sources in one step', () => {
  const { doc, stage, at, startBatch, current, voice, other, target } = setup();
  const toggle = { ...at(600, 450), shiftKey: true };
  fireEvent.pointerDown(screen.getByRole('article', { name: '选区外' }), toggle);
  fireEvent.pointerUp(stage, toggle);
  expect(screen.getByText('4 项已选')).toBeTruthy();
  startBatch();
  fireEvent.pointerMove(stage, at(680, 150));
  expect(screen.getAllByTestId('connection-preview')).toHaveLength(2);
  fireEvent.pointerUp(stage, at(680, 150));
  expect(current().edges).toMatchObject([...doc.edges, { from: voice.id, to: target.id }, { from: other.id, to: target.id }]);
  undo();
  expect(current().edges).toEqual(doc.edges);
});

it('clears previous batch feedback when starting another link, even if subsequently cancelled', () => {
  const { stage, at, startBatch, current } = setup();
  startBatch();
  fireEvent.pointerMove(stage, at(690, 165));
  fireEvent.pointerUp(stage, at(690, 165));
  expect(screen.getByText(/已连接 1 项素材到「目标」/)).toBeTruthy();
  const edges = current().edges;
  startBatch();
  fireEvent.pointerMove(stage, at(900, 300));
  expect(screen.queryByText(/已连接 1 项素材到「目标」/)).toBeNull();
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.pointerUp(stage, at(900, 300));
  expect(screen.queryByRole('menuitem', { name: '添加视频节点' })).toBeNull();
  expect(current().edges).toEqual(edges);
});

it('opens the video menu with a short press on the selection plus without changing the graph', () => {
  const { doc, stage, at, startBatch, current } = setup();
  startBatch();
  fireEvent.pointerUp(stage, at(380, 390));
  fireEvent.click(screen.getByRole('button', { name: '从选区批量连线' }), { detail: 1 });
  expect(screen.getByRole('menuitem', { name: '添加视频节点' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: '关闭菜单' }));
  expect(screen.getByTestId('selection-frame')).toBeTruthy();
  expect(current().edges).toEqual(doc.edges);
  expect(current().nodes).toHaveLength(doc.nodes.length);
});

it('never falls back to a single image connection when the unified plus lands on a non-video input', () => {
  const { doc, stage, at, startBatch, current } = setup();
  // Leave only image nodes selected. An accidental single-source fallback would accept the image input.
  const toggle = { ...at(80, 400), shiftKey: true };
  fireEvent.pointerDown(screen.getByRole('article', { name: '配音' }), toggle);
  fireEvent.pointerUp(stage, toggle);
  expect(screen.getByText('2 项已选')).toBeTruthy();
  startBatch();
  fireEvent.pointerMove(stage, at(540, 465));
  fireEvent.pointerUp(stage, at(540, 465));
  expect(screen.queryByRole('menuitem', { name: '添加视频节点' })).toBeNull();
  expect(current().edges).toEqual(doc.edges);
  expect(current().nodes).toHaveLength(doc.nodes.length);
});

it('removes the shared frame and plus for one selected node and preserves its own output drag', () => {
  const { doc, stage, at, current, voice, target } = setup();
  fireEvent.pointerDown(stage, at(5, 305));
  fireEvent.pointerMove(stage, at(310, 420));
  fireEvent.pointerUp(stage, at(310, 420));
  expect(screen.queryByTestId('selection-frame')).toBeNull();
  expect(screen.queryByRole('button', { name: '从选区批量连线' })).toBeNull();
  fireEvent.pointerDown(screen.getByLabelText('从 配音 连接'), at(330, 420));
  fireEvent.pointerMove(stage, at(540, 165));
  fireEvent.pointerUp(stage, at(540, 165));
  expect(current().edges).toMatchObject([...doc.edges, { from: voice.id, to: target.id }]);
});

it.each(['escape', 'pointercancel', 'menu', 'selected source'])('does not change links or add nodes on %s', action => {
  const { doc, stage, at, start, current } = setup();
  start();
  const drop = action === 'selected source' ? at(30, 420) : at(450, 420);
  fireEvent.pointerMove(stage, drop);
  if (action === 'escape') fireEvent.keyDown(window, { key: 'Escape' });
  if (action === 'pointercancel') fireEvent.pointerCancel(stage, drop);
  fireEvent.pointerUp(stage, drop);
  if (action === 'menu') fireEvent.click(screen.getByRole('menuitem', { name: '关闭菜单' }));
  expect(screen.queryByRole('menu', { name: '添加并连接节点' })).toBeNull();
  expect(screen.queryAllByTestId('connection-preview')).toHaveLength(0);
  expect(current().nodes).toHaveLength(doc.nodes.length);
  expect(current().edges).toEqual(doc.edges);
});

it('keeps unselected output and reverse drags single even while a batch is selected', () => {
  const { doc, other, target, voice, stage, at, current } = setup();
  fireEvent.pointerDown(screen.getByLabelText('从 选区外 连接'), at(840, 465));
  fireEvent.pointerMove(stage, at(540, 165));
  fireEvent.pointerUp(stage, at(540, 165));
  expect(current().edges).toMatchObject([...doc.edges, { from: other.id, to: target.id }]);
  fireEvent.pointerDown(screen.getByLabelText('连接到 目标'), at(540, 165));
  fireEvent.pointerMove(stage, at(330, 420));
  fireEvent.pointerUp(stage, at(330, 420));
  expect(current().edges.at(-1)).toMatchObject({ from: voice.id, to: target.id });
  expect(current().edges).toHaveLength(3);
});

it('does not connect to a selected source or a second output on sequential port clicks', () => {
  const { current, doc } = setup();
  fireEvent.click(screen.getByLabelText('从 图像 连接'));
  fireEvent.click(screen.getByLabelText('连接到 待填充'));
  fireEvent.click(screen.getByLabelText('从 图像 连接'));
  fireEvent.click(screen.getByLabelText('从 目标 连接'));
  expect(current().edges).toEqual(doc.edges);
});

it('creates the same ordered batch through the selection toolbar without moving source cards', () => {
  const { current, doc, voice, photo } = setup();
  fireEvent.click(screen.getByRole('button', { name: '新建视频并连线' }));
  const target = current().nodes.at(-1)!;
  expect(target).toMatchObject({ kind: 'video', generator: true });
  expect(current().edges).toMatchObject([...doc.edges, { from: voice.id, to: target.id }, { from: photo.id, to: target.id }]);
  expect(current().nodes.slice(0, -1).map(n => [n.id, n.x, n.y])).toEqual(doc.nodes.map(n => [n.id, n.x, n.y]));
});
