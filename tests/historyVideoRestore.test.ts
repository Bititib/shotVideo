import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import express from 'express';
import type {Server} from 'node:http';
import {db,sqlite} from '../server/db/index.js';
import {channels,contents,users} from '../server/db/schema.js';
import {configureUploadAccess} from '../server/services/uploadAccess.js';
import {ensureR2StorageTable} from '../server/services/r2StorageService.js';
import video from '../server/routes/video.js';

vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoCompatibilityService.js',async original=>({
  ...await original<typeof import('../server/services/videoCompatibilityService.js')>(),
  isCompatible:async (file:string)=>{if(fs.readFileSync(file,'utf8')!=='0000ftypisom') throw Error('invalid');return true;},
  prepareVideoForDelivery:async (file:string)=>file,
}));
const buckets = vi.hoisted(()=>vi.fn(()=>[] as any[]));
vi.mock('../server/services/r2StorageService.js',async original=>({
  ...await original<typeof import('../server/services/r2StorageService.js')>(),historyBuckets:buckets
}));
let server:Server,base:string;
const request = fetch;
const files:string[]=[];
beforeAll(async()=>{
  configureUploadAccess(sqlite);
  ensureR2StorageTable(sqlite);
  db.insert(users).values({id:1,username:'history',passwordHash:'abc',email:'test@example.invalid',balance:100}).run();
  db.insert(channels).values({id:1,name:'history',type:'snumom',baseUrl:'https://provider.invalid',apiKey:'private'}).run();
  const app=express();app.use('/api/video',video);
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  base='http://127.0.0.1:'+(server.address() as any).port+'/api/video/download?url=';
});
afterEach(()=>{
  vi.unstubAllGlobals();buckets.mockReturnValue([]);
  for(const file of files.splice(0)) fs.rmSync(file,{force:true});
});
afterAll(()=>{server.closeAllConnections();server.close();sqlite.close();});
function fixture(status='completed') {
  const src='/uploads/videos/video_'+randomUUID()+'.mp4';
  const file='data'+src;
  files.push(file);
  const row=db.insert(contents).values({userId:1,type:'video',status,modelId:'wan3.0-video',cost:3,
    resultUrl:src,metadata:JSON.stringify({videoId:'task_old',channelId:1,billingStatus:'settled'})}).returning().get();
  return {file,row,url:base+encodeURIComponent(src),src};
}
const full=()=>new Response('0000ftypisom',{headers:{'Content-Type':'video/mp4','Content-Length':'12'}});
it('restores one original task for concurrent mobile and desktop downloads without settlement',async()=>{
  const {file,row,url}=fixture();
  const upstream=vi.fn(async (url:string,init?:RequestInit)=>{
    if(url==='https://provider.invalid/v1/videos/task_old') return Response.json({task_id:'task_old',status:'completed',url:'https://cdn.invalid/old.mp4'});
    if(url==='https://cdn.invalid/old.mp4') return full();
    throw Error('unexpected');
  });
  vi.stubGlobal('fetch',upstream);
  const responses=await Promise.all([request(url),request(url,{headers:{'User-Agent':'Mobile',Range:'bytes=0-3'}})]);
  expect(await responses[0].text()).toBe('0000ftypisom');
  expect(await responses[1].text()).toBe('0000');
  expect(fs.existsSync(file)).toBe(true);
  expect(await (await request(url)).text()).toBe('0000ftypisom');
  expect(upstream.mock.calls.map(([,init])=>init?.method||'GET')).toEqual(['GET','GET']);
  expect(db.select().from(contents).all()).toEqual([row]);
  expect(db.select().from(users).get()?.balance).toBe(100);
});
it('refuses failed records, mismatched IDs and repeated failed attempts',async()=>{
  const upstream=vi.fn(async()=>Response.json({task_id:'task_wrong',status:'completed',url:'https://cdn.invalid/wrong.mp4'}));
  vi.stubGlobal('fetch',upstream);
  expect((await request(fixture('failed').url)).status).toBe(404);
  const {url,file}=fixture();
  expect((await request(url)).status).toBe(502);
  expect((await request(url)).status).toBe(502);
  expect(fs.existsSync(file)).toBe(false);
  expect(upstream).toHaveBeenCalledTimes(1);
});
it.each([true,false])('recovers signed origin, only reindexes verified public bytes (%s)',async ok=>{
  const {url,src}=fixture();
  buckets.mockReturnValue([{id:8,accountId:'example',bucket:'history',accessKeyId:'id',secretAccessKey:'secret',keyPrefix:'',publicBaseUrl:'https://public.invalid'}]);
  const fetcher=vi.fn(async (url:string,init:RequestInit)=>{
    if(url.startsWith('https://public.invalid')) {
      if(!ok) return new Response('login',{status:403});
      if(new Headers(init.headers).has('range')) return new Response('0',{status:206,headers:{'Content-Range':'bytes 0-0/12','Content-Length':'1','Content-Type':'video/mp4'}});
    }
    return full();
  });
  vi.stubGlobal('fetch',fetcher);
  expect(await (await request(url)).text()).toBe('0000ftypisom');
  expect(!!sqlite.prepare('SELECT 1 FROM r2_object_locations WHERE relative_path=?').get(src.slice(1))).toBe(ok);
  expect(fetcher.mock.calls.some(([u])=>u.includes('provider.invalid'))).toBe(false);
});

it('restores batch archive inputs at the original path and does not overwrite a concurrent file',async()=>{
  const {src,file}=fixture();
  const {videoForArchive}=await import('../server/services/r2VideoDelivery.js');
  const path=await import('node:path');
  vi.stubGlobal('fetch',vi.fn(async (url:string)=>{
    if(url.includes('provider.invalid')) return Response.json({task_id:'task_old',status:'completed',url:'https://cdn.invalid/old.mp4'});
    fs.writeFileSync(file,'newer',{flag:'wx'});
    return full();
  }));
  const restored=await videoForArchive(src,path.resolve('data/uploads'));
  expect(fs.readFileSync(restored,'utf8')).toBe('newer');
});
it('does not publish an upstream result after the task association changes',async()=>{
  const {url,row,file}=fixture();
  vi.stubGlobal('fetch',vi.fn(async (endpoint:string)=>{
    if(endpoint.includes('provider.invalid')) return Response.json({task_id:'task_old',status:'completed',url:'https://cdn.invalid/old.mp4'});
    sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run('{}',row.id);
    return full();
  }));
  expect((await request(url)).status).toBe(502);
  expect(fs.existsSync(file)).toBe(false);
});
it('does not restore a partial upstream response or HTML login page',async()=>{
  for(const response of [new Response('0000ftypisom',{status:206}),new Response('<html/>')]){
    const {url,file}=fixture();
    vi.stubGlobal('fetch',vi.fn(async (endpoint:string)=>endpoint.includes('provider.invalid')
      ? Response.json({task_id:'task_old',status:'completed',url:'https://cdn.invalid/old.mp4'}) : response));
    expect((await request(url)).status).toBe(502);
    expect(fs.existsSync(file)).toBe(false);
  }
});
