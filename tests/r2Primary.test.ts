import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {get, type IncomingMessage} from 'node:http';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import express from 'express';
import sharp from 'sharp';
import { sqlite } from '../server/db/index.js';
import { deleteR2Bucket, ensureR2StorageTable, getConfirmedR2ObjectUrl, invalidateR2ConfigCache,
  mirrorFileToR2InBackground, saveR2Config, runR2BackfillSync, verifiedFile } from '../server/services/r2StorageService.js';
import { ensureWorkingFile } from '../server/services/r2WorkingFiles.js';
import { mirrorPrivate, ensurePrivateFile } from '../server/services/r2PrivateFiles.js';
import { runR2Maintenance, trimMediaCache } from '../server/services/r2Maintenance.js';
import { publicReferenceRoot, publishReferenceBytesAsync, publishReferenceUrl, publishUpstreamReference } from '../server/services/publicReferenceService.js';
import { mediaPreviews } from '../server/middleware/mediaPreviews.js';
import { historyImageRead } from '../server/services/historyImageRestore.js';
import { configureUploadAccess, registerUpload } from '../server/services/uploadAccess.js';
import { protectUploads } from '../server/middleware/uploadAccess.js';
import { preparePrivateReferences } from '../server/middleware/privateReferences.js';
import { serveReplica } from '../server/services/r2VideoDelivery.js';

vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/routes/media.js',()=>({mediaUser:(req:any)=>Number(req.get('x-user'))}));
const originalFetch=fetch, originalDir=process.cwd();
const png=await sharp({create:{width:12,height:6,channels:3,background:'green'}}).png().toBuffer();
const store=new Map<string,Buffer>();
let cwd:string, corrupt='', offline=false;
const request=vi.fn(async (url:string,init:RequestInit={})=>{
  if (offline || (corrupt==='cdn-down' && url.startsWith('https://cdn.'))) throw Error('offline');
  const u=new URL(url);
  const key=u.pathname.replace(/^\/(?:testbucket\/)?/,'');
  const headers=new Headers(init.headers);
  if (init.method==='PUT') {
    if (headers.get('if-none-match')==='*' && store.has(key)) return new Response(null,{status:412});
    store.set(key,init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : Buffer.from(init.body as Uint8Array));
    return new Response(null,{status:200});
  }
  const data=store.get(key);
  if (!data) return new Response(null,{status:404});
  if (headers.has('range')) return new Response(data.subarray(0,1),{status:206,headers:{
    'content-range':'bytes 0-0/'+data.length,'content-length':'1','content-type':'video/mp4',
    'content-disposition':u.searchParams.get('response-content-disposition') || 'inline',
  }});
  const body=u.hostname==='cdn.example.org' && key.includes(corrupt) && corrupt ? Buffer.alloc(data.length) : data;
  return new Response(body,{headers:{'content-length':String(data.length),'content-type':'video/mp4'}});
});
beforeEach(async()=>{
  cwd=await fs.mkdtemp(path.join(os.tmpdir(),'r2-primary-'));
  process.chdir(cwd);
  store.clear(); request.mockClear(); corrupt=''; offline=false;
  vi.stubGlobal('fetch',request);
  ensureR2StorageTable(sqlite);
  sqlite.exec('DELETE FROM r2_local_tasks; DELETE FROM r2_private_files; DELETE FROM r2_verified_files; DELETE FROM r2_object_locations; DELETE FROM r2_storage_buckets; DELETE FROM r2_storage_config;');
  invalidateR2ConfigCache();
  configureUploadAccess(sqlite);
  const settings=saveR2Config({enabled:true,bucket:'testbucket',accountId:'account12345678',accessKeyId:'access12345',
    secretAccessKey:'secret-testing-12345',publicBaseUrl:'https://cdn.example.org'});
  expect(settings.deleteLocalAfterUpload).toBe(true);
});
afterEach(async()=>{
  process.chdir(originalDir);
  vi.unstubAllGlobals();
  await fs.rm(cwd,{recursive:true,force:true});
});
async function local(key:string,bytes=png) {
  const file=path.resolve('data',key);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,bytes);
  return file;
}
function browser(url:string,destination:string) {
  return new Promise<IncomingMessage>((resolve,reject)=>{
    get(url,{headers:{'Sec-Fetch-Dest':destination,'Sec-Fetch-Mode':destination==='document'?'navigate':'no-cors','x-user':'17'}},
      res=>{res.resume();resolve(res);}).on('error',reject);
  });
}
async function http(app:express.Express,run:(base:string)=>Promise<void>) {
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  try { await run('http://127.0.0.1:'+(server.address() as any).port); }
  finally {server.closeAllConnections();server.close();}
}

it('keeps authenticated history, archived thumbnails and original reference bytes usable after eviction',async()=>{
  const key='uploads/history-assets/'+randomUUID()+'.png';
  const file=await local(key);
  registerUpload('/'+key,17);
  await mirrorFileToR2InBackground(file,key,'image/png');
  await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
  saveR2Config({enabled:false});
  invalidateR2ConfigCache();
  expect(verifiedFile(key)?.size_bytes).toBe(png.length);
  expect([...store.keys()].some(k=>k.startsWith('media-previews/'))).toBe(true);
  const app=express();
  app.use('/uploads',protectUploads,mediaPreviews(path.resolve('data/uploads')),historyImageRead);
  await http(app,async base=>{
    const url=base+'/'+key;
    const headers={'x-user':'17'};
    expect((await originalFetch(url+'?preview=image',{headers:{'x-user':'18'}})).status).toBe(404);
    const image=await originalFetch(url,{headers});
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    const preview=await originalFetch(url+'?preview=image',{headers});
    expect((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format).toBe('webp');
    const direct=await browser(url,'image');
    expect(direct.statusCode).toBe(302);
    expect(direct.headers.location).toContain('X-Amz-Expires=900');
    expect(direct.headers.location).not.toContain('secret-testing');
  });
  await preparePrivateReferences({images:['/'+key]},()=>17);
  expect(await fs.readFile(file)).toEqual(png);
  await expect(preparePrivateReferences({images:['/'+key]},()=>18)).rejects.toThrow(/无权/);
  expect(publishReferenceUrl('/'+key,'https://app.example.org')).toBe('https://cdn.example.org/'+key);
  expect(()=>deleteR2Bucket(verifiedFile(key)!.bucket_id)).toThrow(/历史作品/);
});

it('retains a failed transfer, retries it from disk after restart and refuses corrupt CDN bytes',async()=>{
  const key='uploads/music/'+randomUUID()+'.mp3';
  const file=await local(key,Buffer.from('sample'));
  offline=true;
  await mirrorFileToR2InBackground(file,key,'audio/mpeg');
  expect(await fs.readFile(file,'utf8')).toBe('sample');
  offline=false; corrupt='music/';
  invalidateR2ConfigCache();
  await runR2Maintenance(Date.now()+3600000);
  expect(getConfirmedR2ObjectUrl(key)).toBeNull();
  expect(await fs.readFile(file,'utf8')).toBe('sample');
  corrupt='';
  await runR2Maintenance(Date.now()+3600000);
  await expect(fs.access(file)).rejects.toThrow();
  await Promise.all([ensureWorkingFile('/'+key),ensureWorkingFile('/'+key)]);
  expect(await fs.readFile(file,'utf8')).toBe('sample');
  await runR2Maintenance(Date.now()+3600000);
  expect(await fs.readFile(file,'utf8')).toBe('sample');
});

it('does not remove the original if the independent thumbnail check fails',async()=>{
  const key='uploads/'+randomUUID()+'.png';
  const file=await local(key);
  corrupt='media-previews/';
  await mirrorFileToR2InBackground(file,key,'image/png');
  expect(await fs.readFile(file)).toEqual(png);
  expect(verifiedFile(key)).toBeFalsy();
  corrupt='';
  await mirrorFileToR2InBackground(file,key,'image/png');
  await expect(fs.access(file)).rejects.toThrow();
});

it('encrypts private uploads, verifies both replicas and restores once for concurrent readers',async()=>{
  const file=await local('private-media/'+randomUUID()+'.bin');
  await mirrorPrivate(file);
  await expect(fs.access(file)).rejects.toThrow();
  const [key,bytes]=[...store][0];
  expect(key).toMatch(/^sealed\//);
  expect(bytes.includes(png)).toBe(false);
  saveR2Config({enabled:false});
  invalidateR2ConfigCache();
  await Promise.all([ensurePrivateFile(file),ensurePrivateFile(file)]);
  expect(await fs.readFile(file)).toEqual(png);
  await fs.unlink(file);
  bytes[14]^=1;
  await expect(ensurePrivateFile(file)).rejects.toThrow(/校验/);
  await expect(fs.access(file)).rejects.toThrow();
});

it('keeps reference addresses stable and evicts only disposable cache entries',async()=>{
  const url=await publishReferenceBytesAsync(png,'image/png','https://app.example.org');
  expect(url).toMatch(/^https:\/\/cdn.example.org\/reference-assets\//);
  await expect(fs.access(path.join(publicReferenceRoot(),path.basename(url)))).rejects.toThrow();
  expect(await publishReferenceBytesAsync(png,'image/png','https://app.example.org')).toBe(url);
  expect(publishUpstreamReference('https://app.example.org'+new URL(url).pathname,'https://app.example.org')).toBe(url);
  const cache=await local('video_cache/'+'a'.repeat(64)+'.mp4');
  const original=await local('uploads/videos/protected.mp4');
  await trimMediaCache(Date.now()+3600000,1);
  await expect(fs.access(cache)).rejects.toThrow();
  expect(await fs.readFile(original)).toEqual(png);
});

it('uses the CDN for public playback and signed attachment downloads after authorization',async()=>{
  const key='uploads/videos/'+randomUUID()+'.mp4';
  const url='https://cdn.example.org/'+key;
  const bucket=(sqlite.prepare('SELECT id FROM r2_storage_buckets').get() as any).id;
  sqlite.prepare('INSERT INTO r2_object_locations(relative_path,bucket_id,public_url,size_bytes) VALUES(?,?,?,?)').run(key,bucket,url,5);
  sqlite.prepare('INSERT INTO r2_verified_files(relative_path,bucket_id,public_url,size_bytes,digest) VALUES(?,?,?,?,?)').run(key,bucket,url,5,'digest');
  sqlite.prepare("INSERT INTO contents(user_id,type,status,result_url,model_id,input_text) VALUES(17,'video','completed',?,'test','test')").run('/'+key);
  store.set(key,Buffer.from('video'));
  saveR2Config({enabled:false});
  const app=express();
  app.get('/play',async(req,res)=>{
    if (!await serveReplica(req,res,'/'+key,req.query.download?'test.mp4':undefined)) res.send('fallback');
  });
  await http(app,async base=>{
    const play=await browser(base+'/play','video');
    expect(play.headers.location).toBe(url);
    const download=await browser(base+'/play?download=1','document');
    const location=new URL(download.headers.location!);
    expect(location.searchParams.get('response-content-disposition')).toContain('test.mp4');
    expect(location.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
    corrupt='cdn-down';
    expect(await (await originalFetch(base+'/play')).text()).toBe('video');
    offline=true;
    expect(await (await originalFetch(base+'/play')).text()).toBe('fallback');
  });
});

it('streams large uploads, coalesces overlapping work and keeps the only copy when cleanup is paused',async()=>{
  const key='uploads/music/'+randomUUID()+'.mp3';
  const bytes=Buffer.alloc(8*1024**2,77);
  const file=await local(key,bytes);
  saveR2Config({deleteLocalAfterUpload:false});
  await Promise.all([1,2].map(()=>mirrorFileToR2InBackground(file,key,'audio/mpeg')));
  const puts=request.mock.calls.filter(([,init])=>init?.method==='PUT');
  expect(puts).toHaveLength(1);
  expect(puts[0][1]?.body).toBeInstanceOf(Blob);
  expect(store.get(key)?.equals(bytes)).toBe(true);
  expect((await fs.stat(file)).size).toBe(bytes.length);
  saveR2Config({deleteLocalAfterUpload:true});
  await mirrorFileToR2InBackground(file,key,'audio/mpeg');
  await expect(fs.access(file)).rejects.toThrow();
});

it('does not replace a conflicting historical object or delete the local copy',async()=>{
  const key='uploads/music/'+randomUUID()+'.mp3';
  const file=await local(key,Buffer.from('new'));
  store.set(key,Buffer.from('old'));
  await mirrorFileToR2InBackground(file,key,'audio/mpeg');
  expect(store.get(key)?.toString()).toBe('old');
  expect(await fs.readFile(file,'utf8')).toBe('new');
  expect(verifiedFile(key)).toBeFalsy();
});

it('requires verified original, byte range and poster for a real MP4 during manual migration',async()=>{
  const key='uploads/videos/'+randomUUID()+'.mp4';
  const bytes=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=32x32:r=5:d=0.4','-c:v','libx264',
    '-pix_fmt','yuv420p','-f','mp4','-movflags','frag_keyframe+empty_moov','pipe:1']);
  const file=await local(key,bytes);
  saveR2Config({deleteLocalAfterUpload:false});
  const result=await runR2BackfillSync({minAgeHours:0,deleteLocalAfterUpload:true});
  expect(result).toMatchObject({failed:0,deletedLocal:1});
  await expect(fs.access(file)).rejects.toThrow();
  expect(store.get(key)?.equals(bytes)).toBe(true);
  const poster=[...store.keys()].find(k=>k.startsWith('media-previews/') && k.endsWith('.jpg'))!;
  expect(verifiedFile(poster)?.digest).toHaveLength(64);
  expect((await sharp(store.get(poster)).metadata()).format).toBe('jpeg');
  await ensureWorkingFile('/'+key);
  expect((await fs.readFile(file)).equals(bytes)).toBe(true);
});

it.each([false,true])('preserves the legacy per-type flags and cleanup setting (%s) during upgrade and subsequent changes',async cleanup=>{
  saveR2Config({deleteLocalAfterUpload:cleanup,storeReferences:false,storeUploads:false});
  sqlite.exec('ALTER TABLE r2_storage_config DROP COLUMN primary_policy');
  ensureR2StorageTable(sqlite);
  const flags=()=>sqlite.prepare('SELECT delete_local_after_upload,store_uploads,store_references FROM r2_storage_config').get();
  expect(flags()).toEqual({delete_local_after_upload:Number(cleanup),store_references:0,store_uploads:0});
  invalidateR2ConfigCache();
  if (!cleanup) {
    const file=path.resolve('data/uploads/legacy.png');
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,'legacy');
    await fs.utimes(file,new Date(0),new Date(0));
    await runR2Maintenance();
    expect(await fs.readFile(file,'utf8')).toBe('legacy');
    expect(request).not.toHaveBeenCalled();
  }
  saveR2Config({deleteLocalAfterUpload:false});
  ensureR2StorageTable(sqlite);
  expect(flags()).toEqual({delete_local_after_upload:0,store_references:0,store_uploads:0});
});

it('leaves unregistered private files, public references, previews and originals untouched across restarts',async()=>{
  saveR2Config({enabled:false});
  const keys=['uploads/videos/original.mp4','uploads/legacy.png','private-media/'+randomUUID()+'.bin',
    'private-music/results/test.mp3','public-reference-assets/'+randomUUID()+'.png','media-previews/archived/'+'a'.repeat(64)+'.jpg'];
  const files=await Promise.all(keys.map(key=>local(key)));
  for (const file of files) await fs.utimes(file,new Date(0),new Date(0));
  saveR2Config({enabled:true,storeReferences:true,storeUploads:true,deleteLocalAfterUpload:true});
  invalidateR2ConfigCache();
  await runR2Maintenance(Date.now()+86400000);
  expect(request).not.toHaveBeenCalled();
  for (const file of files) expect(await fs.readFile(file)).toEqual(png);
});

it('retries a registered failed mirror with cleanup disabled and preserves the local original',async()=>{
  const key='uploads/'+randomUUID()+'.png';
  const file=await local(key);
  saveR2Config({deleteLocalAfterUpload:false});
  offline=true;
  await mirrorFileToR2InBackground(file,key,'image/png');
  expect(store.has(key)).toBe(false);
  offline=false;
  await runR2Maintenance(Date.now()+86400000);
  expect(store.get(key)).toEqual(png);
  expect(await fs.readFile(file)).toEqual(png);
});

it('does not replay failed new uploads across a local-only period, or upload a replacement file',async()=>{
  const keys=['uploads/a.png','uploads/b.png'];
  offline=true;
  const first=await local(keys[0]);
  await mirrorFileToR2InBackground(first,keys[0],'image/png');
  saveR2Config({enabled:false});
  saveR2Config({enabled:true});
  const second=await local(keys[1]);
  await mirrorFileToR2InBackground(second,keys[1],'image/png');
  await fs.writeFile(second,'replacement');
  request.mockClear();
  offline=false;
  await runR2Maintenance(Date.now()+86400000);
  expect(request).not.toHaveBeenCalled();
  expect(await fs.readFile(first)).toEqual(png);
  expect(await fs.readFile(second,'utf8')).toBe('replacement');
});

it('reads an older mapped object while writes are off without guessing a bucket for missing local paths',async()=>{
  const {readHistoryReplica}=await import('../server/services/historyReplica.js');
  const key='uploads/videos/'+randomUUID()+'.mp4';
  const bucket=(sqlite.prepare('SELECT id FROM r2_storage_buckets').get() as any).id;
  sqlite.prepare('INSERT INTO r2_object_locations(relative_path,bucket_id,public_url,size_bytes) VALUES(?,?,?,?)')
    .run(key,bucket,'https://cdn.example.org/'+key,5);
  store.set(key,Buffer.from('video'));
  saveR2Config({enabled:false});
  const validate=vi.fn(async()=>true);
  expect(await readHistoryReplica('uploads/videos/unknown.mp4',cwd,()=>true,validate)).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  const file=await readHistoryReplica(key,cwd,()=>true,validate);
  expect(await fs.readFile(file!,'utf8')).toBe('video');
  expect(request).toHaveBeenCalledOnce();
  expect(validate).toHaveBeenCalledOnce();
  expect((request.mock.calls[0][1] as RequestInit)?.method || 'GET').toBe('GET');
});

it('cleans only a freshly restored working copy after its lease without uploading it again',async()=>{
  const key='uploads/music/'+randomUUID()+'.mp3';
  const original=await local('uploads/music/'+randomUUID()+'.mp3',Buffer.from('user-original'));
  const file=await local(key,Buffer.from('remote'));
  await mirrorFileToR2InBackground(file,key,'audio/mpeg');
  saveR2Config({enabled:false});
  await ensureWorkingFile('/'+key);
  expect(await fs.readFile(file,'utf8')).toBe('remote');
  request.mockClear();
  const later=Date.now()+3600000;
  const time=vi.spyOn(Date,'now').mockReturnValue(later);
  try {
    await runR2Maintenance(later);
    expect(await fs.readFile(file,'utf8')).toBe('remote');
    saveR2Config({enabled:true});
    await runR2Maintenance(later);
    await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
    expect(await fs.readFile(original,'utf8')).toBe('user-original');
    expect(request.mock.calls.every(([,opts])=>opts?.method==='GET')).toBe(true);
    expect(store.get(key)?.toString()).toBe('remote');
  } finally { time.mockRestore(); }
});
