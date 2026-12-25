import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../client/src/api/client';
import { getAuthSession } from '../client/src/api/authSession';
import { prepareCanvasDirect, fitCanvasOriginal } from '../client/src/canvas/directReferences';
import * as images from '../client/src/utils/imageNormalization';
import { saveCloudWorkspace } from '../client/src/canvas/sync';
import { newDocument, newNode } from '../client/src/canvas/model';

const id = (n: number) => '10000000-0000-4000-a000-' + String(n).padStart(12,'0');
const media = (n: number) => '/api/media/' + id(n);
const jpeg = (...extra: number[]) => new Blob([new Uint8Array([0xff,0xd8,0xff,0xe0,0,2,...extra,0xff,0xd9])],{type:'image/jpeg'});
const source = 'data:audio/wav;base64,UklGRg==';
const grant = { enabled:true, endpoint:'https://worker.example/upload', grant:'signed-ticket' };
const prep = (images:string[] = [], videos:string[] = [], audios:string[] = [], signal = new AbortController().signal) =>
  prepareCanvasDirect({images,videos,audios},'video',1024,new Map([[media(1),32]]),getAuthSession(),signal);
let token = 'site-auth';
beforeEach(() => {
  token = 'site-auth';
  vi.stubGlobal('localStorage',{getItem:()=>token});
  vi.stubGlobal('location',{origin:'https://studio.example'});
  vi.stubGlobal('createImageBitmap',vi.fn(async () => ({width:1024,height:1024,close:vi.fn()})));
});
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

it('keeps trusted originals in position and uploads only the selected local copies and inline inputs to the Worker', async () => {
  const get = vi.spyOn(api,'get').mockResolvedValueOnce({enabled:true,directIds:[id(1),id(3)],ownedIds:[id(1),id(2),id(3)]})
    .mockResolvedValueOnce(jpeg());
  const post = vi.spyOn(api,'post')
    .mockResolvedValueOnce(grant).mockResolvedValueOnce({url:media(4),bytes:8})
    .mockResolvedValueOnce(grant).mockResolvedValueOnce({url:media(5),bytes:4});
  const originalFetch = fetch;
  const put = vi.fn(async () => Response.json({receipt:'verified'}));
  vi.stubGlobal('fetch',(url:string,init:any) => url.startsWith('data:') ? originalFetch(url,init) : put(url,init));
  const originals = [media(1),media(2),media(2),media(1)];
  const result = await prep(originals,[media(3)],[source]);
  expect(result).toEqual({images:[media(1),media(4),media(4),media(1)],videos:[media(3)],audios:[media(5)]});
  expect(originals).toEqual([media(1),media(2),media(2),media(1)]);
  expect(get.mock.calls.map(c=>c[0])).toEqual(['/media/direct/status?ids='+[id(1),id(2),id(3)].join(','),'/media/'+id(2)]);
  expect(post.mock.calls.map(c=>c[0])).toEqual(['/media/direct','/media/direct/complete','/media/direct','/media/direct/complete']);
  expect(post.mock.calls[0][1]).toMatchObject({mime:'image/jpeg',size:8,digest:expect.stringMatching(/^[0-9a-f]{64}$/)});
  expect(JSON.stringify(post.mock.calls)).not.toContain('base64');
  expect(put).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenCalledWith(grant.endpoint,expect.objectContaining({method:'PUT',credentials:'omit',redirect:'error',
    body:expect.any(Blob),headers:{'X-Upload-Ticket':grant.grant}}));
  expect(createImageBitmap).toHaveBeenCalledOnce();
});

it('requests the owned legacy video original once and leaves verified R2 videos in place', async () => {
  const video = new Blob(['old-video'],{type:'video/webm'});
  const get = vi.spyOn(api,'get').mockResolvedValueOnce({enabled:true,ownedIds:[id(1),id(2)],directIds:[id(2)]})
    .mockResolvedValueOnce(video);
  const post = vi.spyOn(api,'post').mockResolvedValueOnce(grant).mockResolvedValueOnce({url:media(3),bytes:video.size});
  const put = vi.fn(async () => Response.json({receipt:'verified'}));
  vi.stubGlobal('fetch',put);
  const paths = [media(1),media(2),media(1)];
  expect((await prep([],paths))?.videos).toEqual([media(3),media(2),media(3)]);
  expect(get.mock.calls.map(c=>c[0])).toEqual(['/media/direct/status?ids='+id(1)+','+id(2),'/media/'+id(1)+'/original']);
  expect(post.mock.calls[0][1]).toMatchObject({mime:video.type,size:video.size});
  expect(put).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledWith(grant.endpoint,expect.objectContaining({method:'PUT',body:video}));
  expect(paths).toEqual([media(1),media(2),media(1)]);
});

it('decodes restored originals and enforces model size, dimension and metadata normalization in the browser',async()=>{
  const clean = jpeg();
  const normalize = vi.spyOn(images,'normalizeImageFile').mockResolvedValue({blob:clean} as images.NormalizedImage);
  expect(await fitCanvasOriginal(clean,'video',1024)).toBe(clean);
  expect(normalize).not.toHaveBeenCalled();
  vi.mocked(createImageBitmap).mockResolvedValueOnce({width:4097,height:300,close:vi.fn()} as any);
  await fitCanvasOriginal(clean,'video',1024);
  await fitCanvasOriginal(jpeg(0xff,0xe1,0,2),'video',1024);
  await fitCanvasOriginal(jpeg(...new Array(32).fill(1)),'video',16);
  expect(normalize).toHaveBeenCalledTimes(3);
  expect(normalize).toHaveBeenLastCalledWith(expect.any(File),expect.objectContaining({
    maxOutputBytes:16,maxDimension:4096,browserOnly:true,outputType:'image/jpeg',deferDataUrl:true,
  }));
});

it('requires an explicit disabled response and never retries at a local endpoint on grant failure or a toggle',async()=>{
  const get = vi.spyOn(api,'get').mockResolvedValueOnce({enabled:false})
    .mockResolvedValueOnce({}).mockResolvedValue({enabled:true,directIds:[]});
  const post = vi.spyOn(api,'post').mockRejectedValueOnce(new Error('配额不足')).mockResolvedValueOnce({enabled:false})
    .mockResolvedValueOnce({enabled:true,media:{url:media(1)+'?preview=image',bytes:4}});
  await expect(prep([],[],[source])).resolves.toBeUndefined();
  await expect(prep([],[],[source])).rejects.toThrow('无法确认直传状态');
  await expect(prep([],[],[source])).rejects.toThrow('配额不足');
  await expect(prep([],[],[source])).rejects.toThrow('存储设置已变化');
  await expect(prep([],[],[source])).rejects.toThrow('回执无效');
  await expect(prep([media(1)+'?preview=image'])).rejects.toThrow('不能提交预览图');
  expect(get).toHaveBeenCalledTimes(5);
  expect(post.mock.calls.map(c=>c[0])).toEqual(Array(3).fill('/media/direct'));
});

it('never downloads or re-uploads a foreign media ID as a local historical source',async()=>{
  const get = vi.spyOn(api,'get').mockResolvedValueOnce({enabled:true,directIds:[],ownedIds:[id(1)]});
  const post = vi.spyOn(api,'post');
  await expect(prep([media(1),media(2)])).rejects.toThrow('无权访问');
  expect(get).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
});

it('does not continue after cancellation, a changed account, or invalid image data', async()=>{
  const controller = new AbortController();
  const post = vi.spyOn(api,'post');
  vi.spyOn(api,'get').mockResolvedValueOnce({enabled:true,directIds:[id(2)],ownedIds:[id(2)]}).mockResolvedValueOnce(jpeg())
    .mockImplementationOnce(async()=>{controller.abort();return {enabled:true};})
    .mockImplementationOnce(async()=>{token='another-user';return {enabled:true};});
  vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('图片解析异常'));
  await expect(prep([media(2)])).rejects.toThrow('图片解析异常');
  await expect(prep([],[],[source],controller.signal)).rejects.toMatchObject({name:'AbortError'});
  await expect(prep([],[],[source])).rejects.toThrow('账号已变化');
  expect(post).not.toHaveBeenCalled();
});

it('preserves offline sources and old paths when sync cannot reach the Worker', async()=>{
  const doc = newDocument();
  doc.nodes=[{...newNode('audio',{x:0,y:0}),src:source},{...newNode('video',{x:0,y:0}),src:media(2)}];
  const post = vi.spyOn(api,'post').mockResolvedValueOnce(grant);
  const put = vi.spyOn(api,'put');
  const originalFetch = fetch;
  vi.stubGlobal('fetch',(url:string,init:any)=>url===grant.endpoint?Promise.reject(Error('offline')):originalFetch(url,init));
  await expect(saveCloudWorkspace({projects:[doc],activeId:doc.id,version:2})).rejects.toThrow('offline');
  expect(doc.nodes.map(n=>n.src)).toEqual([source,media(2)]);
  expect(post).toHaveBeenCalledOnce();
  expect(put).not.toHaveBeenCalled();
});
