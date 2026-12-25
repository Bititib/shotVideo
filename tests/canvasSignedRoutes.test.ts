import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash,randomUUID } from 'node:crypto';
import { db,sqlite } from '../server/db/index.js';
import { contents,models,modelPricing,tiers,users } from '../server/db/schema.js';
import { env } from '../server/config/env.js';
import { ChannelService } from '../server/services/channelService.js';
import { ensureR2StorageTable } from '../server/services/r2StorageService.js';
import { privateMediaStore } from '../server/routes/media.js';
import { privateReferences } from '../server/middleware/privateReferences.js';
import { webUndoMiddleware } from '../server/services/generationUndo.js';
import { XDEAL_BASE_URL } from '../shared/xdeal.js';
import video from '../server/routes/video.js';
import image from '../server/routes/imageGen.js';

vi.mock('../server/db/index.js',async()=>(await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
const post=fetch,edge='https://media-worker.example';
let server:Server,origin:string;
const calls:string[]=[],grants:string[]=[],bodies:any[]=[];
const catalog=['veo3.1','nano-banana2'];
beforeAll(async()=>{
  db.insert(tiers).values({id:1,name:'test',displayName:'test',dailyQuota:-1,allowedFeatures:'["video","generate_image","image"]'}).run();
  db.insert(users).values({id:1,username:'test',email:'test@example.test',passwordHash:'unused',balance:100}).run();
  ensureR2StorageTable(sqlite);
  privateMediaStore();
  vi.stubEnv('R2_WORKER_URL',edge);
  vi.stubEnv('R2_WORKER_SECRET','t'.repeat(32));
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
    if(url===XDEAL_BASE_URL+'/v1/models') return Response.json({data:catalog});
    calls.push(init.method+' '+new URL(url).pathname);
    if(url.startsWith(edge+'/read?ticket=') && init.method==='HEAD'){
      grants.push(url);
      return new Response(null,{headers:{'Content-Type':'image/jpeg','Content-Length':'100'}});
    }
    if(url===XDEAL_BASE_URL+'/v1/videos' && init.method==='POST'){
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({error:{code:'invalid_file',message:'模拟拒绝'}},{status:400});
    }
    throw Error('Unexpected request');
  }));
  const channel=ChannelService.createChannel({name:'test',type:'xdeal',baseUrl:XDEAL_BASE_URL,apiKey:'test-key'});
  await ChannelService.syncModels(channel);
  db.update(models).set({isActive:1}).run();
  for (const {modelId} of db.select().from(models).all())
    db.insert(modelPricing).values({modelPattern:modelId,billingType:'per_call',inputPrice:2}).run();
  sqlite.exec("INSERT OR REPLACE INTO settings(key,value) VALUES('generation_undo_seconds','0')");
  const app=express();
  app.use(express.json());
  app.use('/api/video',privateReferences,webUndoMiddleware,video);
  app.use('/api/image-gen',privateReferences,webUndoMiddleware,image);
  server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
});
afterAll(()=>{
  server?.closeAllConnections();
  server?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sqlite.close();
});
function original(){
  const id=randomUUID(), digest=createHash('sha256').update(id).digest('hex');
  sqlite.prepare("INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,1,'image/jpeg',100,'image.jpg',?)").run(id,digest);
  sqlite.prepare("INSERT INTO r2_edge_objects(path,object_key,bucket,prefix,mime,private,size,digest) VALUES(?,?,'','','image/jpeg',1,100,?)")
    .run('media/'+id+'.bin','private/media/'+id+'.jpg',digest);
  return '/api/media/'+id;
}
it.each(['video','image-gen'])('dispatches verified signed originals through the website %s URL adapter',async endpoint=>{
  calls.length=grants.length=bodies.length=0;
  const isVideo=endpoint==='video', refs=[original(),original()];
  const model=db.select().from(models).all().find(m=>m.modelId.startsWith(isVideo?'veo3.1':'nano-banana2'))!.modelId;
  const payload={canvasRequestId:randomUUID(),canvasR2Direct:true,model,prompt:'test',aspect_ratio:'16:9',
    ...(isVideo?{resolution:'720p',video_length:6,expectedCost:2,first_frame:refs[0],last_frame:refs[1]}:{reference_images:refs})};
  const response=await post(origin+'/api/'+endpoint+'/generate',{method:'POST',
    headers:{Authorization:'Bearer '+jwt.sign({userId:1,role:'user'},env.JWT_SECRET),'Content-Type':'application/json'},
    body:JSON.stringify(payload)});
  const result=await response.text();
  expect(response.ok,result).toBe(true);
  expect(calls,result).toEqual(['HEAD /read','HEAD /read','POST /v1/videos']);
  expect(bodies[0].images_url).toEqual(grants);
  expect(new Set(grants).size).toBe(2);
  expect(result+JSON.stringify(db.select().from(contents).all())).not.toContain('ticket=');
  expect(db.select().from(users).get()?.balance).toBe(100);
});
