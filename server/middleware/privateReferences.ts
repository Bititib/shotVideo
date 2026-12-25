import path from 'node:path';
import type { RequestHandler } from 'express';
import fs from 'node:fs';
import { mediaUser, privateMediaStore } from '../routes/media.js';
import { ownsUpload, uploadPath, canReviewResultUrl } from '../services/uploadAccess.js';
import { validMediaSignature } from '../services/mediaSignature.js';
import { siteMediaId, type PrivateMedia } from '../services/privateMediaStore.js';

/** Resolve owned stable media IDs before provider adapters; never forward a login token. */
export function resolvePrivateReferences(body: unknown, getOwner: () => number | undefined, resources?: Set<string>, privateFiles?:Map<string,PrivateMedia>, inputs?:Map<string,Buffer>) {
  const cache=new Map<string,string>();let total=0;
  const walk=(value: any):any=>{
    if(typeof value==='string'&&(value.startsWith('/uploads/')||value.startsWith('/api/uploads/')||/^https?:/.test(value))) {
      const resource=uploadPath(value);
      if(resource) {
        resources?.add(resource);
        const parsed=new URL(value,'http://local.invalid'),owner=getOwner();
        if(!(owner&&(ownsUpload(owner,value)||canReviewResultUrl(owner,value)))&&!validMediaSignature(resource,parsed.searchParams.get('expires'),parsed.searchParams.get('signature'))) throw new Error('参考素材不存在或无权访问，请重新选择');
      }
    }
    const id = typeof value === 'string' && siteMediaId(value);
    if(id) {
      if(cache.has(id))return cache.get(id);
      const media=privateMediaStore().get(id);
      if(!media||media.user_id!==getOwner())throw new Error('参考素材不存在或无权访问，请重新选择');
      total+=media.bytes;if(total>120*1024*1024)throw new Error('参考素材总量超过 120 MB，请减少素材');
      if (privateFiles) {
        privateFiles.set(privateMediaStore().filePath(media),media);
        cache.set(id,value);
        return value;
      }
      // Keep validation on local bytes; URL-capable adapters publish only after validation.
      const original=privateMediaStore().filePath(media);
      const data=`data:${media.mime};base64,${(inputs?.get(original) ?? fs.readFileSync(original)).toString('base64')}`;
      cache.set(id,data);return data;
    }
    if(Array.isArray(value))return value.map(walk);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,walk(v)]));
    return value;
  };
  return walk(body);
}

export async function preparePrivateReferences(body:unknown,getOwner:()=>number|undefined) {
  const resources=new Set<string>();
  const privateFiles=new Map<string,PrivateMedia>();
  const resolved=resolvePrivateReferences(body,getOwner,resources,privateFiles);
  if(resources.size) {
    const {prepareStoredReference}=await import('../services/r2WorkingFiles.js');
    for(const resource of resources) await prepareStoredReference(resource);
  }
  if (privateFiles.size) {
    const {ensurePrivateFile}=await import('../services/r2PrivateFiles.js');
    const {readEdgeBytes}=await import('../services/r2Edge.js');
    const inputs=new Map<string,Buffer>();
    for (const [file,media] of privateFiles) {
      const bytes=await readEdgeBytes('media/'+path.basename(file),media);
      if (bytes) inputs.set(file,bytes);
      else await ensurePrivateFile(file);
    }
    return resolvePrivateReferences(body,getOwner,undefined,undefined,inputs);
  }
  return resolved;
}

export const privateReferences: RequestHandler = async (req,res,next) => {
  if(req.method!=='POST'||!req.body) {next();return;}
  // These routes resolve assets after API-key authentication, including multipart fields.
  if (req.baseUrl === '/v1' && /^\/(?:videos|videos\/generations|video\/generations|images\/(?:generations|edits))\/?$/i.test(req.path)) return next();
  try {
    if (req.baseUrl.toLowerCase()==='/api/video' && /^\/quote\/?$/i.test(req.path)) {
      // Old clients attach videos to every quote. Check access and sizes,
      // then let the pricing policy decide whether duration probing is needed.
      resolvePrivateReferences(req.body,()=>mediaUser(req),new Set(),new Map());
      return next();
    }
    if (req.body.canvasR2Direct === true && /^\/api\/(video|image-gen)$/i.test(req.baseUrl) && /^\/generate\/?$/i.test(req.path)) {
      if (!req.body.canvasRequestId) throw new Error('画布任务编号缺失，请刷新后重新提交');
      if (typeof req.body.model !== 'string' || !req.body.model.trim()) throw new Error('画布任务缺少模型');
      // Keep ownership, signature and aggregate-size checks. Defer materializing
      // inputs until the authenticated route knows the provider protocol.
      const owner=mediaUser(req);
      if (!owner) return void res.status(401).json({error:'请先登录'});
      resolvePrivateReferences(req.body,()=>owner,new Set(),new Map());
      return next();
    }
    req.body=await preparePrivateReferences(req.body, () => mediaUser(req));
    next();
  } catch(e){res.status(400).json({error:(e as Error).message});}
};
