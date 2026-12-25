// @vitest-environment jsdom
import React from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render} from '@testing-library/react';
import CanvasConnections, {connectionPath, connectionPort, prefersVerticalPorts} from '../client/src/canvas/CanvasConnections';
import CanvasNodeCard, {type CanvasNodeActions} from '../client/src/canvas/CanvasNodeCard';
import {newNode, type CanvasNode} from '../client/src/canvas/model';
afterEach(() => {cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('keeps curves crossing the viewport even with both endpoints offscreen, and culls distant curves', () => {
  const nodes=[{...newNode('image',{x:-1000,y:100}),id:'a'},{...newNode('video',{x:1200,y:100}),id:'b'},
    {...newNode('image',{x:2000,y:2000}),id:'c'},{...newNode('video',{x:2400,y:2000}),id:'d'}];
  const edges=[{id:'across',from:'a',to:'b'},{id:'back',from:'b',to:'a'},{id:'far',from:'c',to:'d'},{id:'invalid',from:'missing',to:'a'}];
  const props={nodes,edges,view:{x:0,y:0,zoom:1},viewport:{width:800,height:600}};
  const board=render(<svg><CanvasConnections {...props}/></svg>);
  const curves=board.container.querySelectorAll('path');
  expect(curves).toHaveLength(2);
  expect(curves[0].getAttribute('d')).toContain('M-700,235');
  expect(curves[1].getAttribute('d')).toContain('M1500,235');
  board.rerender(<svg><CanvasConnections {...props} view={{x:-2000,y:-1900,zoom:1}}/></svg>);
  expect(board.container.querySelectorAll('path')).toHaveLength(1);
  expect(board.container.querySelector('path')?.getAttribute('d')).toContain('M2300,2135');
  board.rerender(<svg><CanvasConnections {...props} visible={false}/></svg>);
  expect(board.container.querySelector('path')).toBeNull();
});

it('draws dense connections at the viewport scale, clears hidden links and restores dashes on zoom-in', () => {
  const context={setTransform:vi.fn(),clearRect:vi.fn(),setLineDash:vi.fn(),beginPath:vi.fn(),moveTo:vi.fn(),bezierCurveTo:vi.fn(),stroke:vi.fn()};
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context as any);
  vi.stubGlobal('devicePixelRatio',2);
  const a={...newNode('image',{x:0,y:0}),id:'a'},b={...newNode('video',{x:400,y:0}),id:'b'};
  const props={nodes:[a,b],edges:Array.from({length:301},(_,i)=>({id:String(i),from:a.id,to:b.id})),view:{x:20,y:30,zoom:.3},viewport:{width:800,height:600}};
  const board=render(<CanvasConnections {...props}/>);
  const canvas=board.container.querySelector('canvas')!;
  expect(canvas.width).toBe(1600);expect(canvas.height).toBe(1200);
  expect(context.setTransform).toHaveBeenLastCalledWith(.6,0,0,.6,40,60);
  expect(context.bezierCurveTo).toHaveBeenCalledWith(380,135,320,135,400,135);
  expect(context.bezierCurveTo).toHaveBeenCalledTimes(301);
  expect(context.stroke).toHaveBeenCalledTimes(1);
  expect(canvas.style.width).toBe('800px');
  expect(canvas.style.transform).toContain('translate(-20px,-30px)');
  expect(context.setLineDash).toHaveBeenLastCalledWith([]);
  board.rerender(<CanvasConnections {...props} view={{x:20,y:30,zoom:1}}/>);
  expect(context.setLineDash).toHaveBeenLastCalledWith([5,4]);
  context.stroke.mockClear();
  board.rerender(<CanvasConnections {...props} visible={false}/>);
  expect(context.clearRect).toHaveBeenLastCalledWith(0,0,1600,1200);
  expect(context.stroke).not.toHaveBeenCalled();
});

it('retains visible connections through SVG if a dense canvas context is unavailable', () => {
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  const a={...newNode('image',{x:0,y:0}),id:'a'},b={...newNode('video',{x:400,y:0}),id:'b'};
  const board=render(<CanvasConnections nodes={[a,b]} edges={Array.from({length:301},(_,i)=>({id:String(i),from:a.id,to:b.id}))} view={{x:0,y:0,zoom:1}} viewport={{width:800,height:600}}/>);
  expect(board.container.querySelector('canvas')).toBeNull();
  expect(board.container.querySelectorAll('path')).toHaveLength(301);
});

it('uses the same ports for mobile drag previews, normal connections and dense rendering without changing node coordinates', () => {
  const a = {...newNode('image',{x:20,y:90}),width:288,height:192,src:'/api/media/photo'};
  const b = {...newNode('video',{x:12,y:440}),width:416,height:234,src:'/api/media/movie'};
  const c = {...newNode('video',{x:100,y:800})};
  const from = connectionPort(a,'out',true), to = connectionPort(b,'in',true);
  expect(from).toEqual({x:164,y:282});
  expect(to).toEqual({x:220,y:440});
  expect(connectionPath(from,to,true)).toBe('M164,282 C164,361 220,361 220,440');
  const props = {nodes:[a,b,c],edges:[{id:'ref',from:a.id,to:b.id},{id:'next',from:b.id,to:c.id}],
    view:{x:0,y:0,zoom:1},viewport:{width:390,height:850}};
  const board = render(<CanvasConnections {...props} vertical/>);
  expect(board.container.querySelector('.is-reference')?.getAttribute('d')).toBe(connectionPath(from,to,true));
  expect(board.container.querySelector('.is-dashed')?.getAttribute('d')).toBe('M220,674 C220,737 250,737 250,800');
  board.rerender(<CanvasConnections {...props}/>);
  expect(board.container.querySelector('path')?.getAttribute('d')).toBe('M308,186 C456,186 -136,557 12,557');
  const ctx = {setTransform:vi.fn(),clearRect:vi.fn(),setLineDash:vi.fn(),beginPath:vi.fn(),moveTo:vi.fn(),bezierCurveTo:vi.fn(),stroke:vi.fn()};
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(ctx as any);
  board.rerender(<CanvasConnections {...props} vertical edges={Array.from({length:301},(_,i)=>({...props.edges[0],id:String(i)}))}/>);
  expect(ctx.moveTo).toHaveBeenCalledWith(164,282);
  expect(ctx.bezierCurveTo).toHaveBeenCalledWith(164,361,220,361,220,440);
  expect(ctx.setLineDash).toHaveBeenCalledWith([]);
  expect(a).toMatchObject({x:20,y:90,width:288,height:192});
});

it('infers the prevailing direction from existing edges without moving cards, with vertical ports for new phone boards', () => {
  const a = {...newNode('image',{x:130,y:150}),id:'a',src:'/api/media/ref'};
  const b = {...newNode('video',{x:460,y:150}),id:'b'};
  const c = {...newNode('video',{x:860,y:160}),id:'c'};
  const d = {...newNode('video',{x:860,y:620}),id:'d'};
  const edges = [{id:'ab',from:'a',to:'b'},{id:'bc',from:'b',to:'c'},{id:'cd',from:'c',to:'d'}];
  const nodes = [a,b,c,d];
  const snapshot = JSON.stringify({nodes,edges});
  expect(prefersVerticalPorts({nodes,edges})).toBe(false);
  expect(prefersVerticalPorts({nodes,edges:[edges[2]]})).toBe(true);
  expect(prefersVerticalPorts({nodes,edges:[edges[0],edges[2]]})).toBe(true);
  expect(prefersVerticalPorts({nodes:[],edges})).toBe(true);
  expect(prefersVerticalPorts({nodes,edges:[]})).toBe(true);
  expect(JSON.stringify({nodes,edges})).toBe(snapshot);
});

function cardProps(node: CanvasNode) {
  const current: CanvasNodeActions = {
    begin:vi.fn(), beginLink:vi.fn(), select:vi.fn(), context:vi.fn(), connectClick:vi.fn(), startEdit:vi.fn(), finishEdit:vi.fn(),
    titlePointerDown:vi.fn(), textPointerDown:vi.fn(), editNode:vi.fn(), pick:vi.fn(), downloadNode:vi.fn(), previewNode:vi.fn(), openHistory:vi.fn(),
  };
  return {node,isSelected:true,incomingReady:false,outgoingReady:false,linkState:'' as const,actions:{current}};
}

it('keeps reference identity and node actions separate from drag, rename and resize gestures', () => {
  const node = {...newNode('image',{x:33,y:57}),title:'海岸远景',src:'/api/media/shore'};
  const props = cardProps(node);
  const actions = props.actions.current;
  const card = render(<CanvasNodeCard {...props} referenceLabel="Image2"/>);
  const image = card.getByAltText('海岸远景');
  expect(card.getByText('@Image2')).toBeTruthy();
  expect(card.getByRole('article').style.left).toBe('33px');
  for (const name of ['放大查看 海岸远景','下载图片 海岸远景','从素材库选择 / 替换','更多操作 海岸远景']) {
    if (name === '更多操作 海岸远景') card.rerender(<CanvasNodeCard {...props} phone vertical/>);
    const button = card.getByRole('button',{name});
    fireEvent.pointerDown(button);
    fireEvent.click(button);
  }
  expect(actions.previewNode).toHaveBeenCalledWith(node);
  expect(actions.downloadNode).toHaveBeenCalledWith(node);
  expect(actions.pick).toHaveBeenCalledWith(node.id);
  expect(actions.context).toHaveBeenCalledWith(expect.anything(),node);
  expect(actions.begin).not.toHaveBeenCalled();
  expect(card.queryByText('@Image2')).toBeNull();
  expect(card.getByAltText('海岸远景')).toBe(image);
  fireEvent.pointerDown(image);
  expect(actions.begin).toHaveBeenLastCalledWith(expect.anything(),[node.id]);
  fireEvent.change(card.getByLabelText('素材名称'),{target:{value:'海岸'}});
  expect(actions.editNode).toHaveBeenCalledWith(node.id,{title:'海岸'});
  fireEvent.pointerDown(card.getByLabelText('调整素材大小'));
  expect(actions.begin).toHaveBeenCalledWith(expect.anything(),[node.id],true);
});

it('uses one cover play button then keeps native controls across pauses and selection changes', () => {
  const node = {...newNode('video',{x:0,y:0}),title:'海风',src:'/api/media/wind',ratio:'16:9',settings:{resolution:'720p',seconds:10},
    job:{status:'done' as const,message:'已完成'},versions:[{id:'v1',src:'/api/media/wind',prompt:'海风',createdAt:1}]};
  const props = cardProps(node);
  const play = vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  const card = render(<CanvasNodeCard {...props}/>);
  const video = card.container.querySelector('video')!;
  expect(video.controls).toBe(false);
  expect(video.getAttribute('poster')).toBe('/api/media/wind?preview=poster');
  expect(video.preload).toBe('none');
  expect(play).not.toHaveBeenCalled();
  expect(card.getByText('已完成')).toBeTruthy();
  fireEvent.click(card.getByRole('button',{name:'历史版本 1'}));
  expect(props.actions.current.openHistory).toHaveBeenCalledWith(node.id);
  fireEvent.click(card.getByRole('button',{name:'播放视频 海风'}));
  expect(play).toHaveBeenCalledTimes(1);
  expect(video.controls).toBe(true);
  expect(card.queryByRole('button',{name:'播放视频 海风'})).toBeNull();
  fireEvent.play(video);
  card.rerender(<CanvasNodeCard {...props} isSelected={false} phone vertical={false}/>);
  expect(card.getByRole('article').hasAttribute('data-phone')).toBe(true);
  expect(card.getByRole('article').hasAttribute('data-vertical')).toBe(false);
  expect(card.container.querySelector('video')).toBe(video);
  expect(card.queryByRole('button',{name:'历史版本 1'})).toBeNull();
  expect(card.queryByRole('button',{name:'播放视频 海风'})).toBeNull();
  fireEvent.pointerDown(video,{button:0,pointerType:'touch'});
  expect(props.actions.current.select).toHaveBeenCalledWith(node.id,false);
  expect(props.actions.current.begin).not.toHaveBeenCalled();
  video.currentTime=4;
  fireEvent.pause(video);
  expect(card.queryByRole('button',{name:'播放视频 海风'})).toBeNull();
  expect(video.currentTime).toBe(4);
  expect(video.controls).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
});

it('retries rejected playback only on demand and never overlays the native player for a clip without a poster', async () => {
  const node = {...newNode('video',{x:0,y:0}),title:'海风',src:'/api/media/scene'};
  const props = cardProps(node);
  const load = vi.spyOn(HTMLMediaElement.prototype,'load').mockImplementation(()=>{});
  const play = vi.spyOn(HTMLMediaElement.prototype,'play').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(undefined);
  const card = render(<CanvasNodeCard {...props}/>);
  const video = card.container.querySelector('video')!;
  fireEvent.click(card.getByRole('button',{name:'播放视频 海风'}));
  const retry = await card.findByRole('button',{name:'重试播放 海风'});
  expect(video.controls).toBe(true);
  expect(load).not.toHaveBeenCalled();
  expect(play).toHaveBeenCalledTimes(1);
  Object.defineProperty(video,'error',{value:{code:2},configurable:true});
  fireEvent.error(video);
  expect(load).not.toHaveBeenCalled();
  fireEvent.click(retry);
  expect(load).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledTimes(2);
  expect(card.queryByRole('button',{name:'重试播放 海风'})).toBeNull();
  card.rerender(<CanvasNodeCard {...props} node={{...node,src:'/api/media/scene2'}}/>);
  expect(card.getByRole('button',{name:'播放视频 海风'})).toBeTruthy();
  card.rerender(<CanvasNodeCard {...props} node={{...node,src:'blob:local'}}/>);
  const local = card.container.querySelector('video')!;
  expect(local.controls).toBe(true);
  expect(local.preload).toBe('none');
  expect(local.hasAttribute('poster')).toBe(false);
  expect(card.queryByRole('button',{name:'播放视频 海风'})).toBeNull();
  expect(play).toHaveBeenCalledTimes(2);
});

it('keeps audio playback and text input available on small legacy cards', () => {
  const audio = {...newNode('audio',{x:0,y:0}),height:160,src:'/api/media/voice'};
  const props = cardProps(audio);
  const card = render(<CanvasNodeCard {...props} isSelected={false} phone vertical/>);
  const player = card.container.querySelector('audio')!;
  expect(player.controls).toBe(true);
  expect(player.preload).toBe('none');
  fireEvent.pointerDown(player,{pointerType:'touch',button:0});
  expect(props.actions.current.select).toHaveBeenCalledWith(audio.id,false);
  expect(props.actions.current.begin).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole('button',{name:`下载音频 ${audio.title}`}));
  expect(props.actions.current.downloadNode).toHaveBeenCalledWith(audio);
  const text = {...newNode('text',{x:0,y:0},'镜头 A'),height:160};
  card.rerender(<CanvasNodeCard {...props} node={text} phone vertical/>);
  const input = card.getByLabelText('卡片文字');
  fireEvent.focus(input);
  fireEvent.change(input,{target:{value:'镜头 B'}});
  fireEvent.blur(input);
  expect(props.actions.current.startEdit).toHaveBeenCalledTimes(1);
  expect(props.actions.current.editNode).toHaveBeenCalledWith(text.id,{text:'镜头 B'});
  expect(props.actions.current.finishEdit).toHaveBeenCalledTimes(1);
  expect(card.queryByRole('button',{name:/下载/})).toBeNull();
});

it('shows a single progress message and preserves partial-result details even when a media file exists', () => {
  const node = {...newNode('image',{x:0,y:0}),job:{status:'running' as const,message:'正在保存结果',progress:61}};
  const props = cardProps(node);
  const card = render(<CanvasNodeCard {...props}/>);
  expect(card.getByRole('status').textContent).toBe('正在保存结果 · 61%');
  expect(card.getByRole('progressbar').getAttribute('value')).toBe('61');
  expect(card.queryByRole('button',{name:/下载/})).toBeNull();
  card.rerender(<CanvasNodeCard {...props} node={{...node,src:'/api/media/first',job:{status:'done',message:'部分结果已保留'}}}/>);
  expect(card.getByRole('status').textContent).toBe('部分结果已保留');
  expect(card.queryByRole('progressbar')).toBeNull();
  expect(card.getByRole('button',{name:/下载图片/})).toBeTruthy();
});

it.each([false,true])('keeps a missing poster playable after one bounded retry (phone %s)',phone=>{
  vi.useFakeTimers();
  try {
    const play=vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
    const node={...newNode('video',{x:0,y:0}),title:'海风',src:'/api/media/wind'};
    const card=render(<CanvasNodeCard {...cardProps(node)} phone={phone}/>);
    const poster=card.container.querySelector('img')!;
    fireEvent.error(poster);
    expect(card.getByText('正在重试加载封面')).toBeTruthy();
    act(()=>vi.advanceTimersByTime(2600));
    expect(poster.src).toContain('coverRetry=1');
    fireEvent.error(poster);
    expect(card.getByText('暂无封面，点击播放')).toBeTruthy();
    expect(card.container.querySelector('video')!.preload).toBe('none');
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(card.getByLabelText('播放视频 海风'));
    expect(play).toHaveBeenCalledTimes(1);
    expect(card.queryByText('暂无封面，点击播放')).toBeNull();
  } finally {vi.useRealTimers();}
});
