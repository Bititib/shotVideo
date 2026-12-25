import {createHash} from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import type {Server} from 'node:http';
import sharp from 'sharp';
import jwt from 'jsonwebtoken';
import {env} from '../server/config/env.js';
import {db,sqlite} from '../server/db/index.js';
import {channels,contents,users} from '../server/db/schema.js';
import {ensureR2StorageTable} from '../server/services/r2StorageService.js';
import {protectUploads} from '../server/middleware/uploadAccess.js';
import {mediaPreviews} from '../server/middleware/mediaPreviews.js';
import {privateReferences} from '../server/middleware/privateReferences.js';
import {historyImageRead} from '../server/services/historyImageRestore.js';
import {webImageCredential} from '../server/services/webImageResults.js';
import contentsRouter from '../server/routes/content.js';
import images from '../server/routes/imageGen.js';

vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
const buckets = vi.hoisted(()=>vi.fn(()=>[] as any[]));
vi.mock('../server/services/r2StorageService.js',async original=>({
  ...await original<typeof import('../server/services/r2StorageService.js')>(),historyBuckets:buckets,
  confirmedReplica:(key:string)=>sqlite.prepare('select public_url,size_bytes from r2_object_locations where relative_path=?').get(key)
}));
let server:Server,base:string;
const request = fetch;
const files:string[]=[];
const png=await sharp({create:{width:24,height:30,channels:3,background:'orange'}}).png().toBuffer();
const headers=(id=1)=>({Authorization:'Bearer '+jwt.sign({userId:id},env.JWT_SECRET),'Content-Type':'application/json'});
const origin={id:1,type:'openai',name:'provider',baseUrl:'https://provider.invalid',apiKey:'secret'};
beforeAll(async()=>{
  ensureR2StorageTable(sqlite);
  fs.mkdirSync('data/uploads',{recursive:true});
  for(const id of [1,2]) db.insert(users).values({id,username:'history'+id,passwordHash:'abc',email:id+'@example.invalid',balance:100,isActive:1}).run();
  db.insert(channels).values(origin).run();
  const app=express();app.use(express.json());
  app.use('/api/image-gen',images);
  app.use('/api/contents',contentsRouter);
  app.use(['/uploads','/api/uploads'],protectUploads,mediaPreviews(path.resolve('data/uploads')),historyImageRead);
  app.post('/api/video/validate',privateReferences,(req,res)=>res.json(req.body));
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  base='http://127.0.0.1:'+(server.address() as any).port;
});
afterEach(()=>{
  vi.unstubAllGlobals();buckets.mockReturnValue([]);
  for(const file of files.splice(0)) fs.rmSync(file,{force:true});
});
afterAll(()=>{server.closeAllConnections();server.close();sqlite.close();});
function fixture(mapping=true,extra={}) {
  const key='uploads/'+randomUUID()+'.png',url='/api/'+key;
  const file='data/'+key;
  files.push(file);
  const row=db.insert(contents).values({userId:1,type:'image',status:'completed',modelId:'foo',cost:3,
    resultUrl:url,metadata:JSON.stringify({imageUrls:[url],channelId:1,billingStatus:'settled',...extra})}).returning().get();
  if(mapping) sqlite.prepare("INSERT INTO r2_object_locations(relative_path,bucket_id,public_url,size_bytes,created_at) VALUES(?,?,?,?,datetime('now'))")
    .run(key,8,'https://public.invalid/'+key,png.length);
  return {file,row,url,key,download:base+'/api/image-gen/download?url='+encodeURIComponent(url)};
}
const full=()=>new Response(png,{headers:{'Content-Type':'image/png','Content-Length':String(png.length)}});
const bucket={id:8,accountId:'example',bucket:'history',accessKeyId:'id',secretAccessKey:'secret',keyPrefix:'',publicBaseUrl:'https://public.invalid'};
it('serves full-size mobile and desktop images, thumbnails and authenticated original downloads',async()=>{
  const {download,url,file}=fixture();
  const upstream=vi.fn(full); vi.stubGlobal('fetch',upstream);
  expect((await request(download,{headers:headers(2)})).status).toBe(403);
  expect((await request(base+url,{headers:headers(2)})).status).toBe(404);
  expect(upstream).not.toHaveBeenCalled();
  for(const target of [base+url,download]) {
    const response=await request(target,{headers:{...headers(),'User-Agent':target===download?'Mobile':'Desktop'}});
    expect(response.status).toBe(200);
    if(target===download) expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  }
  expect(fs.existsSync(file)).toBe(false);
  const thumb=await request(base+url+'?preview=image',{headers:headers()});
  expect(thumb.status).toBe(200);
  expect(fs.existsSync(file)).toBe(false);
  expect((await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).format).toBe('webp');
});
it('bypasses an offline Worker for authorized image reads and rejects a mismatched CDN digest',async()=>{
  vi.stubEnv('R2_WORKER_URL','https://worker.invalid');
  vi.stubEnv('R2_WORKER_SECRET','a'.repeat(32));
  const {key,url,download,file}=fixture();
  const digest=createHash('sha256').update(png).digest('hex');
  sqlite.prepare('INSERT INTO r2_edge_objects(path,object_key,bucket,prefix,mime,private,size,digest) VALUES(?,?,?, ?,?,0,?,?)')
    .run(key,key,'example/history','','image/png',png.length,digest);
  sqlite.prepare('INSERT INTO r2_verified_files(relative_path,public_url,bucket_id,size_bytes,digest) VALUES(?,?,8,?,?)')
    .run(key,'https://public.invalid/'+key,png.length,digest);
  buckets.mockReturnValue([bucket]);
  let probes=0,originReads=0;
  vi.stubGlobal('fetch',async(target:string,init:RequestInit={})=>{
    if (target.startsWith('https://worker.invalid/')) {
      probes++;
      return new Response(null,{status:503});
    }
    if (target.startsWith('https://public.invalid/')) {
      const changed=Buffer.from(png); changed[changed.length-1]^=1;
      return new Response(changed,{headers:{'content-length':String(png.length)}});
    }
    expect(init.method ?? 'GET').toBe('GET');
    originReads++;
    return full();
  });
  for (const target of [base+url,download]) {
    const reply=await request(target,{headers:headers(),redirect:'manual'});
    expect(reply.status).toBe(200);
    expect(Buffer.from(await reply.arrayBuffer())).toEqual(png);
  }
  expect(probes).toBeGreaterThan(0);
  expect(originReads).toBe(1);
  expect(fs.readFileSync(file)).toEqual(png);
  vi.unstubAllEnvs();
});
it('repairs missing mapping from signed origin only after matching verified public bytes',async()=>{
  const {download,key,file}=fixture(false);
  buckets.mockReturnValue([bucket]);
  const upstream=vi.fn(full);vi.stubGlobal('fetch',upstream);
  expect(Buffer.from(await (await request(download,{headers:headers()})).arrayBuffer())).toEqual(png);
  expect(fs.readFileSync(file)).toEqual(png);
  expect(sqlite.prepare('select size_bytes from r2_object_locations where relative_path=?').get(key)).toEqual({size_bytes:png.length});
});
it('keeps the signed copy when the public domain serves an HTML error',async()=>{
  const {download,key,file}=fixture(false);
  buckets.mockReturnValue([bucket]);
  vi.stubGlobal('fetch',vi.fn(async (u:string)=>u.startsWith('https://public.invalid')?new Response('<html>'):full()));
  expect((await request(download,{headers:headers()})).status).toBe(200);
  expect(fs.readFileSync(file)).toEqual(png);
  expect(sqlite.prepare('select 1 from r2_object_locations where relative_path=?').get(key)).toBeUndefined();
});
it('recovers just the correct task slot on concurrent requests without writing contents or billing',async()=>{
  const {row,url,download,file}=fixture(false,{upstreamImageCredential:webImageCredential(origin)});
  const before={imageUrls:['/api/uploads/first.png',url],imageResultSlots:[{taskId:'task_B',localUrl:url}],channelId:1,
    upstreamImageCredential:webImageCredential(origin),count:3,failedIndexes:[1]};
  sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(JSON.stringify(before),row.id);
  const upstream=vi.fn(async (u:string|URL,init?:RequestInit)=>{
    if(String(u)==='https://provider.invalid/v1/images/generations/task_B') return Response.json({task_id:'task_B',status:'completed',result:{url:'https://provider.invalid/second.png'}});
    if(String(u)==='https://provider.invalid/second.png') return full();
    throw Error('unexpected request');
  });
  vi.stubGlobal('fetch',upstream);
  const results=await Promise.all([request(download,{headers:headers()}),request(download,{headers:headers()})]);
  expect(results.map(r=>r.status)).toEqual([200,200]);
  expect(fs.readFileSync(file)).toEqual(png);
  expect(upstream.mock.calls.map(([,init])=>init?.method||'GET')).toEqual(['GET','GET']);
  expect(sqlite.prepare('select metadata,status,cost from contents where id=?').get(row.id)).toEqual({metadata:JSON.stringify(before),status:'completed',cost:3});
  expect(db.select().from(users).get()?.balance).toBe(100);
});
it('hydrates authorized first/last frames and ordered batch references before validation',async()=>{
  const a=fixture(),b=fixture();
  const body={reference_images:[b.url,a.url,b.url],first_frame:a.url,last_frame:b.url};
  const upstream=vi.fn(full);vi.stubGlobal('fetch',upstream);
  const post=(id:number)=>request(base+'/api/video/validate',{method:'POST',headers:headers(id),body:JSON.stringify(body)});
  expect((await post(2)).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  expect(await (await post(1)).json()).toEqual(body);
  expect(upstream).toHaveBeenCalledTimes(2);
  for(const item of [a,b]) expect(fs.readFileSync(item.file)).toEqual(png);
});
it('does not publish a truncated or non-image response and refuses mismatched original task IDs',async()=>{
  const {download,file}=fixture(true,{upstreamImageCredential:webImageCredential(origin),upstreamTaskId:'correct'});
  vi.stubGlobal('fetch',vi.fn(async (u:string|URL)=>String(u).includes('provider.invalid')?
    Response.json({task_id:'wrong',status:'completed',result:{url:'https://provider.invalid/no.png'}}):new Response('<html>')));
  expect((await request(download,{headers:headers()})).status).toBe(502);
  expect(fs.existsSync(file)).toBe(false);
});

it('manual retry preserves all original URLs and restores missing files without changing the order',async()=>{
  const a=fixture(),b=fixture();
  const metadata=JSON.stringify({imageUrls:[b.url,a.url],count:2});
  sqlite.prepare('UPDATE contents SET metadata=? WHERE id=?').run(metadata,b.row.id);
  vi.stubGlobal('fetch',vi.fn(full));
  const r=await request(base+'/api/contents/'+b.row.id+'/recover-image',{method:'POST',headers:headers()});
  expect(await r.json()).toMatchObject({imageUrls:[b.url,a.url],recovered:true});
  expect(sqlite.prepare('select metadata from contents where id=?').get(b.row.id)).toEqual({metadata});
  for(const item of [a,b]) expect(fs.readFileSync(item.file)).toEqual(png);
});
