// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, newSection, type CanvasDocument } from '../client/src/canvas/model';
import { contentApi } from '../client/src/api/content';
import { streamGeneration } from '../client/src/canvas/generation';

vi.mock('../client/src/api/content', () => ({ contentApi: { getById: vi.fn() } }));
vi.mock('../client/src/canvas/generation', async original => ({
  ...await original<typeof import('../client/src/canvas/generation')>(), streamGeneration: vi.fn(),
}));

const capture = HTMLElement.prototype.setPointerCapture;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  HTMLElement.prototype.setPointerCapture = capture;
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function mount(doc: CanvasDocument) {
  let latest = doc;
  render(<MemoryRouter><CanvasStudio initial={doc} projects={[doc]} status="已保存"
    onChange={next => { latest = next; }} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  return { current: () => latest, stage: screen.getByLabelText('无限画布编辑区') };
}

it.each(['drag', 'alt-drag', 'alt-section'])('keeps a receipt arriving between pointer-down and the first %s movement through undo and redo', async kind => {
  let complete!: (response: any) => void;
  vi.mocked(contentApi.getById).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const ref = {...newNode('image',{x:120,y:150}),title:'原始参考图',src:'/api/media/ref'};
  const previous = {id:'take-1',src:'/api/media/first',prompt:'第一版',createdAt:1,contentId:811};
  const job = {status:'running' as const,requestId:'overview-request-812',contentId:812};
  const target = {...newNode('video',{x:520,y:150},'第二版'),title:'原始视频',versions:[previous],job};
  const section = newSection({x:80,y:90},{width:820,height:410},1,'分镜');
  const link = {id:'source-target',from:ref.id,to:target.id};
  const {stage,current} = mount({...newDocument(),nodes:[ref,target],edges:[link],sections:[section],view:{x:0,y:0,zoom:.15}});
  const sectionDrag = kind === 'alt-section';
  const altKey = kind !== 'drag';
  const start = sectionDrag ? screen.getByLabelText('分区名称') : screen.getByRole('article',{name:ref.title});
  const pointer = {button:0,pointerId:5,altKey};
  fireEvent.pointerDown(start,{...pointer,clientX:30,clientY:sectionDrag ? 10 : 36});
  await act(async () => { complete({status:'completed',resultUrl:'/api/media/second'}); });
  const receipt = () => current().nodes.find(n => n.id === target.id)!;
  expect(receipt().job).toMatchObject({...job,status:'done'});
  const versions = receipt().versions;
  expect(versions).toMatchObject([previous,{src:'/api/media/second',prompt:'第二版',contentId:812,requestId:job.requestId}]);
  const checkReceipt = () => {
    expect(receipt()).toMatchObject({src:'/api/media/second',job:{...job,status:'done'},versions});
    expect(current().edges).toContainEqual(link);
    expect(current().nodes.filter(n => n.job?.status === 'running')).toHaveLength(0);
  };

  fireEvent.pointerMove(stage,{...pointer,clientX:75,clientY:sectionDrag ? 25 : 51});
  fireEvent.pointerUp(stage,{...pointer,clientX:75,clientY:sectionDrag ? 25 : 51});
  checkReceipt();
  const count = sectionDrag ? 4 : altKey ? 3 : 2;
  expect(current().nodes).toHaveLength(count);
  const moved = current().nodes.find(n => n.title === ref.title + (altKey ? ' 副本' : ''));
  expect(moved).toMatchObject({x:420,y:250});
  if (sectionDrag) {
    expect(current().sections).toHaveLength(2);
    const copy = current().nodes.find(n => n.title === target.title + ' 副本');
    expect(copy).toBeDefined();
    expect(current().edges).toContainEqual(expect.objectContaining({from:moved!.id,to:copy!.id}));
  }

  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  checkReceipt();
  expect(current().nodes).toHaveLength(2);
  expect(current().nodes[0]).toMatchObject({id:ref.id,x:120,y:150});
  expect(current().edges).toEqual([link]);
  expect(current().sections).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
  checkReceipt();
  expect(current().nodes).toHaveLength(count);
  expect(current().nodes.find(n => n.id === moved!.id)).toMatchObject({x:420,y:250});
  expect(contentApi.getById).toHaveBeenCalledTimes(1);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('links by the original ports at 15% and undoes just the edge without changing either node', () => {
  const source = {...newNode('image',{x:100,y:200}),title:'参考源',src:'/api/media/shore'};
  const target = {...newNode('video',{x:900,y:200}),title:'生成目标'};
  const view = {x:40,y:60,zoom:.15};
  // Activate the overview path without mounting a large board or loading real media.
  const distant = Array.from({length:58},(_,i) => newNode('text',{x:20000,y:500*i}));
  const {stage,current} = mount({...newDocument(),nodes:[source,target,...distant],view});
  expect(screen.getAllByRole('article')).toHaveLength(2);
  const pointer = {button:0,pointerId:3};
  const card = screen.getByRole('article',{name:source.title});
  fireEvent.pointerDown(card,{...pointer,clientX:70,clientY:110});
  fireEvent.pointerUp(stage,{...pointer,clientX:70,clientY:110});
  const port = screen.getByRole('button',{name:'从 参考源 连接'});
  const y = view.y + (source.y + source.height/2) * view.zoom;
  const from = {...pointer,clientX:view.x + (source.x + source.width) * view.zoom,clientY:y};
  const to = {...pointer,clientX:view.x + target.x * view.zoom,clientY:y};
  fireEvent.pointerDown(port,from);
  fireEvent.pointerMove(stage,to);
  fireEvent.pointerUp(stage,to);
  fireEvent.click(port,{detail:1});
  expect(current().edges).toEqual([expect.objectContaining({from:source.id,to:target.id})]);
  expect(screen.queryByTestId('connection-preview')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  expect(current().edges).toHaveLength(0);
  expect(current().view).toEqual(view);
  expect(current().nodes).toHaveLength(60);
  expect(current().nodes.slice(0,2)).toMatchObject([source,target]);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it.each(['section', 'box'])('does not commit a pending %s after Escape and a late pointer move/up', kind => {
  const node = {...newNode('image',{x:200,y:150}),title:'保留素材',src:'/api/media/ref'};
  const {stage,current} = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
  const preview = () => stage.querySelector(kind === 'section' ? '.studio-section-draft' : '.studio-marquee');
  fireEvent.click(screen.getByRole('button',{name:kind === 'section' ? '划定分区' : '框选工具'}));
  fireEvent.pointerDown(stage,{button:0,pointerId:10,clientX:120,clientY:100});
  fireEvent.pointerMove(stage,{pointerId:10,clientX:600,clientY:500});
  expect(preview()).toBeTruthy();
  fireEvent.keyDown(window,{key:'Escape'});
  expect(preview()).toBeNull();
  fireEvent.pointerMove(stage,{pointerId:10,clientX:630,clientY:530});
  fireEvent.pointerUp(stage,{pointerId:10,clientX:630,clientY:530});
  expect(preview()).toBeNull();
  expect(current().sections ?? []).toHaveLength(0);
  expect(current().nodes).toEqual([node]);
  expect(screen.queryByLabelText('所选素材操作')).toBeNull();
  expect(screen.queryByLabelText('所选分区操作')).toBeNull();
  expect((screen.getByRole('button',{name:'撤销',exact:true}) as HTMLButtonElement).disabled).toBe(true);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('clears a cancelled touch marquee without selecting the enclosed nodes', () => {
  const node = newNode('text',{x:220,y:160},'分镜');
  const {stage,current} = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
  const touch = {pointerId:8,pointerType:'touch',button:0};
  fireEvent.click(screen.getByRole('button',{name:'框选工具'}));
  fireEvent.pointerDown(stage,{...touch,clientX:120,clientY:100});
  fireEvent.pointerMove(stage,{...touch,clientX:610,clientY:480});
  expect(stage.querySelector('.studio-marquee')).toBeTruthy();
  fireEvent.pointerCancel(stage,touch);
  expect(stage.querySelector('.studio-marquee')).toBeNull();
  expect(screen.queryByLabelText('所选素材操作')).toBeNull();
  expect(current().nodes).toEqual([node]);
});
