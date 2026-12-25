// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, type CanvasDocument } from '../client/src/canvas/model';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(phone = false) {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: phone && q === '(max-width: 767px)', addEventListener() {}, removeEventListener() {},
  }));
  const source = { ...newNode('image', { x: 150, y: 170 }), src: '/frame.jpg' };
  const video = { ...newNode('video', { x: 1800, y: 170 }), generator: true };
  const doc: CanvasDocument = {
    ...newDocument(), nodes: [source, video], edges: [{ id: 'edge', from: source.id, to: video.id }],
    view: { x: 20, y: 40, zoom: .8 },
    drafts: { [video.id]: { kind: 'video', prompt: '@图片1 参考', model: '', ratio: '16:9',
      videoMode: 'reference', resolution: '720p', seconds: 5, referenceBindings: { 图片1: source.id } } },
  };
  let latest = doc;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={d => { latest = d; }} onSwitch={vi.fn()} onCreate={vi.fn()} /></MemoryRouter>);
  const stage = screen.getByLabelText('无限画布编辑区');
  stage.setPointerCapture = vi.fn();
  const selectSource = () => {
    const pointer = { button: 0, pointerId: 3, pointerType: 'mouse' };
    fireEvent.pointerDown(stage, { ...pointer, clientX: 110, clientY: 140 });
    fireEvent.pointerMove(stage, { ...pointer, clientX: 280, clientY: 290 });
    fireEvent.pointerUp(stage, { ...pointer, clientX: 280, clientY: 290 });
    expect(stage.querySelectorAll('.studio-node.is-selected')).toHaveLength(1);
  };
  const unchanged = () => {
    expect(latest.nodes).toEqual(doc.nodes);
    expect(latest.edges).toEqual(doc.edges);
    expect(latest.drafts?.[video.id].referenceBindings).toEqual({ 图片1: source.id });
  };
  return { view: () => latest.view, unchanged, selectSource };
}

const trigger = () => screen.getByRole('button', {name: /^\d+%$/});
const open = () => fireEvent.click(trigger());
const item = (name: string) => screen.getByRole('menuitem', { name });
const input = () => screen.getByRole('textbox', { name: '缩放百分比' });

it('applies absolute presets from the current zoom, respects limits and only changes the view', () => {
  const { view, unchanged } = mount();
  open();
  expect(view().zoom).toBe(.8);
  expect(item('缩放至选中项').hasAttribute('disabled')).toBe(true);
  fireEvent.click(item('放大视图'));
  expect(view().zoom).toBeCloseTo(.96);
  open(); fireEvent.click(item('缩小视图'));
  expect(view().zoom).toBeCloseTo(.8);
  for (const pct of [50, 200, 100]) {
    open(); fireEvent.click(item(`缩放至${pct}%`));
    expect(view().zoom).toBeCloseTo(pct / 100);
    expect(screen.queryByRole('menu', {name: '缩放选项'})).toBeNull();
  }
  for (const pct of [15, 250]) {
    open(); fireEvent.change(input(), { target: { value: `${pct}%` } });
    fireEvent.click(screen.getByRole('button', {name: '应用缩放比例'}));
    expect(view().zoom).toBeCloseTo(pct / 100);
    open(); expect(item(pct === 15 ? '缩小视图' : '放大视图').hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(input(), {key: 'Escape'});
  }
  unchanged();
});

it('handles keyboard navigation, invalid input, dismissal and canvas shortcut isolation', () => {
  const { view, unchanged, selectSource } = mount();
  selectSource();
  open();
  fireEvent.keyDown(item('放大视图'), {key: 'ArrowDown'});
  expect(document.activeElement).toBe(item('缩小视图'));
  fireEvent.keyDown(item('缩小视图'), {key: 'Delete'});
  fireEvent.keyDown(item('缩小视图'), {key: 'ArrowRight'});
  fireEvent.keyDown(input(), {key: 'd', ctrlKey: true});
  fireEvent.change(input(), { target: {value: '350'} });
  fireEvent.submit(input().closest('form')!);
  expect(screen.getByRole('alert').textContent).toContain('250');
  fireEvent.keyDown(input(), {key: 'Escape'});
  expect(document.activeElement).toBe(trigger());
  expect(view().zoom).toBe(.8);
  expect(screen.getByRole('toolbar', {name: '所选素材操作'})).toBeTruthy();
  open();
  fireEvent.change(input(), {target: {value: '125.5'}});
  fireEvent.submit(input().closest('form')!);
  expect(view().zoom).toBeCloseTo(1.255);
  unchanged();
});

it('uses the same fit and focus operations as Shift+1 and Shift+2', () => {
  const { view, unchanged, selectSource } = mount();
  selectSource();
  open(); fireEvent.click(item('适配画布'));
  const all = view();
  fireEvent.click(screen.getByRole('button', {name: '放大画布'}));
  fireEvent.keyDown(window, {key: '!', code: 'Digit1', shiftKey: true});
  expect(view()).toEqual(all);
  fireEvent.click(screen.getByRole('button', {name: '放大画布'}));
  open();
  expect(item('缩放至选中项').hasAttribute('disabled')).toBe(false);
  fireEvent.click(item('缩放至选中项'));
  const selected = view();
  expect(selected.zoom).toBeGreaterThan(all.zoom);
  fireEvent.click(screen.getByRole('button', {name: '放大画布'}));
  fireEvent.keyDown(window, {key: '@', code: 'Digit2', shiftKey: true});
  expect(view()).toEqual(selected);
  unchanged();
});

it('preserves the surrounding phone menu on input, Escape and applying a preset', () => {
  const { view, unchanged } = mount(true);
  fireEvent.click(within(screen.getByRole('navigation', {name: '手机画布操作'})).getByRole('button', {name: '更多'}));
  fireEvent.click(trigger(), {detail: 1});
  expect(document.activeElement).toBe(item('放大视图'));
  fireEvent.keyDown(document.activeElement!, {key: 'Escape'});
  expect(document.activeElement).toBe(trigger());
  open();
  fireEvent.click(input());
  fireEvent.keyDown(input(), {key: 'Escape'});
  expect(document.activeElement).toBe(trigger());
  open(); fireEvent.click(item('缩放至50%'));
  expect(view().zoom).toBeCloseTo(.5);
  expect(screen.getByRole('group', {name: '画布操作'})).toBeTruthy();
  unchanged();
});
