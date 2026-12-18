// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, type CanvasDocument } from '../client/src/canvas/model';

const capture = HTMLElement.prototype.setPointerCapture;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.setPointerCapture = capture;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(phone = false, movie = false) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query === '(max-width: 767px)', addEventListener() {}, removeEventListener() {},
  }));
  const a = {...newNode('image',{x:130,y:150}),title:'参考图',src:'/api/media/ref'};
  const b = {...newNode('video',{x:460,y:150}),title:'镜头',src:movie ? '/api/media/clip' : undefined};
  let doc = {...newDocument(), nodes:[a,b], edges:[{id:'ab',from:a.id,to:b.id}]} as CanvasDocument;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={value => {doc = value;}} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  return {current:() => doc, stage:screen.getByLabelText('无限画布编辑区'), image:screen.getByRole('article',{name:'参考图'})};
}

function tap(element: HTMLElement) {
  fireEvent.pointerDown(element,{button:0,pointerId:1,pointerType:'touch'});
  fireEvent.pointerUp(element,{pointerId:1,pointerType:'touch'});
  fireEvent.click(element,{detail:1});
}

it('toggles one phone menu from either the header or the dock, including a real pointerdown before the click', () => {
  mount(true);
  const header = screen.getByLabelText('更多画布操作');
  const dock = within(screen.getByLabelText('手机画布操作')).getByRole('button',{name:'更多'});
  for (const [first, second] of [[header,dock],[dock,header]]) {
    tap(first);
    expect(screen.getByLabelText('画布操作')).toBeTruthy();
    expect(second.getAttribute('aria-expanded')).toBe('true');
    tap(second);
    expect(screen.queryByLabelText('画布操作')).toBeNull();
    expect(first.getAttribute('aria-expanded')).toBe('false');
  }
});

it('keeps menus exclusive and closes them when focus or the pointer moves elsewhere', () => {
  const {image,stage} = mount();
  fireEvent.pointerDown(image,{button:0,pointerId:1});
  fireEvent.pointerUp(stage,{pointerId:1});
  tap(screen.getByLabelText('更多所选操作'));
  expect(screen.getByLabelText('更多素材操作')).toBeTruthy();
  tap(screen.getByLabelText('添加节点'));
  expect(screen.queryByLabelText('更多素材操作')).toBeNull();
  expect(screen.getByRole('menu',{name:'添加节点'})).toBeTruthy();
  tap(screen.getByLabelText('更多画布操作'));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByLabelText('画布操作')).toBeTruthy();
  fireEvent.contextMenu(image,{clientX:220,clientY:240});
  expect(screen.queryByLabelText('画布操作')).toBeNull();
  expect(screen.getByRole('menu',{name:'节点操作'})).toBeTruthy();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('menu')).toBeNull();
  tap(screen.getByLabelText('更多画布操作'));
  fireEvent.focusIn(within(image).getByLabelText('素材名称'));
  expect(screen.queryByLabelText('画布操作')).toBeNull();
});

it('prevents edits behind a selection menu, respects IME composition and returns keyboard focus on Escape', () => {
  const {image,stage,current} = mount();
  fireEvent.pointerDown(image,{button:0,pointerId:1});
  fireEvent.pointerUp(stage,{pointerId:1});
  const more = screen.getByLabelText('更多所选操作');
  fireEvent.click(more,{detail:0});
  const menu = screen.getByLabelText('更多素材操作');
  expect(menu.contains(document.activeElement)).toBe(true);
  for (const key of ['Backspace','Delete','t','d','z']) {
    fireEvent.keyDown(document.activeElement!,{key,ctrlKey:key==='d'||key==='z'});
  }
  fireEvent.paste(window,{clipboardData:{getData:()=>'不能添加到画布'}});
  fireEvent.keyDown(window,{key:'Escape',isComposing:true});
  fireEvent.keyDown(window,{key:'Escape',keyCode:229});
  expect(current().nodes.map(n=>n.title)).toEqual(['参考图','镜头']);
  expect(menu.isConnected).toBe(true);
  fireEvent.keyDown(window,{key:'Escape'});
  expect(menu.isConnected).toBe(false);
  expect(document.activeElement).toBe(more);
  expect(image.classList.contains('is-selected')).toBe(true);
  fireEvent.keyDown(window,{key:'Delete'});
  expect(current().nodes.map(n=>n.title)).toEqual(['镜头']);
});

it('locks phone ports on a legacy row even when a drag changes its dominant direction', () => {
  const {image,stage,current} = mount(true);
  const path = () => screen.getByLabelText('素材关联线').querySelector('path')!.getAttribute('d');
  expect(path()).toBe('M430,285 C510,285 380,285 460,285');
  expect(image.hasAttribute('data-phone')).toBe(true);
  expect(image.hasAttribute('data-vertical')).toBe(false);
  fireEvent.pointerDown(image,{button:0,pointerId:2,clientX:200,clientY:170});
  fireEvent.pointerMove(stage,{pointerId:2,clientX:530,clientY:550});
  fireEvent.pointerUp(stage,{pointerId:2});
  expect(current().nodes[0]).toMatchObject({x:460,y:530});
  expect(path()).toMatch(/^M760,665 /);
  expect(image.hasAttribute('data-vertical')).toBe(false);
});

it('handles wheel gestures on a poster while deferring to an active native video player', () => {
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  const {current} = mount(false,true);
  const video = screen.getByRole('article',{name:'镜头'}).querySelector('video')!;
  const wheel = () => fireEvent.wheel(video,{deltaY:-120,clientX:510,clientY:230,cancelable:true});
  expect(video.controls).toBe(false);
  expect(wheel()).toBe(false);
  fireEvent(window,new Event('pagehide'));
  const zoom = current().view.zoom;
  expect(zoom).toBeGreaterThan(1);
  fireEvent.click(screen.getByLabelText('播放视频 镜头'));
  expect(video.controls).toBe(true);
  expect(wheel()).toBe(true);
  fireEvent(window,new Event('pagehide'));
  expect(current().view.zoom).toBe(zoom);
});
