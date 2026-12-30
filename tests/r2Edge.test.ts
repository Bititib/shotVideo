import sharp from 'sharp';
import {zonghengTaskUrl} from '../server/services/zonghengAdapter.js';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as videoCompatibility from '../server/services/videoCompatibilityService.js';
import * as previews from '../server/services/mediaPreviewService.js';
import { runR2Maintenance } from '../server/services/r2Maintenance.js';
import jwt from 'jsonwebtoken';
import { randomUUID, createHash, createHmac } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import worker from '../cloudflare/r2-media/worker.mjs';
import { sqlite } from '../server/db/index.js';
import { getR2FallbackUrl, getR2PublicConfig, mappedBucket, getR2Config, deleteR2Bucket, ensureR2StorageTable, invalidateR2ConfigCache, listR2Buckets, saveR2Config, verifiedFile } from '../server/services/r2StorageService.js';
import { ContentService } from '../server/services/contentService.js';
import v1Router, { persistApiImages } from '../server/routes/v1.js';
import adminRouter from '../server/routes/admin.js';
import { edgeRecord, edgeReadUrl, requireStorageReady, readEdgeBytes, acceptMusicSource, forgetMusicSource, directGrant, completeDirect, edgePreview, transferImage, transferMedia } from '../server/services/r2Edge.js';
import { createPrivateMediaStore } from '../server/services/privateMediaStore.js';
import { mediaOwnerContext } from '../server/services/uploadAccess.js';
import { publishUpstreamReference, publishReferenceUrl, upstreamReferenceUrl } from '../server/services/publicReferenceService.js';
import { ChannelService } from '../server/services/channelService.js';
import { downloadAndLocalizeVideo } from '../server/services/videoLocalizationService.js';
import { localizeGeneratedImage } from '../server/routes/imageGen.js';
import { redirectRemoteVideo, serveReplica } from '../server/services/r2VideoDelivery.js';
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
let corrupt=false,paddingMiB=0,knownLength=false,transcode=false,upstreamError=0;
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
    if(init.method!=='HEAD') appRequests.push(url);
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
  const body=paddingMiB?Buffer.concat([video,Buffer.alloc(paddingMiB*1024**2)]):video;
  return new Response(body,knownLength?{headers:{'Content-Length':String(body.length)}}:undefined);
};
beforeEach(()=>{
  appRequests.length=0;pulls.length=0;corrupt=knownLength=transcode=false;paddingMiB=0;upstreamError=0;
  vi.stubEnv('R2_WORKER_URL',host);
  vi.stubEnv('R2_WORKER_SECRET',secret);
  vi.stubGlobal('fetch',request);
  vi.spyOn(ChannelService,'findChannelForModel').mockReturnValue(null);
  ensureR2StorageTable(sqlite);
  createPrivateMediaStore(sqlite,'does-not-exist');
  sqlite.exec('DELETE FROM r2_local_tasks; DELETE FROM private_media; DELETE FROM r2_edge_objects; DELETE FROM r2_verified_files; DELETE FROM r2_object_locations; DELETE FROM r2_storage_buckets; DELETE FROM r2_storage_config;');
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
it('falls back once for concurrent V6K 307 downloads when Worker ingest returns 503, with no generation POST',async()=>{
  const channel={type:'zongheng-v6k',apiKey:'test',baseUrl:'https://provider.example.org'};
  vi.mocked(ChannelService.findChannelForModel).mockReturnValue(channel as any);
  vi.spyOn(videoCompatibility,'prepareVideoForDelivery').mockImplementation(async file=>file);
  vi.spyOn(previews,'createMediaPreview').mockResolvedValue('');
  const id='task_'+randomUUID();
  const content=zonghengTaskUrl(channel.baseUrl,id)+'/content';
  const calls:string[]=[];
  vi.stubGlobal('fetch',async(url:string,init:RequestInit={})=>{
    if (url===host+'/ingest') {
      const job=JSON.parse(String(init.body));
      return job.source===content ? Response.json({upstream:307,location:source}) : new Response('offline',{status:503});
    }
    calls.push((init.method || 'GET')+' '+url);
    expect(new Headers(init.headers).get('authorization')).toBe(url===content?'Bearer test':null);
    return url===content?new Response(null,{status:307,headers:{location:source}}):new Response(video);
  });
  const run=()=>downloadAndLocalizeVideo(content,id,'model');
  const [saved,other]=await Promise.all([run(),run()]);
  const key=saved.slice(1);
  try {
    expect(saved).toBe(other);
    expect(await run()).toBe(saved);
    expect(calls).toEqual(['GET '+content,'GET '+source]);
    expect(fs.readFileSync('data/'+key)).toEqual(video);
    expect(sqlite.prepare('SELECT kind FROM r2_local_tasks WHERE relative_path=?').get(key)).toEqual({kind:'retry'});
    expect(edgeRecord(key)).toBeUndefined();
  } finally { fs.rmSync('data/'+key,{force:true}); }
});
it('preserves inline image bytes locally during Worker 503 without a second generation',async()=>{
  const bytes=await sharp({create:{width:10,height:10,channels:3,background:'orange'}}).png().toBuffer();
  const put=vi.fn(async()=>new Response('offline',{status:503}));
  vi.stubGlobal('fetch',put);
  const saved=await localizeGeneratedImage('data:image/png;base64,'+bytes.toString('base64'),'web_image_44_1',
    {protocol:'https',get:()=> 'site.example.org'} as any,undefined,{relative:true});
  const key=saved.slice(5);
  try {
    expect(put).toHaveBeenCalledExactlyOnceWith(host+'/upload',expect.objectContaining({method:'PUT'}));
    expect(fs.readFileSync('data/'+key)).toEqual(bytes);
    expect(edgeRecord(key)).toBeUndefined();
    expect(sqlite.prepare('SELECT kind FROM r2_local_tasks WHERE relative_path=?').get(key)).toEqual({kind:'retry'});
  } finally { fs.rmSync('data/'+key,{force:true}); }
});
it('pulls a multipart result once through the Worker, reuses the receipt and redirects even proxy/local requests',async()=>{
  paddingMiB=8;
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
    if(init?.method!=='HEAD') appRequests.push(String(input));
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

it('rejects invalid account identifiers before admin writes, including partial edits and the single-bucket route',async()=>{
  const first=listR2Buckets()[0];
  const create=await changeStorage('post','/buckets',second);
  expect(create.statusCode).toBe(400);
  expect(create.payload.error).toContain('直传服务未就绪');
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

// A second S3 account uses the same bucket name as the native binding.
// Accept only scoped local JWTs and the matching temporary SigV4 credentials.
const remoteBucket={...second,bucket:'testbucket',accountId:'b'.repeat(32),keyPrefix:'tenant',
  accessKeyId:'c'.repeat(32),secretAccessKey:'for-tests-only-'.repeat(4),publicBaseUrl:'https://foreign.example.org'};
function foreignStorage() {
  const hostName=remoteBucket.accountId+'.r2.cloudflarestorage.com';
  const objects=new Map<string,Buffer>();
  const parts=new Map<number,Buffer>();
  const calls:string[]=[];
  const envelopes:string[]=[];
  let deny=false,failPart=false,aborts=0,wrongCdn=false;
  const respond=(key:string,headers:Headers,head=false)=>{
    const data=objects.get(key);
    if (!data) return new Response(null,{status:404});
    if (headers.has('Range')) {
      const [,first,last]=/^bytes=(\d+)-(\d+)$/.exec(headers.get('Range')!)!;
      const bytes=data.subarray(Number(first),Number(last)+1);
      return new Response(bytes,{status:206,headers:{'Content-Length':String(bytes.length),
        'Content-Type':'video/mp4','Content-Range':'bytes '+first+'-'+last+'/'+data.length}});
    }
    return new Response(head?null:data,{headers:{'Content-Length':String(data.length)}});
  };
  vi.stubGlobal('fetch',async(input:any,init:RequestInit={})=>{
    if (!edge.getStore()) {
      envelopes.push(JSON.stringify([input,init.headers,typeof init.body==='string'?init.body:'']));
      return request(input,init);
    }
    if (String(input).startsWith(remoteBucket.publicBaseUrl+'/')) {
      const headers=new Headers(init.headers);
      expect(headers.has('authorization')||headers.has('x-amz-security-token')).toBe(false);
      if (wrongCdn) return new Response('wrong data');
      return respond(decodeURIComponent(new URL(input).pathname.slice(1)),headers);
    }
    if (!(input instanceof Request)) return request(input,init);
    const {headers,method}=input;
    const url=new URL(input.url);
    expect(url.origin).toBe('https://'+hostName);
    expect(input.redirect).toBe('manual');
    expect(url.pathname.startsWith('/testbucket/tenant/')).toBe(true);
    const key=decodeURIComponent(url.pathname.slice('/testbucket/'.length));
    const session=Buffer.from(headers.get('x-amz-security-token')!,'base64').toString();
    expect(session.startsWith('jwt/')).toBe(true);
    if (deny) return new Response('private upstream diagnostic',{status:403});
    let claims:any;
    try {
      claims=jwt.verify(session.slice(4),remoteBucket.secretAccessKey,{algorithms:['HS256'],issuer:remoteBucket.accessKeyId,
        audience:hostName,subject:remoteBucket.accountId});
    } catch {return new Response(null,{status:403});}
    expect(claims.bucket).toBe('testbucket');
    expect(claims.exp-claims.iat).toBeLessThanOrEqual(3600);
    expect(claims.scope).toBeUndefined();
    const {prefixPaths,objectPaths}=claims.paths;
    expect(objectPaths.includes(key) || prefixPaths.some((p:string)=>p.endsWith('.') && key.startsWith(p))).toBe(true);
    expect(headers.get('Authorization')).toContain('Credential='+remoteBucket.accessKeyId+'/');
    expect(headers.get('Authorization')).toContain('x-amz-security-token');
    // Independently verify the actual HTTP signature using the temporary
    // key derived from this JWT, not the account's long-lived secret.
    const auth=headers.get('Authorization')!;
    const names=/SignedHeaders=([^,]+)/.exec(auth)![1];
    const canonical=names.split(';').map(name=>name+':'+(name==='host'?hostName:headers.get(name))+'\n').join('');
    const date=headers.get('x-amz-date')!;
    const scope=date.slice(0,8)+'/auto/s3/aws4_request';
    const query=Array.from(url.searchParams).sort(([a],[b])=>a.localeCompare(b))
      .map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');
    const requestText=[method,url.pathname,query,canonical,names,headers.get('x-amz-content-sha256')].join('\n');
    let derived=Buffer.from('AWS4'+hash(Buffer.from(session.slice(4))));
    for(const field of scope.split('/')) derived=createHmac('sha256',derived).update(field).digest();
    const signature=createHmac('sha256',derived).update(['AWS4-HMAC-SHA256',date,scope,hash(Buffer.from(requestText))].join('\n')).digest('hex');
    expect(auth.endsWith('Signature='+signature)).toBe(true);
    expect(claims.actions).not.toContain('ListObjectsV2');
    if (!claims.actions.includes('PutObject')) {
      expect(claims.actions).toEqual(['HeadObject','GetObject']);
      expect(objectPaths).toEqual([key]);
    }
    const action=method==='HEAD'?'HeadObject':method==='GET'?'GetObject':
      method==='POST'?url.searchParams.has('uploads')?'CreateMultipartUpload':'CompleteMultipartUpload':
      method==='DELETE'?url.searchParams.has('uploadId')?'AbortMultipartUpload':'DeleteObject':
      url.searchParams.has('partNumber')?'UploadPart':'PutObject';
    expect(claims.actions).toContain(action);
    calls.push(action);
    if (method==='GET'||method==='HEAD') return respond(key,headers,method==='HEAD');
    if (action==='CreateMultipartUpload') return new Response('<InitiateMultipartUploadResult><UploadId>x+/=</UploadId></InitiateMultipartUploadResult>');
    if (url.searchParams.has('uploadId')) expect(url.searchParams.get('uploadId')).toBe('x+/=');
    if (action==='UploadPart') {
      if (failPart) return new Response(null,{status:503});
      const n=Number(url.searchParams.get('partNumber'));
      parts.set(n,Buffer.from(await input.arrayBuffer()));
      return new Response(null,{headers:{ETag:'"abcd'+n+'"'}});
    }
    if (action==='AbortMultipartUpload') {aborts++;parts.clear();return new Response(null,{status:204});}
    if (method==='DELETE') {objects.delete(key);return new Response(null,{status:204});}
    expect(headers.get('if-none-match')).toBe('*');
    if (objects.has(key)) return new Response(null,{status:412});
    if (action==='CompleteMultipartUpload') {
      expect(await input.text()).toContain('<PartNumber>2</PartNumber><ETag>"abcd2"</ETag>');
      objects.set(key,Buffer.concat([...parts.values()]));
      return new Response('<CompleteMultipartUploadResult><ETag>"abcd-2"</ETag></CompleteMultipartUploadResult>');
    }
    objects.set(key,Buffer.from(await input.arrayBuffer()));
    return new Response(null);
  });
  return {objects,parts,calls,envelopes,get aborts(){return aborts;}, block(){deny=true;},badCdn(v:boolean){wrongCdn=v;},failPart(){failPart=true;}};
}

it('activates another account through the admin API without a binding, verifies multipart and separates signed reads',async()=>{
  const foreign=foreignStorage();
  const first=listR2Buckets()[0];
  const old=(await downloadAndLocalizeVideo(source,randomUUID(),'model')).slice(1);
  const check=await changeStorage('post','/test',remoteBucket);
  expect(check.payload.ok).toBe(true);
  expect(foreign.objects.size).toBe(0);
  const created=await changeStorage('post','/buckets',remoteBucket);
  expect(created.statusCode).toBe(201);
  expect(JSON.stringify(created.payload)).not.toContain(remoteBucket.secretAccessKey);
  expect(foreign.objects.size).toBe(0);
  expect(foreign.calls).toContain('DeleteObject');
  await changeStorage('put','/buckets/:id',{priority:4},first.id);
  saveR2Config({allocationStrategy:'priority_fill'});
  await requireStorageReady();
  paddingMiB=8;knownLength=true;
  const url=(await downloadAndLocalizeVideo(source,randomUUID(),'model')).slice(1);
  expect(foreign.objects.get('tenant/'+url)?.length).toBe(video.length+8*1024**2);
  expect(foreign.calls).toContain('CompleteMultipartUpload');
  expect(edgeRecord(url)?.bucket).toBe(remoteBucket.accountId+'/testbucket');
  expect(env.STORE_1.objects.has('test/'+url)).toBe(false);
  expect(Buffer.from(await (await invoke(edgeReadUrl(old)!)).arrayBuffer())).toEqual(video);
  const readUrl=edgeReadUrl(url)!;
  const ticket=Buffer.from(new URL(readUrl).searchParams.get('ticket')!.split('.')[0],'base64url').toString();
  for(const raw of [ticket,...foreign.envelopes]){
    expect(raw).not.toContain(remoteBucket.secretAccessKey);
    expect(raw).not.toContain(remoteBucket.accessKeyId);
    expect(raw).not.toContain('jwt/');
  }
  const head=await invoke(readUrl,{method:'HEAD'});
  expect(head.headers.get('content-length')).toBe(String(video.length+8*1024**2));
  const part=await invoke(readUrl,{headers:{Range:'bytes=4-7'}});
  expect(part.status).toBe(206);
  expect(await part.text()).toBe('ftyp');
  expect((await invoke(readUrl+'x')).ok).toBe(false);
  const path=await transferMedia({kind:'image',prefix:'uploads/inline',identity:randomUUID()},image);
  expect(foreign.objects.get('tenant/'+path)).toEqual(image);
});

it('blocks incorrect credentials, mismatched domain and revoked access before making the destination active',async()=>{
  const foreign=foreignStorage();
  const bad=await changeStorage('post','/buckets',{...remoteBucket,secretAccessKey:'wrong'});
  expect(bad.statusCode).toBe(400);
  expect(bad.payload.error).toContain('403');
  foreign.badCdn(true);
  expect((await changeStorage('post','/buckets',remoteBucket)).statusCode).toBe(400);
  expect(foreign.objects.size).toBe(0);
  foreign.badCdn(false);
  const created=await changeStorage('post','/buckets',{...remoteBucket,isActive:false});
  expect(created.statusCode).toBe(201);
  const id=created.payload.bucket.id;
  expect((await changeStorage('put','/buckets/:id',{isActive:true},id)).statusCode).toBe(200);
  foreign.block();
  const result=await changeStorage('put','/buckets/:id',{secretAccessKey:'changed'},id);
  expect(result.statusCode).toBe(400);
  expect(result.payload.error).not.toContain('private upstream diagnostic');
  expect(listR2Buckets().find(b=>b.id===id)?.secretAccessKey).toBe(remoteBucket.secretAccessKey);
  await requireStorageReady();
});

it.each([true,false])('aborts failed cross-account multipart writes without indexing or retrying the provider (known length %s)',async(hasLength)=>{
  const foreign=foreignStorage();
  const first=listR2Buckets()[0];
  await changeStorage('put','/buckets/:id',{priority:4},first.id);
  saveR2Config({allocationStrategy:'priority_fill'});
  expect((await changeStorage('post','/buckets',remoteBucket)).statusCode).toBe(201);
  foreign.failPart();
  knownLength=hasLength;
  paddingMiB=hasLength?8:32;
  await expect(downloadAndLocalizeVideo(source,randomUUID(),'model')).rejects.toThrow('503');
  expect(pulls.length).toBe(1);
  expect(foreign.aborts).toBe(1);
  expect(foreign.parts.size).toBe(0);
  expect(sqlite.prepare('SELECT * FROM r2_edge_objects').all()).toHaveLength(0);
  paddingMiB=0;
  const saved=await downloadAndLocalizeVideo(source,randomUUID(),'model');
  expect(edgeRecord(saved.slice(1))?.bucket).toBe('account12345678/testbucket');
});

it('checks staged accounts on global activation and returns useful test failures to the admin client',async()=>{
  const foreign=foreignStorage();
  saveR2Config({enabled:false});
  const created=await changeStorage('post','/buckets',remoteBucket);
  expect(created.statusCode).toBe(201);
  expect(foreign.calls).toHaveLength(0);
  foreign.badCdn(true);
  const test=await changeStorage('post','/buckets/:id/test',{},created.payload.bucket.id);
  expect(test.statusCode).toBe(400);
  expect(test.payload.error).toContain('公开域名');
  expect((await changeStorage('put','',{enabled:true})).statusCode).toBe(400);
  expect(foreign.objects.size).toBe(0);
  foreign.badCdn(false);
  const enabled=await changeStorage('put','',{enabled:true});
  expect(enabled.statusCode).toBe(200);
  expect(enabled.payload.config.enabled).toBe(true);
  expect(foreign.objects.size).toBe(0);
});

it('switches new image and video saves through the admin route without moving either generation of history',async()=>{
  const previous=process.cwd();
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'r2-toggle-'));
  process.chdir(tmp);
  try {
    vi.spyOn(videoCompatibility,'prepareVideoForDelivery').mockImplementation(async file=>file);
    vi.spyOn(previews,'createMediaPreview').mockResolvedValue(null as any);
    const req={protocol:'https',get:()=> 'site.example.org'} as any;
    const photo=(id:string)=>localizeGeneratedImage('https://provider.example.org/x.png',id,req,undefined,{relative:true});
    const videoId=randomUUID();
    const previousVideo=await downloadAndLocalizeVideo(source,videoId,'model');
    const imageId=randomUUID();
    const previousImage=await photo(imageId);
    const stored=listR2Buckets()[0];
    const objects=new Map(env.STORE_1.objects);
    const toggle=(enabled:boolean)=>changeStorage('put','',{enabled});
    appRequests.length=0;
    expect((await toggle(false)).statusCode).toBe(200);
    invalidateR2ConfigCache();
    expect(getR2Config().enabled).toBe(false);
    expect(directGrant(3,{mime:'image/png',size:image.length,digest:hash(image)})).toEqual({enabled:false});
    await requireStorageReady();
    expect(await downloadAndLocalizeVideo(source,videoId,'model')).toBe(previousVideo);
    expect(await photo(imageId)).toBe(previousImage);
    const file=previousImage.slice(5);
    expect(mappedBucket(file)?.id).toBe(stored.id);
    expect(verifiedFile(file)?.digest).toBe(hash(image));
    expect(getR2FallbackUrl(file)).toBe('https://cdn.example.org/test/'+file);
    expect(getR2FallbackUrl('uploads/missing.png')).toBeNull();
    const imageRead=response();
    await historyImageRead({method:'GET',query:{},originalUrl:previousImage,path:previousImage.slice('/api/uploads'.length)} as any,imageRead,vi.fn());
    expect(Buffer.from(await (await invoke(imageRead.redirect.mock.calls[0][1])).arrayBuffer())).toEqual(image);
    const videoRead=response();
    expect(await serveReplica({method:'GET',query:{}} as any,videoRead,previousVideo)).toBe(true);
    expect((await invoke(videoRead.redirect.mock.calls[0][1],{headers:{Range:'bytes=4-7'}})).status).toBe(206);
    expect(()=>deleteR2Bucket(stored.id)).toThrow(/历史作品/);
    expect((await changeStorage('put','/buckets/:id',{keyPrefix:'different'},stored.id)).statusCode).toBe(409);
    expect(appRequests).toEqual([]);

    // With no Worker available a fresh save still completes locally.
    vi.stubEnv('R2_WORKER_URL','');
    const localRequests:string[]=[];
    vi.stubGlobal('fetch',async(url:string)=>{
      localRequests.push(String(url));
      return new Response(String(url)===source?video:image,{headers:{'content-type':String(url)===source?'video/mp4':'image/png'}});
    });
    const localId=randomUUID();
    const clip=await downloadAndLocalizeVideo(source,localId,'model');
    const picture=await photo(randomUUID());
    let release!: (reply:Response)=>void;
    vi.stubGlobal('fetch',()=>new Promise<Response>(done=>{release=done;}));
    const saving=photo(randomUUID());
    expect(localRequests).toEqual([source,'https://provider.example.org/x.png']);
    expect((await toggle(true)).statusCode).toBe(400);
    expect(getR2Config().enabled).toBe(false);
    vi.stubEnv('R2_WORKER_URL',host);
    vi.stubGlobal('fetch',request);
    expect((await toggle(true)).statusCode).toBe(200);
    expect(getR2Config().enabled).toBe(true);
    release(new Response(image,{headers:{'content-type':'image/png'}}));
    const paths=[clip.slice(1),picture.slice(5),(await saving).slice(5)];
    invalidateR2ConfigCache();
    appRequests.length=0;
    expect(await downloadAndLocalizeVideo(source,localId,'model')).toBe(clip);
    expect(await redirectRemoteVideo({method:'GET',query:{}} as any,response(),source)).toBe(false);
    for (const key of paths) fs.utimesSync(path.resolve('data',key),new Date(0),new Date(0));
    await runR2Maintenance(Date.now()+86400000);
    for (const [i,key] of paths.entries()) {
      expect(fs.readFileSync(path.resolve('data',key))).toEqual(i?image:video);
      expect(getR2FallbackUrl(key)).toBeNull();
      expect(edgeRecord(key)).toBeUndefined();
    }
    expect(appRequests).toEqual([]);
    expect(env.STORE_1.objects).toEqual(objects);
    const fresh=await photo(randomUUID());
    const freshVideo=await downloadAndLocalizeVideo(source,randomUUID(),'model');
    expect(appRequests).toEqual([host+'/ingest',host+'/ingest']);
    for (const key of [fresh.slice(5),freshVideo.slice(1)]) {
      expect(verifiedFile(key)).toBeTruthy();
      expect(fs.existsSync(path.resolve('data',key))).toBe(false);
    }
  } finally {
    process.chdir(previous);
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

it('issues grants only for owned matching originals and only on the outbound copy',async()=>{
  const base = 'https://studio.example';
  const grant = directGrant(7,{mime:'image/png',size:image.length,digest:hash(image),filename:'art.png'}) as any;
  const reply = await invoke(grant.endpoint,{method:'PUT',headers:{'X-Upload-Ticket':grant.grant},body:image});
  const media = completeDirect(7,(await reply.json() as any).receipt);
  const local = '/api/media/' + media.id, inline = 'data:image/png;base64,'+image.toString('base64');
  const foreign = 'https://unrelated.example' + local;
  expect(upstreamReferenceUrl(foreign,base)).toBe(foreign);
  expect(() => mediaOwnerContext.run(9,()=>publishUpstreamReference(base+local+'?t=9',base))).toThrow(/无权/);
  await mediaOwnerContext.run(7,async()=>{
    expect(publishReferenceUrl(inline,base)).toBe(base+local);
    expect(()=>upstreamReferenceUrl(local+'?preview=image',base)).toThrow(/原件/);
    expect(()=>upstreamReferenceUrl(local,base,'video')).toThrow(/类型/);
    expect(()=>upstreamReferenceUrl(local,base,'image',1)).toThrow(/超过/);
    for (const input of [inline, local, base+local+'?t=9#ignore']) {
      const direct=publishUpstreamReference(input,base);
      expect(direct.startsWith(host+'/read?ticket=')).toBe(true);
      const response=await invoke(direct,{redirect:'error'});
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    }
    sqlite.prepare('UPDATE r2_edge_objects SET digest=? WHERE path=?').run('a'.repeat(64),'media/'+media.id+'.bin');
    expect(()=>upstreamReferenceUrl(local,base)).toThrow(/不匹配/);
  });
});

it('reuses the indexed original of a completed API video without changing its download URL', async () => {
  transcode=true;
  const original=await downloadAndLocalizeVideo(source,randomUUID(),'model');
  const {lastInsertRowid:id}=sqlite.prepare("INSERT INTO contents(user_id,type,status,result_url,model_id,input_text) VALUES(1,'video','completed',?,'model','test')").run(original);
  const base='https://studio.example', api=base+'/v1/videos/task_'+id+'/content';
  expect(publishReferenceUrl(api,base)).toBe(api);
  const direct=upstreamReferenceUrl(api,base,'video');
  expect(direct.startsWith(host+'/read?ticket=')).toBe(true);
  const response=await invoke(direct,{redirect:'error'});
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(video);
  sqlite.prepare("UPDATE contents SET status='failed' WHERE id=?").run(id);
  expect(()=>upstreamReferenceUrl(api,base,'video')).toThrow(/未生成/);
});

it('keeps private upload receipts valid when the switch changes before completion',async()=>{
  const input={mime:'image/png',size:image.length,digest:hash(image),filename:'private.png'};
  const grant=directGrant(7,input) as any;
  const reply=await invoke(grant.endpoint,{method:'PUT',headers:{'X-Upload-Ticket':grant.grant},body:image});
  const {receipt}=await reply.json() as any;
  expect((await changeStorage('put','',{enabled:false})).statusCode).toBe(200);
  expect(()=>completeDirect(8,receipt)).toThrow();
  const media=completeDirect(7,receipt);
  expect(completeDirect(7,receipt)).toEqual(media);
  expect(await readEdgeBytes('media/'+media.id+'.bin')).toEqual(image);
  expect(directGrant(7,input)).toEqual({enabled:false});
});

it('keeps cross-account credentials and the original bucket readable when global writes are disabled',async()=>{
  const foreign=foreignStorage();
  const first=listR2Buckets()[0];
  await changeStorage('put','/buckets/:id',{priority:4},first.id);
  saveR2Config({allocationStrategy:'priority_fill'});
  const created=await changeStorage('post','/buckets',remoteBucket);
  const id=created.payload.bucket.id;
  const key=(await downloadAndLocalizeVideo(source,randomUUID(),'model')).slice(1);
  expect((await changeStorage('put','',{enabled:false})).statusCode).toBe(200);
  invalidateR2ConfigCache();
  const broken=await changeStorage('put','/buckets/:id',{secretAccessKey:'broken'},id);
  expect(broken.statusCode).toBe(400);
  expect(foreign.objects.size).toBe(1);
  expect(mappedBucket(key)?.id).toBe(id);
  const read=await invoke(edgeReadUrl(key)!,{headers:{Range:'bytes=4-7'}});
  expect(read.status).toBe(206);
  expect(await read.text()).toBe('ftyp');
  expect(listR2Buckets().find(b=>b.id===id)?.secretAccessKey).toBe(remoteBucket.secretAccessKey);
});

it('saves new API images using the switch and never moves a completed API video on GET',async()=>{
  const cwd=process.cwd();
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'r2-api-'));
  process.chdir(tmp);
  try {
    vi.spyOn(videoCompatibility,'prepareVideoForDelivery').mockImplementation(async file=>file);
    const req={protocol:'https',get:()=> 'site.example.org'} as any;
    const url='https://provider.example.org/api.png';
    const data=[{url}];
    const persist=async()=>{
      const [id]=await persistApiImages(req,{token:{userId:1,id:1},responseBody:{data},model:'api-test',
        prompt:'test',size:'1024x1024',responseFormat:'url',operation:'generation',totalCost:1});
      expect(data).toEqual([{url}]);
      return (sqlite.prepare('SELECT result_url FROM contents WHERE id=?').get(id) as any).result_url as string;
    };
    saveR2Config({enabled:false});
    const localRequest=vi.fn(async()=>new Response(image));
    vi.stubGlobal('fetch',localRequest);
    const local=await persist();
    expect(localRequest).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.resolve('data',local.slice(1)))).toEqual(image);
    saveR2Config({enabled:true});
    vi.stubGlobal('fetch',request);
    const remote=await persist();
    expect(edgeRecord(remote.slice(1))?.digest).toBe(hash(image));
    expect(appRequests).toEqual([host+'/ingest']);
    expect(fs.existsSync(path.resolve('data',remote.slice(1)))).toBe(false);
    const {lastInsertRowid}=sqlite.prepare("INSERT INTO contents(user_id,type,status,result_url,model_id,input_text) VALUES(1,'video','completed',?,'model','test')").run(source);
    const get=v1Router.stack.find((layer:any)=>layer.route?.path==='/videos/:id/content')!.route!.stack[0].handle;
    const load=vi.fn(async()=>new Response(video,{headers:{'content-type':'video/mp4'}}));
    vi.stubGlobal('fetch',load);
    for (let i=0;i<2;i++) {
      const res=response();
      res.sendFile=vi.fn();
      res.json=vi.fn();
      await get({params:{id:'task_'+lastInsertRowid},query:{},method:'GET'} as any,res,vi.fn());
      expect(res.sendFile).toHaveBeenCalledOnce();
      const file=res.sendFile.mock.calls[0][0];
      expect(path.dirname(file)).toBe(path.resolve('data/video_cache'));
      expect(fs.readFileSync(file)).toEqual(video);
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0]).toBe(source);
    expect(sqlite.prepare('SELECT result_url FROM contents WHERE id=?').get(lastInsertRowid)).toMatchObject({result_url:source});
    expect(fs.readFileSync(path.resolve('data',local.slice(1)))).toEqual(image);
    expect(edgeRecord(local.slice(1))).toBeUndefined();
  } finally {
    process.chdir(cwd);
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

it('keeps inline references inside their original records when opening user and admin history',async()=>{
  const cwd=process.cwd();
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'r2-legacy-'));
  process.chdir(tmp);
  try {
    const metadata=JSON.stringify({reference_videos:['data:video/mp4;base64,'+video.toString('base64')]});
    const id=Number(sqlite.prepare("INSERT INTO contents(user_id,type,status,result_url,model_id,input_text,metadata) VALUES(177,'video','completed',?,'model','test',?)")
      .run(source,metadata).lastInsertRowid);
    for (const enabled of [true,false,true]) {
      saveR2Config({enabled});
      const page={page:1,pageSize:10,type:'video'};
      const history=ContentService.getMyContents(177,page);
      const admin=ContentService.getAllContents({...page,userId:177});
      for (const list of [history,admin]) {
        expect(JSON.parse(list.items[0].metadata as string).listAssetsCompacted).toBe(true);
      }
      expect(ContentService.getById(id).metadata).toBe(metadata);
    }
    await runR2Maintenance(Date.now()+86400000);
    expect(appRequests).toEqual([]);
    expect(fs.existsSync('data/uploads/history-assets')).toBe(false);
    expect(sqlite.prepare('SELECT * FROM r2_local_tasks').all()).toHaveLength(0);
  } finally {
    process.chdir(cwd);
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});

it('fails over inline buffer uploads to the next healthy bucket within the same request and marks the failed bucket in cooldown',async()=>{
  const foreign=foreignStorage();
  const first=listR2Buckets()[0];
  await changeStorage('put','/buckets/:id',{priority:4},first.id);
  saveR2Config({allocationStrategy:'priority_fill',autoFailover:true});
  const created=await changeStorage('post','/buckets',remoteBucket);
  expect(created.statusCode).toBe(201);
  const foreignId=created.payload.bucket.id as number;
  // Promote foreign bucket to top via reorder endpoint
  const reordered=await changeStorage('put','/buckets/reorder',{bucketIds:[foreignId,first.id]});
  expect(reordered.statusCode).toBe(200);
  expect(reordered.payload.config.recommendedBucketId).toBe(foreignId);

  foreign.block();
  const saved=await transferImage('failover-inline',image);
  expect(edgeRecord(saved.slice(1))?.bucket).toBe('account12345678/testbucket');

  const config=getR2PublicConfig();
  expect(config.buckets.find((b:any)=>b.id===foreignId)?.inCooldown).toBe(true);
  expect(config.recommendedBucketId).toBe(first.id);
});
