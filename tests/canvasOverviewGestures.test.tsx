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

function dragBlank(stage: HTMLElement, from: [number, number], to: [number, number], options: PointerEventInit = {}) {
  const pointer = { pointerId: 14, pointerType: 'mouse', button: 0, ...options };
  fireEvent.pointerDown(stage, { ...pointer, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(stage, { ...pointer, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(stage, { ...pointer, clientX: to[0], clientY: to[1] });
}

function selectedCards(stage: HTMLElement) {
  return Array.from(stage.querySelectorAll('.studio-node.is-selected'), el => el.getAttribute('aria-label'));
}

it.each(['Backspace', 'Delete'])('disconnects just the clicked wire with %s and undo restores its prompt marker', key => {
  const first = { ...newNode('image', { x: 0, y: 80 }), src: '/api/media/one' };
  const second = { ...newNode('image', { x: 0, y: 500 }), src: '/api/media/two' };
  const video = { ...newNode('video', { x: 800, y: 80 }), generator: true };
  const edges = [{ id: 'a', from: first.id, to: video.id }, { id: 'b', from: second.id, to: video.id }];
  const draft = { kind: 'video' as const, prompt: '露西 @Image1 走向 @Image2', model: '', ratio: '16:9', resolution: '720p', seconds: 5,
    referenceBindings: { 图片1: first.id, 图片2: second.id } };
  const nodes = [first, second, video];
  const { stage, current } = mount({ ...newDocument(), nodes, edges, drafts: { [video.id]: draft }, view: { x: 40, y: 30, zoom: .5 } });
  // First connection runs at y = 215 in world coordinates.
  dragBlank(stage, [300, 138], [300, 138]);
  expect(screen.getByLabelText('已选中的连线')).toBeTruthy();
  fireEvent.keyDown(stage, { key });
  expect(current().edges).toEqual([edges[1]]);
  expect(current().nodes).toMatchObject(nodes);
  const prompt = current().drafts![video.id].prompt;
  expect(prompt).toContain('露西');
  expect(prompt).not.toContain('@Image1');
  expect(prompt).toContain('@Image2');
  fireEvent.keyDown(stage, { key: 'z', ctrlKey: true });
  expect(current().edges).toEqual(edges);
  expect(current().drafts![video.id].prompt).toEqual(draft.prompt);
  dragBlank(stage, [300, 138], [100, 70]);
  expect(screen.queryByLabelText('已选中的连线')).toBeNull();
  expect(selectedCards(stage)).toEqual([first.title]);
});

it('preserves the selected set for the context menu and supports paste at the cursor', () => {
  const nodes = [100, 460].map((x, i) => ({ ...newNode('image', { x, y: 100 }), title: '图' + i, src: '/api/media/' + i }));
  const { stage, current } = mount({ ...newDocument(), nodes });
  dragBlank(stage, [43, 66], [800, 441]);
  fireEvent.contextMenu(screen.getByRole('article', { name: '图1' }), { clientX: 520, clientY: 230 });
  expect(screen.getByRole('menuitem', { name: '新建视频并连线' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: '复制' }));
  fireEvent.contextMenu(stage, { clientX: 821, clientY: 477 });
  fireEvent.click(screen.getByRole('menuitem', { name: '粘贴 2 个节点' }));
  expect(current().nodes).toHaveLength(4);
  expect(current().nodes.slice(0, 2)).toMatchObject(nodes);
  expect(current().nodes[2]).toMatchObject({ x: 491, y: 342 });
});

it('explains the current controls and does not apply shortcuts while help is open', () => {
  const { stage, current } = mount(newDocument());
  fireEvent.keyDown(stage, { key: '?', shiftKey: true });
  const help = screen.getByRole('dialog', { name: '画布操作帮助' });
  expect(help.textContent).toContain('左键拖动空白处');
  expect(help.textContent).toContain('空格 + 拖动');
  expect(help.textContent).toContain('批量连线');
  fireEvent.keyDown(window, { key: 't' });
  expect(current().nodes).toHaveLength(0);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('selects intersecting cards in reverse at half zoom, adds with Shift-drag and toggles with Shift-click', () => {
  const nodes = [100, 500, 900].map((x, i) => ({ ...newNode('image', { x, y: 120 }), title: '图' + i }));
  const view = { x: 60, y: 60, zoom: .5 };
  const { stage, current } = mount({ ...newDocument(), nodes, view });
  // Visible X ranges are 110–260, 310–460 and 510–660. Neither of the first two is fully enclosed.
  dragBlank(stage, [355, 292], [190, 180]);
  expect(selectedCards(stage)).toEqual(['图0', '图1']);
  dragBlank(stage, [680, 300], [540, 170], { shiftKey: true });
  expect(selectedCards(stage)).toEqual(['图0', '图1', '图2']);
  const second = screen.getByRole('article', { name: '图1' });
  const click = { button: 0, pointerId: 15, shiftKey: true, clientX: 330, clientY: 150 };
  fireEvent.pointerDown(second, click);
  fireEvent.pointerUp(stage, click);
  expect(selectedCards(stage)).toEqual(['图0', '图2']);
  dragBlank(stage, [290, 90], [465, 260]);
  expect(selectedCards(stage)).toEqual(['图1']);
  expect(current().view).toEqual(view);
  expect(current().nodes).toEqual(nodes);
  expect((screen.getByRole('button', { name: '撤销', exact: true }) as HTMLButtonElement).disabled).toBe(true);
});

it.each(['Escape', 'pointercancel'])('restores the selection after %s during a default marquee', cancel => {
  const nodes = [120, 540].map((x, i) => ({ ...newNode('image', { x, y: 160 }), title: '图' + i }));
  const { stage, current } = mount({ ...newDocument(), nodes });
  dragBlank(stage, [90, 100], [450, 460]);
  expect(selectedCards(stage)).toEqual(['图0']);
  const pointer = { button: 0, pointerId: 3 };
  fireEvent.pointerDown(stage, { ...pointer, clientX: 500, clientY: 100 });
  fireEvent.pointerMove(stage, { ...pointer, clientX: 880, clientY: 460 });
  expect(stage.querySelector('.studio-marquee')).toBeTruthy();
  if (cancel === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
  else fireEvent.pointerCancel(stage, pointer);
  fireEvent.pointerUp(stage, { ...pointer, clientX: 880, clientY: 460 });
  expect(stage.querySelector('.studio-marquee')).toBeNull();
  expect(selectedCards(stage)).toEqual(['图0']);
  expect(current().view).toEqual({ x: 0, y: 0, zoom: 1 });
});

it('uses H to pan and V to select, keeps single-finger panning and permits touch selection in B mode', () => {
  const node = newNode('image', { x: 120, y: 160 });
  const { stage, current } = mount({ ...newDocument(), nodes: [node] });
  fireEvent.keyDown(window, { key: 'h' });
  dragBlank(stage, [10, 10], [70, 40]);
  expect(current().view).toEqual({ x: 60, y: 30, zoom: 1 });
  fireEvent.keyDown(window, { key: 'v' });
  dragBlank(stage, [10, 10], [530, 500]);
  expect(selectedCards(stage)).toEqual([node.title]);
  dragBlank(stage, [10, 10], [40, 30], { pointerType: 'touch' });
  expect(current().view).toEqual({ x: 90, y: 50, zoom: 1 });
  expect(selectedCards(stage)).toEqual([node.title]);
  dragBlank(stage, [20, 20], [80, 80]);
  expect(selectedCards(stage)).toEqual([]);
  fireEvent.keyDown(window, { key: 'b' });
  dragBlank(stage, [20, 20], [560, 510], { pointerType: 'touch' });
  expect(selectedCards(stage)).toEqual([node.title]);
  expect(current().view).toEqual({ x: 90, y: 50, zoom: 1 });
  expect(current().nodes[0]).toMatchObject(node);
});

it('replaces a touch marquee with a pinch without changing the original selection', () => {
  const node = newNode('image', { x: 120, y: 160 });
  const { stage, current } = mount({ ...newDocument(), nodes: [node] });
  dragBlank(stage, [40, 70], [500, 490]);
  fireEvent.keyDown(window, { key: 'b' });
  const first = { button: 0, pointerType: 'touch', pointerId: 1, clientX: 500, clientY: 80 };
  const second = { ...first, pointerId: 2, clientX: 660 };
  fireEvent.pointerDown(stage, first);
  fireEvent.pointerMove(stage, { ...first, clientX: 560 });
  expect(stage.querySelector('.studio-marquee')).toBeTruthy();
  fireEvent.pointerDown(stage, second);
  expect(stage.querySelector('.studio-marquee')).toBeNull();
  fireEvent.pointerMove(stage, { ...second, clientX: 760 });
  fireEvent.pointerUp(stage, { ...second, clientX: 760 });
  fireEvent.pointerUp(stage, { ...first, clientX: 560 });
  expect(current().view.zoom).toBeCloseTo(2);
  expect(selectedCards(stage)).toEqual([node.title]);
  expect(current().nodes[0]).toMatchObject(node);
});

it('respects input method shortcuts, ignores repeated creation and releases temporary pan on blur', () => {
  const node = newNode('image', { x: 120, y: 160 });
  const { stage, current } = mount({ ...newDocument(), nodes: [node] });
  expect(fireEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true })).toBe(true);
  fireEvent.keyDown(window, { key: 'h', isComposing: true });
  fireEvent.keyDown(window, { key: 't', repeat: true });
  expect(stage.classList.contains('is-hand')).toBe(false);
  expect(current().nodes).toEqual([node]);
  fireEvent.keyDown(window, { key: ' ', code: 'Space' });
  expect(stage.classList.contains('is-hand')).toBe(true);
  fireEvent.blur(window);
  expect(stage.classList.contains('is-hand')).toBe(false);
  dragBlank(stage, [40, 70], [500, 490]);
  expect(selectedCards(stage)).toEqual([node.title]);
});

it('fits all or only selected cards with Shift+1/2 and zooms with Ctrl or Command without moving the cards', () => {
  const near = newNode('image', { x: 150, y: 160 });
  const far = newNode('video', { x: 2400, y: 160 });
  const { stage, current } = mount({ ...newDocument(), nodes: [near, far] });
  dragBlank(stage, [80, 100], [500, 500]);
  expect(selectedCards(stage)).toEqual([near.title]);
  fireEvent.keyDown(window, { key: '!', code: 'Digit1', shiftKey: true });
  const all = current().view;
  expect(all.zoom).toBeLessThan(.5);
  fireEvent.keyDown(window, { key: '@', code: 'Digit2', shiftKey: true });
  const focused = current().view;
  expect(focused.zoom).toBeGreaterThan(all.zoom);
  expect((near.x + near.width / 2) * focused.zoom + focused.x).toBeGreaterThan(200);
  expect((near.x + near.width / 2) * focused.zoom + focused.x).toBeLessThan(800);
  expect(fireEvent.keyDown(window, { key: '=', code: 'Equal', ctrlKey: true })).toBe(false);
  const zoomed = current().view.zoom;
  expect(zoomed).toBeGreaterThan(focused.zoom);
  expect(fireEvent.keyDown(window, { key: '-', code: 'Minus', metaKey: true })).toBe(false);
  expect(current().view.zoom).toBeLessThan(zoomed);
  expect(fireEvent.keyDown(window, { key: '1', code: 'Digit1', ctrlKey: true })).toBe(false);
  expect(current().view.zoom).toBeCloseTo(1);
  expect(current().nodes).toMatchObject([near, far]);
  expect(selectedCards(stage)).toEqual([near.title]);
});

it('ungroups selected cards with Ctrl+Shift+G, keeps other groups and allows undo', () => {
  const nodes = [100, 450, 800, 1150].map((x, i) => ({
    ...newNode('image', { x, y: 150 }), title: '图' + i, group: i < 2 ? 'first' : 'second',
  }));
  const { stage, current } = mount({ ...newDocument(), nodes });
  dragBlank(stage, [60, 70], [760, 470]);
  expect(selectedCards(stage)).toEqual(['图0', '图1']);
  expect(fireEvent.keyDown(window, { key: 'G', code: 'KeyG', ctrlKey: true, shiftKey: true })).toBe(false);
  expect(current().nodes.map(node => node.group)).toEqual([undefined, undefined, 'second', 'second']);
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  expect(current().nodes).toMatchObject(nodes);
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
