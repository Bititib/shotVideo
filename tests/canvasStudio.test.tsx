// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GeneratorPanel from '../client/src/canvas/GeneratorPanel';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newDocument, newNode, newSection, parseDocument, type CanvasDocument } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';
import { referenceDataUrl, streamGeneration } from '../client/src/canvas/generation';
import { prepareMediaSubmission } from '../shared/mediaReferences';
import { bindReferences } from '../client/src/canvas/referenceMentions';
import { planSmartReferences } from '../client/src/canvas/smartReferences';
import * as localLibrary from '../client/src/utils/idb';
import * as normalization from '../client/src/utils/imageNormalization';
import { analysisApi } from '../client/src/api/analysis';
import { cropBounds } from '../client/src/canvas/ImageTools';
import { readVideoDuration } from '../client/src/canvas/videoInputs';
import { fetchVideoModels } from '../client/src/api/video';
import { contentApi } from '../client/src/api/content';
import { fetchImageModels, downloadGeneratedImage } from '../client/src/api/imageGen';
import { MJ_MODEL_ID, mjLimits } from '../shared/mj';

vi.mock('../client/src/api/imageGen', async importOriginal => ({ ...await importOriginal<typeof import('../client/src/api/imageGen')>(),
  getCachedImageModels: () => [], fetchImageModels: vi.fn().mockResolvedValue([{ id: 'test-image', name: 'Test Image', available: true, maxReferenceImages: 5 }]), downloadGeneratedImage: vi.fn() }));
vi.mock('../client/src/api/video', () => ({ getCachedVideoModels: () => [], fetchVideoQuote: vi.fn(async (model, resolution, seconds) => ({ model, resolution, seconds, cost: 1, billingType: 'per_call' })), fetchVideoModels: vi.fn().mockResolvedValue([{ id: 'ad-seedance-2.5-480p', name: 'AD Multi', available: true, rates: { '480p': 1 }, allowedSeconds: [5] }, { id: 'test-video', name: 'Test Video', available: true, rates: { '720p': 1 }, allowedSeconds: [5] }, { id: 'veo-omni-flash-video-edit', name: 'Test Video Edit', available: true, rates: { '720p': 1 }, allowedSeconds: [10] }]) }));
vi.mock('../client/src/canvas/videoInputs', async importOriginal => ({ ...await importOriginal<any>(), readVideoDuration: vi.fn().mockResolvedValue(8) }));
vi.mock('../client/src/api/content', () => ({ contentApi: { getById: vi.fn().mockResolvedValue({ status: 'processing' }) } }));
vi.mock('../client/src/api/analysis', () => ({ getCachedTtsModels: () => [], analysisApi: { getTtsModels: vi.fn().mockResolvedValue([{ modelId: 'test-tts', displayName: 'Test Voice', voices: ['Zephyr'] }]), generateTts: vi.fn().mockResolvedValue({ mimeType: 'audio/wav', audioBase64: 'aGVsbG8=' }) } }));
vi.mock('../client/src/canvas/generation', async importOriginal => ({ ...await importOriginal<any>(), referenceDataUrl: vi.fn().mockResolvedValue('data:image/png;base64,aGVsbG8='), streamGeneration: vi.fn() }));

beforeEach(() => {
  localStorage.setItem('token', 'canvas-test-session');
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId: number; constructor(type: string, init: any) { super(type, init); this.pointerId = init?.pointerId ?? 1; } });
  HTMLElement.prototype.setPointerCapture = vi.fn();
  useAuthStore.setState({ user: { id: 1 } as any, isAuthenticated: true, isLoading: false });
});
afterEach(() => { localStorage.removeItem('token'); cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function openSelectedComposer() {
  fireEvent.click(within(screen.getByRole('toolbar', {name:'所选素材操作'})).getByRole('button', {name:'创作',exact:true}));
}

function mount(initial = newDocument(), projects = [initial]) {
  let current = initial;
  const onChange = vi.fn((doc: CanvasDocument) => { current = doc; });
  render(<MemoryRouter><CanvasStudio initial={initial} projects={projects} status="已保存" onChange={onChange} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
  return { current: () => current, onChange };
}

function controlledFrames() {
  let id = 0;
  const pending = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { pending.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key));
  return () => act(() => { const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(callback => callback(16)); });
}

describe('borderless media in saved layouts', () => {
  const image = {...newNode('image',{x:0,y:0}),title:'参考图',width:320,height:200,src:'/api/media/image'};
  const movie = {...newNode('video',{x:500,y:0}),title:'竖版',width:400,height:200,src:'/api/media/clip'};
  const edge = {id:'ref',from:image.id,to:movie.id};
  const path = () => screen.getByLabelText('素材关联线').querySelector('path')?.getAttribute('d');
  function load(el: Element, width: number, height: number) {
    Object.defineProperties(el,{naturalWidth:{value:width,configurable:true},naturalHeight:{value:height,configurable:true}});
    fireEvent.load(el);
  }

  it('centers thumbnails and posters, corrects dimensions at playback and never edits the project', () => {
    const flush = controlledFrames();
    const board = mount({...newDocument(),nodes:[image,{...movie,ratio:'16:9'}],edges:[edge]});
    const photo = screen.getByRole('article',{name:image.title});
    const clip = screen.getByRole('article',{name:movie.title});
    const poster = clip.querySelector('img')!;
    load(photo.querySelector('img')!,1600,800);
    load(poster,320,640);
    flush();
    expect(photo.style.top).toBe('20px');
    expect(photo.style.height).toBe('160px');
    expect(clip.style.left).toBe('650px');
    expect(clip.style.width).toBe('100px');
    expect(path()).toBe('M320,100 C485,100 485,100 650,100');
    expect(photo.querySelector('.port-out')?.hasAttribute('data-connected')).toBe(true);
    expect(photo.querySelector('.port-in')?.hasAttribute('data-connected')).toBe(false);
    const video = clip.querySelector('video')!;
    Object.defineProperties(video,{videoWidth:{value:1080},videoHeight:{value:1920}});
    fireEvent.loadedMetadata(video);
    flush();
    load(poster,320,640);
    flush();
    expect(clip.querySelector('video')).toBe(video);
    expect(clip.style.width).toBe('112.5px');
    expect(path()).toMatch(/ 643\.75,100$/);
    expect(board.onChange).not.toHaveBeenCalled();
  });

  it('snaps to fitted borders under zoom and undoes only the new link', () => {
    const flush = controlledFrames();
    const board = mount({...newDocument(),nodes:[image,movie],view:{x:15,y:30,zoom:.5}});
    load(screen.getByAltText(image.title),400,800);
    flush();
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByLabelText('从 参考图 连接'),{button:0,pointerId:4,clientX:120,clientY:80});
    fireEvent.pointerMove(stage,{pointerId:4,clientX:335,clientY:80});
    expect(screen.getByTestId('connection-preview').getAttribute('d')).toMatch(/ 640,100$/);
    load(screen.getByRole('article',{name:movie.title}).querySelector('img')!,400,800);
    flush();
    const d = screen.getByTestId('connection-preview').getAttribute('d');
    expect(d).toBe('M210,100 C430,100 430,100 650,100');
    fireEvent.pointerUp(stage,{pointerId:4,clientX:335,clientY:80});
    expect(path()).toBe(d);
    expect(board.current().edges).toEqual([expect.objectContaining({from:image.id,to:movie.id})]);
    expect(board.current().nodes).toMatchObject([image,movie]);
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().edges).toHaveLength(0);
    expect(board.current().nodes).toMatchObject([image,movie]);
  });

  it('keeps vertical phone handles on the visible top and bottom', () => {
    vi.stubGlobal('matchMedia',(q:string)=>({matches:q==='(max-width: 767px)',addEventListener(){},removeEventListener(){}}));
    const flush = controlledFrames();
    const board = mount({...newDocument(),nodes:[image,{...movie,x:0,y:400}],edges:[edge]});
    load(screen.getByAltText(image.title),1600,800);
    load(screen.getByRole('article',{name:movie.title}).querySelector('img')!,1200,480);
    flush();
    expect(path()).toBe('M160,180 C160,300 200,300 200,420');
    expect(board.onChange).not.toHaveBeenCalled();
  });

  it('redraws dense canvas paths at fitted edges without mutating the layout', () => {
    const flush = controlledFrames();
    const ctx = {setTransform:vi.fn(),clearRect:vi.fn(),setLineDash:vi.fn(),beginPath:vi.fn(),moveTo:vi.fn(),bezierCurveTo:vi.fn(),stroke:vi.fn()};
    const getContext = vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(ctx as any);
    try {
      const others = Array.from({length:300},(_,i)=>({...newNode('image',{x:-2000,y:0}),id:'source'+i}));
      const board = mount({...newDocument(),nodes:[image,movie,...others],edges:[edge,...others.map(n=>({id:n.id,from:n.id,to:movie.id}))]});
      load(screen.getByAltText(image.title),400,800);
      load(screen.getByRole('article',{name:movie.title}).querySelector('img')!,400,800);
      flush();
      expect(ctx.moveTo).toHaveBeenCalledWith(210,100);
      expect(ctx.bezierCurveTo).toHaveBeenCalledWith(430,100,430,100,650,100);
      expect(board.onChange).not.toHaveBeenCalled();
    } finally { getContext.mockRestore(); }
  });

  it('resizes a portrait from its visible corner and restores the original slot and link on undo', () => {
    const flush = controlledFrames();
    const board = mount({...newDocument(),nodes:[image,movie],edges:[edge]});
    const photo = screen.getByRole('article',{name:image.title});
    load(screen.getByAltText(image.title),400,800);
    flush();
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(photo,{button:0,pointerId:1,clientX:160,clientY:100});
    fireEvent.pointerUp(stage,{pointerId:1});
    fireEvent.pointerDown(screen.getByLabelText('调整素材大小'),{button:0,pointerId:2,clientX:210,clientY:200});
    fireEvent.pointerMove(stage,{pointerId:2,clientX:260,clientY:300});
    fireEvent.pointerUp(stage,{pointerId:2});
    expect(photo.style.left).toBe('110px');
    expect(photo.style.width).toBe('150px');
    expect(path()).toMatch(/^M260,150 /);
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(path()).toMatch(/^M210,100 /);
    expect(board.current().nodes).toMatchObject([image,movie]);
  });
});

describe('uploaded media and undo history', () => {
  it.each(['past', 'future', 'pending drag', 'pending text'] as const)('retains uploaded URLs in %s snapshots without changing the edit being undone', mode => {
    controlledFrames();
    const raw = 'data:image/png;base64,aGVsbG8=';
    const photo = {...newNode('image',{x:0,y:0}),title:'上传图片',src:raw,versions:[{id:'uploaded-version',src:raw,prompt:'图片提示',createdAt:1}]};
    const note = {...newNode('text',{x:400,y:0}),text:'原始文字'};
    const initial = {...newDocument(),nodes:[photo,note],view:{x:0,y:0,zoom:1}};
    let current = initial;
    const onChange = vi.fn((next: CanvasDocument) => { current = next as typeof initial; });
    const props = {projects:[initial],status:'已保存',onChange,onCreate:vi.fn(),onSwitch:vi.fn()};
    const board = render(<MemoryRouter><CanvasStudio {...props} initial={initial}/></MemoryRouter>);
    const stage = screen.getByLabelText('无限画布编辑区');
    const move = () => {
      fireEvent.pointerMove(stage,{pointerId:1,clientX:60,clientY:30});
      fireEvent.pointerUp(stage,{pointerId:1});
    };
    if (mode === 'pending text') {
      fireEvent.focus(screen.getByLabelText('卡片文字'));
      fireEvent.change(screen.getByLabelText('卡片文字'),{target:{value:'编辑后的文字'}});
    } else {
      fireEvent.pointerDown(screen.getByRole('article',{name:photo.title}),{button:0,pointerId:1,clientX:0,clientY:0});
      if (mode !== 'pending drag') move();
      if (mode === 'future') fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    }
    const uploaded = {...current,nodes:current.nodes.map(node => node.id === photo.id ? {...node,src:'/api/media/uploaded',versions:photo.versions.map(v=>({...v,src:'/api/media/uploaded'}))} : node)};
    board.rerender(<MemoryRouter><CanvasStudio {...props} initial={uploaded}/></MemoryRouter>);
    if (mode === 'pending drag') move();
    if (mode === 'pending text') fireEvent.blur(screen.getByLabelText('卡片文字'));
    const direction = mode === 'future' ? '重做' : '撤销';
    fireEvent.click(screen.getByRole('button',{name:direction,exact:true}));
    expect(current.nodes[0]).toMatchObject({src:'/api/media/uploaded',versions:[{src:'/api/media/uploaded'}],x:mode === 'future' ? 60 : 0});
    expect(current.nodes[1].text).toBe('原始文字');
    fireEvent.click(screen.getByRole('button',{name:mode === 'future' ? '撤销' : '重做',exact:true}));
    expect(current.nodes[0]).toMatchObject({src:'/api/media/uploaded',versions:[{src:'/api/media/uploaded'}]});
    expect(current.nodes[1].text).toBe(mode === 'pending text' ? '编辑后的文字' : '原始文字');
  });
});

describe('canvas interaction scheduling', () => {
  it.each([390,1440])('keeps the saved working area of a large board after measuring a %ipx screen', width => {
    let measure!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: Function) { measure = () => callback([{contentRect:{width,height:800}}]); }
      observe() {} disconnect() {}
    });
    const nodes = Array.from({length:60}, (_,i) => newNode('image',{x:i*600,y:100}));
    const view = {x:100 - 20*600*.7,y:130,zoom:.7};
    const board = mount({...newDocument(),nodes,view});
    act(measure);
    expect(board.current().view).toEqual(view);
    expect(board.onChange).not.toHaveBeenCalled();
    cleanup();
    const blank = mount({...newDocument(),nodes,view:{x:20000,y:20000,zoom:.7}});
    act(measure);
    expect(blank.current().view.zoom).toBe(.15);
    expect(document.querySelector('.studio-node')).toBeTruthy();
  });

  it('moves one layer at 15% but commits every selected position and undoes the whole drag once', () => {
    const advance = controlledFrames();
    const nodes = Array.from({length:60}, (_,i) => ({...newNode('image',{x:100+i*600,y:500}),title:'节点'+i}));
    const board = mount({...newDocument(),nodes,view:{x:0,y:0,zoom:.15}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.keyDown(window,{key:'a',ctrlKey:true});
    const first = screen.getByRole('article',{name:nodes[0].title});
    const layer = stage.querySelector<HTMLElement>('.studio-card-layer')!;
    expect(layer.querySelectorAll('article').length).toBeLessThan(nodes.length);
    expect(first.hasAttribute('data-overview-title')).toBe(true);
    fireEvent.pointerDown(first,{button:0,pointerId:1,clientX:30,clientY:90});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:90,clientY:120});
    advance();
    expect(layer.style.transform).toBe('translate(400px,200px)');
    expect(first.style.left).toBe('100px');
    expect(board.current().nodes.at(-1)).toMatchObject({x:nodes.at(-1)!.x+400,y:700});
    fireEvent.pointerUp(stage,{pointerId:1,clientX:90,clientY:120});
    expect(layer.style.transform).toBe('');
    expect(first.style.left).toBe('500px');
    expect(board.current().nodes[0]).toMatchObject({x:500,y:700});
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes).toEqual(nodes);
    expect(first.style.left).toBe('100px');
  });

  it('does not toggle full editors repeatedly during small zoom changes around 35%', () => {
    const advance = controlledFrames();
    const nodes = Array.from({length:60}, (_,i) => newNode('image',{x:i*600,y:100}));
    const board = mount({...newDocument(),nodes,view:{x:0,y:0,zoom:.344}});
    const stage = screen.getByLabelText('无限画布编辑区');
    const zoom = (deltaY:number) => {
      fireEvent.wheel(stage,{ctrlKey:true,deltaY,clientX:0,clientY:0});
      advance();
      return board.current().view.zoom;
    };
    const first = stage.querySelector('article')!;
    expect(zoom(-20)).toBeGreaterThan(.35);
    expect(first.hasAttribute('data-overview-title')).toBe(true);
    expect(zoom(-80)).toBeGreaterThan(.4);
    expect(first.querySelector('input')).toBeTruthy();
    expect(zoom(100)).toBeLessThan(.35);
    expect(first.querySelector('input')).toBeTruthy();
    expect(zoom(100)).toBeLessThan(.3);
    expect(first.hasAttribute('data-overview-title')).toBe(true);
  });

  it('keeps bulk-selected offscreen cards unmounted while still moving the complete selection', () => {
    controlledFrames();
    const nodes=Array.from({length:20},(_,i)=>({...newNode('image',{x:i*600,y:0}),title:'大画布节点'+i}));
    const board=mount({...newDocument(),nodes,view:{x:0,y:0,zoom:1}});
    const visible=document.querySelectorAll('.studio-node').length;
    expect(visible).toBeLessThan(nodes.length);
    fireEvent.keyDown(window,{key:'a',ctrlKey:true});
    expect(screen.getByText('20 项已选')).toBeTruthy();
    expect(document.querySelectorAll('.studio-node')).toHaveLength(visible);
    fireEvent.pointerDown(screen.getByRole('article',{name:nodes[0].title}),{button:0,pointerId:1,clientX:0,clientY:0});
    fireEvent.pointerMove(screen.getByLabelText('无限画布编辑区'),{pointerId:1,clientX:60,clientY:30});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    expect(board.current().nodes.at(-1)).toMatchObject({x:nodes.at(-1)!.x+60,y:30});
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes.at(-1)).toMatchObject({x:nodes.at(-1)!.x,y:0});
  });

  it('does not publish or autosave identical background progress responses', async () => {
    vi.useFakeTimers();
    try {
      const node={...newNode('video',{x:0,y:0}),job:{status:'running' as const,contentId:123,progress:35,message:'上游仍在处理 · 35%，正在持续查询结果'}};
      vi.mocked(contentApi.getById).mockResolvedValueOnce({status:'processing',metadata:{progress:35}}).mockResolvedValueOnce({status:'processing',metadata:{progress:35}}).mockResolvedValueOnce({status:'processing',metadata:{progress:50}});
      const board=mount({...newDocument(),nodes:[node]});
      await act(async()=>{});
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(board.onChange).not.toHaveBeenCalled();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(board.onChange).toHaveBeenCalledTimes(1);
      expect(board.current().nodes[0].job?.progress).toBe(50);
    } finally {vi.useRealTimers();}
  });

  it('loads a private image thumbnail with original fallback and defers video streams until playback', async () => {
    const photo={...newNode('image',{x:0,y:0}),title:'高清图',src:'/api/media/large-image'};
    const video={...newNode('video',{x:400,y:0}),title:'视频预览',src:'/api/media/movie'};
    mount({...newDocument(),nodes:[photo,video]});
    const image=screen.getByAltText(photo.title);
    expect(image.getAttribute('src')).toBe('/api/media/large-image?preview=image');
    fireEvent.error(image);
    expect(image.getAttribute('src')).toBe(photo.src);
    const player=screen.getByRole('article',{name:video.title}).querySelector('video')!;
    expect(player.getAttribute('preload')).toBe('none');
    expect(player.getAttribute('poster')).toBe('/api/media/movie?preview=poster');
    fireEvent.click(screen.getByRole('button',{name:'下载图片 高清图'}));
    expect(downloadGeneratedImage).toHaveBeenCalledWith(photo.src,'高清图.png');
    await act(async()=>{});
  });

  it.each(['request','content'])('keeps an arriving generation result identified by %s while a drag frame is pending and movement continues', async identity => {
    controlledFrames();
    let complete!: (value: any) => void;
    vi.mocked(contentApi.getById).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const node = {...newNode('video',{x:0,y:0}),title:'拖动中完成',job:{status:'running' as const,contentId:777,requestId:identity === 'request' ? 'drag-result' : undefined}};
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('article',{name:node.title}),{button:0,pointerId:1,clientX:0,clientY:0});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:70,clientY:40});
    await act(async () => { complete({status:'completed',resultUrl:'/completed-during-drag.mp4'}); });
    expect(board.current().nodes[0]).toMatchObject({x:70,y:40,src:'/completed-during-drag.mp4',job:{status:'done'}});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:90,clientY:60});
    fireEvent.pointerUp(stage,{pointerId:1});
    expect(board.current().nodes[0]).toMatchObject({x:90,y:60,src:'/completed-during-drag.mp4',job:{status:'done'}});
    expect(screen.getByRole('button',{name:'下载视频 拖动中完成'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({x:0,y:0,src:'/completed-during-drag.mp4',job:{status:'done'}});
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({x:90,y:60,src:'/completed-during-drag.mp4',job:{status:'done'}});
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('does not revive a failed task when undoing a movement made during generation', async () => {
    controlledFrames();
    let complete!: (value: any) => void;
    vi.mocked(contentApi.getById).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const node = {...newNode('video',{x:0,y:0}),job:{status:'running' as const,contentId:778,requestId:'failed-drag'}};
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('article'),{button:0,pointerId:1,clientX:0,clientY:0});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:70,clientY:40});
    await act(async () => { complete({status:'failed',errorMessage:'素材下载失败'}); });
    fireEvent.pointerUp(stage,{pointerId:1});
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({x:0,y:0,job:{status:'error',message:'素材下载失败'}});
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('coalesces movement, flushes the last position on release and keeps one undo step', () => {
    const frame = controlledFrames();
    const a = {...newNode('image', {x:0,y:0}), title:'拖动图片', src:'/a.png'};
    const b = {...newNode('video', {x:400,y:0}), title:'固定视频', src:'/b.mp4'};
    const board = mount({...newDocument(), nodes:[a,b], edges:[{id:'edge',from:a.id,to:b.id}], view:{x:0,y:0,zoom:.5}});
    const stage = screen.getByLabelText('无限画布编辑区');
    const video = screen.getByRole('article',{name:b.title}).querySelector('video');
    fireEvent.pointerDown(screen.getByRole('article',{name:a.title}),{button:0,pointerId:1,clientX:10,clientY:10});
    for(let x=20;x<=80;x+=10) fireEvent.pointerMove(stage,{pointerId:1,clientX:x,clientY:30});
    expect(board.onChange).not.toHaveBeenCalled();
    frame();
    expect(board.onChange).toHaveBeenCalledTimes(1);
    expect(board.current().nodes[0]).toMatchObject({x:140,y:40});
    expect(screen.getByLabelText('素材关联线').querySelector('path')?.getAttribute('d')).toContain(`M${140+a.width},`);
    fireEvent.pointerMove(stage,{pointerId:1,clientX:110,clientY:40});
    fireEvent.pointerUp(stage,{pointerId:1});
    expect(board.onChange).toHaveBeenCalledTimes(2);
    expect(board.current().nodes[0]).toMatchObject({x:200,y:60});
    frame(); expect(board.onChange).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('article',{name:b.title}).querySelector('video')).toBe(video);
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({x:0,y:0});
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({x:200,y:60});
  });

  it('accumulates wheel deltas in a frame and saves pending movement before pagehide', () => {
    const frame = controlledFrames();
    const board = mount({...newDocument(),view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    for(let i=0;i<12;i++) fireEvent.wheel(stage,{deltaX:3,deltaY:4,deltaMode:0});
    expect(board.onChange).not.toHaveBeenCalled(); frame();
    expect(board.onChange).toHaveBeenCalledTimes(1);
    expect(board.current().view).toEqual({x:-36,y:-48,zoom:1});
    fireEvent.wheel(stage,{deltaX:3,deltaY:4,deltaMode:0});
    fireEvent(window,new Event('pagehide'));
    expect(board.current().view).toEqual({x:-39,y:-52,zoom:1});
    frame(); expect(board.onChange).toHaveBeenCalledTimes(2);
  });

  it('retains an unfinished move when an immediate edit supersedes its scheduled frame', () => {
    const frame = controlledFrames();
    const node = newNode('text',{x:0,y:0});
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('article'),{button:0,pointerId:1,clientX:0,clientY:0});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:70,clientY:40});
    fireEvent.change(screen.getByLabelText('卡片文字'),{target:{value:'移动后仍保留文字'}});
    frame(); fireEvent.pointerUp(stage,{pointerId:1});
    expect(board.onChange).toHaveBeenCalledTimes(1);
    expect(board.current().nodes[0]).toMatchObject({x:70,y:40,text:'移动后仍保留文字'});
  });

  it('keeps the zoom anchor and all wheel deltas while leaving editor scrolling alone', () => {
    const frame = controlledFrames();
    const node = newNode('text',{x:0,y:0});
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    for(let i=0;i<5;i++) fireEvent.wheel(stage,{ctrlKey:true,deltaY:-20,clientX:200,clientY:150});
    fireEvent.wheel(screen.getByLabelText('卡片文字'),{deltaY:100});
    frame();
    const view = board.current().view;
    expect(view.zoom).toBeCloseTo(Math.exp(.2));
    expect((200-view.x)/view.zoom).toBeCloseTo(200);
    expect((150-view.y)/view.zoom).toBeCloseTo(150);
    expect(board.onChange).toHaveBeenCalledTimes(1);
  });

  it('saves the final resize in world coordinates and can undo it', () => {
    controlledFrames();
    const node = newNode('image',{x:0,y:0});
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:.5}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('article'),{button:0,pointerId:1});
    fireEvent.pointerUp(stage,{pointerId:1});
    fireEvent.pointerDown(screen.getByLabelText('调整素材大小'),{button:0,pointerId:2,clientX:100,clientY:100});
    fireEvent.pointerMove(stage,{pointerId:2,clientX:140,clientY:120});
    fireEvent.pointerUp(stage,{pointerId:2});
    expect(board.current().nodes[0]).toMatchObject({width:node.width+80,height:node.height+40});
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes[0]).toMatchObject({width:node.width,height:node.height});
  });

  it.each(['pointerCancel','lostPointerCapture','blur','unmount'] as const)('flushes pending movement on %s', finish => {
    const frame = controlledFrames();
    const board = mount({...newDocument(),view:{x:0,y:0,zoom:1}});
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(stage,{button:1,pointerId:1,clientX:0,clientY:0});
    fireEvent.pointerMove(stage,{pointerId:1,clientX:70,clientY:40});
    if(finish === 'unmount') cleanup();
    else if(finish === 'blur') fireEvent.blur(window);
    else fireEvent[finish](stage,{pointerId:1});
    expect(board.current().view).toEqual({x:70,y:40,zoom:1});
    expect(board.onChange).toHaveBeenCalledTimes(1);
    frame(); expect(board.onChange).toHaveBeenCalledTimes(1);
  });

  it('uses the latest hand mode for a memoized text card', () => {
    controlledFrames();
    const node = newNode('text',{x:0,y:0});
    const board = mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    fireEvent.keyDown(window,{key:'h'});
    fireEvent.pointerDown(screen.getByLabelText('卡片文字'),{button:0,pointerId:1,clientX:10,clientY:10});
    fireEvent.pointerMove(screen.getByLabelText('无限画布编辑区'),{pointerId:1,clientX:80,clientY:50});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    expect(board.current().view).toEqual({x:70,y:40,zoom:1});
    expect(board.current().nodes[0]).toMatchObject({x:0,y:0});
  });
});

describe('canvas user workflows', () => {
  it('downloads a video directly from an unselected node through the existing attachment endpoint', async () => {
    const node = {...newNode('video',{x:100,y:100}),title:'生成视频',src:'https://media.example.test/result.mp4?signature=test'};
    const board=mount({...newDocument(),nodes:[node]});
    let href='';
    const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(){href=this.href;});
    try {
      const button=within(screen.getByRole('article',{name:node.title})).getByRole('button',{name:'下载视频 生成视频'});
      fireEvent.pointerDown(button,{button:0,pointerId:1});fireEvent.pointerUp(button,{pointerId:1});fireEvent.click(button);
      const url=new URL(href);
      expect(url.pathname).toBe('/api/video/download');expect(url.searchParams.get('url')).toBe(node.src);expect(url.searchParams.get('filename')).toBe('生成视频.mp4');
      expect(click).toHaveBeenCalledTimes(1);expect(screen.queryByLabelText('创作面板')).toBeNull();
      expect(screen.queryByRole('toolbar',{name:'所选素材操作'})).toBeNull();expect(board.current().nodes[0]).toMatchObject({x:100,y:100});
      expect(streamGeneration).not.toHaveBeenCalled();
    } finally {click.mockRestore();}
    await act(async()=>{});
  });
  it.each([['image','图片','png'],['video','视频','mp4'],['audio','音频','wav']] as const)('downloads private %s media from its own node using the authenticated helper', async (kind,label,extension) => {
    const node={...newNode(kind,{x:100,y:100}),title:'当前结果',src:'/api/media/private-result'};
    mount({...newDocument(),nodes:[node]});
    fireEvent.click(within(screen.getByRole('article',{name:node.title})).getByRole('button',{name:`下载${label} 当前结果`}));
    expect(downloadGeneratedImage).toHaveBeenCalledWith(node.src,`当前结果.${extension}`);
    expect(streamGeneration).not.toHaveBeenCalled();await act(async()=>{});
  });
  it('keeps unfinished nodes without a result free of download buttons', async () => {
    const node={...newNode('video',{x:100,y:100}),title:'等待结果',job:{status:'running' as const,requestId:'waiting',message:'正在生成',progress:30}};
    mount({...newDocument(),nodes:[node]});
    expect(within(screen.getByRole('article',{name:node.title})).queryByRole('button',{name:/下载/})).toBeNull();
    await act(async()=>{});
  });
  it.each([MJ_MODEL_ID, 'Midjourney V8.2'])('selects an MJ candidate above the node, preserves all versions and connections, and can undo the choice', async modelId => {
    const versions = ['old','current'].flatMap(requestId => [1,2,3,4].map(index => ({ id: requestId + index,
      src: '/' + requestId + index + '.png', model: modelId, prompt: 'a paper boat',
      ratio: '1:1', resolution: '1K', createdAt: index, requestId })));
    const image = { ...newNode('image', { x: 250, y: 340 }), model: modelId, title: 'MJ 候选节点',
      src: '/current1.png', versions, job: { status: 'done' as const, requestId: 'current', message: '已完成' } };
    const target = { ...newNode('video', { x: 700, y: 340 }), title: '后续视频' };
    const edge = { id: 'mj-reference', from: image.id, to: target.id };
    const board = mount({ ...newDocument(), nodes: [image, target], edges: [edge] });
    fireEvent.pointerDown(screen.getByRole('article', { name: 'MJ 候选节点' }), { button:0, pointerId:1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId:1 });
    const picker = screen.getByRole('region', { name: 'MJ 候选图片' });
    expect(within(picker).getAllByRole('button')).toHaveLength(4);
    expect(within(picker).getAllByRole('img').map(image => image.getAttribute('src'))).toEqual(['/current1.png','/current2.png','/current3.png','/current4.png']);
    fireEvent.click(within(picker).getByRole('button', { name: '将第 3 张图片设为当前版本' }));
    expect(board.current().nodes[0].src).toBe('/current3.png');
    expect(board.current().nodes[0].versions).toHaveLength(8);
    expect(board.current().nodes[0]).toMatchObject({ x:250,y:340 });
    expect(board.current().edges).toEqual([edge]); expect(streamGeneration).not.toHaveBeenCalled();
    expect(board.current().drafts?.[image.id]).toMatchObject({ model:modelId,count:4 });
    expect(screen.getByRole('button', { name:'将第 3 张图片设为当前版本' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name:'撤销',exact:true }));
    expect(board.current().nodes[0].src).toBe('/current1.png');
    fireEvent.click(screen.getByRole('button', { name:'重做',exact:true }));
    expect(board.current().nodes[0].src).toBe('/current3.png');
    await act(async () => {});
  });
  it('submits one native MJ task without quality and keeps all four results in node history', async () => {
    vi.mocked(fetchImageModels).mockResolvedValueOnce([{ id: MJ_MODEL_ID, name: 'MJ', description: '', available: true, rate: 2, routingLimits: mjLimits() }]);
    const generator = { ...newNode('image', { x: 0, y: 0 }, 'a paper boat'), generator: true, model: MJ_MODEL_ID, title: 'MJ 节点' };
    const board = mount({ ...newDocument(), nodes: [generator] });
    fireEvent.pointerDown(screen.getByRole('article', { name: 'MJ 节点' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 }); openSelectedComposer();
    await waitFor(() => expect((screen.getByLabelText('生成数量') as HTMLSelectElement).value).toBe('4'));
    expect((screen.getByLabelText('生成数量') as HTMLSelectElement).disabled).toBe(true);
    expect(document.querySelector('.studio-generate-footer small')?.textContent).toContain('将预扣 ¥2 ·');
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) => cb({ type: 'complete', imageUrls: ['/one.png','/two.png','/three.png','/four.png'] }));
    fireEvent.click(screen.getByRole('button', { name: '生成图像', exact: true }));
    await waitFor(() => expect(board.current().nodes[0].job?.status).toBe('done'));
    const params = vi.mocked(streamGeneration).mock.calls[0][1];
    expect(params).toMatchObject({ model: MJ_MODEL_ID, n: 4, resolution: '1K' });
    expect(params).not.toHaveProperty('quality'); expect(streamGeneration).toHaveBeenCalledOnce();
    expect(board.current().nodes[0].versions?.map(v => v.src)).toEqual(['/one.png','/two.png','/three.png','/four.png']);
  });
  it.each([
    {status:'review',metadata:{error:'纵横科技提交结果待核实，费用保留'}},
    {status:'processing',metadata:{requiresReview:true}},
    {status:'processing',metadata:{hayaNeedsReview:true}},
  ])('stops the generating spinner for a backend review task without retrying the original submission: %j', async result => {
    vi.mocked(contentApi.getById).mockResolvedValueOnce(result);
    const node={...newNode('video',{x:0,y:0}),title:'待核实视频任务',job:{status:'running' as const,contentId:12965,message:'生成中',progress:51}};
    const board=mount({...newDocument(),nodes:[node]});
    await waitFor(()=>expect(board.current().nodes[0].job).toMatchObject({status:'interrupted',contentId:12965,message:expect.stringContaining('提交结果待核实，请在生成记录核实原任务，请勿重复提交。')}));
    expect(board.current().nodes[0].src).toBeUndefined();expect(streamGeneration).not.toHaveBeenCalled();
    expect(screen.getByRole('article',{name:node.title}).querySelector('.studio-spin')).toBeNull();
    expect(document.body.textContent).not.toContain('纵横科技');
  });
  it('hides upstream identity in restored failed nodes, tooltips and the selected composer', async () => {
    const raw='纵横科技提交失败 (400): invalid_parameters: 视频时长不符合当前模型要求';
    const node={...newNode('video',{x:0,y:0}),title:'历史失败任务',model:'test-video',job:{status:'error' as const,message:raw}};
    mount({...newDocument(),nodes:[node]});
    const safe='invalid_parameters: 视频时长不符合当前模型要求';
    expect(document.body.textContent).not.toContain('纵横科技');expect(screen.getByTitle(safe)).toBeTruthy();
    fireEvent.doubleClick(screen.getByRole('article',{name:node.title}));
    await waitFor(()=>expect(document.querySelector('.studio-job-detail')?.textContent).toContain(safe));
    expect(document.body.textContent).not.toContain('纵横科技');
  });
  it.each(['error','interrupted','running'] as const)('recovers a saved 90 percent video from %s using the backend result', async status => {
    vi.mocked(contentApi.getById).mockResolvedValueOnce({status:'completed',resultUrl:'/finished.mp4'});
    const node={...newNode('video',{x:0,y:0}),job:{status,contentId:912,message:'视频生成中 90%',progress:90}};
    const board=mount({...newDocument(),nodes:[node]});
    await waitFor(()=>expect(board.current().nodes[0].src).toBe('/finished.mp4'));
    expect(board.current().nodes[0].job).toMatchObject({status:'done',progress:100});
    expect(streamGeneration).not.toHaveBeenCalled();
  });
  it.each([false, true])('attaches only fitted bytes from two 500 MiB originals in selection order (phone=%s)', async phone => {
    vi.stubGlobal('matchMedia', () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }));
    const target = { ...newNode('video', { x: 400, y: 0 }), generator: true, title: '参考图上传目标' };
    const board = mount({ ...newDocument(), nodes: [target] });
    const files = ['首帧.png', '尾帧.png'].map(name => Object.defineProperty(
      new File(['png'], name, { type: 'image/png' }), 'size', { value: 500 * 1024 ** 2 }));
    const sources = ['data:image/jpeg;base64,YQ==', 'data:image/jpeg;base64,Yg=='];
    let release!: () => void;
    const normalize = vi.spyOn(normalization, 'normalizeImageFile').mockImplementationOnce(() =>
      new Promise(resolve => { release = () => resolve({ dataUrl: sources[0] } as normalization.NormalizedImage); }))
      .mockResolvedValueOnce({ dataUrl: sources[1] } as normalization.NormalizedImage);
    try {
      fireEvent.doubleClick(screen.getByRole('article', { name: target.title }));
      fireEvent.click(screen.getByRole('button', { name: '上传参考图片 / 视频 / 音频' }));
      fireEvent.change(screen.getByLabelText('上传节点参考素材'), { target: { files } });
      expect(normalize).toHaveBeenCalledExactlyOnceWith(files[0], expect.objectContaining({
        maxInputBytes: 500 * 1024 ** 2, maxDimension: 4096, maxOutputBytes: 3 * 1024 ** 2,
      }));
      expect((screen.getByRole('button', { name: '生成视频' }) as HTMLButtonElement).disabled).toBe(true);
      expect(board.current().edges).toHaveLength(0);
      release();
      await waitFor(() => expect(board.current().edges).toHaveLength(2));
      const attached = board.current().edges.map(edge => board.current().nodes.find(n => n.id === edge.from)!);
      expect(attached.map(n => n.src)).toEqual(sources);
      expect(attached.map(n => n.title)).toEqual(files.map(file => file.name));
      expect(streamGeneration).not.toHaveBeenCalled();
    } finally { normalize.mockRestore(); }
  });
  it('does not silently shift frame slots when an oversized reference precedes a valid image', async () => {
    const target = { ...newNode('video', { x: 400, y: 0 }), generator: true, title: '首尾帧目标' };
    const board = mount({ ...newDocument(), nodes: [target] });
    const first = Object.defineProperty(new File(['x'], 'large.png', { type: 'image/png' }), 'size', { value: 500 * 1024 ** 2 + 1 });
    const last = new File(['y'], 'last.png', { type: 'image/png' });
    const normalize = vi.spyOn(normalization, 'normalizeImageFile').mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,Yg==' } as normalization.NormalizedImage);
    try {
      fireEvent.doubleClick(screen.getByRole('article', { name: target.title }));
      fireEvent.click(screen.getByRole('button', { name: '上传参考图片 / 视频 / 音频' }));
      fireEvent.change(screen.getByLabelText('上传节点参考素材'), { target: { files: [first, last] } });
      await screen.findByText(/large.png.*500 MB/);
      expect(normalize).not.toHaveBeenCalled();
      expect(board.current().nodes).toHaveLength(1);
      expect(board.current().edges).toHaveLength(0);
      expect(streamGeneration).not.toHaveBeenCalled();
    } finally { normalize.mockRestore(); }
  });
  it('keeps audio attached to the original target without stealing selection after an async import', async () => {
    const target={...newNode('video',{x:400,y:0}),generator:true,title:'音频参考目标'};
    const other={...newNode('image',{x:0,y:0}),title:'另一个节点'};
    const board=mount({...newDocument(),nodes:[target,other]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    fireEvent.click(screen.getByRole('button',{name:'上传参考图片 / 视频 / 音频'}));
    fireEvent.change(screen.getByLabelText('上传节点参考素材'),{target:{files:[new File(['audio'],'voice.wav',{type:'audio/wav'})]}});
    fireEvent.pointerDown(screen.getByRole('article',{name:other.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    await waitFor(()=>expect(board.current().nodes).toHaveLength(3));
    expect(board.current().edges[0]).toMatchObject({from:board.current().nodes[2].id,to:target.id});
    expect(screen.getByRole('article',{name:other.title}).className).toContain('is-selected');
    expect(screen.queryByLabelText('创作面板')).toBeNull();
  });
  it('does not reselect the old audio title when the reference picker closes', async () => {
    const audio={...newNode('audio',{x:0,y:0}),title:'音频参考',src:'/voice.wav'};
    const target={...newNode('video',{x:400,y:0}),generator:true,title:'当前视频'};
    const board=mount({...newDocument(),nodes:[audio,target]});
    act(()=>{screen.getAllByLabelText('素材名称')[0].focus();});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    fireEvent.click(screen.getByRole('button',{name:'从素材库引用'}));
    fireEvent.click(screen.getByRole('button',{name:'引用为参考',exact:true}));
    expect(board.current().edges[0]).toMatchObject({from:audio.id,to:target.id});
    expect(screen.getByRole('article',{name:target.title}).className).toContain('is-selected');
    expect(screen.getByLabelText('创作类型')).toHaveProperty('value','video');
    await waitFor(()=>expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
  });
  it('distinguishes node and canvas menus and acts on the right-clicked node', async () => {
    const first = { ...newNode('image', { x: 0, y: 0 }), title: '原素材', src: '/original.png' };
    const second = { ...newNode('video', { x: 400, y: 0 }), title: '右击目标', src: '/target.mp4' };
    const board = mount({ ...newDocument(), nodes: [first, second] });
    fireEvent.pointerDown(screen.getByRole('article', { name: first.title }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    fireEvent.contextMenu(screen.getByRole('article', { name: second.title }));
    expect(screen.getByRole('menu', { name: '节点操作' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: '上传素材' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '克隆空节点' }));
    expect(board.current().nodes).toHaveLength(3);
    expect(board.current().nodes[2]).toMatchObject({ kind: 'video', generator: true });
    expect(board.current().nodes[2].src).toBeUndefined();
    fireEvent.contextMenu(screen.getByRole('article', { name: second.title }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除节点' }));
    expect(board.current().nodes.some(n => n.id === first.id)).toBe(true);
    expect(board.current().nodes.some(n => n.id === second.id)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes.some(n => n.id === second.id)).toBe(true);
    await act(async () => {});
  });
  it('uploads a context-menu asset at the clicked canvas position', async () => {
    const initial = newDocument();
    const board = mount(initial);
    fireEvent.contextMenu(screen.getByLabelText('无限画布编辑区'), { clientX: 240, clientY: 180 });
    fireEvent.click(screen.getByRole('menuitem', { name: '上传素材' }));
    expect(screen.queryByRole('menu')).toBeNull();
    const input = document.querySelector('input[accept^="image/png"]')!;
    fireEvent.change(input, { target: { files: [new File(['audio'], 'reference.wav', { type: 'audio/wav' })] } });
    await waitFor(() => expect(board.current().nodes).toHaveLength(1));
    expect(board.current().nodes[0]).toMatchObject({ kind: 'audio', x: (240-initial.view.x)/initial.view.zoom, y: (180-initial.view.y)/initial.view.zoom });
    expect(streamGeneration).not.toHaveBeenCalled();
  });
  it('clears an old upload error on retry and expires repeated failures without changing the board', async () => {
    const board = mount();
    const input = document.querySelector('input[accept^="image/png"]')!;
    const file = new File(['photo'], 'retry.jpg', { type: 'image/jpeg' });
    const normalize = vi.spyOn(normalization, 'normalizeImageFile').mockRejectedValue(new Error('暂存空间不足'));
    try {
      vi.useFakeTimers();
      const retry = () => fireEvent.change(input, { target: { files: [file] } });
      await act(async () => { retry(); });
      expect(screen.getByText(/暂存空间不足/)).toBeTruthy();
      retry();
      expect(screen.queryByText(/暂存空间不足/)).toBeNull();
      await act(async () => {});
      expect(screen.getByText(/暂存空间不足/)).toBeTruthy();
      act(() => vi.advanceTimersByTime(12001));
      expect(screen.queryByText(/暂存空间不足/)).toBeNull();
      expect(board.current().nodes).toHaveLength(0);
    } finally { vi.useRealTimers(); normalize.mockRestore(); }
  });
  it('reports failed reference files even when other files were successfully attached', async () => {
    const target = {...newNode('video',{x:400,y:0}),generator:true,title:'部分导入目标'};
    const board = mount({...newDocument(),nodes:[target]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    fireEvent.click(screen.getByRole('button',{name:'上传参考图片 / 视频 / 音频'}));
    fireEvent.change(screen.getByLabelText('上传节点参考素材'),{target:{files:[new File(['audio'],'voice.wav',{type:'audio/wav'}),new File(['bad'],'invalid.txt',{type:'text/plain'})]}});
    await waitFor(() => expect(board.current().nodes).toHaveLength(2));
    expect(board.current().edges[0]).toMatchObject({from:board.current().nodes[1].id,to:target.id});
    expect(screen.getByText(/1 个文件未能导入/).textContent).toContain('invalid.txt');
    expect(streamGeneration).not.toHaveBeenCalled();
  });
  it('uploads video and audio directly into a selected node and removes references without deleting files', async () => {
    const target = { ...newNode('video', { x: 400, y: 0 }), generator: true, title: '目标' };
    const board = mount({ ...newDocument(), nodes: [target] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '目标' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    openSelectedComposer();
    fireEvent.click(screen.getByRole('button', { name: '上传参考图片 / 视频 / 音频' }));
    fireEvent.change(screen.getByLabelText('上传节点参考素材'), { target: { files: [new File(['video'], 'motion.mp4', { type: 'video/mp4' }), new File(['audio'], 'voice.wav', { type: 'audio/wav' })] } });
    await waitFor(() => expect(board.current().nodes).toHaveLength(3));
    expect(board.current().edges.map(e => e.to)).toEqual([target.id, target.id]);
    expect(board.current().nodes.slice(1).map(n => n.kind)).toEqual(['video', 'audio']);
    expect(screen.getByLabelText('试听 voice.wav')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '移除参考 voice.wav' }));
    expect(board.current().edges).toHaveLength(1); expect(board.current().nodes).toHaveLength(3);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it.each(['reference','multimodal','video-audio-only'])('submits the full ZH reference set from canvas in %s mode',async mode=>{
    const images=mode==='video-audio-only'?[]:Array.from({length:30},(_,i)=>({...newNode('image',{x:0,y:0}),src:'/image-'+i+'.png'}));
    const videos=mode==='reference'?[]:Array.from({length:10},(_,i)=>({...newNode('video',{x:0,y:0}),src:'/motion-'+i+'.mp4'}));
    const audios=mode==='reference'?[]:Array.from({length:10},(_,i)=>({...newNode('audio',{x:0,y:0}),src:'/voice-'+i+'.mp3'}));
    const refs=[...images,...videos,...audios];
    const target={...newNode('video',{x:500,y:0}),generator:true,title:'ZH 完整素材目标'};
    vi.mocked(fetchVideoModels).mockResolvedValueOnce([{id:'ZH-TTseadanco2.5-720',name:'V6K 720p',description:'',available:true,rates:{'720p':4},allowedSeconds:[10]}]);
    const board=mount({...newDocument(),nodes:[...refs,target],edges:refs.map(n=>({id:n.id,from:n.id,to:target.id}))});
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    await waitFor(()=>expect(screen.getByText('V6K 720p',{exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'),{target:{value:'保留所有参考素材'}});
    vi.mocked(streamGeneration).mockImplementation(async(_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/zh-result.mp4'}));
    const submit=screen.getByRole('button',{name:'生成视频',exact:true});
    await waitFor(()=>expect((submit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(()=>expect(board.current().nodes.find(n=>n.id===target.id)?.job?.status).toBe('done'));
    const params=vi.mocked(streamGeneration).mock.calls[0][1];
    expect(params.model).toBe('ZH-TTseadanco2.5-720');
    expect(params.reference_images || []).toHaveLength(images.length);
    expect(params.reference_videos || []).toEqual(videos.map(n=>n.src));
    expect(params.audio_urls || []).toEqual(audios.map(n=>n.src));
  });
  it.each(['reference', 'multimodal'])('submits the complete nova reference set in %s mode using its public model ID', async mode => {
    const refs = [
      ...Array.from({ length: 9 }, (_, i) => ({ ...newNode('image', { x: 0, y: 0 }), src: '/nova-image-' + i + '.png' })),
      ...Array.from({ length: mode === 'reference' ? 0 : 3 }, (_, i) => ({ ...newNode('video', { x: 0, y: 0 }), src: '/nova-video-' + i + '.mp4' })),
      ...Array.from({ length: mode === 'reference' ? 0 : 3 }, (_, i) => ({ ...newNode('audio', { x: 0, y: 0 }), src: '/nova-audio-' + i + '.mp3' })),
    ];
    const target = { ...newNode('video', { x: 500, y: 0 }), generator: true, title: 'nova 素材目标' };
    vi.mocked(fetchVideoModels).mockResolvedValueOnce([{ id: 'sd2.5-933', name: 'sd2.5-933', description: '',
      available: true, rates: { '720p': 7 }, allowedSeconds: [4, 30] }]);
    const board = mount({ ...newDocument(), nodes: [...refs, target], edges: refs.map(n => ({ id: n.id, from: n.id, to: target.id })) });
    fireEvent.pointerDown(screen.getByRole('article', { name: target.title }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 }); openSelectedComposer();
    await waitFor(() => expect(screen.getByText('sd2.5-933', { exact: true })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '保留所有参考素材' } });
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) => cb({ type: 'complete', videoUrl: '/nova-result.mp4' }));
    const submit = screen.getByRole('button', { name: '生成视频', exact: true });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(board.current().nodes.find(n => n.id === target.id)?.job?.status).toBe('done'));
    const params = vi.mocked(streamGeneration).mock.calls[0][1];
    expect(params.model).toBe('sd2.5-933');
    expect(params.reference_images).toHaveLength(9);
    expect(params.reference_videos || []).toHaveLength(mode === 'reference' ? 0 : 3);
    expect(params.audio_urls || []).toHaveLength(mode === 'reference' ? 0 : 3);
  });
  it('blocks 10 HM DDLONG images in reference mode before creating or sending a job', async () => {
    const refs = Array.from({length:10}, (_,i) => ({...newNode('image',{x:0,y:0}),src:'/nova-'+i+'.png'}));
    const target = {...newNode('video',{x:500,y:0}),generator:true,title:'nova 超量目标'};
    vi.mocked(fetchVideoModels).mockResolvedValueOnce([{id:'sd2.5-933',name:'HM Nova',description:'',available:true,rates:{'720p':7},allowedSeconds:[30]}]);
    const board=mount({...newDocument(),nodes:[...refs,target],edges:refs.map(n=>({id:n.id,from:n.id,to:target.id}))});
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1}); openSelectedComposer();
    await waitFor(()=>expect(screen.getByText('HM Nova',{exact:true})).toBeTruthy());
    fireEvent.click(screen.getByRole('button',{name:'图片参考',exact:true}));
    fireEvent.change(screen.getByLabelText('你想创作什么？'),{target:{value:'保留所有参考素材'}});
    expect(screen.getByText('参考上限：9 张图片')).toBeTruthy();
    expect(screen.getByText('当前模式最多使用 9 张参考图片，请移除多余连线。')).toBeTruthy();
    expect((screen.getByRole('button',{name:'生成视频',exact:true}) as HTMLButtonElement).disabled).toBe(true);
    expect(streamGeneration).not.toHaveBeenCalled();
    expect(board.current().nodes.find(n=>n.id===target.id)?.job).toBeUndefined();
  });
  it('sends connected images, video and audio to multimodal generation', async () => {
    const image = { ...newNode('image', { x: 0, y: 0 }), src: '/image.png' };
    const video = { ...newNode('video', { x: 0, y: 300 }), src: '/motion.mp4' };
    const audio = { ...newNode('audio', { x: 0, y: 600 }), src: '/voice.wav' };
    const target = { ...newNode('video', { x: 500, y: 0 }), generator: true, title: '多模态目标' };
    const board = mount({ ...newDocument(), nodes: [image, video, audio, target], edges: [image, video, audio].map(n => ({ id: n.id, from: n.id, to: target.id })) });
    fireEvent.pointerDown(screen.getByRole('article', { name: target.title }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    openSelectedComposer();
    fireEvent.click(screen.getByRole('button', { name: '多模态参考' }));
    await waitFor(() => expect(screen.getByText('AD Multi', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '参考视频动作与音频节奏' } });
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) => cb({ type: 'complete', videoUrl: '/result.mp4' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '生成视频', exact: true }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '生成视频', exact: true }));
    await waitFor(() => expect(board.current().nodes[3].job?.status).toBe('done'));
    expect(streamGeneration).toHaveBeenCalledWith('video', expect.objectContaining({ model: 'ad-seedance-2.5-480p', reference_images: ['data:image/png;base64,aGVsbG8='], reference_videos: ['/motion.mp4'], audio_urls: ['/voice.wav'] }), expect.anything(), expect.anything());
    expect(board.current().nodes[1].src).toBe('/motion.mp4'); expect(board.current().nodes[2].src).toBe('/voice.wav');
  });
  it('submits the full long prompt and reference after inserting a mention', async () => {
    const image = {...newNode('image', {x:0,y:0}), title:'长脚本参考',src:'/actor.png'};
    const target = {...newNode('video', {x:400,y:0}),generator:true,title:'长脚本视频'};
    const board = mount({...newDocument(),nodes:[image,target],edges:[{id:'ref',from:image.id,to:target.id}]});
    fireEvent.doubleClick(screen.getByRole('article', {name:target.title}));
    const prompt = '分镜'.repeat(6000) + '@';
    fireEvent.change(screen.getByLabelText('你想创作什么？'), {target:{value:prompt,selectionStart:prompt.length}});
    fireEvent.click(screen.getByRole('option', {name:/长脚本参考/}));
    vi.mocked(streamGeneration).mockImplementation(async (_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/long-result.mp4'}));
    const submit = screen.getByRole('button',{name:'生成视频',exact:true}) as HTMLButtonElement;
    await waitFor(()=>expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(()=>expect(board.current().nodes.find(n=>n.id===target.id)?.job?.status).toBe('done'));
    expect(streamGeneration).toHaveBeenCalledWith('video',expect.objectContaining({prompt:'分镜'.repeat(6000)+'@Image1',reference_images:['data:image/png;base64,aGVsbG8=']}),expect.anything(),expect.anything());
    expect(board.current().drafts?.[target.id].prompt).toBe('分镜'.repeat(6000)+'@图片1 ');
  });
  it('uses the website catalog without a canvas whitelist and omits unavailable models', async () => {
    vi.mocked(fetchVideoModels).mockResolvedValueOnce([
      { id: 'new-admin-model', name: '后台新增模型', description: '', available: true, rates: { '720p': 1 }, allowedSeconds: [10] },
      { id: 'sd2.5-haidiyue-face', name: '网站已启用模型', description: '', available: true, rates: { '720p': 1 }, allowedSeconds: [30] },
      { id: 'unavailable', name: '不可用模型', description: '', available: false },
    ]);
    mount(); fireEvent.click(screen.getByRole('button', { name: '添加视频节点' }));
    await waitFor(() => expect(screen.getByText('后台新增模型', {exact:true})).toBeTruthy());
    fireEvent.click(screen.getByLabelText('生成模型'));
    expect(screen.getByRole('option', { name: '网站已启用模型' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: '不可用模型' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: '网站已启用模型' }));
    await waitFor(() => expect((screen.getByLabelText('视频时长') as HTMLSelectElement).value).toBe('30'));
    expect(screen.getByLabelText('生成模型').closest('.studio-composer-tools')).toBeTruthy();
  });
  it('creates an editing draft, submits the original video and preserves both versions', async () => {
    const video = { ...newNode('video', { x: 0, y: 0 }), title: '原片', src: '/original.mp4' };
    const board = mount({ ...newDocument(), nodes: [video] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '原片' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: '更多所选操作' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑视频 · 保留原片' }));
    expect(board.current().nodes).toHaveLength(2); expect(streamGeneration).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('Test Video Edit', {exact:true})).toBeTruthy());
    expect(screen.queryByRole('option', { name: 'Test Video', exact: true })).toBeNull();
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '保持动作，将背景改为雪山' } });
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) => cb({ type: 'complete', videoUrl: '/edited.mp4', contentId: 93 }));
    await waitFor(() => expect((screen.getByRole('button', { name: '生成视频', exact: true }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '生成视频', exact: true }));
    await waitFor(() => expect(board.current().nodes[1].job?.status).toBe('done'));
    expect(readVideoDuration).toHaveBeenCalledWith('/original.mp4', expect.any(AbortSignal));
    expect(streamGeneration).toHaveBeenCalledWith('video', expect.objectContaining({ model: 'veo-omni-flash-video-edit', reference_videos: ['/original.mp4'], video_length: 10 }), expect.anything(), expect.anything());
    expect(board.current().nodes[0].src).toBe('/original.mp4');
    expect(board.current().nodes[1].versions?.[0].src).toBe('/edited.mp4');
  });
  it('does not submit or bill when original video metadata fails validation', async () => {
    const video = { ...newNode('video', { x: 0, y: 0 }), title: '长视频', src: '/long.mp4' };
    const board = mount({ ...newDocument(), nodes: [video] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '长视频' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: '更多所选操作' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑视频 · 保留原片' }));
    await waitFor(() => expect(screen.getByText('Test Video Edit', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '修改背景' } });
    vi.mocked(readVideoDuration).mockRejectedValueOnce(new Error('原视频超过 15 秒'));
    await waitFor(() => expect((screen.getByRole('button', { name: '生成视频', exact: true }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '生成视频', exact: true }));
    await waitFor(() => expect(board.current().nodes[1].job?.status).toBe('error'));
    expect(streamGeneration).not.toHaveBeenCalled(); expect(board.current().nodes[0].src).toBe('/long.mp4');
  });
  it('offers node types on a blank connection drop and creates the node and edge as one undo step', async () => {
    const source = { ...newNode('image', { x: 0, y: 0 }), title: '起点' };
    const board = mount({ ...newDocument(), nodes: [source], view: { x: 20, y: 30, zoom: .5 } });
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('button', { name: '从 起点 连接' }), { button: 0, clientX: 170, clientY: 97.5, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 400, clientY: 240, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 400, clientY: 240, pointerId: 1 });
    expect(screen.getByRole('menu', { name: '添加并连接节点' })).toBeTruthy();
    expect(board.current().nodes).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: '添加视频节点' }));
    const added = board.current().nodes[1];
    expect(added).toMatchObject({ kind: 'video', x: 760, generator: true });
    expect(added.y + added.height / 2).toBe(420);
    expect(board.current().edges[0]).toMatchObject({ from: source.id, to: board.current().nodes[1].id });
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes).toHaveLength(1); expect(board.current().edges).toHaveLength(0);
    await act(async () => {});
  });
  it('creates upstream nodes on reverse drag and cancels the menu without modifying the board', async () => {
    const target = { ...newNode('video', { x: 500, y: 0 }), title: '终点' };
    const board = mount({ ...newDocument(), nodes: [target] });
    const stage = screen.getByLabelText('无限画布编辑区');
    const drag = () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '连接到 终点' }), { button: 0, clientX: 500, clientY: 135, pointerId: 1 });
      fireEvent.pointerMove(stage, { clientX: 350, clientY: 350, pointerId: 1 });
      fireEvent.pointerUp(stage, { clientX: 350, clientY: 350, pointerId: 1 });
    };
    drag(); fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull(); expect(board.current().nodes).toHaveLength(1);
    drag(); fireEvent.click(screen.getByRole('menuitem', { name: '添加图像节点' }));
    const added = board.current().nodes[1];
    expect(added.x + added.width).toBe(350);
    expect(added.y + added.height / 2).toBe(350);
    expect(board.current().edges[0]).toMatchObject({ from: board.current().nodes[1].id, to: target.id });
    await act(async () => {});
  });
  it('creates batch drafts without submitting and preserves each prompt', async () => {
    const board = mount();
    fireEvent.click(screen.getByRole('button', { name: '更多画布操作' }));
    fireEvent.click(screen.getByRole('button', { name: '批量节点' }));
    fireEvent.change(screen.getByLabelText('批量节点提示词'), { target: { value: '晨雾湖泊\n日落湖泊\n星空湖泊' } });
    fireEvent.click(screen.getByRole('button', { name: '创建节点 · 不产生生成费用' }));
    expect(board.current().nodes.map(n => n.text)).toEqual(['晨雾湖泊', '日落湖泊', '星空湖泊']);
    expect(board.current().nodes.every(n => n.generator)).toBe(true);
    expect(streamGeneration).not.toHaveBeenCalled();
    await act(async () => {});
  });
  it('regenerates in the same node, keeps earlier images, and does not multiply connected text', async () => {
    const note = { ...newNode('text', { x: 0, y: 0 }, '一致的角色设定'), title: '上下文' };
    const generator = { ...newNode('image', { x: 400, y: 0 }, '第一次提示词'), generator: true, src: '/previous.png', title: '生成节点' };
    const board = mount({ ...newDocument(), nodes: [note, generator], edges: [{ id: 'ref', from: note.id, to: generator.id }] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '生成节点' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    openSelectedComposer();
    await waitFor(() => expect(screen.getByText('Test Image', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '新的场景' } });
    fireEvent.change(screen.getByLabelText('生成数量'), { target: { value: '2' } });
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) => { cb({ type: 'image_ready', imageUrl: '/one.png' }); cb({ type: 'complete', imageUrls: ['/one.png', '/two.png'] }); });
    fireEvent.click(screen.getByRole('button', { name: '生成图像', exact: true }));
    await waitFor(() => expect(board.current().nodes[1].job?.status).toBe('done'));
    expect(board.current().nodes).toHaveLength(2);
    expect(board.current().nodes[1].versions?.map(v => v.src)).toEqual(['/previous.png', '/one.png', '/two.png']);
    expect(board.current().drafts?.[generator.id].prompt).toBe('新的场景');
    expect(streamGeneration).toHaveBeenCalledWith('image', expect.objectContaining({ prompt: '一致的角色设定\n\n新的场景', n: 2 }), expect.anything(), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '历史版本 3' }));
    fireEvent.click(screen.getAllByRole('button', { name: '设为当前版本' })[2]);
    expect(board.current().nodes[1].src).toBe('/previous.png');
  });
  it('computes centered crops without stretching either landscape or portrait images', () => {
    expect(cropBounds(1600, 900, 1)).toEqual({ x: 350, y: 0, width: 900, height: 900 });
    expect(cropBounds(900, 1600, 1)).toEqual({ x: 0, y: 350, width: 900, height: 900 });
    expect(cropBounds(1600, 900, 0)).toEqual({ x: 0, y: 0, width: 1600, height: 900 });
  });
  it('restores the editor spelling and stable media slots from history and sends linked notes only once', async () => {
    const note = newNode('text', {x:0,y:0}, '共同设定');
    const image = {...newNode('image',{x:0,y:250}),title:'图片12.png',src:'/frame.png'};
    const clip = {...newNode('video',{x:0,y:500}),title:'视频3.mp4',src:'/move.mp4'};
    const sound = {...newNode('audio',{x:0,y:750}),title:'音频9.wav',src:'/sound.wav'};
    const actor = {...newNode('image',{x:0,y:1000}),title:'Charles',src:'/actor.png'};
    const target = {...newNode('video',{x:440,y:0}),title:'历史画面',generator:true};
    const inputs = [note,image,clip,sound,actor];
    const prompt = '街头（@图片6），@Video5 @音频8 @Charles。';
    const visible = '街头（@图片12），@Video3 @音频9 @Charles。';
    const referenceBindings = {图片6:image.id,视频5:clip.id,音频8:sound.id,图片7:actor.id};
    const namedReferences = [{start:prompt.indexOf('@Charles'),text:'@Charles',labels:['图片7']}];
    const draft = {kind:'video' as const,videoMode:'multimodal' as const,prompt,model:'ad-seedance-2.5-480p',ratio:'16:9',
      seconds:5,resolution:'480p',referenceBindings,namedReferences};
    const board = mount({...newDocument(),nodes:[...inputs,target],edges:inputs.map(n=>({id:n.id,from:n.id,to:target.id})),
      drafts:{[target.id]:draft}});
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, cb) =>
      cb({type:'complete',videoUrl:'/scene.mp4'}));
    const generate = async (count: number) => {
      fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
      expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe(visible);
      const button = screen.getByRole('button',{name:'生成视频'}) as HTMLButtonElement;
      await waitFor(()=>expect(button.disabled).toBe(false));
      fireEvent.click(button);
      await waitFor(()=>expect(streamGeneration).toHaveBeenCalledTimes(count));
      expect(vi.mocked(streamGeneration).mock.calls[count-1][1]).toMatchObject({
        prompt:'共同设定\n\n街头（@Image1），@Video1 @Audio1 @Image2。',
        reference_videos:['/move.mp4'],audio_urls:['/sound.wav'],
      });
    };
    await generate(1);
    const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
    expect(saved.nodes.at(-1)).toMatchObject({text:visible,promptDraft:{prompt,referenceBindings,namedReferences}});
    expect(saved.nodes.at(-1)?.versions?.[0]).toMatchObject({prompt:visible,promptDraft:{prompt,referenceBindings,namedReferences}});
    cleanup();
    const reopened = mount({...saved,drafts:{[target.id]:{...draft,prompt:'新草稿',referenceBindings:{},namedReferences:undefined}}});
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    fireEvent.click(screen.getByRole('button',{name:'历史版本 1'}));
    expect(within(screen.getByRole('dialog',{name:'节点生成历史'})).getByText(visible)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'设为当前版本'}));
    expect(reopened.current().drafts?.[target.id]).toMatchObject({prompt,referenceBindings,namedReferences,videoMode:'multimodal'});
    await generate(2);
  });
  it('does not give a new source the slot held by a missing historical reference', async () => {
    const image = {...newNode('image',{x:0,y:0}),title:'替换图片',src:'/other.png'};
    const target = {...newNode('image',{x:500,y:0}),title:'历史图片',generator:true,src:'/latest.png',
      versions:[{id:'v1',src:'/older.png',model:'test-image',createdAt:1,prompt:'参考 @图片1。',promptDraft:{referenceBindings:{图片1:'old-node'}}}]};
    const board = mount({...newDocument(),nodes:[image,target],edges:[{id:'edge',from:image.id,to:target.id}]});
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    fireEvent.click(screen.getByRole('button',{name:'历史版本 1'}));
    fireEvent.click(screen.getByRole('button',{name:'设为当前版本'}));
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    await waitFor(()=>expect(board.current().drafts?.[target.id].referenceBindings).toEqual({图片1:'old-node',图片2:image.id}));
    expect(document.querySelector('.studio-prompt-mention')).toBeNull();
    expect((screen.getByRole('button',{name:'生成图像'}) as HTMLButtonElement).disabled).toBe(true);
    expect(streamGeneration).not.toHaveBeenCalled();
  });
  it('generates audio through the existing TTS service and retains a playable version', async () => {
    const board = mount();
    fireEvent.click(screen.getByRole('button', { name: '添加音频节点' }));
    await waitFor(() => expect(screen.getByText('Test Voice', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '欢迎来到创作画布' } });
    fireEvent.click(screen.getByRole('button', { name: '生成音频' }));
    await waitFor(() => expect(board.current().nodes[0].job?.status).toBe('done'));
    expect(analysisApi.generateTts).toHaveBeenCalledWith('欢迎来到创作画布', 'Zephyr', 'test-tts');
    expect(board.current().nodes[0].versions?.[0].src).toBe('data:audio/wav;base64,aGVsbG8=');
    expect(streamGeneration).not.toHaveBeenCalled();
  });
  it('adds a connected next node in one reversible step', async () => {
    const reference = { ...newNode('image', { x: 0, y: 0 }), title: '起始图', src: '/original.png' };
    const board = mount({ ...newDocument(), nodes: [reference] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '起始图' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: '＋ 连接下一步' }));
    expect(board.current().nodes).toHaveLength(2); expect(board.current().edges).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes).toHaveLength(1); expect(board.current().edges).toHaveLength(0);
    await act(async () => {});
  });
  it('drags a connection under zoom without moving cards and creates one undo step', async () => {
    const a = { ...newNode('image', { x: 0, y: 0 }), title: '起点' }, b = { ...newNode('image', { x: 500, y: 0 }), title: '终点' };
    const board = mount({ ...newDocument(), nodes: [a, b], view: { x: 15, y: 30, zoom: .5 } });
    const port = screen.getByRole('button', { name: '从 起点 连接' }), stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(port, { button: 0, clientX: 165, clientY: 97.5, pointerId: 7 });
    fireEvent.pointerMove(stage, { clientX: 260, clientY: 97.5, pointerId: 7 });
    expect(screen.getByTestId('connection-preview')).toBeTruthy();
    expect(screen.getByRole('button', { name: '连接到 终点' }).className).toContain('link-valid');
    fireEvent.pointerUp(stage, { clientX: 260, clientY: 97.5, pointerId: 7 });
    fireEvent.click(port, { detail: 1 });
    expect(board.current().edges).toEqual([expect.objectContaining({ from: a.id, to: b.id })]);
    expect(board.current().nodes.map(n => n.x)).toEqual([0, 500]);
    expect(screen.queryByTestId('connection-preview')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().edges).toHaveLength(0);
    await act(async () => {});
  });
  it('supports dragging backwards from an input to an output and rejects cycles', async () => {
    const a = { ...newNode('image', { x: 0, y: 0 }), title: '起点' }, b = { ...newNode('image', { x: 500, y: 0 }), title: '终点' };
    const board = mount({ ...newDocument(), nodes: [a, b] });
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(screen.getByRole('button', { name: '连接到 终点' }), { button: 0, clientX: 500, clientY: 135, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 300, clientY: 135, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 300, clientY: 135, pointerId: 1 });
    expect(board.current().edges[0]).toMatchObject({ from: a.id, to: b.id });
    fireEvent.pointerDown(screen.getByRole('button', { name: '从 终点 连接' }), { button: 0, clientX: 800, clientY: 135, pointerId: 2 });
    fireEvent.pointerMove(stage, { clientX: 0, clientY: 135, pointerId: 2 });
    expect(screen.getByRole('button', { name: '连接到 起点' }).className).toContain('link-invalid');
    fireEvent.pointerUp(stage, { clientX: 0, clientY: 135, pointerId: 2 });
    expect(board.current().edges).toHaveLength(1);
    await act(async () => {});
  });
  it('cancels connection drags on blank release, Escape and pointer cancellation', async () => {
    const a = { ...newNode('image', { x: 0, y: 0 }), title: '起点' }, b = { ...newNode('image', { x: 500, y: 0 }), title: '终点' };
    const board = mount({ ...newDocument(), nodes: [a, b] });
    const stage = screen.getByLabelText('无限画布编辑区'), port = screen.getByRole('button', { name: '从 起点 连接' });
    for (const action of ['blank', 'escape', 'cancel']) {
      fireEvent.pointerDown(port, { button: 0, clientX: 300, clientY: 135, pointerId: 1 });
      fireEvent.pointerMove(stage, { clientX: 500, clientY: 135, pointerId: 1 });
      if (action === 'escape') fireEvent.keyDown(window, { key: 'Escape' });
      if (action === 'cancel') fireEvent.pointerCancel(stage, { pointerId: 1 });
      else fireEvent.pointerUp(stage, { clientX: action === 'blank' ? 900 : 500, clientY: 135, pointerId: 1 });
      expect(board.current().edges).toHaveLength(0);
      expect(screen.queryByTestId('connection-preview')).toBeNull();
    }
    await act(async () => {});
  });
  it('turns an image into a connected video draft without automatically submitting', async () => {
    const reference = { ...newNode('image', { x: 0, y: 0 }), title: '参考图', src: '/uploads/reference.png' };
    const board = mount({ ...newDocument(), nodes: [reference] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '参考图' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    fireEvent.click(screen.getByRole('button', { name: '更多所选操作' }));
    fireEvent.click(screen.getByRole('button', { name: '生成视频', exact: true }));
    expect(board.current().nodes[1].kind).toBe('video');
    expect(board.current().nodes[1].origin?.nodeId).toBe(reference.id);
    expect(board.current().edges[0].from).toBe(reference.id);
    expect(streamGeneration).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
    fireEvent.click(screen.getByLabelText('生成模型'));
    expect(screen.getByRole('option', {name:'Test Video'})).toBeTruthy();
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toContain('镜头');
  });
  it('compares two selected versions and closes with Escape without deleting assets', async () => {
    const a = { ...newNode('image', { x: 0, y: 0 }), src: '/a.png', title: '版本一' };
    const b = { ...newNode('image', { x: 400, y: 0 }), src: '/b.png', title: '版本二' };
    const board = mount({ ...newDocument(), nodes: [a, b] });
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: '并排对比这两张图' }));
    expect(screen.getByRole('dialog', { name: '版本对比' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Delete' }); expect(board.current().nodes).toHaveLength(2);
    fireEvent.keyDown(window, { key: 'Escape' }); expect(screen.queryByRole('dialog', { name: '版本对比' })).toBeNull();
    await act(async () => {});
  });
  it('retains the composer draft when closing and reopening the panel', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '创作', exact: true }));
    await waitFor(() => expect(screen.getByText('Test Image', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '保留我的未提交提示词' } });
    fireEvent.click(screen.getByRole('button', { name: '收起创作面板' }));
    fireEvent.click(screen.getByRole('button', { name: '创作', exact: true }));
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('保留我的未提交提示词');
    await act(async () => {});
  });
  it('reuses another project asset without moving the original or copying task identity', async () => {
    const current = newDocument(), other = newDocument('其他项目');
    const asset = { ...newNode('image', { x: 0, y: 0 }), src: '/asset.png', title: '其他图像', job: { status: 'done' as const, contentId: 88, message: '' } };
    other.nodes = [asset]; let changed = current;
    render(<MemoryRouter><CanvasStudio initial={current} projects={[current, other]} status="已保存" onChange={doc => { changed = doc; }} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '素材列表' }));
    fireEvent.click(screen.getByRole('button', { name: '跨项目', exact:true }));
    fireEvent.click(screen.getByRole('button', { name: /^参考素材/ }));
    fireEvent.click(screen.getByRole('button', { name: /其他图像\s*其他项目/ }));
    expect(changed.nodes[0].src).toBe(asset.src); expect(changed.nodes[0].id).not.toBe(asset.id);
    expect(changed.nodes[0].job).toBeUndefined(); expect(changed.nodes[0].origin?.projectId).toBe(other.id);
    expect(other.nodes[0]).toBe(asset); await act(async () => {});
  });
  it('adds a note, edits it, deletes it, and restores it with undo', async () => {
    const board = mount();
    fireEvent.click(screen.getByRole('button', { name: '添加文字', exact: true }));
    const note = screen.getByLabelText('卡片文字');
    fireEvent.focus(note); fireEvent.change(note, { target: { value: '一个新的故事' } }); fireEvent.blur(note);
    expect(board.current().nodes[0].text).toBe('一个新的故事');
    fireEvent.click(screen.getByRole('button', { name: '更多所选操作' }));
    fireEvent.click(screen.getByRole('button', { name: '删除所选', exact: true }));
    expect(board.current().nodes).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes[0].text).toBe('一个新的故事');
    await act(async () => {});
  });
  it('treats a multi-move as one undo step at non-default zoom', async () => {
    const a = newNode('text', { x: 0, y: 0 }), b = newNode('image', { x: 400, y: 0 });
    const board = mount({ ...newDocument(), nodes: [a, b], view: { x: 0, y: 0, zoom: .5 } });
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true });
    const node = screen.getByRole('article', { name: '灵感笔记' }), stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(node, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 30, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 60, clientY: 30, pointerId: 1 });
    fireEvent.pointerUp(stage, { pointerId: 1 });
    expect(board.current().nodes.map(n => n.x)).toEqual([100, 500]);
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes.map(n => n.x)).toEqual([0, 400]);
    await act(async () => {});
  });
  it('does not delete canvas assets when Backspace is used in a text editor', async () => {
    const board = mount(); fireEvent.click(screen.getByRole('button', { name: '添加文字', exact: true }));
    fireEvent.keyDown(screen.getByLabelText('卡片文字'), { key: 'Backspace' });
    expect(board.current().nodes).toHaveLength(1);
    await act(async () => {});
  });
  it('creates editable templates without sending paid generation requests', async () => {
    const board = mount(); fireEvent.click(screen.getByRole('button', { name: /短片分镜/ }));
    expect(board.current().nodes).toHaveLength(4); expect(board.current().edges).toHaveLength(1);
    expect(streamGeneration).not.toHaveBeenCalled();
    await act(async () => {});
  });
  it('connects a note and image placeholder and can undo the connection', async () => {
    const a = { ...newNode('text', { x: 0, y: 0 }), title: '故事' }, b = { ...newNode('image', { x: 400, y: 0 }), title: '画面' };
    const board = mount({ ...newDocument(), nodes: [a, b] });
    fireEvent.click(screen.getByRole('button', { name: '从 故事 连接', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '连接到 画面', exact: true }));
    expect(board.current().edges).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().edges).toHaveLength(0);
    await act(async () => {});
  });
  it('places generated results on a separate node and preserves reference images', async () => {
    const reference = { ...newNode('image', { x: 0, y: 0 }), title: '参考图', src: 'data:image/png;base64,aGVsbG8=' };
    const board = mount({ ...newDocument(), nodes: [reference] });
    fireEvent.pointerDown(screen.getByRole('article', { name: '参考图' }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    openSelectedComposer();
    await waitFor(() => expect(screen.getByText('Test Image', {exact:true})).toBeTruthy());
    fireEvent.change(screen.getByLabelText('你想创作什么？'), { target: { value: '一片宁静的森林' } });
    vi.mocked(streamGeneration).mockImplementation(async (_kind, _params, _signal, callback) => {
      callback({ type: 'status', contentId: 42 });
      callback({ type: 'image_ready', imageUrl: '/uploads/test-result.png' });
      callback({ type: 'complete' });
    });
    fireEvent.click(screen.getByRole('button', { name: '生成图像', exact: true }));
    await waitFor(() => expect(board.current().nodes[1]?.job?.status).toBe('done'));
    expect(board.current().nodes[0].src).toBe(reference.src);
    expect(board.current().nodes[1].src).toBe('/uploads/test-result.png');
    expect(board.current().edges[0].from).toBe(reference.id);
    expect(streamGeneration).toHaveBeenCalledWith('image', expect.objectContaining({ prompt: '一片宁静的森林', reference_images: [reference.src] }), expect.anything(), expect.anything());
  });
});



describe('linked reference feedback', () => {
  it('shows an empty connected node and prevents generation until it has content', async () => {
    const reference = { ...newNode('image', {x:0,y:0}), title:'待上传参考' };
    render(<MemoryRouter><GeneratorPanel references={[reference]} busy={false} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} draft={{kind:'image',prompt:'test',model:'test-image',ratio:'16:9',resolution:'1K',seconds:5}} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
    expect(screen.getByText('待上传参考 · 待添加内容')).toBeTruthy();
    expect((screen.getByRole('button', {name:'生成图像'}) as HTMLButtonElement).disabled).toBe(true);
  });
  it('switches text-to-video to image reference when an image is connected', async () => {
    const onDraft=vi.fn();
    render(<MemoryRouter><GeneratorPanel references={[{...newNode('image',{x:0,y:0}),src:'/ref.png'}]} busy={false} onDraft={onDraft} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} draft={{kind:'video',videoMode:'text',prompt:'test',model:'test-video',ratio:'16:9',resolution:'720p',seconds:5}} /></MemoryRouter>);
    await waitFor(() => expect(onDraft.mock.lastCall?.[0].videoMode).toBe('reference'));
  });
  it('switches connected video/audio to a capable multimodal model', async () => {
    const onDraft=vi.fn();
    render(<MemoryRouter><GeneratorPanel references={[{...newNode('audio',{x:0,y:0}),src:'/ref.wav'}]} busy={false} onDraft={onDraft} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} draft={{kind:'video',videoMode:'reference',prompt:'test',model:'test-video',ratio:'16:9',resolution:'720p',seconds:5}} /></MemoryRouter>);
    await waitFor(() => expect(onDraft.mock.lastCall?.[0]).toMatchObject({videoMode:'multimodal',model:'ad-seedance-2.5-480p'}));
  });
});


describe('reference order controls', () => {
  it('moves references without deleting their source nodes', async () => {
    const first={...newNode('image',{x:0,y:0}),src:'/one.png',title:'参考一'};
    const second={...newNode('image',{x:0,y:0}),src:'/two.png',title:'参考二'};
    const reorder=vi.fn();
    render(<MemoryRouter><GeneratorPanel references={[first,second]} busy={false} onReorderReference={reorder} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'前移参考 参考二'}));
    expect(reorder).toHaveBeenCalledWith(second.id,-1);
    expect((screen.getByRole('button',{name:'前移参考 参考一'}) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(()=>expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
  });
});


describe('composer popups', () => {
  it('portals both menus outside the filtered composer and follows anchor movement', async () => {
    const advance = controlledFrames();
    render(<MemoryRouter><div className="studio-shell studio-node-first" data-theme="dark"><div className="studio-composer-anchor"><GeneratorPanel references={[]} busy={false} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} /></div></div></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('Test Image',{exact:true})).toBeTruthy());
    const trigger=screen.getByLabelText('生成参数');
    let x=900, y=500;
    vi.spyOn(trigger,'getBoundingClientRect').mockImplementation(()=>({left:x,top:y,bottom:y+30,right:x+100,width:100,height:30} as DOMRect));
    fireEvent.click(trigger);
    const panel=screen.getByRole('dialog',{name:'生成参数设置'});
    expect(panel.parentElement).toBe(document.querySelector('.studio-shell'));
    expect(panel.closest('.studio-inspector')).toBeNull();
    expect(Number.parseFloat(panel.style.left)+Number.parseFloat(panel.style.width)).toBeLessThanOrEqual(window.innerWidth-12);
    x=200; y=200; advance();
    expect(panel.style.left).toBe('200px');
    expect(panel.style.top).toBe('238px');
    expect(panel.style.bottom).toBe('auto');
    fireEvent.pointerDown(within(panel).getByLabelText('画面比例'));
    fireEvent.change(within(panel).getByLabelText('画面比例'),{target:{value:'9:16'}});
    expect(screen.getByRole('dialog',{name:'生成参数设置'})).toBe(panel);
    fireEvent.click(screen.getByLabelText('生成模型'));
    const menu=screen.getByRole('listbox').parentElement!;
    expect(menu.parentElement).toBe(document.querySelector('.studio-shell'));
    expect(menu.closest('.studio-inspector')).toBeNull();
    fireEvent.keyDown(document,{key:'Escape'});
    expect(screen.queryByRole('listbox')).toBeNull();
    advance();
  });

  it('shows two-line model prices with hover descriptions and selection', async () => {
    vi.mocked(fetchImageModels).mockResolvedValueOnce([
      {id:'price-a',name:'按张模型',description:'适合插画',available:true,rate:0.15},
      {id:'price-b',name:'高清模型',description:'适合细节',available:true,resolutionPrices:{'1K':0.3,'4K':0.8}},
    ]);
    render(<MemoryRouter><GeneratorPanel references={[]} busy={false} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('按张模型',{exact:true})).toBeTruthy());
    fireEvent.click(screen.getByLabelText('生成模型'));
    expect(within(screen.getByRole('option',{name:'按张模型'})).getByText('¥0.15/张')).toBeTruthy();
    const option=screen.getByRole('option',{name:'高清模型'});
    expect(within(option).getByText('1K ¥0.30/张 · 4K ¥0.80/张')).toBeTruthy();
    expect(within(option).queryByText('适合细节')).toBeNull();
    expect(option.getAttribute('title')).toContain('适合细节');
    expect(option.getAttribute('aria-description')).toContain('适合细节');
    expect(option.querySelector('.studio-model-copy')?.children).toHaveLength(2);
    fireEvent.click(option);
    expect(screen.getByLabelText('生成模型').textContent).toContain('高清模型');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('opens only one popup, searches models and dismisses on Escape', async () => {
    render(<MemoryRouter><GeneratorPanel references={[]} busy={false} onClose={vi.fn()} onGenerate={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('Test Image',{exact:true})).toBeTruthy());
    fireEvent.click(screen.getByLabelText('生成参数'));
    expect(screen.getByRole('dialog',{name:'生成参数设置'})).toBeTruthy();
    fireEvent.click(screen.getByLabelText('生成模型'));
    expect(screen.queryByRole('dialog',{name:'生成参数设置'})).toBeNull();
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('搜索模型'),{target:{value:'not-found'}});
    expect(screen.getByText('未找到匹配模型')).toBeTruthy();
    fireEvent.keyDown(document,{key:'Escape'});
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByLabelText('生成模型'));
    fireEvent.click(screen.getByLabelText('生成参数'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog',{name:'生成参数设置'})).toBeNull();
  });
});


describe('asset library reuse', () => {
  it('references an existing project node without duplicating it', async () => {
    const source={...newNode('image',{x:0,y:0}),src:'/reference.png',title:'已有图片'};
    const target={...newNode('image',{x:400,y:0}),generator:true,title:'目标'};
    const board=mount({...newDocument(),nodes:[source,target]});
    fireEvent.pointerDown(screen.getByRole('article',{name:'目标'}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    fireEvent.click(screen.getByRole('button',{name:'从素材库引用'}));
    fireEvent.click(screen.getByRole('button',{name:'引用为参考',exact:true}));
    expect(board.current().nodes).toHaveLength(2);
    expect(board.current().edges).toEqual([expect.objectContaining({from:source.id,to:target.id})]);
    expect(board.current().nodes[0].src).toBe('/reference.png');
    await waitFor(()=>expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
  });
  it('fills an empty node and preserves its identity and links', async () => {
    const source={...newNode('image',{x:0,y:0}),src:'/reference.png',title:'已有图片'};
    const target={...newNode('image',{x:400,y:0}),generator:true,title:'目标'};
    const edge={id:'existing',from:source.id,to:target.id};
    const board=mount({...newDocument(),nodes:[source,target],edges:[edge]});
    fireEvent.click(screen.getByRole('button',{name:'从素材库选择 / 上传'}));
    fireEvent.click(screen.getByRole('button',{name:'填入节点',exact:true}));
    expect(board.current().nodes).toHaveLength(2);
    expect(board.current().nodes[1]).toMatchObject({id:target.id,src:'/reference.png'});
    expect(board.current().edges).toEqual([edge]);
    await waitFor(()=>expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
  });
});


it('copies cross-project references while preserving the original project', async () => {
  const source={...newNode('image',{x:0,y:0}),src:'/other.png',title:'其他项目素材'};
  const target={...newNode('image',{x:0,y:0}),generator:true,title:'当前目标'};
  const current={...newDocument(),nodes:[target]}, other={...newDocument('另一个项目'),nodes:[source]};
  const board=mount(current,[current,other]);
  fireEvent.pointerDown(screen.getByRole('article',{name:'当前目标'}),{button:0,pointerId:1});
  fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
  fireEvent.click(screen.getByRole('button',{name:'从素材库引用'}));
  fireEvent.click(screen.getByRole('button',{name:'跨项目素材'}));
  fireEvent.click(screen.getByRole('button',{name:'引用为参考',exact:true}));
  expect(board.current().nodes).toHaveLength(2);
  const copy=board.current().nodes[1];expect(copy.id).not.toBe(source.id);
  expect(copy).toMatchObject({src:'/other.png',origin:{projectId:other.id,nodeId:source.id}});
  expect(board.current().edges[0]).toMatchObject({from:copy.id,to:target.id});
  expect(other.nodes).toEqual([source]);
  await waitFor(()=>expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
});


describe('project library folders', () => {
  it('creates a saved folder, moves an asset and filters it in grid view', () => {
    const node={...newNode('image',{x:0,y:0}),title:'产品参考',src:'/product.png'};
    const board=mount({...newDocument(),nodes:[node]});
    fireEvent.click(screen.getByRole('button',{name:'素材列表'}));
    fireEvent.click(screen.getByRole('button',{name:'新建素材文件夹'}));
    fireEvent.change(screen.getByLabelText('文件夹名称'),{target:{value:'产品系列'}});
    fireEvent.click(screen.getByRole('button',{name:'创建',exact:true}));
    expect(board.current().assetFolders).toContain('产品系列');
    fireEvent.click(screen.getByRole('button',{name:'产品系列',exact:true}));
    fireEvent.click(screen.getByRole('button',{name:/^参考素材/}));
    fireEvent.change(screen.getByLabelText('移动素材 产品参考'),{target:{value:'产品系列'}});
    expect(board.current().nodes[0].assetFolder).toBe('产品系列');
    fireEvent.click(screen.getByRole('button',{name:'参考素材',exact:true}));
    fireEvent.click(screen.getByRole('button',{name:/^产品系列/}));
    fireEvent.click(screen.getByRole('button',{name:'网格视图'}));
    expect(screen.getByRole('button',{name:'网格视图'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('移动素材 产品参考')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('搜索画布素材'),{target:{value:'不存在'}});
    expect(screen.getByText('暂无符合条件的素材')).toBeTruthy();
  });
});


function enableCanvasSmartReferences() {
  const key = 'lx.canvas.smart-reference.auto.user-1';
  localStorage.setItem(key, 'true');
  onTestFinished(() => localStorage.removeItem(key));
}

describe('canvas reference disconnection', () => {
  const videoDraft = {kind:'video' as const,videoMode:'multimodal' as const,model:'ad-seedance-2.5-480p',
    resolution:'480p',seconds:5,ratio:'16:9'};

  it('removes only the selected audio markers and keeps the name, other media and unrelated missing references', async () => {
    enableCanvasSmartReferences();
    const voice = {...newNode('audio',{x:0,y:0}),title:'露西.wav',src:'/lucy.wav'};
    const portrait = {...newNode('image',{x:0,y:300}),title:'头像.png',src:'/portrait.png'};
    const motion = {...newNode('video',{x:0,y:600}),title:'动作.mp4',src:'/motion.mp4'};
    const target = {...newNode('video',{x:400,y:0}),title:'人物视频',generator:true};
    const other = {...newNode('video',{x:400,y:350}),title:'另一镜头',generator:true};
    const prompt = '露西 @Audio1 视觉参考@Image1。\n动作@Video1。露西 ＠音频1 说话。保留 @Image8。';
    const cleaned = '露西 视觉参考@Image1。\n动作@Video1。露西 说话。保留 @Image8。';
    const edges = [voice,portrait,motion].map(n=>({id:n.id,from:n.id,to:target.id}));
    edges.push({id:'other',from:voice.id,to:other.id});
    const drafts = {
      [target.id]:{...videoDraft,prompt,referenceBindings:{音频1:voice.id,图片1:portrait.id,视频1:motion.id}},
      [other.id]:{...videoDraft,prompt:'露西 @Audio1 回头。',referenceBindings:{音频1:voice.id}},
    };
    const board = mount({...newDocument(),nodes:[voice,portrait,motion,target,other],edges,drafts});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('button',{name:'移除参考 露西.wav'}));
    expect(input.value).toBe(cleaned);
    expect(board.current().drafts?.[target.id].prompt).toBe(cleaned);
    expect(board.current().drafts?.[other.id]).toMatchObject(drafts[other.id]);
    expect(board.current().edges).toEqual(edges.slice(1));
    expect(board.current().nodes).toHaveLength(5);
    await waitFor(()=>expect(screen.getByText(/@Image8 的素材已断开/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().drafts?.[target.id].prompt).toBe(prompt);
    expect(board.current().edges).toEqual(edges);
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().drafts?.[target.id].prompt).toBe(cleaned);
    expect(board.current().edges).toEqual(edges.slice(1));
  });

  it('clears references from deleted section contents and preserves later typing across undo and redo', () => {
    const voice = {...newNode('audio',{x:0,y:0}),src:'/lucy.wav'};
    const image = {...newNode('image',{x:0,y:230}),src:'/lucy.png'};
    const kept = {...newNode('image',{x:500,y:0}),src:'/room.png'};
    const target = {...newNode('video',{x:900,y:0}),title:'分区外视频',generator:true};
    const refs = [voice,image,kept];
    const edges = refs.map(n=>({id:n.id,from:n.id,to:target.id}));
    const draft = {...videoDraft,prompt:'露西 @Audio1 @Image1 在 @Image2。',referenceBindings:bindReferences({},refs)};
    const board = mount({...newDocument(),nodes:[...refs,target],edges,drafts:{[target.id]:draft},
      sections:[newSection({x:-10,y:-10},{width:340,height:550})]});
    fireEvent.focus(screen.getByLabelText('分区名称'));
    fireEvent.click(screen.getByRole('button',{name:'连同内容删除'}));
    expect(board.current().drafts?.[target.id].prompt).toBe('露西 在 @Image2。');
    expect(board.current().edges).toEqual([edges[2]]);
    const type = (value:string) => {
      fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
      fireEvent.change(screen.getByLabelText('你想创作什么？'),{target:{value}});
    };
    // The remaining image is first on screen, still bound to stored slot 2.
    type('露西 转身看向 @Image1。');
    expect(board.current().drafts?.[target.id].prompt).toBe('露西 转身看向 @Image2。');
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().edges).toEqual(edges);
    expect(board.current().drafts?.[target.id].prompt).toBe('露西 转身看向 @Image2。');
    type('露西 @Audio1 离开 @Image2。');
    // A newly typed @Audio1 has no identity until explicitly selected.
    const input = screen.getByLabelText('你想创作什么？');
    fireEvent.change(input,{target:{value:'露西 @离开 @Image2。',selectionStart:4,selectionEnd:4}});
    fireEvent.click(screen.getByRole('option',{name:/音频创作/}));
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().edges).toEqual([edges[2]]);
    expect(board.current().drafts?.[target.id].prompt).toBe('露西 离开 @Image2。');
  });

  it.each(['断开连线','删除节点','断开素材连线'])('cleans only the video markers bound to the source in each closed draft on %s', action => {
    const motion = {...newNode('video',{x:0,y:0}),title:'动作.mp4',src:'/motion.mp4'};
    const kept = {...newNode('video',{x:0,y:300}),title:'场景.mp4',src:'/scene.mp4'};
    const first = {...newNode('video',{x:400,y:0}),title:'镜头一',generator:true};
    const second = {...newNode('video',{x:400,y:350}),title:'镜头二',generator:true};
    const edges = [{id:'keep',from:kept.id,to:first.id},{id:'one',from:motion.id,to:first.id},{id:'two',from:motion.id,to:second.id}];
    const drafts = {
      [first.id]:{...videoDraft,prompt:'动作 @Video3 参考 @Video1。',referenceBindings:{视频3:motion.id,视频1:kept.id}},
      [second.id]:{...videoDraft,prompt:'露西 @Video1 微笑。',referenceBindings:{视频1:motion.id}},
    };
    const board = mount({...newDocument(),nodes:[motion,kept,first,second],edges,drafts});
    const source = screen.getByRole('article',{name:motion.title});
    if (action==='断开素材连线') {
      fireEvent.pointerDown(source,{button:0,pointerId:1});
      fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
      fireEvent.click(screen.getByRole('button',{name:'更多所选操作'}));
      fireEvent.click(screen.getByRole('button',{name:action}));
    } else {
      fireEvent.contextMenu(source);
      fireEvent.click(screen.getByRole('menuitem',{name:action}));
    }
    expect(board.current().drafts?.[first.id].prompt).toBe('动作 参考 @Video1。');
    expect(board.current().drafts?.[second.id].prompt).toBe('露西 微笑。');
    expect(board.current().edges).toEqual([edges[0]]);
    expect(board.current().nodes.some(n=>n.id===motion.id)).toBe(action!=='删除节点');
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().drafts).toMatchObject(drafts);
    expect(board.current().edges).toEqual(edges);
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().edges).toEqual([edges[0]]);
    fireEvent.doubleClick(screen.getByRole('article',{name:first.title}));
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('动作 参考 @Video1。');
  });
});

describe('smart canvas references', () => {
  it.each([false, true])('keeps plain names as text and submits only manually connected assets (smart references=%s)', async enabled => {
    if (enabled) enableCanvasSmartReferences();
    vi.stubGlobal('indexedDB',{});
    const read = vi.spyOn(localLibrary,'getAssets').mockResolvedValue([]);
    onTestFinished(() => read.mockRestore());
    const boat = {...newNode('image',{x:0,y:0}),title:'白舟.png',src:'data:image/png;base64,aGVsbG8='};
    const sea = {...newNode('image',{x:0,y:300}),title:'大海.png',src:'/sea.png'};
    const target = {...newNode('image',{x:400,y:0}),title:'画面',generator:true};
    const draft = {kind:'image' as const,prompt:'白舟出航',model:'test-image',ratio:'16:9',resolution:'1K',seconds:5};
    const board = mount({...newDocument(),nodes:[boat,sea,target],drafts:{[target.id]:draft}});
    fireEvent.click(screen.getByRole('button',{name:'从 白舟.png 连接'}));
    fireEvent.click(screen.getByRole('button',{name:'连接到 画面'}));
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    expect(screen.getByRole('switch',{name:'智能引用'}).getAttribute('aria-checked')).toBe(String(enabled));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const submit = screen.getByRole('button',{name:'生成图像',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    expect(input.value).toBe(draft.prompt);
    const prompt = '白舟驶向大海。';
    fireEvent.change(input,{target:{value:prompt}});
    await act(async()=>{await new Promise(r=>setTimeout(r,500));});
    expect(input.value).toBe(prompt);
    expect(board.current().edges).toMatchObject([{from:boat.id,to:target.id}]);
    vi.mocked(streamGeneration).mockImplementationOnce(async (_kind,_params,_signal,cb)=>cb({type:'complete',imageUrl:'/result.png'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({prompt,reference_images:[boat.src]});
    expect(board.current().edges).toMatchObject([{from:boat.id,to:target.id}]);
    expect(read).not.toHaveBeenCalled();
  });

  it('links only explicit names in a pasted script with ordinary names, filenames and an existing numbered reference', async () => {
    enableCanvasSmartReferences();
    const background = {...newNode('image',{x:0,y:0}),title:'海边.png',src:'/beach.png'};
    const plain = {...newNode('image',{x:0,y:250}),title:'角色：林夏.png',src:'/lin.png'};
    const selected = {...newNode('image',{x:0,y:500}),title:'小红.png',src:'/red.png'};
    const target = {...newNode('image',{x:400,y:0}),title:'海报',generator:true};
    const board = mount({...newDocument(),nodes:[background,plain,selected,target],
      drafts:{[target.id]:{kind:'image',model:'test-image',ratio:'16:9',seconds:5,resolution:'1K',
        prompt:'林夏在 @Image1',referenceBindings:{图片1:background.id}}},
      edges:[{id:'prior',from:background.id,to:target.id}]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const submit = screen.getByRole('button',{name:'生成图像'});
    const script = '林夏在 @Image1 中遇见小红，＠小红转身看向林夏。文件：角色：林夏.png';
    fireEvent.input(input,{inputType:'insertFromPaste',target:{value:script}});
    const prompt = script.replace('＠小红','@Image2');
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences).toEqual([
      {start:script.indexOf('＠小红'), text:'＠小红', labels:['图片2']},
    ]));
    expect(input.value).toBe(script);
    expect(board.current().edges.map(edge=>edge.from)).toEqual([background.id,selected.id]);
    expect(board.current().drafts?.[target.id].referenceBindings).toEqual({图片1:background.id,图片2:selected.id});
    expect(streamGeneration).not.toHaveBeenCalled();
    vi.mocked(referenceDataUrl).mockImplementationOnce(async src=>'bytes:'+src).mockImplementationOnce(async src=>'bytes:'+src);
    vi.mocked(streamGeneration).mockImplementationOnce(async (_kind,_params,_signal,cb)=>cb({type:'complete',imageUrl:'/result.png'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({prompt,reference_images:['bytes:/beach.png','bytes:/red.png']});
  });

  it('keeps 露西 in the video script without attaching or submitting the same-named voice', async () => {
    enableCanvasSmartReferences();
    const voice = {...newNode('audio',{x:0,y:0}),title:'露西.wav',src:'/lucy.wav'};
    const portrait = {...newNode('image',{x:0,y:300}),title:'6917ac.png',src:'/portrait.png'};
    const target = {...newNode('video',{x:400,y:0}),title:'人物视频',generator:true};
    const draft = {kind:'video' as const,videoMode:'multimodal' as const,prompt:'',model:'ad-seedance-2.5-480p',
      resolution:'480p',seconds:5,ratio:'16:9'};
    const board = mount({...newDocument(),nodes:[voice,portrait,target],drafts:{[target.id]:draft}});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const script = '无配乐、无字幕。\n露西 视觉锚定参考@6917ac。';
    fireEvent.input(input,{inputType:'insertFromPaste',target:{value:script}});
    const prompt = script.replace('@6917ac','@Image1');
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences).toEqual([
      {start:script.indexOf('@6917ac'), text:'@6917ac', labels:['图片1']},
    ]));
    expect(input.value).toBe(script);
    expect(board.current().drafts?.[target.id]).toMatchObject({prompt:script,videoMode:'multimodal'});
    expect(board.current().drafts?.[target.id].referenceBindings).toEqual({图片1:portrait.id});
    expect(board.current().edges).toMatchObject([{from:portrait.id,to:target.id}]);
    vi.mocked(streamGeneration).mockImplementationOnce(async (_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/result.mp4'}));
    const submit = screen.getByRole('button',{name:'生成视频',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({
      prompt,reference_images:['data:image/png;base64,aGVsbG8='],audio_urls:[],
    });
  });

  it('treats a pasted @name in Chinese prose as a script, while typed @ still opens search', async () => {
    enableCanvasSmartReferences();
    const photo = {...newNode('image',{x:0,y:0}),title:'小红.png',src:'/red.png'};
    const target = {...newNode('image',{x:400,y:0}),title:'画面',generator:true};
    const board = mount({...newDocument(),nodes:[photo,target]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@小红走路'}});
    expect(screen.queryByRole('listbox',{name:'可引用素材'})).toBeNull();
    await waitFor(()=>expect(board.current().edges).toMatchObject([{from:photo.id,to:target.id}]));
    expect(input.value).toBe('@小红走路');
    expect(board.current().drafts?.[target.id].namedReferences).toEqual([{start:0,text:'@小红',labels:['图片1']}]);
    fireEvent.input(input,{inputType:'insertText',target:{value:input.value+' @'}});
    expect(screen.getByRole('listbox',{name:'可引用素材'})).toBeTruthy();
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it.each([false,true])('matches a finished prompt when adding video and audio without an extra click, phone=%s', async phone => {
    enableCanvasSmartReferences();
    vi.stubGlobal('matchMedia', () => ({ matches:phone, addEventListener() {}, removeEventListener() {} }));
    const target = {...newNode('video',{x:400,y:0}),title:'画面',generator:true};
    const board = mount({...newDocument(),nodes:[target]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    fireEvent.change(input,{target:{value:'小红在慢跑。@小红说话，参考@慢跑动作。'}});
    await act(async()=>{await new Promise(r=>setTimeout(r,500));});
    expect(board.current().edges).toHaveLength(0);
    fireEvent.click(screen.getByRole('button',{name:'上传参考图片 / 视频 / 音频'}));
    fireEvent.change(screen.getByLabelText('上传节点参考素材'),{target:{files:[
      new File(['run'],'慢跑.mp4',{type:'video/mp4'}),new File(['voice'],'小红.wav',{type:'audio/wav'}),
    ]}});
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences).toMatchObject([
      {text:'@小红',labels:['音频1']},{text:'@慢跑',labels:['视频1']},
    ]));
    expect(input.value).toBe('小红在慢跑。@小红说话，参考@慢跑动作。');
    const {edges, drafts} = board.current();
    expect(edges).toHaveLength(2);
    expect(drafts?.[target.id].referenceBindings).toMatchObject({视频1:edges[0].from,音频1:edges[1].from});
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('consumes a link made with the panel closed only once and does not re-apply it on undo', async () => {
    enableCanvasSmartReferences();
    const photo = {...newNode('image',{x:0,y:0}),title:'船',src:'/boat.png'};
    const other = {...newNode('image',{x:0,y:300}),title:'海',src:'/sea.png'};
    const target = {...newNode('image',{x:400,y:0}),title:'画面',generator:true};
    const draft = {kind:'image' as const,prompt:'@船在海上',model:'test-image',ratio:'16:9',resolution:'1K',seconds:5};
    const board = mount({...newDocument(),nodes:[photo,other,target],drafts:{[target.id]:draft}});
    fireEvent.click(screen.getByRole('button',{name:'从 船 连接'}));
    fireEvent.click(screen.getByRole('button',{name:'连接到 画面'}));
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences).toEqual([{start:0,text:'@船',labels:['图片1']}]));
    expect(board.current().drafts?.[target.id].prompt).toBe(draft.prompt);
    expect(board.current().edges).toMatchObject([{from:photo.id,to:target.id}]);
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    await act(async()=>{await new Promise(r=>setTimeout(r,500));});
    expect(board.current().drafts?.[target.id].prompt).toBe(draft.prompt);
    expect(board.current().drafts?.[target.id].namedReferences).toBeUndefined();
    expect(board.current().edges).toHaveLength(1);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('lists missing remote and account assets without reading them and links only present project nodes', async () => {
    enableCanvasSmartReferences();
    vi.stubGlobal('indexedDB',{});
    const read = vi.spyOn(localLibrary,'getAssets').mockResolvedValue([
      {id:'test',ownerId:1,type:'image',name:'Charles.png',dataUrl:'data:image/png;base64,aGVsbG8=',createdAt:1},
    ]);
    onTestFinished(()=>read.mockRestore());
    const local={...newNode('image',{x:0,y:0}),title:'花园.png',src:'/garden.png'};
    const remote={...newNode('image',{x:0,y:0}),title:'Sato.png',src:'/sato.png'};
    const target={...newNode('image',{x:400,y:0}),title:'人物合照',generator:true};
    const doc={...newDocument(),nodes:[local,target]};
    const other={...newDocument('其他场景'),nodes:[remote]};
    const board=mount(doc,[doc,other]);
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input=screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@花园，@Charles，@Sato，@Charles。'}});
    const submit=screen.getByRole('button',{name:'生成图像'});
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.click(submit);
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences).toEqual([{start:0,text:'@花园',labels:['图片1']}]));
    expect(input.value).toBe('@花园，@Charles，@Sato，@Charles。');
    expect(screen.getByRole('alert').textContent).toContain('本项目缺少素材「Charles、Sato」');
    expect(board.current().edges.map(e=>e.from)).toEqual([local.id]);
    expect(board.current().nodes).toEqual(doc.nodes);
    expect(other.nodes).toEqual([remote]);
    expect(read).not.toHaveBeenCalled();
    expect(streamGeneration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
    expect(screen.getByRole('alert').textContent).toContain('Charles、Sato');
    fireEvent.click(screen.getByRole('button',{name:'完成编辑'}));
    fireEvent.change(input,{target:{value:'@花园，@Sato。'}});
    expect(screen.getByRole('alert').textContent).toContain('缺少素材「Sato」');
    fireEvent.change(input,{target:{value:'@花园，@'}});
    fireEvent.click(screen.getByRole('button',{name:'跨项目'}));
    fireEvent.click(screen.getByRole('option',{name:/Sato/}));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.value).toBe('@花园，@图片2 ');
    expect(board.current().nodes.find(n=>n.src===remote.src)?.origin?.projectId).toBe(other.id);
    expect(board.current().edges).toHaveLength(2);
    fireEvent.change(input,{target:{value:input.value+'@'}});
    expect(screen.getByRole('button',{name:'本项目 / 画布'}).getAttribute('aria-pressed')).toBe('true');
    expect(read).not.toHaveBeenCalled();
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('warns on restored missing assets, ignores a pending generate click and permits submission after correction', async () => {
    enableCanvasSmartReferences();
    const target={...newNode('image',{x:400,y:0}),title:'目标',generator:true};
    const draft={kind:'image' as const,prompt:'@旧文本。',model:'test-image',ratio:'16:9',resolution:'1K',seconds:5};
    const doc={...newDocument(),nodes:[target],drafts:{[target.id]:draft}};
    const other={...newDocument('隔离项目'),nodes:[{...newNode('image',{x:0,y:0}),title:'旧文本',src:'/remote.png'}]};
    const board=mount(doc,[doc,other]);
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input=screen.getByLabelText('你想创作什么？');
    const button=screen.getByRole('button',{name:'生成图像'});
    expect(screen.getByRole('alert').textContent).toContain('缺少素材「旧文本」');
    fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@旧文本，@风景。'}});
    fireEvent.click(button);
    await act(async()=>{await new Promise(r=>setTimeout(r,450));});
    expect(board.current().edges).toHaveLength(0);
    expect(board.current().nodes).toEqual([target]);
    expect(screen.getByRole('alert').textContent).toContain('旧文本、风景');
    expect(streamGeneration).not.toHaveBeenCalled();
    fireEvent.change(input,{target:{value:'新文本'}});
    expect(screen.queryByRole('alert')).toBeNull();
    vi.mocked(streamGeneration).mockImplementationOnce(async (_kind,_params,_signal,cb)=>cb({type:'complete',imageUrl:'/result.png'}));
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({prompt:'新文本'});
  });

  it('sends interleaved, reordered references with matching ordinals even when the first image finishes last', async () => {
    enableCanvasSmartReferences();
    const media = (kind:'image'|'video'|'audio', title:string, src:string) => ({...newNode(kind,{x:0,y:0}),title,src});
    const a=media('image','甲','/a.png'), b=media('image','乙','/b.png');
    const walk=media('video','慢走','/walk.mp4'), run=media('video','快跑','/run.mp4');
    const high=media('audio','高音','/high.wav'), low=media('audio','低音','/low.wav');
    const target = {...newNode('video',{x:400,y:0}),title:'目标',generator:true};
    const original = [a,walk,high,b,run,low], reordered = [low,run,b,high,walk,a];
    const draft = { kind:'video' as const, videoMode:'multimodal' as const, prompt:'@甲，@乙，@慢走，@快跑，@高音，@低音。',
      ratio:'16:9', model:'ad-seedance-2.5-480p', seconds:5, resolution:'480p', referenceBindings:bindReferences({},original) };
    const board = mount({...newDocument(),nodes:[...original,target],drafts:{[target.id]:draft},
      edges:reordered.map(node=>({id:'edge-'+node.id,from:node.id,to:target.id}))});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.change(input,{target:{value:draft.prompt+' '}});
    await waitFor(()=>expect(board.current().drafts?.[target.id].namedReferences?.map(item=>item.labels)).toEqual([
      ['图片1'],['图片2'],['视频1'],['视频2'],['音频1'],['音频2'],
    ]));
    expect(board.current().drafts?.[target.id].prompt).toBe(draft.prompt+' ');
    expect(input.value).toBe(draft.prompt+' ');
    fireEvent.change(input,{target:{value:input.value+'参考图片1 参考图片1 参考视频1 参考音频1'}});
    const submit = screen.getByRole('button',{name:'生成视频',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    vi.mocked(referenceDataUrl).mockImplementationOnce(async src=>{await new Promise(r=>setTimeout(r,15));return 'bytes:'+src;})
      .mockImplementationOnce(async src=>'bytes:'+src);
    vi.mocked(streamGeneration).mockImplementation(async (_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/result.mp4'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    const params = vi.mocked(streamGeneration).mock.calls[0][1] as any;
    expect(prepareMediaSubmission(params.prompt,{images:params.reference_images,videos:params.reference_videos,audios:params.audio_urls}))
      .toEqual({ prompt:'@Image2，@Image1，@Video2，@Video1，@Audio2，@Audio1。 参考图片1 参考图片1 参考视频1 参考音频1',
        images:['bytes:/b.png','bytes:/a.png'], videos:['/run.mp4','/walk.mp4'], audios:['/low.wav','/high.wav'] });
  });

  it.each([false,true])('matches outside an open manual picker and preserves its anchor, general=%s', async general => {
    enableCanvasSmartReferences();
    const first = {...newNode('image',{x:0,y:0}),title:'甲',src:'/a.png'};
    const second = {...newNode('image',{x:0,y:300}),title:'乙',src:'/b.png'};
    const target = {...newNode('video',{x:400,y:0}),title:'目标',generator:true};
    const board = mount({...newDocument(),nodes:general ? [first,second] : [first,second,target]});
    if (general) fireEvent.click(screen.getByRole('button',{name:'创作',exact:true}));
    else fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    const input=screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    input.focus();
    fireEvent.change(input,{target:{value:'@甲经过@',selectionStart:5}});
    await act(async()=>{await new Promise(r=>setTimeout(r,1050));});
    expect(input.value).toBe('@甲经过@');
    expect(input.selectionStart).toBe(input.value.length);
    expect(board.current().edges.map(e=>e.from)).toEqual([first.id]);
    fireEvent.click(screen.getByRole('option',{name:/乙/}));
    expect(input.value).toBe('@甲经过@图片2 ');
    const edits = board.onChange.mock.calls.length;
    await act(async()=>{await new Promise(r=>setTimeout(r,1050));});
    expect(board.onChange.mock.calls.length).toBe(edits);
    expect(board.current().edges.map(e=>e.from)).toEqual([first.id,second.id]);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('copies the submitted reference edges when switching from a video generator to image generation', async () => {
    const a = {...newNode('image',{x:0,y:0}),title:'甲',src:'/a.png'};
    const b = {...newNode('image',{x:0,y:300}),title:'乙',src:'/b.png'};
    const target = {...newNode('video',{x:400,y:0}),title:'视频草稿',generator:true};
    const draft = { kind:'video' as const, prompt:'甲 @Image1，乙 @Image2。', ratio:'16:9', model:'ad-seedance-2.5-480p',
      seconds:5, resolution:'480p', referenceBindings:bindReferences({},[a,b]) };
    const board=mount({...newDocument(),nodes:[a,b,target],drafts:{[target.id]:draft},
      edges:[b,a].map(n=>({id:'edge-'+n.id,from:n.id,to:target.id}))});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    fireEvent.change(screen.getByLabelText('创作类型'),{target:{value:'image'}});
    const submit=screen.getByRole('button',{name:'生成图像',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    vi.mocked(streamGeneration).mockImplementation(async (_kind,_params,_signal,cb)=>cb({type:'complete',imageUrl:'/result.png'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    const fresh=board.current().nodes.at(-1)!;
    expect(fresh.id).not.toBe(target.id);
    expect(board.current().edges.filter(edge=>edge.to===fresh.id).map(edge=>edge.from)).toEqual([b.id,a.id]);
    expect(board.current().drafts?.[fresh.id]).toMatchObject({prompt:draft.prompt,referenceBindings:draft.referenceBindings});
    expect(vi.mocked(streamGeneration).mock.calls[0][1].prompt).toBe('甲 @Image2，乙 @Image1。');
  });

  it('sends explicit frame slots for mixed handwritten labels, independent of the edge order', async () => {
    vi.mocked(fetchVideoModels).mockResolvedValueOnce([{id:'wan3.0th',name:'Wan',description:'',available:true,rates:{'720p':1},allowedSeconds:[5]}]);
    const first = {...newNode('image',{x:0,y:0}),title:'春天',src:'/spring.png'};
    const last = {...newNode('image',{x:0,y:300}),title:'冬天',src:'/winter.png'};
    const target = {...newNode('video',{x:400,y:0}),title:'首尾帧成片',generator:true};
    const draft = { kind:'video' as const, videoMode:'frames' as const, prompt:'@参考图片1 渐变到 @Image2。@1 从春天到 @参考图片2。',
      ratio:'16:9', model:'wan3.0th', seconds:5, resolution:'720p', firstFrameId:first.id, lastFrameId:last.id,
      referenceBindings:bindReferences({},[first,last]) };
    mount({...newDocument(),nodes:[first,last,target],drafts:{[target.id]:draft},
      edges:[last,first].map(n=>({id:'edge-'+n.id,from:n.id,to:target.id}))});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const submit=screen.getByRole('button',{name:'生成视频',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    vi.mocked(referenceDataUrl).mockImplementationOnce(async src=>'bytes:'+src).mockImplementationOnce(async src=>'bytes:'+src);
    vi.mocked(streamGeneration).mockImplementation(async (_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/result.mp4'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    const params=vi.mocked(streamGeneration).mock.calls[0][1];
    expect(params).toMatchObject({ prompt:'首帧参考图片 渐变到 尾帧参考图片。首帧参考图片 从春天到 尾帧参考图片。',
      first_frame:'bytes:/spring.png',last_frame:'bytes:/winter.png' });
    expect(params.reference_images).toBeUndefined();
  });

  it.each([false, true])('links image, video and audio by identity and sends the actual per-media ordinals, phone=%s', async phone => {
    enableCanvasSmartReferences();
    vi.stubGlobal('matchMedia', () => ({ matches: phone, addEventListener() {}, removeEventListener() {} }));
    const background = { ...newNode('image', {x:0,y:0}), title:'街景', src:'/scene.png' };
    const portrait = { ...newNode('image', {x:0,y:330}), title:'张三.png', src:'/actor.png' };
    const voice = { ...newNode('audio', {x:0,y:650}), title:'张三.wav', src:'/voice.wav' };
    const motion = { ...newNode('video', {x:0,y:930}), title:'飞跃.mp4', src:'/motion.mp4' };
    const target = { ...newNode('video', {x:400,y:0}), generator:true, title:'短片' };
    const draft = { kind:'video' as const, prompt:'背景 @Image2。', model:'ad-seedance-2.5-480p', resolution:'480p', seconds:5, ratio:'16:9',
      referenceBindings: { 图片1:'disconnected-node', 图片2:background.id } };
    const board = mount({ ...newDocument(), nodes:[background,portrait,voice,motion,target], drafts:{[target.id]:draft},
      edges:[{id:'prior', from:background.id, to:target.id}] });
    fireEvent.doubleClick(screen.getByRole('article', {name:target.title}));
    await waitFor(() => expect(screen.getByRole('button', {name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const original = '背景 @Image1。@张三说：你好。动作参考@飞跃，张三。';
    fireEvent.change(input, {target: {value:original}});
    expect(board.current().edges).toHaveLength(1);
    const quickSubmit = screen.getByRole('button', {name:'生成视频',exact:true});
    await waitFor(() => expect(quickSubmit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(quickSubmit);
    await waitFor(() => expect(board.current().edges).toHaveLength(4));
    expect(input.value).toBe(original);
    expect(board.current().drafts?.[target.id]).toMatchObject({prompt:'背景 @Image2。@张三说：你好。动作参考@飞跃，张三。', videoMode:'multimodal',
      namedReferences:[{text:'@张三',labels:['音频1','图片3']},{text:'@飞跃',labels:['视频1']}],
      referenceBindings: {图片1:'disconnected-node', 图片2:background.id, 图片3:portrait.id, 视频1:motion.id, 音频1:voice.id}});
    expect(board.current().nodes).toHaveLength(5);
    expect(streamGeneration).not.toHaveBeenCalled();
    vi.mocked(streamGeneration).mockImplementation(async (_kind,_params,_signal,cb)=>cb({type:'complete',videoUrl:'/result.mp4'}));
    const submit = screen.getByRole('button', {name:'生成视频',exact:true});
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(streamGeneration).toHaveBeenCalledWith('video',expect.objectContaining({
      prompt:'背景 @Image1。@Audio1 @Image2说：你好。动作参考@Video1，张三。',
      reference_images:['data:image/png;base64,aGVsbG8=','data:image/png;base64,aGVsbG8='],
      reference_videos:['/motion.mp4'],audio_urls:['/voice.wav'],
    }),expect.anything(),expect.anything()));
    expect(streamGeneration).toHaveBeenCalledOnce();
  });

  it('silently binds the current-board asset without opening any dialog even when another project has an identically named asset, and undoes the whole edit', async () => {
    enableCanvasSmartReferences();
    const portrait = { ...newNode('image',{x:0,y:0}), title:'小红.png', src:'/local.png' };
    const initial = { ...newDocument('本地场景'), nodes:[portrait] };
    const other = { ...newDocument('另一部短片'), nodes:[{ ...portrait, src:'/other.png' }] };
    const board = mount(initial, [initial,other]);
    fireEvent.click(screen.getByRole('button', {name:'创作', exact:true}));
    await waitFor(() => expect(screen.getByRole('button', {name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    fireEvent.change(screen.getByLabelText('你想创作什么？'), {target:{value:'@小红站在海边。'}});
    fireEvent.click(screen.getByRole('button', {name:'展开编辑'}));
    expect(screen.queryByRole('dialog', {name:'确认引用素材'})).toBeNull();
    await waitFor(() => expect(board.current().edges).toHaveLength(1), {timeout:3000});
    const { from, to } = board.current().edges[0];
    expect(from).toBe(portrait.id);
    expect(board.current().nodes).toHaveLength(2);
    expect(board.current().drafts?.[to]).toMatchObject({prompt:'@小红站在海边。',referenceBindings:{图片1:portrait.id},
      namedReferences:[{start:0,text:'@小红',labels:['图片1']}]});
    expect(streamGeneration).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name:'撤销', exact:true}));
    expect(board.current().edges).toHaveLength(0);
    expect(board.current().nodes).toEqual(initial.nodes);
    expect(board.current().drafts?.[to]).toBeUndefined();
    expect(board.current().drafts?.general.prompt).toBe('@小红站在海边。');
    await act(async () => {});
  });

  it('never reads candidate media during regular typing and skips descendants when auto matching', async () => {
    enableCanvasSmartReferences();
    let reads = 0;
    const target = { ...newNode('image',{x:350,y:0}), title:'编辑节点', generator:true };
    const unrelated = { ...newNode('image',{x:0,y:0}), title:'星空', get src(){ reads++; return '/sky.png'; } };
    const invalid = { ...newNode('image',{x:700,y:0}), title:'星空', src:'/descendant.png' };
    const doc = { ...newDocument(), nodes:[target,unrelated,invalid], edges:[{id:'e',from:target.id,to:invalid.id}] };
    const onSmartReferences = vi.fn((draft,result,limits) => planSmartReferences(doc,target,[],draft,result,limits,target).draft);
    render(<MemoryRouter><GeneratorPanel selected={target} document={doc} projects={[doc]} references={[]} busy={false}
      onSmartReferences={onSmartReferences} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('button', {name:'生成模型'}).hasAttribute('disabled')).toBe(false));
    const input = screen.getByLabelText('你想创作什么？');
    for (const value of ['普通输入', '场景'.repeat(10000), '星空']) fireEvent.change(input, {target:{value}});
    expect(reads).toBe(0);
    fireEvent.change(input, {target:{value:'@星空。'}});
    await waitFor(() => expect(onSmartReferences).toHaveBeenCalledOnce(), {timeout:3000});
    expect(onSmartReferences.mock.calls[0][1].additions.map((a:any)=>a.id)).toEqual([unrelated.id]);
    expect((input as HTMLTextAreaElement).value).toBe('@星空。');
  });
});

describe('prompt reference mentions', () => {
  it('offers the selected uploaded image as a reference for a new generation', async () => {
    const image = { ...newNode('image', { x: 0, y: 0 }), title: '已上传角色图', src: '/selected-actor.png' };
    render(<MemoryRouter><GeneratorPanel selected={image} document={{ ...newDocument(), nodes: [image] }} references={[image]} busy={false} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    const input = screen.getByLabelText('你想创作什么？');
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    expect(screen.getByRole('option', { name: /已上传角色图/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((input as HTMLTextAreaElement).value).toBe('@图片1 ');
    await waitFor(() => expect(screen.getByRole('button', { name: '生成模型' }).textContent).toContain('Test Image'));
  });
  it('recognizes full-width mention input and resolves it to the correct reference', async () => {
    const image = { ...newNode('image', { x: 0, y: 0 }), title: '角色参考', src: '/actor.png' };
    render(<MemoryRouter><GeneratorPanel references={[image]} busy={false} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()} /></MemoryRouter>);
    const input = screen.getByLabelText('你想创作什么？');
    fireEvent.change(input, { target: { value: '让＠', selectionStart: 2 } });
    expect(screen.getByRole('option', { name: /角色参考/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((input as HTMLTextAreaElement).value).toBe('让＠图片1 ');
    await waitFor(() => expect(screen.getByRole('button', { name: '生成模型' }).textContent).toContain('Test Image'));
  });
  it('inserts a mouse-picked reference before blur can dismiss the menu, preserving surrounding text', async () => {
    const image={...newNode('image',{x:0,y:0}),title:'角色参考',src:'/actor.png'};
    render(<MemoryRouter><GeneratorPanel references={[image]} busy={false} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()}/></MemoryRouter>);
    const input=screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.change(input,{target:{value:'角色=@；保留后文',selectionStart:4}});
    const option=screen.getByRole('option',{name:/角色参考/});
    fireEvent.pointerDown(option,{button:0,pointerId:1});
    fireEvent.mouseDown(option,{button:0});
    fireEvent.blur(input,{relatedTarget:null});
    expect(input.value).toBe('角色=@图片1 ；保留后文');
    expect(screen.queryByRole('listbox',{name:'可引用素材'})).toBeNull();
    await waitFor(()=>expect(input.selectionStart).toBe('角色=@图片1 '.length));
  });

  it('keeps the menu available during pointer focus changes and inserts into a 12000-character prompt', async () => {
    const image={...newNode('image',{x:0,y:0}),title:'角色参考',src:'/actor.png'};
    render(<MemoryRouter><GeneratorPanel references={[image]} busy={false} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()}/></MemoryRouter>);
    const input=screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.change(input,{target:{value:'文'.repeat(11999)+'@',selectionStart:12000}});
    const option=screen.getByRole('option',{name:/角色参考/});
    fireEvent.pointerDown(option,{pointerId:1});
    fireEvent.blur(input,{relatedTarget:null});
    expect(screen.getByRole('listbox',{name:'可引用素材'})).toBeTruthy();
    fireEvent.pointerUp(option,{pointerId:1});
    fireEvent.click(option);
    expect(input.value).toBe('文'.repeat(11999)+'@图片1 ');
    expect(input.maxLength).toBe(-1);
    expect(screen.queryByRole('listbox',{name:'可引用素材'})).toBeNull();
    expect(screen.getByLabelText('提示词字数').textContent).toBe('12004 字符');
    expect(screen.getByLabelText('提示词字数').closest('.studio-inspector-scroll')).toBeNull();
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).textContent).toContain('Test Image'));
  });
  it('shows distinct reference thumbnails, inserts by keyboard, and submits the matching image ordinal', async () => {
    const first={...newNode('image',{x:0,y:0}),title:'小狗',src:'/dog.png'};
    const second={...newNode('image',{x:0,y:0}),title:'花园',src:'/garden.png'};
    const onGenerate=vi.fn();
    const props={references:[first,second],busy:false,onGenerate,onClose:vi.fn(),onConnect:vi.fn()};
    const view=render(<MemoryRouter><GeneratorPanel {...props}/></MemoryRouter>);
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).textContent).toContain('Test Image'));
    const input=screen.getByLabelText('你想创作什么？');
    fireEvent.change(input,{target:{value:'让@',selectionStart:2}});
    expect(screen.getByRole('listbox',{name:'可引用素材'})).toBeTruthy();
    expect(screen.getAllByRole('option').some(n=>n.textContent?.includes('小狗'))).toBe(true);
    fireEvent.keyDown(input,{key:'Enter'});
    expect((input as HTMLTextAreaElement).value).toBe('让@图片1 ');
    view.rerender(<MemoryRouter><GeneratorPanel {...props} references={[second,first]}/></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'生成图像'}));
    expect(onGenerate).toHaveBeenCalledWith(expect.objectContaining({prompt:'让@Image2',inputPrompt:'让@图片1 ',editorPrompt:'让@图片2 '}));
    view.rerender(<MemoryRouter><GeneratorPanel {...props} references={[second]}/></MemoryRouter>);
    expect(screen.getByRole('alert').textContent).toContain('已断开');
    expect((screen.getByRole('button',{name:'生成图像'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('replaces a reference search term in a long prompt without changing surrounding text', async () => {
    const image = {...newNode('image', {x:0,y:0}), title:'角色参考', src:'/actor.png'};
    render(<MemoryRouter><GeneratorPanel references={[image]} busy={false} onGenerate={vi.fn()} onClose={vi.fn()} onConnect={vi.fn()}/></MemoryRouter>);
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.change(input, {target:{value:'文'.repeat(12000)+'@角色参考', selectionStart:12005}});
    fireEvent.mouseDown(screen.getByRole('option', {name:/角色参考/}), {button:0});
    expect(input.value).toBe('文'.repeat(12000)+'@图片1 ');
    expect(screen.queryByRole('listbox', {name:'可引用素材'})).toBeNull();
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).textContent).toContain('Test Image'));
  });

  it.each([12000, 20000, 60000])('connects an unconnected image and preserves the complete %i-character prompt', async length => {
    const image = {...newNode('image', {x:0,y:0}), title:'长度检查参考', src:'/actor.png'};
    const target = {...newNode('video', {x:400,y:0}), generator:true, title:'长度检查目标'};
    const board = mount({...newDocument(), nodes:[image,target]});
    fireEvent.doubleClick(screen.getByRole('article', {name:target.title}));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const prompt = '文'.repeat(length-1)+'@';
    fireEvent.change(input, {target:{value:prompt,selectionStart:length}});
    fireEvent.click(screen.getByRole('option', {name:/长度检查参考/}));
    expect(input.value).toBe('文'.repeat(length-1)+'@图片1 ');
    expect(board.current().edges).toHaveLength(1);
    expect(board.current().drafts?.[target.id].prompt).toBe(input.value);
    await waitFor(()=>expect(screen.getByRole('button',{name:'生成模型'}).hasAttribute('disabled')).toBe(false));
  });

  it('chooses an unconnected canvas image and connects it before generation', async () => {
    const image={...newNode('image',{x:0,y:0}),title:'花园参考',src:'/garden.png'};
    const target={...newNode('image',{x:400,y:0}),title:'生成目标',generator:true};
    const board=mount({...newDocument(),nodes:[image,target]});
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    const input=await screen.findByLabelText('你想创作什么？');
    fireEvent.change(input,{target:{value:'@',selectionStart:1}});
    fireEvent.click(screen.getByRole('option',{name:/花园参考/}));
    expect(board.current().edges.some(e=>e.from===image.id&&e.to===target.id)).toBe(true);
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('@图片1 ');
    expect(board.current().drafts?.[target.id].referenceBindings?.['图片1']).toBe(image.id);
  });
  it('preserves the selected image when another mention creates a new generator', async () => {
    const first = { ...newNode('image', { x: 0, y: 0 }), title: '角色原图', src: '/actor.png' };
    const second = { ...newNode('image', { x: 400, y: 0 }), title: '场景参考', src: '/scene.png' };
    const board = mount({ ...newDocument(), nodes: [first, second] });
    fireEvent.pointerDown(screen.getByRole('article', { name: first.title }), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'), { pointerId: 1 });
    openSelectedComposer();
    const input = screen.getByLabelText('你想创作什么？');
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    fireEvent.click(screen.getByRole('option', { name: /角色原图/ }));
    const prompt = '@图片1 和 @';
    fireEvent.change(input, { target: { value: prompt, selectionStart: prompt.length } });
    fireEvent.click(screen.getByRole('option', { name: /场景参考/ }));
    const target = board.current().nodes.find(node => node.generator)!;
    expect(board.current().edges.filter(edge => edge.to === target.id).map(edge => edge.from)).toEqual([first.id, second.id]);
    expect(board.current().drafts?.[target.id].referenceBindings).toMatchObject({ 图片1: first.id, 图片2: second.id });
    expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('@图片1 和 @图片2 ');
    await waitFor(() => expect(screen.getByRole('button', { name: '生成模型' }).textContent).toContain('Test Image'));
  });
});


describe('cross-project prompt references',()=>{
  it('copies a source into the active project and binds the mention to that local node',async()=>{
    const source={...newNode('image',{x:0,y:0}),title:'其他项目的角色',src:'/actor.png'};
    const target={...newNode('image',{x:400,y:0}),title:'角色生成',generator:true};
    const document={...newDocument(),nodes:[target]};
    const other={...newDocument('角色库'),nodes:[source]};
    const board=mount(document,[document,other]);
    fireEvent.pointerDown(screen.getByRole('article',{name:target.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    const input=await screen.findByLabelText('你想创作什么？');
    fireEvent.change(input,{target:{value:'@',selectionStart:1}});
    fireEvent.click(screen.getByRole('button',{name:'跨项目'}));
    fireEvent.click(screen.getByRole('option',{name:/其他项目的角色/}));
    const local=board.current().nodes.find(n=>n.src===source.src)!;
    expect(local.id).not.toBe(source.id);
    expect(local.origin?.projectId).toBe(other.id);
    expect(board.current().edges.some(e=>e.from===local.id&&e.to===target.id)).toBe(true);
    expect(board.current().drafts?.[target.id].referenceBindings?.['图片1']).toBe(local.id);
    expect(other.nodes).toEqual([source]);
  });
});


describe('canvas image enlargement', () => {
  it('opens the original from a node, zooms and pans without moving the canvas, and closes with Escape', () => {
    const photo = { ...newNode('image', {x:100,y:100}), title:'查看细节', src:'/api/media/original-photo' };
    const board = mount({...newDocument(),nodes:[photo]});
    const before = board.current();
    fireEvent.click(screen.getByRole('button',{name:'放大查看 查看细节'}));
    const dialog = screen.getByRole('dialog',{name:'图片放大预览'});
    const image = within(dialog).getByRole('img',{hidden:true}) as HTMLImageElement;
    expect(image.getAttribute('src')).toBe(photo.src);
    const viewport = within(dialog).getByLabelText('图片查看区域');
    vi.spyOn(viewport,'getBoundingClientRect').mockReturnValue({width:800,height:600,left:0,top:0} as DOMRect);
    Object.defineProperties(image,{naturalWidth:{value:2400},naturalHeight:{value:1800}});
    fireEvent.load(image);
    expect(within(dialog).getByLabelText('图片缩放比例').textContent).toBe('33%');
    fireEvent.click(within(dialog).getByRole('button',{name:'原始尺寸'}));
    expect(within(dialog).getByLabelText('图片缩放比例').textContent).toBe('100%');
    fireEvent.pointerDown(viewport,{button:0,pointerId:10,clientX:400,clientY:300});
    fireEvent.pointerMove(viewport,{pointerId:10,clientX:450,clientY:330});
    fireEvent.pointerUp(viewport,{pointerId:10});
    expect(image.style.transform).toContain('translate(50px, 30px)');
    fireEvent.wheel(viewport,{deltaY:-100,clientX:400,clientY:300});
    expect(Number.parseInt(within(dialog).getByLabelText('图片缩放比例').textContent!)).toBeGreaterThan(100);
    fireEvent.click(within(dialog).getByRole('button',{name:'原始尺寸'}));
    fireEvent.pointerDown(viewport,{button:0,pointerId:20,clientX:300,clientY:300});
    fireEvent.pointerDown(viewport,{button:0,pointerId:21,clientX:500,clientY:300});
    fireEvent.pointerMove(viewport,{pointerId:21,clientX:700,clientY:300});
    expect(within(dialog).getByLabelText('图片缩放比例').textContent).toBe('200%');
    fireEvent.pointerCancel(viewport,{pointerId:20});
    fireEvent.pointerCancel(viewport,{pointerId:21});
    fireEvent.click(within(dialog).getByRole('button',{name:'适应屏幕'}));
    expect(image.style.transform).toContain('translate(0px, 0px)');
    expect(board.current()).toEqual(before);
    fireEvent.keyDown(window,{key:'Escape'});
    expect(screen.queryByRole('dialog',{name:'图片放大预览'})).toBeNull();
  });

  it('returns from an enlarged @ image to the long prompt with the same text and wires', async () => {
    const photo = {...newNode('image',{x:0,y:0}),title:'原图名称',src:'/api/media/reference-photo'};
    const target = {...newNode('image',{x:400,y:0}),title:'创作目标',generator:true};
    const edges = [{id:'ref',from:photo.id,to:target.id}];
    const draft = {kind:'image' as const,prompt:'人物参考 @图片1。'.repeat(35),model:'test-image',ratio:'16:9',resolution:'1K',seconds:5};
    const board = mount({...newDocument(),nodes:[photo,target],edges,drafts:{[target.id]:draft}});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const input = await screen.findByLabelText('你想创作什么？') as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
    const editor = screen.getByRole('dialog',{name:'长文提示词编辑器'});
    fireEvent.click(editor.querySelector('.studio-prompt-chip')!);
    fireEvent.click(within(editor).getByRole('button',{name:'放大图片'}));
    const viewer = screen.getByRole('dialog',{name:'图片放大预览'});
    const close = within(viewer).getByRole('button',{name:'关闭预览'});
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close,{key:'Escape'});
    expect(screen.queryByRole('dialog',{name:'图片放大预览'})).toBeNull();
    expect(screen.getByRole('dialog',{name:'长文提示词编辑器'})).toBe(editor);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe(draft.prompt);
    expect(board.current().edges).toEqual(edges);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('opens connected reference images and reports an original image load error', async () => {
    const photo = {...newNode('image',{x:0,y:0}),title:'参考原图',src:'/api/media/reference-photo'};
    const target = {...newNode('video',{x:400,y:0}),title:'创作目标'};
    mount({...newDocument(),nodes:[photo,target],edges:[{id:'ref',from:photo.id,to:target.id}]});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    fireEvent.click(await screen.findByRole('button',{name:'放大参考图 参考原图'}));
    const dialog = screen.getByRole('dialog',{name:'图片放大预览'});
    fireEvent.error(within(dialog).getByRole('img',{hidden:true}));
    expect(within(dialog).getByRole('alert').textContent).toContain('原图加载失败');
    expect((within(dialog).getByRole('button',{name:'放大图片'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button',{name:'关闭预览'}));
    expect(screen.getByLabelText('创作面板')).toBeTruthy();
  });
});

describe('composer node anchoring',()=>{
  it.each([false,true])('opens creation by double-clicking a node (has media: %s)', async hasMedia => {
    const node={...newNode('image',{x:100,y:100}),title:'双击创作',src:hasMedia ? '/image.png' : undefined};
    mount({...newDocument(),nodes:[node]});
    const card=screen.getByRole('article',{name:node.title});
    fireEvent.pointerDown(card,{button:0,pointerId:1});
    fireEvent.pointerUp(card,{pointerId:1});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.doubleClick(hasMedia ? screen.getByRole('img',{name:node.title}) : screen.getByRole('button',{name:/下一张好作品/}));
    expect(await screen.findByLabelText('创作面板')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(()=>expect(screen.getByLabelText('生成模型').textContent).toContain('Test Image'));
  });
  it('does not add notes when double-clicking canvas whitespace', () => {
    const board=mount();
    fireEvent.doubleClick(screen.getByLabelText('无限画布编辑区'),{clientX:350,clientY:200});
    expect(board.current().nodes).toHaveLength(0);
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'添加文字',exact:true}));
    expect(board.current().nodes).toHaveLength(1);
    expect(board.current().nodes[0].kind).toBe('text');
  });
  it('requires an explicit creation action and never opens on selection or dragging, preserving the draft', async () => {
    const node={...newNode('image',{x:100,y:100}),title:'移动素材',src:'/image.png',generator:true};
    const board=mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const card=screen.getByRole('article',{name:node.title});
    const surface=screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(card,{button:0,pointerId:1,clientX:120,clientY:120});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.pointerUp(surface,{pointerId:1,clientX:120,clientY:120});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    openSelectedComposer();
    const input=await screen.findByLabelText('你想创作什么？');
    fireEvent.change(input,{target:{value:'保留这段创作提示词'}});
    const viewBefore=board.current().view;
    fireEvent.pointerDown(card,{button:0,pointerId:2,clientX:120,clientY:120});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.pointerMove(surface,{pointerId:2,clientX:200,clientY:160});
    fireEvent.pointerUp(surface,{pointerId:2,clientX:200,clientY:160});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    expect(board.current().nodes[0].x).toBeCloseTo(100+80/viewBefore.zoom);
    expect(board.current().nodes[0].y).toBeCloseTo(100+40/viewBefore.zoom);
    expect(board.current().view).toEqual(viewBefore);
    expect(board.current().drafts?.[node.id].prompt).toBe('保留这段创作提示词');
    fireEvent.pointerDown(card,{button:0,pointerId:3});
    fireEvent.pointerUp(surface,{pointerId:3});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    openSelectedComposer();
    expect((await screen.findByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe('保留这段创作提示词');
  });

  it('allows dragging the empty node body without opening the composer, and ignores cancelled clicks', () => {
    const node={...newNode('video',{x:0,y:0}),title:'空视频',generator:true};
    const board=mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const body=screen.getByRole('button',{name:/让画面动起来/});
    const surface=screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(body,{button:0,pointerId:1,clientX:100,clientY:100});
    fireEvent.pointerMove(surface,{pointerId:1,clientX:150,clientY:160});
    fireEvent.pointerUp(surface,{pointerId:1,clientX:150,clientY:160});
    fireEvent.click(body,{detail:1});
    expect(board.current().nodes[0]).toMatchObject({x:50,y:60});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.pointerDown(body,{button:0,pointerId:2});
    fireEvent.pointerCancel(surface,{pointerId:2});
    expect(screen.queryByLabelText('创作面板')).toBeNull();
    fireEvent.click(body);
    expect(screen.queryByLabelText('创作面板')).toBeNull();
  });
  it.each([0.5,1,2])('keeps the composer below and centered on the node at zoom %s',async zoom=>{
    const node={...newNode('image',{x:400,y:300}),title:'位置检查',generator:true};
    const board=mount({...newDocument(),nodes:[node],view:{x:30,y:-10,zoom}});
    fireEvent.pointerDown(screen.getByRole('article',{name:node.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    const panel=await screen.findByLabelText('创作面板');
    const anchor=panel.closest('.studio-composer-anchor') as HTMLElement;
    const assertAnchored=()=>{
      const view=board.current().view;
      const bottomLimit = 700 - 352 - 20;
      expect(parseFloat(anchor.style.top)).toBeCloseTo(Math.min(bottomLimit, (node.y+node.height)*view.zoom+view.y+16));
      expect(parseFloat(anchor.style.left)+parseFloat(anchor.style.width)/2).toBeCloseTo((node.x+node.width/2)*view.zoom+view.x);
    };
    assertAnchored();
    fireEvent.click(screen.getByRole('button',{name:'放大画布'}));
    assertAnchored();
    fireEvent.click(screen.getByRole('button',{name:'缩小画布'}));
    assertAnchored();
  });
});

describe('batch video references', () => {
  it('connects all selected ready assets once, skips cycles and empty nodes, and undoes in one step', () => {
    const image={...newNode('image',{x:0,y:0}),src:'/image.png'};
    const audio={...newNode('audio',{x:0,y:300}),src:'/voice.wav'};
    const text={...newNode('text',{x:0,y:600}),text:'角色设定'};
    const empty=newNode('image',{x:0,y:900});
    const downstream={...newNode('video',{x:900,y:0}),src:'/downstream.mp4'};
    const target={...newNode('video',{x:500,y:0}),title:'目标视频',generator:true};
    const edges=[{id:'existing',from:image.id,to:target.id},{id:'cycle',from:target.id,to:downstream.id}];
    const board=mount({...newDocument(),nodes:[image,audio,text,empty,downstream,target],edges});
    fireEvent.keyDown(window,{key:'a',ctrlKey:true});
    fireEvent.change(screen.getByLabelText('批量连接到视频节点'),{target:{value:target.id}});
    expect(board.current().edges).toHaveLength(4);
    expect(board.current().edges.filter(e=>e.to===target.id).map(e=>e.from)).toEqual([image.id,audio.id,text.id]);
    fireEvent.change(screen.getByLabelText('批量连接到视频节点'),{target:{value:target.id}});
    expect(board.current().edges).toHaveLength(4);
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().edges).toEqual(edges);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('drags one selected output port to connect the whole selection to a video', () => {
    const image={...newNode('image',{x:0,y:0}),title:'批量图片',src:'/image.png'};
    const audio={...newNode('audio',{x:0,y:300}),src:'/voice.wav'};
    const target={...newNode('video',{x:500,y:0}),title:'目标视频',generator:true};
    const initial={...newDocument(),nodes:[image,audio,target],view:{x:0,y:0,zoom:1}};
    const board=mount(initial);
    fireEvent.keyDown(window,{key:'a',ctrlKey:true});
    fireEvent.pointerDown(screen.getByRole('button',{name:'从 批量图片 连接'}),{button:0,pointerId:1,clientX:image.width,clientY:image.height/2});
    const surface=screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerMove(surface,{pointerId:1,clientX:target.x,clientY:target.height/2});
    fireEvent.pointerUp(surface,{pointerId:1,clientX:target.x,clientY:target.height/2});
    expect(board.current().edges.map(e=>[e.from,e.to])).toEqual([[image.id,target.id],[audio.id,target.id]]);
    expect(streamGeneration).not.toHaveBeenCalled();
  });
});

it.each([undefined,'0.5'])('Midjourney canvas default and explicit quality %s through actual composer',async quality=>{
 const {hussMjLimits,HUSS_MJ_MODEL}=await import('../shared/hussMidjourney');
 vi.mocked(fetchImageModels).mockResolvedValueOnce([{id:HUSS_MJ_MODEL,name:HUSS_MJ_MODEL,description:'',available:true,rate:2,routingLimits:hussMjLimits()}]);
 const node={...newNode('image',{x:0,y:0},'watercolor castle'),generator:true,model:HUSS_MJ_MODEL,title:'V82风格测试'};
 const board=mount({...newDocument(),nodes:[node],drafts:{[node.id]:{kind:'image',model:HUSS_MJ_MODEL,prompt:'watercolor castle',resolution:'2K',ratio:'1:1',seconds:5,count:4,mjOptions:{seed:0,style:'raw'}}}});
 fireEvent.doubleClick(screen.getByRole('article',{name:node.title}));
 await waitFor(()=>expect((screen.getByRole('button',{name:'生成图像',exact:true}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByLabelText('生成参数'));fireEvent.click(screen.getByText('风格参数'));
 expect((screen.getByLabelText('随机种子') as HTMLInputElement).value).toBe('0');
 fireEvent.change(screen.getByLabelText('风格化强度'),{target:{value:'250'}});
 expect((screen.getByLabelText('质量') as HTMLSelectElement).value).toBe('1');
 if(quality) fireEvent.change(screen.getByLabelText('质量'),{target:{value:quality}});
 fireEvent.change(screen.getByLabelText('风格参考图直链'),{target:{value:'https://example.com/style.png'}});
 fireEvent.click(screen.getByLabelText('无缝平铺'));
 vi.mocked(streamGeneration).mockImplementation(async(_kind,_params,_signal,cb)=>{cb({type:'content_id',contentId:4242});cb({type:'image_ready',imageUrl:'/uploads/first.png'});cb({type:'complete',imageUrls:['/uploads/first.png','/uploads/second.png']});});
 fireEvent.click(screen.getByRole('button',{name:'生成图像',exact:true}));
 await waitFor(()=>expect(board.current().nodes[0].job?.status).toBe('done'));
 expect(streamGeneration).toHaveBeenCalledWith('image',expect.objectContaining({model:HUSS_MJ_MODEL,n:1,quality:quality || '1',stylize:'250',seed:0,style:'raw',tile:true,sref:'https://example.com/style.png'}),expect.anything(),expect.anything());
 expect(board.current().nodes[0].versions).toHaveLength(2);expect(board.current().drafts?.[node.id].mjOptions).toMatchObject({seed:0,tile:true});
});

it('keeps querying an accepted non-MJ canvas job after a transient storage error without another submission',async()=>{
  vi.mocked(contentApi.getById)
    .mockResolvedValueOnce({status:'review',metadata:{requiresReview:true,resultSaveError:'Worker 503'}})
    .mockResolvedValueOnce({status:'completed',resultUrl:'/uploads/restored.png'});
  const node={...newNode('image',{x:0,y:0},'test'),model:'gpt-image-2',job:{status:'interrupted' as const,contentId:20494,requestId:'original',message:'待核实'}};
  const board=mount({...newDocument(),nodes:[node]});
  await waitFor(()=>expect(board.current().nodes[0].job).toMatchObject({status:'running',message:expect.stringContaining('保存')}));
  await waitFor(()=>expect(board.current().nodes[0].src).toBe('/uploads/restored.png'),{timeout:8000});
  expect(contentApi.getById).toHaveBeenCalledWith(20494,expect.any(AbortSignal));
  expect(streamGeneration).not.toHaveBeenCalled();
},12000);

it('Midjourney canvas continues original-task queries after review and recovers all saved candidates without resubmitting', async () => {
  const { HUSS_MJ_MODEL } = await import('../shared/hussMidjourney');
  vi.mocked(contentApi.getById)
    .mockResolvedValueOnce({status:'review',metadata:{requiresReview:true,upstreamGenerated:true,error:'结果正在恢复'}})
    .mockResolvedValueOnce({status:'completed',resultUrl:'/uploads/recovered-1.png',metadata:{imageUrls:['/uploads/recovered-1.png','/uploads/recovered-2.png']}});
  const node={...newNode('image',{x:0,y:0},'castle'),model:HUSS_MJ_MODEL,settings:{resolution:'2K',seconds:5,mjOptions:{style:'raw',seed:0}},job:{status:'running' as const,contentId:4243,requestId:'original-canvas-request',message:'正在保存',expectedCount:1}};
  const board=mount({...newDocument(),nodes:[node]});
  await waitFor(()=>expect(board.current().nodes[0].job).toMatchObject({status:'interrupted',message:'图片已生成，结果保存待核实，将继续查询原任务。'}));
  await waitFor(()=>expect(board.current().nodes[0].job?.status).toBe('done'),{timeout:8000});
  expect(board.current().nodes[0].versions?.map(v=>v.src)).toEqual(['/uploads/recovered-1.png','/uploads/recovered-2.png']);
  expect(board.current().nodes[0].versions?.every(v=>v.mjOptions?.seed===0)).toBe(true);
  expect(contentApi.getById).toHaveBeenCalledWith(4243,expect.any(AbortSignal));
  expect(streamGeneration).not.toHaveBeenCalled();
},12000);

describe('smooth canvas ergonomics & sections', () => {
  it.each(['mouse','touch'])('moves a played video by its picture with %s but leaves taps and native seeking alone',pointerType=>{
    const node={...newNode('video',{x:100,y:120}),src:'/api/media/movie',title:'视频1'};
    const board=mount({...newDocument(),nodes:[node],view:{x:0,y:0,zoom:1}});
    const stage=screen.getByLabelText('无限画布编辑区');
    const video=screen.getByRole('article',{name:'视频1'}).querySelector('video')!;
    fireEvent.play(video);
    fireEvent.pause(video);
    video.currentTime=7;
    Object.defineProperty(video,'offsetHeight',{value:320});
    vi.spyOn(video,'getBoundingClientRect').mockReturnValue({height:160,bottom:260,top:100} as DOMRect);
    const drag=(y:number,delta:number)=>{
      const send=(element:Element,type:string,x:number,buttons:number)=>{
        const event=new PointerEvent(type,{bubbles:true,pointerId:1,button:type==='pointermove'?-1:0,buttons,clientX:x,clientY:y});
        Object.defineProperty(event,'pointerType',{value:pointerType});
        fireEvent(element,event);
      };
      send(video,'pointerdown',150,1);
      send(stage,'pointermove',150+delta,1);
      send(stage,'pointerup',150+delta,0);
    };
    drag(250,55);
    drag(150,2);
    expect(board.current().nodes[0].x).toBe(100);
    drag(150,55);
    expect(board.current().nodes[0].x).toBe(155);
    expect(video.currentTime).toBe(7);
    expect(video.controls).toBe(true);
  });
  it('drags a card by its title bar and only focuses title input on click-when-selected or double-click', () => {
    const node = { ...newNode('image', { x: 100, y: 120 }), title: '标题栏可拖拽' };
    const board = mount({ ...newDocument(), nodes: [node], view: { x: 0, y: 0, zoom: 1 } });
    const titleInput = screen.getByLabelText('素材名称') as HTMLInputElement;
    const stage = screen.getByLabelText('无限画布编辑区');

    fireEvent.pointerDown(titleInput, { button: 0, pointerId: 1, clientX: 150, clientY: 140 });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 210, clientY: 190 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 210, clientY: 190 });
    expect(board.current().nodes[0]).toMatchObject({ x: 160, y: 170 });
    expect(document.activeElement).not.toBe(titleInput);

    fireEvent.pointerDown(titleInput, { button: 0, pointerId: 2, clientX: 210, clientY: 190 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 210, clientY: 190 });
    expect(document.activeElement).toBe(titleInput);
  });

  it('zooms on gentle mouse wheel ticks, keeps world dot grid proportional, and pans on right-click drag', () => {
    const flushFrame = controlledFrames();
    const node = { ...newNode('text', { x: 0, y: 0 }), title: '测试节点' };
    const board = mount({ ...newDocument(), nodes: [node], view: { x: 0, y: 0, zoom: 0.4 } });
    const stage = screen.getByLabelText('无限画布编辑区');

    expect(stage.style.backgroundSize).toBe(`${48 * 0.4}px ${48 * 0.4}px`);

    const z0 = board.current().view.zoom;
    fireEvent.wheel(stage, { deltaMode: 0, deltaX: 0, deltaY: 24, clientX: 200, clientY: 200 });
    flushFrame();
    expect(board.current().view.zoom).toBeLessThan(z0);

    const beforePan = board.current().view;
    fireEvent.pointerDown(stage, { button: 2, buttons: 2, pointerId: 5, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(stage, { buttons: 2, pointerId: 5, clientX: 360, clientY: 340 });
    fireEvent.pointerUp(stage, { button: 2, pointerId: 5, clientX: 360, clientY: 340 });
    fireEvent.contextMenu(stage, { clientX: 360, clientY: 340 });
    expect(board.current().view.x).toBe(beforePan.x + 60);
    expect(board.current().view.y).toBe(beforePan.y + 40);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('pans while Space is held, returns to left-drag selection, Alt-clones and Shift-locks the drag axis', () => {
    const a = { ...newNode('image', { x: 50, y: 60 }), title: '原卡A', src: '/a.png' };
    const b = { ...newNode('text', { x: 420, y: 60 }), title: '原卡B', text: '文本' };
    const board = mount({ ...newDocument(), nodes: [a, b], view: { x: 0, y: 0, zoom: 1 } });
    const stage = screen.getByLabelText('无限画布编辑区');
    const cardA = screen.getByRole('article', { name: '原卡A' });

    fireEvent.pointerDown(cardA, { button: 0, pointerId: 1, clientX: 80, clientY: 90 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 80, clientY: 90 });
    expect(cardA.className).toContain('is-selected');

    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(stage.classList.contains('is-hand')).toBe(true);
    fireEvent.pointerDown(stage, { button: 0, pointerId: 2, clientX: 800, clientY: 500 });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 870, clientY: 545 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 870, clientY: 545 });
    fireEvent.keyUp(window, { key: ' ', code: 'Space' });
    expect(stage.classList.contains('is-hand')).toBe(false);
    expect(board.current().view).toMatchObject({ x: 70, y: 45, zoom: 1 });
    expect(cardA.className).toContain('is-selected');

    fireEvent.pointerDown(stage, { button: 0, pointerId: 3, clientX: 800, clientY: 500 });
    fireEvent.pointerUp(stage, { pointerId: 3, clientX: 800, clientY: 500 });
    expect(cardA.className).not.toContain('is-selected');

    fireEvent.pointerDown(stage, { button: 0, pointerId: 4, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(stage, { pointerId: 4, clientX: 900, clientY: 600 });
    expect(stage.querySelector('.studio-marquee')).toBeTruthy();
    fireEvent.pointerUp(stage, { pointerId: 4, clientX: 900, clientY: 600 });
    expect(board.current().view).toEqual({ x: 70, y: 45, zoom: 1 });
    expect(screen.getByText('2 项已选')).toBeTruthy();

    const cardB = screen.getByRole('article', { name: '原卡B' });
    fireEvent.pointerDown(cardB, { button: 0, shiftKey: true, pointerId: 5, clientX: 500, clientY: 120 });
    fireEvent.pointerUp(stage, { shiftKey: true, pointerId: 5, clientX: 500, clientY: 120 });
    expect(screen.queryByText('2 项已选')).toBeNull();
    expect(document.querySelectorAll('.studio-node.is-selected')).toHaveLength(1);

    fireEvent.pointerDown(cardA, { button: 0, altKey: true, pointerId: 6, clientX: 150, clientY: 150 });
    fireEvent.pointerMove(stage, { altKey: true, pointerId: 6, clientX: 250, clientY: 230 });
    fireEvent.pointerUp(stage, { altKey: true, pointerId: 6, clientX: 250, clientY: 230 });
    expect(board.current().nodes).toHaveLength(3);
    expect(board.current().nodes[0]).toMatchObject({ id: a.id, x: 50, y: 60 });
    const clone = board.current().nodes[2];
    expect(clone).toMatchObject({ x: 150, y: 140 });

    const cloneEl = screen.getByRole('article', { name: clone.title });
    fireEvent.pointerDown(cloneEl, { button: 0, shiftKey: true, pointerId: 7, clientX: 250, clientY: 230 });
    fireEvent.pointerMove(stage, { shiftKey: true, pointerId: 7, clientX: 340, clientY: 248 });
    fireEvent.pointerUp(stage, { shiftKey: true, pointerId: 7, clientX: 340, clientY: 248 });
    expect(board.current().nodes[2]).toMatchObject({ x: 240, y: 140 });

    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes[2]).toMatchObject({ x: 150, y: 140 });
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().nodes).toHaveLength(2);
  });

  it('leaves shortcut keys to the prompt while editing, including Space, Shift+2 and text selection', () => {
    const node = { ...newNode('image', { x: 100, y: 140 }), generator: true };
    const board = mount({ ...newDocument(), nodes: [node] });
    fireEvent.doubleClick(screen.getByRole('article', { name: node.title }));
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.change(input, { target: { value: '露西 hello' } });
    const view = board.current().view;
    for (const key of [
      { key: ' ', code: 'Space' }, { key: '@', code: 'Digit2', shiftKey: true },
      { key: 'a', ctrlKey: true }, { key: 'h' }, { key: 't' }, { key: 'Delete' },
    ]) {
      expect(fireEvent.keyDown(input, key)).toBe(true);
      expect(stage.classList.contains('is-hand')).toBe(false);
      fireEvent.keyUp(input, key);
    }
    expect(input.value).toBe('露西 hello');
    expect(board.current().view).toEqual(view);
    expect(board.current().nodes.map(n => n.id)).toEqual([node.id]);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it.each([false,true])('arranges only the selected section in one undoable step, phone=%s', phone => {
    vi.stubGlobal('matchMedia', () => ({ matches:phone, addEventListener(){}, removeEventListener(){} }));
    const section = newSection({x:40,y:60});
    const neighbor = newSection({x:1400,y:60}, undefined, 2);
    const a = {...newNode('image',{x:160,y:100}),src:'/reference.png'};
    const b = {...newNode('video',{x:130,y:145}),generator:true};
    const outside = newNode('text',{x:1500,y:100},'独立分镜');
    const initial = parseDocument({...newDocument(), sections:[section,neighbor], nodes:[a,outside,b],
      edges:[{id:'ref',from:a.id,to:b.id}], drafts:{[b.id]:{kind:'video' as const, model:'test-video',
        ratio:'16:9',seconds:5,resolution:'720p',prompt:'@Image1 人物',referenceBindings:{图片1:a.id}}}});
    const board = mount(initial);
    fireEvent.focus(screen.getAllByLabelText('分区名称')[0]);
    const toolbar = screen.getByRole('toolbar',{name:'所选分区操作'});
    const arrange = within(toolbar).getByRole('button',{name:'一键排列'});
    fireEvent.click(arrange);
    const placed = board.current();
    expect(placed.nodes).toEqual([{...a,x:76,y:108},outside,{...b,x:424,y:108}]);
    expect(placed.sections).toEqual([{...section,width:720},neighbor]);
    expect(placed.drafts).toEqual(initial.drafts);
    expect(placed.edges).toEqual(initial.edges);
    expect(placed.view).toEqual(initial.view);
    fireEvent.click(arrange);
    expect(board.current()).toBe(placed);
    if (phone) fireEvent.click(screen.getByRole('button',{name:'更多画布操作'}));
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes).toEqual(initial.nodes);
    expect(board.current().sections).toEqual(initial.sections);
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().nodes).toEqual(placed.nodes);
    expect(board.current().sections).toEqual(placed.sections);
    fireEvent.focus(screen.getAllByLabelText('分区名称')[1]);
    expect(screen.getByRole('button',{name:'一键排列'}).hasAttribute('disabled')).toBe(true);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('draws a section around cards, recolors/renames it, drags contained cards together, and unframes safely with undo', () => {
    const insideA = { ...newNode('image', { x: 100, y: 120 }), title: '区内图A', src: '/a.png' };
    const insideB = { ...newNode('text', { x: 440, y: 120 }), title: '区内文B', text: '台词' };
    const outsideC = { ...newNode('image', { x: 1100, y: 120 }), title: '区外图C', src: '/c.png' };
    const board = mount({ ...newDocument(), nodes: [insideA, insideB, outsideC], view: { x: 0, y: 0, zoom: 1 } });
    const stage = screen.getByLabelText('无限画布编辑区');

    fireEvent.click(screen.getByRole('button', { name: '划定分区' }));
    fireEvent.pointerDown(stage, { button: 0, pointerId: 10, clientX: 60, clientY: 70 });
    fireEvent.pointerMove(stage, { pointerId: 10, clientX: 800, clientY: 460 });
    expect(screen.getByTestId('section-draft').textContent).toContain('包入 2 项');
    fireEvent.pointerUp(stage, { pointerId: 10, clientX: 800, clientY: 460 });

    expect(board.current().sections).toHaveLength(1);
    expect(board.current().sections![0]).toMatchObject({ x: 60, y: 70, width: 740, height: 390 });

    const secInput = screen.getByLabelText('分区名称') as HTMLInputElement;
    fireEvent.focus(secInput);
    fireEvent.change(secInput, { target: { value: '第一幕 · 危机降临' } });
    fireEvent.blur(secInput);
    fireEvent.click(screen.getByRole('button', { name: '分区颜色 晴空蓝' }));
    expect(board.current().sections![0]).toMatchObject({ title: '第一幕 · 危机降临', color: 'sky' });

    fireEvent.pointerDown(secInput, { button: 0, pointerId: 11, clientX: 120, clientY: 50 });
    fireEvent.pointerMove(stage, { pointerId: 11, clientX: 220, clientY: 110 });
    fireEvent.pointerUp(stage, { pointerId: 11, clientX: 220, clientY: 110 });

    expect(board.current().sections![0]).toMatchObject({ x: 160, y: 130 });
    expect(board.current().nodes[0]).toMatchObject({ id: insideA.id, x: 200, y: 180 });
    expect(board.current().nodes[1]).toMatchObject({ id: insideB.id, x: 540, y: 180 });
    expect(board.current().nodes[2]).toMatchObject({ id: outsideC.id, x: 1100, y: 120 });

    fireEvent.click(screen.getByRole('button', { name: '移除分区框' }));
    expect(board.current().sections).toBeUndefined();
    expect(board.current().nodes).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(board.current().sections).toHaveLength(1);
    expect(board.current().sections![0].title).toBe('第一幕 · 危机降临');
  });
});


it.each([0,1])('channel C canvas enforces required reference count %s',async count=>{
 const {defaultRoutingLimits}=await import('../shared/modelRouting');
 const limits={...defaultRoutingLimits(),minImages:1,maxImages:30,maxVideos:10,maxAudios:10,maxReferences:50,resolutions:['720p'],ratios:['16:9'],duration:{mode:'range' as const,min:4,max:30,step:1,values:[]}};
 vi.mocked(fetchVideoModels).mockResolvedValueOnce([{id:'custom-channel-c',name:'Channel C',available:true,requireRef:true,rates:{'720p':1},allowedSeconds:[30],routingLimits:limits}]);
 const generate=vi.fn();
 render(<MemoryRouter><GeneratorPanel references={count?[{...newNode('image',{x:0,y:0}),src:'/ref.png'}]:[]} busy={false} onClose={vi.fn()} onGenerate={generate} onConnect={vi.fn()} draft={{kind:'video',videoMode:'reference',prompt:'castle',model:'custom-channel-c',ratio:'16:9',resolution:'720p',seconds:30}}/></MemoryRouter>);
 const button=screen.getByRole('button',{name:'生成视频',exact:true});
 if(!count){await screen.findByText('图片数量需为 1–30');expect((button as HTMLButtonElement).disabled).toBe(true);fireEvent.click(button);expect(generate).not.toHaveBeenCalled();}
 else {await waitFor(()=>expect((button as HTMLButtonElement).disabled).toBe(false));fireEvent.click(button);expect(generate).toHaveBeenCalledWith(expect.objectContaining({model:'custom-channel-c',routingLimits:expect.objectContaining({minImages:1})}));}
});

describe('responsive studio navigation and history', () => {
  const phoneLayout = () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q === '(max-width: 767px)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
  };

  it('opens the blank node menu without adding a node and closes overflow without losing the selection', () => {
    const board = mount();
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.doubleClick(stage, {clientX:405, clientY:175});
    expect(board.current().nodes).toHaveLength(0);
    fireEvent.click(screen.getByRole('menuitem', {name:'添加文字'}));
    expect(board.current().nodes[0]).toMatchObject({x:405,y:175,kind:'text'});
    const more = screen.getByRole('button',{name:'更多所选操作'});
    fireEvent.click(more);
    expect(screen.getByRole('button',{name:'复制所选'})).toBeTruthy();
    fireEvent.keyDown(window, {key:'Escape'});
    expect(screen.queryByRole('button',{name:'复制所选'})).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('.studio-node.is-selected')).toHaveLength(1);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('preserves the saved draft, media, version IDs and bindings while using the phone dock and viewing history', async () => {
    phoneLayout();
    const image = {...newNode('image',{x:20,y:80}),title:'参考 A',src:'/photo.png'};
    const version = {id:'original-version',src:'/original.mp4',contentId:425,createdAt:1000,prompt:'旧分镜'};
    const video = {...newNode('video',{x:58,y:302}), title:'第一镜', generator:true, src:version.src,
      versions:[version],job:{status:'done' as const,contentId:425}};
    const draft = {kind:'video' as const, model:'test-video', prompt:'镜头移向 @Image1', ratio:'16:9',
      videoMode:'reference' as const, resolution:'720p', seconds:5,referenceBindings:{图片1:image.id}};
    const initial = {...newDocument(),nodes:[image,video],drafts:{[video.id]:draft},edges:[{id:'link',from:image.id,to:video.id}]};
    const before = JSON.stringify(initial);
    const board = mount(initial);
    fireEvent.pointerDown(screen.getByRole('article',{name:video.title}),{pointerId:1,button:0});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    expect(screen.getByText('@Image1')).toBeTruthy();
    expect(screen.queryByRole('navigation',{name:'手机画布操作'})).toBeNull();
    expect(screen.getByRole('button',{name:'下载素材'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'历史版本 1'}));
    expect(screen.getByText('旧分镜')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'关闭节点历史'}));
    openSelectedComposer();
    await waitFor(() => expect((screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement).value).toBe(draft.prompt));
    fireEvent.click(screen.getByRole('button',{name:'收起创作面板'}));
    expect(board.current().view).toEqual(initial.view);
    expect(board.current().drafts?.[video.id]).toMatchObject({prompt:draft.prompt,referenceBindings:draft.referenceBindings});
    expect(board.current().edges).toEqual(initial.edges);
    expect(board.current().nodes[1]).toMatchObject(video);
    expect(JSON.stringify(initial)).toBe(before);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('keeps view tools, asset import and batch creation reachable from the phone dock', () => {
    phoneLayout();
    const board = mount();
    const dock = screen.getByRole('navigation',{name:'手机画布操作'});
    fireEvent.click(within(dock).getByRole('button',{name:'更多'}));
    const tools = within(screen.getByRole('group',{name:'画布操作'}));
    expect(tools.getByRole('button',{name:'素材列表'})).toBeTruthy();
    expect(tools.getByRole('button',{name:'导出画布'})).toBeTruthy();
    fireEvent.click(tools.getByRole('button',{name:'放大画布'}));
    expect(board.current().view.zoom).toBeGreaterThan(1);
    fireEvent.click(tools.getByRole('button',{name:'批量节点'}));
    expect(screen.getByLabelText('批量节点提示词')).toBeTruthy();
    expect(screen.queryByRole('group',{name:'画布操作'})).toBeNull();
    expect(board.current().nodes).toHaveLength(0);
    expect(streamGeneration).not.toHaveBeenCalled();
  });
});

describe.each([false, true])('reference and section workflows on phone=%s', phone => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: phone && q === '(max-width: 767px)', addEventListener() {}, removeEventListener() {},
    }));
  });
  const click = (name: string) => fireEvent.click(screen.getByRole('button', {name, exact: true}));
  async function openSource() {
    const source = {...newNode('image', {x: 0, y: 0}), id:'A', title:'原图 A', src:'/A.png',
      versions:[{id:'v0', src:'/old.png', contentId:12, prompt:'原始记录', createdAt:1}]};
    const second = {...newNode('image', {x: 0, y: 0}), id:'B', title:'他图 B', src:'/B.png'};
    const doc = {...newDocument(), nodes:[source]}, other = {...newDocument('其他画布'), nodes:[second]};
    const board = mount(doc, [doc, other]);
    fireEvent.pointerDown(screen.getByRole('article',{name:source.title}),{button:0,pointerId:1});
    fireEvent.pointerUp(screen.getByLabelText('无限画布编辑区'),{pointerId:1});
    openSelectedComposer();
    await waitFor(() => expect(screen.getByLabelText('生成模型').getAttribute('disabled')).toBeNull());
    return {board, source, other};
  }

  it('matches the added asset after the upload creates a new generator for an existing image', async () => {
    enableCanvasSmartReferences();
    const {board, source} = await openSource();
    fireEvent.change(screen.getByLabelText('创作类型'), {target:{value:'video'}});
    fireEvent.change(screen.getByLabelText('你想创作什么？'), {target:{value:'使用@小青的声音。'}});
    click('上传参考图片 / 视频 / 音频');
    fireEvent.change(screen.getByLabelText('上传节点参考素材'), {target:{files:[new File(['voice'],'小青.wav',{type:'audio/wav'})]}});
    await waitFor(()=>expect(board.current().drafts?.[board.current().edges[0]?.to]?.namedReferences).toEqual([
      {start:2,text:'@小青',labels:['音频1']},
    ]));
    expect(screen.getByLabelText('你想创作什么？')).toHaveProperty('value','使用@小青的声音。');
    const [photo, voice] = board.current().edges;
    expect(photo.from).toBe(source.id);
    expect(voice.to).toBe(photo.to);
    expect(board.current().drafts?.[photo.to].referenceBindings).toMatchObject({图片1:source.id,音频1:voice.from});
    expect(board.current().nodes[0]).toMatchObject(source);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it.each(['library','upload','mention'])('keeps the original in the submitted request when adding by %s', async how => {
    const {board, source, other} = await openSource();
    if (how === 'upload') fireEvent.change(screen.getByLabelText('创作类型'), {target:{value:'video'}});
    const prompt = how === 'mention' ? '从 @图片1 到 @' : '把原图与参考素材合并';
    if (how === 'mention') {
      fireEvent.change(screen.getByLabelText('你想创作什么？'), {target:{value:'从 @',selectionStart:3}});
      fireEvent.click(screen.getByRole('option',{name:/原图 A/}));
    }
    fireEvent.change(screen.getByLabelText('你想创作什么？'), {target:{value:prompt,selectionStart:prompt.length}});
    if (how === 'mention') {
      click('跨项目');
      fireEvent.click(screen.getByRole('option',{name:/他图 B/}));
    } else if (how === 'library') {
      click('从素材库引用');
      click('跨项目素材');
      click('引用为参考');
    } else {
      click('上传参考图片 / 视频 / 音频');
      fireEvent.change(screen.getByLabelText('上传节点参考素材'), {target:{files:[new File(['voice'],'voice.wav',{type:'audio/wav'})]}});
    }
    await waitFor(() => expect(board.current().edges).toHaveLength(2));
    const [first, second] = board.current().edges;
    expect(first.from).toBe(source.id);
    expect(first.to).toBe(second.to);
    expect(first.from).not.toBe(second.from);
    expect(board.current().nodes[0]).toMatchObject(source);
    expect(other.nodes).toHaveLength(1);
    expect(streamGeneration).not.toHaveBeenCalled();
    vi.mocked(referenceDataUrl).mockResolvedValueOnce('bytes:A');
    if (how !== 'upload') vi.mocked(referenceDataUrl).mockResolvedValueOnce('bytes:B');
    vi.mocked(streamGeneration).mockImplementationOnce(async (kind, _params, _signal, cb) => {
      cb(kind === 'video' ? {type:'complete', videoUrl:'/result.mp4'} : {type:'complete', imageUrl:'/result.png'});
    });
    const submit = screen.getByRole('button', {name: how === 'upload' ? '生成视频' : '生成图像', exact:true});
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(streamGeneration).toHaveBeenCalledTimes(1));
    const params = vi.mocked(streamGeneration).mock.calls[0][1];
    expect(params.reference_images).toEqual(how === 'upload' ? ['bytes:A'] : ['bytes:A','bytes:B']);
    expect(vi.mocked(referenceDataUrl).mock.calls.map(args => args[0])).toEqual(how === 'upload' ? ['/A.png'] : ['/A.png','/B.png']);
    if (how === 'upload') expect(params.audio_urls).toHaveLength(1);
    if (how === 'mention') expect(params.prompt).toBe('从 @Image1 到 @Image2');
    expect(board.current().nodes[0].versions?.[0].contentId).toBe(12);
  });

  it('creates no target or history on cancelled upload, closed picker or invalid input', async () => {
    const {board, source} = await openSource();
    click('上传参考图片 / 视频 / 音频');
    fireEvent.change(screen.getByLabelText('上传节点参考素材'), {target:{files:[]}});
    click('从素材库引用');
    fireEvent.keyDown(window, {key:'Escape'});
    expect(screen.getByRole('button',{name:/参考素材 原图 A/})).toBeTruthy();
    click('上传参考图片 / 视频 / 音频');
    fireEvent.change(screen.getByLabelText('上传节点参考素材'), {target:{files:[new File(['bad'],'bad.txt',{type:'text/plain'})]}});
    expect(screen.getByText(/bad.txt/)).toBeTruthy();
    expect(screen.getByRole('button',{name:/参考素材 原图 A/})).toBeTruthy();
    expect(board.current().nodes.map(n => n.id)).toEqual([source.id]);
    expect(board.current().edges).toHaveLength(0);
    expect(streamGeneration).not.toHaveBeenCalled();
  });

  it('removes a disconnected image marker and submits the remaining reference without renumbering the draft', async () => {
    const a = {...newNode('image', {x:0,y:0}), id:'A', src:'/a.png',title:'角色 A'};
    const b = {...newNode('image', {x:0,y:300}), id:'B', src:'/b.png',title:'角色 B'};
    const target = {...newNode('image', {x:390,y:0}), id:'T', title:'画面', generator:true};
    const board = mount({...newDocument(), nodes:[a,b,target], edges:[a,b].map(n=>({id:n.id,from:n.id,to:target.id})),
      drafts:{T:{kind:'image',model:'test-image',ratio:'16:9',seconds:5,resolution:'1K',
        prompt:'角色 A @Image1 走向 @Image2',referenceBindings:bindReferences({},[a,b])}}});
    fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
    const badge = (name: string) => screen.getByRole('article',{name}).querySelector('.studio-node-reference')?.textContent;
    expect(badge(a.title)).toBe('@Image1');
    const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
    expect(input.value).toBe('角色 A @Image1 走向 @Image2');
    if (phone) click('参考素材 角色 A @Image1');
    click('移除参考 角色 A');
    expect(board.current().edges.map(e=>e.from)).toEqual(['B']);
    expect(badge(a.title)).toBeUndefined();
    expect(badge(b.title)).toBe('@Image1');
    expect(board.current().drafts?.T.referenceBindings?.图片1).toBe(a.id);
    expect(input.value).toBe('角色 A 走向 @Image1');
    expect(board.current().drafts?.T.prompt).toBe('角色 A 走向 @Image2');
    const submit = screen.getByRole('button',{name:'生成图像',exact:true});
    await waitFor(()=>expect(submit.hasAttribute('disabled')).toBe(false));
    vi.mocked(referenceDataUrl).mockImplementationOnce(async src=>'bytes:'+src);
    vi.mocked(streamGeneration).mockImplementationOnce(async (_kind,_params,_signal,cb)=>cb({type:'complete',imageUrl:'/result.png'}));
    fireEvent.click(submit);
    await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
    expect(vi.mocked(streamGeneration).mock.calls[0][1]).toMatchObject({prompt:'角色 A 走向 @Image1',reference_images:['bytes:/b.png']});
  });

  it('lets a section gesture reach the empty stage instead of choosing a welcome template', () => {
    const board = mount();
    if (phone) click('更多画布操作');
    click('划定分区');
    expect(screen.queryByLabelText('开始创作')).toBeNull();
    const stage = screen.getByLabelText('无限画布编辑区');
    fireEvent.pointerDown(stage, {button:0,pointerId:1,clientX:160,clientY:300});
    fireEvent.pointerUp(stage, {pointerId:1,clientX:160,clientY:300});
    expect(board.current().sections).toHaveLength(1);
    expect(board.current().nodes).toHaveLength(0);
    expect(streamGeneration).not.toHaveBeenCalled();
  });
});
