// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newNode, newDocument, parseDocument, type CanvasDocument } from '../client/src/canvas/model';
import { captureVideoFrame } from '../client/src/canvas/videoFrameCapture';
import { useAuthStore } from '../client/src/stores/authStore';
import { streamGeneration } from '../client/src/canvas/generation';
import { downloadGeneratedImage } from '../client/src/api/imageGen';
import { defaultRoutingLimits } from '../shared/modelRouting';
import { fetchVideoModels } from '../client/src/api/video';

vi.mock('../client/src/canvas/videoFrameCapture', () => ({captureVideoFrame:vi.fn()}));
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels:()=>[], fetchVideoModels:vi.fn(),
  fetchVideoQuote:async(model:string,resolution:string,seconds:number)=>({model,resolution,seconds,cost:2,billingType:'per_call'}),
}));
vi.mock('../client/src/api/imageGen',async original=>({...await original<object>(),downloadGeneratedImage:vi.fn()}));
vi.mock('../client/src/canvas/generation', async original=>({
  ...await original<object>(), referenceDataUrl:async(src:string)=>src, streamGeneration:vi.fn(),
}));
const frame = {src:'data:image/png;base64,YQ==',width:1280,height:720,time:1.25};
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('Unexpected network access')));
  localStorage.setItem('token','canvas-frame-test');
  useAuthStore.setState({user:{id:1} as any,isAuthenticated:true,isLoading:false});
  vi.mocked(captureVideoFrame).mockResolvedValue(frame);
  vi.mocked(fetchVideoModels).mockResolvedValue([
    {id:'plain',name:'普通模型',description:'',available:true,rates:{'720p':1},allowedSeconds:[5]},
    {id:'frame-model',name:'续拍模型',description:'',available:true,rates:{'720p':1},allowedSeconds:[5],
      routingLimits:{...defaultRoutingLimits(),firstFrame:true,lastFrame:true,maxImages:2}},
  ]);
  vi.mocked(streamGeneration).mockImplementation(async(_kind,_params,_signal,notify)=>notify({type:'complete',videoUrl:'/result.mp4'}));
});
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();vi.clearAllMocks();});

function mount() {
  const source = {...newNode('video',{x:0,y:0}),title:'海岸',src:'data:video/mp4;base64,YQ=='};
  const initial: CanvasDocument = {...newDocument(),nodes:[source]};
  let current = initial;
  const ui = render(<MemoryRouter><CanvasStudio initial={initial} projects={[initial]} status="已保存"
    onChange={next=>{current=next;}} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  const card = screen.getByRole('article',{name:source.title});
  const menu = () => fireEvent.click(within(card).getByRole('button',{name:'截帧与续拍 海岸'}));
  const context = () => fireEvent.contextMenu(card,{clientX:60,clientY:80});
  return {source,card,menu,context,current:()=>current,unmount:ui.unmount};
}
function choose(name:string) { fireEvent.click(screen.getByRole('menuitem',{name})); }
const capture = vi.mocked(captureVideoFrame);

it.each(['first','last'] as const)('adds a standalone %s image via the card or right-click and can undo it',async position=>{
  const board = mount();
  if(position==='first') board.menu(); else board.context();
  for (const name of ['截取首帧','截取当前帧','截取尾帧','尾帧续拍']) expect(screen.getByRole('menuitem',{name})).toBeTruthy();
  choose(position==='first'?'截取首帧':'截取尾帧');
  await waitFor(()=>expect(board.current().nodes).toHaveLength(2));
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({id:board.source.id}),position,expect.anything());
  const [source,image]=parseDocument(board.current()).nodes;
  expect(source.src).toBe(board.source.src);
  expect(image).toMatchObject({kind:'image',src:frame.src,ratio:'16:9'});
  expect(board.current().edges).toEqual([]);
  expect(streamGeneration).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'下载素材'}));
  expect(downloadGeneratedImage).toHaveBeenCalledWith(frame.src,image.title+'.png');
  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  expect(board.current().nodes).toHaveLength(1);
});

it('uses the paused card player for current frame capture',async()=>{
  const board=mount();
  const video=board.card.querySelector('video')!;
  Object.defineProperties(video,{readyState:{value:3},currentTime:{value:1.25},paused:{value:false}});
  const pause=vi.spyOn(video,'pause').mockImplementation(()=>{});
  board.context();
  choose('截取当前帧');
  await waitFor(()=>expect(board.current().nodes).toHaveLength(2));
  expect(pause).toHaveBeenCalledOnce();
  expect(capture.mock.calls[0][2].video).toBe(video);
  expect(capture.mock.calls[0][1]).toBe('current');
  expect(board.current().nodes[1].title).toContain('1.25s');
});

it('opens a seekable preview for an unplayed card and captures from that preview',async()=>{
  const board=mount();
  board.menu(); choose('截取当前帧');
  const dialog=screen.getByRole('dialog',{name:'素材预览'});
  expect(capture).not.toHaveBeenCalled();
  const player=dialog.querySelector('video')!;
  expect(player.autoplay).toBe(false);
  fireEvent.click(within(dialog).getByRole('button',{name:'截取当前帧'}));
  await waitFor(()=>expect(board.current().nodes).toHaveLength(2));
  expect(capture.mock.calls[0][2].video).toBe(player);
  expect(screen.queryByRole('dialog',{name:'素材预览'})).toBeNull();
});

it('creates a continuation draft only, then sends only its first frame on explicit generation',async()=>{
  const board=mount();
  board.context(); choose('预览素材');
  const dialog=screen.getByRole('dialog',{name:'素材预览'});
  fireEvent.click(within(dialog).getByRole('button',{name:'尾帧续拍'}));
  await waitFor(()=>expect(board.current().nodes).toHaveLength(3));
  const [original,image,target]=board.current().nodes;
  await waitFor(()=>expect(board.current().drafts?.[target.id]?.model).toBe('frame-model'));
  expect(original.src).toBe(board.source.src);
  expect(capture.mock.calls[0][1]).toBe('last');
  expect(board.current().edges).toMatchObject([{from:image.id,to:target.id}]);
  expect(parseDocument(board.current()).drafts?.[target.id]).toMatchObject({
    firstFrameId:image.id,lastFrameId:'',videoMode:'frames',prompt:'',
  });
  expect(streamGeneration).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('你想创作什么？'),{target:{value:'镜头继续前进'}});
  const button=screen.getByRole('button',{name:'生成视频',exact:true});
  await waitFor(()=>expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
  await waitFor(()=>expect(streamGeneration).toHaveBeenCalledOnce());
  const params=vi.mocked(streamGeneration).mock.calls[0][1] as any;
  expect(params).toMatchObject({model:'frame-model',first_frame:frame.src,prompt:'镜头继续前进'});
  expect(params.reference_images).toBeUndefined();
  expect(params.reference_videos).toBeUndefined();
  expect(params.last_frame).toBeUndefined();
});

it('keeps the board intact on failure, supports retry and undoes a continuation in one step',async()=>{
  const board=mount();
  capture.mockRejectedValueOnce(new Error('无法定位到指定的视频画面。'));
  board.menu(); choose('尾帧续拍');
  await screen.findByText('无法定位到指定的视频画面。');
  expect(board.current().nodes).toHaveLength(1);
  board.menu(); choose('尾帧续拍');
  await waitFor(()=>expect(board.current().nodes).toHaveLength(3));
  const target=board.current().nodes[2];
  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  expect(board.current().nodes).toHaveLength(1);
  expect(board.current().drafts?.[target.id]).toBeUndefined();
  expect(board.current().edges).toHaveLength(0);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('discards a pending capture after closing preview even when decoding finishes late',async()=>{
  let finish!: (value:typeof frame)=>void;
  capture.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const board=mount();
  board.menu(); choose('预览素材');
  const dialog=screen.getByRole('dialog',{name:'素材预览'});
  fireEvent.click(within(dialog).getByRole('button',{name:'截取尾帧'}));
  expect(within(dialog).getByRole('button',{name:'尾帧续拍'}).hasAttribute('disabled')).toBe(true);
  fireEvent.click(within(dialog).getByRole('button',{name:'关闭预览'}));
  expect(capture.mock.calls[0][2].signal.aborted).toBe(true);
  await act(async()=>finish(frame));
  expect(board.current().nodes).toHaveLength(1);
  expect(board.current().edges).toEqual([]);
});
