vi.mock('../server/routes/imageGen.js', () => ({ localizeGeneratedImage: vi.fn(async () => '/uploads/muye.png') }));
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());
vi.mock('../server/services/videoLocalizationService.js', () => ({ downloadAndLocalizeVideo: vi.fn(async () => '/uploads/async-video-result.mp4') }));
import { eq } from 'drizzle-orm';
import { db, sqlite } from '../server/db/index.js';
import { channels, contents, models, modelPricing, settings, users } from '../server/db/schema.js';
import { sanitizeContentRoutingForClient } from '../server/services/contentService.js';
import { ChannelService } from '../server/services/channelService.js';
import { getModelSpecification } from '../server/services/modelRoutingService.js';
import { handleSpecificationGeneration, resumeSpecificationTasks } from '../server/services/specificationGenerationService.js';
import { buildMuyeRequest, fetchMuyeContent, muyeBase, pollMuyeVideo } from '../server/services/muyeAdapter.js';
import { listChannelModelConfigurations, previewAuthorizedChannelModelRequest, saveChannelModelConfiguration } from '../server/services/channelModelConfigurationService.js';
const key = 'mk-private-abcdefg';
const channel = {apiKey:key,baseUrl:'https://muye.si'};
const video = 'atria-seedance-2.5-full', image = 'rigel-gpt-image-2.6-sunburst';
const discovery = () => Response.json({data:[
  {id:video,type:'video',capabilities:['text-to-video','first-last-frame-to-video','reference-to-video','audio-input'],
    constraints:{'reference-to-video':{supportedAspectRatios:['9:16','16:9'],supportedDurationSeconds:[5,10],maximumImageCount:5,maximumVideoCount:3,maximumAudioCount:2}},
    parameters:{resolutions:['720p','1080p']}},
  {id:image,type:'image',capabilities:['text-to-image','image-to-image'], parameters:{resolutions:['1K','2K','4K'],aspectRatios:['9:16','1:1']}},
  {id:'audio-only',type:'audio'}
]});
let channelId:number, modelId:string;
const response = () => {
  const res: any = { headersSent: false, writableEnded: false, destroyed: false };
  res.status = vi.fn(code => { res.statusCode = code; return res; }); res.json = vi.fn(body => { res.body = body; return res; });
  res.setHeader = vi.fn(); res.flushHeaders = vi.fn(() => { res.headersSent = true; }); res.write = vi.fn();
  res.end = vi.fn(() => { res.writableEnded = true; }); return res;
};
const request = (body: Record<string, unknown> = {}) => ({ userId: 1, headers: {}, protocol: 'https', get: () => 'app.example',
  body: { model: modelId, prompt: '海浪拍打礁石', seconds: 10, resolution: '720p', aspect_ratio: '9:16', ...body } } as any);

beforeEach(async () => {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE name='video_submission_receipts'").get()) sqlite.exec('DELETE FROM video_submission_receipts');
  vi.clearAllMocks();

  db.delete(contents).run(); db.delete(settings).run(); db.delete(models).run(); db.delete(channels).run(); db.delete(modelPricing).run(); db.delete(users).run();
  db.insert(users).values({ id: 1, email: 'async@test.invalid', username: 'test', passwordHash: 'test', balance: 100 }).run();
  vi.stubGlobal('fetch', vi.fn(async () => discovery()));
  channelId = ChannelService.createChannel({ name: '牧野测试', type: 'muye', baseUrl: 'https://muye.si', apiKey: key });
  await ChannelService.syncModels(channelId); modelId = video;
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => sqlite.close());
function enable() {
  db.update(models).set({ isActive: 1 }).where(eq(models.modelId, modelId)).run();
  db.insert(modelPricing).values({ modelPattern: modelId, billingType: 'per_call', inputPrice: 2, outputPrice: 0 }).run();
}


const record = () => db.select().from(contents).get()!;
const meta = () => JSON.parse(record().metadata);
const balance = () => db.select().from(users).get()!.balance;
const run = async (kind:'video'|'image'='video') => {
  if (kind === 'image') modelId = image;
  enable();
  await handleSpecificationGeneration(request(kind === 'image' ? {resolution:'2K'} : {}),response(),kind);
};

describe('牧野 OpenAI 兼容渠道', () => {
  it('imports authorized visual models disabled, preserves settings and prices, and previews from the catalog',async () => {
    expect(db.select().from(models).all().map(m=>[m.modelId,m.isActive])).toEqual([[video,0],[image,0]]);
    const config = listChannelModelConfigurations(channelId);
    expect(config).toMatchObject({muye:true,canAdd:true,canSync:true});
    expect(config.models.every(m=>m.editable)).toBe(true);
    expect(getModelSpecification(image)!.limits.resolutions).toEqual(['1K','2K','4K']);
    const limits = getModelSpecification(video)!.limits;
    expect(limits).toMatchObject({duration:{mode:'options',values:[5,10]},maxVideos:3,maxAudios:2,firstFrame:true,lastFrame:true});
    const draft = {modelId:video,displayName:'自定义视频',upstreamModel:video,kind:'video' as const,limits:{...limits,maxImages:3}};
    const preview = await previewAuthorizedChannelModelRequest(channelId,draft,{firstFrame:true,lastFrame:true});
    expect(preview).toMatchObject({path:'/v1/videos',body:{model:video,first_frame:expect.any(String),last_frame:expect.any(String)}});
    await expect(saveChannelModelConfiguration(channelId,{...draft,upstreamModel:image},config.version)).rejects.toMatchObject({status:409});
    await saveChannelModelConfiguration(channelId,draft,config.version);
    enable();
    await ChannelService.syncModels(channelId);
    expect(getModelSpecification(video)!.limits.maxImages).toBe(3);
    expect(db.select().from(models).where(eq(models.modelId,video)).get()).toMatchObject({displayName:'自定义视频',isActive:1});
    expect(db.select().from(modelPricing).get()?.inputPrice).toBe(2);
  });
  it('saves the key before submitting, persists the ID before querying, and settles once',async () => {
    const trace:any[]=[];
    vi.stubGlobal('fetch',vi.fn(async (url:string,init:any) => {
      trace.push([url,init,meta()]);
      return Response.json(init.method==='POST' ? {id:'vid_1',status:'queued'} : {id:'vid_1',status:'completed',video_url:'https://cdn.example.com/v.mp4'});
    }));
    await run();
    expect(record().status).toBe('completed');
    expect(trace[0][0]).toBe('https://muye.si/v1/videos');
    expect(trace[0][1].headers['Idempotency-Key']).toEqual(trace[0][2].muyeRequest.key);
    expect(JSON.parse(trace[0][1].body)).toMatchObject({model:video,seconds:10,resolution:'720p',aspect_ratio:'9:16'});
    expect(trace[1][0]).toBe('https://muye.si/v1/videos/vid_1');
    expect(trace[1][2].videoId).toBe('vid_1');
    resumeSpecificationTasks();
    expect(trace).toHaveLength(2);
    expect(balance()).toBe(98);
  });
  it.each([[400,'model_not_found'],[400,'invalid_parameter'],[401,'invalid_api_key'],[402,'insufficient_credits'],[403,'model_not_allowed'],[429,'too_many_active_tasks']] as const)('refunds confirmed rejection %s %s once',async (status,code)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{code,message:'blocked '+key,request_id:'req1'}},{status})));
    await run();
    expect(record().status).toBe('failed');
    expect(meta().error).not.toContain(key);
    resumeSpecificationTasks();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(100);
  });
  it.each([[500,{error:{code:'server_error'}}],[400,{error:{code:'invalid_parameter'},task_id:'task_a'}],[200,{}],[409,{error:{code:'idempotency_conflict'}}]] as const)('does not replay or refund an ambiguous response %s',async (status,payload)=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json(payload,{status})));
    await run();
    expect(meta().requiresReview).toBe(true);
    resumeSpecificationTasks();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(98);
  });
  it('uses an inline failed receipt without polling or replay',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'vid1',status:'failed',error:{message:'generation failed'}})));
    await run();
    expect(meta().videoId).toBe('vid1');
    expect(record().status).toBe('failed');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(100);
  });
  it('hides channel receipts and private result links in client metadata',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'private_video_id',status:'completed',video_url:'https://cdn.example.com/private_url.mp4'})));
    await run();
    const value = sanitizeContentRoutingForClient(record());
    expect(value.metadata).not.toMatch(/muyeRequest|muyeInitialTask|muyeCompletedTask|private_video_id|private_url|mk-private/);
  });
  it('does not forward a saved image task to a different key when resuming',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:{code:'task_timeout',task_id:'pending_1'}},{status:504})));
    await run('image');
    db.update(channels).set({apiKey:'mk-different'}).where(eq(channels.id,channelId)).run();
    resumeSpecificationTasks();
    await vi.waitFor(()=>expect(meta().requiresReview).toBe(true));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(balance()).toBe(98);
    db.update(channels).set({apiKey:key}).where(eq(channels.id,channelId)).run();
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:'pending_1',type:'image',status:'failed'})));
    await vi.waitFor(()=>{ resumeSpecificationTasks(); expect(record().status).toBe('failed'); });
    expect(fetch).toHaveBeenCalledWith('https://muye.si/v1/tasks/pending_1',expect.objectContaining({method:'GET'}));
    expect(balance()).toBe(100);
  });
  it('keeps stale catalog results out of active routing and restores the same model on reauthorization',async()=>{
    enable();
    const routeId = getModelSpecification(video)!.routes[0].id;
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{id:image,type:'image'}]})));
    expect((await ChannelService.syncModels(channelId)).models).not.toContain(video);
    vi.stubGlobal('fetch',vi.fn(async()=>discovery()));
    expect((await ChannelService.syncModels(channelId)).models).toContain(video);
    expect(getModelSpecification(video)!.routes[0].id).toBe(routeId);
    expect(db.select().from(modelPricing).get()?.inputPrice).toBe(2);
  });
  it('does not reserve funds for a request outside the mode limits',async()=>{
    enable();
    const spec = getModelSpecification(video)!;
    const profile = spec.routes[0].muye!;
    expect(()=>buildMuyeRequest('video',{model:video,prompt:'test',seconds:7,resolution:'720p',ratio:'9:16',images:[],videos:['clip'],audios:[]},profile)).toThrow();
    vi.mocked(fetch).mockClear();
    const res = response();
    await handleSpecificationGeneration(request({last_frame:'https://example.invalid/test.jpg'}),res,'video');
    expect(res.statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(record()).toBeUndefined();
    expect(balance()).toBe(100);
  });
  it('preserves the local configuration if the channel changes during catalog sync',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>{
      db.update(channels).set({apiKey:'mk-new'}).where(eq(channels.id,channelId)).run();
      return Response.json({data:[{type:'image',id:'new-model'}]});
    }));
    await expect(ChannelService.syncModels(channelId)).rejects.toThrow('已变化');
    expect(getModelSpecification('new-model')).toBeUndefined();
    expect(getModelSpecification(video)).toBeDefined();
  });
  it('refunds a confirmed image rejection, holds a timeout without an ID, and never resubmits',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({error:{code:'insufficient_credits'}},{status:402}))
      .mockResolvedValueOnce(Response.json({error:{code:'task_timeout'}},{status:504})));
    await run('image');
    expect(record().status).toBe('failed');
    expect(balance()).toBe(100);
    await handleSpecificationGeneration(request({resolution:'2K'}),response(),'image');
    expect(db.select().from(contents).all().at(-1)?.status).toBe('review');
    resumeSpecificationTasks();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(balance()).toBe(98);
  });
  it('charges one synchronous image',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{url:'https://cdn.example.com/file.png'}]})));
    await run('image');
    expect(record().status).toBe('completed');
    expect(fetch).toHaveBeenCalledWith('https://muye.si/v1/images/generations',expect.any(Object));
    expect(balance()).toBe(98);
  });
  it.each(['success','failed'])('resumes a timed-out image using only GET and settles %s once',async status=>{
    vi.stubGlobal('fetch',vi.fn(async (url:string,init:any)=>init.method==='POST'
      ? Response.json({error:{code:'task_timeout',message:'query /v1/tasks/img_1'}},{status:504})
      : Response.json({type:'image',id:'img_1',status,outputs:[{type:'image',url:'https://cdn.example.com/x.png'}]})));
    await run('image');
    expect(record().status).toBe('processing');
    expect(meta().upstreamTaskId).toBe('img_1');
    resumeSpecificationTasks(); resumeSpecificationTasks();
    await vi.waitFor(()=>expect(record().status).toBe(status==='success'?'completed':'failed'));
    expect(fetch).toHaveBeenLastCalledWith('https://muye.si/v1/tasks/img_1',expect.objectContaining({method:'GET'}));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(balance()).toBe(status==='success'?98:100);
  });
  it('rejects mismatched IDs and prevents forwarding credentials to file storage',async()=>{
    expect(()=>muyeBase('https://muye.si.evil.example/v1')).toThrow();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({id:'other',status:'failed'}))
      .mockResolvedValueOnce(Response.redirect('https://cdn.example.com/result.mp4',302)).mockResolvedValueOnce(new Response('ok')));
    await expect(pollMuyeVideo(channel,'v1')).rejects.toThrow('编号不符');
    await fetchMuyeContent(channel,'v1','https://muye.si/v1/videos/v1/content');
    expect(vi.mocked(fetch).mock.calls[1][1]?.headers).toMatchObject({Authorization:'Bearer '+key});
    expect(vi.mocked(fetch).mock.calls[2][1]?.headers).toBeUndefined();
  });
  it('keeps ordered multimedia references and selects the edit endpoint for images',()=>{
    const input = {model:video,prompt:'hello',ratio:'9:16',resolution:'720p',seconds:5,images:['a','b'],videos:['c'],audios:['d'],options:{generate_audio:false,watermark:false}};
    expect(buildMuyeRequest('video',input).body).toMatchObject({images:['a','b'],videos:['c'],audios:['d'],generate_audio:false,watermark:false});
    expect(buildMuyeRequest('image',{...input,model:image,videos:[],audios:[]})).toMatchObject({path:'/images/edits',body:{images:['a','b'],n:1,response_format:'url'}});
  });
});
