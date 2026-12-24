import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import worker from '../cloudflare/r2-media/worker.mjs';
import { sqlite } from '../server/db/index.js';
import { ensureR2StorageTable, invalidateR2ConfigCache, listR2Buckets, saveR2Config, verifiedFile } from '../server/services/r2StorageService.js';
import adminRouter from '../server/routes/admin.js';
import { edgeRecord, edgeReadUrl, requireStorageReady, readEdgeBytes, acceptMusicSource, forgetMusicSource, directGrant, completeDirect, edgePreview, transferMedia } from '../server/services/r2Edge.js';
import { createPrivateMediaStore } from '../server/services/privateMediaStore.js';
import { ChannelService } from '../server/services/channelService.js';
import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';
import { localizeGeneratedImage } from '../server/routes/imageGen.js';
import { serveReplica } from '../server/services/r2VideoDelivery.js';
import { fetchMinikeyFile } from '../server/services/minikeyAdapter.js';
import { historyImageRead } from '../server/services/historyImageRestore.js';
import { mediaPreviews } from '../server/middleware/mediaPreviews.js';

vi.mock('../server/db/index.js',async ()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

const host='https://edge.example.org';
const source='https://provider.example.org/clip';
const secret='12345678901234567890123456789012';
const hash=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const image=Buffer.from('89504e470d0a1a0a0800000000','hex');
const video=Buffer.from('000000206674797069736f6d00000000','hex');
const poster=Buffer.from('ffd8ff0012345678','hex');
const webp=Buffer.from('RIFF0000WEBPimage');
const edge=new AsyncLocalStorage<boolean>();
const appRequests:string[]=[];
const pulls:{url:string;auth:string|null}[]=[];
let corrupt=false,large=false,transcode=false,upstreamError=0;
function storage(){
  const objects=new Map<string,Buffer>();
  return {
    objects,
    async head(key:string){return objects.has(key)?{size:objects.get(key)!.length}:null;},
    async get(key:string,options?:any){
      const bytes=objects.get(key);
      if (!bytes) return null;
      const range=options?.range;
      const part=range?bytes.subarray(range.offset,range.offset+range.length):bytes;
      return {size:bytes.length,range,body:new Response(part).body};
    },
    async put(key:string,body:Buffer|ReadableStream,opts?:any){
      if (opts?.onlyIf?.etagDoesNotMatch==='*' && objects.has(key)) return null;
      const bytes=Buffer.isBuffer(body)?Buffer.from(body):Buffer.from(await new Response(body).arrayBuffer());
      if (opts?.sha256 && opts.sha256!==hash(bytes)) throw Error('digest mismatch');
      objects.set(key,bytes);return {key};
    },
    async delete(key:string){objects.delete(key);},
    async createMultipartUpload(key:string) {
      const parts:Buffer[]=[];
      return {
        async uploadPart(n:number,bytes:Buffer){parts.push(Buffer.from(bytes));return {partNumber:n,etag:String(n)};},
        async complete(){objects.set(key,Buffer.concat(parts));},
        async abort(){parts.length=0;},
      };
    },
  };
}
const encoder=(bytes:Buffer)=>({input:()=>({transform:()=>({output:()=>({response:()=>new Response(bytes)})})})});
const env={SIGNING_SECRET:secret,BUCKETS:{'account12345678/testbucket':'STORE_1'} as Record<string,string>,STORE_1:storage(),STORE_2:storage(),PRIVATE:storage(),
  MEDIA_TOOLS:{getByName:()=>({fetch:async()=>transcode?new Response(Buffer.concat([video,Buffer.from('converted')])):new Response(null,{status:204})})},
  IMAGES:encoder(webp),MEDIA:encoder(poster)};
const invoke=(url:string,init?:RequestInit)=>edge.run(true,()=>worker.fetch(new Request(url,init),env));
const request=async(input:any,init:RequestInit={})=>{
  const url=String(input);
  if (!edge.getStore()) {
    appRequests.push(url);
    if (!url.startsWith(host+'/')) throw Error('application tried to download media');
    return invoke(url,init);
  }
  const headers=new Headers(init.headers);
  if (url.startsWith('https://cdn.example.org/') || url.startsWith('https://second.example.org/')) {
    // Pinned Workers compatibility date supports follow/manual, reject redirects via status.
    expect(init.redirect).toBe('manual');
    const store=url.startsWith('https://second.example.org/')?env.STORE_2:env.STORE_1;
    const data=store.objects.get(new URL(url).pathname.slice(1))!;
    if (headers.get('range')) return new Response(data.subarray(0,1),{status:206,headers:{
      'Content-Type':'video/mp4','Content-Range':'bytes 0-0/'+data.length,'Content-Length':'1'}});
    return new Response(corrupt?Buffer.alloc(data.length):data);
  }
  pulls.push({url,auth:headers.get('authorization')});
  if (upstreamError) return Response.json({reason:'expired'},{status:upstreamError});
  if (url.endsWith('/content') || url.endsWith('/file')) return new Response(null,{status:307,headers:{Location:source}});
  if (url.endsWith('png')) return new Response(image);
  return new Response(large?Buffer.concat([video,Buffer.alloc(8*1024*1024)]):video);
};
beforeEach(()=>{
  appRequests.length=0;pulls.length=0;corrupt=large=transcode=false;upstreamError=0;
  vi.stubEnv('R2_WORKER_URL',host);
  vi.stubEnv('R2_WORKER_SECRET',secret);
  vi.stubGlobal('fetch',request);
  vi.spyOn(ChannelService,'findChannelForModel').mockReturnValue(null);
  ensureR2StorageTable(sqlite);
  createPrivateMediaStore(sqlite,'does-not-exist');
  sqlite.exec('DELETE FROM private_media; DELETE FROM r2_edge_objects; DELETE FROM r2_verified_files; DELETE FROM r2_object_locations; DELETE FROM r2_storage_buckets; DELETE FROM r2_storage_config;');
  invalidateR2ConfigCache();
  saveR2Config({enabled:true,bucket:'testbucket',accountId:'account12345678',accessKeyId:'access12345',keyPrefix:'test',
    secretAccessKey:'secret-testing-12345',publicBaseUrl:'https://cdn.example.org'});
  env.STORE_1.objects.clear();env.STORE_2.objects.clear();env.PRIVATE.objects.clear();
  delete env.BUCKETS['account12345678/second'];
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();});
function response() {
  return {set:vi.fn().mockReturnThis(),redirect:vi.fn(),status:vi.fn().mockReturnThis(),end:vi.fn(),setHeader:vi.fn()} as any;
}
it('pulls a multipart result once through the Worker, reuses the receipt and redirects even proxy/local requests',async()=>{
  large=true;
  const id=randomUUID();
  const localize=()=>downloadAndLocalizeVideo(source,id,'model');
  const [url,concurrent]=await Promise.all([localize(),localize()]);
  expect(url).toBe(concurrent);
  expect(await localize()).toBe(url);
  expect(appRequests).toEqual([host+'/ingest']);
  expect(pulls).toEqual([{url:source,auth:null}]);
  const key=url.slice(1);
  expect(verifiedFile(key)?.size_bytes).toBe(8*1024*1024+video.length);
  expect(verifiedFile(edgePreview(key,true))?.digest).toBe(hash(poster));
  expect(fs.existsSync(path.resolve('data',key))).toBe(false);
  const res=response();
  await serveReplica({method:'GET',query:{proxy:'1',local:'1'}} as any,res,url,'file.mp4');
  const location=res.redirect.mock.calls[0][1];
  expect(location.startsWith(host+'/read?')).toBe(true);
  const playback=await invoke(location,{headers:{Range:'bytes=0-2'}});
  expect(playback.status).toBe(206);
  expect(playback.headers.get('content-range')).toBe('bytes 0-2/'+(8*1024**2+video.length));
  expect(playback.headers.get('content-disposition')).toContain('file.mp4');
  expect(new Uint8Array(await playback.arrayBuffer())).toEqual(new Uint8Array(video.subarray(0,3)));
  expect(appRequests).toHaveLength(1);
});
it('stores original and preview before publishing the history image without a disk file',async()=>{
  const url=await localizeGeneratedImage('https://provider.example.org/x.png','web_image_45_1',
    {protocol:'https',get:()=> 'site.example.org'} as any,undefined,{relative:true});
  const key=url.slice(5);
  expect(verifiedFile(key)?.digest).toBe(hash(image));
  expect(fs.existsSync(path.resolve('data',key))).toBe(false);
  const req={method:'GET',query:{},originalUrl:url,path:url.slice('/api/uploads'.length)} as any;
  const first=response(),second=response();
  await historyImageRead(req,first,vi.fn());
  await mediaPreviews(path.resolve('data/uploads'))({...req,query:{preview:'image'}},second,vi.fn());
  for (const [res,data] of [[first,image],[second,webp]] as const) {
    const reply=await invoke(res.redirect.mock.calls[0][1]);
    expect(Buffer.from(await reply.arrayBuffer())).toEqual(data);
  }
  expect(appRequests).toEqual([host+'/ingest']);
});
it('rejects missing configuration, upstream errors and corrupt CDN without falling back or marking success',async()=>{
  vi.stubEnv('R2_WORKER_SECRET','');
  const run=()=>downloadAndLocalizeVideo(source,'edge-error','model');
  await expect(run()).rejects.toThrow(/Worker/);
  expect(appRequests).toHaveLength(0);
  vi.stubEnv('R2_WORKER_SECRET',secret);
  upstreamError=403;
  await expect(run()).rejects.toThrow(/403/);
  upstreamError=0;corrupt=true;
  await expect(run()).rejects.toThrow(/integrity/);
  expect(sqlite.prepare('SELECT path FROM r2_edge_objects').all()).toHaveLength(0);
  expect(sqlite.prepare('SELECT * FROM r2_verified_files').all()).toHaveLength(0);
  expect(appRequests).toEqual([host+'/ingest',host+'/ingest']);
  corrupt=false;
  await expect(run()).resolves.toMatch(/^\/uploads\//);
});
it('keeps an original channel credential off redirected CDN requests',async()=>{
  await transferMedia({kind:'video',prefix:'uploads/videos/task',identity:'provider'},async()=>{
    await fetchMinikeyFile({baseUrl:'https://api.minikey.io',apiKey:'original'} as any,'videos','a'.repeat(32));
  });
  expect(pulls.map(x=>x.auth)).toEqual(['Bearer original',null]);
  expect(appRequests).toEqual([host+'/ingest',host+'/ingest']);
});
it('binds private upload bytes and completion receipt to one account and never exposes the private bucket',async()=>{
  const input={mime:'image/png',size:image.length,digest:hash(image),filename:'art.png'};
  const grant=directGrant(7,input) as any;
  const upload=(body:Buffer)=>invoke(grant.endpoint,{method:'PUT',headers:{'X-Upload-Ticket':grant.grant},body});
  expect((await upload(Buffer.alloc(image.length))).ok).toBe(false);
  const {receipt}=await (await upload(image)).json() as any;
  expect(()=>completeDirect(8,receipt)).toThrow();
  expect(()=>completeDirect(7,receipt+'x')).toThrow();
  const media=completeDirect(7,receipt);
  expect(completeDirect(7,receipt)).toEqual(media);
  expect(directGrant(7,input)).toEqual({enabled:true,media});
  const key='media/'+media.id+'.bin';
  const link=edgeReadUrl(key)!;
  expect((await invoke(link+'x')).ok).toBe(false);
  expect(Buffer.from(await (await invoke(link)).arrayBuffer())).toEqual(image);
  expect(edgeRecord(key)?.private).toBe(1);
  expect(env.STORE_1.objects.size).toBe(0);
  expect(env.PRIVATE.objects.size).toBe(2);
  expect(appRequests).toHaveLength(0);
});

it('checks R2 bindings before a new submission, caches success briefly, and rejects incorrect secrets',async()=>{
  await Promise.all([requireStorageReady(),requireStorageReady()]);
  expect(appRequests).toEqual([host+'/ready']);
  vi.stubEnv('R2_WORKER_SECRET','x'.repeat(32));
  await expect(requireStorageReady()).rejects.toThrow(/直传服务未就绪/);
  expect(pulls).toHaveLength(0);
});
it('handles inline-only image replies without writing to disk and only reads bytes for explicit processing',async()=>{
  const url=await localizeGeneratedImage('data:image/png;base64,'+image.toString('base64'),'web_image_91_1',
    {protocol:'https',get:()=> 'site.example.org'} as any,undefined,{relative:true});
  expect(appRequests).toEqual([host+'/upload']);
  expect(fs.existsSync(path.resolve('data',url.slice(5)))).toBe(false);
  expect(await readEdgeBytes(url.slice(5))).toEqual(image);
});
it('isolates voice source receipts from canvas media and other orders',async()=>{
  const input=Buffer.from('ID3-test-fixture');
  const job=directGrant(7,{mime:'audio/mpeg',size:input.length,digest:hash(input),filename:'test.mp3',musicKey:'original-request'}) as any;
  const {receipt}=await (await invoke(job.endpoint,{method:'PUT',headers:{'X-Upload-Ticket':job.grant},body:input})).json() as any;
  expect(()=>completeDirect(7,receipt)).toThrow();
  expect(()=>acceptMusicSource(7,'unrelated',receipt)).toThrow();
  const stored=acceptMusicSource(7,'original-request',receipt);
  expect(await readEdgeBytes(stored.alias)).toEqual(input);
  expect(sqlite.prepare('SELECT * FROM private_media').all()).toHaveLength(0);
  await forgetMusicSource(stored.alias);
  expect(edgeRecord(stored.alias)).toBeUndefined();
  expect(env.PRIVATE.objects.size).toBe(0);
});

it('retains the original and serves the separate compatible copy with byte ranges',async()=>{
  transcode=true;
  const url=await downloadAndLocalizeVideo(source,'alternate','model');
  const original=url.slice(1),converted=Buffer.concat([video,Buffer.from('converted')]);
  expect(verifiedFile(original)?.digest).toBe(hash(video));
  expect(edgeRecord(original+'.play.mp4')?.digest).toBe(hash(converted));
  const res=response();
  await serveReplica({method:'GET',query:{}} as any,res,url);
  const location=res.redirect.mock.calls[0][1];
  const bytes=await invoke(location,{headers:{range:'bytes=-9'}});
  expect(Buffer.from(await bytes.arrayBuffer()).toString()).toBe('converted');
  expect((await invoke(location,{headers:{range:'bytes=10000-'}})).status).toBe(416);
  expect(appRequests).toEqual([host+'/ingest']);
});

it('works with just R2, preserves the original, and does not fetch previews through the site',async()=>{
  const {MEDIA_TOOLS,MEDIA,IMAGES,...free}=env;
  vi.stubGlobal('fetch',async(input:any,init:RequestInit={})=>{
    if (edge.getStore()) return request(input,init);
    appRequests.push(String(input));
    return edge.run(true,()=>worker.fetch(new Request(input,init),free));
  });
  await requireStorageReady();
  const url=await downloadAndLocalizeVideo(source,randomUUID(),'model');
  const key=url.slice(1);
  expect(verifiedFile(key)?.digest).toBe(hash(video));
  expect(edgeRecord(key+'.play.mp4')).toBeUndefined();
  expect(env.STORE_1.objects.size).toBe(1);
  const previews=mediaPreviews(path.resolve('data/uploads'));
  const poster=response();
  await previews({method:'GET',query:{preview:'poster'},path:url.slice('/uploads'.length)} as any,poster,vi.fn());
  expect(poster.status).toHaveBeenCalledWith(404);
  const picture=await localizeGeneratedImage('https://provider.example.org/x.png','web_image_95_1',
    {protocol:'https',get:()=> 'site.example.org'} as any,undefined,{relative:true});
  const photo=response();
  await previews({method:'GET',query:{preview:'image'},path:picture.slice('/api/uploads'.length)} as any,photo,vi.fn());
  expect(photo.redirect.mock.calls[0][1]).toMatch(/^https:\/\/edge\.example\.org\/read/);
  expect(appRequests.every(x=>x===host+'/ingest' || x===host+'/ready')).toBe(true);
});
it('validates fixed-length uploads through R2 and never overwrites an existing private file',async()=>{
  const grant=directGrant(7,{mime:'video/mp4',size:video.length,digest:hash(video)}) as any;
  const upload=(body:Buffer)=>worker.fetch(new Request(grant.endpoint,{method:'PUT',headers:{
    'X-Upload-Ticket':grant.grant,'Content-Length':String(body.length)},body}),{PRIVATE:env.PRIVATE,SIGNING_SECRET:secret});
  expect((await upload(Buffer.alloc(video.length))).ok).toBe(false);
  expect(env.PRIVATE.objects.size).toBe(0);
  const {receipt}=await (await upload(video)).json() as any;
  const media=completeDirect(7,receipt);
  expect((await upload(video)).ok).toBe(false);
  const link=edgeReadUrl('media/'+media.id+'.bin')!;
  const part=await invoke(link,{headers:{Range:'bytes=4-7'}});
  expect(part.status).toBe(206);
  expect(await part.text()).toBe('ftyp');
  expect(env.PRIVATE.objects.size).toBe(1);
});

async function changeStorage(method:'post'|'put',suffix:string,body:object,id?:number) {
  const layer=adminRouter.stack.find((item:any)=>item.route?.path==='/storage/r2'+suffix && item.route.methods[method]) as any;
  const res={statusCode:200,payload:null as any,status(code:number){this.statusCode=code;return this;},
    json(value:unknown){this.payload=value;return this;}};
  await layer.route.stack[0].handle({body,params:{id}},res);
  return res;
}
const second={accountId:'account12345678',bucket:'second',accessKeyId:'access12345',
  secretAccessKey:'secret-testing-12345',publicBaseUrl:'https://second.example.org',priority:0};

it('rejects unbound buckets before admin writes, including partial edits and the single-bucket route',async()=>{
  const first=listR2Buckets()[0];
  const create=await changeStorage('post','/buckets',second);
  expect(create.statusCode).toBe(400);
  expect(create.payload.error).toContain('BUCKETS');
  expect((await changeStorage('put','/buckets/:id',{bucket:'second'},first.id)).statusCode).toBe(400);
  expect((await changeStorage('put','',{bucket:'second'})).statusCode).toBe(400);
  expect(listR2Buckets().map(b=>b.bucket)).toEqual(['testbucket']);
  await requireStorageReady();
  expect((await changeStorage('put','/buckets/:id',{priority:3},first.id)).statusCode).toBe(200);
});

it('stages a disabled bucket, checks activation and keeps existing signed reads on their original bucket',async()=>{
  const old=(await downloadAndLocalizeVideo(source,randomUUID(),'model')).slice(1);
  const first=listR2Buckets()[0];
  const added=await changeStorage('post','/buckets',{...second,isActive:false});
  expect(added.statusCode).toBe(201);
  const activate=()=>changeStorage('put','/buckets/:id',{isActive:true},added.payload.bucket.id);
  expect((await activate()).statusCode).toBe(400);
  expect(listR2Buckets().find(b=>b.bucket==='second')?.isActive).toBe(false);
  await requireStorageReady();
  env.BUCKETS['account12345678/second']='STORE_2';
  expect((await activate()).statusCode).toBe(200);
  await changeStorage('put','/buckets/:id',{priority:5},first.id);
  saveR2Config({allocationStrategy:'priority_fill'});
  await requireStorageReady();
  const fresh=(await downloadAndLocalizeVideo(source,randomUUID(),'model')).slice(1);
  expect(env.STORE_2.objects.get(fresh)).toEqual(video);
  expect(edgeRecord(old)?.bucket).toBe('account12345678/testbucket');
  expect(Buffer.from(await (await invoke(edgeReadUrl(old)!)).arrayBuffer())).toEqual(video);
  expect((await changeStorage('put','/buckets/:id',{isActive:false},first.id)).statusCode).toBe(409);
});
