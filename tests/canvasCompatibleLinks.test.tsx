// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, type CanvasDocument, type CanvasNode, type NodeKind } from '../client/src/canvas/model';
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

const at = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerId: 5, pointerType: 'mouse' });
const undo = () => fireEvent.click(screen.getByRole('button', {name: '撤销'}));
const menuItem = (name: string) => screen.getByRole('menuitem', {name}) as HTMLButtonElement;
function pressPort(node: CanvasNode, side: 'in' | 'out') {
  const button = screen.getByRole('button', {name: side === 'in' ? `连接到 ${node.title}` : `从 ${node.title} 连接`});
  const point = at(node.x + (side === 'out' ? node.width : 0), node.y + node.height / 2);
  fireEvent.pointerDown(button, point);
  fireEvent.focusIn(button);
  fireEvent.pointerUp(button, point);
  fireEvent.click(button, {detail: 1});
}

function source(kind: NodeKind, title: string, x: number, y: number): CanvasNode {
  const node = { ...newNode(kind, {x, y}), title };
  return kind === 'text' ? { ...node, text: title + ' 的文字' } : { ...node, src: `/${node.id}.media` };
}

function setup(kind: 'image' | 'audio', extra?: NodeKind) {
  const inputKind = kind === 'image' ? 'image' : 'text';
  // The saved input is outside the marquee. Input order deliberately differs
  // from vertical order and the saved @Image7 binding must never be renumbered.
  const first = source(inputKind, '第一项', 40, 340);
  const second = source(extra ?? inputKind, '第二项', 40, 40);
  const saved = source(inputKind, '已有参考', 540, 480);
  const target = { ...newNode(kind, {x: 540, y: 80}), generator: true, title: '接收节点',
    src: kind === 'image' ? '/previous-result.jpg' : '/previous-result.wav' };
  const prompt = kind === 'image' ? '露西在 @Image7 里散步。' : '露西说，你好。';
  const bindings = kind === 'image' ? { 图片7: saved.id } : {};
  const doc: CanvasDocument = {
    ...newDocument(), nodes: [first, saved, second, target],
    edges: [{id: 'prior-connection', from: saved.id, to: target.id}],
    drafts: {[target.id]: {kind, prompt, model: '', ratio: '1:1', resolution: '1K', seconds: 5, referenceBindings: bindings}},
  };
  let current = doc;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={next => { current = next; }} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  const select = () => {
    fireEvent.pointerDown(stage, at(10, 10));
    fireEvent.pointerMove(stage, at(364, 440));
    fireEvent.pointerUp(stage, at(364, 440));
    expect(stage.querySelectorAll('article.is-selected')).toHaveLength(2);
  };
  const dragPlus = (x: number, y: number) => {
    fireEvent.pointerDown(screen.getByRole('button', {name: '从选区批量连线'}), at(380, 300));
    fireEvent.pointerMove(stage, at(x, y));
    fireEvent.pointerUp(stage, at(x, y));
  };
  const checkOriginal = () => {
    expect(current.nodes.slice(0, doc.nodes.length)).toMatchObject(doc.nodes);
    expect(current.edges[0]).toEqual(doc.edges[0]);
    expect(current.drafts?.[target.id]).toMatchObject({prompt, referenceBindings: bindings});
  };
  return { doc, first, saved, second, target, select, dragPlus, checkOriginal, current: () => current };
}

it.each(['image', 'audio'] as const)('appends both inputs to an existing %s generator and preserves previous bindings, prompt and order', kind => {
  const { first, second, saved, target, select, dragPlus, checkOriginal, current } = setup(kind);
  select();
  dragPlus(670, 156);
  const expected = [saved.id, first.id, second.id];
  expect(current().edges.map(e => e.from)).toEqual(expected);
  expect(current().edges.every(e => e.to === target.id)).toBe(true);
  dragPlus(670, 156);
  expect(current().edges.map(e => e.from)).toEqual(expected);
  fireEvent.doubleClick(screen.getByRole('article', {name: target.title}));
  const panel = screen.getByRole('region', {name: '已连接 3 项'});
  expect(within(panel).getAllByRole('button', {name: /^参考素材 /}).map(b => b.getAttribute('aria-label')?.split(' ')[1]))
    .toEqual([saved.title, first.title, second.title]);
  if (kind === 'image') {
    expect(current().drafts?.[target.id].referenceBindings).toEqual({图片7: saved.id, 图片1: first.id, 图片2: second.id});
  }
  checkOriginal();
  undo();
  expect(current().edges).toHaveLength(1);
  checkOriginal();
});

it.each(['image', 'audio'] as const)('creates a new %s generator from a marquee at the drop point and undoes it as one change', kind => {
  const { first, second, doc, select, dragPlus, checkOriginal, current } = setup(kind);
  select(); dragPlus(930, 345);
  fireEvent.click(menuItem(kind === 'image' ? '添加图像节点' : '添加音频节点'));
  const node = current().nodes.at(-1)!;
  expect(node).toMatchObject({kind, generator: true, x: 930});
  expect(node.y + node.height / 2).toBe(345);
  expect(current().edges).toMatchObject([...doc.edges, {from: first.id, to: node.id}, {from: second.id, to: node.id}]);
  expect(current().drafts?.[node.id]).toMatchObject({kind, referenceBindings: kind === 'image' ? {图片1: first.id, 图片2: second.id} : {}});
  expect(screen.getByRole('region', {name: '已连接 2 项'})).toBeTruthy();
  checkOriginal();
  undo();
  expect(current().nodes).toHaveLength(doc.nodes.length);
  expect(current().edges).toEqual(doc.edges);
  expect(current().drafts?.[node.id]).toBeUndefined();
  checkOriginal();
});

it.each([
  { kind: 'image', extra: 'audio', label: '添加图像节点', reason: /图像生成不支持视频或音频参考/ },
  { kind: 'image', extra: 'video', label: '添加图像节点', reason: /图像生成不支持视频或音频参考/ },
  { kind: 'audio', extra: 'image', label: '添加音频节点', reason: /语音合成只支持文字参考/ },
] as const)('rejects the entire mixed selection for $kind when one ready source is $extra', ({ kind, extra, label, reason }) => {
  const { doc, select, dragPlus, checkOriginal, current } = setup(kind, extra);
  select(); dragPlus(680, 158);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(current().edges).toEqual(doc.edges);
  dragPlus(930, 345);
  expect(menuItem(label).disabled).toBe(true);
  expect(menuItem(label).title).toMatch(reason);
  expect(menuItem('添加视频节点').disabled).toBe(false);
  fireEvent.click(menuItem(label));
  expect(current().nodes).toHaveLength(doc.nodes.length);
  expect(current().edges).toEqual(doc.edges);
  checkOriginal();
});

it('opens the left plus menu on an audio node and creates a text input, preserving prior references', () => {
  const { doc, target, checkOriginal, current } = setup('audio');
  pressPort(target, 'in');
  expect(screen.getByText('添加上游节点')).toBeTruthy();
  expect(menuItem('添加图像节点').disabled).toBe(true);
  fireEvent.click(menuItem('添加文字'));
  const upstream = current().nodes.at(-1)!;
  expect(upstream.kind).toBe('text');
  expect(upstream.x + upstream.width).toBeLessThan(target.x);
  expect(current().edges).toMatchObject([...doc.edges, {from: upstream.id, to: target.id}]);
  checkOriginal();
});

it('opens the right plus menu on an image and creates an image output with this image as its only input', () => {
  const { doc, first, checkOriginal, current } = setup('image');
  pressPort(first, 'out');
  expect(screen.getByText('添加下游节点')).toBeTruthy();
  expect(menuItem('添加音频节点').disabled).toBe(true);
  fireEvent.click(menuItem('添加图像节点'));
  const downstream = current().nodes.at(-1)!;
  expect(downstream).toMatchObject({kind: 'image', generator: true});
  expect(downstream.x).toBeGreaterThan(first.x + first.width);
  expect(current().edges).toMatchObject([...doc.edges, {from: first.id, to: downstream.id}]);
  expect(current().drafts?.[downstream.id].referenceBindings).toEqual({图片1: first.id});
  checkOriginal();
  undo();
  expect(current().nodes).toHaveLength(doc.nodes.length);
  expect(current().edges).toEqual(doc.edges);
  expect(current().drafts?.[downstream.id]).toBeUndefined();
  fireEvent.click(screen.getByRole('button', {name: '重做'}));
  expect(current().drafts?.[downstream.id].referenceBindings).toEqual({图片1: first.id});
  expect(current().edges).toMatchObject([...doc.edges, {from: first.id, to: downstream.id}]);
  checkOriginal();
});

it.each(['input-first', 'output-first'])('keeps two-click wiring directional in %s order, without creating nodes', order => {
  const { doc, first, target, checkOriginal, current } = setup('image');
  const pressInput = () => pressPort(target, 'in');
  const pressOutput = () => pressPort(first, 'out');
  if (order === 'input-first') { pressInput(); pressOutput(); }
  else { pressOutput(); pressInput(); }
  expect(current().edges).toMatchObject([...doc.edges, {from: first.id, to: target.id}]);
  expect(current().nodes).toHaveLength(doc.nodes.length);
  expect(screen.queryByRole('menu', {name: '添加并连接节点'})).toBeNull();
  checkOriginal();
});

it('keeps the existing-target dropdown open until the user chooses a node', () => {
  const { first, second, saved, target, select, checkOriginal, current } = setup('image');
  select();
  fireEvent.click(screen.getByRole('button', {name: '更多所选操作'}));
  const picker = screen.getByLabelText('批量连接到生成节点');
  fireEvent.click(picker);
  expect(screen.getByLabelText('批量连接到生成节点')).toBe(picker);
  fireEvent.change(picker, {target: {value: target.id}});
  expect(screen.queryByLabelText('批量连接到生成节点')).toBeNull();
  expect(current().edges.map(e => e.from)).toEqual([saved.id, first.id, second.id]);
  checkOriginal();
});

it('forgets the first endpoint when the user cancels the menu before picking another port', () => {
  const { doc, first, target, checkOriginal, current } = setup('image');
  pressPort(first, 'out');
  fireEvent.keyDown(window, {key: 'Escape'});
  pressPort(target, 'in');
  expect(screen.getByText('添加上游节点')).toBeTruthy();
  expect(current().edges).toEqual(doc.edges);
  checkOriginal();
});

it('clears the armed port when switching to the main add menu', () => {
  const { doc, first, target, current } = setup('image');
  pressPort(first, 'out');
  fireEvent.click(screen.getByRole('button', {name: '添加节点'}));
  pressPort(target, 'in');
  expect(screen.getByText('添加上游节点')).toBeTruthy();
  expect(current().edges).toEqual(doc.edges);
});
