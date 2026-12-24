import { it, afterAll, afterEach, expect, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { serveReplica } from '../server/services/r2VideoDelivery';

vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/r2StorageService.js',()=>({
  confirmedReplica: (key:string)=>key==='uploads/videos/clip.mp4'?{public_url:'https://media.invalid/clip.mp4',size_bytes:5}:null,
}));

const app=express();
app.get('/play',async (req,res)=>{
  if(!await serveReplica(req,res,'/uploads/videos/clip.mp4',req.query.download?'clip.mp4':undefined))
    res.send('local');
});
const server=app.listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/play';
const request=globalThis.fetch;
afterEach(()=>vi.unstubAllGlobals());
afterAll(()=>{server.closeAllConnections();server.close();});
it('streams a range without exposing session headers',async()=>{
  const send=vi.fn(async()=>new Response('ide',{status:206,headers:{'content-range':'bytes 1-3/5','content-length':'3','content-type':'video/mp4'}}));
  vi.stubGlobal('fetch',send);
  const res=await request(base,{headers:{Range:'bytes=1-3',Authorization:'secret',Cookie:'s=secret'}});
  expect(res.status).toBe(206);
  expect(await res.text()).toBe('ide');
  expect(send).toHaveBeenCalledWith('https://media.invalid/clip.mp4',expect.objectContaining({headers:{Range:'bytes=1-3','Accept-Encoding':'identity'}}));
});
it('keeps browser attachment disposition and fails over when offline or truncated',async()=>{
  const send=vi.fn().mockResolvedValueOnce(new Response('video',{headers:{'content-type':'video/mp4','content-length':'5'}}))
    .mockResolvedValueOnce(new Response('vid',{headers:{'content-type':'video/mp4','content-length':'3'}}))
    .mockRejectedValue(new TypeError('offline'));
  vi.stubGlobal('fetch',send);
  const res=await request(base+'?download=1');
  expect(res.headers.get('content-disposition')).toContain('attachment');
  expect(await res.text()).toBe('video');
  for(const suffix of ['','','?local=1'])expect(await (await request(base+suffix)).text()).toBe('local');
  expect(send).toHaveBeenCalledTimes(3);
});
