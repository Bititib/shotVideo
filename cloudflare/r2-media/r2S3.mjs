import { AwsClient } from 'aws4fetch';
import { createDecipheriv, createHash, createHmac } from 'node:crypto';
import { Buffer } from 'node:buffer';

// Only safe, local error labels and HTTP status codes leave the Worker.
export class StorageFailure extends Error {}
function ensure(ok,reason) { if (!ok) throw new StorageFailure(reason); }

function openSession(secret, target, sealed) {
  const match=/^([a-f0-9]{32})\/([a-z0-9][a-z0-9-]{1,61}[a-z0-9])$/.exec(target);
  ensure(match && sealed, 'missing R2 session');
  const [,account,bucket]=match;
  const host=account+'.r2.cloudflarestorage.com';
  try {
    const raw=Buffer.from(sealed,'base64url');
    const key=createHmac('sha256',secret).update('r2-edge-session-v1').digest();
    const decipher=createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
    decipher.setAAD(Buffer.from(target));
    decipher.setAuthTag(raw.subarray(-16));
    const jwt=Buffer.concat([decipher.update(raw.subarray(12,-16)),decipher.final()]).toString('utf8');
    const claims=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));
    // The authenticated envelope is issued by the site. R2 verifies the JWT.
    ensure(claims.sub===account && claims.bucket===bucket && claims.aud===host && claims.iss &&
      claims.exp>Date.now()/1000,'invalid R2 session');
    return {
      endpoint:'https://'+host+'/'+bucket+'/',
      client:new AwsClient({service:'s3',region:'auto',retries:0,accessKeyId:claims.iss,
        secretAccessKey:createHash('sha256').update(jwt).digest('hex'),
        sessionToken:Buffer.from('jwt/'+jwt).toString('base64')}),
    };
  } catch { throw new StorageFailure('invalid R2 session'); }
}

function xmlField(xml,tag) {
  const value=xml.match(new RegExp('<'+tag+'>([^<]+)</'+tag+'>'))?.[1];
  ensure(value && value.length<=4096,'invalid R2 multipart response');
  return value.replaceAll('&amp;','&');
}
function objectHeaders(options) {
  return {'Content-Type':options.httpMetadata.contentType,
    'Cache-Control':options.httpMetadata.cacheControl || 'no-store',
    ...(options.customMetadata?.transfer?{'x-amz-meta-transfer':options.customMetadata.transfer}:{})};
}

// A deliberately small subset of R2Bucket. All requests stay on a derived
// Cloudflare endpoint. Never send session headers to the CDN or to upstream.
export function sessionBucket(secret,target,sealed) {
  const {endpoint,client}=openSession(secret,target,sealed);
  async function send(method,key,{headers={},body,query,missing=false}={}) {
    ensure(key && !key.split('/').some(s=>s==='.' || s==='..') && !key.includes('\\'),'invalid R2 object path');
    const url=new URL(endpoint+key.split('/').map(encodeURIComponent).join('/'));
    if(query) url.search=new URLSearchParams(query).toString();
    let result;
    try {
      result=await client.fetch(url.href,{method,headers,body,redirect:'manual'});
    } catch { throw new StorageFailure('R2 '+method+' unavailable'); }
    if (!result.ok) {
      await result.body?.cancel();
      if (missing && result.status===404) return null;
      throw new StorageFailure('R2 '+method+' HTTP '+result.status);
    }
    return result;
  }
  async function receive(method,key,range) {
    const headers=range?{Range:'bytes='+range.offset+'-'+(range.offset+range.length-1)}:{};
    const res=await send(method,key,{headers,missing:true});
    if (!res) return null;
    const length=Number(res.headers.get('content-length'));
    const contentRange=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')||'');
    const valid=range ? res.status===206 && contentRange && Number(contentRange[1])===range.offset &&
      Number(contentRange[2])===range.offset+range.length-1 && length===range.length :
      res.status===200 && !res.headers.has('content-range');
    if (!valid || !res.headers.has('content-length') || !Number.isSafeInteger(length)) {
      await res.body?.cancel();
      throw new StorageFailure('invalid R2 read response');
    }
    return {size:range?Number(contentRange[3]):length,body:res.body};
  }
  return {
    dynamic:true,
    head:key=>receive('HEAD',key),
    get:(key,options)=>receive('GET',key,options?.range),
    async put(key,body,options) {
      const result=await send('PUT',key,{headers:{...objectHeaders(options),'If-None-Match':'*'},body});
      await result.body?.cancel();
      return true;
    },
    async delete(key) {
      const result=await send('DELETE',key);
      await result.body?.cancel();
    },
    async createMultipartUpload(key,options) {
      const start=await send('POST',key,{headers:objectHeaders(options),query:{uploads:''}});
      const uploadId=xmlField(await start.text(),'UploadId');
      return {
        async uploadPart(partNumber,bytes) {
          const result=await send('PUT',key,{query:{uploadId,partNumber},body:bytes});
          const etag=result.headers.get('etag');
          await result.body?.cancel();
          ensure(etag && /^"?[a-f0-9-]+"?$/i.test(etag),'invalid R2 part ETag');
          return {partNumber,etag};
        },
        async complete(parts) {
          const body='<CompleteMultipartUpload>'+parts.map(({partNumber,etag})=>
            '<Part><PartNumber>'+partNumber+'</PartNumber><ETag>'+etag+'</ETag></Part>').join('')+'</CompleteMultipartUpload>';
          const result=await send('POST',key,{query:{uploadId},headers:{'If-None-Match':'*','Content-Type':'application/xml'},body});
          const xml=await result.text();
          ensure(/<CompleteMultipartUploadResult[\s>]/.test(xml) && !/<Error[\s>]/.test(xml),'R2 multipart completion failed');
          xmlField(xml,'ETag');
        },
        async abort() {
          const result=await send('DELETE',key,{query:{uploadId}});
          await result.body?.cancel();
        },
      };
    },
  };
}
