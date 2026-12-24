// This Worker never returns an upstream media body to the application.
// Only the server may describe a source. Browser grants are scoped to a single object.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { sessionBucket, StorageFailure } from './r2S3.mjs';

const MB = 1024 * 1024;
const defaultPartSize = 8 * MB;
const hash = value => createHash('sha256').update(value).digest('hex');
const mac = (env, value) => createHmac('sha256',env.SIGNING_SECRET).update(value).digest('hex');
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
const reply = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
class Failure extends Error {}
const check = (ok, message) => { if (!ok) throw new Failure(message); };

function verify(env,input,signature) {
  check(env.SIGNING_SECRET?.length>=32 && /^[a-f0-9]{64}$/.test(signature || '') &&
    timingSafeEqual(Buffer.from(mac(env,input)),Buffer.from(signature)), 'invalid signature');
}
function ticket(env,token,action) {
  const [data,sig]=String(token).split('.');
  verify(env,data,sig);
  const job=JSON.parse(Buffer.from(data,'base64url').toString());
  check(job.action===action && job.until>Date.now(),'expired grant');
  return job;
}
const formats = {png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif',
  mp4:'video/mp4',webm:'video/webm',aac:'audio/aac',flac:'audio/flac',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',m4a:'audio/mp4',weba:'audio/webm'};
function detect(head,kind) {
  const s=head.toString('latin1');
  if (kind==='image') {
    if (head.subarray(0,8).toString('hex')==='89504e470d0a1a0a') return 'png';
    if (head.subarray(0,3).toString('hex')==='ffd8ff') return 'jpg';
    if (s.startsWith('RIFF') && s.slice(8,12)==='WEBP') return 'webp';
    if (/^GIF8[79]a/.test(s)) return 'gif';
    if (/^ftypavi[fs]$/.test(s.slice(4,12))) return 'avif';
  }
  if (kind==='video' || kind==='audio') {
    if (s.slice(4,8)==='ftyp' && !/^avi[fs]/.test(s.slice(8,12))) return kind==='video'?'mp4':'m4a';
    if (head.subarray(0,4).toString('hex')==='1a45dfa3') return kind==='video'?'webm':'weba';
  }
  if (kind==='audio') {
    if (s.startsWith('fLaC')) return 'flac';
    if (head[0]===255 && (head[1]&246)===240) return 'aac';
    if (s.startsWith('ID3') || (head[0]===255 && (head[1]&224)===224)) return 'mp3';
    if (s.startsWith('RIFF') && s.slice(8,12)==='WAVE') return 'wav';
    if (s.startsWith('OggS')) return 'ogg';
  }
  throw new Failure('invalid '+kind+' content');
}
function safeURL(raw) {
  const u=new URL(raw);
  check(u.protocol==='https:' && !u.username && !u.password && !u.port &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) && !/\.(?:local|internal|localhost)$/i.test(u.hostname),'invalid source host');
  return u.href;
}
async function checksum(stream,size) {
  if (typeof globalThis.crypto?.DigestStream==='function') {
    const sink=new crypto.DigestStream('SHA-256');
    await stream.pipeTo(sink);
    check(sink.bytesWritten===undefined || Number(sink.bytesWritten)===size,'truncated replica');
    return Buffer.from(await sink.digest).toString('hex');
  }
  const hash=createHash('sha256');
  let n=0;
  for await (const piece of stream) {
    n+=piece.byteLength;
    check(n<=size,'replica too long');
    hash.update(piece);
  }
  check(n===size,'truncated replica');
  return hash.digest('hex');
}
function binding(env,job) {
  if (job.private) {
    check(env.PRIVATE,'private storage not configured');
    return env.PRIVATE;
  }
  const name=env.BUCKETS?.[job.bucket];
  if (!name) return sessionBucket(env.SIGNING_SECRET,job.bucket,job.session);
  check(/^STORE_[A-Z0-9_]+$/.test(name) && env[name] && env[name]!==env.PRIVATE,'missing R2 binding');
  return env[name];
}

async function verifyFile(bucket,job,file) {
  const key=job.prefix+file.key;
  if (job.private && job.digest && file.digest===job.digest) {
    const metadata=await bucket.head(key);
    const digest=metadata?.checksums?.sha256;
    if (digest) {
      check(metadata.size===file.size && Buffer.from(digest).toString('hex')===job.digest,'R2 original mismatch');
      return;
    }
  }
  const obj=await bucket.get(key);
  check(obj?.size===file.size && await checksum(obj.body,file.size)===file.digest,'R2 original mismatch');
  if (job.private) return;
  const url=safeURL(job.cdn+'/'+key.split('/').map(encodeURIComponent).join('/'));
  const cdn=await fetch(url,{headers:{'Accept-Encoding':'identity','Cache-Control':'no-cache'},redirect:'manual'});
  check(cdn.status===200 && !cdn.headers.has('content-range') && cdn.body &&
    await checksum(cdn.body,file.size)===file.digest,'CDN integrity check failed');
  if (file.mime.startsWith('video/')) {
    const range=await fetch(url,{headers:{Range:'bytes=0-0','Accept-Encoding':'identity'},redirect:'manual'});
    check(range.status===206 && range.headers.get('content-range')==='bytes 0-0/'+file.size &&
      range.headers.get('content-length')==='1' && /^video\//.test(range.headers.get('content-type') || '') &&
      await checksum(range.body,1)===file.first,'CDN range check failed');
  }
}

// R2 validates the signed checksum during PUT. Only signed private uploads
// take this path. An unverified object never has a read grant.
async function storePrivate(bucket,job,body,size) {
  const key=job.stem+'.'+Object.keys(formats).find(ext=>formats[ext]===job.mime);
  const path=job.prefix+key;
  check(size===job.size && size>=4 && size<=job.max,'invalid length');
  check(await bucket.put(path,body,{
    onlyIf:{etagDoesNotMatch:'*'},sha256:job.digest,
    httpMetadata:{contentType:job.mime,cacheControl:'private, no-store'},
    customMetadata:{transfer:job.id},
  }),'target conflict');
  try {
    const sample=await bucket.get(path,{range:{offset:0,length:Math.min(16,size)}});
    check(sample?.size===size,'truncated input');
    const header=Buffer.from(await new Response(sample.body).arrayBuffer());
    check(formats[detect(header,job.kind)]===job.mime,'unexpected media type');
    return {key,size,digest:job.digest,first:hash(header.subarray(0,1)),mime:job.mime};
  } catch(error) {
    await bucket.delete(path).catch(()=>{});
    throw error;
  }
}

// Bounded multipart writes support signed sources without Content-Length. Only
// publish after the full stream was consumed and the declared size matched.
async function store(bucket,job,stream,expected) {
  const digest=createHash('sha256');
  const metadata={customMetadata:{transfer:job.id}};
  let size=0,filled=0,upload,first,ext,key;
  const parts=[];
  // Budget room for redirects, finalization and verification on Workers Free.
  const partSize=bucket.dynamic && (!expected || expected>32*defaultPartSize)?32*MB:defaultPartSize;
  const block=Buffer.allocUnsafe(expected && expected<partSize?expected:partSize);
  async function flush(last) {
    const bytes=block.subarray(0,filled);
    if (!key) {
      ext=detect(bytes,job.kind);
      check(!job.mp3 || ext==='mp3','expected MP3');
      check(!job.mime || formats[ext]===job.mime,'unexpected media type');
      first=hash(bytes.subarray(0,1));
      key=job.stem+'.'+ext;
      metadata.httpMetadata={contentType:formats[ext],cacheControl:job.private?'private, no-store':'public, max-age=31536000, immutable'};
      // Random server-issued stems and a content-bound private upload ticket
      // prevent collisions with historical assets.
      // S3 uses atomic If-None-Match on both PUT and multipart completion.
      if (!bucket.dynamic) check(!await bucket.head(job.prefix+key),'target already exists');
      if (last) {
        check(await bucket.put(job.prefix+key,bytes,{...metadata,onlyIf:{etagDoesNotMatch:'*'}}),'target conflict');
        return;
      }
      upload=await bucket.createMultipartUpload(job.prefix+key,metadata);
    }
    if (filled) parts.push(await upload.uploadPart(parts.length+1,bytes));
    filled=0;
  }
  try {
    for await (const chunk of stream) {
      size+=chunk.byteLength;
      check(size<=job.max && (!expected || size<=expected),'input too large');
      digest.update(chunk);
      let offset=0;
      while (offset<chunk.length) {
        if (filled===partSize) await flush(false);
        const n=Math.min(partSize-filled,chunk.length-offset);
        block.set(chunk.subarray(offset,offset+n),filled);
        offset+=n; filled+=n;
      }
    }
    check(size>=4 && (!expected || size===expected),'truncated input');
    const hex=digest.digest('hex');
    check(!job.digest || job.digest===hex,'upload digest mismatch');
    await flush(true);
    if (upload) await upload.complete(parts);
    return {key,size,digest:hex,first,mime:formats[ext]};
  } catch (e) {
    if (upload) await upload.abort().catch(()=>{});
    throw e;
  }
}

async function makePreview(env,bucket,job,file,playback) {
  const video=job.kind==='video';
  const key='media-previews/'+hash(file.key)+(video?'.jpg':'.webp');
  const source=await bucket.get(job.prefix+(playback || file).key);
  const response=video
    ? await env.MEDIA.input(source.body).transform({width:640}).output({mode:'frame',time:'0s',format:'jpg'}).response()
    : (await env.IMAGES.input(source.body).transform({width:640,height:640,fit:'scale-down'}).output({format:'image/webp',quality:78})).response();
  check(response.ok,'thumbnail service unavailable');
  const bytes=Buffer.from(await response.arrayBuffer());
  check(bytes.length<8*MB && detect(bytes,'image')===(video?'jpg':'webp'),'invalid thumbnail');
  const preview={key,size:bytes.length,digest:hash(bytes),mime:video?'image/jpeg':'image/webp'};
  await bucket.put(job.prefix+key,bytes,{httpMetadata:{contentType:preview.mime}});
  try { await verifyFile(bucket,job,preview); }
  catch(error) {
    await bucket.delete(job.prefix+key).catch(()=>{});
    throw error;
  }
  return preview;
}

async function importFile(env,job,response,bucket=binding(env,job)) {
  check(response.status===200 && response.body && !response.headers.has('content-range'),'incomplete response');
  const size=Number(response.headers.get('content-length') || 0);
  check(!size || (Number.isSafeInteger(size) && size>0 && size<=job.max),'invalid length');
  check(!size || !job.size || job.size===size,'unexpected upload length');
  const direct=job.private && job.action==='upload' && size && job.digest && job.mime && Object.values(formats).includes(job.mime);
  const file=direct?await storePrivate(bucket,job,response.body,size):await store(bucket,job,response.body,job.size || size);
  let playback;
  try {
    await verifyFile(bucket,job,file);
    if (!bucket.dynamic && job.kind==='video' && env.MEDIA_TOOLS) {
      const original=await bucket.get(job.prefix+file.key);
      const tools=env.MEDIA_TOOLS.getByName('video-'+file.digest[0]);
      const response=await tools.fetch('https://decoder/video',{method:'POST',body:original.body});
      check(response.status===200 || response.status===204,'video compatibility check failed');
      if (response.status===200) {
        const target={...job,stem:job.stem+'_play',max:1024*MB,size:undefined,mime:'video/mp4',digest:undefined};
        playback=await store(bucket,target,response.body,Number(response.headers.get('content-length')));
        await verifyFile(bucket,job,playback);
      }
    }
    if (job.validateAudio && env.MEDIA_TOOLS) {
      const original=await bucket.get(job.prefix+file.key);
      const decoder=env.MEDIA_TOOLS.getByName('audio-'+file.digest[0]);
      const response=await decoder.fetch('https://decoder/check',{method:'POST',body:original.body});
      check(response.ok,'MP3 decode failed');
      const report=await response.json();
      check(report.digest===file.digest && report.size===file.size,'MP3 decode incomplete');
    }
    const wantsPreview=job.kind!=='audio';
    const service=job.kind==='video'?env.MEDIA:env.IMAGES;
    // An unavailable thumbnail service cannot invalidate a verified original.
    const preview=!bucket.dynamic && wantsPreview && service?await makePreview(env,bucket,job,file,playback).catch(()=>undefined):undefined;
    return {id:job.id,file,preview,playback,previewUnavailable:wantsPreview && !preview};
  } catch (error) {
    // Only this transfer's random newly created keys are eligible for rollback.
    if (playback) await bucket.delete(job.prefix+playback.key).catch(()=>{});
    await bucket.delete(job.prefix+file.key).catch(()=>{});
    throw error;
  }
}
async function pull(env,job) {
  const bucket=binding(env,job);
  let url=safeURL(job.source);
  for(let hop=0;hop<=5;hop++) {
    const headers={'Accept-Encoding':'identity'};
    if (!hop && job.authorization) headers.Authorization=job.authorization;
    const source=await fetch(url,{method:'GET',headers,redirect:'manual'});
    if ([301,302,303,307,308].includes(source.status)) {
      const location=source.headers.get('location');
      await source.body?.cancel();
      if (job.redirect==='manual') return {upstream:source.status,location};
      check(job.redirect!=='error' && location,'unexpected upstream redirect');
      url=safeURL(new URL(location,url).href);
      continue;
    }
    if (source.status!==200) {
      // Preserve original provider diagnostics for the existing channel parser.
      let error='';
      if (/json|text\/plain/i.test(source.headers.get('content-type') || '')) {
        const decoder=new TextDecoder();
        for await (const chunk of source.body || []) {
          error+=decoder.decode(chunk,{stream:true});
          if(error.length>8192) break;
        }
      } else await source.body?.cancel();
      return {upstream:source.status,error:error.slice(0,8192),retry:source.headers.get('retry-after'),requestId:source.headers.get('x-request-id')};
    }
    return importFile(env,job,source,bucket);
  }
  throw new Failure('too many redirects');
}

async function read(env,job,request) {
  const bucket=binding(env,job);
  const key=job.prefix+job.key;
  const range=request.method==='GET' && request.headers.get('range');
  let part;
  if (range) {
    const obj=await bucket.head(key);
    if (!obj) return reply({error:'missing object'},404);
    const match=/^bytes=(\d*)-(\d*)$/i.exec(range);
    const offset=match?.[1]?Number(match[1]):Math.max(0,obj.size-Number(match?.[2]));
    const end=match?.[1] && match[2]?Math.min(obj.size-1,Number(match[2])):obj.size-1;
    if (!match || offset>end || !Number.isSafeInteger(offset))
      return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+obj.size}});
    part={offset,length:end-offset+1};
  }
  const object=request.method==='HEAD'?await bucket.head(key):await bucket.get(key,part?{range:part}:undefined);
  if (!object) return reply({error:'missing object'},404);
  const headers=new Headers({'Content-Type':job.mime,'X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','Cache-Control':'private, no-store'});
  if (part && range) {
    const length=part.length ?? part.suffix;
    const start=part.offset ?? object.size-length;
    headers.set('Content-Range','bytes '+start+'-'+(start+length-1)+'/'+object.size);
    headers.set('Content-Length',String(length));
  } else headers.set('Content-Length',String(object.size));
  if (job.download) headers.set('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(job.download));
  return new Response(object.body || null,{status:part && range?206:200,headers});
}

// Admin checks only. A random, create-only probe is removed only if our own
// conditional PUT succeeded. A failed test never rewrites a user's object.
async function probe(env,job) {
  check(job.action==='probe' && job.until>Date.now() && /^[a-f0-9-]{36}$/.test(job.id),'invalid probe');
  const key=job.prefix+'_healthcheck/worker-'+job.id+'.txt';
  // When the site supplies S3 credentials, verify them even for an existing
  // native binding. Signed legacy diagnostics can still use the local binding.
  const bucket=job.session && /^[a-f0-9]{32}\//.test(job.bucket)
    ? sessionBucket(env.SIGNING_SECRET,job.bucket,job.session) : binding(env,job);
  const bytes=Buffer.from('worker-'+job.id);
  const options={onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'text/plain',cacheControl:'no-store'}};
  check(await bucket.put(key,bytes,options),'probe conflict');
  try {
    const head=await bucket.head(key);
    check(head?.size===bytes.length,'R2 probe HEAD failed');
    await verifyFile(bucket,job,{key:key.slice(job.prefix.length),size:bytes.length,digest:hash(bytes),mime:'text/plain'});
  } finally {
    await bucket.delete(key);
  }
  return reply({proof:mac(env,'probe:'+job.id)});
}

async function boundedJob(request) {
  const reader=request.body?.getReader();
  check(reader,'missing job');
  const parts=[];
  let size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>65536) { await reader.cancel(); throw new Failure('invalid job size'); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
async function handle(request,env) {
  const url=new URL(request.url);
  if (request.method==='OPTIONS') return new Response(null,{status:204});
  if (url.pathname==='/read' && ['GET','HEAD'].includes(request.method))
    return read(env,ticket(env,url.searchParams.get('ticket'),'read'),request);
  if (url.pathname==='/forget' && request.method==='POST') {
    const job=ticket(env,request.headers.get('X-Delete-Ticket'),'forget');
    check(/^private\/sources\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(job.key),'invalid source');
    await env.PRIVATE.delete(job.key);
    return reply({removed:true});
  }
  if (url.pathname==='/upload' && request.method==='PUT') {
    const job=ticket(env,request.headers.get('X-Upload-Ticket'),'upload');
    const length=request.headers.get('content-length');
    const result=await importFile(env,job,new Response(request.body,{headers:length?{'Content-Length':length}:{}}));
    const receipt=encode({...result,musicKey:job.musicKey,filename:job.filename,owner:job.owner,until:job.until,action:'receipt'});
    return reply({receipt:receipt+'.'+mac(env,receipt)});
  }
  if (request.method==='POST' && (!request.headers.has('X-Job-Signature') ||
      !/^[a-f0-9]{64}$/.test(request.headers.get('X-Job-Signature')) ||
      Number(request.headers.get('content-length'))>65536))
    return reply({error:'invalid job'},403);
  if ((url.pathname==='/ready' || url.pathname==='/probe') && request.method==='POST') {
    const body=await boundedJob(request);
    verify(env,body,request.headers.get('X-Job-Signature'));
    const job=JSON.parse(body);
    if (url.pathname==='/probe') return probe(env,job);
    check(job.action==='ready' && job.until>Date.now(),'expired probe');
    check(env.PRIVATE,'missing Worker binding');
    await env.PRIVATE.head('probe/'+job.id);
    for (const bucket of job.buckets) {
      // Dynamic credentials are verified at activation. One account's outage
      // must not block every unrelated generation via the global health gate.
      if (job.v===2 && !env.BUCKETS?.[bucket] && /^[a-f0-9]{32}\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) continue;
      const target=binding(env,{bucket});
      check(target!==env.PRIVATE,'invalid private binding');
      await target.head('probe/'+job.id);
    }
    return reply({proof:mac(env,(job.v===2?'ready-v2:':'ready:')+job.id),mode:env.MEDIA_TOOLS?'compatibility':'original'});
  }
  if (url.pathname==='/ingest' && request.method==='POST') {
    check(Number(request.headers.get('content-length'))<=65536,'invalid job size');
    const body=await boundedJob(request);
    verify(env,body,request.headers.get('X-Job-Signature'));
    const job=JSON.parse(body);
    check(job.action==='ingest' && job.until>Date.now(),'expired request');
    return reply(await pull(env,job));
  }
  return reply({error:'not found'},404);
}

export default {
  async fetch(request,env) {
    let response;
    try { response=await handle(request,env); }
    catch(e) {response=reply({error:(e instanceof Failure || e instanceof StorageFailure)?e.message:'edge transfer failed'},502);}
    // Redirected fetches may send Origin: null. Access is by short-lived ticket, never cookies.
    response.headers.set('Access-Control-Allow-Origin','*');
    response.headers.set('Access-Control-Allow-Methods','GET, HEAD, PUT, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers','Range, Content-Type, X-Upload-Ticket');
    response.headers.set('Access-Control-Expose-Headers','Content-Range, Content-Length, Content-Disposition');
    return response;
  },
};
