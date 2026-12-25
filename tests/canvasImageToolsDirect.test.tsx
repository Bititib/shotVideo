// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ImageTools from '../client/src/canvas/ImageTools';
import { newNode } from '../client/src/canvas/model';
import { api } from '../client/src/api/client';
import * as upload from '../client/src/api/referenceImageUpload';

const id = 'cfbc20d1-c094-4515-8765-1e4c380caa6e';
const src = '/api/media/'+id;
const large = Object.defineProperty(new File(['source'], 'source.png', {type:'image/png'}),'size',{value:21*1024**2});
const resized = {blob:new Blob(['small'],{type:'image/jpeg'}),width:1024,height:512};
const resize = vi.fn();
const apply = vi.fn();

beforeEach(()=>{
  localStorage.setItem('token','current');
  vi.stubGlobal('Image',class {
    naturalWidth=1024; naturalHeight=512;
    async decode(){}
  });
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({
    drawImage:vi.fn(),translate:vi.fn(),rotate:vi.fn(),scale:vi.fn(),
  } as any);
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,ZWRpdA==');
  vi.stubGlobal('Worker',class {
    onmessage!:(event:unknown)=>void;
    postMessage(input:unknown){resize(input);this.onmessage({data:resized});}
    terminate(){}
  });
  vi.stubGlobal('OffscreenCanvas',class {});
  vi.stubGlobal('createImageBitmap',vi.fn());
  vi.spyOn(upload,'uploadLargeImage').mockResolvedValue(resized);
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if (url===src) return {ok:true,blob:async()=>large};
    throw new Error('Unexpected URL '+url);
  }));
});
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();vi.clearAllMocks();});

function edit(){
  const node = {...newNode('image',{x:0,y:0}),src};
  render(<ImageTools node={node} onApply={apply} onClose={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'旋转 90°'}));
  fireEvent.click(screen.getByRole('button',{name:'生成处理后的图片'}));
  return node;
}

it('keeps a large original in the browser when rotating with direct storage, without posting server chunks',async()=>{
  const get=vi.spyOn(api,'get').mockResolvedValueOnce({enabled:true,ownedIds:[id]}).mockResolvedValueOnce(large);
  const node=edit();
  await waitFor(()=>expect(apply).toHaveBeenCalledWith('data:image/png;base64,ZWRpdA=='));
  expect(node.src).toBe(src);
  expect(get.mock.calls.map(c=>c[0])).toEqual(['/media/direct/status?ids='+id,'/media/'+id]);
  expect(resize).toHaveBeenCalledWith(expect.objectContaining({file:large,maxDimension:4096,maxBytes:3*1024**2}));
  expect(upload.uploadLargeImage).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('retains server normalization for large originals when direct storage is explicitly disabled',async()=>{
  vi.spyOn(api,'get').mockResolvedValueOnce({enabled:false});
  edit();
  await waitFor(()=>expect(apply).toHaveBeenCalledOnce());
  expect(upload.uploadLargeImage).toHaveBeenCalledOnce();
  expect(resize).not.toHaveBeenCalled();
});

it.each(['unowned','unavailable'])('never falls back to server chunks when direct access is %s',async mode=>{
  const get=vi.spyOn(api,'get');
  if(mode==='unowned') get.mockResolvedValueOnce({enabled:true,ownedIds:[]});
  else get.mockRejectedValueOnce(Error('无法读取存储状态'));
  edit();
  expect((await screen.findByRole('alert')).textContent).toMatch(/无权访问|存储状态/);
  expect(apply).not.toHaveBeenCalled();
  expect(upload.uploadLargeImage).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});
