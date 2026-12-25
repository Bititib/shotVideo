import { afterAll, expect, it, vi } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { defaultRoutingLimits } from '../shared/modelRouting.js';
import { env } from '../server/config/env.js';
import { db, sqlite } from '../server/db/index.js';
import { channels, contents, models, modelPricing, tiers, users } from '../server/db/schema.js';
import { privateReferences } from '../server/middleware/privateReferences.js';
import { privateMediaStore } from '../server/routes/media.js';
import quotes from '../server/routes/videoQuotes.js';
import { saveModelSpecification } from '../server/services/modelRoutingService.js';
import { ensureR2StorageTable } from '../server/services/r2StorageService.js';
import * as durations from '../server/services/videoDurationProbe.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); sqlite.close(); });

it('only fetches a private video when the configured quote needs its measured duration', async () => {
  const model = 'quote-video';
  db.insert(tiers).values({ id:1, name:'free', displayName:'free', allowedFeatures:'["video"]' }).run();
  db.insert(users).values([1,2].map(id=>({ id, username:'user'+id, email:id+'@example.org', passwordHash:'test', balance:100 }))).run();
  db.insert(channels).values({ id:1, name:'test', type:'snumom', status:1, baseUrl:'https://example.test', apiKey:'test',
    supportedModels:JSON.stringify([model]) }).run();
  db.insert(models).values({ modelId:model, displayName:model, provider:'snumom', capabilities:'["video"]' }).run();
  db.insert(modelPricing).values({ modelPattern:model, billingType:'per_second', inputPrice:1 }).run();
  const limits = { ...defaultRoutingLimits(), maxVideos:2 };
  const configure = (referenceVideoBilling:boolean) => saveModelSpecification({
    modelId:model, kind:'video', enabled:true, aliases:[], limits,
    routes:[{ id:'test', channelId:1, executionModel:model, upstreamModel:model, enabled:true, limits, priority:0,
      snumom:{billingType:'per_second',referenceVideoBilling}, cost:null, costUnit:'unknown', resolutionCosts:{} }],
  });
  ensureR2StorageTable(sqlite);
  privateMediaStore();
  const id = randomUUID(), path = '/api/media/' + id, bytes = Buffer.from('video');
  const digest = createHash('sha256').update(bytes).digest('hex');
  sqlite.prepare("INSERT INTO private_media(id,user_id,mime,bytes,filename,digest) VALUES(?,1,'video/mp4',?,'clip.mp4',?)")
    .run(id,bytes.length,digest);
  sqlite.prepare("INSERT INTO r2_edge_objects(path,object_key,bucket,prefix,mime,private,size,digest) VALUES(?,?,'','','video/mp4',1,?,?)")
    .run('media/'+id+'.bin','private/media/'+id+'.mp4',bytes.length,digest);
  vi.stubEnv('R2_WORKER_URL','https://edge.example.test');
  vi.stubEnv('R2_WORKER_SECRET','a'.repeat(32));
  const probe = vi.spyOn(durations,'probeReferenceVideoSeconds').mockResolvedValue({rawDurations:[2.03], durations:[2.1], total:2.1});
  const nativeFetch = fetch;
  const read = vi.fn(async () => new Response(bytes,{headers:{'Content-Length':String(bytes.length)}}));
  vi.stubGlobal('fetch',read);
  const app = express();
  app.use(express.json());
  app.use('/api/video',privateReferences);
  app.use('/api/video/quote',quotes);
  const server = app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve => server.once('listening',resolve));
  const url = 'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/video/quote';
  const quote = (userId:number, refs:string[]=[]) => nativeFetch(url,{
    method:'POST', headers:{ Authorization:'Bearer '+jwt.sign({userId},env.JWT_SECRET), 'Content-Type':'application/json' },
    body:JSON.stringify({ model, resolution:'720p', video_length:10, reference_videos:refs, reference_video_seconds:0.001 }),
  });
  try {
    configure(false);
    expect(await (await quote(1,[path])).json()).toMatchObject({cost:10});
    expect((await quote(2,[path])).status).toBe(400);
    configure(true);
    expect(await (await quote(1)).json()).toMatchObject({referenceVideoBilling:true});
    expect((await quote(2,[path])).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(await (await quote(1,[path])).json()).toMatchObject({cost:12.1,referenceVideoSeconds:2.1});
    expect(read).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(['data:video/mp4;base64,'+bytes.toString('base64')]);
    expect(db.select().from(contents).all()).toHaveLength(0);
    expect(db.select().from(users).all().map(u=>u.balance)).toEqual([100,100]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(()=>resolve()));
  }
});
