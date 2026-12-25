// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { File } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { newNode, newDocument, type CanvasDocument, type GenerationDraft } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';
import { api } from '../client/src/api/client';
import { fetchVideoModels } from '../client/src/api/video';
import { defaultRoutingLimits } from '../shared/modelRouting';
import { referenceDataUrl } from '../client/src/canvas/generation';
import * as images from '../client/src/utils/imageNormalization';
import { bindReferences } from '../client/src/canvas/referenceMentions';

vi.mock('../client/src/api/video',()=>({
  getCachedVideoModels:()=>[], fetchVideoModels:vi.fn(),
  fetchVideoQuote:vi.fn(async(model,resolution,seconds)=>({model,resolution,seconds,cost:2,billingType:'per_call'})),
}));
vi.mock('../client/src/canvas/generation',async original=>({
  ...await original<typeof import('../client/src/canvas/generation')>(),
  referenceDataUrl:vi.fn(async()=> 'data:image/jpeg;base64,AAAA'),
}));

const id = (n:number)=>'20000000-0000-4000-a000-'+String(n).padStart(12,'0');
const media = (n:number)=>'/api/media/'+id(n);
const files = [
  new File(['jpeg'],'A.jpg',{type:'image/jpeg'}),
  new File(['jpeg2'],'B.jpg',{type:'image/jpeg'}),
  new File(['movie'],'motion.mp4',{type:'video/mp4'}),
  new File(['audio'],'voice.wav',{type:'audio/wav'}),
];
const sent:Record<string,unknown>[]=[];
let code=200;
beforeEach(()=>{
  localStorage.setItem('token','signed-in');
  vi.stubGlobal('crypto',webcrypto);
  vi.stubGlobal('File',File);
  vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
  useAuthStore.setState({user:{id:1} as any,isAuthenticated:true,isLoading:false});
  vi.mocked(fetchVideoModels).mockResolvedValue([{id:'ad-seedance-2.5-480p',name:'AD Multi',description:'',available:true,rates:{'480p':1},allowedSeconds:[5]}]);
  vi.spyOn(images,'normalizeImageFile').mockImplementation(async(file,options)=>{
    expect(options?.deferDataUrl).toBe(true);
    return {blob:file,file,dataUrl:'',width:600,height:400,wasHeic:false};
  });
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:any)=>{
    if (url!=='/api/video/generate') throw new Error('Unexpected URL: '+url);
    sent.push(JSON.parse(init.body));
    return code===200 ? new Response('data: {"type":"complete","videoUrl":"/result.mp4"}\n\n') :
      Response.json({error:'登录状态已过期'},{status:code});
  }));
  code=200;
  sent.length=0;
});
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();vi.clearAllMocks();});

function mount(frame=false) {
  const target = {...newNode('video',{x:400,y:0}),generator:true,title:'视频目标'};
  const photos = frame ? ['A','B'].map((title,i)=>({...newNode('image',{x:0,y:i*300}),title,src:media(i+1)})) : [];
  const draft:GenerationDraft = {
    kind:'video',videoMode:'frames',model:'frames',resolution:'720p',prompt:'画面渐变',seconds:5,ratio:'16:9',
    firstFrameId:photos[1]?.id,lastFrameId:photos[0]?.id,referenceBindings:bindReferences({},photos),
  };
  if(frame) vi.mocked(fetchVideoModels).mockResolvedValue([{
    id:'frames',name:'Frames',description:'',available:true,rates:{'720p':1},allowedSeconds:[5],
    routingLimits:{...defaultRoutingLimits(),firstFrame:true,lastFrame:true,maxImages:2},
  }]);
  const initial:CanvasDocument = {...newDocument(),nodes:[target,...photos],
    edges:photos.map(node=>({id:node.id,from:node.id,to:target.id})),drafts:frame?{[target.id]:draft}:{}};
  let current=initial;
  render(<MemoryRouter><CanvasStudio signedIn initial={initial} projects={[initial]} status="已保存"
    onChange={next=>{current=next;}} onCreate={vi.fn()} onSwitch={vi.fn()}/></MemoryRouter>);
  fireEvent.doubleClick(screen.getByRole('article',{name:target.title}));
  return ()=>current.nodes;
}

async function generate(){
  const submit=screen.getByRole('button',{name:'生成视频',exact:true}) as HTMLButtonElement;
  await waitFor(()=>expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
}

it('uploads local images, audio and video once, then the real generation POST contains only original IDs in the right fields',async()=>{
  const post=vi.spyOn(api,'post').mockImplementation(async(path,data)=>{
    if(path!=='/media/direct') throw Error('unexpected upload');
    return {enabled:true,media:{url:media(files.findIndex(file=>file.name===data.filename)+1),bytes:data.size}};
  });
  const ids=files.map((_,i)=>id(i+1));
  const get=vi.spyOn(api,'get').mockResolvedValue({enabled:true,directIds:ids,ownedIds:ids});
  const board=mount();
  fireEvent.click(screen.getByRole('button',{name:'多模态参考'}));
  fireEvent.click(screen.getByRole('button',{name:'上传参考图片 / 视频 / 音频'}));
  fireEvent.change(screen.getByLabelText('上传节点参考素材'),{target:{files}});
  await waitFor(()=>expect(board()).toHaveLength(5));
  fireEvent.change(screen.getByLabelText('你想创作什么？'),{target:{value:'动作和节奏'}});
  await generate();
  await waitFor(()=>expect(board()[0].job?.status).toBe('done'));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({canvasR2Direct:true,canvasRequestId:expect.any(String),expectedCost:2,
    reference_images:[media(1),media(2)],reference_videos:[media(3)],audio_urls:[media(4)]});
  expect(JSON.stringify(sent)).not.toContain('base64');
  expect(post).toHaveBeenCalledTimes(4);
  expect(get).toHaveBeenCalledTimes(1);
  expect(referenceDataUrl).not.toHaveBeenCalled();
});

it.each(['direct','disabled','offline','expired'])('preserves frame binding and resolves pre-submission errors with storage %s',async mode=>{
  vi.stubGlobal('createImageBitmap',async()=>({width:100,height:100,close:vi.fn()}));
  const get=vi.spyOn(api,'get').mockImplementation(async path=>{
    if (mode==='offline') throw Error('Worker 连接失败');
    if (path.startsWith('/media/direct/status')) return {enabled:mode!=='disabled',directIds:[id(1),id(2)],ownedIds:[id(1),id(2)]};
    const src=files.find((_,i)=>path==='/media/'+id(i+1));
    if(!src) throw Error('unexpected download');
    return src;
  });
  vi.spyOn(api,'post').mockImplementation(async(_path,data)=>({enabled:true,
    media:{url:media(files.findIndex(file=>file.size===data.size)+1),bytes:data.size}}));
  if (mode==='expired') code=401;
  const board=mount(true);
  await generate();
  if (mode==='offline'||mode==='expired') {
    await waitFor(()=>expect(board()[0].job?.status).toBe('error'));
    expect(board()[0].job?.requestId).toBeUndefined();
    expect(sent).toHaveLength(mode==='offline'?0:1);
    expect(get.mock.calls.some(([path])=>path.startsWith('/canvas/requests/'))).toBe(false);
    return;
  }
  await waitFor(()=>expect(board()[0].job?.status).toBe('done'));
  expect(sent).toHaveLength(1);
  if(mode==='disabled'){
    expect(sent[0]).not.toHaveProperty('canvasR2Direct');
    expect(referenceDataUrl).toHaveBeenCalledTimes(2);
  } else {
    expect(sent[0]).toMatchObject({canvasR2Direct:true,first_frame:media(2),last_frame:media(1)});
    expect(sent[0]).not.toHaveProperty('reference_images');
    expect(referenceDataUrl).not.toHaveBeenCalled();
  }
  expect(board().slice(1).map(n=>n.src)).toEqual([media(1),media(2)]);
});
